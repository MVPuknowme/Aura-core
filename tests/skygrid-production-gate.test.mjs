import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { evaluateGate9, runnerGate9, signingBytes } from '../lib/skygrid-production-gate.mjs';

const now = 1800000000000;
const roles = ['sender', 'receiver', 'production'];
const keys = Object.fromEntries(roles.map(role => [role, generateKeyPairSync('ed25519')]));

function fixture() {
  const context = {
    repository: 'MVPuknowme/Aura-core', ref: 'refs/heads/MVPuknowme',
    sha: 'a'.repeat(40), workflow: 'cloudflare-worker.yml', runNumber: '123', runAttempt: '1',
  };
  const trust = {};
  const evidence = { u: 2, expiresAt: now + 60000 };
  for (const [i, role] of roles.entries()) {
    const id = 'id' + (i + 1);
    trust[role] = { id, publicKey: keys[role].publicKey.export({ type: 'spki', format: 'pem' }) };
    evidence[role] = { id, at: now - (3 - i) * 1000 };
  }
  return { context, trust, evidence, now };
}

// Generate synthetic approvals in order, without relying on any operator key or service.
function signed(input = fixture(), signers = {}) {
  const { context, evidence } = input;
  for (const role of roles) {
    const bytes = signingBytes(context, evidence, role);
    evidence[role].signature = sign(null, bytes, keys[signers[role] ?? role].privateKey).toString('base64');
  }
  return input;
}

function check(input, expected = 'HOLD', label = '') {
  const result = evaluateGate9(input);
  assert.equal(result.executionAllowed, false, label);
  assert.equal(result.decision, expected, label);
}

test('two attestations followed by one production signature pass evidence review only', () => {
  check(signed(), 'PASS');
});

test('each role requires a trusted identity, a signature and the matching key', () => {
  for (const role of roles) {
    const missing = signed();
    delete missing.evidence[role];
    check(missing, 'HOLD', role);
    const unsigned = signed();
    delete unsigned.evidence[role].signature;
    check(unsigned, 'HOLD', role);
    const unknown = signed();
    delete unknown.trust[role];
    check(unknown, 'HOLD', role);
    const wrong = role === 'sender' ? 'receiver' : 'sender';
    check(signed(fixture(), { [role]: wrong }), 'HOLD', role);
  }
  check({ ...signed(), trust: undefined });
});

test('shared identities or keys cannot occupy independent roles even with valid signatures', () => {
  for (const [a, b] of [['sender', 'receiver'], ['production', 'sender'], ['production', 'receiver']]) {
    const sameId = fixture();
    sameId.evidence[a].id = sameId.trust[a].id = sameId.trust[b].id;
    check(signed(sameId), 'HOLD', a + ' shares identity with ' + b);
    const sameKey = fixture();
    sameKey.trust[a].publicKey = sameKey.trust[b].publicKey;
    check(signed(sameKey, { [a]: b }), 'HOLD', a + ' shares key with ' + b);
  }
});

test('PNPK u=2 and exactly one final signature are mandatory', () => {
  for (const u of [1, 3, '2', undefined]) {
    const input = fixture();
    input.evidence.u = u;
    check(signed(input));
  }
  const extra = signed();
  extra.evidence.secondProduction = { ...extra.evidence.production };
  check(extra);
  const array = signed();
  array.evidence.production = [array.evidence.production, array.evidence.production];
  check(array);
});

test('production must follow both parties strictly and cannot be in the future', () => {
  for (const at of [now - 4000, now - 3000, now - 2500, now - 2000, now + 1]) {
    const input = fixture();
    input.evidence.production.at = at;
    check(signed(input), 'HOLD', String(at));
  }
  const laterSender = fixture();
  laterSender.evidence.sender.at = laterSender.evidence.production.at;
  check(signed(laterSender));
});

test('expiry is exclusive and the 15 minute window starts at the earliest attestation', () => {
  for (const expiresAt of [now - 1, now, now - 3000 + 900001]) {
    const input = fixture();
    input.evidence.expiresAt = expiresAt;
    check(signed(input), 'HOLD', String(expiresAt));
  }
  const boundary = fixture();
  boundary.evidence.expiresAt = boundary.evidence.sender.at + 900000;
  check(signed(boundary), 'PASS');
});

test('signed approvals cannot be replayed in a different release context', () => {
  const changes = {
    runNumber: '124', runAttempt: '2', sha: 'b'.repeat(40), workflow: 'cloudflare-worker.fixed.yml',
    repository: 'another/Aura-core', ref: 'refs/heads/master',
  };
  for (const [field, value] of Object.entries(changes)) {
    const input = signed();
    input.context[field] = value;
    check(input, 'HOLD', field);
  }
  const wrongRef = fixture();
  wrongRef.context.ref = 'refs/heads/feature/test';
  check(signed(wrongRef));
  const rerun = fixture();
  rerun.context.runAttempt = '2';
  check(signed(rerun));
});

test('altered expiry, signer, time or signature fails verification', () => {
  const longer = signed();
  longer.evidence.expiresAt++;
  check(longer);
  for (const role of roles) {
    const changedId = signed();
    changedId.evidence[role].id += '-changed';
    check(changedId);
    const changedTime = signed();
    changedTime.evidence[role].at++;
    check(changedTime);
    const damaged = signed();
    const bytes = Buffer.from(damaged.evidence[role].signature, 'base64');
    bytes[0] ^= 1;
    damaged.evidence[role].signature = bytes.toString('base64');
    check(damaged);
  }
});

test('the final signature binds both exact attestation signatures', () => {
  for (const role of ['sender', 'receiver']) {
    const { context, evidence } = signed();
    const before = signingBytes(context, evidence, 'production');
    const changed = Buffer.from(evidence[role].signature, 'base64');
    changed[0] ^= 1;
    evidence[role].signature = changed.toString('base64');
    assert.notDeepEqual(signingBytes(context, evidence, 'production'), before, role);

    // Replace the attestation with a valid one without refreshing production approval.
    const fresh = fixture();
    fresh.evidence[role].at--;
    const stale = signed(fresh);
    stale.evidence.production.signature = evidence.production.signature;
    check(stale, 'HOLD', role);
  }
});

test('runner uses its workflow identity and fails closed on missing or malformed input', (t) => {
  t.mock.method(Date, 'now', () => now);
  const { context, trust, evidence } = signed();
  const env = {
    GITHUB_REPOSITORY: context.repository, GITHUB_REF: context.ref, GITHUB_SHA: context.sha,
    GITHUB_RUN_NUMBER: context.runNumber, GITHUB_RUN_ATTEMPT: context.runAttempt,
    GITHUB_WORKFLOW_REF: context.repository + '/.github/workflows/' + context.workflow + '@' + context.ref,
    SKYGRID_RELEASE_TRUST: JSON.stringify(trust), SKYGRID_RELEASE_EVIDENCE: JSON.stringify(evidence),
  };
  const result = runnerGate9(env);
  assert.equal(result.decision, 'PASS');
  assert.equal(result.executionAllowed, false);
  for (const changes of [
    { GITHUB_WORKFLOW_REF: env.GITHUB_WORKFLOW_REF + '-other' },
    { GITHUB_RUN_ATTEMPT: '2' }, { SKYGRID_RELEASE_TRUST: undefined }, { SKYGRID_RELEASE_EVIDENCE: '{' },
  ]) {
    const rejected = runnerGate9({ ...env, ...changes });
    assert.equal(rejected.decision, 'HOLD');
    assert.equal(rejected.executionAllowed, false);
  }
});
