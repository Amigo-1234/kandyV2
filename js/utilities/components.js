/* ==========================================================================
   Kandy's Treats — Utilities components
   --------------------------------------------------------------------------
   Reusable renderers for every Utilities screen. Each FORM SECTION TYPE is a
   { render, validate } pair keyed by name; a flow (js/utilities/flows.js) is
   just a list of sections, so a new bill type is configuration, not a new
   screen.

     ctx = { flow, sec, state, cat }
       state.values   what the customer entered / picked
       state.touched  which fields have been left at least once
       state.verify   per-section verification result
       cat            the catalogue slice from KT.utilities.service

   Everything rendered here is our markup around ESCAPED values: catalogue
   strings will come from a provider API in Phase 2 and are treated as
   untrusted from day one.
   ========================================================================== */
(function (KT) {
  "use strict";

  var R = function () { return KT.utilitiesRules; };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /**
   * Provider badge: the official logo when one has been added under
   * assets/images/providers/ (listed in KT.providerLogos), otherwise a
   * coloured monogram. Never a broken image.
   */
  function mono(p, size) {
    if (!p) return '<span class="umono umono--empty" aria-hidden="true">' + KT.icon("more", 16) + "</span>";
    var logo = p.logoKey && KT.providerLogos && KT.providerLogos[p.logoKey];
    if (logo) {
      return '<span class="umono umono--logo' + (size ? " umono--" + size : "") + '" aria-hidden="true">' +
        '<img src="' + esc(KT.url(logo)) + '" alt="" loading="lazy" decoding="async"></span>';
    }
    var style = p.color ? ' style="--mono:' + esc(p.color) + ";--mono-ink:" + esc(p.ink || "#fff") + '"' : "";
    /* Long codes (e.g. "ACCESS") would overflow the disc: use initials. */
    var text = p.short || p.name;
    if (text.length > 5) {
      text = p.name.split(/\s+/).map(function (w) { return w.charAt(0); }).join("").slice(0, 3).toUpperCase();
    }
    return '<span class="umono' + (size ? " umono--" + size : "") + '"' + style + ' aria-hidden="true">' +
      esc(text) + "</span>";
  }

  function sampleTag() {
    return '<span class="utag utag--sample" title="Demonstration data — not live pricing">Sample</span>';
  }

  function demoNote(text) {
    return '<p class="udemo">' + KT.icon("info", 16) + "<span>" + text + "</span></p>";
  }

  function fieldShell(ctx, inner, opts) {
    opts = opts || {};
    var sec = ctx.sec;
    return '<div class="ufield" data-u-sec="' + sec.id + '">' +
      (sec.label
        ? '<div class="ufield__head">' +
            (opts.forId
              ? '<label class="field__label" for="' + opts.forId + '">' + esc(sec.label) + "</label>"
              : '<span class="field__label" id="u-lbl-' + sec.id + '">' + esc(sec.label) + "</span>") +
            (opts.aside || "") +
          "</div>"
        : "") +
      inner +
      '<p class="ufield__hint" id="u-hint-' + sec.id + '" data-u-hint="' + sec.id + '">' + (opts.hint || "") + "</p>" +
      '<p class="ufield__err" id="u-err-' + sec.id + '" data-u-err="' + sec.id + '"></p>' +
    "</div>";
  }

  function find(list, id) {
    return (list || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  /* ======================================================================
     Section types
     ====================================================================== */
  var T = {};

  /* ---- provider: networks, cable, ISPs (tiles) or DisCos (sheet) ------- */
  T.provider = {
    render: function (ctx) {
      var sec = ctx.sec, items = sec.source(ctx.cat), v = ctx.state.values[sec.key];
      if (sec.layout === "sheet") {
        var pick = find(items, v);
        return fieldShell(ctx,
          '<button type="button" class="upicker' + (pick ? " is-set" : "") + '" data-u-sheet="' + sec.id + '" ' +
            'aria-haspopup="dialog" aria-labelledby="u-lbl-' + sec.id + ' u-pick-' + sec.id + '">' +
            mono(pick, "lg") +
            '<span class="upicker__text" id="u-pick-' + sec.id + '">' +
              (pick
                ? "<strong>" + esc(pick.name) + "</strong><small>" + esc(pick.short) + " · " + esc(pick.region) + "</small>"
                : "<strong>" + esc(sec.placeholder || "Choose") + "</strong><small>" + esc(sec.placeholderHint || "") + "</small>") +
            "</span>" + KT.icon("chevronDown", 18) +
          "</button>");
      }
      return fieldShell(ctx,
        '<div class="uprov" role="radiogroup" aria-labelledby="u-lbl-' + sec.id + '">' +
          items.map(function (p) {
            var on = p.id === v;
            return '<button type="button" role="radio" aria-checked="' + on + '" class="uprov__opt' +
              (on ? " is-on" : "") + '" data-u-pick="' + sec.key + '" data-value="' + esc(p.id) + '">' +
              mono(p) + '<span class="uprov__name">' + esc(p.name) + "</span>" +
              (p.rate ? '<span class="uprov__rate">' + Math.round(p.rate * 100) + "%</span>" : "") +
              '<span class="uprov__tick">' + KT.icon("check", 14) + "</span></button>";
          }).join("") +
        "</div>",
        { hint: sec.hint ? esc(sec.hint) : "" });
    },
    validate: function (ctx) {
      return ctx.state.values[ctx.sec.key] ? null : (ctx.sec.required || "Choose an option.");
    },
    /** List body for the sheet layout (searchable). */
    sheetList: function (ctx, query) {
      var sec = ctx.sec, v = ctx.state.values[sec.key];
      var q = String(query || "").trim().toLowerCase();
      var items = sec.source(ctx.cat).filter(function (p) {
        return !q || (p.name + " " + p.short + " " + (p.region || "")).toLowerCase().indexOf(q) !== -1;
      });
      if (!items.length) {
        return '<p class="usheet__none">No match for “' + esc(query) + "”.</p>";
      }
      return items.map(function (p) {
        var on = p.id === v;
        return '<button type="button" role="option" aria-selected="' + on + '" class="ulistopt' + (on ? " is-on" : "") +
          '" data-u-pick="' + sec.key + '" data-value="' + esc(p.id) + '" data-u-close-sheet>' +
          mono(p, "lg") +
          '<span class="ulistopt__text"><strong>' + esc(p.name) + " <em>" + esc(p.short) + "</em></strong>" +
          "<small>" + esc(p.region || "") + "</small></span>" +
          (on ? '<span class="ulistopt__tick">' + KT.icon("check", 16) + "</span>" : "") +
        "</button>";
      }).join("");
    }
  };

  /* ---- phone ----------------------------------------------------------- */
  T.phone = {
    render: function (ctx) {
      var sec = ctx.sec, id = "u-" + sec.id;
      var v = ctx.state.values[sec.key] || "";
      return fieldShell(ctx,
        '<div class="uinput">' +
          '<span class="uinput__pre" aria-hidden="true">' + KT.icon("phone", 17) + "</span>" +
          '<input class="input uinput__control" id="' + id + '" type="tel" inputmode="tel" autocomplete="tel" ' +
            'maxlength="17" placeholder="0803 000 0000" value="' + esc(v) + '" data-u-input="' + sec.key + '" ' +
            'aria-describedby="u-hint-' + sec.id + ' u-err-' + sec.id + '">' +
          '<button type="button" class="uinput__act" data-u-mine="' + sec.key + '" hidden>My number</button>' +
        "</div>",
        { forId: id, hint: esc(sec.hint || "") });
    },
    validate: function (ctx) {
      var v = ctx.state.values[ctx.sec.key];
      if (!v) return "Enter a phone number.";
      return R().isValidPhone(v) ? null : "Enter a valid 11-digit Nigerian number, e.g. 0803 000 0000.";
    }
  };

  /* ---- amount (presets + custom) -------------------------------------- */
  T.amount = {
    render: function (ctx) {
      var sec = ctx.sec, id = "u-" + sec.id;
      var limits = sec.limits(ctx.cat), presets = sec.presets(ctx.cat);
      var v = ctx.state.values[sec.key];
      return fieldShell(ctx,
        '<div class="uamounts" role="group" aria-label="Quick amounts">' +
          presets.map(function (p) {
            var on = Number(v) === p;
            return '<button type="button" class="uamount' + (on ? " is-on" : "") + '" aria-pressed="' + on +
              '" data-u-preset="' + sec.key + '" data-value="' + p + '">' + KT.naira(p) + "</button>";
          }).join("") +
        "</div>" +
        '<div class="uinput uinput--money">' +
          '<span class="uinput__pre" aria-hidden="true">₦</span>' +
          '<input class="input uinput__control" id="' + id + '" type="text" inputmode="numeric" ' +
            'autocomplete="off" aria-describedby="u-hint-' + sec.id + ' u-err-' + sec.id + '" placeholder="Other amount" value="' + (v ? esc(Number(v).toLocaleString("en-NG")) : "") +
            '" data-u-input="' + sec.key + '" data-u-money>' +
        "</div>",
        { forId: id, hint: "Between " + KT.naira(limits.min) + " and " + KT.naira(limits.max) + "." });
    },
    validate: function (ctx) {
      return R().amountError(ctx.state.values[ctx.sec.key], ctx.sec.limits(ctx.cat));
    }
  };

  /* ---- segmented (prepaid / postpaid) --------------------------------- */
  T.segmented = {
    render: function (ctx) {
      var sec = ctx.sec, v = ctx.state.values[sec.key];
      return fieldShell(ctx,
        '<div class="useg" role="radiogroup" aria-labelledby="u-lbl-' + sec.id + '">' +
          sec.source(ctx.cat).map(function (o) {
            var on = o.id === v;
            return '<button type="button" role="radio" aria-checked="' + on + '" class="useg__opt' + (on ? " is-on" : "") +
              '" data-u-pick="' + sec.key + '" data-value="' + esc(o.id) + '"><strong>' + esc(o.label) +
              "</strong><small>" + esc(o.hint || "") + "</small></button>";
          }).join("") +
        "</div>");
    },
    validate: function (ctx) {
      return ctx.state.values[ctx.sec.key] ? null : "Choose one.";
    }
  };

  /* ---- account (+ verification) --------------------------------------- */
  T.account = {
    render: function (ctx) {
      var sec = ctx.sec, id = "u-" + sec.id;
      var rule = sec.rule(ctx.state.values, ctx.cat);
      var ready = !!rule;
      var label = rule ? rule.label : sec.label;
      var v = ctx.state.values[sec.key] || "";
      var inner =
        '<div class="uinput">' +
          '<span class="uinput__pre" aria-hidden="true">' + KT.icon(sec.icon || "receipt", 17) + "</span>" +
          '<input class="input uinput__control" id="' + id + '" type="text" ' +
            'inputmode="' + (rule && rule.numeric === false ? "text" : "numeric") + '" autocomplete="off" ' +
            'spellcheck="false" maxlength="24" value="' + esc(v) + '" data-u-input="' + sec.key + '" ' +
            'aria-describedby="u-hint-' + sec.id + ' u-err-' + sec.id + '" ' +
            'placeholder="' + esc(ready ? "Enter " + label.toLowerCase() : sec.waitingFor) + '"' +
            (ready ? "" : " disabled") + ">" +
          (sec.verify
            ? '<button type="button" class="uinput__act" data-u-verify="' + sec.id + '"' + (ready ? "" : " disabled") +
              ">Verify</button>"
            : "") +
        "</div>" +
        (sec.verify ? '<div class="uverify" data-u-verify-slot="' + sec.id + '" aria-live="polite">' +
          T.account.verifyCard(ctx) + "</div>" : "");
      var c = { flow: ctx.flow, sec: { id: sec.id, label: label }, state: ctx.state, cat: ctx.cat };
      return fieldShell(c, inner, {
        forId: id,
        hint: rule ? esc(rule.minLength === rule.maxLength
          ? rule.minLength + " digits"
          : rule.minLength + "–" + rule.maxLength + (rule.numeric === false ? " characters" : " digits")) +
          (sec.hint ? " · " + esc(sec.hint) : "")
          : ""
      });
    },
    validate: function (ctx) {
      var rule = ctx.sec.rule(ctx.state.values, ctx.cat);
      if (!rule) return ctx.sec.waitingFor;
      return R().accountError(ctx.state.values[ctx.sec.key], rule);
    },
    /** The card under the input. States: idle | loading | <Verification.status> | error */
    verifyCard: function (ctx) {
      var v = ctx.state.verify[ctx.sec.id];
      if (!v) return "";
      if (v.status === "loading") {
        return '<div class="uvcard uvcard--loading">' +
          '<span class="uvcard__icon">' + KT.spinner(18) + "</span>" +
          '<div class="uvcard__body"><strong>Checking details…</strong>' +
            KT.skeleton.box("62%", "11px", "6px") + KT.skeleton.box("40%", "11px", "6px") +
          "</div></div>";
      }
      if (v.status === "verified" && v.customer) {
        /* Phase 2 only — never reached by the demo adapter. */
        return '<div class="uvcard uvcard--ok">' +
          '<span class="uvcard__icon">' + KT.icon("check", 18) + "</span>" +
          '<div class="uvcard__body"><small>Customer</small><strong>' + esc(v.customer.name) + "</strong>" +
            (v.customer.address ? "<span>" + esc(v.customer.address) + "</span>" : "") +
          "</div></div>";
      }
      if (v.status === "not_found" || v.status === "error") {
        return '<div class="uvcard uvcard--error">' +
          '<span class="uvcard__icon">' + KT.icon("alert", 18) + "</span>" +
          '<div class="uvcard__body"><strong>' + (v.status === "error" ? "Couldn't check right now" : "No match found") +
            "</strong><span>" + esc(v.message || "Check the number and try again.") + "</span></div></div>";
      }
      /* unavailable — the Phase 1 answer. A preview of the slot, no name. */
      return '<div class="uvcard uvcard--preview">' +
        '<span class="uvcard__icon">' + KT.icon("shield", 18) + "</span>" +
        '<div class="uvcard__body">' +
          '<strong>Verification preview <span class="utag utag--soon">Soon</span></strong>' +
          "<span>" + esc(ctx.sec.verifyHint ||
            "When payments launch, the registered customer name will appear here so you can confirm it before you pay.") + "</span>" +
        "</div></div>";
    }
  };

  /* ---- receive: live payout estimate (airtime to cash) ---------------- */
  T.receive = {
    render: function (ctx) {
      var q = ctx.sec.compute(ctx.state.values, ctx.cat);
      return '<div class="ufield" data-u-sec="' + ctx.sec.id + '">' +
        '<div class="ureceive' + (q ? " is-ready" : "") + '" aria-live="polite">' +
          '<span class="ureceive__icon">' + KT.icon("cash", 22) + "</span>" +
          '<span class="ureceive__text"><small>You\'ll receive</small>' +
            "<strong>" + (q ? KT.naira(q.receive) : "₦0") + "</strong></span>" +
          '<span class="ureceive__rate">' +
            (q ? Math.round(q.rate * 100) + "% rate" : "Pick a network") +
            (ctx.cat.source === "demo" ? sampleTag() : "") +
          "</span>" +
        "</div></div>";
    },
    validate: function () { return null; }
  };

  /* ---- pin: masked numeric secret (airtime share PIN) ------------------
     Never shown back, never put in the summary, cleared after the flow. */
  T.pin = {
    render: function (ctx) {
      var sec = ctx.sec, id = "u-" + sec.id, rule = sec.rule(ctx.cat);
      return fieldShell(ctx,
        '<div class="uinput">' +
          '<span class="uinput__pre" aria-hidden="true">' + KT.icon("lock", 17) + "</span>" +
          '<input class="input uinput__control upin" id="' + id + '" type="password" inputmode="numeric" ' +
            'autocomplete="off" maxlength="' + rule.maxLength + '" placeholder="' + "•".repeat(rule.minLength) + '" ' +
            'value="' + esc(ctx.state.values[sec.key] || "") + '" data-u-input="' + sec.key + '" ' +
            'aria-describedby="u-hint-' + sec.id + ' u-err-' + sec.id + '">' +
          '<button type="button" class="uinput__act uinput__act--ghost" data-u-reveal="' + sec.key + '" ' +
            'aria-label="Show PIN" aria-pressed="false">' + KT.icon("eye", 17) + "</button>" +
        "</div>",
        { forId: id, hint: esc(sec.hint || ""),
          aside: '<button type="button" class="ufield__link" data-u-pinhelp>What is a share PIN?</button>' });
    },
    validate: function (ctx) {
      var rule = ctx.sec.rule(ctx.cat), v = String(ctx.state.values[ctx.sec.key] || "");
      if (!v) return "Enter your airtime share PIN.";
      if (!/^\d+$/.test(v)) return "Use digits only.";
      if (v.length < rule.minLength || v.length > rule.maxLength) {
        return "Your share PIN is " + rule.minLength + "–" + rule.maxLength + " digits.";
      }
      return null;
    }
  };

  /* ---- plans (data) with category tabs -------------------------------- */
  T.plans = {
    render: function (ctx) {
      var sec = ctx.sec, s = ctx.state.values;
      var net = s[sec.dependsOn];
      var cats = ctx.cat.categories;
      var cur = s.category || cats[0].id;
      var body;
      if (!net) {
        body = '<div class="uwait">' + KT.icon("signal", 22) + "<span>Choose a network to see its plans.</span></div>";
      } else {
        var plans = (ctx.cat.plans[net] || []).filter(function (p) { return p.category === cur; });
        body = '<div class="uplans" role="radiogroup" aria-label="' + esc(cats.filter(function (c) { return c.id === cur; })[0].label) + ' plans">' +
          plans.map(function (p) {
            var on = p.id === s[sec.key];
            return '<button type="button" role="radio" aria-checked="' + on + '" class="uplan' + (on ? " is-on" : "") +
              '" data-u-pick="' + sec.key + '" data-value="' + esc(p.id) + '">' +
              '<span class="uplan__vol">' + esc(p.volume) + "</span>" +
              '<span class="uplan__valid">' + KT.icon("clock", 13) + esc(p.validity) + "</span>" +
              '<span class="uplan__price">' + KT.naira(p.price) + "</span>" +
              (p.demo ? sampleTag() : "") +
            "</button>";
          }).join("") +
        "</div>";
      }
      return fieldShell(ctx,
        '<div class="utabs" role="tablist" aria-label="Plan length">' +
          cats.map(function (c) {
            var on = c.id === cur;
            return '<button type="button" role="tab" aria-selected="' + on + '" class="utab' + (on ? " is-on" : "") +
              '" data-u-pick="category" data-value="' + esc(c.id) + '">' + esc(c.label) + "</button>";
          }).join("") +
        "</div>" + body,
        { aside: ctx.cat.source === "demo" ? '<span class="utag utag--sample">Sample plans</span>' : "" });
    },
    validate: function (ctx) {
      if (!ctx.state.values[ctx.sec.dependsOn]) return "Choose a network first.";
      return ctx.state.values[ctx.sec.key] ? null : "Choose a data plan.";
    }
  };

  /* ---- packages (cable / internet) ------------------------------------ */
  T.packages = {
    render: function (ctx) {
      var sec = ctx.sec, s = ctx.state.values;
      var list = sec.source(s, ctx.cat);
      var body;
      if (!list) {
        body = '<div class="uwait">' + KT.icon(sec.icon || "tv", 22) + "<span>" + esc(sec.waitingFor) + "</span></div>";
      } else {
        body = '<div class="upkgs" role="radiogroup" aria-labelledby="u-lbl-' + sec.id + '">' +
          list.map(function (p) {
            var on = p.id === s[sec.key];
            return '<button type="button" role="radio" aria-checked="' + on + '" class="upkg' + (on ? " is-on" : "") +
              '" data-u-pick="' + sec.key + '" data-value="' + esc(p.id) + '">' +
              '<span class="upkg__radio" aria-hidden="true"></span>' +
              '<span class="upkg__text"><strong>' + esc(p.name) + "</strong><small>" +
                esc((p.detail ? p.detail + " · " : "") + p.period) + "</small></span>" +
              '<span class="upkg__right"><span class="upkg__price">' + KT.naira(p.price) + "</span>" +
                (p.demo ? sampleTag() : "") + "</span>" +
            "</button>";
          }).join("") +
        "</div>";
      }
      return fieldShell(ctx, body,
        { aside: ctx.cat.source === "demo" && list ? '<span class="utag utag--sample">Sample prices</span>' : "" });
    },
    validate: function (ctx) {
      if (!ctx.sec.source(ctx.state.values, ctx.cat)) return ctx.sec.waitingFor;
      return ctx.state.values[ctx.sec.key] ? null : "Choose a package.";
    }
  };

  /* ======================================================================
     Larger pieces
     ====================================================================== */

  /** Details → Review → Pay progress. */
  function steps(current) {
    var list = [["details", "Details"], ["review", "Review"], ["pay", "Pay"]];
    var idx = list.map(function (s) { return s[0]; }).indexOf(current);
    return '<ol class="usteps" aria-label="Progress">' + list.map(function (s, i) {
      var cls = i < idx ? " is-done" : i === idx ? " is-current" : "";
      return '<li class="usteps__item' + cls + '"' + (i === idx ? ' aria-current="step"' : "") + ">" +
        '<span class="usteps__dot">' + (i < idx ? KT.icon("check", 12) : i + 1) + "</span>" +
        "<span>" + s[1] + "</span></li>";
    }).join("") + "</ol>";
  }

  /** Label/value rows for the summary card and review screen. */
  function rows(list) {
    return '<dl class="urows">' + list.map(function (r) {
      return '<div class="urows__row' + (r.strong ? " is-strong" : "") + '"><dt>' + esc(r.label) + "</dt><dd>" +
        (r.html || esc(r.value)) + "</dd></div>";
    }).join("") + "</dl>";
  }

  /** One consistent transaction status screen for every state. */
  function statusView(statusKey, opts) {
    opts = opts || {};
    var st = KT.utilities.service.STATUSES[statusKey] || KT.utilities.service.STATUSES.failed;
    return '<section class="ustatus ustatus--' + st.tone + '" aria-labelledby="u-status-title">' +
      '<div class="ustatus__art">' + KT.icon(st.icon, 34) + "</div>" +
      '<span class="ubadge ubadge--' + st.tone + '">' + esc(st.label) + "</span>" +
      '<h2 class="display-sm" id="u-status-title" tabindex="-1">' + esc(opts.title || st.title) + "</h2>" +
      "<p>" + esc(opts.body || st.body) + "</p>" +
      (opts.detail || "") +
      '<div class="ustatus__acts">' + (opts.actions || "") + "</div>" +
    "</section>";
  }

  /** History row — rendered from REAL transactions only (Phase 2). */
  function historyRow(tx, flowsById) {
    var st = KT.utilities.service.STATUSES[tx.status] || KT.utilities.service.STATUSES.pending;
    var f = flowsById[tx.service] || { icon: "receipt", short: tx.service };
    var when = new Date(tx.createdAt);
    var link = /^KTU-[0-9A-F]{18}$/.test(String(tx.id || ""));
    return '<li class="uhist__row' + (link ? " is-link" : "") + '">' +
      (link ? '<a class="uhist__link" href="#receipt/' + esc(tx.id) + '" aria-label="View receipt"></a>' : "") +
      '<span class="uhist__icon">' + KT.icon(f.icon, 19) + "</span>" +
      '<span class="uhist__text"><strong>' + esc(f.short) + " · " + esc(String(tx.provider).toUpperCase()) + "</strong>" +
        "<small>" + esc(R().groupDigits(tx.account)) + " · " +
        esc(isNaN(when.getTime()) ? "" : when.toLocaleString("en-NG", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })) +
        "</small></span>" +
      '<span class="uhist__right"><strong>' + KT.naira(tx.amount) + "</strong>" +
        '<span class="ubadge ubadge--' + st.tone + '">' + esc(st.label) + "</span></span>" +
    "</li>";
  }

  function historySkeleton(n) {
    var out = "";
    for (var i = 0; i < (n || 3); i++) {
      out += '<li class="uhist__row" aria-hidden="true">' +
        KT.skeleton.box("42px", "42px", "14px") +
        '<span class="sk-lines" style="flex:1">' + KT.skeleton.box("58%", "13px", "6px") + KT.skeleton.box("36%", "11px", "6px") + "</span>" +
        KT.skeleton.box("64px", "14px", "6px") +
      "</li>";
    }
    return out;
  }

  function formSkeleton() {
    return '<div class="ucard" aria-hidden="true">' +
      '<div class="sk-lines">' + KT.skeleton.box("30%", "12px", "6px") + "</div>" +
      '<div class="uprov">' + [0, 1, 2, 3].map(function () { return KT.skeleton.box("100%", "64px", "14px"); }).join("") + "</div>" +
      '<div class="sk-lines" style="margin-top:22px">' + KT.skeleton.box("26%", "12px", "6px") + KT.skeleton.box("100%", "52px", "12px") + "</div>" +
      '<div class="sk-lines" style="margin-top:22px">' + KT.skeleton.box("22%", "12px", "6px") + KT.skeleton.box("100%", "96px", "12px") + "</div>" +
    "</div>";
  }

  /* ---- Bottom sheet / dialog ------------------------------------------- */
  var sheetState = null;

  function closeSheet() {
    if (!sheetState) return;
    var s = sheetState;
    sheetState = null;
    s.el.classList.remove("is-open");
    document.removeEventListener("keydown", s.onKey);
    KT.lockScroll(false);
    setTimeout(function () { s.el.remove(); }, 260);
    if (s.returnFocus && s.returnFocus.focus) s.returnFocus.focus();
    if (s.onClose) s.onClose();
  }

  /**
   * @param {{title:string, body:string, label?:string, onClose?:Function}} opts
   * @returns {HTMLElement} the panel, for the caller to bind into
   */
  function openSheet(opts) {
    closeSheet();
    var el = document.createElement("div");
    el.className = "usheet";
    el.innerHTML =
      '<div class="usheet__scrim" data-u-close-sheet></div>' +
      '<div class="usheet__panel" role="dialog" aria-modal="true" aria-labelledby="u-sheet-title">' +
        '<span class="usheet__grab" aria-hidden="true"></span>' +
        '<div class="usheet__head"><h2 id="u-sheet-title">' + esc(opts.title) + "</h2>" +
          '<button type="button" class="icon-btn" data-u-close-sheet aria-label="Close">' + KT.icon("close", 20) + "</button></div>" +
        '<div class="usheet__body">' + opts.body + "</div>" +
      "</div>";
    document.body.appendChild(el);
    var onKey = function (e) {
      if (e.key === "Escape") closeSheet();
      if (e.key === "Tab") {
        /* Keep focus inside the dialog. */
        var f = KT.qsa("button:not([disabled]), input:not([disabled]), a[href]", el)
          .filter(function (n) { return n.offsetParent !== null; });
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    sheetState = { el: el, onKey: onKey, onClose: opts.onClose, returnFocus: document.activeElement };
    document.addEventListener("keydown", onKey);
    el.addEventListener("click", function (e) {
      if (/** @type {HTMLElement} */ (e.target).closest("[data-u-close-sheet]")) {
        /* Let a pick inside the list run first; it bubbles from the same click. */
        setTimeout(closeSheet, 0);
      }
    });
    KT.lockScroll(true);
    requestAnimationFrame(function () {
      el.classList.add("is-open");
      var first = KT.qs("input, .usheet__body button", el) || KT.qs("[data-u-close-sheet].icon-btn", el);
      if (first) first.focus({ preventScroll: true });
    });
    return /** @type {HTMLElement} */ (KT.qs(".usheet__panel", el));
  }

  KT.utilities = KT.utilities || {};
  KT.utilities.ui = {
    esc: esc,
    mono: mono,
    sampleTag: sampleTag,
    demoNote: demoNote,
    find: find,
    sections: T,
    steps: steps,
    rows: rows,
    statusView: statusView,
    historyRow: historyRow,
    historySkeleton: historySkeleton,
    formSkeleton: formSkeleton,
    openSheet: openSheet,
    closeSheet: closeSheet
  };
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
