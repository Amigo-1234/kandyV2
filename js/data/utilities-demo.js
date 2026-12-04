/* ==========================================================================
   Kandy's Treats — Utilities DEMONSTRATION catalogue
   --------------------------------------------------------------------------
   ⚠  SAMPLE DATA. NOT LIVE PROVIDER PRICING. ⚠

   Everything in this file is placeholder content for the Phase 1 interface.
   Plan sizes, package prices and validity periods are illustrative only; no
   provider has supplied them and none of them can be bought. Every plan and
   package carries `demo: true` and the UI labels each one "Sample".

   Nothing here is read directly by UI code. It is served through the demo
   adapter in js/utilities/service.js, in exactly the shape the Phase 2 API
   adapter must return — so replacing this file is a data change, not a UI
   change. When the live adapter is switched on this file stops being loaded.

   No customer names, meter owners, receipts or transactions live here, and
   none should ever be added: the brief for Phase 1 is that the interface must
   never show a fabricated verification or payment.
   ========================================================================== */
(function (KT) {
  "use strict";

  /* ---- Mobile networks --------------------------------------------------
     Colours are only used for a small identifying dot/monogram, never as a
     logo. We ship no provider artwork. */
  var networks = [
    { id: "mtn", name: "MTN", short: "MTN", color: "#ffcb05", ink: "#1c1017" },
    { id: "airtel", name: "Airtel", short: "Airtel", color: "#e2231a", ink: "#ffffff" },
    { id: "glo", name: "Glo", short: "Glo", color: "#46a23a", ink: "#ffffff" },
    { id: "9mobile", name: "9mobile / T2", short: "T2", color: "#0b6e4f", ink: "#ffffff" }
  ];

  /* ---- Data plans --------------------------------------------------------
     One illustrative ladder, nudged per network so the screens do not look
     copy-pasted. Real plans arrive from the provider API in Phase 2. */
  var LADDER = [
    ["daily", "150MB", "1 day", 100],
    ["daily", "750MB", "1 day", 300],
    ["daily", "1.5GB", "2 days", 600],
    ["weekly", "1GB", "7 days", 800],
    ["weekly", "3GB", "7 days", 1500],
    ["weekly", "6GB", "7 days", 2500],
    ["monthly", "2GB", "30 days", 1500],
    ["monthly", "7GB", "30 days", 3500],
    ["monthly", "15GB", "30 days", 6500],
    ["monthly", "40GB", "30 days", 15000]
  ];
  var NUDGE = { mtn: 1, airtel: 1, glo: 0.95, "9mobile": 0.9 };

  var dataPlans = {};
  networks.forEach(function (n) {
    dataPlans[n.id] = LADDER.map(function (row, i) {
      return {
        id: "demo-" + n.id + "-" + i,
        network: n.id,
        category: row[0],
        volume: row[1],
        validity: row[2],
        price: Math.round((Number(row[3]) * NUDGE[n.id]) / 50) * 50,
        demo: true
      };
    });
  });

  /* ---- Electricity distribution companies --------------------------------
     Real DisCo names and coverage — that is public reference data, not a
     price. Ekiti (where Kandy's is) is served by BEDC. */
  var discos = [
    { id: "bedc", name: "Benin Electric", short: "BEDC", region: "Edo, Delta, Ondo, Ekiti" },
    { id: "ikedc", name: "Ikeja Electric", short: "IKEDC", region: "Lagos (North)" },
    { id: "ekedc", name: "Eko Electricity", short: "EKEDC", region: "Lagos (South)" },
    { id: "ibedc", name: "Ibadan Electricity", short: "IBEDC", region: "Oyo, Ogun, Osun, Kwara" },
    { id: "aedc", name: "Abuja Electricity", short: "AEDC", region: "FCT, Niger, Kogi, Nasarawa" },
    { id: "eedc", name: "Enugu Electricity", short: "EEDC", region: "Enugu, Anambra, Imo, Abia, Ebonyi" },
    { id: "phed", name: "Port Harcourt Electricity", short: "PHED", region: "Rivers, Bayelsa, Akwa Ibom, Cross River" },
    { id: "kedco", name: "Kano Electricity", short: "KEDCO", region: "Kano, Katsina, Jigawa" },
    { id: "kaedco", name: "Kaduna Electric", short: "KAEDCO", region: "Kaduna, Kebbi, Sokoto, Zamfara" },
    { id: "jed", name: "Jos Electricity", short: "JED", region: "Plateau, Bauchi, Benue, Gombe" },
    { id: "yedc", name: "Yola Electricity", short: "YEDC", region: "Adamawa, Borno, Taraba, Yobe" },
    { id: "aba", name: "Aba Power", short: "APLE", region: "Aba ring-fenced area" }
  ];

  /* ---- Cable TV ------------------------------------------------------------
     Package names are the public tier names; the PRICES ARE SAMPLES and will
     be replaced with the provider's live bouquet list. */
  function pkgs(provider, rows) {
    return rows.map(function (r, i) {
      return { id: "demo-" + provider + "-" + i, name: r[0], price: r[1], period: "1 month", demo: true };
    });
  }

  var cable = [
    {
      id: "dstv", name: "DStv", short: "DStv", color: "#0f4c9c", ink: "#ffffff",
      account: { label: "Smartcard number", minLength: 10, maxLength: 11, numeric: true },
      packages: pkgs("dstv", [["Padi", 4400], ["Yanga", 6000], ["Confam", 11000],
        ["Compact", 19000], ["Compact Plus", 30000], ["Premium", 44500]])
    },
    {
      id: "gotv", name: "GOtv", short: "GOtv", color: "#1aa548", ink: "#ffffff",
      account: { label: "IUC number", minLength: 10, maxLength: 10, numeric: true },
      packages: pkgs("gotv", [["Smallie", 1900], ["Jinja", 3900], ["Jolli", 5800],
        ["Max", 8500], ["Supa", 11400], ["Supa+", 16800]])
    },
    {
      id: "startimes", name: "StarTimes", short: "Star", color: "#f08a00", ink: "#1c1017",
      account: { label: "Smartcard number", minLength: 10, maxLength: 11, numeric: true },
      packages: pkgs("startimes", [["Nova", 1900], ["Basic", 3700], ["Smart", 4700],
        ["Classic", 5500], ["Super", 9000]])
    }
  ];

  /* ---- Internet -------------------------------------------------------------
     A deliberately generic shape: each provider says what it calls its
     customer reference and how long that is. Phase 2 fills providers[] from
     the API; the UI renders whatever arrives. */
  var internet = [
    {
      id: "spectranet", name: "Spectranet", short: "Spec", color: "#5b2a86", ink: "#ffffff",
      account: { label: "Customer ID", minLength: 6, maxLength: 20, numeric: false },
      packages: [
        { id: "demo-spec-0", name: "Starter", detail: "15GB", price: 5000, period: "30 days", demo: true },
        { id: "demo-spec-1", name: "Home", detail: "50GB", price: 12000, period: "30 days", demo: true },
        { id: "demo-spec-2", name: "Unlimited Lite", detail: "Unlimited", price: 20000, period: "30 days", demo: true }
      ]
    },
    {
      id: "smile", name: "Smile", short: "Smile", color: "#cc0d6d", ink: "#ffffff",
      account: { label: "Account ID", minLength: 6, maxLength: 20, numeric: false },
      packages: [
        { id: "demo-smile-0", name: "Weekly", detail: "6GB", price: 2500, period: "7 days", demo: true },
        { id: "demo-smile-1", name: "Monthly", detail: "25GB", price: 9000, period: "30 days", demo: true },
        { id: "demo-smile-2", name: "Monthly Plus", detail: "60GB", price: 18000, period: "30 days", demo: true }
      ]
    }
  ];

  /* ---- Airtime to cash ----------------------------------------------------
     SAMPLE conversion rates — the share of the airtime value paid out. Real
     rates come from the provider at launch and change often. */
  var cashRates = { mtn: 0.8, airtel: 0.78, glo: 0.7, "9mobile": 0.7 };

  /* Payout banks: public reference data (names only, no account data). */
  var banks = [
    ["access", "Access Bank", "ACCESS"], ["ecobank", "Ecobank", "ECO"],
    ["fidelity", "Fidelity Bank", "FIDELITY"], ["fcmb", "First City Monument Bank", "FCMB"],
    ["firstbank", "First Bank", "FBN"], ["gtbank", "Guaranty Trust Bank", "GTB"],
    ["keystone", "Keystone Bank", "KEYSTONE"], ["kuda", "Kuda", "KUDA", "Digital bank"],
    ["moniepoint", "Moniepoint", "MONIEPOINT", "Digital bank"], ["opay", "OPay", "OPAY", "Digital bank"],
    ["palmpay", "PalmPay", "PALMPAY", "Digital bank"], ["polaris", "Polaris Bank", "POLARIS"],
    ["providus", "Providus Bank", "PROVIDUS"], ["stanbic", "Stanbic IBTC", "STANBIC"],
    ["sterling", "Sterling Bank", "STERLING"], ["uba", "United Bank for Africa", "UBA"],
    ["union", "Union Bank", "UNION"], ["wema", "Wema Bank", "WEMA"], ["zenith", "Zenith Bank", "ZENITH"]
  ].map(function (b) {
    return { id: b[0], name: b[1], short: b[2], region: b[3] || "Commercial bank" };
  });

  /* Logo lookup key for each provider: assets/images/providers/<group>/<id>.*
     A logo is only shown if that file exists (see js/data/provider-logos.js). */
  function tag(list, group) {
    list.forEach(function (p) { p.logoKey = group + "/" + p.id; });
    return list;
  }
  tag(networks, "networks");
  tag(banks, "banks");
  tag(discos, "discos");
  tag(cable, "cable");
  tag(internet, "internet");

  KT.utilitiesDemo = {
    /** Shown in the UI wherever this data appears. */
    SOURCE: "demo",
    networks: networks,
    airtimeCash: {
      networks: networks.map(function (n) {
        var copy = Object.assign({}, n);
        copy.rate = cashRates[n.id];
        copy.demo = true;
        return copy;
      }),
      presets: [500, 1000, 2000, 5000],
      limits: { min: 100, max: 50000 },
      pin: { label: "Airtime share PIN", minLength: 4, maxLength: 6, numeric: true },
      banks: banks,
      payoutAccount: { label: "Account number", minLength: 10, maxLength: 10, numeric: true }
    },
    airtime: {
      presets: [100, 200, 500, 1000, 2000, 5000],
      limits: { min: 50, max: 50000 }
    },
    data: {
      categories: [
        { id: "daily", label: "Daily" },
        { id: "weekly", label: "Weekly" },
        { id: "monthly", label: "Monthly" }
      ],
      plans: dataPlans
    },
    electricity: {
      discos: discos,
      meterTypes: [
        { id: "prepaid", label: "Prepaid", hint: "Buy a token" },
        { id: "postpaid", label: "Postpaid", hint: "Pay a bill" }
      ],
      accounts: {
        prepaid: { label: "Meter number", minLength: 11, maxLength: 13, numeric: true },
        postpaid: { label: "Account number", minLength: 10, maxLength: 13, numeric: true }
      },
      presets: [1000, 2000, 5000, 10000, 20000],
      limits: { min: 1000, max: 500000 }
    },
    cable: { providers: cable },
    internet: { providers: internet }
  };
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
