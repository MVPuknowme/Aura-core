'use strict';

// SKYGRID Protocol (skygrid-protocol.net) · review-only, no public connectors.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { EventEmitter, once } = require('node:events');
const { probeConnector, probeAllConnectors, connectorsToConnections } = require('../lib/skygrid-network-connectors.js');
const { DEFAULT_LIMITS, scoreConnection, buildConnectionPlan, regionsToConnections } = require('../lib/skygrid-connection-manager.js');

const policy = { maxActive: 3, maxPhoneHeld: 2, scoreThreshold: 250, staleMs: 120000 };
const ids = (rows) => rows.map((row) => row.id);
const now = 1800000000000;
const sample = (id, age = 0, latency = 10) => ({
  id, status: 'ok', avg_latency_ms: latency, last_seen_ms: now - age,
});

async function loopback(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const port = server.address().port;
  // Only substitute the transport in this test. Use real Node HTTP streams.
  t.mock.method(https, 'request', (options, receive) => {
    assert.equal(options.hostname, '127.0.0.1');
    return http.request({ ...options, protocol: 'http:', port, agent: false }, receive);
  });
  return (id, path = id) => ({ id, url: 'https://127.0.0.1:' + port + '/' + path });
}

test('only complete 2xx responses are healthy, even for fast failures', async (t) => {
  const endpoint = await loopback(t, (req, res) => {
    res.writeHead(Number(req.url.slice(1)));
    res.end('ok');
  });
  const statuses = [200, 204, 299, 300, 302, 304, 400, 401, 403, 404, 429, 500, 503];
  const results = await probeAllConnectors(statuses.map((code) => endpoint(String(code))));
  const rows = connectorsToConnections(results);
  assert.deepEqual(ids(rows.filter((row) => row.status === 'ok')), ['200', '204', '299']);
  for (const code of statuses) {
    const expected = code < 300 ? 'ok' : 'degraded';
    assert.equal(results[code].status_code, code);
    assert.equal(results[code].status, expected, 'HTTP ' + code);
    assert.equal(rows.find((row) => row.id === String(code)).status, expected);
  }
  assert.equal(results[200].bytes, 2);
  const plan = buildConnectionPlan(rows, { ...policy, scoreThreshold: 10000, maxActive: 20 });
  assert.deepEqual(ids(plan.active).sort(), ['200', '204', '299']);
  assert.deepEqual(plan.burst_only, []);
});

test('a truncated 200 settles the batch and a later complete probe recovers', { timeout: 3000 }, async (t) => {
  let interrupt = true;
  const endpoint = await loopback(t, (req, res) => {
    if (req.url === '/flaky' && interrupt) {
      res.writeHead(200, { 'content-length': 20 });
      res.write('part', () => res.destroy());
    } else {
      res.end('ready');
    }
  });
  const batch = [endpoint('flaky'), endpoint('steady')];
  const first = await probeAllConnectors(batch, 500);
  assert.equal(first.flaky.status, 'degraded');
  assert.equal(first.flaky.status_code, 200);
  assert.match(first.flaky.error, /response|reset/i);
  assert.equal(first.steady.status, 'ok');
  const plan = (results) => buildConnectionPlan(connectorsToConnections(results), { ...policy, scoreThreshold: 10000 });
  assert.deepEqual(ids(plan(first).active), ['steady']);
  assert.deepEqual(plan(first).burst_only, []);
  interrupt = false;
  const next = await probeAllConnectors(batch, 500);
  assert.equal(next.flaky.bytes, 5);
  assert.deepEqual(ids(plan(next).active).sort(), ['flaky', 'steady']);
});

test('an absolute deadline bounds silent and continuously streaming peers', { timeout: 3000 }, async (t) => {
  let chunks = 0;
  const endpoint = await loopback(t, (req, res) => {
    if (req.url === '/silent') return;
    res.write('x');
    const interval = setInterval(() => { res.write('x'); chunks++; }, 10);
    res.once('close', () => clearInterval(interval));
  });
  const results = await probeAllConnectors([endpoint('silent'), endpoint('stream')], 200);
  assert.ok(chunks > 1);
  for (const result of Object.values(results)) {
    assert.equal(result.status, 'degraded');
    assert.equal(result.error, 'request_timeout');
  }
  assert.equal(results.silent.status_code, null);
  assert.equal(results.stream.status_code, 200);
});

