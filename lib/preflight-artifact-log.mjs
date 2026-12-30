import { mkdirSync, lstatSync, openSync, writeFileSync, appendFileSync, closeSync, renameSync, rmSync } from 'node:fs';
import { dirname, basename, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const REPOSITORY = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;
const JOBS = new Set(['windows-msys2-preflight', 'operator-container-preflight', 'artifact-failure-retention']);
const REPORT_KINDS = new Set(['read_only_preflight', 'synthetic_failure_fixture']);
const STATES = new Set(['success', 'failure', 'cancelled', 'skipped']);
const ID = /^[a-zA-Z_][a-zA-Z0-9_-]{0,79}$/;

function requireField(condition, code) {
  if (!condition) throw new Error(code);
}

export function readCheckoutIdentity(cwd, env = process.env) {
  const childEnv = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR'].filter(name => env[name] !== undefined)
    .map(name => [name, env[name]]));
  const read = args => execFileSync('git', args, { cwd, env: childEnv, encoding: 'utf8',
    timeout: 5000, maxBuffer: 16384, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sha = read(['rev-parse', 'HEAD']);
  const remote = read(['config', '--local', '--get', 'remote.origin.url']);
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?\/?$/.exec(remote);
  requireField(match && REPOSITORY.test(match[1]), 'invalid_checkout_repository');
  requireField(/^[a-f0-9]{40}$/.test(sha), 'invalid_checkout_sha');
  return { repository: match[1], sha };
}

export function preflightRunContext(env, checkout) {
  requireField(typeof env.GITHUB_REPOSITORY === 'string' && REPOSITORY.test(env.GITHUB_REPOSITORY), 'invalid_repository');
  requireField(typeof env.GITHUB_RUN_ID === 'string' && /^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID), 'invalid_run_id');
  requireField(typeof env.GITHUB_RUN_ATTEMPT === 'string' && /^[1-9][0-9]{0,8}$/.test(env.GITHUB_RUN_ATTEMPT), 'invalid_run_attempt');
  requireField(typeof env.GITHUB_SHA === 'string' && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA), 'invalid_head_sha');
  requireField(JOBS.has(env.GITHUB_JOB), 'invalid_job');
  requireField(checkout && typeof checkout.repository === 'string' && REPOSITORY.test(checkout.repository) &&
    checkout.repository.toLowerCase() === env.GITHUB_REPOSITORY.toLowerCase(), 'checkout_repository_mismatch');
  requireField(checkout.sha === env.GITHUB_SHA, 'checkout_sha_mismatch');
  return {
    github_repository: env.GITHUB_REPOSITORY, github_event_sha: env.GITHUB_SHA,
    checkout_repository: checkout.repository, checkout_sha: checkout.sha,
    checkout_matches_github_context: true,
    run_id: env.GITHUB_RUN_ID, run_attempt: env.GITHUB_RUN_ATTEMPT, job: env.GITHUB_JOB,
    run_url: `https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`,
    artifact_name: `preflight-log-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}-${env.GITHUB_JOB}`
  };
}

export function parsePreflightJson(value, code) {
  requireField(typeof value === 'string' && Buffer.byteLength(value) <= 16384, code);
  try { return JSON.parse(value); } catch { throw new Error(code); }
}

function base(context, now, reportKind) {
  return {
    schema: 'skygrid.preflight-artifact-log.v1', report_kind: reportKind, created_at: now.toISOString(),
    source: 'GitHub Actions context and allowlisted step status fields only', context,
    scope: reportKind === 'synthetic_failure_fixture'
      ? 'Synthetic failure-retention fixture; not operational preflight evidence'
      : 'Preflight observations; no deployment or runtime acceptance evidence',
    production_readiness: 'HOLD',
    execution_allowed: false, deployment_allowed: false, wallet_signing_allowed: false,
    transaction_broadcast_allowed: false, provisioning_allowed: false,
    device_activation_allowed: false, production_failover_allowed: false,
    pnpk_u2: { required_independent_parties: 2, observed_release_acknowledgments: 0 },
    raw_console_logs_included: false, step_outputs_included: false
  };
}

