// Local batch watcher. Only direct regular *.json files in the designated
// folder are eligible. A single price read per batch is optional.
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { review } from '../lib/review.mjs';
import { fetchEthQuote } from './eth-quote.mjs';

async function main() {
  const [input, out, ...args] = process.argv.slice(2);
  if (!input || !out || args.some((s) => !['--watch', '--live-eth'].includes(s))) throw Error();
  for (const name of [input, out]) if (!lstatSync(name).isDirectory()) throw Error();
  const source = realpathSync(input),
    dest = realpathSync(out);
  if (source === dest) throw Error();
  const watch = args.includes('--watch'),
    live = args.includes('--live-eth');
  const processed = new Map();
  do {
    if (!lstatSync(source).isDirectory() || !lstatSync(dest).isDirectory()) throw Error();
    const files = readdirSync(source, { withFileTypes: true }).filter(
      (f) => f.isFile() && f.name.endsWith('.json'),
    );
    if (files.length > 256) throw Error();
    let quote = null,
      saved = 0,
      duplicates = 0,
      invalid = 0;
    for (const entry of files) {
      try {
        const path = join(source, entry.name);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw Error();
        const marker = stat.mtimeMs + '-' + stat.size;
        if (processed.get(entry.name) === marker) continue;
        const data = JSON.parse(readFileSync(path, 'utf8'));
        let receipt = review(data);
        if (live && receipt.proof.marketStatus === 'QUOTED') {
          quote ??= await fetchEthQuote({ live: true });
          receipt = review(data, quote);
        }
        const target = join(dest, receipt.proof.inputHash + '.pnpk');
        try {
          writeFileSync(target, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
          saved++;
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          duplicates++;
        }
        processed.set(entry.name, marker);
      } catch {
        invalid++;
      }
    }
    if (!watch || saved + duplicates + invalid > 0)
      console.log(JSON.stringify({ saved, duplicates, invalid, settlement: 'HOLD', credits: 0 }));
    if (!watch) {
      if (invalid) process.exitCode = 1;
      return;
    }
    await wait(15000);
  } while (watch);
}
main().catch(() => {
  console.error('Use two separate local folders for a batch of at most 256 reports.');
  process.exitCode = 1;
});
