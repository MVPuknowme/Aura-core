import test from 'node:test';
import assert from 'node:assert/strict';
import { ResearchSession, SESSION_WINDOW_MS } from './session.mjs';

function makeSession() {
  let time = 1_000;
  return { session: new ResearchSession({ now: () => time, makeId: () => 'test-session' }), advance: (ms) => { time += ms; } };
}

test('startup has no session, candidate, consent, or output permission', () => {
  const { session } = makeSession();
  assert.equal(session.snapshot().phase, 'off');
  assert.equal(session.snapshot().consent, false);
  assert.equal(session.snapshot().candidate, null);
  assert.equal(session.requestSpeech().allowed, false);
  assert.throws(() => session.start(), /consent/i);
});

test('only explicit consent starts a synthetic session and delivers a bundled candidate', () => {
  const { session } = makeSession();
  session.setConsent(true);
  session.start();
  const token = session.queueReplay();
  assert.equal(session.acceptReplay(token), true);
  const value = session.snapshot();
  assert.equal(value.source, 'replay');
  assert.equal(value.candidate.origin, 'synthetic-fixture');
  assert.equal(value.phase, 'awaiting-confirmation');
  assert.equal(value.confirmedText, null);
  assert.equal(session.confirmCandidate(value.candidate.id), true);
  assert.equal(session.snapshot().confirmedText, value.candidate.text);
  assert.equal(session.requestSpeech().allowed, false);
});

test('Stop clears the pending candidate and rejects a late replay completion', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  const token = session.queueReplay();
  session.stop();
  assert.equal(session.acceptReplay(token), false);
  assert.equal(session.snapshot().candidate, null);
  assert.equal(session.snapshot().phase, 'off');
});

test('revocation clears consent, confirmed output, and does not auto restart', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  session.acceptReplay(session.queueReplay());
  session.confirmCandidate(session.snapshot().candidate.id);
  session.setConsent(false);
  assert.equal(session.snapshot().confirmedText, null);
  assert.equal(session.snapshot().consent, false);
  assert.throws(() => session.start(), /consent/i);
});

test('switching sources invalidates old tokens and requires a new consent decision', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  const token = session.queueReplay();
  session.setSource('bluetooth');
  assert.equal(session.acceptReplay(token), false);
  assert.equal(session.snapshot().consent, false);
  session.setConsent(true);
  assert.throws(() => session.start(), /native|unavailable|authorization/i);
  assert.equal(session.snapshot().phase, 'off');
});

test('a copied or forged callback token cannot supply a candidate', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  const token = session.queueReplay();
  assert.equal(session.acceptReplay({ ...token }), false);
  assert.equal(session.acceptReplay(token), true);
  assert.equal(session.acceptReplay(token), false);
});

test('a new candidate removes confirmation and stale confirmation cannot apply', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  session.acceptReplay(session.queueReplay());
  const previous = session.snapshot().candidate;
  session.confirmCandidate(previous.id);
  const next = session.queueReplay();
  assert.equal(session.snapshot().confirmedText, null);
  session.acceptReplay(next);
  assert.equal(session.confirmCandidate(previous.id), false);
});

test('expiry prevents pending data from becoming output even without a UI timer', () => {
  const { session, advance } = makeSession();
  session.setConsent(true); session.start();
  const token = session.queueReplay();
  advance(SESSION_WINDOW_MS);
  assert.equal(session.acceptReplay(token), false);
  assert.equal(session.snapshot().phase, 'off');
  assert.equal(session.snapshot().consent, false);
  assert.equal(session.snapshot().reason, 'expired');
});

test('clock rollback ends the session rather than extending its lifetime', () => {
  const { session, advance } = makeSession();
  session.setConsent(true); session.start();
  advance(-1);
  assert.equal(session.snapshot().phase, 'off');
  assert.equal(session.snapshot().reason, 'clock-changed');
});

test('live authorization and speech cannot be enabled by arbitrary flags', () => {
  const { session } = makeSession();
  session.approved = true;
  session.masterEnabled = true;
  assert.equal(session.requestLiveCapture({ approved: true, role: 'police' }).allowed, false);
  assert.equal(session.requestSpeech({ approved: true }).allowed, false);
});

test('metadata export contains provenance but no candidate or confirmed wording', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  session.acceptReplay(session.queueReplay());
  const text = session.snapshot().candidate.text;
  session.confirmCandidate(session.snapshot().candidate.id);
  const metadata = session.exportMetadata();
  assert.equal(metadata.evidenceKind, 'synthetic-control-preview');
  assert.equal(metadata.authorization, 'not-issued');
  assert.equal(JSON.stringify(metadata).includes(text), false);
  assert.equal('confirmedText' in metadata, false);
});

test('clear removes data while OFF without requiring an authorization service', () => {
  const { session } = makeSession();
  session.setConsent(true); session.start();
  session.acceptReplay(session.queueReplay());
  session.stop(); session.clear();
  assert.equal(session.snapshot().sessionId, null);
  assert.equal(session.snapshot().candidate, null);
  assert.equal(session.snapshot().consent, false);
});

test('invalid sources, nonboolean consent, and nonfinite volume are rejected', () => {
  const { session } = makeSession();
  assert.throws(() => session.setSource('thought-radio'), /source/i);
  assert.throws(() => session.setConsent('true'), /boolean/i);
  assert.throws(() => session.setVolume(NaN), /volume/i);
  session.setVolume(2); assert.equal(session.snapshot().volume, 1);
  session.setVolume(-1); assert.equal(session.snapshot().volume, 0);
});

test('snapshot changes cannot mutate the real session', () => {
  const { session } = makeSession();
  const snapshot = session.snapshot();
  snapshot.consent = true;
  assert.equal(session.snapshot().consent, false);
});
