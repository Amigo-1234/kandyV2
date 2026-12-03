// deno test supabase/functions/_shared/bills_test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { createVtpass, describePlan, interpretVtpass, vtpassRequestId } from "./bills.ts";
import { utilitySettlementNaira } from "./paystack.ts";
import { deliver, recheck, localPhone, safeCallback } from "./utilities.ts";

/* ---- request_id ------------------------------------------------------------ */
Deno.test("request_id: Lagos time YYYYMMDDHHmm + suffix", () => {
  const id = vtpassRequestId(new Date("2026-12-01T23:30:00Z"));   // 00:30 next day in Lagos
  assertMatch(id, /^202612020030KT[a-z0-9]{8}$/);
  assert(vtpassRequestId() !== vtpassRequestId(), "unique");
});

/* ---- interpreting responses ------------------------------------------------ */
Deno.test("000 + delivered → delivered with token", () => {
  const r = interpretVtpass({ code: "000", content: { transactions: { status: "delivered", total_amount: 4925, commission: 75, transactionId: "16XX" } },
    response_description: "TRANSACTION SUCCESSFUL", purchased_code: "Token : 2636 2054 4059 8275 7802", units: "79.9 kWh" });
  assertEquals([r.state, r.token, r.units, r.cost, r.commission, r.providerTxnId],
    ["delivered", "2636 2054 4059 8275 7802", "79.9 kWh", 4925, 75, "16XX"]);
});
Deno.test("000 + initiated/pending → pending; reversed → failed", () => {
  assertEquals(interpretVtpass({ code: "000", content: { transactions: { status: "initiated" } } }).state, "pending");
  assertEquals(interpretVtpass({ code: "000", content: { transactions: { status: "pending" } } }).state, "pending");
  assertEquals(interpretVtpass({ code: "000", content: { transactions: { status: "reversed" } } }).state, "failed");
});
Deno.test("definite failures, processing codes, and the unknown", () => {
  for (const c of ["016", "040", "091", "018", "010", "087"]) assertEquals(interpretVtpass({ code: c }).state, "failed", c);
  for (const c of ["099", "089", "014", "044", "083"]) assertEquals(interpretVtpass({ code: c }).state, "pending", c);
  assertEquals(interpretVtpass({ code: "777" }).state, "pending", "unknown code is never a delivery or a failure");
  assertEquals(interpretVtpass(null).state, "pending", "timeout / no body → pending");
});

/* ---- plan names -------------------------------------------------------------- */
Deno.test("describePlan buckets plans for the daily/weekly/monthly tabs", () => {
  assertEquals(describePlan("MTN Data 1GB - 1 Day").category, "daily");
  assertEquals(describePlan("Airtel 3GB 7 Days").category, "weekly");
  assertEquals(describePlan("Glo 10GB 30 Days").category, "monthly");
  assertEquals(describePlan("DStv Compact").category, "monthly");
  assertEquals(describePlan("MTN 1.5GB Weekly").volume, "1.5GB");
});

/* ---- request payloads (fake fetch) ------------------------------------------- */
function withFakeFetch(reply: unknown, fn: (calls: any[]) => Promise<void>) {
  const calls: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init: any) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(init.body) : null });
    return Promise.resolve(new Response(JSON.stringify(reply)));
  }) as typeof fetch;
  return fn(calls).finally(() => { globalThis.fetch = real; });
}
const env = (k: string) => ({ VTPASS_API_KEY: "ak", VTPASS_PUBLIC_KEY: "PK_x", VTPASS_SECRET_KEY: "SK_x" } as Record<string, string>)[k];

Deno.test("sandbox by default; POST uses api-key + secret-key", () =>
  withFakeFetch({ code: "000", content: { transactions: { status: "delivered" } } }, async (calls) => {
    const p = createVtpass(env);
    await p.pay({ service: "airtime", provider: "9mobile", biller_code: "08091234567", amount: 500 }, "202612011200KTabc");
    assertEquals(calls[0].url, "https://sandbox.vtpass.com/api/pay");
    assertEquals(calls[0].headers["secret-key"], "SK_x");
    assertEquals(calls[0].body, { request_id: "202612011200KTabc", serviceID: "etisalat", amount: 500, phone: "08091234567" });
  }));

Deno.test("electricity / cable payloads", () =>
  withFakeFetch({ code: "099" }, async (calls) => {
    const p = createVtpass(env);
    const r = await p.pay({ service: "electricity", provider: "bedc", biller_code: "45123345678", amount: 5000,
      meter_type: "prepaid", contact_phone: "08031234567" }, "202612011200KTe");
    assertEquals(r.state, "pending");
    assertEquals(calls[0].body, { request_id: "202612011200KTe", serviceID: "benin-electric", amount: 5000,
      phone: "08031234567", billersCode: "45123345678", variation_code: "prepaid" });
    await p.pay({ service: "cable", provider: "gotv", biller_code: "7023456789", amount: 5800,
      variation_code: "gotv-jolli", contact_phone: "08031234567" }, "202612011200KTc");
    assertEquals(calls[1].body.subscription_type, "change");
    assertEquals(calls[1].body.variation_code, "gotv-jolli");
  }));

Deno.test("variations: price comes from the provider, rounded up to naira", () =>
  withFakeFetch({ content: { variations: [{ variation_code: "mtn-1gb", name: "MTN 1GB - 7 Days", variation_amount: "499.50" }] } },
    async (calls) => {
      const v = await createVtpass(env).variations("data", "mtn");
      assertEquals(calls[0].method, "GET");
      assertEquals(calls[0].headers["public-key"], "PK_x");
      assertEquals(v[0].price, 500);
      assertEquals(v[0].category, "weekly");
    }));

