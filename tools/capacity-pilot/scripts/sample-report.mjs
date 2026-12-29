import { writeFileSync } from 'node:fs';
import { marketInput } from '../lib/market.mjs';
if (process.argv.length !== 3) throw new Error('Supply a new local filename.');
const { report, bids } = marketInput('mock-weather', 'normal', Date.now());
writeFileSync(process.argv[2], JSON.stringify({ report, bids }, null, 2) + '\n', {
  flag: 'wx',
  mode: 0o600,
});
console.log('Saved fictional report metadata and two simulated bids, valid for 45 seconds.');
