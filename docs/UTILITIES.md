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

## Phase 2 — recommended integration

```
Browser ──► KT.utilities.service ──► liveAdapter
                                       │  supabase.functions.invoke(...)
                                       ▼
                     Edge Functions (secrets live here only)
          utilities-catalogue · utilities-verify · utilities-purchase
          utilities-webhook (provider) · paystack-webhook (existing)
                                       │
                                       ▼
                 utility_transactions table (RLS: owner read-only)
```

1. **Provider aggregator** (VTpass, Baxi, Flutterwave Bills or similar) called
   only from Edge Functions. Keys never reach the browser.
2. **`utilities-catalogue`** returns the same shape as `js/data/utilities-demo.js`
   (cache it server-side for a few minutes). Drop the demo script tag.
3. **`utilities-verify`** calls the provider's meter/smartcard lookup and returns
   `{ status: "verified", customer: { name, address } }` — the UI already renders it.
   Require a successful verify before review for electricity and cable.
4. **`utilities-purchase`**: re-price from the catalogue server-side (never trust
   the client amount), insert a `pending` row keyed by `clientRef` (idempotency),
   start Paystack using the existing hosted-checkout pattern, return the URL.
5. **Fulfil only from the Paystack webhook**: on `charge.success`, call the
   provider, move the row to `successful`/`failed`, store the electricity token,
   and refund or flag on provider failure (`reversed`). Re-query the provider for
   stuck `processing` rows on a schedule.
6. Implement `liveAdapter` in `js/utilities/service.js`, then
   `KT.utilities.service = createService(liveAdapter)`. Status screens and history
   rows already use the `STATUSES` vocabulary (`pending`, `processing`,
   `successful`, `failed`, `reversed`).
7. Needs a new migration (table, RLS, notifications hook) — deliberately not
   added in Phase 1.
