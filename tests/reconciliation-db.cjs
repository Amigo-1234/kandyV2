// Run: NODE_PATH=/path/to/node_modules node tests/reconciliation-db.cjs
// Migration 0093 in PGlite: wallet-paid orders reconcile, real problems are
// still reported, and only the owner can resolve/reopen a finding.
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const assert = require('node:assert/strict');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

(async () => {
  const db = new PGlite();
  const q = async (s, p = []) => (await db.query(s, p)).rows;
  const as = (role) => q("select set_config('test.role', $1, false), set_config('test.uid', '00000000-0000-0000-0000-0000000000c3', false)", [role]);
  const rejects = async (s, p, re, m) => { let e = null; try { await q(s, p); } catch (x) { e = x; } ok(e && re.test(e.message), m + (e ? ' [' + e.message + ']' : ' [no error]')); };
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function public.is_manager() returns boolean language sql as $$ select current_setting('test.role', true) in ('admin','owner') $$;
    create function public.is_owner() returns boolean language sql as $$ select current_setting('test.role', true) = 'owner' $$;
    create table profiles (id uuid primary key, display_name text, role text);
    insert into profiles values ('00000000-0000-0000-0000-0000000000c3', 'Kandy', 'owner');
    create table orders (id uuid primary key default gen_random_uuid(), code text, total int, paid bool, payment_provider text, payment_ref text, updated_at timestamptz default now());
    create table payment_events (order_id uuid, reference text, amount int, status text, created_at timestamptz default now());
    create table wallet_transactions (order_id uuid, type text, reason text, amount int, reference text);
    create table wallet_funding_intents (reference text, amount int, status text, created_at timestamptz default now());
    create table admin_audit_log (actor_id uuid, actor_role text, action text, target_table text, target_id text, summary text, detail jsonb);
  `);
  await db.exec(fs.readFileSync('supabase/migrations/20261204000093_reconciliation_wallet_and_resolve.sql', 'utf8'));
  await db.exec(`
    insert into orders (code,total,paid,payment_provider) values
      ('KD-WALLET-OK',4100,true,'wallet'), ('KD-WALLET-SHORT',4200,true,'wallet'),
      ('KD-NOTHING',2800,true,null), ('KD-PAYSTACK-OK',3000,true,'paystack');
    insert into wallet_transactions select id,'debit','order_payment',4100,'wallet:KD-WALLET-OK' from orders where code='KD-WALLET-OK';
    insert into wallet_transactions select id,'debit','order_payment',4000,'wallet:KD-WALLET-SHORT' from orders where code='KD-WALLET-SHORT';
    insert into payment_events select id,'PSK-1',3000,'success' from orders where code='KD-PAYSTACK-OK';
  `);
  await as('admin');
  const f = await q('select issue, order_code from admin_reconciliation(200) order by order_code');
  const by = Object.fromEntries(f.map(r => [r.order_code, r.issue]));
  ok(!('KD-WALLET-OK' in by), 'wallet-paid order with matching debit is NOT a finding');
  eq(by['KD-WALLET-SHORT'], 'wallet_debit_mismatch', 'wallet debit that does not match the total is critical');
  eq(by['KD-NOTHING'], 'paid_without_event', 'paid with no payment at all is still critical');
  ok(!('KD-PAYSTACK-OK' in by), 'Paystack-paid order still reconciles');

  await rejects("select admin_reconciliation_resolve('paid_without_event','KD-NOTHING','checked bank')", [], /Only the owner/, 'admin cannot resolve');
  await as('owner');
  await rejects("select admin_reconciliation_resolve('paid_without_event','KD-NOTHING','')", [], /short note/, 'note required');
  await q("select admin_reconciliation_resolve('paid_without_event','KD-NOTHING','Paid in cash at the counter')");
  ok(!(await q('select 1 from admin_reconciliation(200) where order_code = $1', ['KD-NOTHING'])).length, 'resolved finding leaves the list');
  const res = await q('select * from admin_reconciliation_resolved(100)');
  eq([res[0].item_key, res[0].note, res[0].resolved_by_name], ['KD-NOTHING', 'Paid in cash at the counter', 'Kandy'], 'resolved list shows who and why');
  eq((await q("select paid from orders where code='KD-NOTHING'"))[0].paid, true, 'resolving never changes the order');
  ok((await q("select count(*)::int c from admin_audit_log where action='reconciliation_resolve'"))[0].c === 1, 'resolve is audited');
  await q("select admin_reconciliation_reopen('paid_without_event','KD-NOTHING')");
  ok((await q('select 1 from admin_reconciliation(200) where order_code = $1', ['KD-NOTHING'])).length === 1, 'reopen brings it back');
  ok((await q("select count(*)::int c from admin_audit_log where action='reconciliation_reopen'"))[0].c === 1, 'reopen is audited');
  await as('staff');
  await rejects('select * from admin_reconciliation(200)', [], /admins and the owner/, 'staff cannot read reconciliation');
  const g = (await q(`select has_table_privilege('authenticated','public.reconciliation_resolutions','select') a`))[0];
  ok(!g.a, 'no direct table access');
  console.log('reconciliation-db: ' + n + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
