import { assertEquals } from "jsr:@std/assert@1";
import { nyraCollect } from "./nyra-collect.ts";

const env = (k: string) => ({ NYRA_CLIENT_ID: "cid", NYRA_SECRET_KEY: " live_sk_x \n" } as Record<string, string>)[k];

function withFetch(reply: (url: string, init: RequestInit) => Response, fn: (seen: any[]) => Promise<void>) {
  const real = globalThis.fetch; const seen: any[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => { seen.push({ url, init }); return Promise.resolve(reply(url, init)); }) as typeof fetch;
  return fn(seen).finally(() => { globalThis.fetch = real; });
}

Deno.test("static account: sends reference + customer, no BVN, idempotent key", () =>
  withFetch(() => new Response(JSON.stringify({ success: true, data: { id: "va_1", account_number: "9012345678", account_name: "KANDYS / Ada", bank_name: "Polaris Bank" } }), { status: 201 }),
    async (seen) => {
      const r = await nyraCollect(env).createStaticAccount({ externalRef: "KTUWABCDEF0123456789ABCD", name: "Ada", email: "a@x.ng", phone: "+2348031234567" });
      assertEquals(r, { ok: true, id: "va_1", number: "9012345678", name: "KANDYS / Ada", bank: "Polaris Bank" });
      const body = JSON.parse(seen[0].init.body);
      assertEquals(body.external_reference, "KTUWABCDEF0123456789ABCD");
      assertEquals("bvn" in body.meta || "nin" in body.meta, false);
      assertEquals(seen[0].init.headers["Idempotency-Key"], "KTUWABCDEF0123456789ABCD");
      assertEquals(seen[0].init.headers.Authorization, "Bearer live_sk_x");
    }));

Deno.test("static account: Nyra refusal is reported, not thrown", () =>
  withFetch(() => new Response(JSON.stringify({ success: false, message: "Provide customer_name and bvn or nin" }), { status: 400 }),
    async () => {
      const r = await nyraCollect(env).createStaticAccount({ externalRef: "KTUWABCDEF0123456789ABCD", name: "Ada" });
      assertEquals(r.ok, false);
      if (!r.ok) assertEquals(r.message, "Provide customer_name and bvn or nin");
    }));

Deno.test("pay-in status: parsed; Nyra down → null", async () => {
  await withFetch(() => new Response(JSON.stringify({ data: { amount_paid: 10000, status: "successful", external_reference: "KTUW1" } })),
    async () => assertEquals(await nyraCollect(env).staticStatus("sess_1"), { found: true, status: "successful", amount: 10000, externalRef: "KTUW1" }));
  await withFetch(() => new Response("oops", { status: 503 }),
    async () => assertEquals(await nyraCollect(env).staticStatus("sess_1"), null));
});

Deno.test("one-time account: exact amount + expiry, no BVN", () =>
  withFetch(() => new Response(JSON.stringify({ success: true, data: { id: "dva_1", account_number: "9876543210", account_name: "KANDYS/PAYMENT", bank_name: "Polaris Bank", amount: 1000, expiry_date: "2026-12-03T15:00:00.000Z" } }), { status: 201 }),
    async (seen) => {
      const r = await nyraCollect(env).createDynamicAccount({ externalRef: "KTUF0123456789ABCDEF01", amount: 1000, expiresIn: 1800, name: "Ada" });
      assertEquals(r, { ok: true, id: "dva_1", number: "9876543210", name: "KANDYS/PAYMENT", bank: "Polaris Bank", expiresAt: "2026-12-03T15:00:00.000Z" });
      assertEquals(seen[0].url.endsWith("/business/wallets/single-use-virtual-accounts"), true);
      const body = JSON.parse(seen[0].init.body);
      assertEquals([body.amount, body.expiresIn, body.external_reference], [1000, 1800, "KTUF0123456789ABCDEF01"]);
      assertEquals("bvn" in body.meta, false);
    }));