test('response faults settle exactly once even if other events follow', async (t) => {
  let fault;
  let destroyed = 0;
  t.mock.method(https, 'request', (_options, receive) => {
    const req = new EventEmitter();
    req.destroy = () => { destroyed++; };
    req.end = () => {
      const res = Object.assign(new EventEmitter(), { statusCode: 200, complete: false });
      res.on('error', () => {});
      receive(res);
      res.emit(fault, new Error('synthetic'));
      res.complete = true;
      res.emit('end');
      res.emit('close');
      req.emit('error', new Error('late'));
    };
    return req;
  });
  for (fault of ['error', 'aborted', 'close', 'end']) {
    const result = await probeConnector({ id: fault, url: 'https://127.0.0.1/' });
    assert.equal(result.status, 'degraded');
    assert.match(result.error, /^response_/);
  }
  assert.equal(destroyed, 4);
});

test('bad setup and request errors stay local to the failed connector', async (t) => {
  const endpoint = await loopback(t, (req, res) => {
    if (req.url === '/reset') req.socket.destroy();
    else res.end('ok');
  });
  const results = await probeAllConnectors([{ id: 'bad', url: 'invalid' }, endpoint('reset'), endpoint('good')]);
  assert.equal(results.bad.status, 'degraded');
  assert.equal(results.reset.status, 'degraded');
  assert.equal(results.reset.status_code, null);
  assert.equal(results.good.status, 'ok');
  for (const timeout of [0, -1, NaN, Infinity, 2 ** 31]) {
    const result = await probeConnector(endpoint('invalid-timeout'), timeout);
    assert.equal(result.status, 'degraded');
    assert.equal(result.error, 'invalid_timeout');
  }
});

test('adapters retain the observation time, including epoch zero', () => {
  for (const time of [0, now - 5000]) {
    const record = { ...sample('x'), region: 'west', last_seen_ms: time };
    assert.equal(connectorsToConnections({ x: record })[0].last_seen_ms, time);
    assert.equal(regionsToConnections({ x: record })[0].last_seen_ms, time);
  }
});

test('cached healthy labels cannot override HTTP failures or missing evidence', (t) => {
  t.mock.method(Date, 'now', () => now);
  const rows = connectorsToConnections({
    cached: { ...sample('cached'), status_code: 429 },
    unknown: { ...sample('unknown'), status_code: null },
    missing: { ...sample('missing'), status_code: 200, last_seen_ms: undefined },
  });
  assert.equal(rows[0].status, 'degraded');
  assert.equal(rows[0].packet_loss_pct, 10);
  const plan = buildConnectionPlan(rows, policy);
  assert.deepEqual(plan.active, []);
  assert.deepEqual(plan.burst_only, []);
});

test('custom freshness overrides defaults in both directions and uses an inclusive boundary', (t) => {
  t.mock.method(Date, 'now', () => now);
  const record = sample('west', 5000, 180);
  const strict = { ...policy, staleMs: 1000 };
  const plan = buildConnectionPlan([record], strict);
  assert.equal(plan.policy.stale_ms, 1000);
  assert.deepEqual(plan.active, []);
  assert.equal(plan.disconnect[0].score, 280);
  assert.equal(scoreConnection(record, strict), 280);
  assert.equal(scoreConnection(record, { staleMs: 5000 }), 180);
  const older = sample('older', 180000, 180);
  assert.equal(buildConnectionPlan([older], { ...policy, staleMs: 180000 }).active[0].score, 180);
  const partial = buildConnectionPlan([sample('fresh'), sample('expired', 1)], { staleMs: 0 });
  assert.equal(partial.policy.max_active_connections, DEFAULT_LIMITS.maxActive);
  assert.equal(partial.policy.stale_ms, 0);
  assert.deepEqual(ids(partial.active), ['fresh']);
});

