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
        { label: "Plan", html: p ? ui().esc(p.volume + " · " + p.validity) + " " + ui().sampleTag() : "—" }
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
          source: function (v, cat) { var p = provider(v, cat); return p ? p.packages : null; } }
      ],
      amount: function (v, cat) { var p = pkg(v, cat); return p ? p.price : 0; },
      summary: function (v, cat) {
        var pr = provider(v, cat), p = pkg(v, cat);
        return [
          { label: "Service", value: cfg.serviceLabel },
          { label: "Provider", html: provHTML(pr) },
          { label: pr ? pr.account.label : cfg.accountLabel,
            value: v.account ? R().groupDigits(R().cleanAccount(v.account, pr ? pr.account.numeric : true)) : "—" },
          { label: "Package", html: p ? ui().esc(p.name + " · " + p.period) + " " + ui().sampleTag() : "—" }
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
          amount: p ? p.price : 0, planId: v.planId };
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

  var FLOWS = { airtime: airtime, data: data, electricity: electricity, cable: cable, internet: internet };

  /* Dashboard tiles, in display order. `soon` tiles open an explainer. */
  var TILES = [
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
  KT.utilities.tiles = TILES;
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
