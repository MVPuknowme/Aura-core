// Run the operator-provided OpenAPI Generator CLI locally. No hosted generation.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
if (process.argv.length !== 4)
  throw new Error('Supply the verified OpenAPI Generator CLI 7.28.0 JAR and a new output folder.');
const jar = resolve(process.argv[2]),
  output = resolve(process.argv[3]);
const spec = fileURLToPath(new URL('../openapi.json', import.meta.url));
if (existsSync(output)) throw new Error('Output already exists.');
if (
  createHash('sha256').update(readFileSync(jar)).digest('hex') !==
  '5790e99b92fb0d3c423aebe524222fbb7b835e7088bafcc4f241f93f73845b00'
)
  throw new Error('Expected the 7.28.0 JAR from the pinned Python distribution.');
for (const command of [
  ['validate', '-i', spec],
  [
    'generate',
    '-i',
    spec,
    '-g',
    'typescript-fetch',
    '-o',
    output,
    '--additional-properties=hideGenerationTimestamp=true',
  ],
]) {
  const r = spawnSync('java', ['-jar', jar, ...command], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
}
