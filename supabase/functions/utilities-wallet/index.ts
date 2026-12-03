/* ==========================================================================
   utilities-wallet — top up the Utility wallet with a one-time account number
   --------------------------------------------------------------------------
   POST { action: "fund", amount }          amount = what the wallet should receive
     → { reference, amount, feeAdded, transfer, status, account: { number, name, bank }, expiresAt }
   The one-time account asks for `transfer` = amount + Nyra's funding fee (₦70).
   A fresh Nyra one-time (dynamic) account for exactly that amount, valid for
   30 minutes. The customer transfers; the signed Nyra webhook credits the
   wallet (utilities-nyra-webhook → utility_wallet_fund). The browser follows
   it with my_utility_funding(reference).

   Moving money from Kandy's wallet doesn't come through here: the browser
   calls transfer_to_utility_wallet() directly.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, CORS } from "../_shared/paystack.ts";
import { nyraCollect } from "../_shared/nyra-collect.ts";
import { localPhone, serviceClient } from "../_shared/utilities.ts";

const nyra = nyraCollect();
const EXPIRES_IN = 30 * 60;   // seconds

/* What the customer sees when Nyra refuses: never Nyra's raw wording. */
function friendly(status: number, message: string) {
  if (/bvn|nin/i.test(message)) {
    return "We can't create a transfer account for you right now. You can add money from your Kandy's wallet instead.";
  }
  if (status === 0 || status >= 500) return "Our payment partner isn't responding. Please try again in a minute.";
  return "We couldn't create an account number right now. Please try again, or add money from your Kandy's wallet.";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: auth } = await asCaller.auth.getUser();
  const user = auth?.user;
  if (!user) return json({ error: "Please sign in." }, 401);

  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* empty body */ }
  if (b.action !== "fund") return json({ error: "Unknown action." }, 400);
  if (!nyra.configured()) return json({ error: "Wallet funding is not configured.", code: "PAYMENTS_UNAVAILABLE" }, 503);

  const db = serviceClient();
  const { data: opened, error } = await db.rpc("utility_wallet_funding_open", {
    p_user_id: user.id, p_amount: Math.floor(Number(b.amount)),
  });
  if (error) {
    const msg = String(error.message || "");
    return json({ error: msg || "Could not start this top-up.", code: /not live/i.test(msg) ? "PAYMENTS_UNAVAILABLE" : "INVALID_REQUEST" },
      /not live/i.test(msg) ? 503 : 400);
  }

  const { data: prof } = await db.from("profiles").select("display_name, phone").eq("id", user.id).maybeSingle();
  const name = String(prof?.display_name || user.user_metadata?.full_name || user.email?.split("@")[0] || "Kandy's customer").trim();
  const phone = localPhone(prof?.phone);
  const made = await nyra.createDynamicAccount({
    /* The customer sends amount + funding fee; Nyra keeps its fee and the
       wallet receives exactly `amount` (utility_wallet_fund credits what Nyra settles). */
    externalRef: opened.reference, amount: opened.transfer ?? opened.amount, expiresIn: EXPIRES_IN, name,
    email: user.email ?? null, phone: phone ? "+234" + phone.slice(1) : null,
  });
  if (!made.ok) {
    console.warn(`[utilities-wallet] Nyra refused one-time account (${made.status}): ${made.message.slice(0, 200)}`);
    await db.rpc("utility_wallet_funding_fail", { p_reference: opened.reference, p_error: `${made.status} ${made.message}` });
    return json({ error: friendly(made.status, made.message), code: "FUNDING_UNAVAILABLE" }, 502);
  }

  const { data: saved, error: saveErr } = await db.rpc("utility_wallet_funding_set_account", {
    p_reference: opened.reference, p_number: made.number, p_name: made.name, p_bank: made.bank,
    p_nyra_id: made.id, p_expires_at: made.expiresAt ?? new Date(Date.now() + EXPIRES_IN * 1000).toISOString(),
  });
  if (saveErr || !saved) return json({ error: "Could not save your account number." }, 500);
  return json(saved);
});
