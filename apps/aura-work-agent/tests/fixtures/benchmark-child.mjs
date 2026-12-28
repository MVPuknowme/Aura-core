// Fixed offline scenarios are data arguments; no generated source is evaluated.
const scenario = process.argv[2];
let responses = 0;

switch (scenario) {
  case 'missing-credentials':
    globalThis.fetch = () => { throw new Error('network must not run'); };
    break;
  case 'unavailable-model':
    globalThis.fetch = async () => Response.json({}, { status: 404 });
    break;
  case 'partial-comparison':
    globalThis.fetch = async (url) => {
      if (url.includes('/models/')) return Response.json({ id: 'offline-test-model' });
      if (++responses > 1) return Response.json({}, { status: 400 });
      return Response.json({ status: 'completed', model: 'offline-test-model', id: 'offline-fixture', output: [] });
    };
    break;
  default:
    throw new Error('Unknown offline benchmark scenario');
}

// Hide fixture arguments from the benchmark CLI, retaining its normal parser.
process.argv = process.argv.slice(0, 2);
await import('../../scripts/benchmark-accuracy.mjs');
