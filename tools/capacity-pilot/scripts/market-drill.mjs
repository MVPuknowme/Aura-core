import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { marketSession, markets } from '../lib/market.mjs';
import { verify } from '../lib/evidence.mjs';
import assert from 'node:assert/strict';

if (process.argv.length !== 4 || process.argv[2] !== '--out')
  throw new Error('Choose a new output directory with --out.');
const dir = process.argv[3];
mkdirSync(dir, { mode: 0o700 });
const simulate = marketSession();
for (const { id } of markets().assets) {
  const result = simulate({ asset: id, scenario: 'normal', mode: 'simulate' });
  assert.ok(verify(result.receipt));
  assert.equal(result.realizedCents, 0);
  assert.equal(result.credits, ['mock-unlicensed', 'mock-unmatched'].includes(id) ? 0 : 1);
  writeFileSync(join(dir, id + '.pnpk'), JSON.stringify(result.receipt, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(id, result.status, result.reason, result.credits);
}
