import { appendPreflightStartedAt, appendPreflightSummary, createPreflightLog, createPreflightErrorLog, parsePreflightJson, readCheckoutIdentity, writePreflightLog } from '../lib/preflight-artifact-log.mjs';

const initialize = process.argv.length === 5 && process.argv[2] === '--initialize' && process.argv[3] === '--output';
const finalize = process.argv.length === 4 && process.argv[2] === '--output';
if (!initialize && !finalize) {
  console.error('Usage: node scripts/write-preflight-artifact-log.mjs [--initialize] --output absolute-path.json');
  process.exitCode = 2;
} else {
  const output = process.argv[initialize ? 4 : 3];
  const protectedFiles = [process.env.GITHUB_ENV, process.env.GITHUB_STEP_SUMMARY];
  let checkout;
  try {
    checkout = readCheckoutIdentity(process.cwd());
    const now = new Date();
    const startedAt = initialize ? now.toISOString() : process.env.SKYGRID_PREFLIGHT_STARTED_AT;
    const report = createPreflightLog({
      env: { ...process.env, SKYGRID_PREFLIGHT_STARTED_AT: startedAt }, checkout, now,
      steps: initialize ? {} : parsePreflightJson(process.env.SKYGRID_PREFLIGHT_STEPS_JSON, 'invalid_step_statuses'),
      expectedSteps: parsePreflightJson(process.env.SKYGRID_PREFLIGHT_EXPECTED_STEPS_JSON, 'invalid_expected_steps'),
      jobStatus: initialize ? undefined : process.env.SKYGRID_PREFLIGHT_JOB_STATUS
    });
    report.phase = initialize ? 'initialized' : 'finalized';
    writePreflightLog(output, report, { protectedFiles });
    if (initialize) appendPreflightStartedAt(process.env.GITHUB_ENV, output, startedAt);
    if (!initialize && process.env.GITHUB_STEP_SUMMARY) {
      appendPreflightSummary(process.env.GITHUB_STEP_SUMMARY, output, report);
    }
    console.log(initialize ? 'Preflight status log initialized; production readiness remains HOLD.'
      : 'Preflight status log written; production readiness remains HOLD.');
    if (!initialize && report.status !== 'reported_preflight_success') process.exitCode = 1;
  } catch {
    // Replace any older successful report with a fresh, non-authorizing error.
    // Never copy invalid environment values, provider output or exceptions.
    try { writePreflightLog(output, createPreflightErrorLog(process.env, checkout), { protectedFiles }); } catch { /* Upload must fail if the log cannot be written. */ }
    console.error('HOLD: preflight status log could not be completed.');
    process.exitCode = 1;
  }
}
