import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyHttpError } from '../scripts/benchmark-errors.mjs';

const now = Date.UTC(2026, 11, 27);
const limit = { code: 'rate_limit_exceeded', type: 'tokens' };
function classify(error, delay) {
  const headers = { 'x-request-id': 'private-id' };
  if (delay !== undefined) headers['retry-after'] = delay;
  return classifyHttpError(Response.json({ error: { ...error, message: 'private-message' } },
    { status: 429, headers }), now);
}

test('quota and billing failures override rate signals and Retry-After', async () => {
  const blocked = { status: 429, category: 'insufficient_quota', retryAfterMs: null };
  for (const code of ['insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded',
    'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded',
    'billing_not_active', 'billing_hard_limit_reached']) {
    assert.deepEqual(await classify({ code, type: 'rate_limit_error' }, '1'), blocked);
    assert.deepEqual(await classify({ ...limit, type: code }, '1'), blocked);
  }
});

test('ambiguous, malformed and unknown 429s expose no raw fields or retry advice', async () => {
  const unknown = { status: 429, category: 'unknown_429', retryAfterMs: null };
  for (const error of [{}, { code: 'private-code', type: 'rate_limit_exceeded' },
    { code: 'private-code', type: 'rate_limit_error' }, { type: 'rate_limit_error' },
    { ...limit, type: 'private-type' }, { code: ['rate_limit_exceeded'] }]) {
    assert.deepEqual(await classify(error, '1'), unknown);
  }
  assert.deepEqual(await classifyHttpError(new Response('private-body', { status: 429 })), unknown);
});

test('rate limit evidence retains only safe timing and classification', async () => {
  for (const [value, expected] of [['0', 0], ['2', 2000], ['3600', 3600000], ['9'.repeat(400), Number.MAX_SAFE_INTEGER],
    [new Date(now + 5000).toUTCString(), 5000], [new Date(now - 5000).toUTCString(), 0],
    [undefined, null], ['-2', null], ['2 seconds', null], ['private-header', null]]) {
    assert.deepEqual(await classify(limit, value), { status: 429, category: 'rate_limit', retryAfterMs: expected });
  }
  assert.equal((await classify({ type: 'rate_limit_exceeded' })).category, 'rate_limit');
  assert.equal((await classify({ code: 'slow_down', type: 'rate_limit_error' })).category, 'rate_limit');
});

test('non-429 errors never request a retry, even with a rate limit body', async () => {
  for (const [status, category] of [[400, 'http_error'], [401, 'authentication'], [403, 'permission_denied'],
    [404, 'not_found'], [503, 'server_error']]) {
    const response = Response.json({ error: limit }, { status, headers: { 'retry-after': '1' } });
    assert.deepEqual(await classifyHttpError(response), { status, category, retryAfterMs: null });
  }
});
