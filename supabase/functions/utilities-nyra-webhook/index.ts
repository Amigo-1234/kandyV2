/* ==========================================================================
   utilities-nyra-webhook — signed events from Nyra Wallet
   --------------------------------------------------------------------------
   Nyra signs every delivery: X-Nyra-Signature = HMAC-SHA256 (hex) of the RAW
   body with this endpoint's signing secret (NYRA_WEBHOOK_SECRET). Anything
   unsigned or wrongly signed is rejected before it is read.

   Handled:
     vas.electricity.completed  token ready after async vending
     vas.payment.failed         the bill failed (Nyra refunds the float) →
                                record failed → refund the customer via Paystack
   Every other event is acknowledged and ignored.

   verify_jwt = false: Nyra has no Supabase token; the signature IS the auth.
   Subscribe this URL in Nyra → Webhooks:
     https://<project>.supabase.co/functions/v1/utilities-nyra-webhook
   ========================================================================== */
import { json, timingSafeEqualHex } from "../_shared/paystack.ts";
import { nyraSignature } from "../_shared/nyra.ts";
import { refund, serviceClient } from "../_shared/utilities.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = Deno.env.get("NYRA_WEBHOOK_SECRET");
  if (!secret) return json({ error: "not configured" }, 503);

  const raw = await req.text();
  const given = (req.headers.get("x-nyra-signature") ?? "").trim().toLowerCase();
  const expected = await nyraSignature(secret, raw);
  if (!timingSafeEqualHex(expected, given)) return json({ error: "Invalid signature" }, 401);

  let event: any;
  try { event = JSON.parse(raw); } catch { return json({ error: "Invalid payload" }, 400); }
  const name = String(event?.event ?? event?.type ?? "");
  const d = event?.data ?? {};
  if (name !== "vas.electricity.completed" && name !== "vas.payment.failed") {
    return json({ received: true, ignored: name || "unknown" });
  }

  /* Match on Nyra's reference (stored at purchase), or on the idempotency
     key we sent, in case Nyra echoes that instead. */
  const refs = [d.reference, d.transaction_reference, d.client_reference, d.idempotency_key, d.request_id]
    .filter((v) => v != null && String(v).trim() !== "").map((v) => String(v).trim());
  if (!refs.length) return json({ received: true, ignored: "no reference" });

  const db = serviceClient();
  const list = refs.map((r) => `"${r.replace(/"/g, "")}"`).join(",");
  const { data: row } = await db.from("utility_transactions")
    .select("reference, status")
    .or(`provider_txn_id.in.(${list}),provider_request_id.in.(${list})`)
    .limit(1).maybeSingle();
  if (!row) return json({ received: true, ignored: "unknown purchase" });

  const token = d.token ?? d.purchased_code ?? d.electricity_token ?? d.pin ?? null;
  const units = d.units != null ? String(d.units) : null;

  if (name === "vas.electricity.completed") {
    if (row.status === "delivered") {
      await db.rpc("utility_set_token", { p_reference: row.reference, p_token: token, p_units: units, p_source: "provider" });
    } else {
      await db.rpc("utility_record", {
        p_reference: row.reference, p_status: "delivered", p_source: "provider",
        p_token: token, p_units: units, p_cost: null, p_commission: null,
        p_provider_txn: d.reference ? String(d.reference) : null, p_error: null, p_raw: { event: name, data: d },
      });
    }
    return json({ received: true });
  }

  /* vas.payment.failed */
  const { data: out } = await db.rpc("utility_record", {
    p_reference: row.reference, p_status: "failed", p_source: "provider",
    p_token: null, p_units: null, p_cost: null, p_commission: null, p_provider_txn: null,
    p_error: String(d.message ?? d.reason ?? "Provider reported the payment failed").slice(0, 300),
    p_raw: { event: name, data: d },
  });
  if (out?.refund) await refund(db, row.reference);
  return json({ received: true, ...(out ?? {}) });
});
