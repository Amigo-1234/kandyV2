/* ==========================================================================
   Kandy's Treats — Christmas layer
   Loaded by js/app.js only during the festive season (see KT.festive.inSeason
   there). Adds snowfall, navbar lights, a Santa hat and a greeting ribbon.
   Everything is decorative: pointer-events none, aria-hidden, and the snow
   stops for reduced-motion users and in background tabs.
   ========================================================================== */
(function (KT) {
  "use strict";

  var SNOW_KEY = "kt.festive.snow";
  var year = new Date().getFullYear();
  var RIBBON_KEY = "kt.festive.ribbon." + year;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }

  document.documentElement.classList.add("is-festive");

  /* ---- Greeting ribbon -------------------------------------------------- */
  function ribbon() {
    if (stored(RIBBON_KEY) === "closed" || document.querySelector(".festive-ribbon")) return;
    var el = document.createElement("div");
    el.className = "festive-ribbon";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", "Season's greetings");
    el.innerHTML =
      '<span class="festive-ribbon__tree" aria-hidden="true">🎄</span>' +
      "<span>Merry Christmas from Kandy's! Festive treats are fresh out of the oven.</span>" +
      '<span class="festive-ribbon__tree" aria-hidden="true">🎁</span>' +
      '<button type="button" class="festive-ribbon__close" aria-label="Close greeting">×</button>';
    el.querySelector("button").addEventListener("click", function () {
      store(RIBBON_KEY, "closed");
      el.remove();
    });
    document.body.insertBefore(el, document.body.firstChild);
  }

  /* ---- Lights under the navbar ------------------------------------------ */
  var COLOURS = ["#ff3b4e", "#2ee06f", "#ffc93d", "#ff4fa3", "#4cc9f0"];
  function lights() {
    var nav = document.querySelector("[data-nav]");
    if (!nav || nav.querySelector(".festive-lights")) return;
    var row = document.createElement("div");
    row.className = "festive-lights";
    row.setAttribute("aria-hidden", "true");
    var n = Math.max(10, Math.min(40, Math.round(window.innerWidth / 42)));
    for (var i = 0; i < n; i++) {
      var b = document.createElement("span");
      b.className = "festive-bulb";
      b.style.setProperty("--bulb", COLOURS[i % COLOURS.length]);
      b.style.setProperty("--delay", ((i * 0.37) % 2.4).toFixed(2) + "s");
      row.appendChild(b);
    }
    nav.appendChild(row);
  }

  /* ---- Snowfall ---------------------------------------------------------- */
  var canvas = null, ctx = null, flakes = [], raf = 0, W = 0, H = 0, dpr = 1;

  function flakeColour() {
    var dark = KT.theme && KT.theme.current ? KT.theme.current() === "dark" : true;
    /* Pure white disappears on the light theme, so it gets an icy blue. */
    return dark ? "255,255,255" : "150,185,225";
  }

  function resize() {
    if (!canvas) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var want = Math.round(Math.min(W < 700 ? 38 : 80, W / 16));
    while (flakes.length < want) flakes.push(newFlake(true));
    flakes.length = want;
  }

  function newFlake(anywhere) {
    var r = 1 + Math.random() * 2.4;
    return {
      x: Math.random() * W,
      y: anywhere ? Math.random() * H : -8,
      r: r,
      vy: 0.35 + r * 0.32 + Math.random() * 0.3,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: 0.006 + Math.random() * 0.012,
      a: 0.45 + Math.random() * 0.5
    };
  }

  function frame() {
    var rgb = flakeColour();
    ctx.clearRect(0, 0, W, H);
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.sway += f.swaySpeed;
      f.y += f.vy;
      f.x += Math.sin(f.sway) * 0.45;
      if (f.y > H + 8 || f.x < -10 || f.x > W + 10) { flakes[i] = newFlake(false); continue; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(" + rgb + "," + f.a + ")";
      ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  }

  function startSnow() {
    if (reduced || canvas) return;
    canvas = document.createElement("canvas");
    canvas.className = "festive-snow";
    canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas);
    ctx = canvas.getContext("2d");
    resize();
    raf = requestAnimationFrame(frame);
  }

  function stopSnow() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (canvas) canvas.remove();
    canvas = null; ctx = null; flakes = [];
  }

  /* Hidden tabs get no frames anyway; this also frees the canvas memory. */
  document.addEventListener("visibilitychange", function () {
    if (!canvas) return;
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
    else if (!raf) raf = requestAnimationFrame(frame);
  });

  var resizeTimer = 0;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 150);
  });

  /* ---- Snow toggle ------------------------------------------------------- */
  function toggle() {
    if (reduced || document.querySelector(".festive-toggle")) return;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "festive-toggle";
    function paint() {
      var on = stored(SNOW_KEY) !== "off";
      btn.innerHTML = '<span aria-hidden="true">❄️</span>' + (on ? "Snow on" : "Snow off");
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-label", on ? "Turn snow off" : "Turn snow on");
    }
    btn.addEventListener("click", function () {
      var on = stored(SNOW_KEY) !== "off";
      store(SNOW_KEY, on ? "off" : "on");
      if (on) stopSnow(); else startSnow();
      paint();
    });
    paint();
    document.body.appendChild(btn);
  }

  /* ---- Boot -------------------------------------------------------------- */
  function boot() {
    ribbon();
    lights();
    toggle();
    if (stored(SNOW_KEY) !== "off") startSnow();
  }

  /* The navbar can be repainted on sign-in; put the lights back if so. */
  document.addEventListener("kt:auth", function () { setTimeout(lights, 0); });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})(/** @type {any} */ (window).KT || (/** @type {any} */ (window).KT = {}));
