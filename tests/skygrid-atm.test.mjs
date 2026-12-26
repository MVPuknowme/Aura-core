import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseAtm, probeAtmProvider, prepareFiatIntent, prepareBridgeIntent } from '../lib/skygrid-atm.mjs';

const stripe = { SKYGRID_ATM_STRIPE_READ_KEY: 'rk_test_fake' };
const plaid = {
  SKYGRID_ATM_PLAID_CLIENT_ID: 'private-client',
  SKYGRID_ATM_PLAID_SECRET: 'private-secret',
  SKYGRID_ATM_CHIME_PLAID_ACCESS_TOKEN: 'access-sandbox-fake-token',
  SKYGRID_ATM_CHIME_PLAID_ACCOUNT_ID: 'private-account',
  SKYGRID_ATM_CHIME_SANDBOX_INSTITUTION_ID: 'ins_test',
};
const bridge = {
  SKYGRID_ATM_BRIDGE_SOURCE_CHAIN: 'ETH',
  SKYGRID_ATM_BRIDGE_SOURCE_TOKEN: '0x' + '1'.repeat(40),
  SKYGRID_ATM_BRIDGE_DESTINATION_CHAIN: 'POL',
  SKYGRID_ATM_BRIDGE_DESTINATION_TOKEN: '0x' + '2'.repeat(40),
};
const permit = { allowProviderRequest: true };
const stripeBody = { object: 'balance', livemode: false, available: [{ currency: 'usd', amount: 1050 }], pending: [{ currency: 'usd', amount: 500 }] };
const bankBody = { item: { institution_id: 'ins_test' }, accounts: [{ account_id: 'private-account', type: 'depository', subtype: 'checking', balances: { iso_currency_code: 'USD', available: 12.34, current: 56.78 } }] };
const json = (value) => new Response(JSON.stringify(value), { status: 200 });
const assertNoExecution = (result) => {
  assert.equal(result.payment_execution_allowed, false);
  assert.equal(result.wallet_signing_allowed, false);
  assert.equal(result.transaction_broadcast_allowed, false);
  assert.equal(result.funds_moved, false);
};

