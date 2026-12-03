# Utilities — Phase 1 (front end only)

Airtime to cash, airtime, data, electricity, cable TV and internet screens at
`pages/utilities.html`. **No payments, provider calls or database writes exist
yet.** Every purchase ends on an honest "Payments aren't live yet" status.

## Files

| File | Role |
| --- | --- |
| `pages/utilities.html` | Page shell (same chrome and script order as every page) |
| `css/utilities.css` | All Utilities styles; tokens only, so light/dark both work |
| `js/lib/utilities.js` | Pure rules: phone normalising, network guess, amount and account checks |
| `js/data/utilities-demo.js` | **Demonstration catalogue.** Every plan/package has `demo: true` and shows a "Sample" tag |
| `js/utilities/service.js` | Service layer. UI talks only to `KT.utilities.service`; adapters behind it |
| `js/utilities/components.js` | Reusable renderers: section types, sheet, status view, history rows |
| `js/utilities/flows.js` | Each service as configuration (sections + amount/summary/request) |
| `js/pages/utilities.js` | Controller: dashboard, hash routing, form, review, payment sheet, status |
| `tests/utilities.cjs` | `node tests/utilities.cjs` — rules, catalogue integrity, Phase 1 guarantees |

Routes: `#` dashboard · `#airtime` · `#airtime/review` · `#airtime/done` (same for
`data`, `electricity`, `cable`, `internet`). Reloading on review/done returns to
the form.

Existing files touched: `js/components/navbar.js` (tab bar), `js/core/kt.js`
(icons), `js/services/auth.js` (`?next=utilities` added to the return-route
allowlist), `README.md`.

## Airtime to cash — currently switched OFF

Paused at management's request (2026-12-02): `OFF = { airtimeCash: true }`
in `js/utilities/flows.js`. It is hidden everywhere (tile, banner, history
filter, `#airtimeCash` route). Set it to `false` to bring it back; the flow,
sample data and bank logos are all kept.

When on, it is the first service on the dashboard (management request). The customer picks a
network (sample payout rate shown per network), the sending number, the
airtime amount (live "You'll receive" estimate), their airtime **share PIN**
(masked, never shown in summaries, cleared when the flow ends) and a bank
account for the payout (bank picker + 10-digit account number with an
account-name verification preview). **No wallet** — cash goes to the bank.
Phase 2: the provider transfers the airtime with the PIN, then the payout is
sent by bank transfer; the PIN must go only to the provider over TLS and
must never be logged or stored.

## Phase 1 guarantees (enforced in the service, not the UI)

- `purchase()` always rejects with `PAYMENTS_UNAVAILABLE`.
- `verifyCustomer()` answers `{ status: "unavailable" }`; no names are shown.
- `history()` returns `[]`. It must never be seeded with sample rows.

## Phase 2 — backend (built, not yet switched on)

Provider-neutral. **Nyra Wallet** is the provider in use (`BILLS_PROVIDER`
defaults to `nyra`); a VTpass adapter is also included. Nothing below is
active until the steps in "Going live" are done.

```
Browser ─► utilities-purchase ─► utility_open()            awaiting_payment   (server prices it)
        ─► Paystack checkout
Paystack ─► paystack-webhook  ─► settle_utility_payment()  paid               (signed; exact total)
                              ─► utility_claim()           processing         (exactly once)
                              ─► VTpass /pay ─► utility_record() delivered | pending | failed
pg_cron  ─► utilities-requery  ─► requery pending, deliver stuck paid, refund failed (every 5 min)
VTpass   ─► utilities-callback ─► requery (callbacks are unsigned, never trusted directly)
failed after payment ─► Paystack refund ─► refund_pending ─► (refund.processed) refunded
```

| Piece | File |
| --- | --- |
| Database (tables, RPCs, grants, cron) | `supabase/migrations/20261202000088_utilities.sql` |
| Provider adapters | `_shared/nyra.ts` (in use), `_shared/bills.ts` (interface + VTpass), `_shared/providers.ts` (selection) |
| Nyra signed webhook | `utilities-nyra-webhook` (X-Nyra-Signature HMAC-SHA256) |
| Delivery / recheck / refund | `supabase/functions/_shared/utilities.ts` |
| Edge Functions | `utilities-catalogue`, `-verify`, `-purchase`, `-callback`, `-requery`, `-admin`; `paystack-webhook` (utility + refund branches) |
| Customer data access | `js/services/utilities.js`; live adapter in `js/utilities/service.js` |
| Admin → Utilities | `js/admin/utilities.js`, `js/services/admin-utilities.js`, `css/admin-utilities.css` |
| Tests | `tests/utilities-db.cjs` (PGlite), `supabase/functions/_shared/bills_test.ts` (Deno), `tests/utilities.cjs` |

