/* ==========================================================================
   Kandy's Treats — Admin finance data access
   --------------------------------------------------------------------------
   Read-only. Every call is a SECURITY DEFINER RPC that re-checks is_manager()
   server-side, so hiding the nav item is decoration and the database is the
   boundary.

   Nothing here writes. The one mutating capability Finance offers — a refund —
   goes through the EXISTING admin_refund_order RPC, which already enforces
   admin+ and is idempotent. No second refund path is created, and no
   JavaScript ever touches paid, payment_status, payment_ref or a wallet
   balance directly.
   ========================================================================== */

import { supabase, errorMessage } from "./supabase.js";

export const SEVERITY = ["critical", "warning", "info"];

export const EVENT_STATUSES = [
  { value: "all",       label: "All events" },
  { value: "success",   label: "Successful" },
  { value: "failed",    label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "mismatch",  label: "Amount rejected" },
  /* A payment for an order that was already paid. Not a harmless replay:
     same-reference replays never reach this table. Review for a refund. */
  { value: "ignored",   label: "Needs review — possible duplicate payment" }
];

export const adminFinanceService = {
  SEVERITY,
  EVENT_STATUSES,

  async overview() {
    const { data, error } = await supabase.rpc("admin_finance_overview");
    if (error) throw error;
    return data;
  },

  /**
   * Paid, non-refunded order value per Lagos day / week / month
   * (admin_sales_series, 0082). Read-only; manager+ server-side.
   * @param {"day"|"week"|"month"} grain
   */
  async salesSeries(grain = "day") {
    const { data, error } = await supabase.rpc("admin_sales_series", { p_grain: grain });
    if (error) throw error;
    return data;
  },

  async reconciliation({ limit = 200 } = {}) {
    const { data, error } = await supabase.rpc("admin_reconciliation", { p_limit: limit });
    if (error) throw error;
    return data || [];
  },

  /** Findings the owner checked and resolved (with who / when / note). */
  async resolvedFindings({ limit = 100 } = {}) {
    const { data, error } = await supabase.rpc("admin_reconciliation_resolved", { p_limit: limit });
    if (error) throw error;
    return data || [];
  },

  /** Owner only. Records that a finding was checked; changes no order or money. */
  async resolveFinding(issue, key, note) {
    const { error } = await supabase.rpc("admin_reconciliation_resolve", { p_issue: issue, p_key: key, p_note: note });
    if (error) throw error;
  },

  async reopenFinding(issue, key) {
    const { error } = await supabase.rpc("admin_reconciliation_reopen", { p_issue: issue, p_key: key });
    if (error) throw error;
  },

  async paymentEvents({ search = "", status = "all", limit = 50, offset = 0 } = {}) {
    const { data, error } = await supabase.rpc("admin_payment_events", {
      p_search: search, p_status: status, p_limit: limit, p_offset: offset
    });
    if (error) throw error;
    return data || { total: 0, rows: [] };
  },

  /**
   * Wallet overview. Read-only by construction: wallets and
   * wallet_transactions carry no client write policy at all, so this can only
   * ever read. Moving a balance is admin_wallet_transfer (owner only).
   */
  async wallets({ limit = 50 } = {}) {
    const { data, error } = await supabase
      .from("wallets")
      .select("user_id, balance, locked_balance, available_balance, currency, status, updated_at")
      .order("balance", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data || [];
  },

  async walletTransactions({ userId, limit = 20 } = {}) {
    let q = supabase
      .from("wallet_transactions")
      .select("id, user_id, type, reason, amount, balance_after, reference, description, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (userId) q = q.eq("user_id", userId);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  },

  /**
   * Customer wallet directory (0084). Owner/admin only — the RPC refuses
   * anyone else before reading a row. Names, contact details, balances and
   * per-category ledger totals, plus whole-ledger reconciliation figures.
   * filter: activity | balance | attempts | mismatch | all.
   */
  async walletDirectory({ search = "", filter = "activity", limit = 50, offset = 0 } = {}) {
    const { data, error } = await supabase.rpc("admin_wallet_directory", {
      p_search: search || null, p_filter: filter, p_limit: limit, p_offset: offset
    });
    if (error) throw error;
    return data;
  },

  /** One customer's complete wallet ledger and unfinished top-ups. Audited server-side. */
  async walletHistory(userId) {
    const { data, error } = await supabase.rpc("admin_wallet_history", { p_user_id: userId });
    if (error) throw error;
    return data;
  },

  /**
   * Move money between a customer's wallet and the OWNER's own wallet
   * (admin_wallet_transfer, owner only). delta > 0 credits the customer from
   * the owner's wallet; delta < 0 debits the customer into it. Both legs are
   * written to the ledger and the audit log in one transaction; neither
   * wallet can go below zero. Amounts are whole naira.
   */
  async adjustWallet(userId, delta, reason) {
    const { data, error } = await supabase.rpc("admin_wallet_transfer", {
      p_user_id: userId, p_delta: Math.trunc(Number(delta)), p_reason: String(reason || "")
    });
    if (error) throw error;
    return data;
  },

  /** The signed-in owner's own Kandy's wallet balance (readable by managers). */
  async ownBalance() {
    const { data: auth } = await supabase.auth.getUser();
    if (!auth || !auth.user) return null;
    const { data, error } = await supabase.from("wallets").select("balance")
      .eq("user_id", auth.user.id).maybeSingle();
    if (error) throw error;
    return data ? Number(data.balance) || 0 : 0;
  },

  /** The EXISTING refund RPC. Admin+ enforced inside; idempotent; audited. */
  async refund(orderCode, reason) {
    const { data, error } = await supabase.rpc("admin_refund_order", {
      p_order_code: orderCode, p_reason: reason || ""
    });
    if (error) throw error;
    return data;
  },

  /**
   * Deliberate, meaningful actions only — never a repaint. The action name is
   * whitelisted server-side, so this cannot be used to forge an audit entry
   * for something that did not happen.
   */
  async logAction(action, summary, detail) {
    try {
      await supabase.rpc("admin_log_finance", {
        p_action: action, p_summary: summary || "", p_detail: detail || {}
      });
    } catch (e) { /* audit is best-effort; it must never block the view */ }
  },

  naira(v) {
    return "₦" + Number(v || 0).toLocaleString("en-NG");
  }
};

export { errorMessage };
