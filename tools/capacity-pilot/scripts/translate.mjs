import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { review } from '../lib/review.mjs';

// The CLI accepts only report metadata and bids from one local file.
// It never contacts a buyer, consumes a credit or executes a trade.
try {
  const [file, out, flag] = process.argv.slice(2);
  if (
    !file ||
    !out ||
    process.argv.length > 5 ||
    (flag && flag !== '--live-eth') ||
    !statSync(file).isFile() ||
    statSync(file).size > 65536
  )
    throw Error();
  const frame = JSON.parse(readFileSync(file, 'utf8'));
  if (Object.keys(frame).sort().join() !== 'bids,report') throw Error();
  let price = null;
  if (flag) {
    const { fetchEthQuote } = await import('./eth-quote.mjs');
    price = await fetchEthQuote({ live: true });
  }
  const receipt = review(frame, price);
  writeFileSync(out, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(receipt.proof));
} catch {
  console.error('Invalid metadata, unavailable input or output already exists. No settlement.');
  process.exitCode = 1;
}
