// deno test supabase/functions/_shared/nyra_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createNyra, interpretNyra, nyraSignature } from "./nyra.ts";
import { createProvider } from "./providers.ts";
import { timingSafeEqualHex } from "./paystack.ts";

const env = (k: string) => ({ NYRA_CLIENT_ID: "89b9cid", NYRA_SECRET_KEY: "live_sk_TEST" } as Record<string, string>)[k];

/* A fake Nyra API following the documented shapes. */
function fakeNyra(over: Record<string, (body: any) => { status?: number; body: any } | null> = {}) {
  const calls: any[] = [];
  const routes: Record<string, (body: any) => { status?: number; body: any } | null> = {
    "GET /business/vas/services": () => ({ body: { success: true, data: [
      { id: "svc-air", name: "Airtime" }, { id: "svc-elec", name: "Electricity" }, { id: "svc-tv", name: "Cable TV" }] } }),
    "GET /business/vas/svc-elec/billers": () => ({ body: { success: true, data: [
      { id: "b-ikedc", name: "Ikeja Electric (IKEDC)" }, { id: "b-bedc", name: "Benin Electricity (BEDC)" }, { id: "b-aedc", name: "Abuja Electricity" }] } }),
    "GET /business/vas/svc-tv/billers": () => ({ body: { success: true, data: [
      { id: "b-dstv", name: "DSTV" }, { id: "b-gotv", name: "GOtv" }, { id: "b-star", name: "StarTimes" }] } }),
    "GET /business/vas/electricity/items?biller_id=b-ikedc": () => ({ body: { success: true, data: [
      { package_id: "ike-pre", name: "Ikeja Prepaid" }, { package_id: "ike-post", name: "Ikeja Postpaid" }] } }),
    "GET /business/vas/tv/items?biller_id=b-gotv": () => ({ body: { success: true, data: [
      { package_id: "gotv-jolli", name: "GOtv Jolli", amount: 5800 }, { package_id: "gotv-max", name: "GOtv Max", amount: 8500 }] } }),
    "GET /business/vas/data-plans?network=MTN": () => ({ body: { success: true, data: [
      { bundle_id: "mtn-1gb-7d", amount: 800, name: "1GB - 7 Days" }, { bundle_id: "mtn-10gb", amount: "4500.00", name: "10GB 30 Days" }] } }),
    "POST /business/vas/airtime/purchase": () => ({ status: 201, body: { success: true, data: { reference: "NYR-AIR-1", amount: 1000, status: "delivered" } } }),
    "POST /business/vas/data/purchase": () => ({ status: 201, body: { success: true, data: { reference: "NYR-DATA-1", amount: 800, status: "delivered" } } }),
    "POST /business/vas/electricity/validate": () => ({ body: { success: true, data: { customer_name: "ADEBAYO OLU", meter_number: "45123345678" } } }),
    "POST /business/vas/electricity/pay": () => ({ status: 201, body: { success: true, data: { reference: "NYR-EL-1", amount: 5000, status: "pending" } } }),
    "POST /business/vas/tv/validate": () => ({ body: { success: true, data: { customer_name: "CHIOMA N" } } }),
    "POST /business/vas/tv/pay": () => ({ status: 201, body: { success: true, data: { reference: "NYR-TV-1", amount: 5800, status: "delivered" } } }),
    "GET /business/transactions/NYR-EL-1": () => ({ body: { success: true, data: { id: "NYR-EL-1", amount: 5000, transaction_status: "successful", token: "1111 2222 3333" } } }),
    "GET /business/wallets/wallet_balance": () => ({ body: { success: true, data: { balance: 100000, available_balance: 95500.5 } } }),
    ...over,
  };
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init: any) => {
    const path = url.replace("https://api.nyrawallet.com/api/v1", "");
    const key = `${init?.method ?? "GET"} ${path}`;
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ key, headers: init?.headers, body });
    const h = routes[key];
    if (!h) return Promise.resolve(new Response(JSON.stringify({ success: false, message: "Not found" }), { status: 404 }));
    const r = h(body);
    if (r === null) return Promise.reject(new Error("timeout"));
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status ?? 200 }));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

