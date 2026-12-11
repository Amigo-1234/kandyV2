/* ==========================================================================
   Kandy's Treats — Bootstrap
   Every page loads this last. It reads <body data-page="…">, mounts the
   shared shell, then hands off to the matching page module in js/pages/.
   ========================================================================== */
(function (KT) {
  "use strict";

  /** Sticky "view basket" bar — mobile only, appears once the cart fills. */
  function stickyCartBar() {
    var bar = document.createElement("button");
    bar.type = "button";
    bar.className = "stickycart";
    bar.setAttribute("data-open-cart", "");
    bar.innerHTML =
      '<span class="stickycart__left"><span class="stickycart__count" data-sc-count>0</span>' +
      "<span>View basket</span></span>" +
      '<span class="stickycart__right" data-sc-total>₦0</span>';
    document.body.appendChild(bar);

    KT.cart.subscribe(function (_, sum) {
      bar.classList.toggle("is-visible", sum.count > 0);
      KT.qs("[data-sc-count]", bar).textContent = sum.count;
      KT.qs("[data-sc-total]", bar).textContent = KT.naira(sum.total);
    });
  }

  /**
   * "Continue as guest" — any element with data-guest starts a guest session.
   * data-guest-next="pages/cart.html" navigates afterwards; without it the
   * page simply re-renders from the kt:auth event like any sign-in.
   */
  KT.guestButton = function (label, next, cls) {
    return '<button type="button" class="btn ' + (cls || "btn--ghost") + '" data-guest' +
      (next ? ' data-guest-next="' + next + '"' : "") + ">" + (label || "Continue as guest") + "</button>";
  };

  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-guest]");
    if (!btn) return;
    e.preventDefault();
    if (!KT.auth || !KT.auth.continueAsGuest) {
      KT.toast("Still connecting to Kandy's — try again in a moment.", "info");
      return;
    }
    var done = KT.busy ? KT.busy(btn, "Just a moment…") : function () {};
    if (!done) return;
    KT.auth.continueAsGuest().then(function () {
      if (btn.hasAttribute("data-guest-login")) {
        var hasNext = new URLSearchParams(window.location.search).get("next");
        window.location.href = hasNext ? KT.auth.nextUrl() : KT.url("pages/menu.html");
        return;
      }
      var next = btn.getAttribute("data-guest-next");
      if (next) { window.location.href = KT.url(next); return; }
      done();
      KT.toast("You're in as a guest. You can save an account anytime from My account.", "success");
    }).catch(function (err) {
      done();
      KT.toast((KT.services && KT.services.errorMessage) ? KT.services.errorMessage(err) : String(err.message || err), "error", { duration: 6000 });
    });
  });

  /*
     Christmas layer — Dec 1 to Jan 6, Africa/Lagos (UTC+1, no DST). Loaded
     only in season so it costs nothing the rest of the year. ?festive=1 / 0
     (remembered on this device) forces it on or off for testing.
  */
  function festiveSeason() {
    var q = new URLSearchParams(window.location.search).get("festive");
    try {
      if (q === "1" || q === "0") localStorage.setItem("kt.festive", q === "1" ? "on" : "off");
      var forced = localStorage.getItem("kt.festive");
      if (forced === "on") return true;
      if (forced === "off") return false;
    } catch (e) { /* private mode: fall through to the date */ }
    var lagos = new Date(Date.now() + 60 * 60 * 1000);
    var m = lagos.getUTCMonth(), d = lagos.getUTCDate();
    return m === 11 || (m === 0 && d <= 6);
  }

  function loadFestive() {
    if (!festiveSeason() || document.querySelector("[data-festive-css]")) return;
    var css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = KT.url("css/festive.css");
    css.setAttribute("data-festive-css", "");
    document.head.appendChild(css);
    var js = document.createElement("script");
    js.src = KT.url("js/components/festive.js");
    js.defer = true;
    document.body.appendChild(js);
  }

  /** Fill any <span data-icon="cart"> placeholder with the inline SVG. */
  function paintIcons(root) {
    KT.qsa("[data-icon]", root).forEach(function (n) {
      if (n.dataset.iconDone) return;
      n.dataset.iconDone = "1";
      n.innerHTML = KT.icon(n.getAttribute("data-icon"),
        Number(n.getAttribute("data-icon-size")) || 18);
    });
  }

  function start() {
    var page = document.body.getAttribute("data-page") || "home";

    KT.components.navbar(page);
    KT.components.footer();
    KT.drawer.init();
    KT.quicklook.init();
    KT.components.bindCards();
    stickyCartBar();

    /* One honest line if the backend never came up. The storefront still
       browses from the bundled snapshot; ordering stays disabled. */
    document.addEventListener("kt:services", function (e) {
      if (e.detail.ok) {
        var existing = KT.qs("[data-offline-note]");
        if (existing) existing.remove();
        return;
      }
      if (KT.qs("[data-offline-note]")) return;
      var note = KT.el("p.offline-note", { "data-offline-note": true, html:
        KT.icon("close", 15) +
        "<span>We can't reach Kandy's right now — you can browse the menu, " +
        "but ordering is paused. Check your connection and reload.</span>" });
      var nav = KT.qs("[data-nav]");
      if (nav && nav.parentNode) nav.parentNode.insertBefore(note, nav);
      else document.body.prepend(note);
    });

    if (KT.pages && typeof KT.pages[page] === "function") {
      try {
        KT.pages[page]();
      } catch (err) {
        /* A single broken page module must never take the shell down. */
        console.error("[Kandy's Treats] page module '" + page + "' failed:", err);
      }
    }

    KT.components.paintCards(document);
    paintIcons(document);
    if (KT.theme) KT.theme.paintToggles();

    /* Keep every auth-dependent CTA in step with the real session. */
    function repaintAuthUi() {
      if (KT.components.paintAuthCta) KT.components.paintAuthCta();
      if (KT.components.paintFooterAccount) KT.components.paintFooterAccount();
    }
    document.addEventListener("kt:auth", repaintAuthUi);
    document.addEventListener("kt:services", repaintAuthUi);
    repaintAuthUi();
    KT.images.bindAll(document);
    KT.motion.reveal();
    KT.motion.parallax();
    KT.motion.rails();

    document.documentElement.classList.add("is-ready");
    loadFestive();

    /*
       Register the one service worker. This does NOT ask for permission and
       does not subscribe anybody to anything — it only makes the site
       installable and gives Web Push somewhere to be delivered later, when a
       customer actually presses Enable in the bell.

       Registered for signed-out visitors too, deliberately: iOS will not
       offer "Add to Home Screen" as an app without it, and on iOS that
       install is a precondition for push existing at all.
    */
    if ("serviceWorker" in navigator && window.isSecureContext) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("/sw.js", { scope: "/" })
          .catch(function (error) {
            /* A failed registration must never break the storefront. */
            console.warn("[Kandy's] service worker not registered:", error && error.message);
          });
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(window.KT || (window.KT = {}));
