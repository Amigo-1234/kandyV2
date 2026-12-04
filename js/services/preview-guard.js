/* ==========================================================================
   Kandy's Treats — Preview write guard
   --------------------------------------------------------------------------
   The preview site (preview.kandystreats.com.ng) runs against the SAME
   Supabase project as production. Until a separate staging project exists,
   this wrapper makes the preview read-only from the browser:

     ALLOWED   select queries, realtime, sign-in / sign-out, public URLs,
               RPCs in READ_ONLY_RPCS (each declared STABLE in the database)
     REAL      Utilities only: wallet top-up, move from Kandy's wallet, and
               purchases (PREVIEW_LIVE_RPCS / PREVIEW_LIVE_FUNCTIONS below)
     BLOCKED   insert / update / upsert / delete, every other RPC (checkout,
               wallet payment, refunds, role changes…), every Edge Function
               (Paystack, wallet funding, staff creation, email), sign-up,
               password reset, profile/password updates, storage uploads

   A blocked call does not throw: it resolves exactly like a Supabase error,
   { data: null, error }, so existing `if (error) throw error` code shows the
   customer a readable "Preview mode" message and nothing else changes.

   This is a SAFETY NET against accidental writes by reviewers, not a
   security boundary: the anon key is public and RLS is what protects data.
   The preview is also behind HTTP password protection.

   tests/preview-guard.cjs checks that every name below is declared STABLE
   in supabase/migrations — keep them in step when RPCs change.
   ========================================================================== */

export const READ_ONLY_RPCS = new Set([
  "admin_career_counts", "admin_chat_inbox", "admin_dashboard", "admin_day_report_versions",
  "admin_day_reports", "admin_finance_overview", "admin_ingredient_history", "admin_ingredients",
  "admin_inventory_candidates", "admin_inventory_day", "admin_inventory_history",
  "admin_inventory_range", "admin_inventory_sales", "admin_list_invitations", "admin_list_team",
  "admin_notifications", "admin_order_history", "admin_partner_report", "admin_payment_events",
  "admin_reconciliation", "admin_reconciliation_resolved", "admin_referral_overview", "admin_sales_series", "admin_scoop_report",
  "admin_settings", "admin_stock_status", "admin_support_unread", "admin_team_member",
  "admin_trash_list", "admin_wallet_directory", "day_report_index", "menu_stock_out",
  "my_account_status", "my_partner_summary", "my_push_subscriptions", "my_rewards",
  "my_signup_partner_code", "my_staff_flag_status", "partner_code_lookup",
  "staff_announcements_list", "staff_day_report", "staff_flag_summary", "staff_flags_list",
  /* Utilities (migration 0088) — all STABLE reads. */
  "utility_public_settings", "my_utility_transactions", "my_utility_wallet", "my_utility_funding", "my_utility_transaction",
  "admin_utility_transactions", "admin_utility_transaction", "admin_utility_overview",
  "admin_utility_settings"
]);

/* ---- Utilities: REAL on the preview (management decision, 3 Dec 2026) ----
   So the owner can test Utilities end to end before release, these customer
   actions pass through on the preview and move real money:
     • topping up the Utility wallet (one-time Nyra account number)
     • moving money from Kandy's wallet into the Utility wallet
     • buying airtime / data / bills from the Utility wallet
   Everything else stays blocked: food checkout, Kandy's wallet top-ups,
   admin changes (Go live, fees, refunds), sign-up, profile edits… */
export const PREVIEW_LIVE_RPCS = new Set(["transfer_to_utility_wallet"]);
export const PREVIEW_LIVE_FUNCTIONS = new Set([
  "utilities-catalogue", "utilities-verify", "utilities-purchase", "utilities-wallet"
]);

const WRITE_METHODS = new Set(["insert", "update", "upsert", "delete"]);
const AUTH_BLOCKED = new Set(["signUp", "updateUser", "resetPasswordForEmail", "resend"]);
const STORAGE_BLOCKED = new Set(["upload", "update", "remove", "move", "copy", "uploadToSignedUrl"]);

function previewError(what) {
  console.info("[Kandy's preview] blocked:", what);
  return {
    message: "Preview mode: this action is switched off on the preview site.",
    code: "PREVIEW_READ_ONLY",
    details: what
  };
}

/**
 * A stand-in for a PostgREST builder: any chained call (.select().single()…)
 * returns itself, and awaiting it yields the Supabase error shape.
 */
function blockedQuery(what) {
  const result = { data: null, error: previewError(what), count: null, status: 403, statusText: "Preview" };
  const promise = Promise.resolve(result);
  const chain = new Proxy(function () {}, {
    get(_, prop) {
      if (prop === "then") return promise.then.bind(promise);
      if (prop === "catch") return promise.catch.bind(promise);
      if (prop === "finally") return promise.finally.bind(promise);
      return () => chain;
    },
    apply() { return chain; }
  });
  return chain;
}

function bindAll(target, prop) {
  const v = target[prop];
  return typeof v === "function" ? v.bind(target) : v;
}

function guardTable(builder, table) {
  return new Proxy(builder, {
    get(t, prop) {
      if (WRITE_METHODS.has(String(prop))) return () => blockedQuery(table + "." + String(prop));
      return bindAll(t, prop);
    }
  });
}

function guardAuth(auth) {
  return new Proxy(auth, {
    get(t, prop) {
      if (AUTH_BLOCKED.has(String(prop))) {
        return async () => ({ data: { user: null, session: null }, error: previewError("auth." + String(prop)) });
      }
      return bindAll(t, prop);
    }
  });
}

function guardStorage(storage) {
  return new Proxy(storage, {
    get(t, prop) {
      if (prop !== "from") return bindAll(t, prop);
      return (bucket) => new Proxy(t.from(bucket), {
        get(b, p) {
          if (STORAGE_BLOCKED.has(String(p))) {
            return async () => ({ data: null, error: previewError("storage." + bucket + "." + String(p)) });
          }
          return bindAll(b, p);
        }
      });
    }
  });
}

/** Wrap a supabase-js client so the preview cannot write. */
export function guardClient(client) {
  const functions = {
    invoke: async (name, ...args) => PREVIEW_LIVE_FUNCTIONS.has(name)
      ? client.functions.invoke(name, ...args)
      : { data: null, error: previewError("function " + name) }
  };
  return new Proxy(client, {
    get(t, prop) {
      if (prop === "from") return (table) => guardTable(t.from(table), table);
      if (prop === "rpc") {
        return (fn, ...args) => READ_ONLY_RPCS.has(fn) || PREVIEW_LIVE_RPCS.has(fn) ? t.rpc(fn, ...args) : blockedQuery("rpc " + fn);
      }
      if (prop === "functions") return functions;
      if (prop === "auth") return guardAuth(t.auth);
      if (prop === "storage") return guardStorage(t.storage);
      return bindAll(t, prop);
    }
  });
}