Deno.test("provider factory: Nyra by default, VTpass on request", () => {
  assertEquals(createProvider(() => undefined).name, "nyra");
  assertEquals(createProvider((k) => (k === "BILLS_PROVIDER" ? "vtpass" : undefined)).name, "vtpass");
});

Deno.test("auth headers on every call; secret only in Authorization", async () => {
  const f = fakeNyra();
  try {
    const p = createNyra(env);
    assert(p.configured());
    await p.balance();
    assertEquals(f.calls[0].headers["x-client-id"], "89b9cid");
    assertEquals(f.calls[0].headers["Authorization"], "Bearer live_sk_TEST");
    assertEquals(await p.balance(), 95500.5);
  } finally { f.restore(); }
});

Deno.test("keys pasted with spaces/newlines (or a 'Bearer ' prefix) still work", async () => {
  const f = fakeNyra();
  try {
    const messy = (k: string) => ({ NYRA_CLIENT_ID: "  89b9cid\n", NYRA_SECRET_KEY: "Bearer live_sk_TEST \r\n" } as Record<string, string>)[k];
    await createNyra(messy).balance();
    assertEquals(f.calls[0].headers["x-client-id"], "89b9cid");
    assertEquals(f.calls[0].headers["Authorization"], "Bearer live_sk_TEST");
  } finally { f.restore(); }
});

Deno.test("live catalogue shapes: services by category, plans from data_bundle", async () => {
  const f = fakeNyra({
    "GET /business/vas/services": () => ({ body: { success: true, data: [
      { id: "svc-tv", service: "Cable TV Subscription", category: "CABLE_TV" },
      { id: "svc-elec", service: "Electricity Bill Payment", category: "ELECTRICITY" }] } }),
    "GET /business/vas/data-plans?network=GLO": () => ({ body: { success: true, data: [
      { bundle_id: "g1", amount: "3000", data_bundle: "8GB + 3GB nite@N3000 1month", validity: "8GB + 3GB nite@N3000 1month" },
      { bundle_id: "g2", amount: "500", data_bundle: "N2500Talk+100MB@500 7days", validity: "N2500Talk+100MB@500 7days" }] } }),
  });
  try {
    const p = createNyra(env);
    const plans = await p.variations("data", "glo");
    assertEquals(plans.map((x) => [x.code, x.name, x.price, x.category]),
      [["g1", "8GB + 3GB nite · 1 month", 3000, "monthly"], ["g2", "N2500Talk+100MB · 7 days", 500, "weekly"]]);
    const tv = await p.variations("cable", "gotv");
    assertEquals(tv.length, 2, "TV found via category CABLE_TV");
  } finally { f.restore(); }
});

Deno.test("live TV shape: data.pkg_id.items with label/id/amount", async () => {
  const f = fakeNyra({
    "GET /business/vas/tv/items?biller_id=b-gotv": () => ({ body: { success: true, data: { pkg_id: { items: [
      { label: "GOtv Easy", id: "e1", amount: 4000 }, { label: "Box Office", id: "bo", amount: 1200000 },
      { label: "GOtv Select", id: "s1", amount: 11000 }] } } } }),
  });
  try {
    const v = await createNyra(env).variations("cable", "gotv");
    assertEquals(v.map((x) => [x.code, x.name, x.price]), [["e1", "GOtv Easy", 4000], ["s1", "GOtv Select", 11000]]);
  } finally { f.restore(); }
});

