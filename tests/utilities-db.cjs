// Run: NODE_PATH=/path/to/node_modules node tests/utilities-db.cjs
// Loads migration 0088 UNCHANGED into an isolated PostgreSQL (PGlite) with
// minimal stand-ins for the objects it depends on, then plays every money
// path: open → pay → claim → deliver / fail → refund, plus the attacks that
// matter (wrong amount, replays, double delivery, refunding a delivery,
// reading someone else's purchase, a non-owner going live).
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const assert = require('node:assert/strict');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

(async () => {
  const db = new PGlite();
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;
  const one = async (sql, params = []) => (await q(sql, params))[0];
  const as = async (uid, role = 'customer') => {
    await q("select set_config('test.uid', $1, false), set_config('test.role', $2, false)", [uid || '', role]);
  };
  const rejects = async (sql, params, re, m) => {
    let err = null;
    try { await q(sql, params); } catch (e) { err = e; }
    ok(err && re.test(err.message), m + (err ? ' [' + err.message + ']' : ' [no error]'));
  };

  // ---- Stand-ins for what 0088 depends on --------------------------------
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table public.profiles (id uuid primary key, display_name text default '', phone text default '', role text default 'customer');
    create function public.is_admin()   returns boolean language sql as $$ select current_setting('test.role', true) in ('staff','supervisor','admin','owner') $$;
    create function public.is_manager() returns boolean language sql as $$ select current_setting('test.role', true) in ('admin','owner') $$;
    create function public.is_owner()   returns boolean language sql as $$ select current_setting('test.role', true) = 'owner' $$;
    create table public.notifications (user_id uuid, type text, title text, message text, related_id text);
    create function public.notify_user(p_user_id uuid, p_type text, p_title text, p_message text,
      p_related_id text default null, p_collapse boolean default false) returns uuid language sql as $$
      insert into public.notifications values (p_user_id, p_type, p_title, p_message, p_related_id); select null::uuid $$;
    create table public.admin_audit_log (id uuid primary key default gen_random_uuid(), actor_id uuid, actor_role text,
      action text, target_table text, target_id text, summary text, detail jsonb, created_at timestamptz default now());
  `);
  // Kandy's wallet, as it exists in production (columns and constraints).
  await db.exec(`
    create table public.wallets (user_id uuid primary key references profiles(id), currency text default 'NGN',
      balance integer not null default 0 check (balance >= 0), locked_balance integer not null default 0 check (locked_balance >= 0),
      available_balance integer generated always as (balance - locked_balance) stored,
      status text not null default 'active' check (status in ('active','frozen')),
      created_at timestamptz default now(), updated_at timestamptz default now());
    create table public.wallet_transactions (id uuid primary key default gen_random_uuid(), user_id uuid not null,
      type text not null check (type in ('credit','debit')),
      reason text not null constraint wallet_transactions_reason_check check (reason in ('funding','order_payment','refund','adjustment','reward')),
      amount integer not null check (amount > 0), balance_after integer not null check (balance_after >= 0),
      reference text unique, order_id uuid, description text not null default '', created_at timestamptz default now());
  `);
  await db.exec(fs.readFileSync('supabase/migrations/20261202000088_utilities.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261203000089_utility_wallet_payments.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261203000090_utility_wallet_funding_accounts.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261203000091_utility_funding_fee.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261204000092_utility_funding_margin.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261208000094_utility_overview_range.sql', 'utf8'));

  const ALICE = '00000000-0000-0000-0000-0000000000a1';
  const BOB = '00000000-0000-0000-0000-0000000000b2';
  const OWNER = '00000000-0000-0000-0000-0000000000c3';
  await q("insert into profiles (id, display_name, role) values ($1,'Alice','customer'),($2,'Bob','customer'),($3,'Owner','owner')", [ALICE, BOB, OWNER]);

  const open = (amount = 1000, service = 'airtime', provider = 'mtn', biller = '08031234567') =>
    one(`select public.utility_open($1,$2,$3,$4,$5) as r`, [ALICE, service, provider, biller, amount]).then(x => x.r);

  // ---- Defaults for Nyra ---------------------------------------------------
  eq((await one('select provider from utility_config')).provider, 'nyra', 'Nyra is the default provider');
  eq((await one("select enabled from utility_settings where service='internet'")).enabled, false, 'internet off (Nyra has no internet API)');
  await q("update utility_settings set enabled = true where service = 'internet'");   // re-enabled for the tests below

  // ---- Settings ----------------------------------------------------------
  const pub = (await one('select public.utility_public_settings() as s')).s;
  eq(pub.live, false, 'not live by default');
  eq(pub.services.electricity.fee, 100, 'electricity fee ₦100');
  eq(pub.services.airtime.fee, 0, 'airtime fee ₦0');

  await rejects('select public.utility_open($1,$2,$3,$4,$5)', [ALICE, 'airtime', 'mtn', '08031234567', 500],
    /not live/, 'refuses purchases while not live');

  // Going live: owner only
  await as(ALICE, 'admin');
  await rejects('select public.admin_utility_set_live(true)', [], /Only the owner/, 'admin cannot go live');
  await as(OWNER, 'owner');
  await q('select public.admin_utility_set_live(true)');
  ok((await one('select live from utility_config')).live === true, 'owner switched live');
  ok((await one("select count(*)::int c from admin_audit_log where action='utility_live'")).c === 1, 'go-live audited');

  // Fees: manager; validation
  await as(ALICE, 'staff');
  await rejects('select public.admin_utility_save($1,$2,$3)', ['cable', true, 150], /Not allowed/, 'staff cannot change fees');
  await as(OWNER, 'admin');
  await rejects('select public.admin_utility_save($1,$2,$3)', ['cable', true, 9000], /Fee must be/, 'fee upper bound');
  await q('select public.admin_utility_save($1,$2,$3)', ['cable', true, 150]);
  eq((await one("select fee from utility_settings where service='cable'")).fee, 150, 'fee saved');
  await q('select public.admin_utility_save($1,$2,$3)', ['internet', false, 100]);
  await rejects('select public.utility_open($1,$2,$3,$4,$5)', [ALICE, 'internet', 'smile', 'AB12345', 5000],
    /not available/, 'disabled service refused');

  // ---- Limits --------------------------------------------------------------
  await rejects('select public.utility_open($1,$2,$3,$4,$5)', [ALICE, 'airtime', 'mtn', '08031234567', 20],
    /between ₦50 and ₦50000/, 'below minimum refused');
  await rejects('select public.utility_open($1,$2,$3,$4,$5)', [ALICE, 'electricity', 'bedc', '45123345678', 600000],
    /between/, 'above maximum refused');

  // ---- Happy path: airtime ---------------------------------------------------
  const a = await open(1000);
  ok(/^KTU-[0-9A-F]{18}$/.test(a.reference), 'reference format');
  eq([a.amount, a.fee, a.total], [1000, 0, 1000], 'priced');

  // Wrong amount → mismatch, never delivered
  const m = await open(1000);
  let r = (await one('select public.settle_utility_payment($1,$2,$3,$4,$5) as r', [m.reference, 500, 'NGN', 'success', 'webhook'])).r;
  eq([r.status, r.deliver], ['mismatch', false], 'underpayment → mismatch');
  r = (await one('select public.settle_utility_payment($1,$2,$3,$4,$5) as r', [m.reference, 1000, 'NGN', 'success', 'webhook'])).r;
  eq(r.deliver, false, 'mismatch cannot be re-settled into delivery');

  r = (await one('select public.settle_utility_payment($1,$2,$3,$4,$5) as r', [a.reference, 1000, 'NGN', 'success', 'webhook'])).r;
  eq([r.status, r.deliver], ['paid', true], 'settled');
  r = (await one('select public.settle_utility_payment($1,$2,$3,$4,$5) as r', [a.reference, 1000, 'NGN', 'success', 'callback'])).r;
  eq(r.deliver, false, 'replayed webhook does not deliver twice');

  const c1 = (await one('select public.utility_claim($1,$2) as r', [a.reference, '202612021200AAAA'])).r;
  ok(c1 && c1.status === 'processing', 'claimed for delivery');
  const c2 = (await one('select public.utility_claim($1,$2) as r', [a.reference, '202612021200BBBB'])).r;
  eq(c2, null, 'second claim refused — no double delivery');

  r = (await one("select public.utility_record($1,'pending','provider') as r", [a.reference])).r;
  eq(r.status, 'pending', 'pending recorded');
  r = (await one("select public.utility_record($1,'delivered','requery',null,null,970,30,'VT123') as r", [a.reference])).r;
  eq([r.status, r.refund], ['delivered', false], 'delivered via requery');
  r = (await one("select public.utility_record($1,'failed','provider') as r", [a.reference])).r;
  eq([r.status, r.changed], ['delivered', false], 'late failure cannot undo a delivery');
  r = (await one("select public.utility_refund_update($1,'refunded','admin') as r", [a.reference])).r;
  eq(r.changed, false, 'a delivered purchase can never be refunded');
  ok((await q("select * from notifications where related_id=$1 and title like '%successful%'", [a.reference])).length === 1, 'customer notified once');

  // ---- Late token (Nyra vas.electricity.completed after "delivered") ----------
  const lt = await one(`select public.utility_open($1,'electricity','ikedc','45123345678',2000,null,null,'prepaid','08031234567') as r`, [ALICE]).then(x => x.r);
  await q('select public.settle_utility_payment($1,$2,$3,$4,$5)', [lt.reference, 2100, 'NGN', 'success', 'webhook']);
  await q('select public.utility_claim($1,$2)', [lt.reference, 'KTN1']);
  await q("select public.utility_record($1,'delivered','provider')", [lt.reference]);
  r = (await one("select public.utility_set_token($1,'1234-5678-9012','33 kWh') as r", [lt.reference])).r;
  eq(r.changed, true, 'late token filled in');
  r = (await one("select public.utility_set_token($1,'9999','1 kWh') as r", [lt.reference])).r;
  eq(r.changed, false, 'token cannot be overwritten');
  eq((await one('select token from utility_transactions where reference=$1', [lt.reference])).token, '1234-5678-9012', 'original token kept');
  r = (await one("select public.utility_set_token($1,'1111') as r", [m.reference])).r;
  eq(r.changed, false, 'token only on a delivered purchase');
  ok((await q("select * from notifications where related_id=$1 and title='Your electricity token'", [lt.reference])).length === 1, 'customer gets the token');

  // ---- Failure → refund: electricity -----------------------------------------
  const e = await one(`select public.utility_open($1,'electricity','bedc','45123345678',5000,null,null,'prepaid','08031234567','JOHN DOE') as r`, [ALICE]).then(x => x.r);
  eq(e.total, 5100, 'electricity total includes ₦100 fee');
  await q('select public.settle_utility_payment($1,$2,$3,$4,$5)', [e.reference, 5100, 'NGN', 'success', 'webhook']);
  await q('select public.utility_claim($1,$2)', [e.reference, '202612021201CCCC']);
  r = (await one("select public.utility_record($1,'failed','provider',null,null,null,null,null,'016 TRANSACTION FAILED') as r", [e.reference])).r;
  eq([r.status, r.refund], ['failed', true], 'failure after payment asks for refund');
  r = (await one("select public.utility_refund_update($1,'refund_pending','system') as r", [e.reference])).r;
  eq(r.status, 'refund_pending', 'refund started');
  r = (await one("select public.utility_refund_update($1,'refunded','paystack') as r", [e.reference])).r;
  eq(r.status, 'refunded', 'refund completed');
  r = (await one("select public.utility_refund_update($1,'refunded','paystack') as r", [e.reference])).r;
  eq(r.changed, false, 'refund is idempotent');

  // Payment failed at the gateway
  const pf = await open(200);
  r = (await one('select public.settle_utility_payment($1,$2,$3,$4,$5) as r', [pf.reference, 200, 'NGN', 'failed', 'webhook'])).r;
  eq([r.status, r.deliver], ['payment_failed', false], 'gateway failure recorded');

  // ---- Customer reads ------------------------------------------------------------
  await as(ALICE);
  const mine = (await one('select public.my_utility_transactions() as r')).r;
  ok(mine.length >= 3, 'customer sees own history');
  ok(mine.every(t => !('raw' in t) && !('cost' in t) && !('commission' in t)), 'no internal money fields exposed');
  eq(mine.find(t => t.id === a.reference).status, 'successful', 'customer-facing status');
  eq(mine.find(t => t.id === e.reference).status, 'reversed', 'refund shown as reversed');
  await as(BOB);
  eq((await one('select public.my_utility_transactions() as r')).r, [], 'Bob sees nothing of Alice');
  eq((await one('select public.my_utility_transaction($1) as r', [a.reference])).r, null, 'Bob cannot read Alice\'s purchase');

  // ---- Admin reads -----------------------------------------------------------------
  await as(BOB, 'customer');
  await rejects('select public.admin_utility_transactions()', [], /Not allowed/, 'customer cannot list all');
  await as(OWNER, 'staff');
  const list = (await one("select public.admin_utility_transactions('attention') as r")).r;
  ok(list.rows.some(x => x.reference === m.reference), 'mismatch appears under attention');
  const det = (await one('select public.admin_utility_transaction($1) as r', [a.reference])).r;
  eq(det.transaction.token, null, 'staff cannot see tokens');
  ok(det.events.length >= 5 && det.events.every(ev => !('raw' in ev.detail)), 'event trail without raw payloads');
  await rejects('select public.admin_utility_overview(null::timestamptz, null::timestamptz)', [], /Not allowed/, 'staff cannot see money overview');
  await as(OWNER, 'admin');
  const ov = (await one('select public.admin_utility_overview(null::timestamptz, null::timestamptz) as r')).r;
  eq([ov.delivered, Number(ov.sales), Number(ov.commission)], [2, 3000, 30], 'overview totals');

  // ---- Grants: the browser can't call any write function ---------------------------
  for (const fn of ['utility_open', 'settle_utility_payment', 'utility_claim', 'utility_record', 'utility_refund_update', 'utility_set_token', 'utility_due', 'utility_expire_stale', 'utility_requery_secret']) {
    const g = await one(`select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) a,
                                bool_or(has_function_privilege('anon', p.oid, 'execute')) b,
                                bool_or(has_function_privilege('service_role', p.oid, 'execute')) s
                           from pg_proc p where proname = $1`, [fn]);
    ok(!g.a && !g.b && g.s, fn + ': service_role only');
  }
  for (const t of ['utility_transactions', 'utility_events', 'utility_settings', 'utility_config']) {
    const g = await one(`select has_table_privilege('authenticated', $1, 'select') a, has_table_privilege('anon', $1, 'select') b`, ['public.' + t]);
    ok(!g.a && !g.b, t + ': no direct table access');
  }

  // ---- Utility wallet (0089) -----------------------------------------------------------
  await as(null, '');
  await q("insert into wallets (user_id, balance) values ($1, 3000), ($2, 5000)", [ALICE, BOB]);
  const kandy = async (u) => (await one('select balance from wallets where user_id = $1', [u])).balance;
  const util = async (u) => ((await one('select balance from utility_wallets where user_id = $1', [u])) || { balance: 0 }).balance;
  const payW = (u, ref) => one('select public.utility_pay_from_wallet($1,$2) as r', [u, ref]).then(x => x.r);
  const row = (ref) => one('select status, gateway, paid_at from utility_transactions where reference = $1', [ref]);
  const RQ1 = '11111111-1111-1111-1111-111111111111';

  // Move from Kandy's wallet: ₦50 fee comes out of the amount
  await as(ALICE, 'customer');
  await rejects('select public.transfer_to_utility_wallet(50, $1)', [RQ1], /between/, 'transfer: below minimum refused');
  let tr = (await one('select public.transfer_to_utility_wallet(1000, $1) as r', [RQ1])).r;
  eq([tr.status, tr.sent, tr.fee, tr.received], ['ok', 1000, 50, 950], 'transfer: ₦1,000 sent, ₦50 fee, ₦950 received');
  eq([await kandy(ALICE), await util(ALICE)], [2000, 950], 'transfer: balances moved');
  tr = (await one('select public.transfer_to_utility_wallet(1000, $1) as r', [RQ1])).r;
  eq([tr.status, await kandy(ALICE), await util(ALICE)], ['duplicate', 2000, 950], 'transfer: same request twice moves money once');
  tr = (await one("select public.transfer_to_utility_wallet(9000, gen_random_uuid()) as r")).r;
  eq([tr.status, await kandy(ALICE)], ['insufficient_funds', 2000], "transfer: can't move more than Kandy's wallet holds");
  ok((await one("select count(*)::int c from wallet_transactions where reason = 'utility_transfer'")).c === 1, "transfer: one Kandy's wallet debit");
  const uw = (await one('select public.my_utility_wallet() as r')).r;
  eq([uw.balance, uw.kandyBalance, uw.transferFee, uw.account], [950, 2000, 50, null], 'my_utility_wallet summary');
  ok(uw.recent.length === 1 && uw.recent[0].reason === 'kandy_transfer' && uw.recent[0].fee === 50, 'wallet history shows the transfer');
  await as(null, '');
  await q('update utility_config set live = false');
  await as(ALICE, 'customer');
  await rejects("select public.transfer_to_utility_wallet(500, gen_random_uuid())", [], /not live/, 'transfer: refused while not live');
  await as(null, '');
  await q('update utility_config set live = true');

  // Customer account number + bank funding from Nyra
  const acc = (await one('select public.utility_wallet_account($1) as r', [BOB])).r;
  ok(/^KTUW[0-9A-F]{20}$/.test(acc.externalRef), 'account: stable external reference');
  eq((await one('select public.utility_wallet_account($1) as r', [BOB])).r.externalRef, acc.externalRef, 'account: same reference every time');
  await q("select public.utility_wallet_set_account($1,'9012345678','KANDYS / Bob','Polaris Bank','va_1')", [BOB]);
  let f = (await one("select public.utility_wallet_fund($1,null,'sess_1',2000,2000,0,'{}'::jsonb) as r", [acc.externalRef])).r;
  eq([f.status, await util(BOB)], ['ok', 2000], 'funding: bank transfer credited');
  f = (await one("select public.utility_wallet_fund(null,'9012345678','sess_1',2000,2000,0,'{}'::jsonb) as r")).r;
  eq([f.status, await util(BOB)], ['duplicate', 2000], 'funding: webhook retry never credits twice');
  f = (await one("select public.utility_wallet_fund(null,'9012345678','sess_2',1000,980,20,'{}'::jsonb) as r")).r;
  eq(await util(BOB), 2980, 'funding: credits what reached the float (after any Nyra fee)');
  f = (await one("select public.utility_wallet_fund('KTUWUNKNOWN000000000000',null,'sess_3',500,500,0,'{}'::jsonb) as r")).r;
  eq(f.status, 'unknown_account', 'funding: unknown account ignored');
  ok((await one("select count(*)::int c from notifications where title = 'Utility wallet funded'")).c === 2, 'funding: customer notified');

  // One-time account numbers (0090)
  await rejects('select public.utility_wallet_funding_open($1, 200)', [ALICE], /between/, 'one-time: below ₦300 refused');
  const fo = (await one('select public.utility_wallet_funding_open($1, 1000) as r', [ALICE])).r;
  ok(/^KTUF[0-9A-F]{18}$/.test(fo.reference) && fo.amount === 1000, 'one-time: top-up opened with unique reference');
  eq([fo.feeAdded, fo.transfer], [100, 1100], 'one-time: ₦100 funding fee added on top (transfer ₦1,100)');
  const fs1 = (await one("select public.utility_wallet_funding_set_account($1,'9876543210','KANDYS/PAYMENT','Polaris Bank','dva_1', now() + interval '30 minutes') as r", [fo.reference])).r;
  eq([fs1.status, fs1.account.number], ['pending', '9876543210'], 'one-time: account number attached');
  await as(BOB, 'customer');
  eq((await one('select public.my_utility_funding($1) as r', [fo.reference])).r, null, "one-time: others can't see your top-up");
  await as(null, '');
  const before = await util(ALICE);
  let ff = (await one("select public.utility_wallet_fund($1,'9876543210','sess_f1',1100,1030,70,'{}'::jsonb) as r", [fo.reference])).r;
  eq([ff.status, await util(ALICE)], ['ok', before + 1000], 'one-time: customer sent ₦1,100, Nyra settled ₦1,030, wallet got exactly ₦1,000');
  eq((await one('select margin from utility_wallet_fundings where reference = $1', [fo.reference])).margin, 30, "one-time: Kandy's keeps ₦30");
  ff = (await one("select public.utility_wallet_fund($1,'9876543210','sess_f1',1100,1030,70,'{}'::jsonb) as r", [fo.reference])).r;
  eq([ff.status, await util(ALICE)], ['duplicate', before + 1000], 'one-time: webhook retry never credits twice');
  await as(ALICE, 'customer');
  const mf = (await one('select public.my_utility_funding($1) as r', [fo.reference])).r;
  eq([mf.status, mf.credited, mf.transfer, mf.feeAdded], ['paid', 1000, 1100, 100], 'one-time: customer sees it paid');
  await as(null, '');
  // Customer underpays (sends ₦500 instead of ₦1,100): still pays the fee, gets the rest
  const fu = (await one('select public.utility_wallet_funding_open($1, 1000) as r', [BOB])).r;
  const bobBefore = await util(BOB);
  await q("select public.utility_wallet_fund($1,null,'sess_u1',500,430,70,'{}'::jsonb)", [fu.reference]);
  eq(await util(BOB) - bobBefore, 400, 'one-time: wrong amount still credits fairly (₦500 sent → ₦400)');
  await q("update utility_wallets set balance = balance - 400 where user_id = $1", [BOB]);
  await q("insert into utility_wallet_ledger (user_id,type,reason,amount,balance_after,reference) select $1,'debit','adjustment',400,balance,'test-adjust-bob' from utility_wallets where user_id = $1", [BOB]);
  await as(ALICE, 'customer');
  await as(null, '');
  const fo2 = (await one('select public.utility_wallet_funding_open($1, 500) as r', [ALICE])).r;
  await q("update utility_wallet_fundings set expires_at = now() - interval '1 minute' where reference = $1", [fo2.reference]);
  await as(ALICE, 'customer');
  eq((await one('select public.my_utility_funding($1) as r', [fo2.reference])).r.status, 'expired', 'one-time: unpaid account shows expired');
  await as(null, '');
  await q('select public.utility_wallet_funding_open($1, 500)', [ALICE]);
  await rejects('select public.utility_wallet_funding_open($1, 500)', [ALICE], /several top-ups/, 'one-time: abuse brake after 3 in 30 min');
  // bring Alice back to where the purchase tests expect her
  await q("update utility_wallets set balance = balance - 1000 where user_id = $1", [ALICE]);
  await q("insert into utility_wallet_ledger (user_id,type,reason,amount,balance_after,reference) select $1,'debit','adjustment',1000,balance,'test-adjust' from utility_wallets where user_id = $1", [ALICE]);
  for (const fn of ['utility_wallet_funding_open', 'utility_wallet_funding_set_account', 'utility_wallet_funding_fail']) {
    const g = await one(`select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) a from pg_proc p where proname = $1`, [fn]);
    ok(!g.a, fn + ': not callable from the browser');
  }

  // Paying for a purchase
  const big = await open(2000);
  const nf = await payW(ALICE, big.reference);
  eq([nf.status, nf.deliver, await util(ALICE)], ['insufficient_funds', false, 950], 'pay: not enough balance is refused, nothing taken');
  eq((await row(big.reference)).status, 'payment_failed', 'pay: refused purchase is closed');
  const w1 = await open(500);
  await rejects('select public.utility_pay_from_wallet($1,$2)', [BOB, w1.reference], /Unknown utility reference/,
    "pay: cannot pay for someone else's purchase");
  const p1 = await payW(ALICE, w1.reference);
  eq([p1.status, p1.deliver, p1.balance, await util(ALICE)], ['paid', true, 450, 450], 'pay: Utility wallet debited');
  eq([(await row(w1.reference)).gateway, await kandy(ALICE)], ['wallet', 2000], "pay: Kandy's wallet untouched");
  eq([(await payW(ALICE, w1.reference)).deliver, await util(ALICE)], [false, 450], 'pay: paying twice never debits twice');

  // Refunds
  let rf = (await one('select public.utility_wallet_refund($1) as r', [w1.reference])).r;
  eq([rf.changed, await util(ALICE)], [false, 450], 'refund: refused while paid / in flight');
  await q("select public.utility_claim($1, 'REQ-W1')", [w1.reference]);
  await q("select public.utility_record($1,'failed','provider',null,null,null,null,null,'400 Insufficient float','{}'::jsonb)", [w1.reference]);
  rf = (await one('select public.utility_wallet_refund($1) as r', [w1.reference])).r;
  eq([rf.status, rf.changed, await util(ALICE)], ['refunded', true, 950], 'refund: failed purchase back in Utility wallet');
  rf = (await one('select public.utility_wallet_refund($1) as r', [w1.reference])).r;
  eq([rf.changed, await util(ALICE)], [false, 950], 'refund: only once');
  const w2 = await open(500);
  await payW(ALICE, w2.reference);
  await q("select public.utility_claim($1, 'REQ-W2')", [w2.reference]);
  await q("select public.utility_record($1,'delivered','provider',null,null,null,null,'NYRA-W2',null,'{}'::jsonb)", [w2.reference]);
  rf = (await one('select public.utility_wallet_refund($1) as r', [w2.reference])).r;
  eq([rf.status, await util(ALICE)], ['delivered', 450], 'refund: delivered purchase never refunded');
  const ps = await open(500);
  await rejects('select public.utility_wallet_refund($1)', [ps.reference], /Not a wallet payment/, 'refund: non-wallet purchases excluded');

  // Frozen Utility wallet
  await q("update utility_wallets set status = 'frozen' where user_id = $1", [BOB]);
  const bobRef = (await one(`select public.utility_open($1,'airtime','mtn','08031234567',500) as r`, [BOB])).r.reference;
  eq([(await payW(BOB, bobRef)).status, await util(BOB)], ['wallet_frozen', 2980], 'pay: frozen wallet refused');

  // Ledger always matches balances
  const drift = await one(`select count(*)::int c from utility_wallets w where w.balance <>
      coalesce((select sum(case when type='credit' then amount else -amount end) from utility_wallet_ledger l where l.user_id = w.user_id), 0)`);
  eq(drift.c, 0, 'ledger: every balance equals the sum of its ledger');

  // Receipt + admin overview + grants
  await as(ALICE, 'customer');
  eq((await one('select public.my_utility_transaction($1) as r', [w2.reference])).r.paidWith, 'wallet', 'receipt shows paid with wallet');
  await as(OWNER, 'owner');
  const ov2 = (await one('select public.admin_utility_overview(null::timestamptz, null::timestamptz) as r')).r;
  eq([ov2.walletsTotal, ov2.transferFees, ov2.bankFunding], [450 + 2980, 50, 2980 + 1000 + 400], 'overview: wallet totals, transfer fees, bank funding');
  await as(null, '');
  for (const fn of ['utility_pay_from_wallet', 'utility_wallet_refund', 'utility_wallet_move', 'utility_wallet_fund', 'utility_wallet_account', 'utility_wallet_set_account']) {
    const g = await one(`select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) a,
                                bool_or(has_function_privilege('anon', p.oid, 'execute')) b,
                                bool_or(has_function_privilege('service_role', p.oid, 'execute')) s
                           from pg_proc p where proname = $1`, [fn]);
    ok(!g.a && !g.b && g.s, fn + ': service_role only');
  }
  for (const t of ['utility_wallets', 'utility_wallet_ledger']) {
    const g = await one(`select has_table_privilege('authenticated', $1, 'select') a, has_table_privilege('authenticated', $1, 'update') u`, ['public.' + t]);
    ok(!g.a && !g.u, t + ': no direct table access');
  }

  // ---- Housekeeping ------------------------------------------------------------------
  await q("update utility_transactions set created_at = now() - interval '3 hours' where reference = $1", [(await open(300)).reference]);
  ok((await one('select public.utility_expire_stale() as n')).n >= 1, 'stale checkouts expire');

  console.log('utilities-db: ' + n + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
