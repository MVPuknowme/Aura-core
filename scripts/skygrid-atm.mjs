import { diagnoseAtm, probeAtmProvider, prepareFiatIntent, prepareBridgeIntent } from '../lib/skygrid-atm.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const [action = 'diagnose', ...args] = process.argv.slice(2);
let output;
if (action === 'diagnose' && args.length === 0) {
  let sdkInstalled = false;
  try { require.resolve('@allbridge/bridge-core-sdk'); sdkInstalled = true; } catch {}
  output = diagnoseAtm(process.env, { sdkInstalled });
} else if (action === 'probe' && args.length >= 1 &&
  args.slice(1).every(a => ['--allow-provider-read', '--allow-live-read', '--show-balances'].includes(a))) {
  output = await probeAtmProvider(args[0], process.env, {
    allowProviderRequest: args.includes('--allow-provider-read'),
    allowLiveRead: args.includes('--allow-live-read'),
    showBalances: args.includes('--show-balances'),
  });
} else if (action === 'bridge-plan' && args.length === 1) {
  output = prepareBridgeIntent(process.env, args[0]);
} else if (action === 'plan' && args.length === 4) {
  const [operation, source, destination, amountUsdMinor] = args;
  output = prepareFiatIntent({ operation, source, destination, amountUsdMinor });
} else {
  console.error('Usage: diagnose | probe <stripe|chime|sofi|allbridge_core> --allow-provider-read [--allow-live-read] [--show-balances] | plan <deposit|withdrawal|cashout> <source> <destination> <USD cents> | bridge-plan <atomic token units>');
  process.exit(1);
}
console.log(JSON.stringify(output, null, 2));
if (output.status === 'HOLD' || output.providers?.some(p => p.status === 'HOLD')) process.exitCode = 2;