test('offline defaults hold all providers without sending or exposing secrets', () => {
  const out = diagnoseAtm({});
  assertNoExecution(out);
  assert.equal(out.network_requests, 0);
  assert.equal(out.providers.filter(x => x.status === 'HOLD').length, 5);
  assert.equal(out.providers.at(-1).status, 'QUARANTINED');
  const configured = diagnoseAtm({ ...stripe, ...plaid, ...bridge }, { sdkInstalled: true });
  assert.equal(configured.providers[0].status, 'CONFIGURED_UNVERIFIED');
  assert.equal(configured.providers[2].status, 'CONFIGURED_UNVERIFIED');
  assert.equal(configured.providers[4].status, 'CONFIGURED_UNVERIFIED');
  assert.doesNotMatch(JSON.stringify(configured), /private-|fake-token|rk_test/);
});
test('default and live-read gates prevent transport invocation', async () => {
  const never = () => { assert.fail('unexpected external request'); };
  const noRead = await probeAtmProvider('stripe', stripe, { fetcher: never });
  assert.equal(noRead.reasons[0], 'explicit_provider_read_required');
  const noLive = await probeAtmProvider('stripe', { SKYGRID_ATM_STRIPE_MODE: 'live', SKYGRID_ATM_STRIPE_READ_KEY: 'rk_live_fake' }, { ...permit, fetcher: never });
  assert.equal(noLive.reasons[0], 'explicit_live_read_required');
  const mismatch = await probeAtmProvider('stripe', { SKYGRID_ATM_STRIPE_MODE: 'live', ...stripe }, { ...permit, fetcher: never });
  assert.equal(mismatch.reasons[0], 'stripe_restricted_key_mode_mismatch');
  const badDomain = await probeAtmProvider('https://suntrust.invalid', {}, { ...permit, fetcher: never });
  assert.equal(badDomain.provider, 'unknown');
  assertNoExecution(noLive);
});
test('Stripe balance read pins destination, rejects redirects and uses restricted credential', async () => {
  const result = await probeAtmProvider('stripe', stripe, { ...permit, showBalances: true, fetcher: async (url, req) => {
    assert.equal(url, 'https://api.stripe.com/v1/balance');
    assert.equal(req.method, 'GET');
    assert.equal(req.redirect, 'error');
    assert.equal(req.headers.Authorization, 'Bearer rk_test_fake');
    return json(stripeBody);
  } });
  assert.equal(result.status, 'READ_VERIFIED');
  assert.equal(result.available_usd_minor, '1050');
  assert.equal(result.pending_usd_minor, '500');
  assertNoExecution(result);
  const hidden = await probeAtmProvider('stripe', stripe, { ...permit, fetcher: async () => json(stripeBody) });
  assert.equal(hidden.available_usd_minor, undefined);
});
test('Stripe invalid schema, response mode, redirect and exception hold without logging raw error', async () => {
  for (const fetcher of [
    async () => json({ ...stripeBody, livemode: true }),
    async () => json({ ...stripeBody, available: [{ currency: 'usd', amount: 1.2 }] }),
    async () => new Response('redirect', { status: 302, headers: { location: 'https://evil.invalid/' } }),
    async () => { throw new Error('private secret'); },
  ]) {
    const x = await probeAtmProvider('stripe', stripe, { ...permit, fetcher });
    assert.equal(x.status, 'HOLD');
    assert.doesNotMatch(JSON.stringify(x), /private secret|evil.invalid/);
  }
});
test('Plaid read checks exact institution and account; sandbox balances explicitly synthetic', async () => {
  const result = await probeAtmProvider('chime', plaid, { ...permit, showBalances: true, fetcher: async (url, req) => {
    assert.equal(url, 'https://sandbox.plaid.com/accounts/balance/get');
    assert.equal(req.method, 'POST');
    assert.equal(req.redirect, 'error');
    assert.deepEqual(JSON.parse(req.body).options.account_ids, ['private-account']);
    return json(bankBody);
  } });
  assert.equal(result.status, 'READ_VERIFIED');
  assert.equal(result.synthetic, true);
  assert.equal(result.available_usd_minor, '1234');
  assert.equal(result.current_usd_minor, '5678');
  assert.equal(result.payout_destination_verified, false);
  assert.doesNotMatch(JSON.stringify(result), /private-|fake-token/);
  assertNoExecution(result);
});
test('Plaid missing consent, wrong institution, wrong account, non-depository, bad currency all hold', async () => {
  const noAccount = await probeAtmProvider('sofi', plaid, { ...permit, fetcher: () => assert.fail('no consent') });
  assert.equal(noAccount.status, 'HOLD');
  for (const body of [
    { ...bankBody, item: { institution_id: 'ins_other' } },
    { ...bankBody, accounts: [{ ...bankBody.accounts[0], account_id: 'wrong' }] },
    { ...bankBody, accounts: [{ ...bankBody.accounts[0], type: 'investment', subtype: 'brokerage' }] },
    { ...bankBody, accounts: [{ ...bankBody.accounts[0], balances: { iso_currency_code: 'EUR', available: 100 } }] },
  ]) {
    const r = await probeAtmProvider('chime', plaid, { ...permit, fetcher: async () => json(body) });
    assert.equal(r.status, 'HOLD');
    assertNoExecution(r);
  }
});
test('Plaid unknown balances stay null; negative and malformed values are not promoted to funds', async () => {
  const result = await probeAtmProvider('chime', plaid, { ...permit, showBalances: true, fetcher: async () => json({
    ...bankBody, accounts: [{ ...bankBody.accounts[0], balances: { iso_currency_code: 'USD', available: null, current: -2.05 } }],
  }) });
  assert.equal(result.available_usd_minor, null);
  assert.equal(result.current_usd_minor, '-205');
  assertNoExecution(result);
});
test('Allbridge catalog lookup matches network and exact token only; no execution or quote', async () => {
  let reads = 0;
  const loadBridge = async () => ({
    chainDetailsMap: async () => { reads++; return {
      ETH: { tokens: [{ tokenAddress: bridge.SKYGRID_ATM_BRIDGE_SOURCE_TOKEN, symbol: 'USDC' }] },
      POL: { tokens: [{ tokenAddress: bridge.SKYGRID_ATM_BRIDGE_DESTINATION_TOKEN, symbol: 'USDC' }] },
    }; },
    get bridge() { assert.fail('must not access execution surface'); },
  });
  const blocked = await probeAtmProvider('allbridge_core', bridge, { ...permit, loadBridge });
  assert.equal(blocked.status, 'HOLD');
  assert.equal(reads, 0);
  const valid = await probeAtmProvider('allbridge_core', bridge, { ...permit, allowLiveRead: true, loadBridge });
  assert.equal(valid.status, 'CATALOG_MATCH_ONLY');
  assert.equal(valid.quote_verified, false);
  assert.equal(valid.route_supported, 'UNVERIFIED');
  assertNoExecution(valid);
  const wrong = await probeAtmProvider('allbridge_core', { ...bridge, SKYGRID_ATM_BRIDGE_SOURCE_TOKEN: '0x' + '3'.repeat(40) }, { ...permit, allowLiveRead: true, loadBridge });
  assert.equal(wrong.status, 'HOLD');
});
test('fiat operations prepare bound, zero-charge HOLD intents only, with exact cents', () => {
  for (const [operation, source, destination] of [['deposit','chime','stripe'],['withdrawal','stripe','sofi'],['cashout','stripe','chime']]) {
    const r = prepareFiatIntent({ operation, source, destination, amountUsdMinor: '2500' });
    assert.equal(r.status, 'HOLD');
    assert.match(r.intent_hash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(r.amount_usd_minor, '2500');
    assert.equal(r.fee_charged, false);
    assertNoExecution(r);
  }
  for (const amountUsdMinor of [0,'0','-1','1.5','012','1e2',100,'1'.repeat(13)]) {
    const r = prepareFiatIntent({ operation: 'cashout', source: 'stripe', destination: 'chime', amountUsdMinor });
    assert.equal(r.intent_hash, undefined);
  }
  assert.equal(prepareFiatIntent({ operation:'cashout', source:'plaid', destination:'sofi', amountUsdMinor:'100' }).intent_hash, undefined);
});
test('crypto intent binds exact configured token pair and atomic units, never implies fiat conversion', () => {
  const x = prepareBridgeIntent(bridge, '1000000');
  assert.equal(x.status, 'HOLD');
  assert.equal(x.amount_atomic, '1000000');
  assert.match(x.intent_hash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(x.fiat_conversion_verified, false);
  assertNoExecution(x);
  for (const n of ['0','1.01','1e6',String(2n ** 256n), 100]) assert.equal(prepareBridgeIntent(bridge, n).intent_hash, undefined);
  assert.equal(prepareBridgeIntent({}, '1000000').intent_hash, undefined);
});

test('crypto intent output preserves all hash-bound route fields for independently reviewing the receipt', async () => {
  const { createHash } = await import('node:crypto');
  const x = prepareBridgeIntent(bridge, '1000000', new Date('2026-12-24T18:00:00Z'));
  const fields = ['intent_id', 'provider', 'source_chain', 'source_token', 'destination_chain', 'destination_token', 'amount_atomic', 'created_at'];
  const binding = Object.fromEntries(fields.map(key => [key, x[key]]));
  assert.equal(binding.source_chain, bridge.SKYGRID_ATM_BRIDGE_SOURCE_CHAIN);
  assert.equal(binding.source_token, bridge.SKYGRID_ATM_BRIDGE_SOURCE_TOKEN);
  assert.equal(binding.destination_chain, bridge.SKYGRID_ATM_BRIDGE_DESTINATION_CHAIN);
  assert.equal(binding.destination_token, bridge.SKYGRID_ATM_BRIDGE_DESTINATION_TOKEN);
  assert.equal(x.intent_hash, 'sha256:' + createHash('sha256').update(JSON.stringify(binding)).digest('hex'));
  assertNoExecution(x);
  assert.equal(x.status, 'HOLD');
  assert.equal(x.fee_charged, false);
});
