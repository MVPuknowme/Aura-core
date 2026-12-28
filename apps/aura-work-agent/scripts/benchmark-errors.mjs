const quota = new Set([
  'insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded',
  'quota_exceeded', 'billing_hard_limit_reached', 'billing_limit_exceeded', 'billing_not_active',
]);
const rateCodes = new Set(['rate_limit_exceeded', 'slow_down']);
const rateTypes = new Set([...rateCodes, null, undefined, 'tokens', 'requests', 'rate_limit_error']);

function retryDelay(value, now) {
  if (!value) return null;
  // Preserve excessive waits so the caller can stop instead of retrying early.
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER);
  const date = Date.parse(value);
  // Date.parse also accepts signed numbers and partial dates. Require HTTP format.
  if (!Number.isFinite(date) || new Date(date).toUTCString() !== value) return null;
  return Math.max(0, date - now);
}

export async function classifyHttpError(response, now = Date.now()) {
  const { status } = response;
  const result = category => ({ status, category, retryAfterMs: null });
  if (status === 401) return result('authentication');
  if (status === 403) return result('permission_denied');
  if (status === 404) return result('not_found');
  if (status >= 500) return result('server_error');
  if (status !== 429) return result('http_error');

  // Only allowlisted signals influence the report. Never copy provider text,
  // arbitrary identifiers, headers or thrown error objects into evidence.
  let error;
  try { error = (await response.json())?.error; }
  catch { return result('unknown_429'); }
  const { type, code } = error ?? {};
  if (quota.has(code) || quota.has(type)) return result('insufficient_quota');
  if (!rateCodes.has(code ?? type) || !rateTypes.has(type)) return result('unknown_429');
  return { status, category: 'rate_limit', retryAfterMs: retryDelay(response.headers.get('retry-after'), now) };
}
