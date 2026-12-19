import { readFileSync, statSync } from 'node:fs';
import { verify } from '../lib/evidence.mjs';
import { plan } from '../lib/capacity.mjs';
try {
  if (process.argv.length !== 3 || statSync(process.argv[2]).size > 1024 * 1024) throw Error();
  const receipt = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (!verify(receipt)) throw Error();
  if (receipt.proof.kind === 'capacity-plan') {
    const replay = plan(receipt.proof.request, { at: Date.parse(receipt.created_at) });
    if (replay.receipt.sha256 !== receipt.sha256) throw Error();
  }
  console.log('Verified unsigned pilot evidence. No execution authority.');
} catch {
  console.error('Invalid or unavailable pilot receipt.');
  process.exitCode = 1;
}
