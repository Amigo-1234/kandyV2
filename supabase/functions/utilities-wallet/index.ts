/* ==========================================================================
   utilities-wallet — the customer's Utility wallet account number
   --------------------------------------------------------------------------
   POST { action: "account" }
     → { number, name, bank }   the customer's own Nyra account number.
   Created once, on the customer's request (Nyra charges a one-time fee per
   account), then returned from the database on every later call.

   Moving money from Kandy's wallet doesn't come through here: the browser
   calls transfer_to_utility_wallet() directly, which reads the caller from
   their session and the fee from utility_config.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, CORS } from "../_shared/paystack.ts";
import { nyraCollect } from "../_shared/nyra-collect.ts";
import { localPhone, serviceClient } from "../_shared/utilities.ts";

const nyra = nyraCollect();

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
  if (b.action !== "account") return json({ error: "Unknown action." }, 400);

  const db = serviceClient();
  const { data: cfg } = await db.from("utility_config").select("live").maybeSingle();
  if (!cfg?.live) return json({ error: "Utilities are not live yet.", code: "PAYMENTS_UNAVAILABLE" }, 503);

  const { data: acc, error } = await db.rpc("utility_wallet_account", { p_user_id: user.id });
  if (error) return json({ error: "Could not load your wallet." }, 500);
  if (acc?.number) return json({ number: acc.number, name: acc.name, bank: acc.bank });

  if (!nyra.configured()) return json({ error: "Wallet funding is not configured.", code: "PAYMENTS_UNAVAILABLE" }, 503);

  const { data: prof } = await db.from("profiles").select("display_name, phone").eq("id", user.id).maybeSingle();
  const name = String(prof?.display_name || user.user_metadata?.full_name || user.email?.split("@")[0] || "Kandy's customer").trim();
  const phone = localPhone(prof?.phone);
  const made = await nyra.createStaticAccount({
    externalRef: acc.externalRef, name,
    email: user.email ?? null,
    phone: phone ? "+234" + phone.slice(1) : null,
  });
  if (!made.ok) {
    return json({ error: made.message, code: made.status >= 500 || made.status === 0 ? "NETWORK" : "INVALID_REQUEST" }, 502);
  }

  const { data: saved, error: saveErr } = await db.rpc("utility_wallet_set_account", {
    p_user_id: user.id, p_number: made.number, p_name: made.name, p_bank: made.bank, p_nyra_id: made.id,
  });
  if (saveErr) return json({ error: "Could not save your account number." }, 500);
  return json({ number: saved.number, name: saved.name, bank: saved.bank });
});
