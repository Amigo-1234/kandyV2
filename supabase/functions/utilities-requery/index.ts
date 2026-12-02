/* ==========================================================================
   utilities-requery — scheduled every 5 minutes by pg_cron (migration 0088)
   --------------------------------------------------------------------------
   - delivers paid purchases whose delivery never started,
   - re-asks the provider about processing/pending ones,
   - starts refunds for definite failures,
   - expires checkouts abandoned for 2 hours.
   Does nothing while utilities are not live.

   verify_jwt = false; authenticated by the x-utilities-secret header, which
   must equal the UTILITIES_REQUERY_SECRET function secret (the same value is
   stored in Vault as utilities_requery_secret for the cron job).
   ========================================================================== */
import { json } from "../_shared/paystack.ts";
import { timingSafeEqualHex } from "../_shared/paystack.ts";
import { createProvider } from "../_shared/providers.ts";
import { recheck, serviceClient } from "../_shared/utilities.ts";

const provider = createProvider();

Deno.serve(async (req) => {
  const secret = Deno.env.get("UTILITIES_REQUERY_SECRET") ?? "";
  const given = req.headers.get("x-utilities-secret") ?? "";
  if (!secret || !timingSafeEqualHex(secret, given)) return json({ error: "Forbidden" }, 403);

  const db = serviceClient();
  const { data: cfg } = await db.rpc("utility_public_settings");
  if (!cfg?.live || !provider.configured()) return json({ skipped: "not live" });

  const expired = (await db.rpc("utility_expire_stale")).data ?? 0;
  const { data: due, error } = await db.rpc("utility_due", { p_limit: 25 });
  if (error) return json({ error: error.message }, 500);

  const results: Record<string, number> = {};
  for (const row of due ?? []) {
    try {
      const out: any = await recheck(db, provider, row);
      const k = String(out?.status ?? "unknown");
      results[k] = (results[k] ?? 0) + 1;
    } catch (e) {
      console.error("requery failed", row.reference, (e as Error).message);
      results.error = (results.error ?? 0) + 1;
    }
  }
  return json({ checked: (due ?? []).length, expired, results });
});
