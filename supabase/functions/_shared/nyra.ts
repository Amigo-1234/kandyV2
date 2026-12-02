/* ==========================================================================
   Bills provider adapter — Nyra Wallet (Business API, /business/vas/*)
   --------------------------------------------------------------------------
   Built from Nyra's developer docs (nyrawallet.com/docs, Dec 2026):
     Auth      x-client-id: <client id>
               Authorization: Bearer <live_sk_…>
     Base      https://api.nyrawallet.com/api/v1
     Catalogue GET  /business/vas/services                → [{ id, name }]
               GET  /business/vas/{service_id}/billers     → [{ id, name }]
               GET  /business/vas/data-plans?network=MTN   → [{ bundle_id, amount, … }]
               GET  /business/vas/electricity/items?biller_id=  → [{ package_id, name }]
               GET  /business/vas/tv/items?biller_id=           → [{ package_id, name, amount }]
     Verify    POST /business/vas/electricity/validate { package_id, meter_number }
               POST /business/vas/tv/validate          { smart_card_number, package_id }
     Pay       POST /business/vas/airtime/purchase     { network, phone_number, amount }
               POST /business/vas/data/purchase        { phone_number, bundle_id, amount }
               POST /business/vas/electricity/pay      { meter_number, package_id, amount }
               POST /business/vas/tv/pay               { smart_card_number, package_id, amount }
     Status    GET  /business/transactions/{id}        → transaction_status
     Balance   GET  /business/wallets/wallet_balance
     Webhooks  X-Nyra-Signature = HMAC-SHA256(hex) of the raw body, per-endpoint secret
               vas.electricity.completed (token after async vending), vas.payment.failed

   Purchases debit Kandy's prefunded Nyra float. Nyra has no separate
   sandbox: test with small real purchases once the float is funded.

   IDEMPOTENCY (confirmed by Nyra, 2 Dec 2026): every purchase may carry an
   Idempotency-Key, and Nyra's own reference is what its history is searched
   by. Each purchase is sent with our request id as its Idempotency-Key. If
   Nyra never answered (timeout), the recheck RE-SENDS THE SAME REQUEST WITH
   THE SAME KEY: Nyra returns the original outcome instead of buying again,
   and gives us its reference for later lookups.

   STILL TO CONFIRM WITH NYRA:
   - The exact field carrying the electricity token in responses/webhooks:
     we read token / purchased_code / pin / electricity_token, whichever exists.

   Secrets: NYRA_CLIENT_ID, NYRA_SECRET_KEY, NYRA_WEBHOOK_SECRET,
            optional NYRA_BASE_URL.
   ========================================================================== */
import { BillsProvider, ProviderResult, PurchaseRow, Service, Variation, VerifyResult, describePlan } from "./bills.ts";

const NETWORK: Record<string, string> = { mtn: "MTN", airtel: "AIRTEL", glo: "GLO", "9mobile": "9MOBILE" };

/* Matching Kandy's ids to Nyra's biller names (discovered at runtime). */
const CABLE: Record<string, RegExp> = { dstv: /\bdstv\b/i, gotv: /\bgotv\b/i, startimes: /star\s*times/i };
const DISCO: Record<string, RegExp> = {
  ikedc: /ikeja|\bikedc\b/i, ekedc: /\beko\b|\bekedc\b/i, aedc: /abuja|\baedc\b/i, kedco: /\bkano\b|\bkedco\b/i,
  phed: /port\s*-?\s*harcourt|\bphedc?\b/i, jed: /\bjos\b|\bjedc?\b/i, kaedco: /kaduna|\bkaedco\b/i,
  eedc: /enugu|\beedc\b/i, ibedc: /ibadan|\bibedc\b/i, bedc: /benin|\bbedc\b/i, yedc: /\byola\b|\byedc\b/i,
  aba: /\baba\b|\baple\b/i,
};

const DELIVERED = new Set(["delivered", "successful", "success", "completed", "complete"]);
const FAILED = new Set(["failed", "failure", "reversed", "refunded", "cancelled", "declined"]);

type Raw = { status: number; body: any } | null;

