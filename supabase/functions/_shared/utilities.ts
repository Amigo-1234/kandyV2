/* ==========================================================================
   Utilities — delivery, recheck and refund (shared by the Edge Functions)
   --------------------------------------------------------------------------
   Every state change goes through a SECURITY DEFINER RPC from migration
   0088; this file only decides WHICH one to call with what the provider or
   Paystack said.

     deliver()  paid → (utility_claim) processing → pay → utility_record
     recheck()  processing/pending → requery → utility_record (or touch)
     refund()   failed after payment → Paystack refund → refund_pending
                (paystack-webhook's refund.processed → refunded)

   utility_claim is a single UPDATE … WHERE status = 'paid', so two callers
   racing (webhook + scheduled job + admin) can never both reach pay().
   ========================================================================== */
import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { BillsProvider, PurchaseRow, ProviderResult } from "./bills.ts";
import { PAYSTACK_API, toKobo } from "./paystack.ts";

export const SERVICES = ["airtime", "data", "electricity", "cable", "internet"] as const;

/** service_role client — only ever created inside an Edge Function. */
export function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
}

/** Paystack may only send the customer back to one of our own pages. */
const ALLOWED_ORIGINS = [
  "https://kandystreats.com.ng",
  "https://www.kandystreats.com.ng",
  "https://preview.kandystreats.com.ng",
  "http://localhost:5501",
];
export function safeCallback(url: unknown): string | undefined {
  try {
    const u = new URL(String(url ?? ""));
    return ALLOWED_ORIGINS.includes(u.origin) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/* ---- Input shape checks (the database re-checks amounts and bounds) ------ */
export const isPhone = (v: string) => /^0[789][01]\d{8}$/.test(v);
export function localPhone(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("234")) d = "0" + d.slice(3);
  else if (d.length === 10 && /^[789]/.test(d)) d = "0" + d;
  return isPhone(d) ? d : "";
}
export function cleanAccount(service: string, v: unknown): string {
  const raw = String(v ?? "").trim();
  if (service === "internet") return raw.replace(/\s/g, "").slice(0, 32);
  return raw.replace(/\D/g, "").slice(0, 32);
}

async function record(db: SupabaseClient, reference: string, r: ProviderResult, source: string) {
  const { data, error } = await db.rpc("utility_record", {
    p_reference: reference,
    p_status: r.state,
    p_source: source,
    p_token: r.token ?? null,
    p_units: r.units ?? null,
    p_cost: r.cost ?? null,
    p_commission: r.commission ?? null,
    p_provider_txn: r.providerTxnId ?? null,
    p_error: r.state === "failed" ? `${r.code} ${r.message}`.trim() : null,
    p_raw: { code: r.code, message: r.message, body: r.raw },
  });
  if (error) throw error;
  return data as { status: string; refund: boolean; changed: boolean };
}

/** Deliver a PAID purchase. Safe to call any number of times. */
export async function deliver(db: SupabaseClient, provider: BillsProvider, reference: string) {
  const requestId = provider.newRequestId();
  const { data: row, error } = await db.rpc("utility_claim", { p_reference: reference, p_request_id: requestId });
  if (error) throw error;
  if (!row) return { status: "skipped" };                 // someone else has it, or it isn't paid

  const r = await provider.pay(row as PurchaseRow, requestId);
  const out = await record(db, reference, r, "provider");
  if (out.refund) await refund(db, reference);
  return out;
}

/** Ask the provider again about an in-flight purchase. */
export async function recheck(db: SupabaseClient, provider: BillsProvider, row: any) {
  if (row.status === "paid") return deliver(db, provider, row.reference);
  if (row.status === "failed") return refund(db, row.reference);
  if (!row.provider_request_id && !row.provider_txn_id) return { status: row.status };

  const r = await provider.requery(row.provider_request_id, row.provider_txn_id ?? null, row as PurchaseRow);
  if (r.state === "pending") {
    await db.rpc("utility_touch", { p_reference: row.reference });
    return { status: "pending" };
  }
  const out = await record(db, row.reference, r, "requery");
  if (out.refund) await refund(db, row.reference);
  return out;
}

/** Full refund for a purchase that definitely failed: back to the Kandy's
 *  wallet if it was paid from the wallet, otherwise through Paystack. */
export async function refund(db: SupabaseClient, reference: string, source = "system") {
  const { data: row } = await db.from("utility_transactions").select("gateway").eq("reference", reference).maybeSingle();
  if (row?.gateway === "wallet") {
    const { data, error } = await db.rpc("utility_wallet_refund", { p_reference: reference, p_source: source });
    if (error) throw error;
    return data;
  }
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret) {
    await db.rpc("utility_refund_update", { p_reference: reference, p_state: "refund_failed", p_source: source,
      p_raw: { error: "PAYSTACK_SECRET_KEY not configured" } });
    return { status: "refund_failed" };
  }
  const res = await fetch(`${PAYSTACK_API}/refund`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ transaction: reference, merchant_note: "Kandy's Utilities: purchase could not be delivered" }),
  }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) : {};
  const okRefund = !!(res && res.ok && body?.status);
  /* "already refunded" from Paystack means the money is back: count it. */
  const already = /already.*refund/i.test(String(body?.message ?? ""));
  const state = okRefund ? "refund_pending" : already ? "refunded" : "refund_failed";
  const { data, error } = await db.rpc("utility_refund_update", {
    p_reference: reference, p_state: state, p_source: source,
    p_raw: { paystack: { status: res?.status ?? null, message: body?.message ?? null } },
  });
  if (error) throw error;
  return data;
}

/** Paystack initialise for a utility reference opened by utility_open(). */
export async function startPaystack(opts: {
  reference: string; total: number; email: string; userId: string; callbackUrl?: string;
}) {
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret) throw new Error("Payment is not configured.");
  const res = await fetch(`${PAYSTACK_API}/transaction/initialize`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: opts.email,
      amount: toKobo(opts.total),
      currency: "NGN",
      reference: opts.reference,
      callback_url: opts.callbackUrl,
      metadata: { purpose: "utility_purchase", user_id: opts.userId, utility_reference: opts.reference },
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.status) throw new Error(payload?.message || "Could not start the payment.");
  return { checkoutUrl: payload.data.authorization_url as string, reference: payload.data.reference as string };
}
