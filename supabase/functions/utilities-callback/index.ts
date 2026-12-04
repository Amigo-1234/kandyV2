/* ==========================================================================
   utilities-callback — VTpass "transaction-update" webhook
   --------------------------------------------------------------------------
   VTpass does NOT sign its callbacks, so this payload is treated only as a
   hint: we look up OUR transaction by its request id, then ask VTpass
   directly (requery) and record what the requery says. A forged callback
   can therefore only make us check a real transaction a little earlier.

   verify_jwt = false: VTpass has no Supabase token. Always answers
   {"response":"success"} so VTpass stops retrying.
   ========================================================================== */
import { createVtpass } from "../_shared/bills.ts";
import { recheck, serviceClient } from "../_shared/utilities.ts";

const provider = createVtpass();
const ACK = () => new Response(JSON.stringify({ response: "success" }), { headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return ACK();
  let event: any = null;
  try { event = await req.json(); } catch { return ACK(); }
  const requestId = String(event?.data?.requestId ?? event?.requestId ?? "").trim();
  if (event?.type !== "transaction-update" || !/^\d{12}[A-Za-z0-9]{1,40}$/.test(requestId) || !provider.configured()) {
    return ACK();
  }

  const db = serviceClient();
  const { data: row } = await db.from("utility_transactions")
    .select("reference, status, provider_request_id, provider_txn_id, service, provider, biller_code, amount, variation_code, meter_type, contact_phone")
    .eq("provider_request_id", requestId)
    .maybeSingle();
  if (!row || !["processing", "pending"].includes(row.status)) return ACK();

  const work = recheck(db, provider, row).catch((e) => console.error("callback recheck failed", requestId, e?.message));
  // @ts-ignore EdgeRuntime exists on Supabase; finish after acknowledging.
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return ACK();
});
