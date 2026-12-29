import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import handler from '../api/runtime.mjs';
import { loadMonitorPolicy, validateSignal } from '../lib/network-integrity.mjs';

const hex = () => randomBytes(32).toString('hex');
const ble = hex(), desktop = hex(), ingest = hex(), proof = hex();
const digest = loadMonitorPolicy();
const iso = ms => new Date(ms).toISOString();
const endpoint = '/api/agent/signals';
const mac = (key, message) => createHmac('sha256', key).update(message).digest('hex');

function observation(time = Date.now()) {
  return {
    at: iso(time), consentFrom: iso(time), consentUntil: iso(time + 30_000),
    mode: 'ios_ble', policyDigest: digest, receiptId: hex(), source: 'skygrid-network-integrity',
    status: 'OK', type: 'network.integrity.v1'
  };
}

async function gateway(t) {
  const config = {
    SKYGRID_BLE_ENABLED: '1', SKYGRID_BLE_SECRET: ble,
    SKYGRID_MONITOR_ENABLED: '1', SKYGRID_MONITOR_SECRET: desktop,
    SKYGRID_INGEST_SECRET: ingest, SKYGRID_PROOF_SECRET: proof
  };
  const previous = new Map(Object.keys(config).map(key => [key, process.env[key]]));
  const server = createServer(handler);
  t.after(() => {
    server.close();
    server.closeAllConnections();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return async (payload, key = ble, { path = endpoint, nonce = randomUUID(), stamp = Date.now() } = {}) => {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const headers = { 'content-type': 'application/json' };
    if (key) Object.assign(headers, {
      'x-skygrid-nonce': nonce, 'x-skygrid-timestamp': String(stamp),
      'x-skygrid-signature': mac(key, stamp + '.' + nonce + '.' + body)
    });
    const response = await fetch(origin + path, { method: 'POST', body, headers, redirect: 'error' });
    return { status: response.status, headers: response.headers, data: await response.json() };
  };
}

test('iOS BLE verifies a fresh signed observation and returns only a bound advisory receipt', async t => {
  const post = await gateway(t);
  delete process.env.SKYGRID_MONITOR_ENABLED;
  const request = observation(), nonce = randomUUID(), stamp = Date.now();
  const result = await post(request, ble, { nonce, stamp });
  assert.equal(result.status, 202);
  assert.equal(result.headers.get('x-skygrid-security'), 'fail-closed-v1');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const receipt = {
    accepted: true, advisoryOnly: true, execution: false, stored: false, decision: 'OBSERVE',
    receiptId: request.receiptId,
    payloadSha256: createHash('sha256').update(JSON.stringify(request)).digest('hex')
  };
  assert.deepEqual(result.data, {
    ...receipt, mac: mac(ble, 'network-integrity.ack.' + nonce + '.' + JSON.stringify(receipt))
  });
  const replay = await post(request, ble, { nonce, stamp });
  assert.equal(replay.status, 409);
  assert.equal(replay.data.error, 'replayed_nonce');
});

test('iOS BLE needs its own explicit enablement and dedicated UTF-8 key', async t => {
  const post = await gateway(t);
  const body = observation();
  delete process.env.SKYGRID_BLE_ENABLED;
  assert.equal((await post(body)).status, 503);
  process.env.SKYGRID_BLE_ENABLED = '1';
  for (const invalid of ['', 'A'.repeat(64), 'a'.repeat(63), ingest, proof, desktop]) {
    process.env.SKYGRID_BLE_SECRET = invalid;
    assert.equal((await post(body, invalid)).status, 503);
  }
  process.env.SKYGRID_BLE_SECRET = ble;
  for (const wrongKey of [null, ingest, desktop, proof, Buffer.from(ble, 'hex')]) {
    assert.equal((await post(body, wrongKey)).status, 401);
  }
  assert.equal((await post(body, ble, { stamp: Date.now() - 360_000 })).status, 401);
  assert.equal((await post(body, ble, { nonce: 'short' })).status, 401);
});

test('iOS BLE accepts only the current 30-second consent window and a positive link', () => {
  const now = Date.now(), body = observation(now);
  assert.ok(validateSignal(body, digest, now));
  assert.ok(validateSignal(body, digest, now + 29_999));
  assert.equal(validateSignal(body, digest, now - 1), false);
  assert.equal(validateSignal(body, digest, now + 30_000), false);
  for (const delta of [
    { consentFrom: iso(now - 1), consentUntil: iso(now + 29_999) },
    { consentUntil: iso(now + 29_999) }, { consentUntil: iso(now + 30_001) },
    { status: 'UNKNOWN' }, { status: 'DEGRADED' }, { receiptId: randomUUID() },
    { policyDigest: hex() }, { at: now }
  ]) assert.equal(validateSignal({ ...body, ...delta }, digest, now), false);
});

test('iOS BLE rejects identifying, stale, noncompact or malformed signals without routing or echoing', async t => {
  const post = await gateway(t);
  const body = observation(), raw = JSON.stringify(body);
  const route = { source: 'other', type: 'diagnostic', route_type: 'diagnostic',
    requested_ramp: 'postman', requested_node: 'home' };
  for (const bad of [
    { ...body, name: 'private-device' }, { ...body, peripheralId: randomUUID() },
    { ...body, rssi: -62 }, { ...body, serviceUUIDs: ['180F'] }, { ...body, ...route },
    { ...body, source: 'other' }, { ...body, type: 'other' }, { ...body, status: 'UNKNOWN' },
    { ...body, policyDigest: hex() }, observation(Date.now() - 31_000),
    ' ' + raw, '{"status":"private-device",' + raw.slice(1)
  ]) {
    const response = await post(bad);
    assert.equal(response.status, 422);
    assert.deepEqual(response.data, { accepted: false, error: 'monitor_signal_rejected' });
  }
  assert.equal((await post({ ...body, ...route }, ingest)).status, 401);
  assert.equal((await post({ ...route, event: { payload: body } }, ingest)).status, 422);
  assert.equal((await post({ ...body, ...route }, ingest, { path: '/api/skygrid/intake' })).status, 422);
});

test('a BLE credential cannot authorize Windows, demo or general intake, even on key conflict', async t => {
  const post = await gateway(t);
  const windows = { ...observation(), mode: 'windows' };
  const demo = { ...windows, mode: 'demo' };
  const route = { route_type: 'diagnostic', requested_node: 'home', requested_ramp: 'postman' };
  const intake = { path: '/api/skygrid/intake' };
  assert.equal((await post(windows)).status, 401);
  assert.equal((await post(demo)).status, 401);
  assert.equal((await post(route, ble, intake)).status, 401);
  assert.equal((await post(windows, desktop)).data.decision, 'OBSERVE');
  assert.equal((await post(demo, desktop)).data.decision, 'TRAINING_ONLY');
  assert.equal((await post(route, ingest, intake)).status, 202);
  process.env.SKYGRID_MONITOR_SECRET = ble;
  assert.equal((await post(windows)).status, 503);
  process.env.SKYGRID_INGEST_SECRET = ble;
  assert.equal((await post(route, ble, intake)).status, 503);
});
