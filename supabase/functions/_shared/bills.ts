/* ==========================================================================
   Bills provider adapter — VTpass (first plug-in)
   --------------------------------------------------------------------------
   Everything provider-specific lives in this file. The rest of the utilities
   backend only sees the BillsProvider interface, so moving to another
   aggregator means writing one more adapter, not touching the flow.

   SAFE DEFAULTS
   - VTPASS_BASE_URL defaults to the SANDBOX. Live is used only when it is
     explicitly set to https://vtpass.com/api/.
   - Anything unclear — a timeout, a non-JSON reply, an unknown code — is
     "pending", never "delivered" and never "failed". The scheduled requery
     asks VTpass again until it gives a definite answer. (VTpass docs:
     "any response not in these codes should be treated as pending".)
   - VTpass callbacks are NOT signed, so nothing ever trusts one directly: a
     callback only triggers a requery, and the requery result is recorded.

   Secrets (Supabase Edge Function secrets, never in this repo):
     VTPASS_BASE_URL     https://sandbox.vtpass.com/api/  |  https://vtpass.com/api/
     VTPASS_API_KEY      static API key
     VTPASS_PUBLIC_KEY   PK_…  (GET requests)
     VTPASS_SECRET_KEY   SK_…  (POST requests)
   ========================================================================== */

export type Service = "airtime" | "data" | "electricity" | "cable" | "internet";

export interface Variation { code: string; name: string; price: number; category?: string; volume?: string; validity?: string }
export interface VerifyResult { status: "verified" | "not_found" | "error"; customer?: { name: string; address?: string; detail?: string }; message?: string }
export interface ProviderResult {
  state: "delivered" | "pending" | "failed";
  code: string;
  message: string;
  token?: string | null;
  units?: string | null;
  cost?: number | null;
  commission?: number | null;
  providerTxnId?: string | null;
  raw: unknown;
}
export interface PurchaseRow {
  service: Service; provider: string; biller_code: string; amount: number;
  /** What the provider is paid when the owner sells a plan above cost. */
  provider_amount?: number | null;
  variation_code?: string | null; meter_type?: string | null; contact_phone?: string | null;
}
export interface BillsProvider {
  name: string;
  configured(): boolean;
  supports(service: Service, provider: string): boolean;
  newRequestId(now?: Date): string;
  variations(service: Service, provider: string): Promise<Variation[]>;
  verify(service: Service, provider: string, account: string, meterType?: string): Promise<VerifyResult>;
  pay(row: PurchaseRow, requestId: string): Promise<ProviderResult>;
  /** providerTxnId: the provider's own reference, when it gave one (Nyra needs it).
   *  row: the purchase, for providers that look up by re-sending the same
   *  idempotent request (Nyra, when it never answered the first time). */
  requery(requestId: string, providerTxnId?: string | null, row?: PurchaseRow | null): Promise<ProviderResult>;
  balance(): Promise<number | null>;
}

/* ---- Kandy's provider ids → VTpass serviceIDs ------------------------------
   Airtime/data/TV/internet ids are from the VTpass docs. DisCo ids follow
   VTpass's published naming; only ikeja-electric was confirmed page-by-page,
   so CHECK EACH IN THE SANDBOX before going live (GET /services?identifier=
   electricity-bill lists them). */
export const VTPASS_IDS: Record<Service, Record<string, string>> = {
  airtime: { mtn: "mtn", airtel: "airtel", glo: "glo", "9mobile": "etisalat" },
  data: { mtn: "mtn-data", airtel: "airtel-data", glo: "glo-data", "9mobile": "etisalat-data" },
  cable: { dstv: "dstv", gotv: "gotv", startimes: "startimes" },
  internet: { spectranet: "spectranet", smile: "smile-direct" },
  electricity: {
    ikedc: "ikeja-electric", ekedc: "eko-electric", aedc: "abuja-electric", kedco: "kano-electric",
    phed: "portharcourt-electric", jed: "jos-electric", kaedco: "kaduna-electric", eedc: "enugu-electric",
    ibedc: "ibadan-electric", bedc: "benin-electric", aba: "aba-electric", yedc: "yola-electric",
  },
};