/* ---- Paystack settlement amount ------------------------------------------------ */
Deno.test("utility settlement: requested_amount only when the extra is Paystack's fee", () => {
  const base = { event: "charge.success", data: { status: "success", currency: "NGN", reference: "KTU-ABCDEF0123456789AB",
    metadata: { purpose: "utility_purchase", user_id: "u1" }, amount: 515000, requested_amount: 510000, fees: 5000 } };
  assertEquals(utilitySettlementNaira(base), { amount: 5100, basis: "requested" });
  assertEquals(utilitySettlementNaira({ ...base, data: { ...base.data, fees: 100 } }).basis, "charged", "extra beyond fees");
  assertEquals(utilitySettlementNaira({ ...base, data: { ...base.data, metadata: { purpose: "x", user_id: "u1" } } }).basis, "charged");
});

/* ---- delivery flow with a fake database ---------------------------------------- */
function fakeDb(claimRow: any, gateway = "paystack") {
  const calls: { fn: string; args: any }[] = [];
  let claimed = false;
  return {
    calls,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { gateway }, error: null }) }) }) }),
    rpc(fn: string, args: any) {
      calls.push({ fn, args });
      if (fn === "utility_claim") {
        const data = claimed ? null : claimRow;   // second claim → null, like the real UPDATE … WHERE status='paid'
        claimed = true;
        return Promise.resolve({ data, error: null });
      }
      if (fn === "utility_record") return Promise.resolve({ data: { status: args.p_status, refund: args.p_status === "failed", changed: true }, error: null });
      if (fn === "utility_refund_update") return Promise.resolve({ data: { status: args.p_state, changed: true }, error: null });
      if (fn === "utility_wallet_refund") return Promise.resolve({ data: { status: "refunded", changed: true }, error: null });
      return Promise.resolve({ data: null, error: null });
    },
  } as any;
}
function fakeProvider(result: any) {
  const paid: any[] = [];
  return {
    paid,
    p: {
      name: "fake", configured: () => true, supports: () => true, newRequestId: () => "202612011200KTfake",
      variations: async () => [], verify: async () => ({ status: "verified" as const }),
      pay: async (row: any, id: string) => { paid.push({ row, id }); return result; },
      requery: async () => result, balance: async () => 0,
    },
  };
}
const ROW = { reference: "KTU-ABCDEF0123456789AB", service: "airtime", provider: "mtn", biller_code: "08031234567", amount: 1000 };

Deno.test("deliver: claims once, pays once, records delivery", async () => {
  const db = fakeDb(ROW);
  const { p, paid } = fakeProvider({ state: "delivered", code: "000", message: "", raw: {} });
  await deliver(db, p, ROW.reference);
  await deliver(db, p, ROW.reference);   // a racing second caller
  assertEquals(paid.length, 1, "provider paid exactly once");
  assertEquals(db.calls.filter((c: any) => c.fn === "utility_record").map((c: any) => c.args.p_status), ["delivered"]);
});

Deno.test("deliver: definite failure → refund; pending → no refund", async () => {
  const savedEnv = Deno.env.get("PAYSTACK_SECRET_KEY");
  Deno.env.set("PAYSTACK_SECRET_KEY", "sk_test_x");
  const real = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify({ status: true, message: "Refund has been queued" })))) as typeof fetch;
  try {
    const db1 = fakeDb(ROW);
    await deliver(db1, fakeProvider({ state: "failed", code: "016", message: "FAILED", raw: {} }).p, ROW.reference);
    assertEquals(db1.calls.find((c: any) => c.fn === "utility_refund_update")?.args.p_state, "refund_pending");

    const db2 = fakeDb(ROW);
    await deliver(db2, fakeProvider({ state: "pending", code: "099", message: "", raw: {} }).p, ROW.reference);
    assertEquals(db2.calls.some((c: any) => c.fn === "utility_refund_update"), false, "pending is never refunded");
  } finally {
    globalThis.fetch = real;
    if (savedEnv) Deno.env.set("PAYSTACK_SECRET_KEY", savedEnv); else Deno.env.delete("PAYSTACK_SECRET_KEY");
  }
});

Deno.test("deliver: failed wallet purchase is refunded to the wallet, never via Paystack", async () => {
  const real = globalThis.fetch;
  let paystackCalled = false;
  globalThis.fetch = (() => { paystackCalled = true; return Promise.resolve(new Response("{}")); }) as typeof fetch;
  try {
    const db = fakeDb(ROW, "wallet");
    await deliver(db, fakeProvider({ state: "failed", code: "016", message: "FAILED", raw: {} }).p, ROW.reference);
    assertEquals(db.calls.find((c: any) => c.fn === "utility_wallet_refund")?.args.p_reference, ROW.reference);
    assertEquals(db.calls.some((c: any) => c.fn === "utility_refund_update"), false);
    assertEquals(paystackCalled, false, "Paystack refund API not called");
  } finally {
    globalThis.fetch = real;
  }
});

Deno.test("recheck: still pending only touches the row", async () => {
  const db = fakeDb(ROW);
  await recheck(db, fakeProvider({ state: "pending", code: "099", message: "", raw: {} }).p,
    { reference: ROW.reference, status: "pending", provider_request_id: "202612011200KTx" });
  assertEquals(db.calls.map((c: any) => c.fn), ["utility_touch"]);
});

/* ---- small helpers ---------------------------------------------------------------- */
Deno.test("phone normalising and callback allowlist", () => {
  assertEquals(localPhone("+234 803 123 4567"), "08031234567");
  assertEquals(localPhone("12345"), "");
  assertEquals(safeCallback("https://kandystreats.com.ng/pages/utilities.html#x"), "https://kandystreats.com.ng/pages/utilities.html#x");
  assertEquals(safeCallback("https://evil.example/steal"), undefined);
});
