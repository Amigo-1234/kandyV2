/* ==========================================================================
   Kandy's Treats — Utilities data access (customer side)
   --------------------------------------------------------------------------
   Thin wrappers over migration 0088's customer RPCs and the utilities Edge
   Functions. No price, fee or status is decided here: the server prices
   every purchase and Paystack's signed webhook settles it.
   ========================================================================== */

import { supabase } from "./supabase.js";

async function invoke(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    /* supabase-js wraps non-2xx replies; read the function's own message. */
    let detail = null;
    try { detail = await error.context?.json?.(); } catch (_) { /* not JSON */ }
    const e = /** @type {Error & { code?: string }} */ (new Error((detail && detail.error) || error.message || "Request failed"));
    e.code = (detail && detail.code) || (error.context?.status === 503 ? "PAYMENTS_UNAVAILABLE" : "NETWORK");
    throw e;
  }
  return data;
}

export const utilitiesService = {
  /** { live, provider, services: { airtime: { enabled, fee, min, max }, … } } */
  async publicSettings() {
    const { data, error } = await supabase.rpc("utility_public_settings");
    if (error) throw error;
    return data;
  },

  /** Live plans/packages for one provider. */
  async variations(service, provider) {
    const data = await invoke("utilities-catalogue", { service, provider });
    return data.variations || [];
  },

  async verify(payload) {
    return invoke("utilities-verify", payload);
  },

  /** Opens a server-priced purchase paid from the Utility wallet; returns { reference, paidWith, balance, amount, fee, total }. */
  async purchase(payload) {
    return invoke("utilities-purchase", payload);
  },

  /** { balance, status, account|null, kandyBalance, transferFee, transferMin, live, recent[] } */
  async wallet() {
    const { data, error } = await supabase.rpc("my_utility_wallet");
    if (error) throw error;
    return data;
  },

  /** Start a top-up: a one-time account number for exactly this amount. */
  async fund(amount) {
    return invoke("utilities-wallet", { action: "fund", amount });
  },

  /** Follow a top-up: { status: pending|paid|expired|failed, account, amount, credited, expiresAt }. */
  async funding(reference) {
    const { data, error } = await supabase.rpc("my_utility_funding", { p_reference: reference });
    if (error) throw error;
    return data;
  },

  /** Move money from Kandy's wallet. requestId makes a retry/double tap harmless. */
  async transfer(amount, requestId) {
    const { data, error } = await supabase.rpc("transfer_to_utility_wallet", { p_amount: amount, p_request_id: requestId });
    if (error) {
      const e = /** @type {Error & { code?: string }} */ (new Error(String(error.message || "Transfer failed")));
      e.code = /not live/i.test(error.message || "") ? "PAYMENTS_UNAVAILABLE" : "INVALID_REQUEST";
      throw e;
    }
    return data;
  },

  async history(service) {
    const { data, error } = await supabase.rpc("my_utility_transactions", { p_service: service || null, p_limit: 50 });
    if (error) throw error;
    return data || [];
  },

  async transaction(reference) {
    const { data, error } = await supabase.rpc("my_utility_transaction", { p_reference: reference });
    if (error) throw error;
    return data;
  }
};
