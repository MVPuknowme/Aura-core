import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalBytes } from '../lib/atm-approvals.mjs';
import { assessPayoutReadiness, reviewSettlement, rehearseSettlement, reconcileRehearsal } from '../lib/atm-settlement.mjs';

const hashes = n => 'sha256:' + n.repeat(64);
const roles = ['sender', 'receiver', 'owner'];
const keys = Object.fromEntries(roles.map(r => [r, generateKeyPairSync('ed25519')]));
const registry = Object.fromEntries(roles.map(r => [r, { id: 'fixture-' + r,
  publicKey: keys[r].publicKey.export({ type: 'spki', format: 'pem' }) }]));

function fixture(name = 'sofi', at = 1000) {
  const account = 'acct_Fixture', destination = 'ba_OnlyFixture', accountHash = hashes('a');
  const binding = { account, destination, bank: name, accountHash, ownershipProof: hashes('b'),
    limit: 5000, validUntil: at + 600, mode: 'test' };
  const input = {
    account: { object: 'account', id: account, country: 'US', payouts_enabled: true,
      settings: { payouts: { schedule: { interval: 'manual' } } },
      external_accounts: { data: [{ object: 'bank_account', id: destination, country: 'US',
        currency: 'usd', status: 'new', available_payout_methods: ['standard'] }] } },
    balanceSource: account,
    balance: { object: 'balance', livemode: false,
      available: [{ currency: 'usd', amount: 5000, source_types: { card: 5000 } }] },
    bank: { name, type: 'depository', subtype: 'checking', currency: 'usd', accountHash,
      consent: true, institution: name === 'chime' ? 'ins_35' : 'ins_126339', observedAt: at },
    ledger: { account, invoice: hashes('c'), receipt: hashes('d'), state: 'posted', gross: 100000,
      withdrawn: 500, holds: 500, capacityOwner: 'partner', currency: 'usd', observedAt: at },
    observedAt: at, issuedAt: at, expiresAt: at + 120, nonce: 'a'.repeat(32), amount: 2500, approvals: [],
  };
  return { input, trusted: { binding, registry } };
}
function approve({ input, trusted }, count = 3) {
  const { issuedAt, expiresAt, approvals } = input;
  const { routeHash } = reviewSettlement(input, trusted, issuedAt);
  assert.ok(routeHash);
  for (const role of roles.slice(0, count)) {
    const item = { role, id: registry[role].id, at: issuedAt };
    const bytes = approvalBytes({ ...item, routeHash, issuedAt, expiresAt, prior: approvals });
    approvals.push({ ...item, signature: sign(null, bytes, keys[role].privateKey).toString('base64') });
  }
  return { input, trusted };
}
function safe(r) {
  assert.equal(r.status, 'HOLD');
  assert.equal(r.synthetic, true);
  for (const k of ['payment_execution_allowed','funds_moved','transaction_broadcast_allowed',
    'fee_charged','wallet_signing_allowed','production_signature_requested']) assert.equal(r[k], false);
  assert.equal(r.provider_requests, 0);
  assert.doesNotMatch(JSON.stringify(r), /acct_Fixture|ba_OnlyFixture|BEGIN PUBLIC KEY|signature":/);
}

test('both exact bank routes build only after u=2 and the separate owner signature', () => {
  for (const name of ['sofi','chime']) {
    const db = new DatabaseSync(':memory:');
    for (let n = 0; n <= 3; n++) {
      const { input, trusted } = approve(fixture(name), n);
      const r = rehearseSettlement(input, trusted, db, 1001);
      safe(r);
      assert.equal(r.u, Math.min(n,2));
      assert.equal(r.gate9, n === 3);
      assert.equal(Boolean(r.requestHash), n === 3);
      if (n === 3) {
        const form = new URLSearchParams({ amount:'2500', currency:'usd', destination:'ba_OnlyFixture',
          method:'standard', source_type:'card', 'metadata[route_hash]': r.routeHash });
        const wire = JSON.stringify(['POST','/v1/payouts',r.idempotency,form.toString()]);
        assert.equal(r.requestHash, 'sha256:' + createHash('sha256').update(wire).digest('hex'));
      }
    }
    db.close();
  }
});

test('no available card USD, disabled payouts, automatic schedule, live mode or wrong bank block the draft', () => {
  for (const change of [
    x => { x.balance.available[0].amount = 0; x.balance.pending = [{amount: 5000,currency:'usd'}]; },
    x => { x.balance.available[0].source_types.card = 12; },
    x => x.balance.available.push(x.balance.available[0]),
    x => { x.account.payouts_enabled = false; },
    x => { x.account.settings.payouts.schedule.interval = 'monthly'; },
    x => { x.balanceSource = 'acct_other'; },
    x => { x.balance.livemode = true; },
    x => { x.account.external_accounts.data[0].status = 'errored'; },
    x => { x.account.external_accounts.data[0].available_payout_methods = ['instant']; },
    x => { x.account.external_accounts.data[0].id = 'ba_Alias'; },
    x => { x.bank.type = 'investment'; x.bank.subtype = 'brokerage'; },
    x => { x.bank.accountHash = hashes('1'); },
    x => { x.bank.institution = 'ins_35'; },
    x => { x.bank.consent = false; },
    x => { x.bank.observedAt = 881; },
    x => { x.ledger.state = 'pending'; },
    x => { x.ledger.account = 'acct_wrong'; },
    x => { x.ledger.holds = -1; },
    x => { x.ledger.withdrawn++; },
    x => { x.amount = 2501; }, // 3.5% less prior withdrawals and reserves
    x => { x.amount = '2500'; },
    x => { x.amount = 1.1; },
    x => { x.amount = 0; },
    x => { x.amount = 2 ** 53; },
    x => { x.registry = registry; },
    x => { x.expiresAt++; },
    x => { x.nonce = ''; },
  ]) {
    const { input, trusted } = fixture();
    change(input);
    const r = reviewSettlement(input, trusted, 1001);
    safe(r);
    assert.equal(r.routeHash, undefined, change.toString());
  }
});

test('pinned limits, origin, consent and terms remain bound to the exchange', () => {
  for (const change of [
    (i,t) => { t.binding.limit = 1500; },
    (i,t) => { t.binding.ownershipProof = hashes('9'); },
    (i,t) => { t.binding.validUntil = 1001; },
    (i,t) => { t.binding.destination = i.account.external_accounts.data[0].id = 'ba_Replaced'; },
    (i,t) => { t.binding.accountHash = i.bank.accountHash = hashes('9'); },
    i => { i.amount--; },
    i => { i.ledger.capacityOwner = 'founder'; },
    i => { i.ledger.receipt = hashes('9'); },
    i => { i.nonce = '9'.repeat(32); },
  ]) {
    const { input, trusted } = approve(fixture());
    change(input,trusted);
    const r = reviewSettlement(input, trusted, 1001);
    safe(r);
    assert.equal(r.gate9, false);
  }
  const { input, trusted } = approve(fixture());
  assert.equal(reviewSettlement(input,trusted,1120).routeHash, undefined);
  assert.equal(reviewSettlement(input,{},1001).routeHash, undefined);
});

test('one atomic claim survives restart and rejects duplicate nonce, invoice or receipt, and journal errors', t => {
  const dir = mkdtempSync(join(tmpdir(),'atm-journal-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,'test.db');
  const x = approve(fixture());
  const run = (db, f=x) => rehearseSettlement(f.input, f.trusted, db,1001);
  let db = new DatabaseSync(file);
  db.exec('BEGIN');
  assert.equal(run(db).requestHash, undefined);
  db.exec('ROLLBACK');
  assert.ok(run(db).requestHash);
  db.close();
  assert.ok(run(db).reasons.includes('journal_unavailable'));
  db = new DatabaseSync(file);
  assert.ok(run(db).reasons.includes('replay_or_open_transaction'));
  for (const same of ['nonce','invoice','receipt','snapshot']) {
    const f = fixture();
    if (same !== 'snapshot') f.input.observedAt--;
    if (same !== 'nonce') f.input.nonce = '1'.repeat(32);
    if (same !== 'invoice') f.input.ledger.invoice = hashes('2');
    if (same !== 'receipt') f.input.ledger.receipt = hashes('3');
    assert.equal(run(db,approve(f)).requestHash, undefined);
  }
  db.close();
});

test('a test payout needs the independently matched posting and stays reversible', () => {
  const {input,trusted} = approve(fixture());
  const db = new DatabaseSync(':memory:');
  const r = rehearseSettlement(input,trusted,db,1001);
  const p = { object:'payout', id:'po_Test', livemode:false, automatic:false,
    destination:trusted.binding.destination, method:'standard', source_type:'card',
    currency:'usd', amount:2500, status:'paid', metadata:{ route_hash:r.routeHash } };
  const b = { status:'posted', payout:p.id, amount:2500, currency:'usd', proof:hashes('8'),
    accountHash:input.bank.accountHash };
  const reconcile = (payout,posting) => reconcileRehearsal(r, payout, posting, db);
  const ok = reconcile(p,b);
  assert.equal(reconcileRehearsal(r,p,b).matched,false);
  assert.equal(reconcile(p,{...b, proof:r.fields.invoice}).matched,false);
  const fake = structuredClone(r);
  fake.fields.amount++;
  fake.routeHash = 'sha256:' + createHash('sha256').update(JSON.stringify(fake.fields)).digest('hex');
  assert.equal(reconcileRehearsal(fake,{...p, amount:2501, metadata:{route_hash:fake.routeHash}},
    {...b, amount:2501},db).matched,false);
  safe(ok);
  assert.equal(ok.reconciliation,'SYNTHETIC_MATCH');
  for (const overrides of [{status:'pending'},{status:'in_transit'},{status:'canceled'},{status:'failed'},
    {livemode:true},{amount:25},{automatic:true},{reversed_by:'po_reversal'},{destination:'ba_Replaced'}])
    assert.equal(reconcile({...p,...overrides},b).matched,false);
  assert.equal(reconcile(p,null).matched,false);
  assert.equal(reconcile(p,{...b,accountHash:hashes('2')}).matched,false);
  assert.equal(reconcile(p,{...b,payout:'po_Wrong'}).matched,false);
  db.close();
});

test('CLI takes no keys from stdin, redacts errors, and returns HOLD even on a complete fixture', t => {
  const dir = mkdtempSync(join(tmpdir(),'atm-cli-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const {input,trusted}=approve(fixture('chime',Math.floor(Date.now()/1000)));
  const env = { SKYGRID_ATM_TEST_CONTROL: join(dir,'control.json'), SKYGRID_ATM_TEST_JOURNAL: join(dir,'journal.db') };
  writeFileSync(env.SKYGRID_ATM_TEST_CONTROL, JSON.stringify(trusted));
  writeFileSync(env.SKYGRID_ATM_TEST_JOURNAL,'');
  const run = (payload,mode='rehearse') => {
    const r=spawnSync(process.execPath,['scripts/atm-settlement.mjs',mode],{env,input:payload,encoding:'utf8'});
    assert.equal(r.status,2);
    assert.doesNotMatch(r.stdout + r.stderr,/supersecret|ba_OnlyFixture|acct_Fixture/);
    return JSON.parse(r.stdout);
  };
  assert.equal(run('supersecret').status,'HOLD');
  assert.equal(run(JSON.stringify(input),'send').requestHash,undefined);
  assert.equal(run(JSON.stringify({...input,registry})).requestHash,undefined);
  assert.ok(run(JSON.stringify(input)).requestHash);
  assert.equal(run(JSON.stringify(input)).requestHash,undefined);
});

test('read-only observations cannot create attestations or produce a payout request', () => {
  const x = { payoutsEnabled:true, availableUsdMinor:0, pendingUsdMinor:900,
    schedule:'monthly', standardDestination:true, depositoryObserved:false };
  const r=assessPayoutReadiness(x);
  assert.ok(r.reasons.includes('no_confirmed_available_usd'));
  assert.ok(r.reasons.includes('automatic_or_unknown_schedule'));
  assert.ok(r.reasons.includes('depository_unconfirmed'));
  assert.ok(r.reasons.includes('amount_unspecified_or_invalid'));
  const fake=assessPayoutReadiness({...x, availableUsdMinor:5000, requestedUsdMinor:5000,
    depositoryObserved:true, schedule:'manual', gate9:true, u:2});
  assert.equal(fake.u,0);
  assert.equal(fake.gate9,false);
  assert.equal(fake.status,'HOLD');
  assert.equal(fake.requestHash,undefined);
  assert.equal(fake.routeHash,undefined);
  assert.equal(fake.payment_execution_allowed,false);
});