**Money rules (enforced in the database):** the browser never sends a price
(plans are priced from the provider's catalogue on the server; airtime and
electricity amounts are bounded per service); a purchase is delivered only
after Paystack's signed webhook confirms the exact total; `utility_claim`
makes double delivery impossible; a delivered purchase can never be
refunded; customers read only their own purchases; the browser cannot call
any write function. Fees per service (default ₦0 airtime/data, ₦100
electricity/TV/internet) and on/off switches are in Admin → Utilities;
**only the owner can switch Utilities live**.

### Going live — in this order (Nyra Wallet)

1. **Nyra account:** KYB approved; ask Nyra to **enable VAS cashback**; fund
   the business float (every purchase is paid from it). Ask Nyra whether VAS
   purchases honour `Idempotency-Key` and which field carries the electricity
   token (see open questions in `_shared/nyra.ts`).
2. **New credentials:** Nyra → Settings → Developer → create a NEW secret
   (any secret ever shared in chat must be deleted first). The Client ID is
   not secret.
3. **Apply the migration** (adds Utilities tables only):
   `supabase db push` (or run the file in the SQL editor).
4. **Deploy functions:**
   `supabase functions deploy utilities-catalogue utilities-verify utilities-purchase utilities-requery utilities-admin utilities-nyra-webhook paystack-webhook`
5. **Secrets** — entered directly in Supabase → Edge Functions → Secrets
   (never through chat): `NYRA_CLIENT_ID`, `NYRA_SECRET_KEY`,
   `NYRA_WEBHOOK_SECRET` (shown when the webhook is created in step 6),
   `UTILITIES_REQUERY_SECRET` (random 32+ chars), and the same requery value
   in Vault: `select vault.create_secret('<same value>', 'utilities_requery_secret');`
6. **Nyra → Webhooks:** add
   `https://opnddlqzdetysqozafko.supabase.co/functions/v1/utilities-nyra-webhook`,
   subscribed to `vas.electricity.completed` and `vas.payment.failed`.
7. **Front end:** set `utilities.backend = true` in `js/config/app.js`, merge to
   `main`, deploy.
8. **Test with small real purchases** (Nyra has no sandbox): ₦100 airtime,
   a small data plan, ₦1,000 electricity, the cheapest TV bouquet. Check each
   in Admin → Utilities and in the Nyra dashboard.
9. **Owner:** Admin → Utilities → Settings → check fees → **Go live**.

Internet (Spectranet/Smile) is switched off: Nyra's API doesn't offer it.

### Known follow-ups
- Airtime to cash is switched off (`OFF` in `js/utilities/flows.js`); it has
  no backend yet (needs a provider that accepts airtime transfers + bank payouts).
- Cable TV purchases use VTpass "change bouquet" mode; plain renewals
  (renewal amount from verification) can be added later.
- `email-send` has 3 pre-existing type errors with the newer supabase-js typings.

## Utility wallet (Dec 2026)

Utilities are paid **only** from the customer's Utility wallet. Paystack is no
longer used for utilities (it stays for food and for Kandy's wallet top-ups).

| Money in | How | Fee |
|---|---|---|
| Bank transfer | Customer's own Nyra account number (static collection account, created once from *Add money*; no BVN) | Nyra's one-time account fee, paid by Kandy's. Any per-credit Nyra fee is deducted: the wallet is credited with `amount_settled`. |
| From Kandy's wallet | `transfer_to_utility_wallet()` | ₦50 taken from the amount moved (`utility_config.transfer_fee`), minimum ₦100 (`transfer_min`) |

Money out: `utility_pay_from_wallet()` debits the wallet and marks the purchase
paid in one transaction; a failed purchase is refunded to the Utility wallet by
`utility_wallet_refund()` (exactly once).

**Float rule:** the Nyra float must always cover *Held by customers* (Admin →
Utilities → Overview). Bank transfers land in the float directly. Money moved
from Kandy's wallet does **not**: that money is in the bank (Paystack
settlement), so top up the Nyra float to match.

**Nyra webhook:** subscribe `managed_wallet.temporary_account_funded` on the
same endpoint (`utilities-nyra-webhook`). Each pay-in is credited once per Nyra
`sessionId` and double-checked against Nyra's status endpoint.

Deploy order: migration `20261203000089_utility_wallet_payments.sql` first, then
`supabase functions deploy utilities-wallet utilities-purchase utilities-admin utilities-requery utilities-nyra-webhook paystack-webhook`.
