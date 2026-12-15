/* ==========================================================================
   Bills provider adapter — SME Plug (DATA ONLY)
   --------------------------------------------------------------------------
   Built from the SME Plug Postman collection (smeplug.ng, read Dec 2026).
   This adapter deliberately handles ONLY the `data` service: the composite in
   providers.ts routes data purchases here so customers get cheaper SME plans,
   while airtime / electricity / cable / internet stay on the existing
   provider. supports() returns false for everything but data, so the composite
   never sends anything else here.

     Auth   Authorization: Bearer <SMEPLUG_API_KEY>
     Base   https://smeplug.ng/api/v1
     Nets   GET  /networks                 → { status, networks: { "1":"MTN", … } }
     Plans  GET  /data/plans               → { status, data: { "<netId>": [ {id,name,price,telco_price} ] } }
     Buy    POST /data/purchase            { network_id, plan_id, phone, customer_reference }
            → { status, data: { reference, msg, current_status? } }
     Status GET  /transactions/{reference} → status for a past purchase
     Float  GET  /account/balance          → { balance }

   SAFETY (same rule the other adapters follow): anything unclear is "pending",
   never "delivered". A purchase is only "delivered" when SME says so; the
   scheduled requery (and SME's webhook, if wired later) resolves the rest.

   NOT IDEMPOTENT ON RE-SEND: unlike Nyra, SME's customer_reference is a label,
   not an idempotency key, so a pending purchase is re-checked by GET
   /transactions/{reference} — it is NEVER re-posted, which could buy twice.

   Secret (Supabase Edge Function secret, never in this repo):
     SMEPLUG_API_KEY        the bearer key from the SME Plug dashboard
     SMEPLUG_BASE_URL       optional override (defaults to the live base above)
   ========================================================================== */
import { BillsProvider, ProviderResult, PurchaseRow, Service, Variation, VerifyResult, cleanPlanName, describePlan } from "./bills.ts";

/* Kandy's provider ids → SME Plug numeric network ids (GET /networks). */
const NETWORK_ID: Record<string, number> = { mtn: 1, airtel: 2, "9mobile": 3, glo: 4 };

const DELIVERED = new Set(["success", "successful", "delivered", "completed", "complete"]);
const FAILED = new Set(["failed", "failure", "reversed", "refunded", "cancelled", "declined", "error"]);

type Raw = { status: number; body: any } | null;

const num = (v: unknown): number | null => {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};

/** Turn any SME Plug purchase/status reply into one of three outcomes. */
export function interpretSme(res: Raw): ProviderResult {
  const empty = { token: null, units: null, cost: null, commission: null, providerTxnId: null };
  if (!res || res.body == null || typeof res.body !== "object") {
    return { state: "pending", code: res ? String(res.status) : "no_response",
      message: "No readable response", ...empty, raw: res?.body ?? null };
  }
  const b = res.body;
  const d = (b.data && typeof b.data === "object") ? b.data : b;
  const current = String(d.current_status ?? d.status ?? b.status_text ?? "").toLowerCase();
  const msg = String(d.msg ?? b.msg ?? b.message ?? "");
  const base = {
    code: String(res.status),
    message: msg,
    token: null,
    units: null,
    cost: num(d.price ?? d.amount),
    commission: null,
    providerTxnId: d.reference != null ? String(d.reference) : null,
    raw: b,
  };

  /* A refusal BEFORE anything is bought (bad input, auth, low float, not
     found) means nothing was delivered: a definite, refundable failure. */
  if ([400, 401, 402, 403, 404, 422].includes(res.status)) return { state: "failed", ...base };

  if (res.status >= 200 && res.status < 300) {
    if (b.status === true) {
      if (DELIVERED.has(current)) return { state: "delivered", ...base };
      if (FAILED.has(current)) return { state: "failed", ...base };
      /* No explicit status field but a success message is SME's older shape. */
      if (!current && /success/i.test(msg)) return { state: "delivered", ...base };
      return { state: "pending", ...base };
    }
    if (b.status === false) {
      /* SME rejected the purchase: nothing was transferred, so it is a
         failure the caller refunds. (A definite FAILED status says the same.) */
      return { state: "failed", ...base };
    }
    /* status not a boolean but maybe a textual status on the row itself. */
    if (DELIVERED.has(current)) return { state: "delivered", ...base };
    if (FAILED.has(current)) return { state: "failed", ...base };
    return { state: "pending", ...base };
  }

  return { state: "pending", ...base };               // 429 / 5xx / anything else: check again
}

