/* ==========================================================================
   Kandy's Treats — Application configuration
   --------------------------------------------------------------------------
   Loaded as a CLASSIC script so both the (classic) UI components and the
   (module) service layer can read it from `window.KT.config`.

   These values MUST stay in step with functions/index.js. Where a number
   appears in both places the server is authoritative — the client only uses
   these to show the customer an accurate estimate before checkout. The server
   recalculates everything in `createCheckoutOrder`, so a stale value here is a
   display bug, never a pricing exploit.
   ========================================================================== */
(function (KT) {
  "use strict";

  KT.config = {
    /* ---- Firebase (public identifiers — safe in client code) ---------- */
    firebase: {
      apiKey: "AIzaSyCWDTVJgW5dqcBbnZRb6m_Yz-fB7flO9nU",
      authDomain: "kandystreat-840b1.firebaseapp.com",
      projectId: "kandystreat-840b1",
      storageBucket: "kandystreat-840b1.firebasestorage.app",
      messagingSenderId: "394965571986",
      appId: "1:394965571986:web:ce79a02096c2eb2f2b094b"
    },
    functionsRegion: "us-central1",

    /* ---- Supabase (public identifiers — safe in client code) ---------
       The anon key is a PUBLISHABLE key, exactly like the Firebase apiKey
       above: it identifies the project and nothing more. Every table is
       guarded by Row Level Security, so this key alone grants no access to
       another customer's data. The service_role key is NOT here and must
       never appear in client code or in this repository. */
    supabase: {
      url: "https://opnddlqzdetysqozafko.supabase.co",
      anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9wbmRkbHF6ZGV0eXNxb3phZmtvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY2NTkxMTYsImV4cCI6MjEwMjIzNTExNn0.yYnYqD8Ah6OcS8xg9dqRpMf1gCf9RV2V-zT50Y8Y7n4"
    },
    /* ---- Web Push (public identifier — safe in client code) ----------
       The PUBLIC half of the VAPID keypair, and the half the browser is meant
       to hold: applicationServerKey is passed to pushManager.subscribe() so
       the push service can tie the subscription to us. It authorises nothing
       on its own. The PRIVATE half exists only as a Supabase Edge Function
       secret (VAPID_PRIVATE_KEY) and is what actually signs a send — it is
       not in this repository and must never be. */
    push: {
      publicKey: "BEkTFWCWPezCeo3U8dwfLgJLYRLsZQv_ra40CH_0HUJB_YhHCDgCOOwFIlNUb7S-xnqQ7XNjjpNGDhn3sCdRpxs"
    },

    supabaseSdkVersion: "2.45.4",

    /* Firebase JS SDK version — matches the one V1 runs in production. */
    sdkVersion: "10.12.5",

    /* ---- Firestore collections (mirrors functions/index.js) ----------- */
    collections: {
      users: "users",
      wallets: "wallets",
      transactions: "transactions",
      orders: "orders",
      orderItems: "orderItems",
      addresses: "addresses",
      favourites: "favourites",
      notifications: "notifications",
      reviews: "reviews",
      supportTickets: "supportTickets",
      contactMessages: "contactMessages",
      menus: "menus",
      quickPicks: "quickPicks",
      announcements: "announcements"
    },

    /* ---- Commerce ---------------------------------------------------- */
    currency: "NGN",
    currencySymbol: "₦",

    /* Kandy's operates within Ado-Ekiti/Iworoko only for this release.
       Addresses are typed manually — no GPS, no geocoding, no nationwide
       coverage. See docs/INTEGRATION.md. */
    serviceArea: {
      state: "Ekiti",
      country: "Nigeria",
      label: "Ado-Ekiti/Iworoko",
      /* Every town we currently reach. Stated once here and rendered wherever
         coverage is shown, so the list cannot drift between pages. */
      areas: ["Ado-Ekiti", "Iworoko", "Ifaki", "Oye-Ekiti"],
      note: "We deliver across Ado-Ekiti, Iworoko, Ifaki and Oye-Ekiti. Type your address in full so the rider can find you."
    },

    /* ---- Business details shown to customers -------------------------
       THE ONLY PLACE these live. Every value below is a placeholder until
       Kandy's supplies the real one. Anything left empty is HIDDEN in the UI
       rather than rendered as a dead link or a fake number — an empty string
       is the honest state, not a bug.                                     */
    business: {
      phone: "",           /* e.g. "+2348012345678" — also used for the tel: link */
      whatsapp: "",        /* digits only, international format, e.g. "2348012345678" */
      email: "",           /* e.g. "hello@kandystreats.com.ng" */
      address: "",         /* full street address */
      hours: "Mon–Sun, 8:00 AM – 10:00 PM"
    },

    /* Social profiles. Leave a URL empty and that icon is not rendered at
       all, so the footer never ships a link to "#". */
    socials: [
      { id: "instagram", name: "Instagram", url: "" },
      { id: "facebook",  name: "Facebook",  url: "" },
      { id: "tiktok",    name: "TikTok",    url: "" },
      { id: "whatsapp",  name: "WhatsApp",  url: "" },
      { id: "x",         name: "X",         url: "" }
    ],

    /* Legal pages. Same rule as socials: no URL, no link rendered. */
    legal: [
      { name: "Terms", url: "" },
      { name: "Privacy", url: "" },
      { name: "Refunds", url: "" }
    ],

    /* ---- Local storage keys (V1-compatible, scoped per account) ------- */
    storage: {
      cart: "kandys_cart",
      draftOrders: "kandys_draft_orders",
      lastOrder: "kandys_last_order_code",
      menuCache: "kandys_menu_cache_v1",
      guestScope: "guest"
    },

    /* ---- Limits (mirrors functions/index.js) -------------------------- */
    limits: {
      maxDrafts: 10,
      maxItems: 60,
      maxQty: 50,          /* create_checkout_order refuses anything above 50 */
      minAddressLength: 8
    },

    /* ---- Utilities (airtime, data, bills) ------------------------------
       backend: set to true ONLY after migration 0088 is applied to the
       database and the utilities Edge Functions are deployed. While false the
       Utilities page never contacts the backend and stays in demo mode.
       Even when true, real purchases also require the owner to switch
       Utilities LIVE in Admin → Utilities, and are never possible on the
       preview site (read-only guard). */
    utilities: {
      backend: false
    }
  };

  /* Local testing only: on this computer (localhost / 127.0.0.1) the backend
     can be switched on without editing this file, by running in the browser
     console:  localStorage.setItem("kt.utilitiesBackend", "1")  then reloading.
     Remove it with localStorage.removeItem("kt.utilitiesBackend").
     Never has any effect on the live or preview websites. */
  try {
    var host = window.location.hostname;
    if ((host === "localhost" || host === "127.0.0.1") &&
        window.localStorage.getItem("kt.utilitiesBackend") === "1") {
      KT.config.utilities.backend = true;
    }
  } catch (e) { /* storage blocked: keep the default */ }
})(window.KT || (window.KT = {}));
