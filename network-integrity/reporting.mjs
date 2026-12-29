import { createHmac, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { acknowledgement, endpoint, loadMonitorPolicy, monitorKey, source, type,
  validateSignal } from '../lib/network-integrity.mjs';
import { verifyReport } from './proof.mjs';

export function grant(origin, minutes, env = process.env, start = Date.now()) {
  // Require both an operator-configured origin and an explicit per-run choice.
  const url = new URL(origin);
  if (origin !== env.SKYGRID_MONITOR_ORIGIN || url.origin !== origin ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 15 || !monitorKey(env)) {
    throw Error('reporting_not_authorized');
  }
  return Object.freeze({ origin, consentFrom: new Date(start).toISOString(),
    consentUntil: new Date(start + minutes * 60000).toISOString() });
}

export async function sendAdvisory(pair, permit, { env = process.env, signal, request = fetch } = {}) {
  const { origin, consentFrom, consentUntil } = permit;
  const key = monitorKey(env);
  grant(origin, (Date.parse(consentUntil) - Date.parse(consentFrom)) / 60000, env, Date.parse(consentFrom));
  const policyDigest = loadMonitorPolicy();
  const { report, receipt } = pair;
  if (!verifyReport(report, receipt, policyDigest)) throw Error('proof_rejected');
  const { at, status } = report.samples.at(-1);
  const body = { source, type, status, mode: report.mode, at, receiptId: report.receiptId,
    policyDigest, consentFrom, consentUntil };
  const now = Date.now();
  if (!validateSignal(body, policyDigest, now) ||
      (body.mode === 'demo' && new URL(origin).hostname !== '127.0.0.1')) throw Error('consent_or_sample_hold');
  const raw = JSON.stringify(body);
  const nonce = randomUUID();
  const signature = createHmac('sha256', key).update(now + '.' + nonce + '.' + raw).digest('hex');
  const timeout = AbortSignal.timeout(Math.min(5000, Date.parse(consentUntil) - now));
  signal?.throwIfAborted();
  const result = await request(origin + endpoint, {
    method: 'POST', body: raw, redirect: 'error', credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'content-type': 'application/json', 'x-skygrid-timestamp': String(now),
      'x-skygrid-nonce': nonce, 'x-skygrid-signature': signature }
  });
  if (result.status !== 202 || result.headers.get('x-skygrid-security') !== 'fail-closed-v1') {
    await result.body?.cancel();
    throw Error('advisory_rejected');
  }
  let resultText = '';
  for await (const chunk of result.body) {
    if (chunk.length + resultText.length > 2048) throw Error('oversize_ack');
    resultText += Buffer.from(chunk).toString('utf8');
  }
  const ack = JSON.parse(resultText);
  if (!isDeepStrictEqual(ack, acknowledgement(body, raw, nonce, key))) throw Error('unverified_ack');
  return ack;
}