export function createSmePlug(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): BillsProvider {
  const clean = (v: string | undefined) => String(v ?? "").trim().replace(/^Bearer\s+/i, "");
  const base = (clean(env("SMEPLUG_BASE_URL")) || "https://smeplug.ng/api/v1").replace(/\/+$/, "");
  const key = clean(env("SMEPLUG_API_KEY"));
  const TIMEOUT = 25000;
  let plansCache: { at: number; value: Record<string, any[]> } | null = null;
  const TTL = 30 * 60 * 1000;

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Raw> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const headers: Record<string, string> = { Authorization: `Bearer ${key}`, Accept: "application/json" };
      if (body) headers["Content-Type"] = "application/json";
      const res = await fetch(base + path, { method, headers, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      let parsed: any = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      if (!res.ok) {
        const m = parsed?.message ?? parsed?.msg ?? text.slice(0, 160);
        console.warn(`[smeplug] ${method} ${path.split("?")[0]} → ${res.status}: ${String(m).slice(0, 200)}`);
      }
      return { status: res.status, body: parsed };
    } catch (e) {
      console.warn(`[smeplug] ${method} ${path.split("?")[0]} → no response: ${(e as Error)?.name ?? "error"}`);
      return null;                                     // timeout / network → pending
    } finally {
      clearTimeout(t);
    }
  }

  /** GET /data/plans once, cached: { "<networkId>": [ {id,name,price,...} ] }. */
  async function allPlans(): Promise<Record<string, any[]>> {
    if (plansCache && Date.now() - plansCache.at < TTL) return plansCache.value;
    const r = await call("GET", "/data/plans");
    const data = (r?.body?.status === true && r.body.data && typeof r.body.data === "object") ? r.body.data : {};
    if (Object.keys(data).length) plansCache = { at: Date.now(), value: data };
    return data;
  }

  return {
    name: "smeplug",
    configured: () => !!key,
    /* Data only. Everything else is declined so the composite keeps it on the
       existing provider. */
    supports: (s: Service, p: string) => s === "data" && !!NETWORK_ID[p],
    newRequestId: () => "KTS" + crypto.randomUUID().replace(/-/g, "").slice(0, 24).toUpperCase(),

    async variations(service, provider): Promise<Variation[]> {
      if (service !== "data" || !NETWORK_ID[provider]) return [];
      const plans = (await allPlans())[String(NETWORK_ID[provider])] ?? [];
      if (plans.length) console.info(`[smeplug] sample ${provider} plan: ${JSON.stringify(plans[0]).slice(0, 300)}`);
      return plans.map((p: any) => {
        const price = num(p.price ?? p.amount);
        const name = cleanPlanName(String(p.name ?? ""));
        const code = p.id ?? p.plan_id ?? p.code;
        return price && price > 0 && code != null && name
          ? { code: String(code), name, price: Math.ceil(price), ...describePlan(name) }
          : null;
      }).filter((v: Variation | null, i: number, all: (Variation | null)[]) =>
        !!v && all.findIndex((w) => !!w && w.code === v.code) === i) as Variation[];
    },

    /* SME Plug does no name lookup for a phone number. */
    async verify(_service, _provider, _account): Promise<VerifyResult> {
      return { status: "error", message: "Verification isn't available for this service." };
    },

    async pay(row: PurchaseRow, requestId: string): Promise<ProviderResult> {
      if (row.service !== "data") {
        return { state: "failed", code: "local", message: "SME Plug only sells data.", ...{ token: null, units: null, cost: null, commission: null, providerTxnId: null }, raw: null };
      }
      const networkId = NETWORK_ID[row.provider];
      if (!networkId) return { state: "failed", code: "local", message: "Unsupported network.", token: null, units: null, cost: null, commission: null, providerTxnId: null, raw: null };
      const planId = num(row.variation_code);
      return interpretSme(await call("POST", "/data/purchase", {
        network_id: networkId,
        plan_id: planId != null ? planId : row.variation_code,
        phone: row.biller_code,
        customer_reference: requestId,
      }));
    },

    /** By SME's reference only — NEVER re-post a purchase (not idempotent). */
    async requery(_requestId: string, providerTxnId?: string | null, _row?: PurchaseRow | null): Promise<ProviderResult> {
      if (providerTxnId) {
        return interpretSme(await call("GET", `/transactions/${encodeURIComponent(providerTxnId)}`));
      }
      return { state: "pending", code: "no_reference", message: "No provider reference yet.",
        token: null, units: null, cost: null, commission: null, providerTxnId: null, raw: null };
    },

    async balance() {
      const r = await call("GET", "/account/balance");
      return num(r?.body?.balance ?? r?.body?.data?.balance);
    },
  };
}