test('expired or invalid measurements cannot enter active or burst plans even with spare capacity', (t) => {
  t.mock.method(Date, 'now', () => now);
  const old = { ...sample('old', 5000, 1), status_code: 200 };
  const rows = [
    ...connectorsToConnections({ old }),
    ...regionsToConnections({ west: { ...old, region: 'west' } }),
    ...[0, null, 'bad', now + 1].map((value, i) => ({ ...sample('bad' + i), last_seen_ms: value })),
  ];
  const plan = buildConnectionPlan(rows, { ...policy, staleMs: 1000, scoreThreshold: 10000 });
  assert.deepEqual(plan.active, []);
  assert.deepEqual(plan.burst_only, []);
  assert.equal(plan.disconnect.length, rows.length);
  const recovered = buildConnectionPlan([sample('old')], policy);
  assert.deepEqual(ids(recovered.active), ['old']);
});

test('phone quotas leave slots for healthy nodes and never override capacity', (t) => {
  t.mock.method(Date, 'now', () => now);
  const phones = ['a', 'b', 'c'].map((id) => ({ ...sample(id), device_role: 'phone' }));
  const rows = [...phones, sample('node1', 0, 100), sample('node2', 0, 150)];
  const select = (maxPhoneHeld, maxActive = 3) =>
    buildConnectionPlan(rows, { ...policy, maxPhoneHeld, maxActive });
  assert.deepEqual(ids(select(0).active), ['node1', 'node2']);
  assert.deepEqual(ids(select(1).active), ['a', 'node1', 'node2']);
  assert.deepEqual(select(1).burst_only, ['b', 'c']);
  assert.deepEqual(ids(select(1, 0).active), []);
  assert.deepEqual(ids(select(0.5).active), ['node1', 'node2']);
  assert.deepEqual(ids(select(2, 0.5).active), []);
});

test('a duplicate ID cannot hide a failure or produce conflicting recommendations', async (t) => {
  const endpoint = await loopback(t, (req, res) => {
    res.writeHead(req.url === '/error' ? 503 : 200);
    res.end();
  });
  const results = await probeAllConnectors([endpoint('x', 'error'), endpoint('x', 'ok')]);
  assert.equal(results.x.status, 'degraded');
  assert.equal(results.x.error, 'duplicate_id');
  t.mock.method(Date, 'now', () => now);
  const ok = sample('x');
  const failed = { ...sample('x'), status: 'degraded' };
  for (const rows of [[ok, failed], [failed, ok]]) {
    const plan = buildConnectionPlan(rows, policy);
    assert.deepEqual(plan.active, []);
    assert.deepEqual(plan.burst_only, []);
    assert.deepEqual(ids(plan.disconnect), ['x']);
  }
});

const rpcFixture = (endpoint, id, method = 'getHealth') => ({
  ...endpoint(id), type: 'rpc', method: 'POST',
  body: { jsonrpc: '2.0', id: 1, method, params: [] },
});
const rpcReply = (result, id = 1) => ({ jsonrpc: '2.0', id, result });
const routes = (results) => buildConnectionPlan(connectorsToConnections(results), {
  ...policy, scoreThreshold: 10000, maxActive: 20,
});

test('an HTTP 200 with a Solana RPC error is not a usable route, then a new good probe recovers', async (t) => {
  let healthy = false;
  const endpoint = await loopback(t, (req, res) => {
    const reply = healthy ? rpcReply('ok') : {
      jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'synthetic unhealthy node' },
    };
    res.end(JSON.stringify(reply));
  });
  const bad = await probeConnector(rpcFixture(endpoint, 'solana'));
  assert.equal(bad.status_code, 200);
  assert.equal(bad.status, 'degraded');
  assert.deepEqual(routes({ bad }).active, []);
  assert.deepEqual(routes({ bad }).burst_only, []);
  assert.equal(JSON.stringify(bad).includes('synthetic unhealthy node'), false);
  healthy = true;
  const good = await probeConnector(bad);
  assert.deepEqual(ids(routes({ good }).active), ['solana']);
  healthy = false;
  const retry = await probeConnector(good);
  assert.equal(retry.status, 'degraded');
  assert.equal(retry.rpc_response, undefined);
});

