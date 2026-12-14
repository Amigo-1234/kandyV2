// Run: node tests/plan-prices-db.cjs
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
  await db.exec(fs.readFileSync('supabase/migrations/20261214000095_plan_prices_and_owner_transfers.sql', 'utf8'));
  await db.exec(`create function public.log_admin_action(p_action text, p_table text, p_id text, p_summary text, p_detail jsonb)
    returns void language sql as $$ insert into public.admin_audit_log (actor_id, action, target_table, target_id, summary, detail)
      values (auth.uid(), p_action, p_table, p_id, p_summary, p_detail) $$;`);

  const ALICE = '00000000-0000-0000-0000-0000000000a1';
  const ADMIN = '00000000-0000-0000-0000-0000000000d4';
  const OWNER = '00000000-0000-0000-0000-0000000000c3';
  await q("insert into profiles (id, display_name, role) values ($1,'Alice','customer'),($2,'Admin','admin'),($3,'Owner','owner')", [ALICE, ADMIN, OWNER]);

  // ---- Plan prices ---------------------------------------------------------
  const save = (rows) => one("select public.admin_utility_plan_save('data','mtn',$1::jsonb) as r", [JSON.stringify(rows)]);
  await as(ALICE, 'staff');
  await rejects("select public.admin_utility_plan_save('data','mtn','[]'::jsonb)", [], /Not allowed/, 'staff cannot set prices');
  await as(ADMIN, 'admin');
  eq((await save([{ code: '172', sell_price: 350, enabled: true }, { code: '9', sell_price: null, enabled: false }])).r.count, 2, 'manager saves prices');
  let rows = await q("select plan_code, sell_price, enabled from public.admin_utility_plan_prices('data','mtn') order by plan_code");
  eq(rows, [{ plan_code: '172', sell_price: 350, enabled: true }, { plan_code: '9', sell_price: null, enabled: false }], 'prices read back');
  await save([{ code: '172', sell_price: 400, enabled: true }]);
  eq((await one("select count(*)::int n, max(sell_price) p from utility_plan_prices")), { n: 2, p: 400 }, 'save updates in place');
  await rejects(`select public.admin_utility_plan_save('data','mtn','[{"code":"1","sell_price":0}]'::jsonb)`, [], /between/, 'zero price refused');
  await rejects(`select public.admin_utility_plan_save('airtime','mtn','[]'::jsonb)`, [], /Unknown service/, 'airtime has no plans');
  ok((await one("select count(*)::int n from admin_audit_log where action='utility.plan_prices'")).n >= 2, 'price changes audited');
  for (const role of ['anon', 'authenticated']) {
    const g = await one(`select has_table_privilege('${role}', 'public.utility_plan_prices', 'select') s`);
    ok(!g.s, role + ': no direct read of plan prices');
  }

  // ---- Margin on the overview ------------------------------------------------
  await q('update utility_config set live = true');
  const opened = (await one("select public.utility_open($1,'data','mtn','08031234567',400) as r", [ALICE])).r;
  await q("update utility_transactions set status='delivered', provider_amount=290 where reference=$1", [opened.reference]);
  const ov = (await one('select public.admin_utility_overview(null::timestamptz, null::timestamptz) as r')).r;
  eq(Number(ov.margin), 110, 'overview margin = price − provider cost');

  // ---- Owner wallet transfers ------------------------------------------------
  await q("insert into wallets (user_id, balance) values ($1, 500), ($2, 1000), ($3, 0)", [ALICE, OWNER, ADMIN]);
  const bal = async (u) => (await one('select balance from wallets where user_id=$1', [u])).balance;
  const xfer = (u, d, r = 'test') => one('select public.admin_wallet_transfer($1,$2,$3) as r', [u, d, r]).then(x => x.r);

  await as(ADMIN, 'admin');
  await rejects('select public.admin_wallet_transfer($1, 100, $2)', [ALICE, 'x'], /Only the owner/, 'admin cannot move money');
  await as(OWNER, 'owner');
  let out = await xfer(ALICE, 300, 'goodwill');
  eq([await bal(ALICE), await bal(OWNER), out.balance_after, out.owner_balance], [800, 700, 800, 700], 'credit comes out of the owner wallet');
  out = await xfer(ALICE, -200, 'correction');
  eq([await bal(ALICE), await bal(OWNER)], [600, 900], 'debit goes into the owner wallet');
  const legs = await q("select user_id, type, amount, balance_after from wallet_transactions where reference like $1 order by type", [out.reference + '%']);
  eq(legs, [{ user_id: OWNER, type: 'credit', amount: 200, balance_after: 900 }, { user_id: ALICE, type: 'debit', amount: 200, balance_after: 600 }], 'both legs in the ledger');
  await rejects('select public.admin_wallet_transfer($1, 5000, $2)', [ALICE, 'x'], /Your wallet has/, 'cannot credit more than the owner holds');
  await rejects('select public.admin_wallet_transfer($1, -5000, $2)', [ALICE, 'x'], /customer's wallet has/, 'cannot debit more than the customer holds');
  await rejects('select public.admin_wallet_transfer($1, 100, $2)', [OWNER, 'x'], /other than yourself/, 'no transfer to self');
  await rejects('select public.admin_wallet_transfer($1, 100, $2)', [ALICE, '  '], /reason/, 'reason required');
  await rejects('select public.admin_wallet_transfer($1, 0, $2)', [ALICE, 'x'], /more than zero/, 'zero refused');
  eq([await bal(ALICE), await bal(OWNER)], [600, 900], 'refused transfers moved nothing');
  eq((await one("select count(*)::int n from admin_audit_log where action='wallet.transfer'")).n, 2, 'each transfer audited');

  console.log('plan-prices-db: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
