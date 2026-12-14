/* ==========================================================================
   utilities-catalogue — live plans/packages for one provider
   --------------------------------------------------------------------------
   POST { service: "data"|"cable"|"internet", provider: "mtn"|"dstv"|… }
   → { variations: [{ code, name, price, category, volume, validity }] }

   Read-only and public (anyone browsing Utilities may see prices). Results
   are cached per function instance for 10 minutes so a busy page doesn't
   hammer the provider.
   ========================================================================== */
import { json, CORS } from "../_shared/paystack.ts";
import { Service } from "../_shared/bills.ts";
import { createProvider } from "../_shared/providers.ts";
import { priced } from "../_shared/pricing.ts";
import { serviceClient } from "../_shared/utilities.ts";

const provider = createProvider();
const cache = new Map<string, { at: number; data: unknown }>();
const TTL = 10 * 60 * 1000;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!provider.configured()) return json({ error: "Utilities are not configured." }, 503);

  let body: { service?: string; provider?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const service = String(body.service ?? "") as Service;
  const prov = String(body.provider ?? "");
  if (!["data", "cable", "internet", "electricity"].includes(service) || !provider.supports(service, prov)) {
    return json({ error: "Unknown service or provider." }, 400);
  }

  /* The provider's list is cached; the owner's prices (Admin → Utilities →
     Plan prices) are applied on every request so a change shows at once. */
  const key = service + ":" + prov;
  const hit = cache.get(key);
  let raw = hit && Date.now() - hit.at < TTL ? (hit.data as Awaited<ReturnType<typeof provider.variations>>) : null;
  if (!raw) {
    raw = await provider.variations(service, prov);
    if (!raw.length) return json({ error: "Plans are unavailable right now." }, 502);
    cache.set(key, { at: Date.now(), data: raw });
  }
  const list = await priced(serviceClient(), service, prov, raw);
  /* The provider cost stays on the server. */
  const variations = list.map(({ cost: _cost, ...v }) => v);
  return json({ service, provider: prov, variations });
});
