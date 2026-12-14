/* ==========================================================================
   utilities-admin — actions from Admin → Utilities (managers only)
   --------------------------------------------------------------------------
   POST { action: "recheck", reference }   ask the provider again / resume delivery
   POST { action: "refund",  reference }   refund a FAILED (or mismatched) purchase
   POST { action: "balance" }              the provider wallet balance

   The caller's own JWT is checked first (admin_utility_can_act → is_manager),
   and only then does this function use its service-role powers. The
   database still refuses any refund of a delivered purchase.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, CORS } from "../_shared/paystack.ts";
import { createProvider } from "../_shared/providers.ts";
import { createSmePlug } from "../_shared/sme-plug.ts";
import { recheck, refund, serviceClient } from "../_shared/utilities.ts";
import { forAdmin } from "../_shared/pricing.ts";
import { Service } from "../_shared/bills.ts";

const provider = createProvider();
/* Data is bought from SME Plug; everything else from the base provider. */
const sme = createSmePlug();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: canAct } = await asCaller.rpc("admin_utility_can_act");
  if (canAct !== true) return json({ error: "Not allowed." }, 403);

  let b: { action?: string; reference?: string; service?: string; provider?: string };
  try { b = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const db = serviceClient();

  if (b.action === "balance") {
    if (!provider.configured()) return json({ configured: false, balance: null });
    /* provider.balance() is the base provider's float (airtime, bills, cable). */
    const [base, data] = await Promise.all([
      provider.balance(),
      sme.configured() ? sme.balance() : Promise.resolve(null),
    ]);
    return json({ configured: true, provider: provider.name.split("+")[0], balance: base,
                  sme: sme.configured() ? { balance: data } : null });
  }

  if (b.action === "plans") {
    const service = String(b.service ?? "data") as Service;
    const prov = String(b.provider ?? "");
    if (!["data", "cable"].includes(service) || !provider.supports(service, prov)) {
      return json({ error: "Unknown service or provider." }, 400);
    }
    const list = await provider.variations(service, prov);
    if (!list.length) return json({ error: "The provider's plans are unavailable right now." }, 502);
    return json({ service, provider: prov, plans: await forAdmin(db, service, prov, list) });
  }

  const reference = String(b.reference ?? "");
  if (!/^KTU-[0-9A-F]{18}$/.test(reference)) return json({ error: "Invalid reference." }, 400);
  const { data: row } = await db.from("utility_transactions")
    .select("reference, status, provider_request_id, provider_txn_id, paid_at, service, provider, biller_code, amount, provider_amount, variation_code, meter_type, contact_phone")
    .eq("reference", reference).maybeSingle();
  if (!row) return json({ error: "Not found." }, 404);

  if (b.action === "recheck") {
    if (!provider.configured()) return json({ error: "Provider not configured." }, 503);
    if (!["paid", "processing", "pending"].includes(row.status)) {
      return json({ error: `Nothing to recheck — status is ${row.status}.` }, 409);
    }
    return json(await recheck(db, provider, row));
  }
  if (b.action === "refund") {
    if (!["failed", "refund_failed", "mismatch"].includes(row.status)) {
      return json({ error: `Only failed purchases can be refunded — status is ${row.status}.` }, 409);
    }
    if (row.status === "mismatch") {
      /* A mismatch was paid but never delivered: move it to failed first so
         the normal refund rules apply. */
      await db.rpc("utility_refund_update", { p_reference: reference, p_state: "refund_failed", p_source: "admin",
        p_raw: { note: "admin refund of mismatched payment" } });
    }
    return json(await refund(db, reference, "admin"));
  }
  return json({ error: "Unknown action." }, 400);
});
