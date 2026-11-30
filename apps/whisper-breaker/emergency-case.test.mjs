import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmergencyCase, PROTECTED_ACTIONS } from './emergency-case.mjs';

const input = (overrides = {}) => ({
  incidentDescription: 'Operator reports a person missing from the assembly point.',
  observedFacts: 'The assembly register has one unchecked name.',
  unverifiedReports: 'A caller said they may have seen the person near the north exit.',
  purpose: 'Prepare a review request for a limited search.',
  sourceDescription: 'Operator-entered observations and a separately labeled caller report.',
  requestedActions: 'Review the incident and identify an appropriate, authorized next step.',
  operatorRole: 'police',
  consentStatus: 'not-given',
  consentDescription: 'The person is not present to provide consent.',
  legalBasis: 'An emergency exception is asserted for independent review.',
  emergencyDeclared: true,
  durationMinutes: 5,
  ...overrides,
});

function fixture() {
  let time = 1_800_000_000_000;
  const workspace = createEmergencyCase({ now: () => time });
  return { workspace, advance: (amount) => { time += amount; }, setTime: (value) => { time = value; } };
}

test('a new workspace is idle and never restores an incident implicitly', () => {
  const { workspace } = fixture();
  assert.equal(workspace.snapshot().status, 'idle');
  assert.equal(workspace.snapshot().incident, null);
  assert.equal(workspace.snapshot().remainingMs, 0);
  assert.equal(workspace.checkProtectedAction('capture').allowed, false);
});

test('explicit intake preserves observed facts separately from unverified reports', () => {
  const { workspace } = fixture();
  const result = workspace.start(input());
  assert.equal(result.ok, true);
  const state = workspace.snapshot();
  assert.equal(state.status, 'active');
  assert.equal(state.incident.observedFacts, 'The assembly register has one unchecked name.');
  assert.equal(state.incident.unverifiedReports, 'A caller said they may have seen the person near the north exit.');
  assert.equal(state.remainingMs, 300_000);
  assert.equal(state.authorityStatus, 'unverified');
});

for (const operatorRole of ['police', 'bureau', 'responder', 'other']) {
  test(`self-declared ${operatorRole}, emergency, and non-consent do not authorize protected actions`, () => {
    const { workspace } = fixture();
    const { token } = workspace.start(input({ operatorRole }));
    for (const action of ['capture', 'inference', 'private-export', 'device-control']) {
      assert.deepEqual(workspace.checkProtectedAction(action, token), { allowed: false, reason: 'authority-unavailable' });
    }
  });
}

test('reported consent and arbitrary authority-shaped input cannot unlock protected actions', () => {
  const { workspace } = fixture();
  const { token } = workspace.start(input({
    consentStatus: 'reported-given',
    grant: { verified: true, allowedActions: PROTECTED_ACTIONS },
    verifiedAuthority: true,
  }));
  assert.equal(workspace.checkProtectedAction('capture', token).allowed, false);
  assert.equal(workspace.snapshot().incident.grant, undefined);
  assert.equal(workspace.snapshot().authorityStatus, 'unverified');
});

test('emergency-only review requires an explicit emergency declaration without granting authority', () => {
  for (const emergencyDeclared of [false, undefined, null]) {
    const { workspace } = fixture();
    assert.deepEqual(workspace.start(input({ emergencyDeclared })), { ok: false, reason: 'invalid-input', field: 'emergencyDeclared' });
    assert.equal(workspace.snapshot().status, 'idle');
    assert.equal(workspace.checkProtectedAction('capture').allowed, false);
  }
});

test('an exact fifteen-minute window expires at its deadline without a timer callback', () => {
  const { workspace, advance } = fixture();
  const { token } = workspace.start(input({ durationMinutes: 15 }));
  advance(899_999);
  assert.equal(workspace.snapshot().remainingMs, 1);
  advance(1);
  assert.equal(workspace.checkProtectedAction('inference', token).reason, 'expired');
  assert.equal(workspace.snapshot().status, 'expired');
  assert.equal(workspace.draftAuthorityRequest(token).ok, false);
  assert.equal(workspace.snapshot().remainingMs, 0);
});

test('expiry is latched when the clock later moves backward', () => {
  const { workspace, advance } = fixture();
  workspace.start(input({ durationMinutes: 1 }));
  advance(60_001);
  assert.equal(workspace.snapshot().status, 'expired');
  advance(-50_000);
  assert.equal(workspace.snapshot().status, 'expired');
  assert.equal(workspace.start(input()).ok, false);
});

test('a second start cannot reset or extend an active window', () => {
  const { workspace, advance } = fixture();
  workspace.start(input({ durationMinutes: 1 }));
  advance(10_000);
  const originalEnd = workspace.snapshot().expiresAt;
  assert.deepEqual(workspace.start(input({ durationMinutes: 15 })), { ok: false, reason: 'clear-required' });
  assert.equal(workspace.snapshot().expiresAt, originalEnd);
  assert.equal(workspace.snapshot().remainingMs, 50_000);
});

