/* ==========================================================================
   utilities-purchase — open a server-priced purchase, pay from the Utility wallet
   --------------------------------------------------------------------------
   POST { service, provider, account, amount?, variationCode?, meterType?,
          phone?, customerName? }
   → { reference, paidWith: "wallet", balance, amount, fee, total }

   PRICE IS DECIDED HERE, NEVER BY THE BROWSER:
   - airtime / electricity: the customer chooses the amount; the database
     enforces the per-service min/max (utility_settings).
   - data / cable / internet: the browser sends only a plan CODE. The price
     is read from the provider's live catalogue on the server; any amount the
     browser sends is ignored.
   - the service fee comes from utility_settings inside utility_open().
   Nothing is bought from the provider until the Utility wallet has been
   debited for the exact total (utility_pay_from_wallet). Paystack is not
   used for utilities; it remains for food orders and Kandy's wallet.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, CORS } from "../_shared/paystack.ts";
import { Service } from "../_shared/bills.ts";
import { createProvider } from "../_shared/providers.ts";
import { priced } from "../_shared/pricing.ts";
import { cleanAccount, deliver, localPhone, serviceClient, SERVICES } from "../_shared/utilities.ts";

const provider = createProvider();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!provider.configured()) return json({ error: "Utility payments are not configured.", code: "PAYMENTS_UNAVAILABLE" }, 503);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: auth } = await asCaller.auth.getUser();
  /* Guests (anonymous sessions) have no email and may pay too. */
  if (!auth?.user) return json({ error: "Please sign in to pay." }, 401);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }

  const service = String(b.service ?? "") as Service;
  const prov = String(b.provider ?? "");
  if (!(SERVICES as readonly string[]).includes(service) || !provider.supports(service, prov)) {
    return json({ error: "Unknown service or provider." }, 400);
  }

  const contact = localPhone(b.phone);
  let account = "";
  let amount = 0;
  let variationCode: string | null = null;
  let productName: string | null = null;
  let meterType: string | null = null;
  let providerAmount: number | null = null;

  if (service === "airtime" || service === "data") {
    account = localPhone(b.account);
    if (!account) return json({ error: "Enter a valid Nigerian phone number." }, 400);
  } else {
    account = cleanAccount(service, b.account);
    if (account.length < 6) return json({ error: "Check the account number and try again." }, 400);
    if (!contact) return json({ error: "Enter a valid phone number for your receipt." }, 400);
  }

  if (service === "airtime" || service === "electricity") {
    amount = Math.floor(Number(b.amount));
    if (!Number.isFinite(amount) || amount <= 0) return json({ error: "Enter an amount." }, 400);
    if (service === "electricity") meterType = b.meterType === "postpaid" ? "postpaid" : "prepaid";
    productName = service === "electricity" ? `${meterType} meter` : null;
  } else {
    variationCode = String(b.variationCode ?? "").slice(0, 80);
    const db0 = serviceClient();
    const plans = await priced(db0, service, prov, await provider.variations(service, prov));
    const plan = plans.find((p) => p.code === variationCode);
    if (!plan) return json({ error: "That plan is no longer available. Please choose again." }, 409);
    amount = plan.price;                       // ← the owner's price, never the browser's
    providerAmount = plan.cost;                // ← what the provider is paid
    productName = plan.name;
  }

  const db = serviceClient();
  const { data: opened, error } = await db.rpc("utility_open", {
    p_user_id: auth.user.id,
    p_service: service,
    p_provider: prov,
    p_biller_code: account,
    p_amount: amount,
    p_variation_code: variationCode,
    p_product_name: productName,
    p_meter_type: meterType,
    p_contact_phone: contact || (service === "airtime" || service === "data" ? account : null),
    p_customer_name: b.customerName ? String(b.customerName).slice(0, 160) : null,
  });
  if (error) {
    const msg = String(error.message || "");
    const unavailable = /not live|not available/i.test(msg);
    return json({ error: msg || "Could not start this purchase.", code: unavailable ? "PAYMENTS_UNAVAILABLE" : "INVALID_REQUEST" },
      unavailable ? 503 : 400);
  }

  /* Record the provider's cost before delivery reads the row. */
  if (providerAmount !== null) {
    const { error: costErr } = await db.from("utility_transactions")
      .update({ provider_amount: providerAmount }).eq("reference", opened.reference);
    if (costErr) console.warn("[utilities-purchase] provider_amount not saved", opened.reference, costErr.message);
  }

  /* The Utility wallet is the only way to pay: debit and mark paid in one
     database transaction, then deliver in the background. The browser goes
     straight to the receipt. */
  const { data: paid, error: payErr } = await db.rpc("utility_pay_from_wallet", {
    p_user_id: auth.user.id, p_reference: opened.reference,
  });
  if (payErr) return json({ error: "Could not take payment from your Utility wallet.", code: "INVALID_REQUEST" }, 400);
  if (paid?.status === "insufficient_funds") {
    return json({ error: "Your Utility wallet balance is not enough for this purchase.", code: "INSUFFICIENT_FUNDS",
      balance: paid.balance, required: paid.required }, 402);
  }
  if (paid?.status === "wallet_frozen") {
    return json({ error: "Your Utility wallet is unavailable. Please contact support.", code: "WALLET_UNAVAILABLE" }, 403);
  }
  if (paid?.deliver) {
    const job = deliver(db, provider, opened.reference).catch((e) => console.error("wallet deliver", opened.reference, e));
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(job); else await job;
  }
  return json({ ...opened, paidWith: "wallet", balance: paid?.balance ?? null });
});
