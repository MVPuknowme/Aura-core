import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { once } from 'node:events';
import { createPilot } from '../server.mjs';
import { verify } from '../lib/evidence.mjs';
async function fixture(t) {
  const s = createPilot();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => {
    s.close();
    s.closeAllConnections();
  });
  return 'http://127.0.0.1:' + s.address().port;
}
const json = (body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
test('local pages, API schema and plan envelope are reachable', async (t) => {
  const base = await fixture(t);
  for (const path of [
    '/',
    '/app.js',
    '/style.css',
    '/markets.html',
    '/markets.css',
    '/markets.js',
    '/openapi.json',
    '/api/v1/catalog',
    '/api/v1/markets',
  ]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-security-policy').includes("connect-src 'self'"));
    await res.text();
  }
  const r = await fetch(
    base + '/api/v1/plan',
    json({ primary: 'mock-device-01', addons: [], hours: 4, scenario: 'down', revenueCents: 101 }),
  );
  const response = await r.json();
  assert.ok(verify(response.receipt));
  assert.equal(response.status, 'BACKUP');
  assert.equal(response.quote.ownerCents, 98);
});
test('unknown hosts, cross-origin calls, raw data, oversized payloads and execution routes are denied', async (t) => {
  const base = await fixture(t);
  const hostStatus = await new Promise((resolve, reject) =>
    get(base, { headers: { host: 'other.invalid' } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    }).on('error', reject),
  );
  assert.equal(hostStatus, 403);
  assert.equal((await fetch(base, { headers: { origin: 'https://other.invalid' } })).status, 403);
  for (const url of [
    '/deploy',
    '/wallet',
    '/api/v1/activate',
    '/api/v1/translate?execute=1',
    '/lib/market.mjs',
  ])
    assert.equal((await fetch(base + url)).status, 404);
  const market = base + '/api/v1/translate';
  assert.equal((await fetch(market)).status, 405);
  assert.equal((await fetch(market, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(market, json({ raw: 'a'.repeat(5000) }))).status, 413);
  assert.equal(
    (
      await fetch(
        market,
        json({ asset: 'mock-geo', mode: 'simulate', scenario: 'normal', extra: 'raw' }),
      )
    ).status,
    400,
  );
});
test('concurrent duplicate submissions yield exactly one local entitlement', async (t) => {
  const base = await fixture(t);
  const batch = await Promise.all(
    Array.from({ length: 8 }, async () => {
      const res = await fetch(
        base + '/api/v1/translate',
        json({ asset: 'mock-weather', mode: 'simulate', scenario: 'normal' }),
      );
      assert.equal(res.status, 200);
      return res.json();
    }),
  );
  assert.equal(
    batch.reduce((n, x) => n + x.credits, 0),
    1,
  );
  assert.equal(batch.filter((r) => r.reason === 'already_matched').length, 7);
  assert.ok(batch.every((r) => verify(r.receipt) && r.realizedCents === 0));
});
