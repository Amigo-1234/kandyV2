// deno test supabase/functions/_shared/sme-plug_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createSmePlug, interpretSme } from "./sme-plug.ts";
import { createProvider } from "./providers.ts";
import { PurchaseRow } from "./bills.ts";

const env = (k: string) => ({
  NYRA_CLIENT_ID: "cid", NYRA_SECRET_KEY: "live_sk_TEST", SMEPLUG_API_KEY: "sme_live_TEST",
} as Record<string, string>)[k];

const smeEnv = (k: string) => ({ SMEPLUG_API_KEY: "sme_live_TEST" } as Record<string, string>)[k];

/* A fake SME Plug API following the documented shapes. */
function fakeSme(over: Record<string, (body: any) => { status?: number; body: any } | null> = {}) {
  const calls: any[] = [];
  const routes: Record<string, (body: any) => { status?: number; body: any } | null> = {
    "GET /networks": () => ({ body: { status: true, networks: { "1": "MTN", "2": "Airtel", "3": "9Mobile", "4": "Glo" } } }),
    "GET /data/plans": () => ({ body: { status: true, data: {
      "1": [
        { id: 1, name: "500MB [SME] 30 Days", price: "220", telco_price: "0" },
        { id: 2, name: "1GB [SME] 30 Days", price: "455", telco_price: "0" },
        { id: 2, name: "1GB [SME] 30 Days", price: "455", telco_price: "0" },   // duplicate id → deduped
        { id: 3, name: "bad plan", price: "0", telco_price: "0" },               // price 0 → dropped
      ],
      "2": [{ id: 10, name: "Airtel 1GB", price: "480", telco_price: "0" }],
      "4": [{ id: 20, name: "Glo 1GB", price: "470", telco_price: "0" }],
    } } }),
    "POST /data/purchase": () => ({ body: { status: true, data: {
      reference: "SME-REF-1", current_status: "success",
      msg: "Dear Customer, You have successfully shared 1GB Data to 2349061668519." } } }),
    "GET /transactions/SME-REF-1": () => ({ body: { status: true, data: { reference: "SME-REF-1", current_status: "success", price: "455" } } }),
    "GET /account/balance": () => ({ body: { balance: 3229.12 } }),
    ...over,
  };
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init: any) => {
    const path = url.replace("https://smeplug.ng/api/v1", "");
    const key = `${init?.method ?? "GET"} ${path}`;
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ key, headers: init?.headers, body });
    const h = routes[key];
    if (!h) return Promise.resolve(new Response(JSON.stringify({ status: false, msg: "Not found" }), { status: 404 }));
    const r = h(body);
    if (r === null) return Promise.reject(new Error("timeout"));
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200 }));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const dataRow = (over: Partial<PurchaseRow> = {}): PurchaseRow => ({
  service: "data", provider: "mtn", biller_code: "09061668519", amount: 455, variation_code: "2", ...over,
});

Deno.test("configured only with a key; trims a pasted 'Bearer ' / whitespace", async () => {
  assert(!createSmePlug(() => undefined).configured());
  assert(createSmePlug(smeEnv).configured());
  const f = fakeSme();
  try {
    await createSmePlug((k) => ({ SMEPLUG_API_KEY: "  Bearer sme_live_TEST \n" } as Record<string, string>)[k]).balance();
    assertEquals(f.calls[0].headers["Authorization"], "Bearer sme_live_TEST");
  } finally { f.restore(); }
});

Deno.test("supports data only (never airtime/electricity/cable)", () => {
  const p = createSmePlug(smeEnv);
  for (const net of ["mtn", "airtel", "glo", "9mobile"]) assert(p.supports("data", net), `data ${net}`);
  assert(!p.supports("data", "spectranet"));
  assert(!p.supports("airtime", "mtn"));
  assert(!p.supports("electricity", "ikedc"));
  assert(!p.supports("cable", "dstv"));
});

