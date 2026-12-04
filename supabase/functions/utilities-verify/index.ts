/* ==========================================================================
   utilities-verify — confirm the meter / smartcard owner before paying
   --------------------------------------------------------------------------
   POST { service: "electricity"|"cable"|"internet", provider, account, meterType? }
   → { status: "verified", customer: { name, address?, detail? } } | { status: "not_found" }

   Signed-in customers only (verify_jwt = true and a real user is required),
   so the provider's lookup can't be scraped anonymously.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, CORS } from "../_shared/paystack.ts";
import { Service } from "../_shared/bills.ts";
import { createProvider } from "../_shared/providers.ts";
import { cleanAccount } from "../_shared/utilities.ts";

const provider = createProvider();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!provider.configured()) return json({ status: "unavailable", message: "Verification is not configured." }, 503);

  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: auth } = await asCaller.auth.getUser();
  if (!auth?.user) return json({ error: "Please sign in to continue." }, 401);

  let body: { service?: string; provider?: string; account?: string; meterType?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const service = String(body.service ?? "") as Service;
  const prov = String(body.provider ?? "");
  const account = cleanAccount(service, body.account);
  const meterType = body.meterType === "postpaid" ? "postpaid" : "prepaid";

  if (!["electricity", "cable", "internet"].includes(service) || !provider.supports(service, prov)) {
    return json({ error: "Unknown service or provider." }, 400);
  }
  if (account.length < 6) return json({ error: "Check the number and try again." }, 400);

  return json(await provider.verify(service, prov, account, meterType));
});
