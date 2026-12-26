import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';
import { plan } from '../lib/capacity.mjs';
import { verify } from '../lib/evidence.mjs';

if (process.argv.length !== 4 || process.argv[2] !== '--out' || !process.argv[3].trim())
  throw new Error('Use --out with a new directory.');
const out = resolve(process.argv[3]);
mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
mkdirSync(out, { mode: 0o700 });
const scenarios = [
  ['01-device', 'healthy', [], 'PRIMARY', 'mock-device-01'],
  ['02-degraded', 'degraded', [], 'BACKUP', 'mock-server-01'],
  ['03-outage', 'down', [], 'BACKUP', 'mock-server-01'],
  ['04-unknown', 'unknown', [], 'HOLD', null],
  ['05-total-loss', 'all_down', [], 'HOLD', null],
  ['06-cpu-ram', 'healthy', ['cpu', 'memory'], 'BACKUP', 'mock-server-01'],
  ['07-gpu-storage', 'healthy', ['gpu', 'storage'], 'PRIMARY', 'mock-server-01', 'mock-server-01'],
  [
    '08-server-loss',
    'down',
    ['cpu', 'storage', 'gpu', 'memory'],
    'BACKUP',
    'mock-server-02',
    'mock-server-01',
  ],
  ['09-opt-out', 'healthy', [], 'BACKUP', 'mock-server-01', 'mock-device-02'],
];
const at = Date.now();
for (const [id, scenario, addons, expected, node, primary = 'mock-device-01'] of scenarios) {
  const result = plan({ primary, hours: 4, addons, scenario, revenueCents: 10000 }, { at });
  assert.equal(result.status, expected);
  assert.equal(result.selected, node);
  assert.equal(result.allowedToExecute, false);
  assert.equal(result.quote.billedCents, 0);
  assert.ok(verify(result.receipt));
  writeFileSync(join(out, id + '.pnpk'), JSON.stringify(result.receipt, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(id, result.status, result.selected ?? 'none', result.reason);
}
