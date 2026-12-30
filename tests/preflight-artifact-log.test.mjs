import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { appendPreflightStartedAt, createPreflightLog, formatPreflightSummary, preflightRunContext, writePreflightLog } from '../lib/preflight-artifact-log.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ENV = { GITHUB_REPOSITORY: 'MVPuknowme/Aura-core', GITHUB_RUN_ID: '123456789',
  GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'a'.repeat(40), GITHUB_JOB: 'operator-container-preflight',
  SKYGRID_PREFLIGHT_STARTED_AT: '2026-12-27T00:00:00.000Z' };
const CHECKOUT = { repository: ENV.GITHUB_REPOSITORY, sha: ENV.GITHUB_SHA };
const steps = { install: { outcome: 'success', conclusion: 'success' }, test: { outcome: 'success', conclusion: 'success' } };
const log = (extra = {}) => createPreflightLog({ env: ENV, checkout: CHECKOUT,
  steps, expectedSteps: ['install', 'test'], jobStatus: 'success', ...extra });

function held(report) {
  assert.equal(report.production_readiness, 'HOLD');
  for (const name of ['execution_allowed', 'deployment_allowed', 'wallet_signing_allowed',
    'transaction_broadcast_allowed', 'provisioning_allowed', 'device_activation_allowed', 'production_failover_allowed']) {
    assert.equal(report[name], false);
  }
  assert.equal(report.pnpk_u2.required_independent_parties, 2);
  assert.equal(report.pnpk_u2.observed_release_acknowledgments, 0);
  assert.equal(report.upload_result_verified, false);
}

test('status log binds run, attempt, commit and distinct job artifact names without release authority', () => {
  const report = log();
  assert.equal(report.status, 'reported_preflight_success');
  assert.equal(report.context.artifact_name, 'preflight-log-123456789-2-operator-container-preflight');
  const windows = preflightRunContext({ ...ENV, GITHUB_JOB: 'windows-msys2-preflight' }, CHECKOUT);
  assert.notEqual(windows.artifact_name, report.context.artifact_name);
  assert.equal(report.context.checkout_sha, ENV.GITHUB_SHA);
  held(report);
});

test('reusable caller identity is retained without assuming the callee repository or PR head', () => {
  const repository = 'fixture-owner/caller-repository';
  const report = log({ env: { ...ENV, GITHUB_REPOSITORY: repository },
    checkout: { ...CHECKOUT, repository } });
  assert.equal(report.context.github_repository, repository);
  assert.equal(report.context.checkout_repository, repository);
  assert.equal(report.context.github_event_sha, report.context.checkout_sha);
  assert.match(report.context.run_url, /fixture-owner\/caller-repository/);
  assert.equal(report.context.workflow_definition_ref, undefined);
  assert.equal(report.context.pr_head_sha, undefined);
});

test('checkout repository or SHA mismatch is rejected before claiming source binding', () => {
  for (const checkout of [{ ...CHECKOUT, repository: 'fixture-owner/other' },
    { ...CHECKOUT, sha: 'b'.repeat(40) }, null]) {
    assert.throws(() => log({ checkout }), /checkout_(repository|sha)_mismatch/);
  }
});

test('Node runtime is recorded and non-24 runtime never establishes preflight success', () => {
  const actual = log();
  assert.equal(actual.runtime_node, process.version);
  assert.equal(actual.node24_verified, process.versions.node.startsWith('24.'));
  for (const nodeVersion of ['v22.0.0', 'v26.0.0', 'fixture-private-value']) {
    const report = log({ nodeVersion });
    assert.equal(report.status, 'evidence_incomplete');
    assert.equal(report.node24_verified, false);
    assert.doesNotMatch(JSON.stringify(report), /fixture-private-value/); held(report);
  }
});

test('initialization timestamp is required, ordered and reported independently of source identity', () => {
  const now = new Date('2026-12-27T01:00:00.000Z');
  const report = log({ now });
  assert.equal(report.started_at, ENV.SKYGRID_PREFLIGHT_STARTED_AT);
  assert.equal(report.finished_at, now.toISOString());
  for (const value of ['', 'fixture-private-value', '2026-12-27T02:00:00.000Z']) {
    assert.throws(() => log({ now, env: { ...ENV, SKYGRID_PREFLIGHT_STARTED_AT: value } }), /invalid_started_at/);
  }
});

