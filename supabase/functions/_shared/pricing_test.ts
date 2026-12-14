// deno test supabase/functions/_shared/pricing_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { forAdmin, priced } from "./pricing.ts";

function fakeDb(rows: unknown[]) {
  const chain = { select: () => chain, eq: () => chain, then: (r: (v: unknown) => void) => r({ data: rows, error: null }) };
  // deno-lint-ignore no-explicit-any
  return { from: () => chain } as any;
}
const list = [
  { code: "1", name: "500MB", price: 220 },
  { code: "2", name: "1GB", price: 455 },
  { code: "3", name: "2GB", price: 900 },
];

Deno.test("owner price applied, hidden plans dropped, cost kept, unpriced sells at cost", async () => {
  const db = fakeDb([{ plan_code: "1", sell_price: 300, enabled: true }, { plan_code: "3", sell_price: null, enabled: false }]);
  const out = await priced(db, "data", "mtn-a", list);
  assertEquals(out.map((v) => [v.code, v.price, v.cost]), [["1", 300, 220], ["2", 455, 455]]);
});

Deno.test("admin sees every plan with cost, price and visibility", async () => {
  const db = fakeDb([{ plan_code: "3", sell_price: null, enabled: false }]);
  const out = await forAdmin(db, "data", "mtn-b", list);
  assertEquals(out.map((v) => [v.code, v.cost, v.sellPrice, v.enabled]), [["1", 220, null, true], ["2", 455, null, true], ["3", 900, null, false]]);
});
