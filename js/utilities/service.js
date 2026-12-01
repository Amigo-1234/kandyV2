/* ==========================================================================
   Kandy's Treats — Utilities service layer
   --------------------------------------------------------------------------
   The ONLY thing the Utilities UI talks to. Screens call
   KT.utilities.service.*; they never read the demo catalogue, never call a
   provider and never know which adapter is behind the service.

     UI  ──►  service (this file)  ──►  adapter
                                         ├─ demoAdapter   (Phase 1, active)
                                         └─ liveAdapter   (Phase 2, stub)

   PHASE 1 GUARANTEES — enforced here, not in the UI:
     • purchase() ALWAYS rejects with PAYMENTS_UNAVAILABLE. No money moves,
       nothing is sent to a provider, nothing is written to the database.
     • verifyCustomer() never invents a customer. The demo adapter answers
       { status: "unavailable" } — the UI shows a verification preview, not a
       name.
     • history() returns only real records. There are none yet, so it
       returns []. It must never be seeded with sample transactions.

   PHASE 2 — swapping in the live adapter
     Implement liveAdapter (bottom of this file) against Supabase Edge
     Functions, then set KT.utilities.service = createService(liveAdapter).
     The method names, argument shapes and return shapes below are the
     contract; the UI needs no change if they are kept.
   ========================================================================== */
(function (KT) {
  "use strict";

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
    }
  };

  /* ======================================================================
     Live adapter — Phase 2 STUB. Not wired in. Kept here so the contract is
     written down next to the code that consumes it.

       catalogue(kind)      → GET  edge fn  utilities-catalogue?kind=
       verifyCustomer(req)  → POST edge fn  utilities-verify
       purchase(req)        → POST edge fn  utilities-purchase
                              (creates a pending row server-side, starts
                              Paystack, returns { reference, authorizationUrl })
       history()            → SELECT from the customer's own rows (RLS)
     ====================================================================== */
  var liveAdapter = {
    mode: "live",
    catalogue: notConfigured,
    verifyCustomer: notConfigured,
    purchase: notConfigured,
    history: notConfigured
  };
  function notConfigured() {
    return Promise.reject(UtilityError(CODES.PAYMENTS_UNAVAILABLE,
      "The live utilities service is not configured."));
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

      /** Server-authoritative total. Phase 1: the amount itself, fee unknown. */
      quote: function (req) {
        return Promise.resolve({
          amount: req.amount,
          fee: null,
          total: req.amount,
          currency: "NGN"
        });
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
      }
    };
  }

  KT.utilities = KT.utilities || {};
  KT.utilities.UtilityError = UtilityError;
  KT.utilities.createService = createService;
  KT.utilities.adapters = { demo: demoAdapter, live: liveAdapter };
  KT.utilities.service = createService(demoAdapter);
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