Deno.test("electricity: two 'POSTPAID' packages → never guess; confirmed IDs win", async () => {
  const f = fakeNyra({
    "GET /business/vas/svc-elec/billers": () => ({ body: { success: true, data: [{ id: "b-bedc", biller: "BEDC", category: "ELECTRICITY" }] } }),
    "GET /business/vas/electricity/items?biller_id=b-bedc": () => ({ body: { success: true, data: { pkg_id: { items: [
      { label: "POSTPAID - BEDC", id: "p1", amount: 0 }, { label: "POSTPAID - BEDC", id: "p2", amount: 0 }] } } } }),
  });
  try {
    const row = { service: "electricity" as const, provider: "bedc", biller_code: "45123345678", amount: 2000, meter_type: "prepaid" };
    const r = await createNyra(env).pay(row, "K9");
    assertEquals(r.state, "failed", "ambiguous → refused, nothing bought");
    assert(!f.calls.some((c) => c.key.includes("electricity/pay")));
    const confirmed = (k: string) => k === "NYRA_ELECTRICITY_PACKAGES" ? '{"bedc":{"prepaid":"p2","postpaid":"p1"}}' : env(k);
    await createNyra(confirmed).pay(row, "K10");
    assertEquals(f.calls.find((c) => c.key.includes("electricity/pay")).body.package_id, "p2");
  } finally { f.restore(); }
});

Deno.test("TV: add-ons dropped, duplicate short names merged, sorted by price", async () => {
  const f = fakeNyra({
    "GET /business/vas/tv/items?biller_id=b-gotv": () => ({ body: { success: true, data: { pkg_id: { items: [
      { label: "GOtv Select", id: "s1", amount: 11000 }, { label: "GOEASY", id: "e2", amount: 4000 },
      { label: "GOtv Easy", id: "e1", amount: 4000 }, { label: "DStv Movie Bundle Add-on E36", id: "x", amount: 3500 }] } } } }),
  });
  try {
    const v = await createNyra(env).variations("cable", "gotv");
    assertEquals(v.map((x) => x.name), ["GOtv Easy", "GOtv Select"]);
  } finally { f.restore(); }
});

Deno.test("supports: no internet; all networks, DisCos, TV", () => {
  const p = createNyra(env);
  assertEquals([p.supports("airtime", "9mobile"), p.supports("electricity", "bedc"), p.supports("cable", "startimes"), p.supports("internet", "smile")],
    [true, true, true, false]);
});

Deno.test("airtime: exact body + idempotency headers → delivered", async () => {
  const f = fakeNyra();
  try {
    const r = await createNyra(env).pay({ service: "airtime", provider: "9mobile", biller_code: "08091234567", amount: 1000 }, "KTNABC");
    const c = f.calls.find((x) => x.key.includes("airtime"));
    assertEquals(c.body, { network: "9MOBILE", phone_number: "08091234567", amount: 1000 });
    assertEquals(c.headers["Idempotency-Key"], "KTNABC");
    assertEquals([r.state, r.providerTxnId], ["delivered", "NYR-AIR-1"]);
  } finally { f.restore(); }
});

Deno.test("data plans: priced from Nyra, bucketed for the tabs", async () => {
  const f = fakeNyra();
  try {
    const v = await createNyra(env).variations("data", "mtn");
    assertEquals(v.map((x) => [x.code, x.price, x.category]), [["mtn-1gb-7d", 800, "weekly"], ["mtn-10gb", 4500, "monthly"]]);
    const r = await createNyra(env).pay({ service: "data", provider: "mtn", biller_code: "08031234567", amount: 800, variation_code: "mtn-1gb-7d" }, "K1");
    assertEquals(f.calls.at(-1).body, { phone_number: "08031234567", bundle_id: "mtn-1gb-7d", amount: 800 });
    assertEquals(r.state, "delivered");
  } finally { f.restore(); }
});

Deno.test("electricity: DisCo + prepaid/postpaid package discovered by name", async () => {
  const f = fakeNyra();
  try {
    const p = createNyra(env);
    const v = await p.verify("electricity", "ikedc", "45123345678", "postpaid");
    assertEquals(v, { status: "verified", customer: { name: "ADEBAYO OLU", address: undefined, detail: undefined } });
    assertEquals(f.calls.find((x) => x.key.includes("validate")).body, { package_id: "ike-post", meter_number: "45123345678" });
    const r = await p.pay({ service: "electricity", provider: "ikedc", biller_code: "45123345678", amount: 5000, meter_type: "prepaid" }, "K2");
    assertEquals(f.calls.find((x) => x.key.includes("electricity/pay")).body, { meter_number: "45123345678", package_id: "ike-pre", amount: 5000 });
    assertEquals([r.state, r.providerTxnId], ["pending", "NYR-EL-1"], "token pending → keeps Nyra's reference");
    const q = await p.requery("K2", "NYR-EL-1");
    assertEquals([q.state, q.token], ["delivered", "1111 2222 3333"]);
  } finally { f.restore(); }
});

