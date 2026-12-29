import { readFile } from 'node:fs/promises';
import { verifySwitchPreRuns } from './verify-switch-preruns.mjs';

const pnpkPath = process.env.PNPK_PATH || 'bridge/skygrid-emergency-onramp.pnpk';
const pnpk = JSON.parse(await readFile(pnpkPath, 'utf8'));

const primary = pnpk.platforms?.cloudflare_worker;
const selection = pnpk.aura_core_ai_switch;
if (pnpk.sentinel !== 'fail_closed' || pnpk.mode !== 'controlled_pilot' ||
    selection?.enabled !== true || selection.selected_ramp_ref !== 'platforms.cloudflare_worker' ||
    primary?.primary !== true || primary.enabled !== true ||
    primary.domain !== 'https://api.skygrid-protocol.net') {
  console.error('Aura-Core AI ramp switch is not enabled in PNPK');
  process.exit(1);
}

let preRunVerification;
try {
  preRunVerification = await verifySwitchPreRuns(pnpk);
} catch (error) {
  console.error(JSON.stringify({
    ok: false,
    active_ramp: null,
    decision: 'fail_closed',
    reason: `switch_prerun_failed: ${error.message}`
  }, null, 2));
  process.exit(1);
}

function allowedRampHealthPayload(payload) {
  return Boolean(
    payload &&
    payload.ok === true &&
    payload.mode === 'controlled_pilot' &&
    payload.sentinel === 'fail_closed'
  );
}

async function checkRamp(name, ramp) {
  const url = new URL('/health.json', ramp.domain).toString();

  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
    const text = await response.text();
    let payload = null;

    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }

    const healthy = response.status === 200 && allowedRampHealthPayload(payload);

    return {
      name,
      url,
      status: response.status,
      healthy,
      payload
    };
  } catch (error) {
    return {
      name,
      url,
      status: 0,
      healthy: false,
      error: error.message
    };
  }
}

// Advisory health assessment only. Do not activate a route or fall back.
const result = await checkRamp('cloudflare_worker', primary);
console.log(JSON.stringify({
  ok: result.healthy,
  active_ramp: result.healthy ? result.name : null,
  ...(result.healthy ? { active_url: primary.domain, health_url: result.url } : {}),
  reason: result.healthy ? 'healthy PNPK-approved primary' : 'fail_closed_no_route_activation',
  pre_run_verification: preRunVerification,
  results: [result]
}, null, 2));
if (!result.healthy) process.exitCode = 2;
