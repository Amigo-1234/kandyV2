/* ==========================================================================
   Kandy's Treats — Admin → Utilities
   --------------------------------------------------------------------------
   Transactions (staff+), Overview and Settings (managers). Rendering only:
   every read is a role-checked RPC and every action goes through the
   utilities-admin Edge Function (js/services/admin-utilities.js).

   While KT.config.utilities.backend is false (migration 0088 not applied
   yet) this shows a setup checklist instead of calling the database.
   ========================================================================== */
(function (KT) {
  "use strict";

  /* Never show a provider's own price inside a plan name (e.g. "- N3,395.00"). */
  function cleanPlanName(s) {
    return String(s == null ? "" : s).replace(/\s*[-–—:@]?\s*(?:\b(?:NGN|N)(?=\s?\d)|₦)\s?\d[\d,]*(?:\.\d+)?/gi, "")
      .replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/\s*[-–—:]\s*$/, "").trim();
  }

  KT.admin = KT.admin || {};

  var svc = null;
  var gen = 0;
  var searchTimer = null;
  var ctx = { role: "staff" };
  var state = null;

  var SERVICES = [
    ["airtime", "Airtime", "phone"], ["data", "Data", "signal"], ["electricity", "Electricity", "bolt"],
    ["cable", "Cable TV", "tv"], ["internet", "Internet", "globe"]
  ];
  var SERVICE_LABEL = {}; var SERVICE_ICON = {};
  SERVICES.forEach(function (s) { SERVICE_LABEL[s[0]] = s[1]; SERVICE_ICON[s[0]] = s[2]; });

  var STATUS = {
    paid:           ["Paid — delivering", "warn"],
    processing:     ["Processing", "warn"],
    pending:        ["Pending with provider", "warn"],
    delivered:      ["Delivered", "good"],
    failed:         ["Failed — refund due", "bad"],
    refund_pending: ["Refund in progress", "warn"],
    refunded:       ["Refunded", "muted"],
    refund_failed:  ["Refund failed", "bad"],
    mismatch:       ["Amount mismatch", "bad"],
    payment_failed: ["Payment failed", "muted"],
    expired:        ["Abandoned", "muted"]
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function naira(n) { return KT.naira(Math.round(Number(n || 0))); }
  function when(v) {
    if (!v) return "—";
    var d = new Date(v);
    return isNaN(d.getTime()) ? "—" : d.toLocaleString("en-NG", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  function isManager() { return ctx.role === "admin" || ctx.role === "owner"; }

  /* Africa/Lagos is UTC+1 with no daylight saving, so a fixed offset gives the
     right calendar-day boundary without pulling in a timezone library. Mirrors
     admin-orders.js lagosDayStart so "today" means the same thing everywhere. */
  var LAGOS_OFFSET_MS = 60 * 60 * 1000;
  function lagosDayStart(daysBack) {
    var lagos = new Date(Date.now() + LAGOS_OFFSET_MS);
    var midnight = Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(),
      lagos.getUTCDate() - (daysBack || 0));
    return new Date(midnight - LAGOS_OFFSET_MS);
  }
  function iso(d) { return d ? d.toISOString() : null; }

  /* Each range resolves to an inclusive-from / exclusive-to pair (or null for
     "no bound"), so Today, Yesterday and All time are exact, not trailing. */
  var OV_RANGES = [
    { id: "today",     label: "Today",      from: function () { return lagosDayStart(0); }, to: function () { return null; } },
    { id: "yesterday", label: "Yesterday",  from: function () { return lagosDayStart(1); }, to: function () { return lagosDayStart(0); } },
    { id: "7d",        label: "Last 7 days",  from: function () { return lagosDayStart(6); },  to: function () { return null; } },
    { id: "30d",       label: "Last 30 days", from: function () { return lagosDayStart(29); }, to: function () { return null; } },
    { id: "90d",       label: "Last 90 days", from: function () { return lagosDayStart(89); }, to: function () { return null; } },
    { id: "all",       label: "All time",   from: function () { return null; }, to: function () { return null; } }
  ];
  function ovRange(id) {
    for (var i = 0; i < OV_RANGES.length; i++) if (OV_RANGES[i].id === id) return OV_RANGES[i];
    return OV_RANGES[3];   /* default: last 30 days */
  }
  function badge(status) {
    var s = STATUS[status] || [status, "muted"];
    return '<span class="utadm-badge utadm-badge--' + s[1] + '">' + esc(s[0]) + "</span>";
  }
  function errText(e) {
    return (KT.services && KT.services.errorMessage) ? KT.services.errorMessage(e) : String((e && e.message) || e);
  }
  async function service() {
    if (!svc) svc = (await import("../services/admin-utilities.js")).adminUtilitiesService;
    return svc;
  }

  /* ---- Setup checklist (backend not switched on yet) -------------------- */

  function setupHTML() {
    var steps = [
      ["Nyra Wallet account", "Business verification (KYB) approved, VAS cashback enabled, and the float funded."],
      ["Create a NEW API secret", "In Nyra → Settings → Developer. Never send it by chat — it goes straight into Supabase."],
      ["Connect the database", "Apply migration 0088 (Utilities tables only; orders untouched)."],
      ["Deploy the server functions", "utilities-catalogue, -verify, -purchase, -requery, -admin, -nyra-webhook and the updated paystack-webhook."],
      ["Add the server secrets", "NYRA_CLIENT_ID, NYRA_SECRET_KEY, NYRA_WEBHOOK_SECRET, UTILITIES_REQUERY_SECRET."],
      ["Register the Nyra webhook", "…/functions/v1/utilities-nyra-webhook, with vas.electricity.completed and vas.payment.failed."],
      ["Small real test of each service", "₦100 airtime, a small data plan, ₦1,000 electricity, the cheapest TV bouquet."],
      ["Owner switches Utilities live", "Here, in Settings."]
    ];
    return '<div class="panel apanel">' +
      '<div class="utadm-setup">' +
        '<span class="utadm-setup__art">' + KT.icon("utilities", 30) + "</span>" +
        "<h2>Utilities backend not connected yet</h2>" +
        "<p>The customer screens are running in <strong>demo mode</strong>: no payments are taken and nothing is sent to a provider. " +
          "To start selling airtime, data and bills:</p>" +
        '<ol class="utadm-steps">' + steps.map(function (s) {
          return "<li><strong>" + esc(s[0]) + "</strong><span>" + esc(s[1]) + "</span></li>";
        }).join("") + "</ol>" +
        '<p class="utadm-note">Full details: docs/UTILITIES.md.</p>' +
      "</div></div>";
  }

  /* ---- Painting ----------------------------------------------------------- */

  function tabsHTML() {
    var tabs = [["transactions", "Transactions"]];
    if (isManager()) tabs.push(["overview", "Overview"], ["prices", "Plan prices"], ["settings", "Settings"]);
    return '<div class="fin__tabs" role="tablist">' + tabs.map(function (t) {
      var on = state.tab === t[0];
      return '<button type="button" role="tab" class="chip' + (on ? " is-active" : "") + '" aria-selected="' + on +
        '" data-ut-tab="' + t[0] + '">' + t[1] + "</button>";
    }).join("") + "</div>";
  }

  function headHTML() {
    var live = state.settings && state.settings.config && state.settings.config.live;
    var mode = state.settings
      ? (live ? '<span class="utadm-badge utadm-badge--good">Live</span>' : '<span class="utadm-badge utadm-badge--muted">Not live — demo mode</span>')
      : "";
    return '<header class="apage__head"><div><h1>Utilities ' + mode + "</h1>" +
      '<p class="apage__lede">Airtime, data, electricity, cable TV and internet purchases.' +
        (KT.env && KT.env.preview ? " <strong>Preview: view only — changes are switched off here.</strong>" : "") +
        "</p></div></header>";
  }

  function txRowHTML(t) {
    var open = state.openRef === t.reference;
    return '<li class="utadm-row' + (open ? " is-open" : "") + '">' +
      '<button type="button" class="utadm-row__main" data-ut-open="' + esc(t.reference) + '" aria-expanded="' + open + '">' +
        '<span class="utadm-row__icon">' + KT.icon(SERVICE_ICON[t.service] || "receipt", 18) + "</span>" +
        '<span class="utadm-row__what"><strong>' + esc(SERVICE_LABEL[t.service] || t.service) + " · " + esc(String(t.provider).toUpperCase()) +
          "</strong><small>" + esc(t.account) + (t.product ? " · " + esc(cleanPlanName(t.product)) : "") + "</small></span>" +
        '<span class="utadm-row__who"><strong>' + esc(t.customer || "—") + "</strong><small>" + esc(when(t.createdAt)) + "</small></span>" +
        '<span class="utadm-row__amt"><strong>' + naira(t.total) + "</strong>" +
          (t.fee ? "<small>incl. " + naira(t.fee) + " fee</small>" : "<small>&nbsp;</small>") + "</span>" +
        '<span class="utadm-row__status">' + badge(t.status) + "</span>" +
      "</button>" +
      (open ? '<div class="utadm-detail" data-ut-detail>' + detailHTML() + "</div>" : "") +
    "</li>";
  }

  function detailHTML() {
    var d = state.detail;
    if (state.detailLoading || !d) return KT.skeleton.lines(4);
    if (d.error) return '<p class="field__error">' + esc(d.error) + "</p>";
    var t = d.transaction;
    var facts = [
      ["Reference", t.reference], ["Customer name (provider)", t.customer_name || "—"],
      ["Contact phone", t.contact_phone || "—"], ["Amount", naira(t.amount)], ["Fee", naira(t.fee)],
      ["Paid", when(t.paid_at)], ["Delivered", when(t.delivered_at)],
      ["Provider cost", t.cost != null ? naira(t.cost) : "—"], ["Commission", t.commission != null ? naira(t.commission) : "—"],
      ["Attempts", t.attempts], ["Provider request", t.provider_request_id || "—"]
    ];
    if (t.token) facts.push(["Token / PIN", t.token]);
    if (t.last_error) facts.push(["Last error", t.last_error]);
    var acts = "";
    if (t.canAct) {
      if (["paid", "processing", "pending"].indexOf(t.status) !== -1) {
        acts += '<button type="button" class="btn btn--soft btn--sm" data-ut-act="recheck" data-ref="' + esc(t.reference) + '">' +
          KT.icon("history", 15) + "Recheck with provider</button>";
      }
      if (["failed", "refund_failed", "mismatch"].indexOf(t.status) !== -1) {
        acts += '<button type="button" class="btn btn--primary btn--sm" data-ut-act="refund" data-ref="' + esc(t.reference) + '">' +
          "Refund " + naira(t.amount + t.fee) + "</button>";
      }
    }
    return '<dl class="utadm-facts">' + facts.map(function (f) {
        return "<div><dt>" + esc(f[0]) + "</dt><dd>" + esc(f[1]) + "</dd></div>";
      }).join("") + "</dl>" +
      (acts ? '<div class="utadm-acts">' + acts + "</div>" : "") +
      '<h3 class="utadm-sub">Timeline</h3>' +
      '<ol class="utadm-events">' + (d.events || []).map(function (e) {
        return "<li><span>" + esc(when(e.at)) + "</span><strong>" + esc(e.kind.replace(/_/g, " ")) + "</strong>" +
          "<small>" + esc(e.source) + (e.status ? " → " + esc(e.status) : "") +
          (e.detail && e.detail.error ? " · " + esc(e.detail.error) : "") + "</small></li>";
      }).join("") + "</ol>";
  }

  function transactionsHTML() {
    var filters = '<div class="utadm-filters">' +
      '<div class="ochips" role="group" aria-label="Status">' + (svc ? svc.STATUS_FILTERS : []).map(function (f) {
        var on = state.status === f.value;
        return '<button type="button" class="chip' + (on ? " is-active" : "") + '" aria-pressed="' + on + '" data-ut-status="' + f.value + '">' + f.label + "</button>";
      }).join("") + "</div>" +
      '<div class="utadm-filters__row">' +
        '<select class="select" data-ut-service aria-label="Service"><option value="all">All services</option>' +
          SERVICES.map(function (s) { return '<option value="' + s[0] + '"' + (state.service === s[0] ? " selected" : "") + ">" + s[1] + "</option>"; }).join("") +
        "</select>" +
        '<input class="input" type="search" placeholder="Search reference, phone, meter or customer" value="' + esc(state.search) + '" data-ut-search>' +
      "</div></div>";
    var body;
    if (state.listLoading) body = KT.skeleton.lines(6);
    else if (state.listError) body = '<div class="empty"><h3>Couldn\'t load purchases</h3><p>' + esc(state.listError) + "</p></div>";
    else if (!state.list.rows.length) {
      body = '<div class="empty"><div class="empty__art">' + KT.icon("receipt", 30) + "</div><h3>No purchases here</h3>" +
        "<p>" + (state.status === "attention" ? "Nothing needs attention right now." : "Purchases will appear here once customers start buying.") + "</p></div>";
    } else {
      body = '<p class="fin__count">' + state.list.total + " purchase" + (state.list.total === 1 ? "" : "s") + "</p>" +
        '<ul class="utadm-list">' + state.list.rows.map(txRowHTML).join("") + "</ul>";
    }
    return '<div class="panel apanel">' + filters + body + "</div>";
  }

  function stat(label, value, tone) {
    return '<div class="astat' + (tone ? " astat--" + tone : "") + '"><p class="astat__label">' + esc(label) +
      '</p><p class="astat__value">' + esc(value) + "</p></div>";
  }

  function providerLabel(bal) {
    var n = (bal && bal.provider) || "nyra";
    return n === "nyra" ? "Nyra" : n === "vtpass" ? "VTpass" : n;
  }
  /** One provider's float for the overview tiles. */
  function balText(bal, which) {
    if (!bal || bal.loading) return "…";
    if (bal.error) return "—";
    if (bal.configured === false) return "Not set up";
    if (which === "sme") return !bal.sme ? "Not set up" : bal.sme.balance == null ? "Unavailable" : naira(bal.sme.balance);
    return bal.balance == null ? "Unavailable" : naira(bal.balance);
  }

  async function loadBalances() {
    state.balance = { loading: true }; paint();
    try { state.balance = await (await service()).balance(); } catch (err) { state.balance = { error: errText(err) }; }
    paint();
  }

  function overviewHTML() {
    var o = state.overview;
    if (!o) return '<div class="panel apanel">' + KT.skeleton.lines(5) + "</div>";
    if (o.error) return '<div class="panel apanel"><p class="field__error">' + esc(o.error) + "</p></div>";
    var bal = state.balance;
    return '<div class="panel apanel">' +
      '<div class="ochips utadm-ranges" role="group" aria-label="Date range">' +
        OV_RANGES.map(function (r) {
          return '<button class="chip' + (state.overviewRange === r.id ? " is-active" : "") +
            '" type="button" data-ut-range="' + r.id + '">' + esc(r.label) + "</button>";
        }).join("") +
      "</div>" +
      '<p class="fin__asof">' + esc(ovRange(state.overviewRange).label) +
        (state.overviewLoading ? " · updating…" : "") + "</p>" +
      '<div class="astat__grid">' +
        stat("Delivered", o.delivered) + stat("Sales value", naira(o.sales)) +
        stat("Service fees", naira(o.fees), "good") + stat("Provider cashback", naira(o.commission), "good") +
        stat("Needs attention", o.attention, o.attention ? "warn" : "") + stat("Refunded", o.refunded + " · " + naira(o.refundedAmount)) +
      "</div>" +
      '<h3 class="fin__section">By service</h3><div class="astat__grid">' +
        SERVICES.map(function (s) { return stat(s[1], (o.byService && o.byService[s[0]]) || 0); }).join("") +
      "</div>" +
      '<h3 class="fin__section">Customers\' Utility wallets</h3><div class="astat__grid">' +
        stat("Held by customers", naira(o.walletsTotal || 0) + (o.walletsCount ? " · " + o.walletsCount + " people" : "")) +
        stat("Funded by bank transfer", naira(o.bankFunding || 0)) +
        stat("Moved from Kandy's wallet", naira(o.kandyTransfers || 0)) +
        stat("Transfer fees earned", naira(o.transferFees || 0), "good") +
        stat("Top-up fees earned", naira(o.fundingMargin || 0), "good") +
      "</div>" +
      '<p class="fin__asof">Your provider wallets below must together hold at least what customers hold. ' +
        "Money moved from Kandy's wallet is not in a provider wallet until you top it up.</p>" +
      '<h3 class="fin__section">SME Plug <span>data</span></h3><div class="astat__grid">' +
        stat("SME Plug balance", balText(bal, "sme"), bal && bal.sme && bal.sme.balance != null && bal.sme.balance < 2000 ? "warn" : "") +
        stat("Data purchases delivered", (o.byService && o.byService.data) || 0) +
        stat("Profit on plans", naira(o.margin || 0), "good") +
      "</div>" +
      '<h3 class="fin__section">' + esc(providerLabel(bal)) + ' <span>airtime, electricity, cable</span></h3><div class="astat__grid">' +
        stat(providerLabel(bal) + " balance", balText(bal, "base")) +
      "</div>" +
      '<div class="utadm-balance">' +
        (bal && bal.error ? '<span class="field__error">' + esc(bal.error) + "</span>" : "") +
        ' <button type="button" class="btn btn--soft btn--sm" data-ut-balance>' + (bal && bal.loading ? KT.spinner(14) + " Checking…" : "Refresh balances") + "</button>" +
      "</div></div>";
  }

  function settingsHTML() {
    var s = state.settings;
    if (!s) return '<div class="panel apanel">' + KT.skeleton.lines(5) + "</div>";
    if (s.error) return '<div class="panel apanel"><p class="field__error">' + esc(s.error) + "</p></div>";
    var live = s.config && s.config.live;
    return '<div class="panel apanel">' +
      '<div class="utadm-live' + (live ? " is-live" : "") + '">' +
        "<div><strong>" + (live ? "Utilities are LIVE" : "Utilities are not live") + "</strong>" +
          "<p>" + (live ? "Customers can pay and receive airtime, data and bills."
                        : "Customers see the screens in demo mode; no payment can be taken.") + "</p></div>" +
        (s.canGoLive
          ? '<button type="button" class="btn ' + (live ? "btn--ghost" : "btn--primary") + '" data-ut-live="' + (!live) + '">' +
              (live ? "Switch off" : "Go live") + "</button>"
          : '<span class="utadm-note">Only the owner can switch this.</span>') +
      "</div>" +
      '<h3 class="fin__section">Services and fees</h3>' +
      '<p class="utadm-note">Fee is a flat amount added to each purchase to cover Paystack\'s charge. Changes apply to new purchases immediately.</p>' +
      '<div class="utadm-settings">' + (s.services || []).map(function (row) {
        return '<form class="utadm-svc" data-ut-save="' + esc(row.service) + '">' +
          '<span class="utadm-svc__name">' + KT.icon(SERVICE_ICON[row.service] || "receipt", 18) + esc(SERVICE_LABEL[row.service] || row.service) + "</span>" +
          '<label class="utadm-switch"><input type="checkbox" name="enabled"' + (row.enabled ? " checked" : "") + "><span>Available</span></label>" +
          '<label class="utadm-fee"><span>Fee ₦</span><input class="input" type="number" name="fee" min="0" max="5000" step="10" value="' + Number(row.fee) + '"></label>' +
          '<span class="utadm-svc__range">' + naira(row.min_amount) + "–" + naira(row.max_amount) + "</span>" +
          '<button type="submit" class="btn btn--soft btn--sm">Save</button>' +
        "</form>";
      }).join("") + "</div></div>";
  }

  /* ---- Plan prices (owner sets what customers pay) ---------------------- */

  var PRICE_NETS = [["mtn", "MTN"], ["airtel", "Airtel"], ["glo", "Glo"], ["9mobile", "9mobile"]];
  var PRICE_CATS = [["all", "All"], ["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"]];

  function planEdit(r) { return state.plans.dirty[r.code] || { sellPrice: r.sellPrice, enabled: r.enabled }; }
  function planShown(r) {
    var pl = state.plans, q = pl.q.trim().toLowerCase();
    if (pl.cat !== "all" && (r.category || "monthly") !== pl.cat) return false;
    return !q || r.name.toLowerCase().indexOf(q) !== -1;
  }
  function profitText(r, e) {
    var sell = e.sellPrice == null ? r.cost : e.sellPrice;
    var m = sell - r.cost;
    return '<span class="' + (m > 0 ? "utprice--up" : m < 0 ? "utprice--down" : "utprice--zero") + '">' +
      (m > 0 ? "+" : "") + naira(m) + "</span>";
  }

  function pricesHTML() {
    var pl = state.plans;
    var chips = '<div class="ochips" role="group" aria-label="Network">' + PRICE_NETS.map(function (n) {
      return '<button class="chip' + (pl.provider === n[0] ? " is-active" : "") + '" type="button" data-utp-net="' + n[0] + '">' + n[1] + "</button>";
    }).join("") + "</div>";
    var head = '<div class="panel apanel">' +
      '<p class="utadm-note">Set what customers pay for each data plan. <strong>Cost</strong> is what SME Plug charges you; ' +
      "the difference is your profit on every sale. Leave a price empty to sell at cost. Untick <strong>Show</strong> to hide a plan from customers.</p>" + chips;
    if (pl.error) return head + '<p class="field__error">' + esc(pl.error) + '</p><button class="btn btn--soft btn--sm" type="button" data-utp-reload>Try again</button></div>';
    if (pl.loading || !pl.rows) return head + KT.skeleton.lines(6) + "</div>";

    var rows = pl.rows.filter(planShown);
    var dirtyN = Object.keys(pl.dirty).length;
    return head +
      '<div class="utprice__tools">' +
        '<label class="field utprice__search"><span class="sr-only">Search plans</span>' +
          '<input class="input" type="search" data-utp-q value="' + esc(pl.q) + '" placeholder="Search plans, e.g. 1GB"></label>' +
        '<div class="ochips" role="group" aria-label="Validity">' + PRICE_CATS.map(function (c) {
          return '<button class="chip' + (pl.cat === c[0] ? " is-active" : "") + '" type="button" data-utp-cat="' + c[0] + '">' + c[1] + "</button>";
        }).join("") + "</div>" +
        '<div class="utprice__bulk"><span>Cost +</span><input class="input" type="number" min="0" step="10" inputmode="numeric" data-utp-markup value="' + esc(pl.markup) + '" placeholder="50">' +
          '<button class="btn btn--soft btn--sm" type="button" data-utp-apply>Apply to ' + rows.length + " shown</button></div>" +
      "</div>" +
      (rows.length
        ? '<div class="wtx-wrap"><table class="wtx utprice"><thead><tr><th>Plan</th><th class="num">Cost</th><th class="num">Your price (₦)</th><th class="num">Profit</th><th>Show</th></tr></thead><tbody>' +
          rows.map(function (r) {
            var e = planEdit(r);
            return '<tr data-utp-row="' + esc(r.code) + '" class="' + (e.enabled ? "" : "is-hidden") + (pl.dirty[r.code] ? " is-dirty" : "") + '">' +
              '<td data-l="Plan">' + esc(r.name) + "</td>" +
              '<td data-l="Cost" class="num">' + naira(r.cost) + "</td>" +
              '<td data-l="Your price" class="num"><input class="input utprice__input" type="number" min="1" step="1" inputmode="numeric" data-utp-price="' + esc(r.code) + '" value="' + (e.sellPrice == null ? "" : e.sellPrice) + '" placeholder="' + r.cost + '"></td>' +
              '<td data-l="Profit" class="num" data-utp-profit="' + esc(r.code) + '">' + profitText(r, e) + "</td>" +
              '<td data-l="Show"><input type="checkbox" data-utp-show="' + esc(r.code) + '"' + (e.enabled ? " checked" : "") + ' aria-label="Show ' + esc(r.name) + ' to customers"></td></tr>';
          }).join("") + "</tbody></table></div>"
        : '<p class="odetail__muted">No plans match.</p>') +
      '<div class="utprice__save">' +
        '<span data-utp-count>' + (dirtyN ? dirtyN + " unsaved change" + (dirtyN === 1 ? "" : "s") : "No unsaved changes") + "</span>" +
        '<button class="btn btn--ghost btn--sm" type="button" data-utp-discard' + (dirtyN ? "" : " disabled") + ">Discard</button>" +
        '<button class="btn btn--primary" type="button" data-utp-save' + (dirtyN ? "" : " disabled") + ">Save prices</button>" +
      "</div></div>";
  }

  async function loadPlans() {
    var pl = state.plans, want = pl.provider;
    pl.loading = true; pl.error = null; paint();
    try {
      var res = await (await service()).plans(want);
      if (state.plans.provider !== want) return;
      pl.rows = (res && res.plans) || [];
    } catch (e) {
      if (state.plans.provider !== want) return;
      pl.error = errText(e);
    }
    pl.loading = false; paint();
  }

  function markDirty(code, patch) {
    var pl = state.plans;
    var r = pl.rows.filter(function (x) { return x.code === code; })[0];
    if (!r) return;
    var e = Object.assign({}, planEdit(r), patch);
    if (e.sellPrice === r.sellPrice && e.enabled === r.enabled) delete pl.dirty[code];
    else pl.dirty[code] = e;
    var tr = KT.qs('[data-utp-row="' + CSS.escape(code) + '"]');
    if (tr) {
      tr.classList.toggle("is-dirty", !!pl.dirty[code]);
      tr.classList.toggle("is-hidden", !e.enabled);
      var cell = KT.qs('[data-utp-profit="' + CSS.escape(code) + '"]', tr);
      if (cell) cell.innerHTML = profitText(r, e);
    }
    var n = Object.keys(pl.dirty).length;
    var c = KT.qs("[data-utp-count]"); if (c) c.textContent = n ? n + " unsaved change" + (n === 1 ? "" : "s") : "No unsaved changes";
    var sv = KT.qs("[data-utp-save]"); if (sv) sv.disabled = !n;
    var dc = KT.qs("[data-utp-discard]"); if (dc) dc.disabled = !n;
  }

  async function savePlans(btn) {
    var pl = state.plans;
    var rows = Object.keys(pl.dirty).map(function (code) {
      var e = pl.dirty[code];
      return { code: code, sell_price: e.sellPrice == null ? null : e.sellPrice, enabled: e.enabled };
    });
    if (!rows.length) return;
    var done = KT.busy(btn, "Saving…");
    if (!done) return;
    try {
      await (await service()).savePlans(pl.provider, rows);
      KT.toast("Saved " + rows.length + " plan price" + (rows.length === 1 ? "" : "s") + ". Customers see them within a minute.", "success");
      pl.dirty = {};
      await loadPlans();
    } catch (e) {
      done();
      KT.toast(errText(e), "error", { duration: 6000 });
    }
  }

  document.addEventListener("click", function (e) {
    if (!state || state.tab !== "prices") return;
    var t = /** @type {HTMLElement} */ (e.target);
    if (!t || !t.closest) return;
    var el, pl = state.plans;
    if ((el = t.closest("[data-utp-net]"))) {
      var net = el.getAttribute("data-utp-net");
      if (net === pl.provider) return;
      if (Object.keys(pl.dirty).length && !window.confirm("Discard your unsaved price changes for this network?")) return;
      pl.provider = net; pl.rows = null; pl.dirty = {}; loadPlans(); return;
    }
    if ((el = t.closest("[data-utp-cat]"))) { pl.cat = el.getAttribute("data-utp-cat"); paint(); return; }
    if (t.closest("[data-utp-reload]")) { loadPlans(); return; }
    if (t.closest("[data-utp-discard]")) { pl.dirty = {}; paint(); return; }
    if ((el = t.closest("[data-utp-save]"))) { savePlans(el); return; }
    if (t.closest("[data-utp-apply]")) {
      var add = Math.floor(Number(pl.markup));
      if (!Number.isFinite(add) || add < 0) { KT.toast("Enter how much to add to each plan's cost.", "info"); return; }
      pl.rows.filter(planShown).forEach(function (r) { markDirty(r.code, { sellPrice: r.cost + add }); });
      paint();
    }
  });

  document.addEventListener("input", function (e) {
    if (!state || state.tab !== "prices") return;
    var t = /** @type {HTMLInputElement} */ (e.target);
    if (!t || !t.closest) return;
    var code = t.getAttribute("data-utp-price");
    if (code !== null) {
      var v = t.value.trim();
      var n = v === "" ? null : Math.floor(Number(v));
      if (n !== null && (!Number.isFinite(n) || n < 1)) return;
      markDirty(code, { sellPrice: n });
      return;
    }
    if (t.hasAttribute("data-utp-markup")) { state.plans.markup = t.value; return; }
    if (t.hasAttribute("data-utp-q")) {
      state.plans.q = t.value; paint();
      var again = /** @type {HTMLInputElement} */ (KT.qs("[data-utp-q]"));
      if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
    }
  });

  document.addEventListener("change", function (e) {
    if (!state || state.tab !== "prices") return;
    var t = /** @type {HTMLInputElement} */ (e.target);
    var code = t && t.getAttribute && t.getAttribute("data-utp-show");
    if (code) markDirty(code, { enabled: t.checked });
  });

  function paint() {
    var host = KT.qs("[data-admin-page]");
    if (!host || !state) return;
    if (!state.backend) { host.innerHTML = headHTML() + setupHTML(); return; }
    var body = state.tab === "overview" ? overviewHTML() : state.tab === "settings" ? settingsHTML()
      : state.tab === "prices" ? pricesHTML() : transactionsHTML();
    host.innerHTML = headHTML() + tabsHTML() + body;
  }

  /* ---- Loading ------------------------------------------------------------ */

  async function loadList() {
    var my = ++gen;
    state.listLoading = true; paint();
    try {
      var s = await service();
      var data = await s.list({ status: state.status, service: state.service, search: state.search });
      if (my !== gen) return;
      state.list = data || { total: 0, rows: [] }; state.listError = null;
    } catch (e) {
      if (my !== gen) return;
      state.listError = errText(e);
    }
    state.listLoading = false; paint();
  }

  async function loadSettings() {
    if (!isManager()) return;
    try { state.settings = await (await service()).settings(); }
    catch (e) { state.settings = { error: errText(e) }; }
    paint();
  }

  async function loadOverview() {
    var r = ovRange(state.overviewRange);
    state.overviewLoading = true; paint();
    try { state.overview = await (await service()).overview({ from: iso(r.from()), to: iso(r.to()) }); }
    catch (e) { state.overview = { error: errText(e) }; }
    state.overviewLoading = false; paint();
  }

  async function openDetail(ref) {
    if (state.openRef === ref) { state.openRef = null; paint(); return; }
    state.openRef = ref; state.detail = null; state.detailLoading = true; paint();
    try { state.detail = await (await service()).detail(ref); }
    catch (e) { state.detail = { error: errText(e) }; }
    state.detailLoading = false; paint();
  }

  /* ---- Events (bound once; inert unless this view is showing) ------------- */

  document.addEventListener("click", async function (e) {
    if (!state || !state.backend) return;
    var t = /** @type {HTMLElement} */ (e.target);
    if (!t || !t.closest) return;
    var el;
    if ((el = t.closest("[data-ut-tab]"))) {
      state.tab = el.getAttribute("data-ut-tab");
      if (state.tab === "overview" && !state.overview) loadOverview();
      if (state.tab === "overview" && !state.balance) loadBalances();
      if (state.tab === "settings" && !state.settings) loadSettings();
      if (state.tab === "prices" && !state.plans.rows) loadPlans();
      paint(); return;
    }
    if ((el = t.closest("[data-ut-range]"))) {
      var rid = el.getAttribute("data-ut-range");
      if (rid !== state.overviewRange) { state.overviewRange = rid; loadOverview(); }
      return;
    }
    if ((el = t.closest("[data-ut-status]"))) { state.status = el.getAttribute("data-ut-status"); state.openRef = null; loadList(); return; }
    if ((el = t.closest("[data-ut-open]"))) { openDetail(el.getAttribute("data-ut-open")); return; }
    if (t.closest("[data-ut-balance]")) { loadBalances(); return; }
    if ((el = t.closest("[data-ut-act]"))) {
      var action = el.getAttribute("data-ut-act"), ref = el.getAttribute("data-ref");
      if (action === "refund" && !window.confirm("Refund this purchase to the customer's payment method?")) return;
      var done = KT.busy(el, action === "refund" ? "Refunding…" : "Checking…");
      if (!done) return;
      try {
        var s = await service();
        await (action === "refund" ? s.refund(ref) : s.recheck(ref));
        KT.toast(action === "refund" ? "Refund requested." : "Rechecked with the provider.", "success");
      } catch (err) {
        KT.toast(errText(err), "error", { duration: 6000 });
      } finally { done(); }
      state.openRef = null; await loadList(); openDetail(ref); return;
    }
    if ((el = t.closest("[data-ut-live]"))) {
      var goLive = el.getAttribute("data-ut-live") === "true";
      if (!window.confirm(goLive
        ? "Switch Utilities LIVE? Customers will be able to pay real money for airtime, data and bills."
        : "Switch Utilities off? Customers will see demo mode and can't pay.")) return;
      try { state.settings = await (await service()).setLive(goLive); KT.toast(goLive ? "Utilities are live." : "Utilities switched off.", "success"); }
      catch (err) { KT.toast(errText(err), "error", { duration: 6000 }); }
      paint();
    }
  });

  document.addEventListener("submit", async function (e) {
    var target = /** @type {HTMLElement} */ (e.target);
    var form = /** @type {HTMLFormElement} */ (target.closest && target.closest("[data-ut-save]"));
    if (!form || !state) return;
    e.preventDefault();
    var btn = form.querySelector("[type=submit]");
    var done = KT.busy(btn, "Saving…");
    if (!done) return;
    try {
      var fields = /** @type {any} */ (form.elements);
      state.settings = await (await service()).save(form.getAttribute("data-ut-save"),
        fields.enabled.checked, Number(fields.fee.value));
      KT.toast("Saved.", "success");
    } catch (err) {
      KT.toast(errText(err), "error", { duration: 6000 });
    } finally { done(); }
    paint();
  });

  document.addEventListener("change", function (e) {
    var st = /** @type {HTMLElement} */ (e.target);
    var sel = /** @type {HTMLSelectElement} */ (st.closest && st.closest("[data-ut-service]"));
    if (!sel || !state) return;
    state.service = sel.value; state.openRef = null; loadList();
  });

  document.addEventListener("input", function (e) {
    var it = /** @type {HTMLElement} */ (e.target);
    var inp = /** @type {HTMLInputElement} */ (it.closest && it.closest("[data-ut-search]"));
    if (!inp || !state) return;
    state.search = inp.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(function () {
      loadList().then(function () {
        var again = /** @type {HTMLInputElement} */ (KT.qs("[data-ut-search]"));
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      });
    }, 320);
  });

  /* ---- Entry ------------------------------------------------------------------ */

  KT.admin.views.utilities = function (c) {
    ctx = c || ctx;
    /* The preview site shows the real data read-only: the preview guard
       blocks every change (Go live, fees, refunds) before it leaves the browser. */
    var preview = !!(KT.env && KT.env.preview);
    var backend = !!(KT.config && KT.config.utilities && KT.config.utilities.backend) || preview;
    var qp = KT.admin.routeParams();
    state = {
      backend: backend, tab: "transactions",
      status: qp.status || "all", service: "all", search: "",
      list: { total: 0, rows: [] }, listLoading: true, listError: null,
      openRef: null, detail: null, detailLoading: false,
      overview: null, overviewRange: "30d", overviewLoading: false, settings: null, balance: null,
      plans: { provider: "mtn", rows: null, loading: false, error: null, q: "", cat: "all", markup: "", dirty: {} }
    };
    if (backend) {
      window.setTimeout(function () {
        service().then(function () { loadList(); loadSettings(); });
      }, 0);
    }
    return headHTML() + (backend ? tabsHTML() + '<div class="panel apanel">' + KT.skeleton.lines(6) + "</div>" : setupHTML());
  };

  KT.admin.views.utilitiesTeardown = function () {
    window.clearTimeout(searchTimer);
    gen += 1;
    state = null;
  };
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