Deno.test("cable: bouquets with prices; pay with package", async () => {
  const f = fakeNyra();
  try {
    const p = createNyra(env);
    const v = await p.variations("cable", "gotv");
    assertEquals(v.map((x) => [x.code, x.price]), [["gotv-jolli", 5800], ["gotv-max", 8500]]);
    assertEquals((await p.verify("cable", "gotv", "7023456789")).customer?.name, "CHIOMA N");
    await p.pay({ service: "cable", provider: "gotv", biller_code: "7023456789", amount: 5800, variation_code: "gotv-jolli" }, "K3");
    assertEquals(f.calls.at(-1).body, { smart_card_number: "7023456789", package_id: "gotv-jolli", amount: 5800 });
  } finally { f.restore(); }
});

Deno.test("unknown DisCo → error, not a wrong purchase", async () => {
  const f = fakeNyra();
  try {
    const r = await createNyra(env).pay({ service: "electricity", provider: "yedc", biller_code: "45123345678", amount: 2000, meter_type: "prepaid" }, "K4");
    assertEquals(r.state, "failed");
    assert(!f.calls.some((x) => x.key.includes("electricity/pay")), "nothing was bought");
  } finally { f.restore(); }
});

Deno.test("interpretation: refusals fail; outages and timeouts stay pending", () => {
  assertEquals(interpretNyra({ status: 400, body: { success: false, message: "Invalid phone" } }).state, "failed");
  assertEquals(interpretNyra({ status: 402, body: { success: false, message: "Insufficient float" } }).state, "failed");
  assertEquals(interpretNyra({ status: 500, body: { success: false } }).state, "pending");
  assertEquals(interpretNyra({ status: 429, body: {} }).state, "pending");
  assertEquals(interpretNyra(null).state, "pending");
  assertEquals(interpretNyra({ status: 200, body: { success: true, data: { status: "failed" } } }).state, "failed");
  assertEquals(interpretNyra({ status: 200, body: { success: true, data: { status: "processing" } } }).state, "pending");
});

Deno.test("timeout → pending; recheck re-sends the SAME idempotency key and gets Nyra's reference", async () => {
  let n = 0;
  const f = fakeNyra({ "POST /business/vas/airtime/purchase": () => (++n === 1 ? null
    : { status: 200, body: { success: true, data: { reference: "NYR-AIR-9", amount: 500, status: "delivered" } } }) });
  try {
    const p = createNyra(env);
    const row = { service: "airtime" as const, provider: "mtn", biller_code: "08031234567", amount: 500 };
    const r = await p.pay(row, "KTN5");
    assertEquals([r.state, r.providerTxnId], ["pending", null]);
    const q = await p.requery("KTN5", null, row);
    const sends = f.calls.filter((c) => c.key.includes("airtime/purchase"));
    assertEquals(sends.map((c) => c.headers["Idempotency-Key"]), ["KTN5", "KTN5"], "same key both times");
    assertEquals([q.state, q.providerTxnId], ["delivered", "NYR-AIR-9"]);
    const none = await p.requery("", null, null);
    assertEquals(none.state, "pending", "no key and no reference → never a blind re-buy");
  } finally { f.restore(); }
});

Deno.test("webhook signature: HMAC-SHA256 hex of the raw body", async () => {
  const raw = JSON.stringify({ event: "vas.payment.failed", data: { reference: "NYR-EL-1" } });
  const sig = await nyraSignature("whsec_test", raw);
  assertEquals(sig.length, 64);
  assert(timingSafeEqualHex(sig, await nyraSignature("whsec_test", raw)));
  assert(!timingSafeEqualHex(sig, await nyraSignature("whsec_other", raw)), "wrong secret rejected");
  assert(!timingSafeEqualHex(sig, await nyraSignature("whsec_test", raw + " ")), "tampered body rejected");
});