test('only explicit step IDs and status enums are retained; outputs and unrelated data disappear', () => {
  const marker = 'fixture-private-value-must-disappear';
  const report = log({ env: { ...ENV, PRIVATE_TEST_VALUE: marker }, steps: {
    ...steps, install: { ...steps.install, outputs: { token: marker }, raw: marker },
    unexpected: { outcome: marker, outputs: { private: marker } }
  } });
  assert.doesNotMatch(JSON.stringify(report), /fixture-private-value|token|unexpected|PRIVATE_TEST_VALUE/);
  assert.deepEqual(report.steps.map(row => row.id), ['install', 'test']);
});

test('continued failure and cancellation are retained even when job or conclusion says success', () => {
  for (const state of ['failure', 'cancelled']) {
    const report = log({ steps: { ...steps, test: { outcome: state, conclusion: 'success' } } });
    assert.equal(report.status, 'reported_failure'); held(report);
  }
});

test('missing, skipped or unrecognized outcomes cannot establish preflight success', () => {
  for (const status of [{}, { test: { outcome: 'skipped', conclusion: 'skipped' } },
    { test: { outcome: 'fixture-private-value-must-disappear', conclusion: 'success' } }]) {
    const report = log({ steps: status });
    assert.equal(report.status, 'evidence_incomplete');
    assert.doesNotMatch(JSON.stringify(report), /fixture-private-value/); held(report);
  }
});

test('empty or duplicate expected suite selections are rejected', () => {
  for (const expectedSteps of [[], ['test', 'test'], ['../private'], null]) {
    assert.throws(() => log({ expectedSteps }), /invalid_expected_steps/);
  }
});

test('unrecognized run, SHA, repository and job context is rejected without echoing input', () => {
  for (const extra of [{ GITHUB_RUN_ID: 'invalid-private-value' }, { GITHUB_RUN_ATTEMPT: '0' },
    { GITHUB_SHA: 'main' }, { GITHUB_REPOSITORY: '../private' }, { GITHUB_JOB: '../private' }]) {
    assert.throws(() => preflightRunContext({ ...ENV, ...extra }, CHECKOUT), error =>
      /^invalid_/.test(error.message) && !error.message.includes('private'));
  }
});