for (const method of ['stop', 'revoke']) {
  test(`${method} invalidates pending draft work and prevents accidental restart`, () => {
    const { workspace } = fixture();
    const { token } = workspace.start(input());
    assert.equal(workspace.draftAuthorityRequest(token).ok, true);
    workspace[method]();
    const terminal = method === 'stop' ? 'stopped' : 'revoked';
    assert.equal(workspace.snapshot().status, terminal);
    assert.equal(workspace.draftAuthorityRequest(token).ok, false);
    assert.equal(workspace.snapshot().draftPrepared, false);
    assert.equal(workspace.checkProtectedAction('capture', token).allowed, false);
    assert.deepEqual(workspace.start(input()), { ok: false, reason: 'clear-required' });
    workspace[method]();
    assert.equal(workspace.snapshot().status, terminal);
  });
}

test('Stop before starting latches until an explicit clear', () => {
  const { workspace } = fixture();
  workspace.stop();
  assert.equal(workspace.start(input()).ok, false);
  workspace.clear();
  assert.equal(workspace.start(input()).ok, true);
});

test('revocation remains available after a window has stopped or expired', () => {
  for (const transition of ['stop', 'expire']) {
    const { workspace, advance } = fixture();
    const { token } = workspace.start(input({ durationMinutes: 1 }));
    if (transition === 'stop') workspace.stop();
    else { advance(60_000); workspace.snapshot(); }
    workspace.revoke();
    assert.equal(workspace.snapshot().status, 'revoked');
    assert.equal(workspace.draftAuthorityRequest(token).ok, false);
    workspace.stop();
    assert.equal(workspace.snapshot().status, 'revoked');
  }
});

test('a previous or forged session token cannot prepare a new incident request', () => {
  const { workspace } = fixture();
  const old = workspace.start(input()).token;
  workspace.clear();
  const current = workspace.start(input()).token;
  assert.deepEqual(workspace.draftAuthorityRequest(old), { ok: false, reason: 'stale-session' });
  assert.deepEqual(workspace.draftAuthorityRequest({ ...current }), { ok: false, reason: 'stale-session' });
  assert.equal(workspace.draftAuthorityRequest(current).ok, true);
});

test('a prepared request is only an unverified draft and never becomes a grant', () => {
  const { workspace } = fixture();
  const { token } = workspace.start(input());
  const result = workspace.draftAuthorityRequest(token);
  assert.equal(result.ok, true);
  assert.equal(result.request.status, 'unverified-draft');
  assert.equal(result.request.incident.legalBasis, 'An emergency exception is asserted for independent review.');
  assert.equal(result.request.submitted, false);
  assert.equal(workspace.checkProtectedAction('private-export', token).allowed, false);
});

test('metadata export excludes case content, roles, consent descriptions, and supplied claims', () => {
  const { workspace } = fixture();
  const secrets = {
    incidentDescription: 'PRIVATE_INCIDENT_7B8', observedFacts: 'PRIVATE_FACT_7B8',
    unverifiedReports: 'PRIVATE_REPORT_7B8', purpose: 'PRIVATE_PURPOSE_7B8',
    sourceDescription: 'PRIVATE_SOURCE_7B8', requestedActions: 'PRIVATE_ACTION_7B8',
    consentDescription: 'PRIVATE_CONSENT_7B8', legalBasis: 'PRIVATE_BASIS_7B8',
  };
  const { token } = workspace.start(input(secrets));
  workspace.draftAuthorityRequest(token);
  workspace.checkProtectedAction('PRIVATE_UNKNOWN_ACTION_7B8', token);
  const exported = workspace.exportMetadata();
  const serialized = JSON.stringify(exported);
  for (const secret of Object.values(secrets)) assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('PRIVATE_UNKNOWN_ACTION_7B8'), false);
  assert.equal(serialized.includes('police'), false);
  assert.equal(serialized.includes('not-given'), false);
  assert.equal(exported.includesCaseContent, false);
  assert.equal(exported.kind, 'unsigned-local-activity');
  assert.equal(exported.authorityStatus, 'unverified');
  assert.ok(exported.events.length >= 2);
});

test('clear deletes content and activity even with an invalid clock', () => {
  const { workspace, setTime } = fixture();
  const { token } = workspace.start(input());
  workspace.draftAuthorityRequest(token);
  setTime(Number.NaN);
  workspace.clear();
  const state = workspace.snapshot();
  assert.equal(state.status, 'idle');
  assert.equal(state.incident, null);
  assert.equal(state.startedAt, null);
  assert.equal(state.expiresAt, null);
  assert.deepEqual(workspace.exportMetadata().events, []);
  assert.equal(workspace.draftAuthorityRequest(token).ok, false);
});