Deno.test("variations map SME plans by network, dedupe by id, drop zero-price", async () => {
  const f = fakeSme();
  try {
    const plans = await createSmePlug(smeEnv).variations("data", "mtn");
    assertEquals(plans.map((p) => p.code), ["1", "2"]);          // id 3 (price 0) dropped, id 2 deduped
    assertEquals(plans[0], { code: "1", name: "500MB [SME] 30 Days", price: 220, category: "monthly", volume: "500MB", validity: "30 Day" });
    assertEquals(plans[1].price, 455);
    const airtel = await createSmePlug(smeEnv).variations("data", "airtel");
    assertEquals(airtel.map((p) => p.code), ["10"]);
    assertEquals(await createSmePlug(smeEnv).variations("airtime", "mtn"), []);   // not data
  } finally { f.restore(); }
});

Deno.test("buy data: correct body and bearer; success → delivered with reference", async () => {
  const f = fakeSme();
  try {
    const r = await createSmePlug(smeEnv).pay(dataRow(), "KTS-REQ-1");
    const c = f.calls.find((x) => x.key === "POST /data/purchase");
    assertEquals(c.body, { network_id: 1, plan_id: 2, phone: "09061668519", customer_reference: "KTS-REQ-1" });
    assertEquals(c.headers["Authorization"], "Bearer sme_live_TEST");
    assertEquals(r.state, "delivered");
    assertEquals(r.providerTxnId, "SME-REF-1");
  } finally { f.restore(); }
});

Deno.test("buy data outcomes: pending while processing, failed when status false", async () => {
  let f = fakeSme({ "POST /data/purchase": () => ({ body: { status: true, data: { reference: "R2", current_status: "processing" } } }) });
  try { assertEquals((await createSmePlug(smeEnv).pay(dataRow(), "q")).state, "pending"); } finally { f.restore(); }

  f = fakeSme({ "POST /data/purchase": () => ({ body: { status: false, msg: "Insufficient balance" } }) });
  try { assertEquals((await createSmePlug(smeEnv).pay(dataRow(), "q")).state, "failed"); } finally { f.restore(); }

  f = fakeSme({ "POST /data/purchase": () => ({ status: 422, body: { status: false, msg: "Invalid plan" } }) });
  try { assertEquals((await createSmePlug(smeEnv).pay(dataRow(), "q")).state, "failed"); } finally { f.restore(); }
});

Deno.test("interpretSme: unclear → pending, pre-charge refusal → failed", () => {
  assertEquals(interpretSme(null).state, "pending");
  assertEquals(interpretSme({ status: 500, body: { status: false } }).state, "pending");   // server error: try again
  assertEquals(interpretSme({ status: 402, body: { status: false, msg: "low float" } }).state, "failed");
  assertEquals(interpretSme({ status: 200, body: { status: true, data: { reference: "x", msg: "successfully transferred" } } }).state, "delivered");
});

Deno.test("requery by SME reference only; never re-posts a purchase", async () => {
  const f = fakeSme();
  try {
    const r = await createSmePlug(smeEnv).requery("KTS-REQ-1", "SME-REF-1", dataRow());
    assertEquals(r.state, "delivered");
    assert(f.calls.every((c) => c.key !== "POST /data/purchase"), "must not re-post the purchase");
    assertEquals((await createSmePlug(smeEnv).requery("KTS-REQ-1", null, dataRow())).state, "pending");
  } finally { f.restore(); }
});

Deno.test("balance reads /account/balance", async () => {
  const f = fakeSme();
  try { assertEquals(await createSmePlug(smeEnv).balance(), 3229.12); } finally { f.restore(); }
});

Deno.test("composite: data routes to SME Plug, the rest to the base provider", async () => {
  // Not configured → plain base provider (unchanged behaviour).
  assertEquals(createProvider(() => undefined).name, "nyra");
  assertEquals(createProvider((k) => (k === "BILLS_PROVIDER" ? "vtpass" : undefined)).name, "vtpass");

  // Configured → composite; data handled by SME, airtime still by the base.
  const p = createProvider(env);
  assertEquals(p.name, "nyra+smeplug(data)");
  assert(p.supports("data", "mtn"), "data supported via SME");
  assert(p.supports("airtime", "mtn"), "airtime still supported via base (nyra)");
  assert(!p.supports("data", "spectranet"));

  const f = fakeSme();
  try {
    const plans = await p.variations("data", "mtn");    // proves data is routed to SME Plug
    assertEquals(plans[0].price, 220);
    assert(f.calls.some((c) => c.key === "GET /data/plans"));
  } finally { f.restore(); }
});