export function createPreflightLog({ env, checkout, steps, expectedSteps, jobStatus,
  nodeVersion = process.version, now = new Date() }) {
  const context = preflightRunContext(env, checkout);
  const reportKind = env.SKYGRID_PREFLIGHT_REPORT_KIND || 'read_only_preflight';
  requireField(REPORT_KINDS.has(reportKind), 'invalid_report_kind');
  requireField((reportKind === 'synthetic_failure_fixture') ===
    (context.job === 'artifact-failure-retention'), 'report_kind_job_mismatch');
  const started = typeof env.SKYGRID_PREFLIGHT_STARTED_AT === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(env.SKYGRID_PREFLIGHT_STARTED_AT)
      ? new Date(env.SKYGRID_PREFLIGHT_STARTED_AT) : new Date(NaN);
  requireField(Number.isFinite(started.valueOf()) && started <= now, 'invalid_started_at');
  requireField(steps && typeof steps === 'object' && !Array.isArray(steps), 'invalid_step_statuses');
  requireField(Array.isArray(expectedSteps) && expectedSteps.length > 0 && expectedSteps.length <= 64 &&
    expectedSteps.every(id => typeof id === 'string' && ID.test(id)) &&
    new Set(expectedSteps).size === expectedSteps.length, 'invalid_expected_steps');
  const rows = expectedSteps.map(id => {
    const item = Object.hasOwn(steps, id) ? steps[id] : null;
    return {
      id, outcome: STATES.has(item?.outcome) ? item.outcome : 'not_reported',
      conclusion: STATES.has(item?.conclusion) ? item.conclusion : 'not_reported'
    };
  });
  const complete = rows.every(row => row.outcome !== 'not_reported' && row.conclusion !== 'not_reported');
  const observedFailure = rows.some(row => ['failure', 'cancelled'].includes(row.outcome) ||
    ['failure', 'cancelled'].includes(row.conclusion));
  const allSucceeded = rows.every(row => row.outcome === 'success' && row.conclusion === 'success');
  const runtimeNode = typeof nodeVersion === 'string' && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(nodeVersion)
    ? nodeVersion : 'unrecognized';
  const node24 = /^v24\./.test(runtimeNode);
  const reportedJobStatus = STATES.has(jobStatus) ? jobStatus : 'not_reported';
  const status = observedFailure || ['failure', 'cancelled'].includes(reportedJobStatus)
    ? 'reported_failure' : complete && allSucceeded && reportedJobStatus === 'success' && node24
      ? reportKind === 'synthetic_failure_fixture' ? 'synthetic_fixture_complete' : 'reported_preflight_success'
      : 'evidence_incomplete';
  return {
    ...base(context, now, reportKind), started_at: started.toISOString(), finished_at: now.toISOString(),
    runtime_node: runtimeNode, node24_verified: node24,
    status, reported_job_status: reportedJobStatus,
    expected_steps: expectedSteps.length, statuses_complete: complete, steps: rows,
    upload_result_verified: false
  };
}

export function createPreflightErrorLog(env, checkout, now = new Date()) {
  let context = null;
  try { context = preflightRunContext(env, checkout); } catch { /* Never retain rejected context input. */ }
  const reportKind = env.SKYGRID_PREFLIGHT_REPORT_KIND === 'synthetic_failure_fixture'
    ? 'synthetic_failure_fixture' : 'read_only_preflight';
  return {
    ...base(context, now, reportKind), status: 'evidence_error', error: 'preflight_log_input_or_write_failed',
    reported_job_status: 'not_reported', statuses_complete: false, steps: [],
    upload_result_verified: false
  };
}