/** HMAC-SHA256 hex of the raw body — Nyra's webhook signature. */
export async function nyraSignature(secret: string, raw: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function pickToken(d: any): string | null {
  const t = d?.token ?? d?.purchased_code ?? d?.electricity_token ?? d?.pin ?? d?.meter_token ?? null;
  return t == null || t === "" ? null : String(t).replace(/^\s*(token|pin)\s*:\s*/i, "").trim();
}
const num = (v: unknown): number | null => {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};

/** Turn any Nyra pay/status reply into one of three outcomes. */
export function interpretNyra(res: Raw): ProviderResult {
  if (!res || res.body == null || typeof res.body !== "object") {
    return { state: "pending", code: "no_response", message: "No readable response",
      token: null, units: null, cost: null, commission: null, providerTxnId: null, raw: res?.body ?? null };
  }
  const b = res.body;
  const d = b.data ?? {};
  const status = String(d.status ?? d.transaction_status ?? "").toLowerCase();
  const base = {
    code: String(res.status),
    message: String(b.message ?? ""),
    token: pickToken(d),
    units: d.units != null ? String(d.units) : null,
    cost: num(d.amount),
    commission: num(d.cashback ?? d.commission),
    providerTxnId: d.reference != null ? String(d.reference) : d.id != null ? String(d.id) : null,
    raw: b,
  };
  if (res.status >= 200 && res.status < 300 && b.success !== false) {
    if (DELIVERED.has(status)) return { state: "delivered", ...base };
    if (FAILED.has(status)) return { state: "failed", ...base };
    return { state: "pending", ...base };             // pending / processing / unknown
  }
  /* A refusal BEFORE vending (bad input, credentials, feature off, not
     found, low float) means nothing was bought: definite failure. */
  if ([400, 401, 402, 403, 404, 422].includes(res.status)) return { state: "failed", ...base };
  return { state: "pending", ...base };               // 429 / 5xx / anything else: check again
}

export function createNyra(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): BillsProvider {
  const base = (env("NYRA_BASE_URL") || "https://api.nyrawallet.com/api/v1").replace(/\/+$/, "");
  const clientId = env("NYRA_CLIENT_ID") || "";
  const secret = env("NYRA_SECRET_KEY") || "";
  const TIMEOUT = 25000;
  const cache = new Map<string, { at: number; value: unknown }>();
  const TTL = 30 * 60 * 1000;

  async function call(method: "GET" | "POST", path: string, body?: unknown, idem?: string): Promise<Raw> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const headers: Record<string, string> = { "x-client-id": clientId, Authorization: `Bearer ${secret}` };
      if (body) headers["Content-Type"] = "application/json";
      if (idem) { headers["Idempotency-Key"] = idem; headers["X-Request-Id"] = idem; }
      const res = await fetch(base + path, { method, headers, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      let parsed: any = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      return { status: res.status, body: parsed };
    } catch {
      return null;                                     // timeout / network → pending
    } finally {
      clearTimeout(t);
    }
  }

  async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.value as T;
    const value = await load();
    if (Array.isArray(value) ? value.length : value) cache.set(key, { at: Date.now(), value });
    return value;
  }
  const list = (r: Raw): any[] => (r && Array.isArray(r.body?.data) ? r.body.data : []);

  async function serviceId(kind: "electricity" | "cable"): Promise<string | null> {
    const services = await cached("services", async () => list(await call("GET", "/business/vas/services")));
    const re = kind === "electricity" ? /electric/i : /\btv\b|cable|television/i;
    const s = services.find((x: any) => re.test(String(x.name ?? "")));
    return s ? String(s.id) : null;
  }
  async function billerId(kind: "electricity" | "cable", provider: string): Promise<string | null> {
    const re = (kind === "electricity" ? DISCO : CABLE)[provider];
    if (!re) return null;
    const sid = await serviceId(kind);
    if (!sid) return null;
    const billers = await cached("billers:" + sid, async () =>
      list(await call("GET", `/business/vas/${encodeURIComponent(sid)}/billers`)));
    const b = billers.find((x: any) => re.test(String(x.name ?? "")));
    return b ? String(b.id) : null;
  }
  async function items(kind: "electricity" | "cable", provider: string): Promise<any[]> {
    const bid = await billerId(kind, provider);
    if (!bid) return [];
    const path = kind === "electricity" ? "/business/vas/electricity/items" : "/business/vas/tv/items";
    return cached(`items:${kind}:${bid}`, async () => list(await call("GET", `${path}?biller_id=${encodeURIComponent(bid)}`)));
  }
  /** The DisCo package for a meter type: the one named prepaid/postpaid, else the only one. */
  async function electricityPackage(provider: string, meterType?: string | null): Promise<string | null> {
    const pk = await items("electricity", provider);
    if (!pk.length) return null;
    const want = meterType === "postpaid" ? /post\s*-?\s*paid/i : /pre\s*-?\s*paid/i;
    const hit = pk.find((p: any) => want.test(String(p.name ?? ""))) ?? (pk.length === 1 ? pk[0] : null);
    return hit ? String(hit.package_id) : null;
  }

  return {
    name: "nyra",
    configured: () => !!(clientId && secret),
    supports: (s: Service, p: string) =>
      (s === "airtime" || s === "data") ? !!NETWORK[p]
        : s === "electricity" ? !!DISCO[p]
        : s === "cable" ? !!CABLE[p]
        : false,                                       // internet: not in Nyra's VAS API
    newRequestId: () => "KTN" + crypto.randomUUID().replace(/-/g, "").slice(0, 24).toUpperCase(),

    async variations(service, provider): Promise<Variation[]> {
      if (service === "data" && NETWORK[provider]) {
        const plans = await cached("plans:" + provider, async () =>
          list(await call("GET", `/business/vas/data-plans?network=${NETWORK[provider]}`)));
        return plans.map((p: any) => {
          const price = num(p.amount ?? p.price);
          const name = String(p.name ?? p.plan_name ?? p.description ?? p.bundle_name ?? `${NETWORK[provider]} ₦${price}`).trim();
          return price && price > 0 && p.bundle_id != null
            ? { code: String(p.bundle_id), name, price: Math.ceil(price), ...describePlan(name + " " + String(p.validity ?? "")) }
            : null;
        }).filter(Boolean) as Variation[];
      }
      if (service === "cable") {
        return (await items("cable", provider)).map((p: any) => {
          const price = num(p.amount);
          return price && price > 0 ? { code: String(p.package_id), name: String(p.name ?? "").trim(), price: Math.ceil(price) } : null;
        }).filter(Boolean) as Variation[];
      }
      return [];
    },

    async verify(service, provider, account, meterType): Promise<VerifyResult> {
      let res: Raw = null;
      if (service === "electricity") {
        const pkg = await electricityPackage(provider, meterType);
        if (!pkg) return { status: "error", message: "That distribution company isn't available right now." };
        res = await call("POST", "/business/vas/electricity/validate", { package_id: pkg, meter_number: account });
      } else if (service === "cable") {
        const pk = await items("cable", provider);
        if (!pk.length) return { status: "error", message: "That TV provider isn't available right now." };
        res = await call("POST", "/business/vas/tv/validate", { smart_card_number: account, package_id: String(pk[0].package_id) });
      } else {
        return { status: "error", message: "Verification isn't available for this service." };
      }
      if (!res) return { status: "error", message: "Couldn't reach the provider." };
      const d = res.body?.data ?? {};
      const name = String(d.customer_name ?? d.name ?? "").trim();
      if (res.status < 300 && res.body?.success !== false && name) {
        return { status: "verified", customer: { name, address: d.address ? String(d.address).trim() : undefined,
          detail: d.current_bouquet ? String(d.current_bouquet) : undefined } };
      }
      if (res.status >= 500) return { status: "error", message: "The provider is busy. Please try again." };
      return { status: "not_found", message: String(res.body?.message || "No customer found for that number.") };
    },

    async pay(row: PurchaseRow, requestId: string): Promise<ProviderResult> {
      if (row.service === "airtime") {
        const network = NETWORK[row.provider];
        if (!network) return { state: "failed", code: "local", message: "Unsupported network.", raw: null };
        return interpretNyra(await call("POST", "/business/vas/airtime/purchase",
          { network, phone_number: row.biller_code, amount: row.amount }, requestId));
      }
      if (row.service === "data") {
        return interpretNyra(await call("POST", "/business/vas/data/purchase",
          { phone_number: row.biller_code, bundle_id: row.variation_code, amount: row.amount }, requestId));
      }
      if (row.service === "electricity") {
        const pkg = await electricityPackage(row.provider, row.meter_type);
        if (!pkg) return { state: "failed", code: "local", message: "Distribution company not available.", raw: null };
        return interpretNyra(await call("POST", "/business/vas/electricity/pay",
          { meter_number: row.biller_code, package_id: pkg, amount: row.amount }, requestId));
      }
      if (row.service === "cable") {
        return interpretNyra(await call("POST", "/business/vas/tv/pay",
          { smart_card_number: row.biller_code, package_id: row.variation_code, amount: row.amount }, requestId));
      }
      return { state: "failed", code: "local", message: "Service not offered by this provider.", raw: null };
    },

    /** By Nyra's reference when we have it; otherwise re-send the SAME
     *  idempotent request (same key → Nyra replays the original outcome). */
    async requery(requestId: string, providerTxnId?: string | null, row?: PurchaseRow | null): Promise<ProviderResult> {
      if (providerTxnId) {
        return interpretNyra(await call("GET", `/business/transactions/${encodeURIComponent(providerTxnId)}`));
      }
      if (row && requestId) return this.pay(row, requestId);
      return { state: "pending", code: "no_reference", message: "No provider reference yet.",
        token: null, units: null, cost: null, commission: null, providerTxnId: null, raw: null };
    },

    async balance() {
      const r = await call("GET", "/business/wallets/wallet_balance");
      const d = r?.body?.data ?? {};
      return num(d.available_balance ?? d.balance);
    },
  };
}
