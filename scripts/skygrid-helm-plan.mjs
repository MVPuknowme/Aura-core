import { readFileSync } from 'node:fs';
import { planHelm } from '../lib/autodrill-helm.mjs';
import { watchOnlyConfigFromEnv } from '../lib/skygrid-watch-only-wallet.mjs';

if (process.argv.length !== 4 || process.argv[2] !== '--read-and-plan') {
  console.error('Usage: node scripts/skygrid-helm-plan.mjs --read-and-plan signed-job.json');
  process.exitCode = 2;
} else {
  try {
    const env = process.env;
    const service = new URL(env.SKYGRID_HELM_INVENTORY_URL);
    if (service.protocol !== 'https:' || service.username || service.password || service.hash) throw Error();
    const result = await planHelm(JSON.parse(readFileSync(process.argv[3], 'utf8')), {
      ownerPublicKey: readFileSync(env.SKYGRID_HELM_OWNER_PUBKEY, 'utf8'),
      servicePublicKey: readFileSync(env.SKYGRID_HELM_SERVICE_PUBKEY, 'utf8'),
      serviceUrl: service.href,
      wallet: watchOnlyConfigFromEnv(env),
      fetchImpl: fetch,
      async readService(binding, url) {
        const response = await fetch(url, {
          redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
          headers: { 'X-SKYGRID-Job-Hash': binding, Accept: 'application/json' }
        });
        if (!response.ok || !response.body) throw Error();
        let bytes = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > 262144) throw Error();
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }
    });
    console.log(JSON.stringify(result));
    if (result.status !== 'REVIEW_ONLY') process.exitCode = 1;
  } catch {
    console.error('HOLD: missing or invalid local Helm configuration or request.');
    process.exitCode = 1;
  }
}
