// Run: node tests/utilities.cjs
// Pure checks for the Utilities front end: validation rules, the demo
// catalogue's integrity, and the Phase 1 service guarantees (no purchase can
// succeed, no customer is ever "verified", history is never seeded).
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const sandbox = { window: {}, console, setTimeout, Promise, JSON, Math, Date };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['js/lib/utilities.js', 'js/data/utilities-demo.js', 'js/data/provider-logos.js', 'js/utilities/service.js']) {
  vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: f });
}
const { KT } = sandbox;
const U = KT.utilitiesRules;
let n = 0;
const eq = (a, b, m) => { assert.equal(a, b, m); n++; };
const ok = (c, m) => { assert.ok(c, m); n++; };

(async () => {
  // ---- phone
  eq(U.localPhone('+234 803 123 4567'), '08031234567');
  eq(U.localPhone('2348031234567'), '08031234567');
  eq(U.localPhone('8031234567'), '08031234567');
  eq(U.localPhone('0803-123-4567'), '08031234567');
  eq(U.localPhone('0603 123 4567'), '');
  eq(U.localPhone('080312345'), '');
  eq(U.formatPhone('08031234567'), '0803 123 4567');
  eq(U.detectNetwork('08031234567'), 'mtn');
  eq(U.detectNetwork('07021234567'), null);
  eq(U.detectNetwork('07025123456'), 'mtn', 'longest prefix');
  eq(U.detectNetwork('0805'), 'glo', 'guess while typing');
  eq(U.detectNetwork('+2347011234567'), 'airtel');
  eq(U.detectNetwork('09091234567'), '9mobile');

  // ---- amounts
  eq(U.parseAmount('₦1,500'), 1500);
  ok(Number.isNaN(U.parseAmount('15.5')));
  eq(U.amountError('', { min: 50, max: 100 }), 'Enter an amount.');
  ok(U.amountError(10, { min: 50, max: 100 }).includes('minimum'));
  ok(U.amountError(1000, { min: 50, max: 100 }).includes('maximum'));
  eq(U.amountError('75', { min: 50, max: 100 }), null);

  // ---- accounts
  const meter = { label: 'Meter number', minLength: 11, maxLength: 13, numeric: true };
  eq(U.accountError('45123345678', meter), null);
  ok(U.accountError('1234', meter).includes('11–13'));
  eq(U.accountError('4512a345678', meter), 'Use digits only.');
  eq(U.accountError('', meter), 'Enter your meter number.');
  eq(U.accountError('AB12345', { label: 'Account ID', minLength: 6, maxLength: 20, numeric: false }), null);
  eq(U.groupDigits('45123345678'), '4512 3345 678');

  // ---- demo catalogue: every price is a positive whole number and flagged demo
  const D = KT.utilitiesDemo;
  eq(D.SOURCE, 'demo');
  for (const net of D.networks) {
    const plans = D.data.plans[net.id];
    ok(plans.length > 0, 'plans for ' + net.id);
    for (const c of D.data.categories) ok(plans.some(p => p.category === c.id), net.id + ' has ' + c.id);
    for (const p of plans) ok(p.demo === true && Number.isInteger(p.price) && p.price > 0, 'plan ' + p.id);
  }
  for (const group of [D.cable.providers, D.internet.providers]) {
    for (const pr of group) {
      ok(pr.account && pr.account.minLength <= pr.account.maxLength, 'account rule ' + pr.id);
      for (const p of pr.packages) ok(p.demo === true && p.price > 0, 'package ' + p.id);
    }
  }
  const ids = new Set();
  for (const d of D.electricity.discos) { ok(!ids.has(d.id)); ids.add(d.id); }
  ok(!JSON.stringify(D).match(/"(name|customer)":\s*"(Mr|Mrs|Chief)/), 'no fabricated customers');

  // ---- airtime to cash: sample rates, banks, account rules
  const AC = D.airtimeCash;
  eq(AC.networks.length, 4);
  for (const net of AC.networks) ok(net.demo === true && net.rate > 0 && net.rate < 1, 'rate ' + net.id);
  const bankIds = new Set(AC.banks.map(b => b.id));
  eq(bankIds.size, AC.banks.length, 'banks unique');
  ok(AC.banks.every(b => b.name && b.short), 'banks named');
  eq(U.accountError('0123456789', AC.payoutAccount), null, 'NUBAN 10 digits');
  ok(U.accountError('012345678', AC.payoutAccount).includes('10 digits'));
  ok(AC.limits.min > 0 && AC.limits.max > AC.limits.min);
  ok(AC.pin.minLength === 4 && AC.pin.maxLength === 6);
  const acCat = await KT.utilities.service.catalogue('airtimeCash');
  eq(acCat.source, 'demo'); eq(acCat.banks.length, AC.banks.length);

  // ---- provider logos: manifest matches the folder, every file exists, and
  // every key belongs to a real provider in the catalogue
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['scripts/provider-logos.cjs', '--check'], { stdio: 'pipe' }); n++;
  const keys = new Set([].concat(D.networks, D.airtimeCash.banks, D.electricity.discos,
    D.cable.providers, D.internet.providers).map(p => p.logoKey));
  ok(keys.size >= 40, 'every provider has a logo key');
  for (const [key, file] of Object.entries(KT.providerLogos)) {
    ok(keys.has(key), 'logo ' + key + ' matches a provider id');
    ok(fs.existsSync(file), 'logo file exists: ' + file);
  }
  ok(D.airtimeCash.networks.every(nw => nw.logoKey), 'cash networks carry logo keys');

  // ---- Phase 1 service guarantees
  const svc = KT.utilities.service;
  eq(svc.mode, 'demo');
  const cat = await svc.catalogue('data');
  eq(cat.source, 'demo');
  cat.networks.length = 0; // mutation must not leak into the cache
  eq((await svc.catalogue('data')).networks.length, 4);
  await assert.rejects(svc.catalogue('nope'), e => e.code === 'INVALID_REQUEST'); n++;
  const v = await svc.verifyCustomer({ service: 'electricity', provider: 'bedc', account: '45123345678' });
  eq(v.status, 'unavailable'); eq(v.customer, undefined);
  await assert.rejects(svc.purchase({ service: 'airtime', provider: 'mtn', account: '08031234567', amount: 100, clientRef: 'x' }),
    e => e.code === 'PAYMENTS_UNAVAILABLE'); n++;
  await assert.rejects(svc.purchase({ service: 'airtime' }), e => e.code === 'INVALID_REQUEST'); n++;
  eq((await svc.history()).length, 0);
  for (const k of ['pending', 'processing', 'successful', 'failed', 'reversed', 'unavailable']) {
    ok(svc.STATUSES[k] && svc.STATUSES[k].label, 'status ' + k);
  }
  // The page starts in demo mode; live is created only from server settings.
  eq(typeof KT.utilities.adapters.createLive, 'function', 'live adapter factory exists');
  eq(KT.utilities.service.isDemo, true, 'starts in demo mode');

  // ---- live adapter against a fake backend ---------------------------------
  const calls = [];
  KT.services = { utilities: {
    variations: async (service, provider) => { calls.push(['var', service, provider]);
      return provider === 'mtn' ? [{ code: 'mtn-1gb', name: 'MTN 1GB 7 Days', price: 500, category: 'weekly', volume: '1GB', validity: '7 Days' }] : []; },
    verify: async () => ({ status: 'verified', customer: { name: 'JOHN DOE' } }),
    purchase: async (body) => { calls.push(['purchase', body]); return { reference: 'KTU-ABCDEF0123456789AB', paidWith: 'wallet', balance: 0, total: body.amount + 100 }; },
    history: async () => [{ id: 'KTU-ABCDEF0123456789AB', service: 'electricity', provider: 'bedc', account: '45123345678', total: 5100, status: 'successful', createdAt: '2026-12-02T10:00:00Z', token: '1234' }],
    transaction: async () => null
  } };
  sandbox.location = { origin: 'https://kandystreats.com.ng', pathname: '/pages/utilities.html' };
  const settings = { live: true, services: { airtime: { enabled: true, fee: 0, min: 50, max: 50000 },
    electricity: { enabled: true, fee: 100, min: 1000, max: 500000 }, data: { enabled: false, fee: 0, min: 50, max: 100000 } } };
  const live = KT.utilities.createService(KT.utilities.adapters.createLive(settings));
  eq(live.isDemo, false, 'live adapter is not demo');
  eq(live.fee('electricity'), 100, 'fee from server');
  eq(live.isEnabled('data'), false, 'server can switch a service off');
  eq((await live.quote({ service: 'electricity', amount: 5000 })).total, 5100, 'total includes fee');
  const dcat = await live.catalogue('data');
  eq(dcat.source, 'live', 'live catalogue (no Sample tags)');
  eq(dcat.plans.mtn[0].price, 500, 'plan price from the provider');
  eq(dcat.plans.glo.length, 0, 'empty network ok');
  eq((await live.catalogue('electricity')).limits.min, 1000, 'limits from server');
  const pr = await live.purchase({ service: 'data', provider: 'mtn', account: '08031234567', amount: 500, planId: 'mtn-1gb' });
  ok(pr.status === 'paid' && pr.reference === 'KTU-ABCDEF0123456789AB' && !pr.redirect, 'purchase is paid from the Utility wallet (no Paystack redirect)');
  const sent = calls.find(c => c[0] === 'purchase')[1];
  eq(sent.variationCode, 'mtn-1gb', 'sends the plan CODE');
  ok(!('callbackUrl' in sent) && !('payWith' in sent), 'no Paystack fields sent');
  eq((await live.verifyCustomer({ service: 'electricity' })).customer.name, 'JOHN DOE', 'verify maps');
  eq((await live.history())[0].token, '1234', 'history maps');

  console.log('utilities: ' + n + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
