/* ==========================================================================
   Kandy's Treats — Utilities flow definitions
   --------------------------------------------------------------------------
   Each purchasable service is DATA: a list of form sections (rendered by
   js/utilities/components.js) plus three functions that turn the customer's
   answers into
     amount(values, cat)   → whole naira, or 0 while incomplete
     summary(values, cat)  → rows for the summary card and review screen
     request(values, cat)  → the UtilityRequest handed to the service layer

   `deps` on a section lists the value keys that make it re-render; `resets`
   lists the keys cleared when this section's value changes (choosing a new
   cable provider clears the old provider's package).

   Adding a service later = one more entry in FLOWS and one in TILES.
   ========================================================================== */
(function (KT) {
  "use strict";

  var R = function () { return KT.utilitiesRules; };
  var ui = function () { return KT.utilities.ui; };

  function byId(list, id) {
    return (list || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  function provHTML(p) {
    return p ? ui().mono(p, "sm") + "<span>" + ui().esc(p.name) + "</span>" : "—";
  }

  /* ---- Airtime to cash ---------------------------------------------------
     The customer SELLS airtime: it is transferred from their line with the
     network's share PIN and cash is paid to their bank account. No wallet:
     payouts go straight to a bank account (Phase 1 brief). */
  function cashQuote(v, cat) {
    var net = byId(cat.networks, v.network);
    var amt = Number(v.amount) || 0;
    if (!net || !amt) return null;
    return { rate: net.rate, receive: Math.floor(amt * net.rate) };
  }
  function payoutLine(v, cat) {
    var bank = byId(cat.banks, v.bank);
    return (bank ? bank.short + " · " : "") + (v.account ? R().groupDigits(R().cleanAccount(v.account)) : "");
  }
  var airtimeCash = {
    id: "airtimeCash",
    kind: "sell",
    title: "Airtime to cash",
    short: "Airtime to cash",
    icon: "swap",
    catalogue: "airtimeCash",
    lede: "Turn spare airtime into money in your bank account.",
    reviewLabel: "You're converting",
    totalLabel: "You receive",
    sections: [
      { id: "network", type: "provider", key: "network", label: "Network",
        source: function (cat) { return cat.networks; }, required: "Choose the network of the line sending airtime." },
      { id: "phone", type: "phone", key: "phone", label: "Phone number sending the airtime", detects: "network",
        hint: "The line the airtime will be transferred from." },
      { id: "amount", type: "amount", key: "amount", label: "Airtime amount",
        presets: function (cat) { return cat.presets; },
        limits: function (cat) { return cat.limits; } },
      { id: "receive", type: "receive", deps: ["amount", "network"], compute: cashQuote },
      { id: "pin", type: "pin", key: "pin", label: "Airtime share PIN",
        rule: function (cat) { return cat.pin; },
        hint: "Used only to transfer this airtime. Kandy's never stores it." },
      { id: "bank", type: "provider", key: "bank", label: "Pay the cash to", layout: "sheet",
        placeholder: "Choose your bank", placeholderHint: "Where we'll send the money",
        source: function (cat) { return cat.banks; }, resets: [], required: "Choose your bank." },
      { id: "payout", type: "account", key: "account", label: "Account number", icon: "bank", verify: true,
        deps: ["bank"], waitingFor: "Choose your bank first",
        verifyHint: "When payouts launch, the account name will appear here so you can confirm it before converting.",
        rule: function (v, cat) { return v.bank ? cat.payoutAccount : null; } }
    ],
    amount: function (v) { return Number(v.amount) || 0; },
    total: function (v, cat) { var q = cashQuote(v, cat); return q ? q.receive : 0; },
    summary: function (v, cat) {
      var net = byId(cat.networks, v.network), q = cashQuote(v, cat);
      return [
        { label: "Service", value: "Airtime to cash" },
        { label: "Network", html: provHTML(net) },
        { label: "Sending from", value: v.phone ? R().formatPhone(v.phone) : "—" },
        { label: "Airtime amount", value: v.amount ? KT.naira(v.amount) : "—" },
        { label: "Rate", html: q ? Math.round(q.rate * 100) + "% " + ui().sampleTag() : "—" },
        { label: "Paid to", value: v.bank || v.account ? payoutLine(v, cat) : "—" }
      ];
    },
    reviewRows: function (v, cat) {
      var q = cashQuote(v, cat);
      return [
        { label: "Share PIN", value: v.pin ? "••••" : "—" },
        { label: "You receive", value: KT.naira(q ? q.receive : 0), strong: true }
      ];
    },
    recipient: function (v, cat) {
      return R().formatPhone(v.phone) + "  →  " + payoutLine(v, cat);
    },
    request: function (v, cat) {
      var q = cashQuote(v, cat);
      return { service: "airtimeCash", provider: v.network, account: R().localPhone(v.phone),
        amount: Number(v.amount), payout: { bank: v.bank, account: R().cleanAccount(v.account), expected: q ? q.receive : 0 },
        sharePin: v.pin };
    }
  };

  /* ---- Airtime ----------------------------------------------------------- */
  var airtime = {
    id: "airtime",
    title: "Buy airtime",
    short: "Airtime",
    icon: "phone",
    catalogue: "airtime",
    lede: "Top up any Nigerian line in seconds.",
    sections: [
      { id: "phone", type: "phone", key: "phone", label: "Phone number", detects: "network",
        hint: "We'll suggest the network from the number." },
      { id: "network", type: "provider", key: "network", label: "Network",
        source: function (cat) { return cat.networks; }, required: "Choose a network." },
      { id: "amount", type: "amount", key: "amount", label: "Amount",
        presets: function (cat) { return cat.presets; },
        limits: function (cat) { return cat.limits; } }
    ],
    amount: function (v) { return Number(v.amount) || 0; },
    summary: function (v, cat) {
      var net = byId(cat.networks, v.network);
      return [
        { label: "Service", value: "Airtime top-up" },
        { label: "Network", html: provHTML(net) },
        { label: "Phone number", value: v.phone ? R().formatPhone(v.phone) : "—" },
        { label: "Amount", value: v.amount ? KT.naira(v.amount) : "—" }
      ];
    },
    recipient: function (v, cat) {
      var net = byId(cat.networks, v.network);
      return (net ? net.name + " · " : "") + R().formatPhone(v.phone);
    },
    request: function (v) {
      return { service: "airtime", provider: v.network, account: R().localPhone(v.phone), amount: Number(v.amount) };
    }
  };

  /* ---- Mobile data ------------------------------------------------------- */
  function dataPlan(v, cat) {
    return v.network ? byId(cat.plans[v.network], v.planId) : null;
  }
  var data = {
    id: "data",
    title: "Buy data",
    short: "Data",
    icon: "signal",
    catalogue: "data",
    lede: "Daily, weekly and monthly bundles for every network.",
    defaults: { category: "monthly" },
    sections: [
      { id: "phone", type: "phone", key: "phone", label: "Phone number", detects: "network",
        hint: "We'll suggest the network from the number." },
      { id: "network", type: "provider", key: "network", label: "Network", resets: ["planId"],
        source: function (cat) { return cat.networks; }, required: "Choose a network." },
      { id: "plans", type: "plans", key: "planId", label: "Choose a plan", dependsOn: "network",
        deps: ["network", "category"] }
    ],
    amount: function (v, cat) { var p = dataPlan(v, cat); return p ? p.price : 0; },
    summary: function (v, cat) {
      var net = byId(cat.networks, v.network), p = dataPlan(v, cat);
      return [
        { label: "Service", value: "Mobile data" },
        { label: "Network", html: provHTML(net) },
        { label: "Phone number", value: v.phone ? R().formatPhone(v.phone) : "—" },
        { label: "Plan", html: p ? ui().esc(p.volume + " · " + p.validity) + (p.demo ? " " + ui().sampleTag() : "") : "—" }
      ];
    },
    recipient: function (v, cat) {
      var net = byId(cat.networks, v.network);
      return (net ? net.name + " · " : "") + R().formatPhone(v.phone);
    },
    request: function (v, cat) {
      var p = dataPlan(v, cat);
      return { service: "data", provider: v.network, account: R().localPhone(v.phone),
        amount: p ? p.price : 0, planId: v.planId };
    }
  };

  /* ---- Electricity ------------------------------------------------------- */
  var electricity = {
    id: "electricity",
    title: "Pay electricity",
    short: "Electricity",
    icon: "bolt",
    catalogue: "electricity",
    lede: "Prepaid tokens and postpaid bills for every DisCo.",
    defaults: { meterType: "prepaid" },
    sections: [
      { id: "disco", type: "provider", key: "disco", label: "Distribution company", layout: "sheet",
        placeholder: "Choose your DisCo", placeholderHint: "The company on your bill or meter card",
        source: function (cat) { return cat.discos; }, resets: [], required: "Choose your distribution company." },
      { id: "meterType", type: "segmented", key: "meterType", label: "Meter type",
        source: function (cat) { return cat.meterTypes; } },
      { id: "meter", type: "account", key: "account", label: "Meter number", icon: "bolt", verify: true,
        deps: ["meterType"], waitingFor: "Choose a meter type first",
        rule: function (v, cat) { return v.meterType ? cat.accounts[v.meterType] : null; } },
      { id: "amount", type: "amount", key: "amount", label: "Amount",
        presets: function (cat) { return cat.presets; },
        limits: function (cat) { return cat.limits; } },
      { id: "contact", type: "phone", key: "phone", label: "Phone number",
        hint: "Where we'll text your token or receipt." }
    ],
    amount: function (v) { return Number(v.amount) || 0; },
    summary: function (v, cat) {
      var d = byId(cat.discos, v.disco), mt = byId(cat.meterTypes, v.meterType);
      var rule = v.meterType ? cat.accounts[v.meterType] : null;
      return [
        { label: "Service", value: "Electricity" + (mt ? " · " + mt.label : "") },
        { label: "DisCo", html: d ? ui().esc(d.name) + " <em class=\"urows__em\">" + ui().esc(d.short) + "</em>" : "—" },
        { label: rule ? rule.label : "Meter number", value: v.account ? R().groupDigits(R().cleanAccount(v.account)) : "—" },
        { label: "Token / receipt to", value: v.phone ? R().formatPhone(v.phone) : "—" },
        { label: "Amount", value: v.amount ? KT.naira(v.amount) : "—" }
      ];
    },
    recipient: function (v, cat) {
      var d = byId(cat.discos, v.disco);
      return (d ? d.short + " · " : "") + R().groupDigits(R().cleanAccount(v.account));
    },
    request: function (v) {
      return { service: "electricity", provider: v.disco, meterType: v.meterType,
        account: R().cleanAccount(v.account), amount: Number(v.amount), phone: R().localPhone(v.phone) };
    }
  };

  /* ---- Cable TV / Internet share one shape ----------------------------- */
  function subscription(cfg) {
    function provider(v, cat) { return byId(cat.providers, v.provider); }
    function pkg(v, cat) { var p = provider(v, cat); return p ? byId(p.packages, v.planId) : null; }
    return {
      id: cfg.id,
      title: cfg.title,
      short: cfg.short,
      icon: cfg.icon,
      catalogue: cfg.id,
      lede: cfg.lede,
      sections: [
        { id: "provider", type: "provider", key: "provider", label: "Provider", resets: ["planId", "account"],
          source: function (cat) { return cat.providers; }, required: "Choose a provider." },
        { id: "account", type: "account", key: "account", label: cfg.accountLabel, icon: cfg.icon, verify: true,
          deps: ["provider"], waitingFor: "Choose a provider first",
          rule: function (v, cat) { var p = provider(v, cat); return p ? p.account : null; } },
        { id: "package", type: "packages", key: "planId", label: "Package", icon: cfg.icon,
          deps: ["provider"], waitingFor: "Choose a provider to see its packages.",
          source: function (v, cat) { var p = provider(v, cat); return p ? p.packages : null; } },
        { id: "contact", type: "phone", key: "phone", label: "Phone number",
          hint: "Where we'll send your receipt." }
      ],
      amount: function (v, cat) { var p = pkg(v, cat); return p ? p.price : 0; },
      summary: function (v, cat) {
        var pr = provider(v, cat), p = pkg(v, cat);
        return [
          { label: "Service", value: cfg.serviceLabel },
          { label: "Provider", html: provHTML(pr) },
          { label: pr ? pr.account.label : cfg.accountLabel,
            value: v.account ? R().groupDigits(R().cleanAccount(v.account, pr ? pr.account.numeric : true)) : "—" },
          { label: "Package", html: p ? ui().esc(p.name + (p.period ? " · " + p.period : "")) + (p.demo ? " " + ui().sampleTag() : "") : "—" },
          { label: "Receipt to", value: v.phone ? R().formatPhone(v.phone) : "—" }
        ];
      },
      recipient: function (v, cat) {
        var pr = provider(v, cat);
        return (pr ? pr.name + " · " : "") + R().groupDigits(R().cleanAccount(v.account, pr ? pr.account.numeric : true));
      },
      request: function (v, cat) {
        var pr = provider(v, cat), p = pkg(v, cat);
        return { service: cfg.id, provider: v.provider,
          account: R().cleanAccount(v.account, pr ? pr.account.numeric : true),
          amount: p ? p.price : 0, planId: v.planId, phone: R().localPhone(v.phone) };
      }
    };
  }

  var cable = subscription({
    id: "cable", title: "Cable TV", short: "Cable TV", icon: "tv", serviceLabel: "Cable TV subscription",
    accountLabel: "Smartcard / IUC number", lede: "Renew DStv, GOtv and StarTimes without leaving Kandy's."
  });
  var internet = subscription({
    id: "internet", title: "Internet", short: "Internet", icon: "globe", serviceLabel: "Internet subscription",
    accountLabel: "Customer ID", lede: "Renew your home or office broadband."
  });

  var ALL_FLOWS = { airtimeCash: airtimeCash, airtime: airtime, data: data, electricity: electricity, cable: cable, internet: internet };

  /*
     Services switched OFF. They disappear everywhere — dashboard tile and
     banner, history filter, and their #route — but their code, sample data
     and logos stay, so turning one back on is a one-line change here.

     airtimeCash: paused at management's request (2026-12-02).
  */
  var OFF = { airtimeCash: true };

  var FLOWS = {};
  Object.keys(ALL_FLOWS).forEach(function (k) { if (!OFF[k]) FLOWS[k] = ALL_FLOWS[k]; });

  /* Dashboard tiles, in display order. `soon` tiles open an explainer. */
  var TILES = [
    { id: "airtimeCash", label: "Airtime to cash", sub: "Sell spare airtime", icon: "swap", featured: true, tag: "New" },
    { id: "airtime", label: "Airtime", sub: "All networks", icon: "phone" },
    { id: "data", label: "Data", sub: "Bundles", icon: "signal" },
    { id: "electricity", label: "Electricity", sub: "Prepaid & postpaid", icon: "bolt" },
    { id: "cable", label: "Cable TV", sub: "DStv · GOtv · StarTimes", icon: "tv" },
    { id: "internet", label: "Internet", sub: "Broadband", icon: "globe" },
    { id: "kandys-wifi", label: "Kandy's WiFi", sub: "In-store hotspot", icon: "wifi", soon: true,
      blurb: "Buy WiFi time at Kandy's and stay connected while you eat. We're setting it up now." },
    { id: "more", label: "More", sub: "More bills", icon: "more", soon: true,
      blurb: "Exam PINs, water bills and other everyday payments are on the roadmap. Tell us in the chat what you'd use most." }
  ];

  KT.utilities = KT.utilities || {};
  KT.utilities.flows = FLOWS;
  KT.utilities.tiles = TILES.filter(function (t) { return !OFF[t.id]; });
  KT.utilities.isOn = function (id) { return !!FLOWS[id]; };
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
