/* ==========================================================================
   Nyra collections — the customer's own account number for the Utility wallet
   --------------------------------------------------------------------------
   Static (reusable) collection account, one per customer:
     POST /business/wallets/static-virtual-accounts
          { external_reference (10–26 chars), meta: { customer_name, customer_email, phone_number } }
       → data { id, account_number, account_name, bank_name }
   One-time (dynamic) account for an exact amount — what Kandy's uses:
     POST /business/wallets/single-use-virtual-accounts
          { external_reference, amount (min ₦300), expiresIn (s), meta }
       → data { id, account_number, account_name, bank_name, expiry_date }
   Pay-in confirmation:
     webhook managed_wallet.temporary_account_funded (signed, see utilities-nyra-webhook)
     GET /business/wallets/funding-accounts/{sessionId}/status
       → data { amount_paid, status, external_reference }

   Static accounts were refused on 3 Dec 2026 without a customer BVN/NIN.
   Management chose one-time (dynamic) accounts; whether Nyra needs a BVN
   for those on Kandy's account is confirmed by the first live top-up.
   Same secrets as the bills adapter.
   ========================================================================== */

const clean = (v: string | undefined) => String(v ?? "").trim().replace(/^Bearer\s+/i, "");

export function nyraCollect(env: (k: string) => string | undefined = (k) => Deno.env.get(k)) {
  const base = (clean(env("NYRA_BASE_URL")) || "https://api.nyrawallet.com/api/v1").replace(/\/+$/, "");
  const clientId = clean(env("NYRA_CLIENT_ID"));
  const secret = clean(env("NYRA_SECRET_KEY"));

  async function call(method: "GET" | "POST", path: string, body?: unknown, idem?: string) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 25000);
    try {
      const headers: Record<string, string> = { "x-client-id": clientId, Authorization: `Bearer ${secret}` };
      if (body) headers["Content-Type"] = "application/json";
      if (idem) { headers["Idempotency-Key"] = idem; headers["X-Request-Id"] = idem; }
      const res = await fetch(base + path, { method, headers, signal: ctl.signal, body: body ? JSON.stringify(body) : undefined });
      const parsed = await res.json().catch(() => null);
      if (!res.ok) {
        console.warn(`[nyra] ${method} ${path.split("?")[0].replace(/[^/]+\/status$/, ":id/status")} → ${res.status}: ${String(parsed?.message ?? "").slice(0, 200)}`);
      }
      return { status: res.status, body: parsed as any };
    } catch (e) {
      console.warn(`[nyra] ${method} ${path.split("?")[0]} → no response: ${(e as Error)?.name ?? "error"}`);
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  return {
    configured: () => !!(clientId && secret),

    /** Create (or, with the same external_reference, fetch again) the customer's account. */
    async createStaticAccount(o: { externalRef: string; name: string; email?: string | null; phone?: string | null }) {
      const meta: Record<string, string> = { customer_name: o.name.slice(0, 80) };
      if (o.email) meta.customer_email = o.email;
      if (o.phone) meta.phone_number = o.phone;
      const r = await call("POST", "/business/wallets/static-virtual-accounts",
        { external_reference: o.externalRef, meta }, o.externalRef);
      const d = r?.body?.data;
      if (r && r.status < 300 && d?.account_number) {
        return { ok: true as const, id: String(d.id ?? ""), number: String(d.account_number),
                 name: String(d.account_name ?? ""), bank: String(d.bank_name ?? "") };
      }
      return { ok: false as const, status: r?.status ?? 0,
               message: String(r?.body?.message ?? "Could not create your account number right now.") };
    },

    /** One-time account for an exact amount (Nyra "dynamic" account). */
    async createDynamicAccount(o: { externalRef: string; amount: number; expiresIn: number; name: string; email?: string | null; phone?: string | null }) {
      const meta: Record<string, string> = { customer_name: o.name.slice(0, 80) };
      if (o.email) meta.customer_email = o.email;
      if (o.phone) meta.phone_number = o.phone;
      const r = await call("POST", "/business/wallets/single-use-virtual-accounts",
        { external_reference: o.externalRef, amount: o.amount, expiresIn: o.expiresIn, meta }, o.externalRef);
      const d = r?.body?.data;
      if (r && r.status < 300 && d?.account_number) {
        const exp = d.expiry_date ? new Date(d.expiry_date) : null;
        return { ok: true as const, id: String(d.id ?? ""), number: String(d.account_number),
                 name: String(d.account_name ?? ""), bank: String(d.bank_name ?? ""),
                 expiresAt: exp && !isNaN(exp.getTime()) ? exp.toISOString() : null };
      }
      return { ok: false as const, status: r?.status ?? 0,
               message: String(r?.body?.message ?? "Could not create an account number right now.") };
    },

    /** Nyra's own record of a pay-in (static or dynamic). null = Nyra didn't answer. */
    async staticStatus(sessionId: string) {
      const r = await call("GET", `/business/wallets/funding-accounts/${encodeURIComponent(sessionId)}/status`);
      if (!r || r.status >= 500) return null;
      const d = r.body?.data ?? {};
      return { found: r.status < 300, status: String(d.status ?? "").toLowerCase(),
               amount: Number(d.amount_paid ?? d.amount ?? NaN), externalRef: d.external_reference ?? null };
    },
  };
}
