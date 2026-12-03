import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_SOURCE,
  assertAllowedSource,
  run,
  validateFeedText
} from '../scripts/skygrid-v2ray-ingest.mjs';

test('accepts the exact allowlisted Barry-far raw subscription source', () => {
  assert.equal(
    assertAllowedSource('https://raw.githubusercontent.com/barry-far/V2ray-Config/main/All_Configs_Sub.txt'),
    'https://raw.githubusercontent.com/barry-far/V2ray-Config/main/All_Configs_Sub.txt'
  );
});

test('accepts the reviewed immutable snapshot but rejects arbitrary revisions and URL variants', () => {
  const pinned = 'https://raw.githubusercontent.com/barry-far/V2ray-Config/8a01d90f48a5432b174c714efbc3181903ecf578/All_Configs_Sub.txt';
  assert.equal(assertAllowedSource(pinned), pinned);
  for (const source of [
    pinned.replace('8a01d90f48a5432b174c714efbc3181903ecf578', '0'.repeat(40)),
    `${pinned}?raw=1`, `${pinned}#fragment`,
    pinned.replace('raw.githubusercontent.com/', 'raw.githubusercontent.com:444/'),
    pinned.replace('barry-far/', 'other-owner/')
  ]) assert.throws(() => assertAllowedSource(source), /not allowlisted/);
});

test('default fetch rejects changed snapshot bytes without writing a success receipt', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'v2ray-pin-'));
  try {
    await assert.rejects(
      run([`--receipt=${path.join(directory, 'receipt.json')}`], {
        fetchImpl: async () => new Response('vless://id@example.test:443\n'),
        logger: { log() {} }
      }),
      /Pinned V2Ray snapshot SHA-256 mismatch/
    );
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('case variants of the pinned URL cannot bypass its digest check', async () => {
  const source = 'https://raw.githubusercontent.com/Barry-Far/V2ray-Config/8a01d90f48a5432b174c714efbc3181903ecf578/All_Configs_Sub.txt';
  await assert.rejects(run([`--source=${source}`, '--no-receipt'], {
    fetchImpl: async () => new Response('vless://id@example.test:443\n'),
    logger: { log() {} }
  }), /Pinned V2Ray snapshot SHA-256 mismatch/);
});

test('explicit tracking branch is labeled separately from a pinned snapshot', async () => {
  const result = await run(['--source=https://raw.githubusercontent.com/barry-far/V2ray-Config/main/All_Configs_Sub.txt', '--no-receipt'], {
    fetchImpl: async () => new Response('vless://id@example.test:443\n'),
    logger: { log() {} }
  });
  assert.equal(result.receipt.source.selection, 'tracking_branch');
  assert.equal(result.receipt.source.revision, null);
  assert.equal(result.receipt.authority.proxy_activation_allowed, false);
});

test('binary-like upstream contamination still rejects the whole feed', () => {
  assert.throws(() => validateFeedText('#profile-title: test\n\u00d1\u00f2\t\u0005\u0088\nvless://id@example.test:443\n'), /unsupported or malformed schemes/);
});

test('rejects a non-allowlisted upstream', () => {
  assert.throws(
    () => assertAllowedSource('https://example.com/All_Configs_Sub.txt'),
    /not allowlisted/
  );
});

test('validates supported protocols without exposing endpoint content in the result', () => {
  const text = [
    '#profile-title: test',
    'vless://id@example.test:443#one',
    'vmess://ZmFrZQ==',
    'hysteria2://token@example.test:443#two',
    'ss://ZmFrZQ==@example.test:443#three',
    'vless://id@example.test:443#one'
  ].join('\n');

  const result = validateFeedText(text, { minConfigs: 4 });
  assert.equal(result.config_count, 5);
  assert.equal(result.unique_config_count, 4);
  assert.equal(result.duplicate_count, 1);
  assert.deepEqual(result.protocols, { vmess: 1, vless: 2, ss: 1, hysteria2: 1 });
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(result).includes('example.test'), false);
});

test('fails closed on malformed or unsupported schemes', () => {
  assert.throws(
    () => validateFeedText('vless://ok\nhttp://not-a-proxy-config\n'),
    /unsupported or malformed schemes: http:1/
  );
});


test('reports line numbers for missing schemes while remaining fail closed', () => {
  const text = [
    '#profile-title: test',
    'vless://ok',
    'metadata-without-scheme'
  ].join('\n');

  assert.throws(
    () => validateFeedText(text),
    /unsupported or malformed schemes: <missing>:1 \(line 3\)/
  );
});

const TRACKING_SOURCE = 'https://raw.githubusercontent.com/barry-far/V2ray-Config/main/All_Configs_Sub.txt';
const VALID_FEED = 'vless://synthetic-id@example.test:443#test-only\n';
const WALL_START = Date.UTC(2026, 11, 1, 23, 32, 51);

