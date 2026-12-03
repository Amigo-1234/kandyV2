/* ==========================================================================
   Nyra collections — the customer's own account number for the Utility wallet
   --------------------------------------------------------------------------
   Static (reusable) collection account, one per customer:
     POST /business/wallets/static-virtual-accounts
          { external_reference (10–26 chars), meta: { customer_name, customer_email, phone_number } }
       → data { id, account_number, account_name, bank_name }
   Pay-in confirmation:
     webhook managed_wallet.temporary_account_funded (signed, see utilities-nyra-webhook)
     GET /business/wallets/static-virtual-accounts/{sessionId}/status
       → data { amount_paid, status, external_reference }

   Nyra confirmed (Dec 2026) that no customer BVN/NIN is needed for these
   accounts on Kandy's business. Same secrets as the bills adapter.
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

    /** Nyra's own record of a pay-in. null = Nyra didn't answer. */
    async staticStatus(sessionId: string) {
      const r = await call("GET", `/business/wallets/static-virtual-accounts/${encodeURIComponent(sessionId)}/status`);
      if (!r || r.status >= 500) return null;
      const d = r.body?.data ?? {};
      return { found: r.status < 300, status: String(d.status ?? "").toLowerCase(),
               amount: Number(d.amount_paid ?? d.amount ?? NaN), externalRef: d.external_reference ?? null };
    },
  };
}