test('atomic writer replaces a stale report and leaves no temporary siblings', () => {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-log-'));
  try {
    const output = join(directory, 'preflight-log.json');
    writeFileSync(output, '{"status":"stale-success"}');
    writePreflightLog(output, log());
    assert.equal(JSON.parse(readFileSync(output)).context.run_attempt, '2');
    assert.deepEqual(readdirSync(directory), ['preflight-log.json']);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('writer rejects symlink targets and leaves their destination unchanged', () => {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-log-'));
  try {
    const target = join(directory, 'unrelated.txt'), output = join(directory, 'preflight-log.json');
    writeFileSync(target, 'untouched'); symlinkSync(target, output);
    assert.throws(() => writePreflightLog(output, log()), /output_file_rejected/);
    assert.equal(readFileSync(target, 'utf8'), 'untouched');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('report writer protects command files and timestamp appender rejects injected values', () => {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-env-'));
  try {
    const commands = join(directory, 'commands'), output = join(directory, 'report.json');
    writeFileSync(commands, 'untouched');
    assert.throws(() => writePreflightLog(commands, log(), { protectedFiles: [commands] }), /protected_output_path_collision/);
    assert.throws(() => appendPreflightStartedAt(commands, output,
      '2026-12-27T00:00:00.000Z\nINJECTED_ENV=not-allowed'), /invalid_generated_timestamp/);
    assert.equal(readFileSync(commands, 'utf8'), 'untouched');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('summary formats only report observations and clearly distinguishes the synthetic fixture', () => {
  const marker = 'fixture-private-value-must-disappear';
  const report = log();
  const summary = formatPreflightSummary({ ...report, raw: marker, outputs: { token: marker }, environment: marker });
  assert.match(summary, /Read-only preflight observations/);
  assert.match(summary, /Production readiness: HOLD/);
  assert.match(summary, /\| install \| success \| success \|/);
  assert.doesNotMatch(summary, /fixture-private-value|token/);
  const fixture = log({ env: { ...ENV, GITHUB_JOB: 'artifact-failure-retention',
    SKYGRID_PREFLIGHT_REPORT_KIND: 'synthetic_failure_fixture' } });
  assert.match(formatPreflightSummary(fixture), /SYNTHETIC FAILURE FIXTURE/);
});

function runCli(extra = {}, remote = 'https://github.com/MVPuknowme/Aura-core.git', initialize = false) {
  const directory = mkdtempSync(join(tmpdir(), 'preflight-log-cli-'));
  try {
    const output = join(directory, 'preflight-log.json');
    const environmentFile = join(directory, 'github-env');
    const summaryFile = join(directory, 'step-summary');
    writeFileSync(output, '{"status":"stale-success"}');
    writeFileSync(environmentFile, 'PRESERVED=fixture-prior-value');
    const clean = { PATH: process.env.PATH ?? '' };
    const git = args => {
      const result = spawnSync('git', args, { cwd: directory, env: clean, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git(['init', '-q']);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'synthetic source']);
    git(['remote', 'add', 'origin', remote]);
    const env = { ...clean, ...ENV, GITHUB_SHA: git(['rev-parse', 'HEAD']), GITHUB_ENV: environmentFile,
      GITHUB_STEP_SUMMARY: summaryFile,
      SKYGRID_PREFLIGHT_STEPS_JSON: JSON.stringify(steps),
      SKYGRID_PREFLIGHT_EXPECTED_STEPS_JSON: JSON.stringify(['install', 'test']),
      SKYGRID_PREFLIGHT_JOB_STATUS: 'success', ...extra };
    const args = [join(ROOT, 'scripts/write-preflight-artifact-log.mjs'),
      ...(initialize ? ['--initialize'] : []), '--output', output];
    const result = spawnSync(process.execPath, args,
      { cwd: directory, env, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return { result, report: JSON.parse(readFileSync(output, 'utf8')),
      environmentFile: readFileSync(environmentFile, 'utf8'),
      stepSummary: existsSync(summaryFile) ? readFileSync(summaryFile, 'utf8') : '' };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('real CLI writes allowlisted evidence with no ambient credentials', () => {
  const { result, report, stepSummary } = runCli();
  assert.equal(result.status, 0); assert.equal(report.status, 'reported_preflight_success'); held(report);
  assert.match(stepSummary, /Production readiness: HOLD/);
  assert.equal(report.phase, 'finalized');
});

test('final CLI summary is optional locally and a missing path can be created when supplied', () => {
  const { result, report, stepSummary } = runCli({ GITHUB_STEP_SUMMARY: undefined });
  assert.equal(result.status, 0); assert.equal(report.status, 'reported_preflight_success');
  assert.equal(stepSummary, '');
  const created = runCli();
  assert.match(created.stepSummary, /Actual checkout SHA/);
});

test('summary-write failure replaces a successful report with fresh ERROR/HOLD', () => {
  for (const summary of ['relative-unapproved-summary-file', tmpdir()]) {
    const { result, report } = runCli({ GITHUB_STEP_SUMMARY: summary });
    assert.equal(result.status, 1); assert.equal(report.status, 'evidence_error'); held(report);
    assert.doesNotMatch(result.stderr + JSON.stringify(report), /relative-unapproved-summary-file|stale-success/);
  }
});

test('real initialize CLI replaces stale success with source-bound incomplete evidence and generated timestamp', () => {
  const { result, report, environmentFile, stepSummary } = runCli({
    SKYGRID_PREFLIGHT_STARTED_AT: 'fixture-private-value\nINJECTED_ENV=not-allowed',
    SKYGRID_PREFLIGHT_STEPS_JSON: 'fixture-private-value', SKYGRID_PREFLIGHT_JOB_STATUS: 'success'
  }, undefined, true);
  assert.equal(result.status, 0); assert.equal(report.status, 'evidence_incomplete');
  assert.equal(report.phase, 'initialized'); assert.equal(report.statuses_complete, false);
  assert.equal(report.context.checkout_sha, report.context.github_event_sha);
  assert.ok(report.steps.every(row => row.outcome === 'not_reported' && row.conclusion === 'not_reported'));
  assert.equal(report.started_at, report.created_at);
  assert.equal(report.finished_at, report.created_at);
  assert.equal(stepSummary, '');
  assert.equal(environmentFile, `PRESERVED=fixture-prior-value\nSKYGRID_PREFLIGHT_STARTED_AT=${report.started_at}\n`);
  assert.doesNotMatch(result.stdout + result.stderr + JSON.stringify(report) + environmentFile,
    /fixture-private-value|INJECTED_ENV|stale-success/); held(report);
});

test('initialize still validates required steps and fails closed when GITHUB_ENV cannot be appended', () => {
  for (const extra of [{ SKYGRID_PREFLIGHT_EXPECTED_STEPS_JSON: '[]' },
    { GITHUB_ENV: 'relative-unapproved-environment-file' }]) {
    const { result, report, environmentFile } = runCli(extra, undefined, true);
    assert.equal(result.status, 1); assert.equal(report.status, 'evidence_error'); held(report);
    assert.equal(environmentFile, 'PRESERVED=fixture-prior-value');
    assert.doesNotMatch(JSON.stringify(report), /stale-success|relative-unapproved/);
  }
});

test('synthetic initialization keeps its distinct fixture identity and never reports successful preflight', () => {
  const { result, report } = runCli({ GITHUB_JOB: 'artifact-failure-retention',
    SKYGRID_PREFLIGHT_REPORT_KIND: 'synthetic_failure_fixture' }, undefined, true);
  assert.equal(result.status, 0); assert.equal(report.status, 'evidence_incomplete');
  assert.equal(report.report_kind, 'synthetic_failure_fixture');
  assert.equal(report.phase, 'initialized'); held(report);
});

test('real CLI retains a failed step report and returns a blocking exit code', () => {
  const { result, report } = runCli({ SKYGRID_PREFLIGHT_STEPS_JSON:
    JSON.stringify({ ...steps, test: { outcome: 'failure', conclusion: 'success' } }) });
  assert.equal(result.status, 1); assert.equal(report.status, 'reported_failure');
  assert.equal(report.report_kind, 'read_only_preflight'); held(report);
});

test('synthetic failure-retention profile is explicit, source-bound and never successful preflight', () => {
  const env = { ...ENV, GITHUB_JOB: 'artifact-failure-retention',
    SKYGRID_PREFLIGHT_REPORT_KIND: 'synthetic_failure_fixture' };
  const success = log({ env });
  assert.equal(success.status, 'synthetic_fixture_complete');
  assert.equal(success.report_kind, 'synthetic_failure_fixture');
  assert.match(success.scope, /Synthetic/); held(success);
  assert.throws(() => log({ env: { ...env, SKYGRID_PREFLIGHT_REPORT_KIND: '' } }), /report_kind_job_mismatch/);
  assert.throws(() => log({ env: { ...ENV, SKYGRID_PREFLIGHT_REPORT_KIND: 'fixture-private-value' } }), /invalid_report_kind/);
});

test('real synthetic failure CLI writes FAIL/HOLD with matching fixture kind and exit 1', () => {
  const ok = { outcome: 'success', conclusion: 'success' };
  const { result, report } = runCli({ GITHUB_JOB: 'artifact-failure-retention',
    SKYGRID_PREFLIGHT_REPORT_KIND: 'synthetic_failure_fixture',
    SKYGRID_PREFLIGHT_EXPECTED_STEPS_JSON: JSON.stringify(['checkout', 'node', 'simulated_gate']),
    SKYGRID_PREFLIGHT_STEPS_JSON: JSON.stringify({ checkout: ok, node: ok,
      simulated_gate: { outcome: 'failure', conclusion: 'success' } }) });
  assert.equal(result.status, 1); assert.equal(report.status, 'reported_failure');
  assert.equal(report.report_kind, 'synthetic_failure_fixture');
  assert.equal(report.context.job, 'artifact-failure-retention');
  assert.equal(report.context.checkout_sha, report.context.github_event_sha); held(report);
});

test('CLI malformed or oversized status input replaces stale success with fresh ERROR/HOLD', () => {
  for (const value of ['{fixture-private-value', 'x'.repeat(16385)]) {
    const { result, report } = runCli({ SKYGRID_PREFLIGHT_STEPS_JSON: value });
    assert.equal(result.status, 1); assert.equal(report.status, 'evidence_error'); held(report);
    assert.doesNotMatch(result.stderr + JSON.stringify(report), /fixture-private-value|stale-success/);
  }
});

test('CLI invalid context writes a generic error without retaining the rejected values', () => {
  const { result, report } = runCli({ GITHUB_JOB: 'fixture-private-value' });
  assert.equal(result.status, 1); assert.equal(report.context, null);
  assert.equal(report.status, 'evidence_error'); held(report);
  assert.doesNotMatch(result.stderr + JSON.stringify(report), /fixture-private-value/);
});

test('real CLI rejects a different measured checkout or credential-bearing remote without exposing it', () => {
  for (const options of [{ env: { GITHUB_SHA: 'b'.repeat(40) } },
    { env: {}, remote: 'https://fixture-private-value@github.com/MVPuknowme/Aura-core.git' }]) {
    const { result, report } = runCli(options.env, options.remote);
    assert.equal(result.status, 1); assert.equal(report.context, null);
    assert.equal(report.status, 'evidence_error'); held(report);
    assert.doesNotMatch(result.stderr + JSON.stringify(report), /fixture-private-value/);
  }
});
