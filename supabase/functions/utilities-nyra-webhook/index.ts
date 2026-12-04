/* ==========================================================================
   utilities-nyra-webhook — signed events from Nyra Wallet
   --------------------------------------------------------------------------
   Nyra signs every delivery: X-Nyra-Signature = HMAC-SHA256 (hex) of the RAW
   body with this endpoint's signing secret (NYRA_WEBHOOK_SECRET). Anything
   unsigned or wrongly signed is rejected before it is read.

   Handled:
     managed_wallet.temporary_account_funded
                                a customer transferred into their Utility
                                wallet account number → credit that wallet
                                (once per Nyra session, confirmed with Nyra)
     vas.electricity.completed  token ready after async vending
     vas.payment.failed         the bill failed (Nyra refunds the float) →
                                record failed → refund the customer
   Every other event is acknowledged and ignored.

   verify_jwt = false: Nyra has no Supabase token; the signature IS the auth.
   Subscribe this URL in Nyra → Webhooks:
     https://<project>.supabase.co/functions/v1/utilities-nyra-webhook
   ========================================================================== */
import { json, timingSafeEqualHex } from "../_shared/paystack.ts";
import { nyraSignature } from "../_shared/nyra.ts";
import { nyraCollect } from "../_shared/nyra-collect.ts";
import { refund, serviceClient } from "../_shared/utilities.ts";

const naira = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.floor(n) : NaN; };

/* A customer paid into their Utility wallet account number. */
async function walletFunded(d: any) {
  const session = String(d.sessionId ?? d.session_id ?? "").trim();
  if (!session) return json({ received: true, ignored: "no session" });
  if (String(d.status ?? "successful").toLowerCase() !== "successful") return json({ received: true, ignored: "not successful" });
  if (String(d.transaction_type ?? "CREDIT").toUpperCase() !== "CREDIT") return json({ received: true, ignored: "not a credit" });
  if (String(d.currency ?? "NGN").toUpperCase() !== "NGN") return json({ received: true, ignored: "not NGN" });

  const received = naira(d.amount_received ?? d.amount);
  const fee = naira(d.fee_deducted ?? d.charge ?? 0) || 0;
  const settled = Number.isFinite(naira(d.amount_settled)) ? naira(d.amount_settled) : received - fee;
  if (!Number.isFinite(received) || received <= 0 || !Number.isFinite(settled)) {
    return json({ received: true, ignored: "no amount" });
  }

  /* Belt and braces: the event is signed, but we also ask Nyra about this
     session. If Nyra positively disagrees, nothing is credited. If Nyra
     doesn't answer, the signed event stands. */
  const check = await nyraCollect().staticStatus(session);
  if (check && check.found && (check.status && check.status !== "successful" ||
      (Number.isFinite(check.amount) && Math.floor(check.amount) !== received))) {
    console.warn(`[nyra] funding ${session} not confirmed: status=${check.status} amount=${check.amount} vs ${received}`);
    return json({ received: true, ignored: "not confirmed by Nyra" });
  }

  const db = serviceClient();
  const { data, error } = await db.rpc("utility_wallet_fund", {
    p_external_ref: d.external_reference ? String(d.external_reference) : null,
    p_account_number: d.credit_account_number ? String(d.credit_account_number) : (d.account_number ? String(d.account_number) : null),
    p_session_id: session, p_received: received, p_settled: settled, p_fee: fee,
    p_raw: { sender_name: d.sender_name ?? null, sender_bank: d.sender_bank ?? null, reference: d.reference ?? null },
  });
  if (error) return json({ error: "could not credit" }, 500);      // Nyra retries
  return json({ received: true, status: data?.status ?? null });
}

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
  if (name === "managed_wallet.temporary_account_funded") return walletFunded(d);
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
