// Run: node tests/preview-guard.cjs
// 1. Every RPC the preview allows is declared STABLE/IMMUTABLE (read-only) in
//    the latest migration that defines it.
// 2. Every RPC the front end calls that is NOT read-only is blocked.
// 3. The guard's behaviour against a fake supabase-js client.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.equal(a, b, m); n++; };

function lastDefinition(fn, migrations) {
  let last = null;
  const re = new RegExp('create\\s+(or\\s+replace\\s+)?function\\s+public\\.' + fn + '\\s*\\(', 'gi');
  for (const m of migrations) {
    let x;
    while ((x = re.exec(m))) last = m.slice(x.index, x.index + 4000).split(/\bas\s+\$/i)[0];
  }
  return last;
}

(async () => {
  const { READ_ONLY_RPCS, PREVIEW_LIVE_RPCS, PREVIEW_LIVE_FUNCTIONS, guardClient } = await import(path.resolve('js/services/preview-guard.js'));

  const migrations = fs.readdirSync('supabase/migrations').sort()
    .map(f => fs.readFileSync(path.join('supabase/migrations', f), 'utf8'));
  for (const fn of READ_ONLY_RPCS) {
    const def = lastDefinition(fn, migrations);
    ok(def, fn + ' is defined in a migration');
    ok(/\b(stable|immutable)\b/i.test(def), fn + ' must be STABLE to be allowed on preview');
  }

  // Every rpc the front end calls is either allowed (read-only) or blocked —
  // and nothing volatile slipped into the allowlist.
  const js = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) js.push(fs.readFileSync(p, 'utf8'));
    }
  })('js');
  const called = [...new Set((js.join('\n').match(/\.rpc\(\s*"[a-z_]+"/g) || []).map(s => s.match(/"(.+)"/)[1]))];
  ok(called.length > 50, 'found the RPC calls');
  // Anything not allowlisted is blocked by construction; just make sure the
  // allowlist only names functions the front end actually calls.
  for (const fn of READ_ONLY_RPCS) ok(called.includes(fn), fn + ' is still called by the front end');
  ok(called.includes('create_checkout_order') && !READ_ONLY_RPCS.has('create_checkout_order'), 'checkout blocked');
  ok(!READ_ONLY_RPCS.has('pay_order_from_wallet'), 'wallet payment blocked');
  ok(!READ_ONLY_RPCS.has('admin_refund_order'), 'refunds blocked');

  // ---- behaviour against a fake client
  const calls = [];
  const builder = (table) => ({
    select: (...a) => { calls.push(['select', table]); return Promise.resolve({ data: [1], error: null }); },
    insert: () => { calls.push(['insert', table]); return Promise.resolve({ data: 'WROTE', error: null }); },
    update: () => { calls.push(['update', table]); return Promise.resolve({ data: 'WROTE', error: null }); },
    upsert: () => { calls.push(['upsert', table]); return Promise.resolve({ data: 'WROTE', error: null }); },
    delete: () => { calls.push(['delete', table]); return Promise.resolve({ data: 'WROTE', error: null }); }
  });
  const fake = {
    from: builder,
    rpc: (fn) => { calls.push(['rpc', fn]); return Promise.resolve({ data: 'RAN', error: null }); },
    functions: { invoke: (name) => { calls.push(['fn', name]); return Promise.resolve({ data: 'RAN', error: null }); } },
    auth: {
      signInWithPassword: () => { calls.push(['signIn']); return Promise.resolve({ data: { user: 1 }, error: null }); },
      signUp: () => { calls.push(['signUp']); return Promise.resolve({ data: { user: 1 }, error: null }); },
      updateUser: () => { calls.push(['updateUser']); return Promise.resolve({ data: {}, error: null }); },
      resetPasswordForEmail: () => { calls.push(['reset']); return Promise.resolve({ data: {}, error: null }); },
      getSession: () => Promise.resolve({ data: { session: null }, error: null })
    },
    storage: { from: (b) => ({
      upload: () => { calls.push(['upload', b]); return Promise.resolve({ data: 'UP', error: null }); },
      getPublicUrl: (p) => ({ data: { publicUrl: 'https://x/' + p } })
    }) },
    channel: (name) => ({ name })
  };
  const g = guardClient(fake);

  eq((await g.from('menu_items').select('*')).data[0], 1, 'select passes through');
  for (const m of ['insert', 'update', 'upsert', 'delete']) {
    const r = await g.from('orders')[m]({});
    eq(r.data, null, m + ' blocked'); eq(r.error.code, 'PREVIEW_READ_ONLY');
  }
  const chained = await g.from('orders').insert({}).select().single();
  eq(chained.error.code, 'PREVIEW_READ_ONLY', 'chained builder blocked');
  eq((await g.rpc('my_rewards')).data, 'RAN', 'read rpc allowed');
  eq((await g.rpc('create_checkout_order', {})).error.code, 'PREVIEW_READ_ONLY', 'checkout rpc blocked');
  eq((await g.rpc('create_checkout_order').single()).error.code, 'PREVIEW_READ_ONLY', 'chained rpc blocked');
  eq((await g.functions.invoke('paystack-initialize', {})).error.code, 'PREVIEW_READ_ONLY', 'edge fn blocked');
  eq((await g.auth.signInWithPassword({})).data.user, 1, 'sign-in allowed');
  for (const m of ['signUp', 'updateUser', 'resetPasswordForEmail']) {
    eq((await g.auth[m]({})).error.code, 'PREVIEW_READ_ONLY', m + ' blocked');
  }
  eq((await g.storage.from('menu').upload('a', 'b')).error.code, 'PREVIEW_READ_ONLY', 'upload blocked');
  eq(g.storage.from('menu').getPublicUrl('a.jpg').data.publicUrl, 'https://x/a.jpg', 'public url allowed');
  eq(g.channel('c').name, 'c', 'realtime passes through');

  // Utilities are real on the preview (owner testing), nothing else is
  for (const f of ['utilities-wallet', 'utilities-purchase', 'utilities-catalogue', 'utilities-verify']) {
    ok(!(await g.functions.invoke(f, { body: {} })).error, f + ' passes through on preview');
  }
  for (const f of ['utilities-admin', 'wallet-fund-initialize', 'paystack-initialize', 'admin-create-staff', 'admin-delete-customer', 'push-send']) {
    eq((await g.functions.invoke(f, {})).error.code, 'PREVIEW_READ_ONLY', f + ' still blocked on preview');
  }
  ok(!(await g.rpc('transfer_to_utility_wallet', {})).error, 'move to Utility wallet passes through on preview');
  for (const r of ['pay_order_from_wallet', 'admin_utility_set_live', 'admin_utility_save', 'admin_adjust_wallet', 'create_checkout_order']) {
    eq((await g.rpc(r, {})).error.code, 'PREVIEW_READ_ONLY', r + ' still blocked on preview');
  }
  eq([...PREVIEW_LIVE_RPCS].sort().join(), 'transfer_to_utility_wallet', 'only one writing RPC is allowed');
  eq([...PREVIEW_LIVE_FUNCTIONS].sort().join(), 'utilities-catalogue,utilities-purchase,utilities-verify,utilities-wallet', 'only Utilities functions are allowed');

  const writes = calls.filter(c => ['insert', 'update', 'upsert', 'delete', 'fn', 'signUp', 'updateUser', 'reset', 'upload'].includes(c[0])
    || (c[0] === 'rpc' && !READ_ONLY_RPCS.has(c[1])))
    .filter(c => !(c[0] === 'fn' && PREVIEW_LIVE_FUNCTIONS.has(c[1])) && !(c[0] === 'rpc' && PREVIEW_LIVE_RPCS.has(c[1])));
  eq(writes.length, 0, 'no write reached the client: ' + JSON.stringify(writes));

  console.log('preview-guard: ' + n + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
