/* ==========================================================================
   Which bills provider the utilities functions use.
   --------------------------------------------------------------------------
   The BASE provider handles airtime / electricity / cable / internet:
     BILLS_PROVIDER = "nyra" (default) | "vtpass".

   DATA is routed to SME Plug when SMEPLUG_API_KEY is set, so customers get
   cheaper SME data plans — without a second "section": the composite below
   delegates only the `data` service to SME Plug and leaves everything else on
   the base provider. If SME Plug is not configured, data falls back to the
   base provider exactly as before. Both implement the same BillsProvider
   interface, so nothing else in the utilities backend changes.
   ========================================================================== */
import { BillsProvider, createVtpass } from "./bills.ts";
import { createNyra } from "./nyra.ts";
import { createSmePlug } from "./sme-plug.ts";

/** Routes the `data` service to `data`, everything else to `base`. */
function routeData(base: BillsProvider, data: BillsProvider): BillsProvider {
  const pick = (service: string) => (service === "data" ? data : base);
  return {
    name: `${base.name}+${data.name}(data)`,
    configured: () => base.configured(),
    supports: (s, p) => pick(s).supports(s, p),
    /* One request-id scheme for every purchase, whichever provider runs it. */
    newRequestId: (now) => base.newRequestId(now),
    variations: (s, p) => pick(s).variations(s, p),
    verify: (s, p, a, m) => pick(s).verify(s, p, a, m),
    pay: (row, requestId) => pick(row.service).pay(row, requestId),
    /* Requery routes by the purchase's service when the row is known; without
       it, fall back to the base provider (non-data purchases are the ones that
       requery without a row in practice). */
    requery: (requestId, providerTxnId, row) => (row ? pick(row.service) : base).requery(requestId, providerTxnId, row),
    /* Balance reports the base provider's float (airtime/bills). The SME data
       float is checked in the SME Plug dashboard. */
    balance: () => base.balance(),
  };
}

export function createProvider(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): BillsProvider {
  const base = (env("BILLS_PROVIDER") || "nyra").toLowerCase() === "vtpass" ? createVtpass(env) : createNyra(env);
  const sme = createSmePlug(env);
  return sme.configured() ? routeData(base, sme) : base;
}