// Retry tests use only synthetic responses and virtual elapsed time. An extra
// request fails the test instead of reaching the network.
function retryHarness(responses, { random = 0, onSleep } = {}) {
  let elapsed = 0;
  const requests = [];
  const waits = [];
  const messages = [];
  const advance = (milliseconds) => { elapsed += milliseconds; };
  const options = {
    fetchImpl: async (url, request) => {
      requests.push({ url, ...request });
      assert.equal(request.signal.aborted, false, 'each fetch starts with a live signal');
      assert.ok(responses.length, 'unexpected extra upstream request');
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next({ advance, request }) : next;
    },
    sleepImpl: async (milliseconds) => {
      assert.ok(Number.isFinite(milliseconds) && milliseconds >= 0);
      if (onSleep) onSleep({ milliseconds, requests });
      waits.push(milliseconds);
      advance(milliseconds);
    },
    nowImpl: () => elapsed,
    wallTimeImpl: () => WALL_START + elapsed,
    randomImpl: () => random,
    logger: {
      log: (message) => messages.push(String(message)),
      warn: (message) => messages.push(String(message))
    }
  };
  return { options, requests, waits, messages, advance };
}

function throttled(retryAfter) {
  return new Response('private-upstream-error-body', {
    status: 429,
    headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter }
  });
}

test('429 recovers after Retry-After and writes only a validated read-only receipt', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'v2ray-retry-'));
  try {
    const receiptPath = path.join(directory, 'receipt.json');
    const h = retryHarness([throttled('7'), new Response(VALID_FEED)]);
    const result = await run([`--source=${TRACKING_SOURCE}`, `--receipt=${receiptPath}`, '--min-configs=1'], h.options);
    assert.equal(h.requests.length, 2);
    assert.deepEqual(h.waits, [7_000]);
    assert.ok(h.requests.every((request) => request.url === TRACKING_SOURCE));
    assert.ok(h.requests.every((request) => request.redirect === 'error'));
    assert.equal(result.validation.config_count, 1);
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    assert.equal(receipt.ok, true);
    assert.equal(receipt.source.selection, 'tracking_branch');
    assert.ok(Object.values(receipt.authority).every((value) => value === false));
    assert.equal(JSON.stringify(receipt).includes('synthetic-id@example.test'), false);
    assert.ok(h.messages.some((message) => message.includes('429')));
    assert.equal(h.messages.join('\n').includes('private-upstream-error-body'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Retry-After HTTP date is honored using the response-time clock', async () => {
  const date = new Date(WALL_START + 12_000).toUTCString();
  const h = retryHarness([
    ({ advance }) => { advance(2_000); return throttled(date); },
    new Response(VALID_FEED)
  ]);
  await run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options);
  assert.deepEqual(h.waits, [10_000]);
  assert.equal(h.requests.length, 2);
});

test('obsolete Retry-After HTTP dates use GMT and the HTTP century rule in every host timezone', () => {
  const moduleUrl = new URL('../scripts/skygrid-v2ray-ingest.mjs', import.meta.url).href;
  const now = Date.UTC(2026, 11, 1, 23, 32, 0);
  const program = `
    const { parseRetryAfter } = await import(${JSON.stringify(moduleUrl)});
    const headers = [
      'Tue Dec  1 23:32:30 2026',
      'Tuesday, 01-Dec-26 23:32:30 GMT',
      'Tuesday, 01-Dec-65 23:32:30 GMT'
    ];
    console.log(JSON.stringify(headers.map((value) => parseRetryAfter(value, ${now}))));
  `;
  for (const timezone of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', program], {
      env: { ...process.env, TZ: timezone },
      encoding: 'utf8',
      timeout: 5_000
    });
    assert.equal(child.status, 0, `${timezone}: ${child.error?.message || child.stderr}`);
    assert.deepEqual(JSON.parse(child.stdout), [
      30_000,
      30_000,
      Date.UTC(2065, 11, 1, 23, 32, 30) - now
    ], timezone);
  }
});

test('missing or invalid Retry-After falls back to bounded backoff with jitter', async () => {
  for (const value of [undefined, '', 'not-a-date', '-3', '1.5', '5e1', 'Infinity']) {
    const h = retryHarness([throttled(value), new Response(VALID_FEED)], { random: 0.25 });
    await run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options);
    assert.equal(h.requests.length, 2, `header ${String(value)}`);
    assert.equal(h.waits.length, 1);
    assert.ok(h.waits[0] >= 5_000 && h.waits[0] < 6_000, `header ${String(value)} must use first backoff`);
  }
});

test('valid server waits beyond the budget fail without retrying early', async () => {
  for (const value of [
    '121',
    '9'.repeat(400),
    new Date(WALL_START + 121_000).toUTCString(),
    'Tuesday, 01-Dec-65 23:32:30 GMT'
  ]) {
    const h = retryHarness([throttled(value)]);
    await assert.rejects(
      run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options),
      /budget|Retry-After/i
    );
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.waits, []);
  }
});

