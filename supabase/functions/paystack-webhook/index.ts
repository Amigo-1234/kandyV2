/* ==========================================================================
   paystack-webhook  —  THE authoritative settlement path
   --------------------------------------------------------------------------
   Paystack signs the raw body with HMAC-SHA512 using the secret key. We
   recompute it over the bytes exactly as received (never over a re-serialised
   object, which would change the signature) and compare in constant time.

   An unsigned or wrongly-signed request is rejected before anything is read
   from it. Everything after verification is delegated to
   settle_order_payment(), which re-checks the amount against the order total
   and is idempotent, so a replay changes nothing.

   verify_jwt = false: Paystack has no Supabase JWT. The HMAC IS the auth.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { hmacSha512Hex, timingSafeEqualHex, json, orderSettlementNaira, walletSettlementNaira, utilitySettlementNaira } from "../_shared/paystack.ts";
import { createProvider } from "../_shared/providers.ts";
import { deliver } from "../_shared/utilities.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const secretKey = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secretKey) return json({ error: "not configured" }, 503);

  /* Read the RAW body. Re-serialising would produce a different signature. */
  const raw = await req.text();
  const signature = req.headers.get("x-paystack-signature") ?? "";

  const expected = await hmacSha512Hex(secretKey, raw);
  if (!timingSafeEqualHex(expected, signature)) {
    /* Deliberately terse: never tell an attacker which part failed. */
    return json({ error: "Invalid signature" }, 401);
  }

  let event: any;
  try { event = JSON.parse(raw); } catch { return json({ error: "Invalid payload" }, 400); }

  const data = event?.data ?? {};

  /* ---- Utilities (migration 0088) -----------------------------------------
     Handled BEFORE the order/wallet paths and returned from, so nothing below
     changes for orders or wallet top-ups. */
  const eventName = String(event?.event ?? "");
  if (eventName.startsWith("refund.")) {
    const txRef = String(data?.transaction_reference ?? data?.transaction?.reference ?? "").trim();
    if (!/^KTU-[0-9A-F]{18}$/.test(txRef)) return json({ received: true, ignored: "not a utility refund" }, 200);
    const state = eventName === "refund.processed" ? "refunded"
      : eventName === "refund.failed" ? "refund_failed" : "refund_pending";
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: out, error: rErr } = await db.rpc("utility_refund_update", {
      p_reference: txRef, p_state: state, p_source: "paystack", p_raw: { event: eventName, status: data?.status ?? null },
    });
    if (rErr) console.error("utility refund update refused", { txRef, message: rErr.message });
    return json({ received: true, ...(out ?? {}) }, 200);
  }
  if (String(data?.metadata?.purpose ?? "") === "utility_purchase") {
    const ref = String(data?.reference ?? "").trim();
    if (!/^KTU-[0-9A-F]{18}$/.test(ref)) return json({ received: true, ignored: "bad utility reference" }, 200);
    if (data?.status === "success" && eventName !== "charge.success") {
      return json({ received: true, ignored: "not charge.success" }, 200);
    }
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const pay = utilitySettlementNaira(event);
    const { data: settled, error: uErr } = await db.rpc("settle_utility_payment", {
      p_reference: ref,
      p_amount: pay.amount,                    // checked against the purchase total inside
      p_currency: String(data?.currency ?? "NGN"),
      p_gateway_status: eventName === "charge.success" && data?.status === "success" ? "success" : String(data?.status ?? "failed"),
      p_source: "webhook",
      p_raw: event,
    });
    if (uErr) {
      console.error("utility settlement refused", { ref, basis: pay.basis, message: uErr.message });
      return json({ received: true, settled: false, reason: uErr.message }, 200);
    }
    if (settled?.deliver) {
      /* Reply to Paystack now; buy from the provider after. If this is cut
         short, the scheduled utilities-requery picks the paid row up. */
      const work = deliver(db, createProvider(), ref).catch((e) => console.error("utility delivery failed", ref, e?.message));
      // @ts-ignore EdgeRuntime exists on Supabase.
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
    }
    return json({ received: true, ...(settled ?? {}) }, 200);
  }

  const orderCode = String(data?.metadata?.order_code ?? "").trim();
  const purpose = String(data?.metadata?.purpose ?? "").trim();
  const reference = String(data?.reference ?? "").trim();

  /* Acknowledge events we do not settle, so Paystack stops retrying them. */
  if (!reference) return json({ received: true, ignored: "no reference" }, 200);
  if (!orderCode && purpose !== "wallet_funding") {
    return json({ received: true, ignored: "no order or funding metadata" }, 200);
  }

  const gatewayStatus =
    event?.event === "charge.success" && data?.status === "success" ? "success" : (data?.status ?? "failed");

  /* service_role: the ONLY caller permitted to execute the settlement RPC. */
  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  /* Wallet funding is a completely separate settlement path: different RPC,
     different table, different reference namespace. An order payment can never
     credit a wallet and a top-up can never mark an order paid. */
  if (purpose === "wallet_funding") {
    /* Gross charge normally; the signed requested_amount only when the extra
       is provably Paystack's own fee (see walletSettlementNaira). The RPC
       still credits only the intent's recorded amount, and 0080 binds the
       payload to that intent's reference and owner. */
    if (data?.status === "success" && event?.event !== "charge.success") {
      /* Only charge.success can credit. Any other event that happens to carry
         status "success" is acknowledged and leaves the intent untouched. */
      return json({ received: true, ignored: "not charge.success" }, 200);
    }
    const fund = walletSettlementNaira(event);
    const { data: funded, error: fundError } = await admin.rpc("settle_wallet_funding", {
      p_provider: "paystack",
      p_reference: reference,
      p_amount: fund.amount,
      p_currency: String(data?.currency ?? "NGN"),
      p_gateway_status: gatewayStatus,
      p_source: "webhook",
      p_raw: event,
    });
    if (fundError) {
      console.error("wallet funding refused", { reference, basis: fund.basis, message: fundError.message });
      return json({ received: true, credited: false, reason: fundError.message }, 200);
    }
    return json({ received: true, ...funded }, 200);
  }

  /* Gross charge normally; Paystack's signed requested_amount only when the
     extra is provably Paystack's own fee on a payment for this order (see
     orderSettlementNaira). The exact orders.total check inside the RPC, and
     its reference/order/owner binding (0079), still decide. */
  const settle = orderSettlementNaira(event, orderCode);

  const { data: result, error } = await admin.rpc("settle_order_payment", {
    p_order_code: orderCode,
    p_provider: "paystack",
    p_reference: reference,
    p_amount: settle.amount,                  // verified against orders.total inside
    p_currency: String(data?.currency ?? "NGN"),
    p_gateway_status: gatewayStatus,
    p_source: "webhook",
    p_raw: event,
  });

  if (error) {
    /* An amount mismatch raises here. 200 on purpose: the payload is
       authentic and retrying cannot fix it, and the attempt is already
       recorded in payment_events with status 'mismatch'. */
    console.error("settlement refused", { orderCode, reference, basis: settle.basis, message: error.message });
    return json({ received: true, settled: false, reason: error.message }, 200);
  }

  return json({ received: true, ...result }, 200);
});
