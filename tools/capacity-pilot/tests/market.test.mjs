import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marketInput, marketSession, match } from '../lib/market.mjs';
import { verify } from '../lib/evidence.mjs';
const at = Date.UTC(2026, 11, 19);
const fixture = () => marketInput('mock-weather', 'normal', at);
const request = { asset: 'mock-weather', scenario: 'normal', mode: 'simulate' };
test('preview picks the best qualified bid and uses integer cents and wei', () => {
  const q = match(fixture(), at);
  assert.deepEqual(
    [q.buyer, q.grossCents, q.skygridCents, q.ownerCents, q.estimatedWei],
    ['mock-buyer-east', 1200, 42, 1158, '4632000000000000'],
  );
  assert.equal(q.credits, 0);
  assert.equal(q.realizedCents, 0);
  assert.equal(match({ ...fixture(), quoteAt: at - 61000 }, at).estimatedWei, null);
  assert.equal(match({ ...fixture(), ethUsdCents: 0 }, at).estimatedWei, null);
});
test('a report can simulate only one entitlement per session and never transfers ETH', () => {
  const session = marketSession();
  const quote = session({ ...request, mode: 'preview' }, at);
  assert.equal(quote.credits, 0);
  const first = session(request, at);
  assert.equal(first.status, 'SIMULATED');
  assert.equal(first.credits, 1);
  assert.equal(first.receipt.proof.ethTransferredWei, '0');
  assert.ok(verify(first.receipt));
  assert.equal(session(request, at + 10000).reason, 'already_matched');
  assert.equal(session({ ...request, scenario: 'below_floor' }, at + 20000).credits, 0);
  first.receipt.proof.credits = 2;
  assert.equal(verify(first.receipt), false);
});
test('no match for missing license, source consent, aggregation, funds or fresh evidence', () => {
  for (const patch of [
    { rightsHash: null },
    { commercial: false },
    { aggregate: false },
    { consent: false },
    { observedAt: at + 1 },
    { expiresAt: at },
    { quality: 2 },
    { reserveCents: 999999 },
  ]) {
    const input = fixture();
    Object.assign(input.report, patch);
    assert.equal(match(input, at).status, 'HOLD');
  }
  for (const patch of [
    { funded: false },
    { category: 'other' },
    { contentHash: 'a'.repeat(64) },
    { rightsHash: 'b'.repeat(64) },
    { observedAt: at - 61000 },
    { expiresAt: at },
  ]) {
    const input = fixture();
    for (const b of input.bids) Object.assign(b, patch);
    assert.equal(match(input, at).status, 'HOLD');
  }
});
test('one bad bid never overrides a lower valid offer', () => {
  const input = fixture();
  input.bids[1].funded = false;
  assert.equal(match(input, at).buyer, 'mock-buyer-west');
});
test('arbitrary execution, private fields and duplicate bids are rejected', () => {
  const m = marketSession();
  for (const patch of [
    { asset: 'real' },
    { mode: 'send' },
    { scenario: 'override' },
    { sign: true },
    { location: 'redacted' },
  ])
    assert.throws(() => m({ ...request, ...patch }, at));
  const frame = fixture();
  frame.bids.push(frame.bids[0]);
  assert.throws(() => match(frame, at));
  const other = fixture();
  other.report.rawRecords = [];
  assert.throws(() => match(other, at));
});
test('expired, unmatched, cheap and unlicensed offers are held', () => {
  for (const scenario of ['stale', 'no_bid', 'below_floor'])
    assert.equal(marketSession()({ ...request, scenario }, at).status, 'HOLD');
  for (const asset of ['mock-unlicensed', 'mock-unmatched'])
    assert.equal(marketSession()({ ...request, asset }, at).status, 'HOLD');
});