test('continued 429 responses exhaust four attempts without creating a success receipt', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'v2ray-exhausted-'));
  try {
    const h = retryHarness(Array.from({ length: 4 }, () => throttled()));
    await assert.rejects(
      run([`--source=${TRACKING_SOURCE}`, `--receipt=${path.join(directory, 'receipt.json')}`], h.options),
      /429.*4|4.*429/
    );
    assert.equal(h.requests.length, 4);
    assert.equal(h.waits.length, 3);
    assert.ok(h.waits[0] < h.waits[1] && h.waits[1] < h.waits[2]);
    assert.deepEqual(await readdir(directory), []);
    assert.equal(h.messages.join('\n').includes('private-upstream-error-body'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('temporary HTTP server failures can recover, but authentication and missing resources fail immediately', async () => {
  for (const status of [500, 502, 503, 504]) {
    const h = retryHarness([new Response('temporary', { status }), new Response(VALID_FEED)]);
    await run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options);
    assert.equal(h.requests.length, 2, `HTTP ${status}`);
    assert.equal(h.waits.length, 1);
  }
  for (const status of [401, 403, 404]) {
    const h = retryHarness([new Response('private-error', { status })]);
    await assert.rejects(run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options), new RegExp(`HTTP ${status}`));
    assert.equal(h.requests.length, 1, `HTTP ${status}`);
    assert.deepEqual(h.waits, []);
  }
});

test('failed response bodies, controllers, and request timers are cleaned before retry sleep', async (t) => {
  const activeTimers = new Set();
  let cancelled = false;
  t.mock.method(globalThis, 'setTimeout', (callback, milliseconds) => {
    const timer = { callback, milliseconds, unref() { return this; } };
    activeTimers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => { activeTimers.delete(timer); });
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const h = retryHarness([
    new Response(body, { status: 429, headers: { 'retry-after': '7' } }),
    new Response(VALID_FEED)
  ], {
    onSleep({ requests }) {
      assert.equal(cancelled, true);
      assert.equal(requests.at(-1).signal.aborted, true);
      assert.equal(activeTimers.size, 0);
    }
  });
  await run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options);
  assert.notEqual(h.requests[0].signal, h.requests[1].signal);
  assert.equal(activeTimers.size, 0);
});

test('request time consumes the overall budget and the next timer uses only the remainder', async (t) => {
  const deadlines = [];
  t.mock.method(globalThis, 'setTimeout', (_callback, milliseconds) => {
    deadlines.push(milliseconds);
    return { unref() { return this; } };
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  const h = retryHarness([
    ({ advance }) => { advance(10_000); return throttled('100'); },
    ({ advance }) => { advance(9_000); return throttled('5'); }
  ]);
  await assert.rejects(run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options), /budget/i);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.waits, [100_000]);
  assert.deepEqual(deadlines, [15_000, 10_000]);
});

test('a response body completing after the total budget cannot produce success', async () => {
  const h = retryHarness([
    ({ advance }) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      async text() { advance(120_001); return VALID_FEED; }
    })
  ]);
  await assert.rejects(run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options), /budget/i);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.waits, []);
});

test('429 recovery cannot bypass the default pinned snapshot digest', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'v2ray-retry-pin-'));
  try {
    const h = retryHarness([throttled('5'), new Response(VALID_FEED)]);
    await assert.rejects(
      run([`--receipt=${path.join(directory, 'receipt.json')}`], h.options),
      /Pinned V2Ray snapshot SHA-256 mismatch/
    );
    assert.equal(h.requests.length, 2);
    assert.ok(h.requests.every((request) => request.url === DEFAULT_SOURCE));
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('recovered HTTP success still rejects malformed or insufficient feed content', async () => {
  for (const [feed, error] of [
    ['vless://synthetic\nhttp://malformed\n', /unsupported or malformed/],
    ['# only metadata\n', /minimum is 1/],
    ['', /Feed is empty/]
  ]) {
    const h = retryHarness([throttled(), new Response(feed)]);
    await assert.rejects(run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options), error);
    assert.equal(h.requests.length, 2);
    assert.equal(h.waits.length, 1);
  }
});

test('redirect and network failures remain terminal and an invalid source is never fetched', async () => {
  for (const response of [
    new Response(null, { status: 302, headers: { location: 'https://example.test/alternate' } }),
    new TypeError('fetch failed: private-network-detail')
  ]) {
    const h = retryHarness([response]);
    await assert.rejects(run([`--source=${TRACKING_SOURCE}`, '--no-receipt'], h.options), (error) => {
      assert.match(error.message, /HTTP 302|Upstream request failed/);
      assert.equal(error.message.includes('private-network-detail'), false);
      return true;
    });
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.waits, []);
    assert.equal(h.requests[0].redirect, 'error');
  }
  const h = retryHarness([]);
  await assert.rejects(run(['--source=https://example.test/feed', '--no-receipt'], h.options), /not allowlisted/);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.waits, []);
});
