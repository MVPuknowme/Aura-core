import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchEthQuote } from '../scripts/eth-quote.mjs';

const source = 'https://api.exchange.coinbase.com/products/ETH-USD/ticker';
const ticker = {
  time: '2026-02-02T04:05:06.000123Z',
  bid: '12.299999999999999999',
  ask: '12.300000000000000001',
  price: '12.30',
};
const observed = Date.parse('2026-02-02T04:05:10Z');

function response(
  body,
  { url = source, redirected = false, status = 200, type = 'application/json' } = {},
) {
  const mock = new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    headers: { 'content-type': type },
    status,
  });
  return Object.defineProperties(mock, { url: { value: url }, redirected: { value: redirected } });
}
function denied(result) {
  assert.equal(result.status, 'HOLD');
  for (const key of ['bidCents', 'askCents', 'ethUsdCents', 'validUntil'])
    assert.equal(result[key], null);
  assert.equal(result.saleEvidence, false);
  assert.equal(result.allowedToExecute, false);
}

test('quote is opt-in only, and CLI does not accept a different target', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected fetch');
  });
  denied(await fetchEthQuote());
  denied(await fetchEthQuote({ live: 'true' }));
  assert.equal(mock.mock.callCount(), 0);
  const script = fileURLToPath(new URL('../scripts/eth-quote.mjs', import.meta.url));
  for (const args of [[], ['--live', '--target', 'untrusted']]) {
    const out = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(out.status, 2);
    denied(JSON.parse(out.stdout));
  }
});

test('fixed, anonymous GET with timeout, conservative exact cents and bounded expiry', async (t) => {
  t.mock.method(Date, 'now', () => observed);
  const fetch = t.mock.method(globalThis, 'fetch', async () => response(ticker));
  const result = await fetchEthQuote({ live: true });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, source);
  assert.equal(options.redirect, 'error');
  assert.equal(options.method, 'GET');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.body, undefined);
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(options.headers).sort(), ['accept', 'user-agent']);
  assert.equal(result.status, 'INDICATIVE');
  assert.equal(result.ethUsdCents, 1231);
  assert.equal(result.askCents, 1231);
  assert.equal(result.bidCents, 1229);
  assert.equal(result.timestamp, '2026-02-02T04:05:06.000Z');
  assert.equal(result.validUntil, '2026-02-02T04:06:06.000Z');
  assert.equal(result.saleEvidence, false);
  assert.equal(result.allowedToExecute, false);
});

test('HOLD on stale, missing, wrong market, outlier, impossible or malformed venue data', async (t) => {
  t.mock.method(Date, 'now', () => observed);
  let sample;
  t.mock.method(globalThis, 'fetch', async () => response(sample));
  for (const change of [
    { time: new Date(observed - 60_000).toISOString() },
    { time: new Date(observed + 1).toISOString() },
    { time: null },
    { time: '2026-02-30T00:00:00Z' },
    { product_id: 'BTC-USD' },
    { price: '18' },
    { bid: '0' },
    { bid: '13.00' },
    { ask: '13.00' },
    { ask: '1e1' },
    { ask: 12.3 },
    { ask: '12.3000000000000000001' },
    { price: undefined },
    { bid: '12.29xyz' },
  ]) {
    sample = { ...ticker, ...change };
    denied(await fetchEthQuote({ live: true }));
  }
});

test('HOLD on redirects, errors, oversized payload, non-JSON, timeout or blocked egress', async (t) => {
  t.mock.method(Date, 'now', () => observed);
  let send;
  t.mock.method(globalThis, 'fetch', (...args) => send(...args));
  for (const options of [
    { redirected: true },
    { url: source + '/other' },
    { status: 429 },
    { status: 502 },
    { type: 'text/plain' },
  ]) {
    send = () => response(ticker, options);
    denied(await fetchEthQuote({ live: true }));
  }
  for (const body of ['X'.repeat(17000), '{invalid']) {
    send = () => response(body);
    denied(await fetchEthQuote({ live: true }));
  }
  send = () => {
    throw Error('private network details');
  };
  const offline = await fetchEthQuote({ live: true });
  denied(offline);
  assert.doesNotMatch(JSON.stringify(offline), /private network/);
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 5000);
    return AbortSignal.abort();
  });
  const timeout = await fetchEthQuote({ live: true });
  denied(timeout);
  assert.equal(timeout.reason, 'timeout');
});