/* Definite outcomes by VTpass response code. Everything else → pending. */
const FAILED_CODES = new Set([
  "016", "040", "091",                                   // failed / reversed / not processed
  "010", "011", "012", "013", "017", "018", "019",       // rejected before charging
  "021", "022", "023", "024", "027", "028", "030", "031", "032", "034", "035", "085", "087",
]);
const PENDING_CODES = new Set(["099", "089", "001", "044", "014", "083"]);

/** request_id: YYYYMMDDHHmm in Africa/Lagos (UTC+1, no DST) + random suffix. */
export function vtpassRequestId(now: Date = new Date()): string {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${lagos.getUTCFullYear()}${p(lagos.getUTCMonth() + 1)}${p(lagos.getUTCDate())}` +
    `${p(lagos.getUTCHours())}${p(lagos.getUTCMinutes())}`;
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(8)))
    .map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  return stamp + "KT" + rand;
}

const num = (v: unknown): number | null => {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return v == null || v === "" || !Number.isFinite(n) ? null : n;
};

/** Turn any VTpass pay/requery reply into one of three outcomes. */
export function interpretVtpass(body: any): ProviderResult {
  if (!body || typeof body !== "object") {
    return { state: "pending", code: "none", message: "No readable response", raw: body };
  }
  const code = String(body.code ?? "").padStart(3, "0");
  const txn = body?.content?.transactions ?? {};
  const status = String(txn.status ?? "").toLowerCase();
  const tokenRaw = body.purchased_code || body.token || body.Token || txn.extras || null;
  const base = {
    code,
    message: String(body.response_description ?? txn.product_name ?? ""),
    token: tokenRaw ? String(tokenRaw).replace(/^\s*(token|pin)\s*:\s*/i, "").trim() : null,
    units: body.units != null ? String(body.units) : null,
    cost: num(txn.total_amount ?? txn.amount ?? body.amount),
    commission: num(txn.commission),
    providerTxnId: txn.transactionId != null ? String(txn.transactionId) : null,
    raw: body,
  };
  if (code === "000") {
    if (status === "delivered") return { state: "delivered", ...base };
    if (status === "reversed" || status === "failed") return { state: "failed", ...base };
    return { state: "pending", ...base };         // initiated / pending
  }
  if (FAILED_CODES.has(code)) return { state: "failed", ...base };
  if (PENDING_CODES.has(code)) return { state: "pending", ...base };
  return { state: "pending", ...base };           // unknown → ask again later
}

/** Remove any price a provider wrote into a plan's name ("7GB Monthly - N3,395.00",
 *  "2.5GB Daily - N500 [Awoof]", "1GB @N300"). Customers only ever see Kandy's
 *  price, never the provider's cost. */
export function cleanPlanName(raw: string): string {
  return String(raw ?? "")
    .replace(/\s*[-–—:@]?\s*(?:\b(?:NGN|N)(?=\s?\d)|₦)\s?\d[\d,]*(?:\.\d+)?/gi, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s*[-–—:]\s*$/, "")
    .trim();
}

/** "MTN Data 1GB - 7 Days" → category/volume/validity for the plan screen. */
export function describePlan(name: string): { category: string; volume?: string; validity?: string } {
  const vol = name.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i);
  const val = name.match(/(\d+)\s*-?\s*(day|days|hrs?|hours?|week|weeks|month|months)/i)
    || name.match(/\b(daily|weekly|monthly|night|weekend)\b/i);
  let category = "monthly";
  if (val) {
    const n = Number(val[1]) || 1;
    const unit = (val[2] || val[1]).toLowerCase();
    if (/^(hr|hour|daily|night)/.test(unit) || (/^day/.test(unit) && n <= 3)) category = "daily";
    else if (/^(week|weekend)/.test(unit) || (/^day/.test(unit) && n <= 14) || unit === "weekly") category = "weekly";
  }
  return {
    category,
    volume: vol ? `${vol[1]}${vol[2].toUpperCase()}` : undefined,
    validity: val ? val[0].replace(/\s+/g, " ") : undefined,
  };
}

export function createVtpass(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): BillsProvider {
  const base = (env("VTPASS_BASE_URL") || "https://sandbox.vtpass.com/api/").replace(/\/?$/, "/");
  const apiKey = env("VTPASS_API_KEY") || "";
  const pub = env("VTPASS_PUBLIC_KEY") || "";
  const sec = env("VTPASS_SECRET_KEY") || "";
  const TIMEOUT = 25000;

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const res = await fetch(base + path, {
        method,
        signal: ctl.signal,
        headers: method === "GET"
          ? { "api-key": apiKey, "public-key": pub }
          : { "api-key": apiKey, "secret-key": sec, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      try { return JSON.parse(text); } catch { return null; }
    } catch {
      return null;   // timeout / network: caller treats as pending
    } finally {
      clearTimeout(t);
    }
  }

  const sid = (service: Service, provider: string) => VTPASS_IDS[service]?.[provider] ?? null;

  return {
    name: "vtpass",
    configured: () => !!(apiKey && pub && sec),
    supports: (s, p) => !!sid(s, p),
    newRequestId: vtpassRequestId,

    async variations(service, provider) {
      const id = sid(service, provider);
      if (!id) return [];
      const body = await call("GET", `service-variations?serviceID=${encodeURIComponent(id)}`);
      const list: any[] = body?.content?.variations ?? body?.content?.varations ?? [];
      return list
        .map((v) => {
          const price = num(v.variation_amount);
          const name = String(v.name ?? "").trim();
          return price && price > 0 ? { code: String(v.variation_code), name, price: Math.ceil(price), ...describePlan(name) } : null;
        })
        .filter(Boolean) as Variation[];
    },

    async verify(service, provider, account, meterType) {
      const id = sid(service, provider);
      if (!id) return { status: "error", message: "Unsupported provider." };
      const body = await call("POST", "merchant-verify", {
        billersCode: account, serviceID: id, ...(service === "electricity" ? { type: meterType } : {}),
      });
      const c = body?.content ?? {};
      const code = String(body?.code ?? "");
      if (!body) return { status: "error", message: "Couldn't reach the provider." };
      if (code === "020" || c.Customer_Name) {
        if (c.WrongBillersCode === true || c.error) return { status: "not_found", message: String(c.error || "No customer found.") };
        return {
          status: "verified",
          customer: {
            name: String(c.Customer_Name ?? "").trim(),
            address: c.Address ? String(c.Address).trim() : undefined,
            detail: c.Current_Bouquet ? String(c.Current_Bouquet) : (c.Meter_Type ? String(c.Meter_Type) : undefined),
          },
        };
      }
      return { status: "not_found", message: String(c.error || body?.response_description || "No customer found.") };
    },

    async pay(row, requestId) {
      const id = sid(row.service, row.provider);
      if (!id) return { state: "failed", code: "local", message: "Unsupported provider.", raw: null };
      const phone = row.contact_phone || (row.service === "airtime" || row.service === "data" ? row.biller_code : "");
      const body: Record<string, unknown> = { request_id: requestId, serviceID: id, amount: row.provider_amount ?? row.amount, phone };
      if (row.service !== "airtime") body.billersCode = row.biller_code;
      if (row.service === "electricity") body.variation_code = row.meter_type;
      if (row.service === "data" || row.service === "cable" || row.service === "internet") body.variation_code = row.variation_code;
      if (row.service === "cable") { body.subscription_type = "change"; body.quantity = 1; }
      if (row.service === "internet") body.quantity = 1;
      return interpretVtpass(await call("POST", "pay", body));
    },

    async requery(requestId, _providerTxnId, _row) {
      return interpretVtpass(await call("POST", "requery", { request_id: requestId }));
    },

    async balance() {
      const body = await call("GET", "balance");
      return num(body?.contents?.balance ?? body?.content?.balance);
    },
  };
}