test('RPC health requires a complete matching success envelope and the expected result', async (t) => {
  const bodies = {
    wrongId: rpcReply('ok', '1'), wrongVersion: { ...rpcReply('ok'), jsonrpc: '1.0' },
    both: { ...rpcReply('ok'), error: null }, wrongValue: rpcReply('healthy'),
    nullResult: rpcReply(null), batch: [rpcReply('ok')], empty: null, noId: { jsonrpc: '2.0', result: 'ok' },
  };
  const endpoint = await loopback(t, (req, res) => {
    const key = req.url.slice(1);
    if (key === 'broken') return res.end('{');
    if (key === 'blank') return res.end();
    res.end(JSON.stringify(bodies[key]));
  });
  const names = [...Object.keys(bodies), 'broken', 'blank'];
  const results = await probeAllConnectors(names.map(id => rpcFixture(endpoint, id)));
  for (const id of names) assert.equal(results[id].status, 'degraded', id);
  assert.deepEqual(routes(results).active, []);
  assert.deepEqual(routes(results).burst_only, []);
});

test('block-number probes accept compact hex quantities across chunks and reject malformed values', async (t) => {
  const values = { zero: '0x0', block: '0x1aF', padded: '0x00', empty: '0x', bare: '123', numeric: 2, invalid: '0xxy' };
  const endpoint = await loopback(t, (req, res) => {
    const data = JSON.stringify(rpcReply(values[req.url.slice(1)]));
    res.write(data.slice(0, 5));
    setImmediate(() => res.end(data.slice(5)));
  });
  const results = await probeAllConnectors(Object.keys(values).map(id => rpcFixture(endpoint, id, 'eth_blockNumber')));
  assert.deepEqual(ids(routes(results).active).sort(), ['block', 'zero']);
  assert.deepEqual(routes(results).burst_only, []);
});

test('RPC size limits are inclusive and do not limit ordinary HTTP probes', async (t) => {
  const payload = JSON.stringify(rpcReply('ok'));
  const endpoint = await loopback(t, (req, res) => {
    res.end(payload.padEnd(65536 + (req.url === '/limit' ? 0 : 1)));
  });
  const r = await probeAllConnectors([rpcFixture(endpoint, 'limit'), rpcFixture(endpoint, 'over'), endpoint('web')]);
  assert.equal(r.over.status, 'degraded');
  assert.equal(r.over.error, 'rpc_response_too_large');
  assert.deepEqual(ids(routes(r).active).sort(), ['limit', 'web']);
});

test('cached probes require a successful HTTP status and matching RPC evidence when applicable', (t) => {
  t.mock.method(Date, 'now', () => now);
  const valid = { ...sample('http'), status_code: 200 };
  const rpc = { ...valid, id: 'rpc', type: 'rpc', body: { jsonrpc: '2.0', id: 1, method: 'getHealth' } };
  const results = {
    valid, missing: sample('missing'), failed: { ...valid, id: 'failed', error: 'response_aborted' },
    rpc, wrongId: { ...rpc, id: 'wrongId', rpc_response: rpcReply('ok', 2) },
    good: { ...rpc, id: 'good', rpc_response: rpcReply('ok') },
  };
  assert.deepEqual(ids(routes(results).active).sort(), ['good', 'http']);
  assert.deepEqual(routes(results).burst_only, []);
});

test('unknown RPC methods and notifications are rejected before sending a request', async (t) => {
  let calls = 0;
  const endpoint = await loopback(t, (req, res) => { calls++; res.end(JSON.stringify(rpcReply('ok'))); });
  const notification = rpcFixture(endpoint, 'notification');
  delete notification.body.id;
  const results = await probeAllConnectors([notification, rpcFixture(endpoint, 'unknown', 'unknownMethod')]);
  assert.equal(calls, 0);
  assert.deepEqual(routes(results).active, []);
});
