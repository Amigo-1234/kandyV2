/* ==========================================================================
   Kandy's Treats — Utilities rules (pure)
   --------------------------------------------------------------------------
   Phone, meter, smartcard and amount rules for the Utilities section. No DOM
   and no network: every function here takes values and returns values, so it
   can be asserted in Node (tests/utilities.cjs) and reused unchanged when the
   Phase 2 provider API lands.

   These are CLIENT-SIDE CONVENIENCE checks. They exist to catch typos before
   a customer reaches the review screen. In Phase 2 the server (and the
   provider's own verify endpoint) is authoritative for every one of them —
   nothing here may ever be trusted to decide whether money moves.
   ========================================================================== */
(function (KT) {
  "use strict";

  /*
     Nigerian mobile prefixes, as published by the NCC. Used ONLY to suggest a
     network. Mobile number portability means a number can live on any
     network, so the UI always lets the customer override the guess and the
     guess is never sent anywhere as fact.
  */
  var PREFIXES = {
    mtn: ["0703", "0704", "0706", "0803", "0806", "0810", "0813", "0814", "0816",
      "0903", "0906", "0913", "0916", "07025", "07026"],
    airtel: ["0701", "0708", "0802", "0808", "0812", "0901", "0902", "0904",
      "0907", "0911", "0912"],
    glo: ["0705", "0805", "0807", "0811", "0815", "0905", "0915"],
    "9mobile": ["0809", "0817", "0818", "0908", "0909"]
  };

  function digits(v) {
    return String(v == null ? "" : v).replace(/\D/g, "");
  }

  var U = {
    PREFIXES: PREFIXES,

    digits: digits,

    /**
     * Local 11-digit form (0XXXXXXXXXX) from anything a person might paste:
     * +234 803 000 0000, 2348030000000, 8030000000, 0803-000-0000.
     * Returns "" when the input cannot be a Nigerian mobile number.
     */
    localPhone: function (v) {
      var d = digits(v);
      if (d.length === 13 && d.indexOf("234") === 0) d = "0" + d.slice(3);
      else if (d.length === 10 && /^[789]/.test(d)) d = "0" + d;
      return /^0[789][01]\d{8}$/.test(d) ? d : "";
    },

    isValidPhone: function (v) {
      return U.localPhone(v) !== "";
    },

    /** 0803 000 0000 — the grouping Nigerians read numbers in. */
    formatPhone: function (v) {
      var d = U.localPhone(v);
      if (!d) return String(v || "");
      return d.slice(0, 4) + " " + d.slice(4, 7) + " " + d.slice(7);
    },

    /**
     * Best guess at the network from the prefix, or null. Longest prefix wins
     * so 07025 (MTN) beats any shorter match.
     */
    detectNetwork: function (v) {
      var d = U.localPhone(v);
      if (!d) {
        /* Allow a guess while the customer is still typing. */
        var raw = digits(v);
        if (raw.indexOf("234") === 0) raw = "0" + raw.slice(3);
        if (raw.length < 4) return null;
        d = raw;
      }
      var best = null, bestLen = 0;
      Object.keys(PREFIXES).forEach(function (net) {
        PREFIXES[net].forEach(function (p) {
          if (d.indexOf(p) === 0 && p.length > bestLen) {
            best = net;
            bestLen = p.length;
          }
        });
      });
      return best;
    },

    /**
     * Whole-naira amount from user input, or NaN. Commas, spaces and a leading
     * ₦ are tolerated; decimals are not (bills are whole naira).
     */
    parseAmount: function (v) {
      var s = String(v == null ? "" : v).replace(/[₦,\s]/g, "");
      if (!/^\d+$/.test(s)) return NaN;
      return Number(s);
    },

    /**
     * @param {*} value
     * @param {{min:number,max:number}} limits
     * @returns {string|null} an error message, or null when the amount is fine
     */
    amountError: function (value, limits) {
      var n = typeof value === "number" ? value : U.parseAmount(value);
      if (value === "" || value == null || isNaN(n)) return "Enter an amount.";
      if (n < limits.min) return "The minimum is ₦" + limits.min.toLocaleString("en-NG") + ".";
      if (n > limits.max) return "The maximum is ₦" + limits.max.toLocaleString("en-NG") + ".";
      return null;
    },

    /**
     * Account-style identifiers (meter, smartcard, IUC, customer ID).
     * @param {*} value
     * @param {{label:string,minLength:number,maxLength:number,numeric?:boolean}} rule
     * @returns {string|null}
     */
    accountError: function (value, rule) {
      var raw = String(value == null ? "" : value).trim();
      if (!raw) return "Enter your " + rule.label.toLowerCase() + ".";
      var v = rule.numeric === false ? raw.replace(/\s/g, "") : digits(raw);
      if (rule.numeric !== false && v.length !== raw.replace(/[\s-]/g, "").length) {
        return "Use digits only.";
      }
      if (v.length < rule.minLength || v.length > rule.maxLength) {
        return rule.minLength === rule.maxLength
          ? "A " + rule.label.toLowerCase() + " is " + rule.minLength + " digits."
          : "A " + rule.label.toLowerCase() + " is " + rule.minLength + "–" + rule.maxLength +
            (rule.numeric === false ? " characters." : " digits.");
      }
      return null;
    },

    /** Strip spaces and dashes from an identifier before it is sent anywhere. */
    cleanAccount: function (value, numeric) {
      var raw = String(value == null ? "" : value).trim();
      return numeric === false ? raw.replace(/\s/g, "") : digits(raw);
    },

    /** Group long identifiers in fours for the review screen: 4512 3345 678. */
    groupDigits: function (value) {
      return String(value || "").replace(/(\S{4})(?=\S)/g, "$1 ");
    },

    /** "₦1,500" — same formatting as KT.naira, usable in Node. */
    naira: function (n) {
      return "₦" + Number(n || 0).toLocaleString("en-NG");
    }
  };

  KT.utilitiesRules = U;
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
