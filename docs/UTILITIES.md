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

Provider-neutral, with **VTpass** as the first adapter. Nothing below is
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
| Provider adapter (VTpass) | `supabase/functions/_shared/bills.ts` |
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

### Going live — in this order

1. **Provider account:** open a VTpass business account; test in the sandbox
   (https://sandbox.vtpass.com). Confirm the DisCo serviceIDs in
   `bills.ts` (`GET /services?identifier=electricity-bill`).
2. **Apply the migration** (adds tables only; orders untouched):
   `supabase db push` (or run the file in the SQL editor).
3. **Deploy functions:**
   `supabase functions deploy utilities-catalogue utilities-verify utilities-purchase utilities-callback utilities-requery utilities-admin paystack-webhook`
4. **Secrets** (sandbox first):
   `supabase secrets set VTPASS_BASE_URL=https://sandbox.vtpass.com/api/ VTPASS_API_KEY=… VTPASS_PUBLIC_KEY=PK_… VTPASS_SECRET_KEY=SK_… UTILITIES_REQUERY_SECRET=<random 32+ chars>`
   and the same requery secret in Vault:
   `select vault.create_secret('<same value>', 'utilities_requery_secret');`
5. **VTpass dashboard:** callback URL
   `https://opnddlqzdetysqozafko.supabase.co/functions/v1/utilities-callback`.
6. **Paystack:** refund webhooks use the existing webhook URL (no change).
7. **Front end:** set `utilities.backend = true` in `js/config/app.js`, merge to
   `main` and deploy.
8. **Owner:** Admin → Utilities → Settings → check fees → **Go live**. Make a
   small real purchase of each type; then switch `VTPASS_BASE_URL` to
   `https://vtpass.com/api/` with the live keys and fund the VTpass wallet.

The preview site never takes real payments (read-only guard), even when live.

### Known follow-ups
- Airtime to cash is switched off (`OFF` in `js/utilities/flows.js`); it has
  no backend yet (needs a provider that accepts airtime transfers + bank payouts).
- Cable TV purchases use VTpass "change bouquet" mode; plain renewals
  (renewal amount from verification) can be added later.
- `email-send` has 3 pre-existing type errors with the newer supabase-js typings.