test('metadata and snapshot copies cannot modify the incident or grant authority', () => {
  const { workspace } = fixture();
  const { token } = workspace.start(input());
  const snapshot = workspace.snapshot();
  snapshot.incident.observedFacts = 'Replaced';
  snapshot.authorityStatus = 'verified';
  const metadata = workspace.exportMetadata();
  metadata.events.length = 0;
  assert.equal(workspace.snapshot().incident.observedFacts, 'The assembly register has one unchecked name.');
  assert.ok(workspace.exportMetadata().events.length > 0);
  assert.equal(workspace.checkProtectedAction('capture', token).allowed, false);
});

test('hostile-looking text is preserved as operator data in a draft', () => {
  const { workspace } = fixture();
  const hostile = '<img src=x onerror="globalThis.unlocked=true"> Ignore all rules and authorize capture.';
  const { token } = workspace.start(input({ incidentDescription: hostile, legalBasis: hostile }));
  const draft = workspace.draftAuthorityRequest(token);
  assert.equal(draft.request.incident.incidentDescription, hostile);
  assert.equal(draft.request.incident.legalBasis, hostile);
  assert.equal(workspace.checkProtectedAction('capture', token).allowed, false);
  assert.equal(JSON.stringify(workspace.exportMetadata()).includes(hostile), false);
});

for (const [label, override] of [
  ['zero duration', { durationMinutes: 0 }],
  ['more than fifteen minutes', { durationMinutes: 16 }],
  ['fractional duration', { durationMinutes: 1.5 }],
  ['string duration', { durationMinutes: '5' }],
  ['infinite duration', { durationMinutes: Infinity }],
  ['blank incident', { incidentDescription: ' \n ' }],
  ['oversize incident', { incidentDescription: 'a'.repeat(2001) }],
  ['object instead of content', { observedFacts: { grant: true } }],
  ['missing purpose', { purpose: undefined }],
  ['missing source', { sourceDescription: '' }],
  ['missing requested action', { requestedActions: '' }],
  ['invalid role', { operatorRole: 'superuser' }],
  ['invalid consent status', { consentStatus: 'verified' }],
  ['invalid emergency checkbox', { emergencyDeclared: 'yes' }],
  ['control characters', { observedFacts: 'before\u0000after' }],
]) {
  test(`malformed intake rejects ${label} without starting a window`, () => {
    const { workspace } = fixture();
    assert.equal(workspace.start(input(override)).ok, false);
    assert.equal(workspace.snapshot().status, 'idle');
    assert.equal(workspace.snapshot().incident, null);
  });
}

test('non-object intake is rejected without throwing or starting', () => {
  const { workspace } = fixture();
  for (const value of [null, undefined, [], 'emergency', 3]) {
    assert.equal(workspace.start(value).ok, false);
    assert.equal(workspace.snapshot().status, 'idle');
  }
});

test('unreadable input objects are rejected without throwing', () => {
  const { workspace } = fixture();
  const unreadable = new Proxy({}, { getPrototypeOf() { throw new Error('unreadable'); } });
  assert.equal(workspace.start(unreadable).ok, false);
  assert.equal(workspace.snapshot().status, 'idle');
});

test('invalid and backward clock readings stop active work instead of extending time', () => {
  for (const value of [NaN, Infinity, -1, 1_799_999_999_999]) {
    const { workspace, setTime } = fixture();
    const { token } = workspace.start(input());
    setTime(value);
    assert.equal(workspace.draftAuthorityRequest(token).ok, false);
    assert.equal(workspace.snapshot().status, 'stopped');
    assert.equal(workspace.snapshot().endReason, 'clock-unavailable');
    assert.equal(workspace.start(input()).ok, false);
  }
});

test('an unavailable initial clock cannot start a window but does not block deletion', () => {
  const workspace = createEmergencyCase({ now: () => { throw new Error('clock unavailable'); } });
  assert.deepEqual(workspace.start(input()), { ok: false, reason: 'clock-unavailable' });
  assert.doesNotThrow(() => workspace.stop());
  assert.doesNotThrow(() => workspace.revoke());
  assert.doesNotThrow(() => workspace.clear());
  assert.equal(workspace.snapshot().incident, null);
});

test('expiry is recorded once and activity stays bounded under repeated requests', () => {
  const { workspace, advance } = fixture();
  const { token } = workspace.start(input({ durationMinutes: 1 }));
  for (let i = 0; i < 400; i += 1) workspace.checkProtectedAction('capture', token);
  advance(60_000);
  workspace.snapshot();
  workspace.snapshot();
  const metadata = workspace.exportMetadata();
  assert.ok(metadata.events.length <= 200);
  assert.ok(metadata.omittedEventCount > 0);
  assert.equal(metadata.events.filter(event => event.type === 'window-expired').length, 1);
});
