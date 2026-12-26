// Local inventory only when explicitly run. No host ID, IP address, device
// name or disk paths leave the process. No worker is installed or activated.
import { availableParallelism, freemem, totalmem } from 'node:os';
import { statfsSync, writeFileSync } from 'node:fs';
import { ceilings } from '../lib/capacity.mjs';
import { packet } from '../lib/evidence.mjs';

try {
  const [consent, kind, out] = process.argv.slice(2);
  if (
    process.argv.length !== 5 ||
    consent !== '--owner-review' ||
    !['device', 'server'].includes(kind) ||
    !out
  )
    throw Error();
  const fs = statfsSync('.');
  const limits = ceilings({
    cpu: availableParallelism(),
    totalMiB: Math.floor(totalmem() / 1048576),
    freeMiB: Math.floor(freemem() / 1048576),
    freeGB: Math.floor((fs.bavail * fs.bsize) / 1e9),
    systemDisk: true,
    freeGpuMiB: 0,
  });
  const receipt = packet({
    kind: 'owner-draft',
    equipment: kind,
    advisoryCeilings: limits,
    inventorySource: 'local_snapshot',
    manualReview: [
      'hardware_control',
      'inventory_accuracy',
      'idle_only',
      'system_disk_protected',
      'owner_limits',
      'operator_review',
      'separate_activation_grant',
    ],
    idleVerified: false,
    consentVerified: false,
    availableForLease: false,
    allowedToExecute: false,
  });
  writeFileSync(out, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Saved a private inventory estimate. No equipment is enrolled.');
} catch {
  console.error('Use --owner-review device|server and a new local filename. No offer was activated.');
  process.exitCode = 1;
}
