/* ==========================================================================
   Plan prices set by the owner (Admin → Utilities → Plan prices)
   --------------------------------------------------------------------------
   The provider's catalogue says what a plan COSTS Kandy's. utility_plan_prices
   says what the customer PAYS (sell_price) and whether the plan is shown at
   all. A plan with no row, or a row with a null sell_price, sells at cost.
   ========================================================================== */
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { Variation } from "./bills.ts";

export interface PricedVariation extends Variation { cost: number }
interface Override { sell_price: number | null; enabled: boolean }

const TTL = 30 * 1000;
const cache = new Map<string, { at: number; map: Map<string, Override> }>();

async function overrides(db: SupabaseClient, service: string, provider: string): Promise<Map<string, Override>> {
  const key = service + ":" + provider;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.map;
  const { data, error } = await db.from("utility_plan_prices")
    .select("plan_code, sell_price, enabled").eq("service", service).eq("provider", provider);
  /* Prices unreadable: fail safe by selling at cost rather than not at all. */
  if (error) { console.warn(`[pricing] ${key}: ${error.message}`); return new Map(); }
  const map = new Map<string, Override>();
  for (const r of data ?? []) map.set(String(r.plan_code), { sell_price: r.sell_price, enabled: r.enabled !== false });
  cache.set(key, { at: Date.now(), map });
  return map;
}

/** Customer-facing list: hidden plans removed, price = the owner's price. */
export async function priced(db: SupabaseClient, service: string, provider: string, list: Variation[]): Promise<PricedVariation[]> {
  const map = await overrides(db, service, provider);
  const out: PricedVariation[] = [];
  for (const v of list) {
    const o = map.get(v.code);
    if (o && !o.enabled) continue;
    out.push({ ...v, cost: v.price, price: o?.sell_price ?? v.price });
  }
  return out;
}

/** Admin list: every plan with its cost, the owner's price and visibility. */
export async function forAdmin(db: SupabaseClient, service: string, provider: string, list: Variation[]) {
  cache.delete(service + ":" + provider);            // admins always see the latest save
  const map = await overrides(db, service, provider);
  return list.map((v) => {
    const o = map.get(v.code);
    return { code: v.code, name: v.name, category: v.category ?? null, cost: v.price,
             sellPrice: o?.sell_price ?? null, enabled: o ? o.enabled : true };
  });
}
