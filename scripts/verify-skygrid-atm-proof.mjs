// Verify the local offline test record. A matching digest grants no authority.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const files = [
  'lib/skygrid-atm.mjs',
  'scripts/skygrid-atm.mjs',
  'tests/skygrid-atm.test.mjs',
  'docs/integrations/skygrid-atm.md',
  'scripts/skygrid-firewall-source-summary.ps1',
  'package.json',
];
const proofPath = 'artifacts/pnpk/proofs/skygrid-atm-offline-test.json';
const packagePath = 'artifacts/pnpk/packages/skygrid-atm-offline-test.pnpk';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function verifyAtmProof(root = new URL('../', import.meta.url)) {
  // Never follow paths provided by the files being verified.
  const read = path => readFile(new URL(path, root));
  const pkg = JSON.parse(await read(packagePath));
  const raw = await read(proofPath);
  if (pkg.format !== 'aura.pnpk' || pkg.version !== '0.1.0' || pkg.mode !== 'local' ||
      pkg.wallet_mode !== 'read-only' || pkg.openai_required !== false || pkg.raw_shell_execution !== false ||
      !Array.isArray(pkg.proof_files) || pkg.proof_files.length !== 1 ||
      pkg.proof_files[0] !== proofPath || pkg.proof_sha256 !== digest(raw)) {
    throw new Error('Offline ATM package or proof digest mismatch');
  }
  const proof = JSON.parse(raw);
  if (proof.schema !== 'skygrid.atm.offline-test.v1' || proof.synthetic_provider_fixtures !== true ||
      proof.network_requests_from_tests !== 0 || !Number.isSafeInteger(proof.tests) || proof.tests <= 0 ||
      proof.passed !== proof.tests || proof.failed !== 0 || proof.funds_moved !== false ||
      proof.wallet_signing_allowed !== false || proof.payment_execution_allowed !== false ||
      proof.transaction_broadcast_allowed !== false) {
    throw new Error('Expected an offline, passing, execution-disabled ATM test record');
  }
  const hashes = proof.files_sha256;
  if (!hashes || Object.keys(hashes).length !== files.length ||
      files.some(path => !Object.hasOwn(hashes, path))) {
    throw new Error('Expected the exact six ATM files');
  }
  const mismatches = [];
  for (const path of files) {
    if (digest(await read(path)) !== hashes[path]) mismatches.push(path);
  }
  if (mismatches.length) throw new Error('SHA-256 mismatch for ' + mismatches.join(', '));
  return { files_verified: files.length, proof_digest_verified: true, execution: 'HOLD' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await verifyAtmProof()));
  } catch (error) {
    console.error('HOLD', error.message);
    process.exitCode = 2;
  }
}
