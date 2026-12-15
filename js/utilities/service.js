/* ==========================================================================
   Kandy's Treats — Utilities service layer
   --------------------------------------------------------------------------
   The ONLY thing the Utilities UI talks to. Screens call
   KT.utilities.service.*; they never read the demo catalogue, never call a
   provider and never know which adapter is behind the service.

     UI  ──►  service (this file)  ──►  adapter
                                         ├─ demoAdapter   (Phase 1, active)
                                         └─ live adapter (Phase 2, Supabase + Paystack + VTpass)

   PHASE 1 GUARANTEES — enforced here, not in the UI:
     • purchase() ALWAYS rejects with PAYMENTS_UNAVAILABLE. No money moves,
       nothing is sent to a provider, nothing is written to the database.
     • verifyCustomer() never invents a customer. The demo adapter answers
       { status: "unavailable" } — the UI shows a verification preview, not a
       name.
     • history() returns only real records. There are none yet, so it
       returns []. It must never be seeded with sample transactions.

   PHASE 2 — swapping in the live adapter
     createLiveAdapter() (below) talks to the Supabase backend; the page
     switches to it automatically when the backend is on and live.
     The method names, argument shapes and return shapes below are the
     contract; the UI needs no change if they are kept.
   ========================================================================== */
(function (KT) {
  "use strict";

  /* Never show a provider's own price inside a plan name (e.g. "- N3,395.00"). */
  function cleanPlanName(s) {
    return String(s == null ? "" : s).replace(/\s*[-–—:@]?\s*(?:\b(?:NGN|N)(?=\s?\d)|₦)\s?\d[\d,]*(?:\.\d+)?/gi, "")
      .replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/\s*[-–—:]\s*$/, "").trim();
  }

  /**
   * @typedef {"airtime"|"data"|"electricity"|"cable"|"internet"} UtilityKind
   *
   * @typedef {Object} UtilityRequest   what a flow hands to quote()/purchase()
   * @property {UtilityKind} service
   * @property {string} provider        network / disco / cable / ISP id
   * @property {string} account         phone, meter, smartcard or customer id
   * @property {number} amount          whole naira
   * @property {string} [planId]        data plan / package id
   * @property {string} [meterType]     prepaid | postpaid
   * @property {string} [phone]         contact number (token / receipt SMS)
   * @property {string} clientRef       idempotency key minted per review
   *
   * @typedef {Object} Verification
   * @property {"verified"|"not_found"|"unavailable"} status
   * @property {boolean} demo
   * @property {{name:string,address?:string,detail?:string}} [customer]  live only
   * @property {string} message
   *
   * @typedef {Object} UtilityTransaction  a row of real history (Phase 2)
   * @property {string} id
   * @property {UtilityKind} service
   * @property {string} provider
   * @property {string} account
   * @property {number} amount
   * @property {keyof typeof STATUSES} status
   * @property {string} createdAt       ISO timestamp
   * @property {string} [token]         electricity token, once delivered
   */

  /** Error with a stable machine code the UI can switch on. */
  function UtilityError(code, message) {
    var e = new Error(message);
    e.name = "UtilityError";
    /** @type {any} */ (e).code = code;
    return e;
  }

  var CODES = {
    PAYMENTS_UNAVAILABLE: "PAYMENTS_UNAVAILABLE",
    VERIFICATION_UNAVAILABLE: "VERIFICATION_UNAVAILABLE",
    INVALID_REQUEST: "INVALID_REQUEST",
    NETWORK: "NETWORK"
  };

  /*
     One vocabulary for every transaction state the UI can show — status
     screens, history rows and badges all read from here, so a Phase 2
     "reversed" looks the same everywhere it appears. Only `unavailable` is
     reachable in Phase 1.
  */
  var STATUSES = {
    pending: { label: "Pending", tone: "pending", icon: "clock",
      title: "Payment pending", body: "We're waiting for confirmation from the provider." },
    processing: { label: "Processing", tone: "pending", icon: "clock",
      title: "Processing", body: "Your payment is being processed. This usually takes a few seconds." },
    successful: { label: "Successful", tone: "success", icon: "check",
      title: "Payment successful", body: "Your purchase has been delivered." },
    failed: { label: "Failed", tone: "error", icon: "close",
      title: "Payment failed", body: "Nothing was charged. You can try again." },
    reversed: { label: "Reversed", tone: "neutral", icon: "history",
      title: "Payment reversed", body: "The amount has been returned to you." },
    refund_pending: { label: "Refund in progress", tone: "pending", icon: "history",
      title: "Refund in progress", body: "We couldn't complete this purchase, so your money is on its way back to you." },
    cancelled: { label: "Cancelled", tone: "neutral", icon: "close",
      title: "Payment not completed", body: "This payment wasn't completed. You have not been charged." },
    unavailable: { label: "Not available yet", tone: "info", icon: "info",
      title: "Payments aren't live yet",
      body: "Utility payments are launching soon. You have not been charged and nothing was sent to the provider." }
  };

  function wait(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /** Deep copy so a screen can never mutate the catalogue it was given. */
  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  /* ======================================================================
     Demo adapter — Phase 1
     ====================================================================== */
  var demoAdapter = {
    mode: "demo",

    catalogue: function (kind) {
      var src = KT.utilitiesDemo;
      if (!src || !src[kind]) return Promise.reject(UtilityError(CODES.INVALID_REQUEST, "Unknown service."));
      var out = clone(src[kind]);
      if (kind === "airtime" || kind === "data") out.networks = clone(src.networks);
      out.source = "demo";
      /* A short, real-feeling wait so skeletons are exercised exactly as they
         will be against a network API. */
      return wait(380).then(function () { return out; });
    },

    verifyCustomer: function () {
      return wait(900).then(function () {
        /** @type {Verification} */
        var v = {
          status: "unavailable",
          demo: true,
          message: "Customer verification will be available when payments launch."
        };
        return v;
      });
    },

    purchase: function () {
      return wait(1300).then(function () {
        throw UtilityError(CODES.PAYMENTS_UNAVAILABLE, STATUSES.unavailable.body);
      });
    },

    history: function () {
      return wait(450).then(function () { return []; });
    },

    /* The Utility wallet before launch: empty, nothing can move. */
    wallet: function () {
      return wait(300).then(function () {
        return { demo: true, balance: 0, status: "active", account: null, kandyBalance: null,
          transferFee: 50, transferMin: 100, live: false, recent: [] };
      });
    },
    fund: function () {
      return wait(700).then(function () {
        throw UtilityError(CODES.PAYMENTS_UNAVAILABLE, "Adding money by bank transfer will be available when Utilities launch.");
      });
    },
    funding: function () { return Promise.resolve(null); },
    transfer: function () {
      return wait(700).then(function () {
        throw UtilityError(CODES.PAYMENTS_UNAVAILABLE, "Moving money to your Utility wallet will be available when Utilities launch.");
      });
    }
  };

  /* ======================================================================
     Live adapter — Phase 2
     ----------------------------------------------------------------------
     Talks to the Supabase backend (migration 0088 + utilities-* Edge
     Functions) through KT.services.utilities. Provider names, logos and
     account rules still come from the local catalogue; PLANS, PACKAGES,
     LIMITS and FEES come from the server. Nothing here prices a purchase:
     utilities-purchase does that on the server.
     ====================================================================== */
  function createLiveAdapter(settings) {
    var api = function () { return KT.services && KT.services.utilities; };
    var local = KT.utilitiesDemo;
    var svcSet = (settings && settings.services) || {};

    function limitsFor(kind, fallback) {
      var s = svcSet[kind];
      return s ? { min: s.min, max: s.max } : fallback;
    }
    function wrapErr(e) {
      var err = UtilityError(e && e.code ? e.code : CODES.NETWORK, (e && e.message) || "Something went wrong.");
      return Promise.reject(err);
    }
    function variations(service, provider) {
      return api().variations(service, provider).catch(function () { return []; });
    }

    return {
      mode: "live",
      settings: settings,

      catalogue: function (kind) {
        if (!local || !local[kind]) return Promise.reject(UtilityError(CODES.INVALID_REQUEST, "Unknown service."));
        var out = clone(local[kind]);
        out.source = "live";
        if (kind === "airtime" || kind === "data") out.networks = clone(local.networks);
        if (out.limits) out.limits = limitsFor(kind, out.limits);

        if (kind === "data") {
          return Promise.all(out.networks.map(function (n) {
            return variations("data", n.id).then(function (list) {
              return list.map(function (v) {
                return { id: v.code, network: n.id, category: v.category || "monthly",
                  volume: v.volume || v.name, validity: v.validity || v.name, price: v.price, name: v.name };
              });
            });
          })).then(function (lists) {
            out.plans = {};
            out.networks.forEach(function (n, i) { out.plans[n.id] = lists[i]; });
            return out;
          });
        }
        if (kind === "cable" || kind === "internet") {
          return Promise.all(out.providers.map(function (p) {
            return variations(kind, p.id).then(function (list) {
              p.packages = list.map(function (v) {
                return { id: v.code, name: v.name, price: v.price, period: v.validity || "", detail: "" };
              });
            });
          })).then(function () { return out; });
        }
        return Promise.resolve(out);
      },

      verifyCustomer: function (req) {
        return api().verify({ service: req.service, provider: req.provider, account: req.account, meterType: req.meterType })
          .then(function (r) {
            return { status: r.status === "verified" ? "verified" : r.status === "not_found" ? "not_found" : "error",
              demo: false, customer: r.customer, message: r.message || "" };
          }, wrapErr);
      },

      purchase: function (req) {
        return api().purchase({
          service: req.service, provider: req.provider, account: req.account, amount: req.amount,
          variationCode: req.planId || null, meterType: req.meterType || null,
          phone: req.phone || null, customerName: req.customerName || null
        }).then(function (r) {
          /* Paid from the Utility wallet on the server: go straight to the receipt. */
          return { status: "paid", reference: r.reference, total: r.total, balance: r.balance };
        }, wrapErr);
      },

      history: function () {
        return api().history().then(function (rows) {
          return rows.map(function (t) {
            return { id: t.id, service: t.service, provider: t.provider, account: t.account, product: cleanPlanName(t.product),
              amount: t.total, status: t.status, createdAt: t.createdAt, token: t.token };
          });
        });
      },

      transaction: function (ref) { return api().transaction(ref); },
      wallet: function () { return api().wallet().catch(wrapErr); },
      fund: function (amount) { return api().fund(amount).catch(wrapErr); },
      funding: function (ref) { return api().funding(ref).catch(wrapErr); },
      transfer: function (amount, requestId) { return api().transfer(amount, requestId).catch(wrapErr); }
    };
  }

  /* ======================================================================
     Service façade
     ====================================================================== */
  function newRef() {
    var rnd = Math.random().toString(36).slice(2, 8).toUpperCase();
    return "UT-" + Date.now().toString(36).toUpperCase() + "-" + rnd;
  }

  function createService(adapter) {
    var cache = {};
    return {
      mode: adapter.mode,
      isDemo: adapter.mode === "demo",
      STATUSES: STATUSES,
      CODES: CODES,
      newRef: newRef,

      /** Catalogue slice for one service. Cached per page load. */
      catalogue: function (kind) {
        if (!cache[kind]) {
          cache[kind] = adapter.catalogue(kind).catch(function (e) {
            delete cache[kind];
            throw e;
          });
        }
        return cache[kind].then(clone);
      },

      /** @returns {Promise<Verification>} */
      verifyCustomer: function (req) {
        return adapter.verifyCustomer(req);
      },

      /** Service fee in naira from the server's settings, or null in demo. */
      fee: function (service) {
        var s = adapter.settings && adapter.settings.services && adapter.settings.services[service];
        return s ? Number(s.fee) || 0 : null;
      },

      /** False only when the server says the service is switched off. */
      isEnabled: function (service) {
        var s = adapter.settings && adapter.settings.services && adapter.settings.services[service];
        return s ? !!s.enabled : true;
      },

      /** Estimated total shown before paying; the server re-prices anyway. */
      quote: function (req) {
        var fee = this.fee(req.service);
        return Promise.resolve({
          amount: req.amount,
          fee: fee,
          total: req.amount + (fee || 0),
          currency: "NGN"
        });
      },

      /** One of the customer's own purchases (live only). */
      transaction: function (ref) {
        return adapter.transaction ? adapter.transaction(ref) : Promise.resolve(null);
      },

      /** @returns {Promise<never>} in Phase 1 — always PAYMENTS_UNAVAILABLE */
      purchase: function (req) {
        if (!req || !req.service || !req.account || !(req.amount > 0)) {
          return Promise.reject(UtilityError(CODES.INVALID_REQUEST, "Some details are missing."));
        }
        return adapter.purchase(req);
      },

      /** @returns {Promise<UtilityTransaction[]>} */
      history: function () {
        return adapter.history();
      },

      /** The customer's Utility wallet (balance, account number, recent moves). */
      wallet: function () { return adapter.wallet(); },
      /** Start a top-up: a one-time account number for exactly `amount`. */
      fund: function (amount) {
        if (!(amount > 0)) return Promise.reject(UtilityError(CODES.INVALID_REQUEST, "Enter an amount."));
        return adapter.fund(amount);
      },
      /** Follow a top-up until it is paid or expires. */
      funding: function (ref) { return adapter.funding(ref); },
      /** Move money from Kandy's wallet into the Utility wallet. */
      transfer: function (amount, requestId) {
        if (!(amount > 0)) return Promise.reject(UtilityError(CODES.INVALID_REQUEST, "Enter an amount."));
        return adapter.transfer(amount, requestId);
      }
    };
  }

  KT.utilities = KT.utilities || {};
  KT.utilities.UtilityError = UtilityError;
  KT.utilities.createService = createService;
  KT.utilities.adapters = { demo: demoAdapter, createLive: createLiveAdapter };
  KT.utilities.service = createService(demoAdapter);

  var cfg = KT.config && KT.config.utilities;
  var preview = !!(KT.env && KT.env.preview) &&
    (/^preview\./i.test(window.location.hostname) || /** @type {any} */ (window).KT_FORCE_PREVIEW === true);
  var needsBackend = !!((cfg && cfg.backend) || preview);
  KT.utilities.availability = needsBackend ? "connecting" : "demo";

  if (typeof document !== "undefined" && needsBackend) {
    function setAvailability(mode) {
      KT.utilities.availability = mode;
      document.dispatchEvent(new CustomEvent("kt:utilities-mode", { detail: { mode: mode } }));
    }

    var deadline = setTimeout(function () {
      setAvailability("unavailable");
    }, 12000);

    async function connect() {
      var api = KT.services && KT.services.utilities;
      if (!api) {
        clearTimeout(deadline);
        setAvailability("unavailable");
        return;
      }
      for (var attempt = 0; attempt < 3; attempt++) {
        try {
          var settings = await api.publicSettings();
          clearTimeout(deadline);
          if (!settings || !settings.live) {
            setAvailability("unavailable");
            return;
          }
          KT.utilities.service = createService(createLiveAdapter(settings));
          setAvailability("live");
          return;
        } catch (error) {
          if (attempt < 2) await wait(500 * (attempt + 1));
        }
      }
      clearTimeout(deadline);
      setAvailability("unavailable");
    }

    document.addEventListener("kt:services", function (e) {
      if (e.detail && e.detail.ok) connect();
      else {
        clearTimeout(deadline);
        setAvailability("unavailable");
      }
    }, { once: true });
  }
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
