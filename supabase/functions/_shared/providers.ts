/* ==========================================================================
   Which bills provider the utilities functions use.
   --------------------------------------------------------------------------
   BILLS_PROVIDER = "nyra" (default) | "vtpass". Both implement the same
   BillsProvider interface, so nothing else changes when this does.
   ========================================================================== */
import { BillsProvider, createVtpass } from "./bills.ts";
import { createNyra } from "./nyra.ts";

export function createProvider(env: (k: string) => string | undefined = (k) => Deno.env.get(k)): BillsProvider {
  return (env("BILLS_PROVIDER") || "nyra").toLowerCase() === "vtpass" ? createVtpass(env) : createNyra(env);
}
