/* ==========================================================================
   Kandy's Treats — Admin utilities data access
   --------------------------------------------------------------------------
   Reads: SECURITY DEFINER RPCs from migration 0088 that re-check the role
   in the database (staff+ for the list, managers for money and settings).
   Actions: the utilities-admin Edge Function, which re-checks the caller is
   a manager before using its own powers. No JavaScript here can mark a
   purchase delivered, change an amount, or refund a delivered purchase.
   ========================================================================== */

import { supabase } from "./supabase.js";

export const STATUS_FILTERS = [
  { value: "all",       label: "All" },
  { value: "attention", label: "Needs attention" },
  { value: "delivered", label: "Delivered" },
  { value: "pending",   label: "Pending" },
  { value: "failed",    label: "Failed" },
  { value: "refunded",  label: "Refunded" }
];

/* Each call names its RPC literally, so tests/preview-guard.cjs can see
   exactly which database functions the admin uses. */
const unwrap = ({ data, error }) => { if (error) throw error; return data; };

async function act(body) {
  const { data, error } = await supabase.functions.invoke("utilities-admin", { body });
  if (error) {
    let detail = null;
    try { detail = await error.context?.json?.(); } catch (_) { /* not JSON */ }
    throw new Error((detail && detail.error) || error.message || "Action failed");
  }
  return data;
}

export const adminUtilitiesService = {
  STATUS_FILTERS,

  async list({ status = "all", service = "all", search = "", limit = 50, offset = 0 } = {}) {
    return unwrap(await supabase.rpc("admin_utility_transactions", {
      p_status: status, p_service: service, p_search: search || null, p_limit: limit, p_offset: offset
    }));
  },
  async detail(reference) { return unwrap(await supabase.rpc("admin_utility_transaction", { p_reference: reference })); },
  /**
   * Utilities overview for an explicit date range. `from`/`to` are ISO strings
   * (or null). null `from` means "from the beginning"; null `to` means "up to
   * now". The caller computes Africa/Lagos calendar-day boundaries so Today,
   * Yesterday and All time each mean exactly that.
   */
  async overview({ from = null, to = null } = {}) {
    return unwrap(await supabase.rpc("admin_utility_overview", { p_from: from, p_to: to }));
  },
  async settings() { return unwrap(await supabase.rpc("admin_utility_settings")); },
  async save(service, enabled, fee) {
    return unwrap(await supabase.rpc("admin_utility_save", { p_service: service, p_enabled: enabled, p_fee: fee }));
  },
  async setLive(live) { return unwrap(await supabase.rpc("admin_utility_set_live", { p_live: live })); },

  /** Every plan with its provider cost, the owner's price and visibility. */
  plans(provider, service = "data") { return act({ action: "plans", service, provider }); },
  /** rows: [{ code, sell_price: number | null, enabled: boolean }] */
  async savePlans(provider, rows, service = "data") {
    return unwrap(await supabase.rpc("admin_utility_plan_save", { p_service: service, p_provider: provider, p_rows: rows }));
  },

  recheck(reference) { return act({ action: "recheck", reference }); },
  refund(reference) { return act({ action: "refund", reference }); },
  balance() { return act({ action: "balance" }); }
};
