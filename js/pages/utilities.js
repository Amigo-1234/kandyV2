/* ==========================================================================
   Kandy's Treats — Utilities page
   --------------------------------------------------------------------------
   One page, four views, driven by the URL hash so the browser Back button
   behaves the way people expect:

     #                    dashboard (services + history)
     #<flow>              details form       e.g. #airtime
     #<flow>/review       review screen
     #<flow>/done         transaction status

   The controller owns view state only. Catalogue, verification, purchase and
   history all go through KT.utilities.service; markup comes from
   KT.utilities.ui; each service's form comes from KT.utilities.flows.

   PHASE 1: purchase() always answers PAYMENTS_UNAVAILABLE and this page shows
   that honestly. Nothing here fakes a verified customer, a success or a
   receipt.
   ========================================================================== */
(function (KT) {
  "use strict";

  /* Never show a provider's own price inside a plan name (e.g. "- N3,395.00"). */
  function cleanPlanName(s) {
    return String(s == null ? "" : s).replace(/\s*[-–—:@]?\s*(?:\b(?:NGN|N)(?=\s?\d)|₦)\s?\d[\d,]*(?:\.\d+)?/gi, "")
      .replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/\s*[-–—:]\s*$/, "").trim();
  }

  KT.pages = KT.pages || {};

  var svc, ui, flows, rules;
  var root;
  /** Per-flow form state survives moving between form and review. */
  var states = {};
  /** Catalogue slices once loaded. */
  var cats = {};
  var profilePhone = null;
  var historyFilter = "all";
  var historyRows = null; // null = loading
  var homeVisited = false;

  /* ---- Auth helpers ----------------------------------------------------- */

  function signedIn() {
    return !!(KT.auth && KT.auth.isSignedIn && KT.auth.isSignedIn());
  }
  function resolving() {
    return !!(KT.authResolving && KT.authResolving());
  }

  /* ---- Routing ---------------------------------------------------------- */

  function parseHash() {
    var h = (window.location.hash || "").replace(/^#\/?/, "");
    /* Supabase OAuth returns land on #access_token=… — not ours. */
    if (!h || h.indexOf("=") !== -1) return { view: "home" };
    var parts = h.split("/");
    if (parts[0] === "receipt" && /^KTU-[0-9A-F]{18}$/.test(parts[1] || "")) return { view: "receipt", ref: parts[1] };
    if (!flows[parts[0]]) return { view: "home" };
    return { view: parts[1] === "review" ? "review" : parts[1] === "done" ? "done" : "form", flow: parts[0] };
  }

  function go(hash) {
    if (("#" + hash) === window.location.hash) route();
    else window.location.hash = hash;
  }

  function route() {
    ui.closeSheet();
    if (isConnectingOrUnavailable()) return renderConnection();
    var r = parseHash();
    document.documentElement.classList.toggle("u-in-flow", r.view !== "home");
    if (r.view === "home") return renderHome();
    if (r.view === "receipt") return renderReceipt(r.ref);

    var flow = flows[r.flow];
    var st = states[flow.id];
    /* Review / status only make sense with a completed form behind them —
       a reload or a pasted link starts at the details step. */
    if ((r.view === "review" || r.view === "done") && !(st && st.reviewed)) {
      history.replaceState(null, "", "#" + flow.id);
      return renderForm(flow);
    }
    if (r.view === "review") return renderReview(flow);
    if (r.view === "done") return renderDone(flow);
    return renderForm(flow);
  }

  function isConnectingOrUnavailable() {
    var availability = KT.utilities.availability;
    return availability === "connecting" || availability === "unavailable";
  }

  function renderConnection() {
    var connecting = KT.utilities.availability === "connecting";
    document.documentElement.classList.remove("u-in-flow");
    KT.mount(root,
      '<section class="ucard uempty" role="status">' +
        (connecting
          ? '<h1>Connecting to Utilities…</h1><p>Getting live payment options.</p>'
          : '<h1>Utilities are temporarily unavailable</h1><p>Try again in a moment.</p>' +
            '<button type="button" class="btn btn--primary" data-u-reconnect>Try again</button>') +
      "</section>");
  }

  function scrollTop() {
    window.scrollTo(0, 0);
  }

  function focusHeading() {
    var h = KT.qs("[data-u-focus]", root);
    if (h) h.focus({ preventScroll: true });
  }

  /* ======================================================================
     Dashboard
     ====================================================================== */

  function renderHome() {
    var tiles = KT.utilities.tiles.map(function (t) {
      return '<button type="button" class="utile' + (t.soon ? " is-soon" : "") + (t.featured ? " is-featured" : "") +
          '" data-u-tile="' + t.id + '">' +
        '<span class="utile__icon">' + KT.icon(t.icon, 24) + "</span>" +
        '<span class="utile__label">' + t.label + "</span>" +
        '<span class="utile__sub">' + t.sub + "</span>" +
        (t.soon ? '<span class="utag utag--soon">Soon</span>' : t.tag ? '<span class="utag utag--new">' + t.tag + "</span>" : "") +
      "</button>";
    }).join("");

    var cashOn = !!flows.airtimeCash;

    KT.mount(root,
      '<div class="uhome u-enter">' +
        '<section class="uhero" aria-labelledby="u-home-title">' +
          '<div class="uhero__text">' +
            '<p class="eyebrow eyebrow--light">Kandy\'s Utilities</p>' +
            '<h1 class="display-lg" id="u-home-title" tabindex="-1" data-u-focus>' +
              (cashOn ? "Top up, pay bills &amp; cash out" : "Top up &amp; pay bills") + "</h1>" +
            "<p>" + (cashOn
              ? "Airtime, data, power, TV and internet — and turn spare airtime into cash. Right next to your favourite meals."
              : "Airtime, data, electricity, TV and internet — right next to your favourite meals.") + "</p>" +
          "</div>" +
          (svc.isDemo ? '<span class="uhero__pill">' + KT.icon("sparkle", 15) + "Preview · payments launch soon</span>" : "") +
        "</section>" +

        '<div class="uhome__grid">' +
          '<div class="uhome__main">' +
            '<section class="ucard uwallet" aria-labelledby="u-wallet-title" data-u-wallet>' + walletCardHTML() + "</section>" +
            /* Airtime to cash gets its own banner when it is switched on
               (see OFF in js/utilities/flows.js). */
            (cashOn ? '<button type="button" class="ufeature" data-u-tile="airtimeCash">' +
              '<span class="ufeature__ring" aria-hidden="true"></span>' +
              '<span class="ufeature__text">' +
                '<span class="ufeature__eyebrow">' + KT.icon("sparkle", 14) + "New on Kandy's</span>" +
                '<strong>Turn spare airtime into cash</strong>' +
                '<span class="ufeature__sub">Up to <b>80%</b> back, paid straight to your bank account.</span>' +
              "</span>" +
              '<span class="ufeature__nets" aria-hidden="true">' +
                (KT.utilitiesDemo ? KT.utilitiesDemo.networks.map(function (n) { return ui.mono(n, "sm"); }).join("") : "") +
              "</span>" +
              '<span class="ufeature__cta">Convert now' + KT.icon("arrowRight", 16) + "</span>" +
            "</button>" : "") +
            '<section class="ucard usvc" aria-labelledby="u-svc-title">' +
              '<div class="ucard__head"><h2 id="u-svc-title">Services</h2>' +
                '<span class="ucard__meta">Tap to start</span></div>' +
              '<div class="utiles">' + tiles + "</div>" +
            "</section>" +


            '<section class="ucard uhist" aria-labelledby="u-hist-title">' +
              '<div class="ucard__head"><h2 id="u-hist-title">' + KT.icon("history", 19) + "Transaction history</h2></div>" +
              '<div class="uhist__filters" role="group" aria-label="Filter history">' +
                [["all", "All"]].concat(Object.keys(flows).map(function (k) { return [k, flows[k].short]; }))
                  .map(function (f) {
                    return '<button type="button" class="chip' + (f[0] === historyFilter ? " is-active" : "") +
                      '" aria-pressed="' + (f[0] === historyFilter) + '" data-u-hfilter="' + f[0] + '">' + f[1] + "</button>";
                  }).join("") +
              "</div>" +
              '<div data-u-history aria-live="polite"></div>' +
            "</section>" +
          "</div>" +

          '<aside class="uhome__side">' +
            (!svc.isDemo ? "" : '<section class="ucard uinfo" aria-labelledby="u-info-title">' +
              '<h2 id="u-info-title">' + KT.icon("info", 18) + "About this preview</h2>" +
              "<ul>" +
                "<li>" + KT.icon("check", 15) + "<span>Explore every screen — " + (cashOn ? "airtime to cash, " : "") + "airtime, data, power, TV and internet.</span></li>" +
                "<li>" + KT.icon("check", 15) + "<span>Plans" + (cashOn ? ", packages and rates" : " and packages") + " marked <strong>Sample</strong> are illustrations, not live prices.</span></li>" +
                "<li>" + KT.icon("check", 15) + "<span>No payment is taken and nothing is sent to a provider yet.</span></li>" +
              "</ul>" +
            "</section>") +
            '<div data-u-basket></div>' +
          "</aside>" +
        "</div>" +
      "</div>");

    paintHistory();
    paintBasket();
    loadWallet();
    scrollTop();
    if (homeVisited) focusHeading();
    homeVisited = true;
  }

  function paintHistory() {
    var host = KT.qs("[data-u-history]", root);
    if (!host) return;
    KT.qsa("[data-u-hfilter]", root).forEach(function (b) {
      var on = b.getAttribute("data-u-hfilter") === historyFilter;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });

    if (historyRows === null || resolving()) {
      host.innerHTML = KT.loadingLabel("Loading your utility payments…") +
        '<ul class="uhist__list">' + ui.historySkeleton(3) + "</ul>";
      return;
    }
    if (historyRows === "error") {
      host.innerHTML = '<div class="uempty">' +
        '<span class="uempty__art uempty__art--error">' + KT.icon("alert", 28) + "</span>" +
        "<h3>Couldn't load your history</h3><p>Check your connection and try again.</p>" +
        '<button type="button" class="btn btn--soft btn--sm" data-u-hretry>Try again</button></div>';
      return;
    }
    if (!signedIn()) {
      host.innerHTML = '<div class="uempty">' +
        '<span class="uempty__art">' + KT.icon("lock", 28) + "</span>" +
        "<h3>Sign in or continue as a guest</h3>" +
        "<p>Your airtime, data and bill payments will be listed here, kept private to you.</p>" +
        '<div class="uempty__acts">' + KT.guestButton("Continue as guest", null, "btn--primary btn--sm") +
        '<a class="btn btn--ghost btn--sm" href="' + KT.url("pages/login.html?next=utilities") + '">Sign in</a></div></div>';
      return;
    }
    var list = historyRows.filter(function (t) { return historyFilter === "all" || t.service === historyFilter; });
    if (!list.length) {
      var f = flows[historyFilter];
      host.innerHTML = '<div class="uempty">' +
        '<span class="uempty__art">' + KT.icon(f ? f.icon : "receipt", 28) + "</span>" +
        "<h3>" + (f ? "No " + f.short.toLowerCase() + " payments yet" : "No utility payments yet") + "</h3>" +
        "<p>When payments go live, every top-up and bill you pay will appear here with its status.</p></div>";
      return;
    }
    host.innerHTML = '<ul class="uhist__list">' + list.map(function (t) { return ui.historyRow(t, flows); }).join("") + "</ul>";
  }

  function loadHistory() {
    historyRows = null;
    paintHistory();
    svc.history().then(function (rows) {
      historyRows = rows || [];
      paintHistory();
    }).catch(function () {
      historyRows = "error";
      paintHistory();
    });
  }

  /** A quiet way back to the food side, with the live basket count. */
  function paintBasket() {
    var host = KT.qs("[data-u-basket]", root);
    if (!host || !KT.cart) return;
    var sum = KT.cart.summary ? KT.cart.summary() : null;
    var count = sum ? sum.count : 0;
    host.innerHTML = count > 0
      ? '<button type="button" class="ucard ubasket" data-open-cart>' +
          '<span class="ubasket__icon">' + KT.icon("cart", 20) + '<span class="ubasket__badge">' + count + "</span></span>" +
          '<span class="ubasket__text"><strong>Your basket</strong><small>' + KT.plural(count, "item") + " · " +
            KT.naira(sum.total) + "</small></span>" + KT.icon("chevronRight", 18) + "</button>"
      : '<a class="ucard ubasket" href="' + KT.url("pages/menu.html") + '">' +
          '<span class="ubasket__icon">' + KT.icon("grid", 20) + "</span>" +
          '<span class="ubasket__text"><strong>Hungry too?</strong><small>Browse the Kandy\'s menu</small></span>' +
          KT.icon("chevronRight", 18) + "</a>";
  }

  function comingSoon(tile) {
    var panel = ui.openSheet({
      title: tile.label,
      body: '<div class="usoon">' +
        '<span class="usoon__art">' + KT.icon(tile.icon, 30) + "</span>" +
        '<span class="utag utag--soon">Coming soon</span>' +
        "<p>" + ui.esc(tile.blurb) + "</p>" +
        '<button type="button" class="btn btn--primary btn--block" data-u-close-sheet>Got it</button>' +
      "</div>"
    });
    return panel;
  }

  /* ======================================================================
     Details form
     ====================================================================== */

  function stateFor(flow) {
    if (!states[flow.id]) {
      states[flow.id] = {
        values: Object.assign({}, flow.defaults || {}),
        touched: {},
        verify: {},
        manual: {},
        reviewed: false,
        ref: null
      };
    }
    return states[flow.id];
  }

  function ctxFor(flow, sec) {
    return { flow: flow, sec: sec, state: stateFor(flow), cat: cats[flow.catalogue] };
  }

  function flowHead(flow, back, backLabel) {
    return '<div class="uflow__top">' +
      '<a class="uback" href="' + back + '" aria-label="' + backLabel + '">' + KT.icon("arrowLeft", 20) + "</a>" +
      '<span class="uflow__icon">' + KT.icon(flow.icon, 22) + "</span>" +
      '<div class="uflow__titles"><h1 class="display-sm" tabindex="-1" data-u-focus>' + flow.title + "</h1>" +
        "<p>" + flow.lede + "</p></div>" +
      (svc.isDemo ? '<span class="utag utag--demo" title="Demonstration mode">Demo</span>' : "") +
    "</div>";
  }

  function renderForm(flow) {
    var cat = cats[flow.catalogue];
    KT.mount(root,
      '<div class="uflow u-enter" data-u-flow="' + flow.id + '">' +
        flowHead(flow, "#", "Back to Utilities") +
        ui.steps("details") +
        '<div class="uflow__grid">' +
          '<form class="ucard uform" novalidate data-u-form aria-label="' + flow.title + ' details">' +
            (cat ? formBody(flow) : ui.formSkeleton() + KT.loadingLabel("Loading " + flow.short + "…")) +
          "</form>" +
          '<aside class="uflow__side">' +
            '<div class="ucard usum">' +
              "<h2>Summary</h2>" +
              '<div data-u-summary>' + (cat ? summaryHTML(flow) : KT.skeleton.lines(4)) + "</div>" +
              '<div class="usum__total"><span>' + (flow.totalLabel || "Total") + '</span><strong data-u-total>' + totalText(flow) + "</strong></div>" +
              '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-continue' + (cat ? "" : " disabled") + ">" +
                "Review purchase" + KT.icon("arrowRight", 18) + "</button>" +
            "</div>" +
          "</aside>" +
        "</div>" +
        '<div class="ubar">' +
          '<div class="ubar__total"><small>' + (flow.totalLabel || "Total") + '</small><strong data-u-total>' + totalText(flow) + "</strong></div>" +
          '<button type="button" class="btn btn--primary" data-u-continue' + (cat ? "" : " disabled") + ">Continue" +
            KT.icon("arrowRight", 18) + "</button>" +
        "</div>" +
      "</div>");
    scrollTop();
    focusHeading();

    if (!cat) {
      svc.catalogue(flow.catalogue).then(function (c) {
        cats[flow.catalogue] = c;
        var r = parseHash();
        if (r.flow === flow.id && r.view === "form") renderForm(flow);
      }).catch(function () {
        var form = KT.qs("[data-u-form]", root);
        if (!form) return;
        form.innerHTML = '<div class="uempty">' +
          '<span class="uempty__art uempty__art--error">' + KT.icon("alert", 28) + "</span>" +
          "<h3>Couldn't load " + flow.short.toLowerCase() + " options</h3>" +
          "<p>Check your connection and try again.</p>" +
          '<button type="button" class="btn btn--primary btn--sm" data-u-retry>Try again</button></div>';
      });
      return;
    }
    paintMine();
    /* Re-show errors for anything already touched (e.g. after Edit details). */
    flow.sections.forEach(function (sec) {
      if (stateFor(flow).touched[sec.id]) checkSection(flow, sec, false);
    });
  }

  function formBody(flow) {
    return flow.sections.map(function (sec) { return renderSection(flow, sec); }).join("") +
      (svc.isDemo ? ui.demoNote("Preview mode — you can fill this in and review it, but no payment will be taken.") : "");
  }

  function renderSection(flow, sec) {
    return ui.sections[sec.type].render(ctxFor(flow, sec));
  }

  function rerender(flow, sec) {
    var node = KT.qs('[data-u-sec="' + sec.id + '"]', root);
    if (!node) return;
    var active = document.activeElement;
    var activeKey = active && active.getAttribute && active.getAttribute("data-u-input");
    var wrap = document.createElement("div");
    wrap.innerHTML = renderSection(flow, sec);
    node.replaceWith(wrap.firstElementChild);
    if (stateFor(flow).touched[sec.id]) checkSection(flow, sec, false);
    if (activeKey) {
      var again = KT.qs('[data-u-input="' + activeKey + '"]', root);
      if (again && again !== active) again.focus();
    }
    paintMine();
  }

  function summaryHTML(flow) {
    var cat = cats[flow.catalogue];
    return cat ? ui.rows(flow.summary(stateFor(flow).values, cat)) : "";
  }

  function totalText(flow) {
    var cat = cats[flow.catalogue];
    var n = cat ? (flow.total || flow.amount)(stateFor(flow).values, cat) : 0;
    return n > 0 ? KT.naira(n) : "₦0";
  }

  function paintSummary(flow) {
    var s = KT.qs("[data-u-summary]", root);
    if (s) s.innerHTML = summaryHTML(flow);
    KT.qsa("[data-u-total]", root).forEach(function (t) { t.textContent = totalText(flow); });
  }

  /** Show or clear one section's error. Returns the error (or null). */
  function checkSection(flow, sec, focus) {
    var err = ui.sections[sec.type].validate(ctxFor(flow, sec));
    var node = KT.qs('[data-u-sec="' + sec.id + '"]', root);
    if (!node) return err;
    node.classList.toggle("has-error", !!err);
    var msg = KT.qs("[data-u-err]", node);
    if (msg) msg.innerHTML = err ? KT.icon("alert", 14) + "<span>" + ui.esc(err) + "</span>" : "";
    var ctl = KT.qs("input:not([disabled])", node);
    if (ctl) {
      if (err) ctl.setAttribute("aria-invalid", "true");
      else ctl.removeAttribute("aria-invalid");
    }
    if (err && focus) {
      var target = ctl || KT.qs("button:not([disabled])", node);
      node.scrollIntoView({ behavior: KT.prefersReducedMotion ? "auto" : "smooth", block: "center" });
      if (target) target.focus({ preventScroll: true });
    }
    return err;
  }

  function sectionByKey(flow, key) {
    return flow.sections.filter(function (s) { return s.key === key; })[0];
  }

  /** Apply a value change and repaint whatever depends on it. */
  function setValue(flow, key, value, opts) {
    opts = opts || {};
    var st = stateFor(flow);
    if (st.values[key] === value && !opts.force) return;
    st.values[key] = value;
    st.reviewed = false;

    var own = sectionByKey(flow, key);
    (own && own.resets || []).forEach(function (k) { delete st.values[k]; });

    /* Anything an account verification was based on invalidates it. */
    flow.sections.forEach(function (sec) {
      if (sec.type === "account" && st.verify[sec.id] &&
          (key === sec.key || (sec.deps || []).indexOf(key) !== -1 || (own && (own.resets || []).indexOf(sec.key) !== -1))) {
        delete st.verify[sec.id];
        var slot = KT.qs('[data-u-verify-slot="' + sec.id + '"]', root);
        if (slot) slot.innerHTML = "";
      }
    });

    var touchedKeys = [key].concat(own && own.resets || []);
    flow.sections.forEach(function (sec) {
      var dep = (sec.deps || []).some(function (d) { return touchedKeys.indexOf(d) !== -1; });
      var self = sec.key === key && !opts.typing;
      var reset = (own && own.resets || []).indexOf(sec.key) !== -1;
      if (dep || self || reset) rerender(flow, sec);
    });
    if (own && st.touched[own.id] && opts.typing) checkSection(flow, own, false);
    paintSummary(flow);
  }

  /* ---- "My number" ------------------------------------------------------ */

  function paintMine() {
    KT.qsa("[data-u-mine]", root).forEach(function (b) {
      b.hidden = !profilePhone;
    });
  }

  function loadProfilePhone() {
    if (!signedIn() || !KT.services || !KT.services.account) return;
    KT.services.account.profile().then(function (p) {
      var phone = p && (p.phone || p.phoneNumber);
      profilePhone = phone && rules.isValidPhone(phone) ? rules.localPhone(phone) : null;
      paintMine();
    }).catch(function () { /* the button simply stays hidden */ });
  }

  /* ---- Verification ----------------------------------------------------- */

  function runVerify(flow, sec) {
    var st = stateFor(flow);
    st.touched[sec.id] = true;
    if (checkSection(flow, sec, true)) return;
    var slot = KT.qs('[data-u-verify-slot="' + sec.id + '"]', root);
    var btn = /** @type {HTMLButtonElement} */ (KT.qs('[data-u-verify="' + sec.id + '"]', root));
    st.verify[sec.id] = { status: "loading" };
    if (slot) slot.innerHTML = ui.sections.account.verifyCard(ctxFor(flow, sec));
    if (btn) btn.disabled = true;
    var req = flow.request(st.values, cats[flow.catalogue]);
    var snapshot = st.values[sec.key];
    svc.verifyCustomer(req).then(function (v) {
      return v;
    }, function (e) {
      return { status: "error", demo: svc.isDemo, message: (e && e.message) || "Please try again." };
    }).then(function (v) {
      /* Ignore an answer for a number that has since been edited. */
      if (st.values[sec.key] !== snapshot) return;
      st.verify[sec.id] = v;
      var s2 = KT.qs('[data-u-verify-slot="' + sec.id + '"]', root);
      if (s2) s2.innerHTML = ui.sections.account.verifyCard(ctxFor(flow, sec));
      var b2 = /** @type {HTMLButtonElement} */ (KT.qs('[data-u-verify="' + sec.id + '"]', root));
      if (b2) b2.disabled = false;
    });
  }

  /* ---- Sheet picker (DisCos) ------------------------------------------- */

  function openPicker(flow, sec) {
    var ctx = ctxFor(flow, sec);
    var panel = ui.openSheet({
      title: sec.label,
      body: '<div class="usearch">' + KT.icon("search", 18) +
          '<input class="input" type="search" placeholder="Search by name, code or state" aria-label="Search ' +
            ui.esc(sec.label.toLowerCase()) + '" data-u-sheet-search></div>' +
        '<div class="ulist" role="listbox" aria-label="' + ui.esc(sec.label) + '" data-u-sheet-list>' +
          ui.sections.provider.sheetList(ctx, "") + "</div>"
    });
    var list = KT.qs("[data-u-sheet-list]", panel);
    KT.qs("[data-u-sheet-search]", panel).addEventListener("input", function (e) {
      list.innerHTML = ui.sections.provider.sheetList(ctxFor(flow, sec), /** @type {HTMLInputElement} */ (e.target).value);
    });
    panel.addEventListener("click", function (e) {
      var pick = /** @type {HTMLElement} */ (e.target).closest("[data-u-pick]");
      if (!pick) return;
      setValue(flow, pick.getAttribute("data-u-pick"), pick.getAttribute("data-value"));
      stateFor(flow).touched[sec.id] = true;
      checkSection(flow, sec, false);
    });
  }

  /* ---- Continue --------------------------------------------------------- */

  function submitForm(flow) {
    var st = stateFor(flow);
    var first = null;
    flow.sections.forEach(function (sec) {
      st.touched[sec.id] = true;
      var err = checkSection(flow, sec, false);
      if (err && !first) first = sec;
    });
    if (first) {
      /* Inline errors + focus on the first one; a toast here only covered
         the field it was pointing at. */
      checkSection(flow, first, true);
      return;
    }
    st.reviewed = true;
    st.ref = svc.newRef();
    go(flow.id + "/review");
  }

  /* ======================================================================
     Review
     ====================================================================== */

  function renderReview(flow) {
    var st = stateFor(flow), cat = cats[flow.catalogue];
    var amount = flow.amount(st.values, cat);
    var verifySec = flow.sections.filter(function (s) { return s.verify; })[0];
    var vstate = verifySec && st.verify[verifySec.id];
    var payable = signedIn();
    var sell = flow.kind === "sell";
    var fee = sell ? null : svc.fee(flow.id);
    var total = sell ? flow.total(st.values, cat) : amount + (fee || 0);

    var cta = payable
      ? '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-pay>' + KT.icon(sell ? "swap" : "lock", 18) +
          (sell ? "Convert " + KT.naira(amount) + " airtime" : "Pay " + KT.naira(total)) + "</button>"
      : resolving()
        ? '<button type="button" class="btn btn--primary btn--block btn--lg" disabled>' + KT.spinner(16) + "Checking your account…</button>"
        : KT.guestButton("Continue as guest", null, "btn--primary btn--block btn--lg") +
          '<a class="btn btn--ghost btn--block" href="' + KT.url("pages/login.html?next=utilities") + '">' +
            "Sign in instead</a>";

    KT.mount(root,
      '<div class="uflow u-enter" data-u-flow="' + flow.id + '">' +
        flowHead(flow, "#" + flow.id, "Back to details") +
        ui.steps("review") +
        '<div class="uflow__grid">' +
          '<section class="ucard ureview" aria-labelledby="u-review-title">' +
            '<h2 class="sr-only" id="u-review-title">Review your purchase</h2>' +
            '<div class="ureview__hero">' +
              '<span class="ureview__icon">' + KT.icon(flow.icon, 26) + "</span>" +
              "<small>" + (flow.reviewLabel || "You're paying") + "</small>" +
              '<strong class="ureview__amount">' + KT.naira(amount) + "</strong>" +
              "<span>" + ui.esc(flow.recipient(st.values, cat)) + "</span>" +
            "</div>" +
            ui.rows(flow.summary(st.values, cat).concat(flow.reviewRows ? flow.reviewRows(st.values, cat) : [
              { label: "Service fee", value: fee == null ? "Shown before you pay" : fee ? KT.naira(fee) : "Free" },
              { label: "Total", value: KT.naira(total), strong: true }
            ])) +
            (verifySec
              ? '<div class="ureview__verify">' +
                  (vstate && vstate.status !== "loading"
                    ? ui.sections.account.verifyCard(ctxFor(flow, verifySec))
                    : '<div class="uvcard uvcard--preview"><span class="uvcard__icon">' + KT.icon("shield", 18) + "</span>" +
                      '<div class="uvcard__body"><strong>Not verified</strong><span>' + (svc.isDemo
                        ? "At launch, we will confirm the account holder\'s name with the provider before any payment."
                        : "Tap Verify on the previous screen to confirm the account holder\'s name before paying.") + "</span></div></div>") +
                "</div>"
              : "") +
            '<p class="ureview__check">' + KT.icon("alert", 16) +
              "<span>" + (sell
                ? "Check the number and bank details carefully. Airtime can't be returned once it has been transferred."
                : "Check the details carefully. Top-ups and bill payments can't be reversed once delivered.") + "</span></p>" +
            (svc.isDemo ? ui.demoNote("Preview mode — utility payments are not live yet. You will not be charged.") : "") +
          "</section>" +
          '<aside class="uflow__side">' +
            '<div class="ucard usum">' +
              "<h2>" + (sell ? "Ready to convert?" : "Ready to pay?") + "</h2>" +
              (sell ? '<div class="usum__total"><span>You receive</span><strong>' + KT.naira(total) + "</strong></div>" : "") +
              "<p class=\"usum__note\">" + (payable
                ? (sell ? "You'll confirm the conversion on the next screen." : "You'll confirm the payment on the next screen.")
                : "Sign in to your Kandy's account to pay. You'll come straight back here.") + "</p>" +
              cta +
              '<a class="btn btn--ghost btn--block" href="#' + flow.id + '">Edit details</a>' +
            "</div>" +
          "</aside>" +
        "</div>" +
        '<div class="ubar">' +
          '<div class="ubar__total"><small>' + (flow.totalLabel || "Total") + "</small><strong>" + KT.naira(total) + "</strong></div>" +
          (payable
            ? '<button type="button" class="btn btn--primary" data-u-pay>' + KT.icon(sell ? "swap" : "lock", 17) +
                (sell ? "Convert now" : "Pay now") + "</button>"
            : resolving()
              ? '<button type="button" class="btn btn--primary" disabled>' + KT.spinner(16) + "</button>"
              : KT.guestButton("Continue as guest", null, "btn--primary")) +
        "</div>" +
      "</div>");
    scrollTop();
    focusHeading();
  }

  /* ======================================================================
     Utility wallet — the only way to pay for utilities
     ====================================================================== */

  var wallet = null;            // last my_utility_wallet() result
  var walletErr = false;

  function walletCardHTML() {
    if (!signedIn()) {
      return '<div class="uwallet__top"><span class="uwallet__icon">' + KT.icon("wallet", 22) + "</span>" +
        '<div class="uwallet__bal"><small id="u-wallet-title">Utility wallet</small><strong>Use as a guest or sign in</strong></div></div>' +
        '<div class="uwallet__acts">' + KT.guestButton("Continue as guest", null, "btn--primary") +
        '<a class="btn btn--ghost" href="' + KT.url("pages/login.html?next=utilities") + '">Sign in</a></div>';
    }
    var bal = wallet ? KT.naira(wallet.balance) : walletErr ? "—" : "…";
    return '<div class="uwallet__top"><span class="uwallet__icon">' + KT.icon("wallet", 22) + "</span>" +
        '<div class="uwallet__bal"><small id="u-wallet-title">Utility wallet</small>' +
          '<strong data-u-wbal aria-live="polite">' + bal + "</strong></div>" +
        (walletErr ? '<button type="button" class="btn btn--ghost btn--sm" data-u-wretry>Retry</button>' : "") +
      "</div>" +
      '<div class="uwallet__acts">' +
        '<button type="button" class="btn btn--primary" data-u-addmoney>' + KT.icon("plus", 17) + "Add money</button>" +
        '<button type="button" class="btn btn--soft" data-u-move>' + KT.icon("swap", 17) + "From Kandy's wallet</button>" +
      "</div>" +
      '<p class="uwallet__note">Airtime, data and bills are paid from this balance.</p>';
  }

  function paintWallet() {
    var host = KT.qs("[data-u-wallet]", root);
    if (host) host.innerHTML = walletCardHTML();
  }

  function loadWallet() {
    if (!signedIn()) { wallet = null; paintWallet(); return Promise.resolve(null); }
    walletErr = false;
    return svc.wallet().then(function (w) { wallet = w; paintWallet(); return w; },
      function () { walletErr = true; paintWallet(); return null; });
  }

  function copyBtn(text, label) {
    return '<button type="button" class="btn btn--soft btn--sm" data-u-sheet-copy="' + ui.esc(text) + '">' + (label || "Copy") + "</button>";
  }
  function bindSheetCopy(panel) {
    KT.qsa("[data-u-sheet-copy]", panel).forEach(function (b) {
      b.addEventListener("click", function () {
        var text = b.getAttribute("data-u-sheet-copy");
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { KT.toast("Copied.", "success"); });
      });
    });
  }

  /* Add money: a ONE-TIME account number for exactly the amount chosen,
     valid for 30 minutes. The transfer is credited by Nyra's signed webhook;
     this sheet just follows it. */
  var fundTimer = null;

  function openAddMoney(need) {
    window.clearTimeout(fundTimer);
    var min = wallet && wallet.fundingMin ? wallet.fundingMin : 300;
    var max = wallet && wallet.fundingMax ? wallet.fundingMax : 500000;
    var fee = wallet && wallet.fundingFee != null ? wallet.fundingFee : 100;
    var start = need ? Math.max(min, Math.ceil(need / 100) * 100) : "";
    var panel = ui.openSheet({
      title: "Add money",
      onClose: function () { window.clearTimeout(fundTimer); },
      body: '<div class="ufund">' +
        (need ? '<p class="ufund__need">You need ' + KT.naira(need) + " more for this purchase.</p>" : "") +
        '<p class="ufund__lead">Choose how much to add. We\'ll give you an account number to transfer to from your bank app.</p>' +
        '<label class="field"><span class="field__label">Amount to add to your wallet</span>' +
          '<span class="umove__input"><span aria-hidden="true">₦</span>' +
          '<input class="input" type="text" inputmode="numeric" autocomplete="off" maxlength="9" placeholder="1,000" value="' + start + '" data-u-fund-amt></span></label>' +
        '<div class="ufund__chips">' + [1000, 2000, 5000, 10000].map(function (a) {
          return '<button type="button" class="chip" data-u-fund-chip="' + a + '">' + KT.naira(a) + "</button>"; }).join("") + "</div>" +
        '<div class="umove__calc" aria-live="polite" data-u-fund-calc></div>' +
        '<p class="field__error" data-u-fund-err hidden></p>' +
        (svc.isDemo ? ui.demoNote("Adding money isn't live yet. No account number will be created.") : "") +
        '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-fund-go>Get account number</button>' +
        '<button type="button" class="btn btn--ghost btn--block" data-u-sheet-move>' + KT.icon("swap", 17) + "Move from Kandy's wallet instead</button>" +
      "</div>"
    });
    var input = /** @type {HTMLInputElement} */ (KT.qs("[data-u-fund-amt]", panel));
    var err = KT.qs("[data-u-fund-err]", panel);
    var go = /** @type {HTMLButtonElement} */ (KT.qs("[data-u-fund-go]", panel));
    function amount() { return Math.floor(Number(String(input.value).replace(/[^0-9]/g, ""))) || 0; }
    function check() {
      var a = amount();
      var e = !a ? "" : a < min ? "The minimum is " + KT.naira(min) + "." : a > max ? "The maximum is " + KT.naira(max) + "." : "";
      err.textContent = e; err.hidden = !e;
      KT.qs("[data-u-fund-calc]", panel).innerHTML = a && !e ? ui.rows([
          { label: "Wallet receives", value: KT.naira(a) },
          { label: "Funding fee", value: "+ " + KT.naira(fee) },
          { label: "You transfer", value: KT.naira(a + fee), strong: true }
        ]) : '<p class="umove__hint">A ' + KT.naira(fee) + " funding fee is added to each top-up.</p>";
      go.disabled = !a || !!e;
      go.textContent = a && !e ? "Get account number · " + KT.naira(a + fee) : "Get account number";
    }
    input.addEventListener("input", check);
    KT.qsa("[data-u-fund-chip]", panel).forEach(function (c) {
      c.addEventListener("click", function () { input.value = c.getAttribute("data-u-fund-chip"); check(); });
    });
    check();
    KT.qs("[data-u-sheet-move]", panel).addEventListener("click", function () { openMove(need); });
    go.addEventListener("click", function () {
      var done = KT.busy(go, "Creating your account number…");
      if (!done) return;
      svc.fund(amount()).then(function (f) {
        done();
        showFunding(f);
      }, function (e) {
        done();
        err.textContent = (e && e.message) || "We couldn't create an account number. Please try again.";
        err.hidden = false;
      });
    });
  }

  function showFunding(f) {
    window.clearTimeout(fundTimer);
    var acc = f.account || {};
    var send = f.transfer || f.amount;
    var panel = ui.openSheet({
      title: "Transfer to add money",
      onClose: function () { window.clearTimeout(fundTimer); },
      body: '<div class="ufund">' +
        '<p class="ufund__lead">Transfer <strong>exactly ' + KT.naira(send) + "</strong> from your bank app to this account. It's for this top-up only.</p>" +
        (f.feeAdded ? '<p class="ufund__split">' + KT.naira(f.amount) + " to your wallet + " + KT.naira(f.feeAdded) + " funding fee</p>" : "") +
        '<div class="ufund__acct">' +
          "<small>" + ui.esc(acc.bank || "Bank") + "</small>" +
          "<strong>" + ui.esc(acc.number || "") + "</strong>" +
          "<span>" + ui.esc(acc.name || "") + "</span>" +
          '<div class="ufund__copy">' + copyBtn(acc.number || "", "Copy number") + copyBtn(String(send), "Copy amount") + "</div>" +
        "</div>" +
        '<div class="ufund__wait" data-u-fund-state aria-live="polite">' + KT.spinner(16) +
          '<span>Waiting for your transfer… <b data-u-fund-left></b></span></div>' +
        '<ul class="ufund__tips"><li>' + KT.icon("info", 15) + "<span>Send the exact amount, in one transfer.</span></li>" +
          "<li>" + KT.icon("check", 15) + "<span>Your Utility wallet updates by itself, usually within a minute. You can close this.</span></li></ul>" +
        '<button type="button" class="btn btn--ghost btn--block" data-u-close-sheet>Close</button>' +
      "</div>"
    });
    bindSheetCopy(panel);
    var state = KT.qs("[data-u-fund-state]", panel);
    var expires = new Date(f.expiresAt).getTime();

    function tick() {
      var left = KT.qs("[data-u-fund-left]", panel);
      if (left && expires) {
        var ms = Math.max(0, expires - Date.now());
        left.textContent = Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0") + " left";
      }
    }
    function finish(html) { if (state) { state.className = "ufund__done"; state.innerHTML = html; } }
    var polls = 0;
    function poll() {
      if (!document.body.contains(panel)) return;
      tick();
      if (polls++ % 5) { fundTimer = window.setTimeout(poll, 1000); return; }   // ask the server every ~5s
      svc.funding(f.reference).then(function (s) {
        if (!document.body.contains(panel)) return;
        if (s && s.status === "paid") {
          finish(KT.icon("check", 18) + "<span><b>" + KT.naira(s.credited != null ? s.credited : s.amount) + "</b> added to your Utility wallet.</span>");
          KT.toast("Utility wallet funded.", "success");
          loadWallet();
          return;
        }
        if (s && (s.status === "expired" || s.status === "failed")) {
          finish(KT.icon("alert", 18) + '<span>This account number has expired. If you already sent money, it will still be added once it arrives. ' +
            '<button type="button" class="btn btn--soft btn--sm" data-u-fund-again>Start again</button></span>');
          var again = KT.qs("[data-u-fund-again]", panel);
          if (again) again.addEventListener("click", function () { openAddMoney(0); });
          return;
        }
        fundTimer = window.setTimeout(poll, 1000);
      }, function () { fundTimer = window.setTimeout(poll, 3000); });
    }
    poll();
  }

  /* Move money from Kandy's wallet. The fee comes out of the amount moved. */
  function openMove(need) {
    var fee = wallet && wallet.transferFee != null ? wallet.transferFee : 50;
    var min = wallet && wallet.transferMin != null ? wallet.transferMin : 100;
    var kandy = wallet && wallet.kandyBalance;
    var requestId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, function (c) {
          return (Number(c) ^ (Math.random() * 16 >> Number(c) / 4)).toString(16); });
    var suggest = need ? need + fee : "";
    var panel = ui.openSheet({
      title: "Move from Kandy's wallet",
      body: '<div class="umove">' +
        '<p class="umove__from">' + KT.icon("wallet", 16) + "Kandy's wallet balance: <strong>" +
          (kandy == null ? "—" : KT.naira(kandy)) + "</strong></p>" +
        '<label class="field"><span class="field__label">Amount to move</span>' +
          '<span class="umove__input"><span aria-hidden="true">₦</span>' +
          '<input class="input" type="text" inputmode="numeric" autocomplete="off" maxlength="9" placeholder="1,000" value="' + suggest + '" data-u-move-amt></span></label>' +
        '<div class="umove__calc" aria-live="polite" data-u-move-calc></div>' +
        (svc.isDemo ? ui.demoNote("Moving money isn't live yet. Nothing will be taken from your Kandy's wallet.") : "") +
        '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-move-go disabled>Move money</button>' +
        '<button type="button" class="btn btn--ghost btn--block" data-u-close-sheet>Cancel</button>' +
      "</div>"
    });
    var input = /** @type {HTMLInputElement} */ (KT.qs("[data-u-move-amt]", panel));
    var calc = KT.qs("[data-u-move-calc]", panel);
    var go = /** @type {HTMLButtonElement} */ (KT.qs("[data-u-move-go]", panel));
    function amount() { return Math.floor(Number(String(input.value).replace(/[^0-9]/g, ""))) || 0; }
    function update() {
      var a = amount();
      var err = !a ? "" : a < min ? "The minimum is " + KT.naira(min) + "."
        : a <= fee ? "The amount must be more than the " + KT.naira(fee) + " fee."
        : kandy != null && a > kandy ? "That's more than your Kandy's wallet balance."
        : "";
      calc.innerHTML = a ? ui.rows([
          { label: "You move", value: KT.naira(a) },
          { label: "Transfer fee", value: "− " + KT.naira(fee) },
          { label: "Utility wallet receives", value: a > fee ? KT.naira(a - fee) : "—", strong: true }
        ]) + (err ? '<p class="field__error" role="alert">' + err + "</p>" : "")
        : '<p class="umove__hint">A ' + KT.naira(fee) + " fee is taken from the amount you move.</p>";
      go.disabled = !a || !!err;
      go.textContent = a && !err ? "Move " + KT.naira(a) : "Move money";
    }
    input.addEventListener("input", update);
    update();
    setTimeout(function () { input.focus(); }, 60);
    go.addEventListener("click", function () {
      var done = KT.busy(go, "Moving…");
      if (!done) return;
      svc.transfer(amount(), requestId).then(function (r) {
        done();
        if (r && r.status === "insufficient_funds") {
          KT.toast("Your Kandy's wallet balance isn't enough.", "error");
          return;
        }
        if (r && r.status === "wallet_frozen") {
          KT.toast("Your Kandy's wallet is unavailable. Please contact support.", "error");
          return;
        }
        ui.closeSheet();
        KT.toast(KT.naira(r && r.received != null ? r.received : amount() - fee) + " added to your Utility wallet.", "success");
        loadWallet();
      }, function (e) {
        done();
        KT.toast((e && e.message) || "Couldn't move the money. Please try again.", "error");
      });
    });
  }

  /* ---- Payment confirmation sheet -------------------------------------- */

  function openPayment(flow) {
    var st = stateFor(flow), cat = cats[flow.catalogue];
    var amount = flow.amount(st.values, cat);
    var sell = flow.kind === "sell";
    var fee = sell ? null : svc.fee(flow.id);
    var payTotal = amount + (fee || 0);
    var panel = ui.openSheet(sell ? {
      title: "Confirm conversion",
      body: '<div class="upay">' +
        '<div class="upay__swap">' +
          '<div class="upay__leg"><small>You send</small><strong>' + KT.naira(amount) + " airtime</strong>" +
            "<span>" + KT.icon("phone", 14) + ui.esc(KT.utilitiesRules.formatPhone(st.values.phone)) + "</span></div>" +
          '<span class="upay__arrow" aria-hidden="true">' + KT.icon("arrowRight", 18) + "</span>" +
          '<div class="upay__leg is-get"><small>You receive</small><strong>' + KT.naira(flow.total(st.values, cat)) + "</strong>" +
            "<span>" + KT.icon("bank", 14) + ui.esc(flow.recipient(st.values, cat).split("→")[1] || "") + "</span></div>" +
        "</div>" +
        (svc.isDemo ? ui.demoNote("Airtime to cash isn't live yet. Confirming won't take any airtime, use your PIN or contact any provider.") : "") +
        '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-confirm>Confirm conversion</button>' +
        '<button type="button" class="btn btn--ghost btn--block" data-u-close-sheet>Cancel</button>' +
      "</div>"
    } : {
      title: "Confirm payment",
      body: '<div class="upay">' +
        '<div class="upay__amount"><small>' + (fee ? "Total (incl. " + KT.naira(fee) + " fee)" : "Amount") + "</small><strong>" + KT.naira(payTotal) + "</strong>" +
          "<span>" + KT.icon(flow.icon, 15) + ui.esc(flow.short + " · " + flow.recipient(st.values, cat)) + "</span></div>" +
        '<p class="field__label">Pay with</p>' +
        '<div class="upay__methods">' +
          '<div class="upay__method is-on">' +
            '<span class="upay__micon">' + KT.icon("wallet", 18) + "</span>" +
            '<span class="upay__mtext"><strong>Utility wallet</strong><small data-u-wallet-note>Checking your balance…</small></span>' +
          "</div>" +
        "</div>" +
        (svc.isDemo ? ui.demoNote("Utility payments aren't live yet. Confirming will not charge you or contact any provider.") : "") +
        '<button type="button" class="btn btn--primary btn--block btn--lg" data-u-confirm disabled>Pay ' + KT.naira(payTotal) + "</button>" +
        '<button type="button" class="btn btn--ghost btn--block" data-u-close-sheet>Cancel</button>' +
      "</div>"
    });
    var btn = /** @type {HTMLButtonElement} */ (KT.qs("[data-u-confirm]", panel));
    var short = 0;                 // how much more the customer needs, if any

    /* The balance decides the button: Pay, or Add money for the shortfall.
       The server re-checks the balance under a lock, so this is only a hint. */
    if (!sell) {
      var wNote = KT.qs("[data-u-wallet-note]", panel);
      loadWallet().then(function (w) {
        if (!w) {
          if (wNote) wNote.textContent = "Couldn't load your balance";
          return;
        }
        var bal = Number(w.balance) || 0;
        if (w.status === "frozen") {
          wNote.textContent = "Unavailable — contact support";
          return;
        }
        if (svc.isDemo || bal >= payTotal) {
          wNote.textContent = "Balance " + KT.naira(bal) + (svc.isDemo ? "" : " · paid instantly");
          btn.disabled = false;
        } else {
          short = payTotal - bal;
          wNote.textContent = "Balance " + KT.naira(bal) + " · " + KT.naira(short) + " short";
          btn.disabled = false;
          btn.textContent = "Add money to continue";
        }
      });
    }

    /* The PIN is never needed beyond this point; nothing in Phase 1 uses it. */
    btn.addEventListener("click", function () {
      if (short > 0) { openAddMoney(short); return; }
      var done = KT.busy(btn, "Processing…");
      if (!done) return;
      var verifySec = flow.sections.filter(function (x) { return x.verify; })[0];
      var verified = verifySec && st.verify[verifySec.id];
      var req = Object.assign(flow.request(st.values, cat), {
        clientRef: st.ref || svc.newRef(),
        customerName: verified && verified.customer ? verified.customer.name : null
      });
      var redirecting = false;
      svc.purchase(req).then(function (r) {
        if (r && r.status === "paid" && r.reference) {
          /* Paid from the Utility wallet: the receipt follows delivery live. */
          redirecting = true;
          if (wallet && r.balance != null) wallet.balance = r.balance;
          done();
          ui.closeSheet();
          go("receipt/" + r.reference);
          return;
        }
        st.outcome = { status: "pending" };
      }, function (e) {
        st.outcome = {
          status: e && e.code === svc.CODES.PAYMENTS_UNAVAILABLE ? "unavailable" : "failed",
          message: e && e.code === svc.CODES.PAYMENTS_UNAVAILABLE ? null : (e && e.message)
        };
      }).then(function () {
        if (redirecting) return;
        done();
        ui.closeSheet();
        go(flow.id + "/done");
      });
    });
  }

  /* ======================================================================
     Receipt — a real purchase, after Paystack or from history (live only)
     ====================================================================== */

  var receiptTimer = null;
  var FINAL = { successful: 1, failed: 1, reversed: 1, cancelled: 1 };

  function renderReceipt(ref, attempt) {
    attempt = attempt || 0;
    window.clearTimeout(receiptTimer);
    if (attempt === 0) {
      KT.mount(root, '<div class="uflow u-enter"><div class="uflow__narrow"><div class="ucard">' +
        KT.loadingLabel("Checking your payment…") + KT.skeleton.lines(5) + "</div></div></div>");
      scrollTop();
    }
    if (svc.isDemo) {
      /* Demo mode has no real purchases to show. */
      history.replaceState(null, "", window.location.pathname);
      return renderHome();
    }
    svc.transaction(ref).then(function (t) {
      if (parseHash().ref !== ref) return;               // navigated away
      if (!t) {
        KT.mount(root, '<div class="uflow"><div class="uflow__narrow">' + ui.statusView("failed", {
          title: "We couldn't find that purchase", body: "It may belong to another account. Check your history.",
          actions: '<a class="btn btn--primary btn--block" href="#">Back to Utilities</a>' }) + "</div></div>");
        return;
      }
      paintReceipt(t);
      /* Keep checking while the provider is still working on it. */
      if (!FINAL[t.status] && attempt < 40) {
        receiptTimer = window.setTimeout(function () { renderReceipt(ref, attempt + 1); }, attempt < 10 ? 3000 : 8000);
      }
    }).catch(function () {
      if (attempt < 3) receiptTimer = window.setTimeout(function () { renderReceipt(ref, attempt + 1); }, 4000);
    });
  }

  function paintReceipt(t) {
    var flow = flows[t.service] || { icon: "receipt", short: t.service };
    var status = t.status === "pending" ? "processing" : t.status;
    var token = t.token
      ? '<div class="utoken"><small>' + (t.service === "electricity" ? "Your token" : "PIN / reference") + "</small>" +
          "<strong>" + ui.esc(t.token) + "</strong>" + (t.units ? "<span>" + ui.esc(t.units) + "</span>" : "") +
          '<button type="button" class="btn btn--soft btn--sm" data-u-copy="' + ui.esc(t.token) + '">Copy</button></div>'
      : "";
    KT.mount(root,
      '<div class="uflow u-enter">' +
        '<div class="uflow__narrow">' +
          ui.statusView(status, {
            body: t.paidWith === "wallet" && status === "reversed"
              ? "We couldn't complete this purchase, so your " + KT.naira(t.total) + " has been returned to your Utility wallet."
              : null,
            detail: token + '<div class="ustatus__detail"><p class="ustatus__label">' + ui.esc(flow.short) + " · " + ui.esc(t.id) + "</p>" +
              ui.rows([
                { label: "Account", value: t.account },
                t.customerName ? { label: "Customer", value: t.customerName } : null,
                t.product ? { label: "Product", value: cleanPlanName(t.product) } : null,
                { label: "Amount", value: KT.naira(t.amount) },
                t.fee ? { label: "Service fee", value: KT.naira(t.fee) } : null,
                { label: "Total paid", value: KT.naira(t.total), strong: true },
                t.paidWith ? { label: "Paid with", value: t.paidWith === "wallet" ? "Utility wallet" : "Card / transfer (Paystack)" } : null
              ].filter(Boolean)) + "</div>",
            actions: '<a class="btn btn--primary btn--block" href="#">Back to Utilities</a>' +
              (flows[t.service] ? '<a class="btn btn--ghost btn--block" href="#' + t.service + '">Buy again</a>' : "")
          }) +
        "</div>" +
      "</div>");
  }

  /* ======================================================================
     Status
     ====================================================================== */

  function renderDone(flow) {
    var st = stateFor(flow), cat = cats[flow.catalogue];
    var outcome = st.outcome || { status: "unavailable" };
    /* A share PIN must not outlive the attempt it was typed for. */
    if (st.values.pin) { delete st.values.pin; st.reviewed = false; }
    KT.mount(root,
      '<div class="uflow u-enter" data-u-flow="' + flow.id + '">' +
        flowHead(flow, "#", "Back to Utilities") +
        ui.steps("pay") +
        '<div class="uflow__narrow">' +
          ui.statusView(outcome.status, {
            body: outcome.message || (flow.kind === "sell" && outcome.status === "unavailable"
              ? "Airtime to cash is launching soon. No airtime was taken, your PIN wasn't used and nothing was sent to any provider."
              : null),
            detail: '<div class="ustatus__detail"><p class="ustatus__label">What you entered — not submitted</p>' +
              ui.rows(flow.summary(st.values, cat)) + "</div>",
            actions:
              '<a class="btn btn--primary btn--block" href="#">Back to Utilities</a>' +
              '<a class="btn btn--ghost btn--block" href="#' + flow.id + '">Edit details</a>'
          }) +
        "</div>" +
      "</div>");
    scrollTop();
    var h = KT.qs("#u-status-title", root);
    if (h) h.focus({ preventScroll: true });
  }

  /* ======================================================================
     Events — one delegated listener set on the page root
     ====================================================================== */

  function currentFlow() {
    var r = parseHash();
    return r.flow ? flows[r.flow] : null;
  }

  function bind() {
    root.addEventListener("click", function (e) {
      var t = /** @type {HTMLElement} */ (e.target);
      var el;

      if (t.closest("[data-u-reconnect]")) return window.location.reload();
      if ((el = t.closest("[data-u-tile]"))) {
        var id = el.getAttribute("data-u-tile");
        var tile = KT.utilities.tiles.filter(function (x) { return x.id === id; })[0];
        if (tile && tile.soon) comingSoon(tile);
        else if (!svc.isEnabled(id)) {
          comingSoon({ label: tile ? tile.label : id, icon: tile ? tile.icon : "info",
            blurb: "This service is paused for a moment. Please check back soon." });
        }
        else go(id);
        return;
      }
      if ((el = t.closest("[data-u-hfilter]"))) {
        historyFilter = el.getAttribute("data-u-hfilter");
        paintHistory();
        return;
      }
      if (t.closest("[data-u-hretry]")) return loadHistory();
      if (t.closest("[data-u-addmoney]")) return openAddMoney(0);
      if (t.closest("[data-u-move]")) return openMove(0);
      if (t.closest("[data-u-wretry]")) return loadWallet();
      if ((el = t.closest("[data-u-copy]"))) {
        var text = el.getAttribute("data-u-copy");
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { KT.toast("Copied.", "success"); });
        return;
      }

      if (t.closest("[data-u-pinhelp]")) {
        ui.openSheet({
          title: "What is a share PIN?",
          body: '<div class="usoon usoon--left">' +
            '<span class="usoon__art">' + KT.icon("lock", 28) + "</span>" +
            "<p>Every network lets you transfer airtime to another line. To approve a transfer, the network asks for your " +
            "<strong>airtime share PIN</strong>: a short number you set for your line (usually 4 or 5 digits).</p>" +
            "<p>If you've never set one, your network may use a default PIN until you change it. Your network's customer care " +
            "or website explains how to set or reset it.</p>" +
            "<p><strong>Kandy's only uses the PIN to move the airtime you choose to convert, and never stores it.</strong> " +
            "Never share your bank PIN, card details or one-time codes — we will never ask for them.</p>" +
            '<button type="button" class="btn btn--primary btn--block" data-u-close-sheet>Got it</button>' +
          "</div>"
        });
        return;
      }
      if ((el = t.closest("[data-u-reveal]"))) {
        var pinInput = /** @type {HTMLInputElement} */ (KT.qs('[data-u-input="' + el.getAttribute("data-u-reveal") + '"]', root));
        if (pinInput) {
          var show = pinInput.type === "password";
          pinInput.type = show ? "text" : "password";
          el.setAttribute("aria-pressed", String(show));
          el.setAttribute("aria-label", show ? "Hide PIN" : "Show PIN");
          el.innerHTML = KT.icon(show ? "close" : "eye", 17);
        }
        return;
      }

      var flow = currentFlow();
      if (!flow) return;

      if (t.closest("[data-u-retry]")) return renderForm(flow);
      if (t.closest("[data-u-continue]")) return submitForm(flow);
      if (t.closest("[data-u-pay]")) return openPayment(flow);

      if ((el = t.closest("[data-u-pick]"))) {
        var key = el.getAttribute("data-u-pick");
        if (key === "network") stateFor(flow).manual.network = true;
        setValue(flow, key, el.getAttribute("data-value"));
        var s = sectionByKey(flow, key);
        if (s) { stateFor(flow).touched[s.id] = true; checkSection(flow, s, false); }
        /* Picking a network clears the "we guessed" hint. */
        if (key === "network") {
          var hint = KT.qs('[data-u-hint="phone"]', root);
          var phoneSec = flow.sections.filter(function (x) { return x.id === "phone"; })[0];
          if (hint && phoneSec) hint.textContent = phoneSec.hint || "";
        }
        /* Restore focus to the same option after the section re-rendered. */
        var again = KT.qs('[data-u-pick="' + key + '"][data-value="' + el.getAttribute("data-value") + '"]', root);
        if (again) /** @type {HTMLElement} */ (again).focus({ preventScroll: true });
        return;
      }
      if ((el = t.closest("[data-u-preset]"))) {
        var pk = el.getAttribute("data-u-preset");
        setValue(flow, pk, Number(el.getAttribute("data-value")));
        var as = sectionByKey(flow, pk);
        stateFor(flow).touched[as.id] = true;
        checkSection(flow, as, false);
        var same = KT.qs('[data-u-preset="' + pk + '"][data-value="' + el.getAttribute("data-value") + '"]', root);
        if (same) /** @type {HTMLElement} */ (same).focus({ preventScroll: true });
        return;
      }
      if ((el = t.closest("[data-u-verify]"))) {
        var vs = flow.sections.filter(function (x) { return x.id === el.getAttribute("data-u-verify"); })[0];
        if (vs) runVerify(flow, vs);
        return;
      }
      if ((el = t.closest("[data-u-sheet]"))) {
        var ps = flow.sections.filter(function (x) { return x.id === el.getAttribute("data-u-sheet"); })[0];
        if (ps) openPicker(flow, ps);
        return;
      }
      if ((el = t.closest("[data-u-mine]")) && profilePhone) {
        var mk = el.getAttribute("data-u-mine");
        var input = /** @type {HTMLInputElement} */ (KT.qs('[data-u-input="' + mk + '"]', root));
        if (input) input.value = rules.formatPhone(profilePhone);
        onPhone(flow, mk, profilePhone);
        stateFor(flow).touched[sectionByKey(flow, mk).id] = true;
        checkSection(flow, sectionByKey(flow, mk), false);
      }
    });

    root.addEventListener("input", function (e) {
      var input = /** @type {HTMLInputElement} */ (e.target);
      var key = input.getAttribute && input.getAttribute("data-u-input");
      var flow = currentFlow();
      if (!key || !flow) return;
      var sec = sectionByKey(flow, key);

      if (input.hasAttribute("data-u-money")) {
        var digits = rules.digits(input.value).slice(0, 7);
        var n = digits ? Number(digits) : "";
        /* Keep the thousands separators as they type, caret at the end. */
        input.value = n === "" ? "" : Number(n).toLocaleString("en-NG");
        setValue(flow, key, n, { typing: true });
        KT.qsa('[data-u-preset="' + key + '"]', root).forEach(function (b) {
          var on = Number(b.getAttribute("data-value")) === n;
          b.classList.toggle("is-on", on);
          b.setAttribute("aria-pressed", String(on));
        });
        return;
      }
      if (sec && sec.type === "phone") return onPhone(flow, key, input.value);
      if (sec && sec.type === "pin") {
        var clean = rules.digits(input.value);
        if (clean !== input.value) input.value = clean;
        return setValue(flow, key, clean, { typing: true });
      }
      setValue(flow, key, input.value, { typing: true });
    });

    root.addEventListener("focusout", function (e) {
      var input = /** @type {HTMLInputElement} */ (e.target);
      var key = input.getAttribute && input.getAttribute("data-u-input");
      var flow = currentFlow();
      if (!key || !flow) return;
      var sec = sectionByKey(flow, key);
      if (!sec) return;
      /* Tidy a valid phone number into the grouped form on the way out. */
      if (sec.type === "phone" && rules.isValidPhone(input.value)) input.value = rules.formatPhone(input.value);
      if (!input.value && !stateFor(flow).touched[sec.id]) return; // don't nag on a tab-through
      stateFor(flow).touched[sec.id] = true;
      checkSection(flow, sec, false);
    });

    root.addEventListener("submit", function (e) {
      e.preventDefault();
      var flow = currentFlow();
      if (flow) submitForm(flow);
    });
  }

  function onPhone(flow, key, value) {
    setValue(flow, key, value, { typing: true });
    var sec = sectionByKey(flow, key);
    if (!sec || !sec.detects) return;
    var st = stateFor(flow);
    var net = rules.detectNetwork(value);
    var hint = KT.qs('[data-u-hint="' + sec.id + '"]', root);
    var cat = cats[flow.catalogue];
    if (net && !st.manual.network) {
      if (st.values.network !== net) setValue(flow, "network", net);
      var n = ui.find(cat.networks, net);
      if (hint) hint.innerHTML = KT.icon("sparkle", 13) + " Looks like <strong>" + ui.esc(n ? n.name : net) +
        "</strong> — change it below if you've ported your number.";
    } else if (hint && !net) {
      hint.textContent = sec.hint || "";
    }
  }

  /* ======================================================================
     Boot
     ====================================================================== */

  KT.pages.utilities = function () {
    root = KT.qs("[data-u-root]");
    if (!root || !KT.utilities || !KT.utilities.service) return;
    svc = KT.utilities.service;
    ui = KT.utilities.ui;
    flows = KT.utilities.flows;
    rules = KT.utilitiesRules;

    bind();
    window.addEventListener("hashchange", route);

    /* Auth changes what the history and the review CTA show. */
    function onAuth() {
      if (isConnectingOrUnavailable()) return;
      var r = parseHash();
      if (r.view === "home") { paintHistory(); loadWallet(); }
      else if (r.view === "review") renderReview(flows[r.flow]);
      loadProfilePhone();
    }
    document.addEventListener("kt:auth", onAuth);
    document.addEventListener("kt:services", onAuth);

    if (KT.cart && KT.cart.subscribe) KT.cart.subscribe(function () { paintBasket(); });

    /* Coming back from Paystack: ?paid=1&reference=KTU-… → the receipt. */
    var back = KT.param("reference") || KT.param("trxref");
    if (KT.param("paid") && /^KTU-[0-9A-F]{18}$/.test(back || "")) {
      history.replaceState(null, "", window.location.pathname + "#receipt/" + back);
    }

    /* The server switched us to live (js/utilities/service.js). */
    document.addEventListener("kt:utilities-mode", function () {
      svc = KT.utilities.service;
      cats = {};
      wallet = null;
      route();
      if (!isConnectingOrUnavailable()) {
        loadHistory();
        loadProfilePhone();
      }
    });

    route();
    if (isConnectingOrUnavailable()) return;
    loadHistory();
    loadProfilePhone();

    /* Warm the catalogues people open most, so the first tap is instant. */
    ["airtime", "data"].forEach(function (k) {
      svc.catalogue(k).then(function (c) { cats[k] = c; }).catch(function () {});
    });
  };
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