export function appendPreflightStartedAt(environmentFile, output, timestamp) {
  requireField(typeof environmentFile === 'string' && isAbsolute(environmentFile), 'invalid_environment_file');
  requireField(typeof output === 'string' && isAbsolute(output), 'absolute_output_path_required');
  const canonical = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
  requireField(canonical(environmentFile) !== canonical(output), 'environment_output_path_collision');
  const metadata = lstatSync(environmentFile);
  requireField(metadata.isFile() && !metadata.isSymbolicLink(), 'invalid_environment_file');
  requireField(typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(timestamp) &&
    Number.isFinite(Date.parse(timestamp)) && new Date(timestamp).toISOString() === timestamp, 'invalid_generated_timestamp');
  // The key is constant and the value is a generated, validated ISO timestamp.
  // A leading LF prevents concatenation with an existing unterminated line.
  appendFileSync(environmentFile, `\nSKYGRID_PREFLIGHT_STARTED_AT=${timestamp}\n`, { encoding: 'utf8' });
}

export function formatPreflightSummary(report) {
  const synthetic = report.report_kind === 'synthetic_failure_fixture';
  const context = report.context;
  const lines = [
    '## SKYGRID Protocol preflight evidence', '',
    synthetic ? '**SYNTHETIC FAILURE FIXTURE — not operational preflight evidence.**'
      : '**Read-only preflight observations.**', '',
    '**Production readiness: HOLD. No deployment, signing or execution authority.**', '',
    `Reported status: \`${report.status}\``, '',
    '| Field | Observation |', '| --- | --- |',
    `| Caller repository | ${context?.github_repository ?? 'unavailable'} |`,
    `| Actual checkout repository | ${context?.checkout_repository ?? 'unavailable'} |`,
    `| Actual checkout SHA | ${context?.checkout_sha ?? 'unavailable'} |`,
    `| GitHub event SHA | ${context?.github_event_sha ?? 'unavailable'} |`,
    `| Run / attempt / job | ${context?.run_id ?? 'unavailable'} / ${context?.run_attempt ?? 'unavailable'} / ${context?.job ?? 'unavailable'} |`,
    `| Node runtime | ${report.runtime_node ?? 'unavailable'} |`,
    `| Initialized | ${report.started_at ?? 'unavailable'} |`,
    `| Finished | ${report.finished_at ?? 'unavailable'} |`, '',
    '| Required step | Outcome | Conclusion |', '| --- | --- | --- |',
    ...report.steps.map(row => `| ${row.id} | ${row.outcome} | ${row.conclusion} |`), '',
    'Raw console, environment dumps and step outputs are excluded. Upload verification follows this report.', ''
  ];
  return lines.join('\n');
}

export function appendPreflightSummary(summaryFile, output, report) {
  requireField(typeof summaryFile === 'string' && isAbsolute(summaryFile), 'invalid_summary_file');
  const canonical = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
  requireField(canonical(summaryFile) !== canonical(output), 'summary_output_path_collision');
  try {
    const metadata = lstatSync(summaryFile);
    requireField(metadata.isFile() && !metadata.isSymbolicLink(), 'invalid_summary_file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  appendFileSync(summaryFile, '\n' + formatPreflightSummary(report), { encoding: 'utf8' });
}

export function writePreflightLog(output, report, { protectedFiles = [] } = {}) {
  requireField(typeof output === 'string' && isAbsolute(output), 'absolute_output_path_required');
  const canonical = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
  requireField(!protectedFiles.some(value => typeof value === 'string' && isAbsolute(value) &&
    canonical(value) === canonical(output)), 'protected_output_path_collision');
  const directory = dirname(output);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  requireField(!lstatSync(directory).isSymbolicLink(), 'output_directory_symlink_rejected');
  try {
    requireField(lstatSync(output).isFile() && !lstatSync(output).isSymbolicLink(), 'output_file_rejected');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = join(directory, `.${basename(output)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = openSync(temporary, 'wx', 0o600);
    writeFileSync(handle, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8' });
    closeSync(handle); handle = undefined;
    renameSync(temporary, output);
  } finally {
    if (handle !== undefined) closeSync(handle);
    rmSync(temporary, { force: true });
  }
}
