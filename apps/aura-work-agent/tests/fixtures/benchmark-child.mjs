import { readFile } from 'node:fs/promises';

// Accept only known scenarios before loading the benchmark. No generated code,
// dynamic module names, inherited secrets or calls to the real transport.
const [scenario] = process.argv.splice(2, 1);
const scenarios = new Set([
  'missing-credentials', 'unavailable-model', 'partial-comparison', 'success', 'no-network',
  'quota', 'rate', 'always-rate', 'long-wait', 'unknown', 'model-rate', 'model-quota',
  'wrong-model', 'wrong-returned-model', 'timeout', 'invalid-envelope', 'incomplete', 'wrong-answer',
]);
if (!scenarios.has(scenario)) throw new Error('Unknown offline benchmark scenario');

const tasks = JSON.parse(await readFile(new URL('../accuracy-tasks.json', import.meta.url), 'utf8'));
const model = 'offline-test-model';
const secret = 'private-provider-canary';
const trace = { lookups: 0, requests: [] };

function limited(code, delay = '0') {
  return Response.json({ error: { code, message: secret, param: secret } },
    { status: 429, headers: { 'Retry-After': delay, 'X-Request-ID': secret } });
}

async function offlineFetch(url, init) {
  if (url.includes('/models/')) {
    trace.lookups++;
    if (scenario === 'no-network' || scenario === 'missing-credentials') throw new Error(secret);
    if (scenario === 'unavailable-model') return Response.json({}, { status: 404 });
    if (scenario === 'model-quota') return limited('insufficient_quota');
    if (scenario === 'model-rate' && trace.lookups === 1) return limited('rate_limit_exceeded');
    return Response.json({ id: scenario === 'wrong-model' ? 'another-model' : model });
  }
  const { input, reasoning, truncation, ...common } = JSON.parse(init.body);
  const task = tasks.find(item => item.prompt === input);
  trace.requests.push({ task: task?.id, effort: reasoning?.effort, truncation,
    exact: url === 'https://api.openai.com/v1/responses' && init.method === 'POST' &&
      init.redirect === 'error' && common.model === model && common.max_output_tokens === 8192 &&
      common.text.format.type === 'json_object' && common.store === false && !('tools' in common) &&
      common.instructions === 'Use only the supplied facts. Return exactly one JSON object with the requested keys. Do not claim external access or actions.' });
  const attempt = trace.requests.length;
  if (scenario === 'partial-comparison' && attempt > 1) return Response.json({}, { status: 400 });
  if (scenario === 'rate' && attempt === 1) return limited('rate_limit_exceeded', '1');
  if (scenario === 'always-rate') return limited('rate_limit_exceeded');
  if (scenario === 'quota') return limited('insufficient_quota');
  if (scenario === 'unknown') return limited(secret);
  if (scenario === 'long-wait') return limited('rate_limit_exceeded', '86400');
  if (scenario === 'timeout') throw new Error(secret);
  if (scenario === 'invalid-envelope') return Response.json({ error: { message: secret } });
  return Response.json({
    status: scenario === 'incomplete' ? 'incomplete' : 'completed',
    model: scenario === 'wrong-returned-model' ? 'another-model' : model,
    id: secret, usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15, extra: secret },
    output: [{ type: 'message', content: [{ type: 'output_text',
      text: JSON.stringify(scenario === 'wrong-answer' ? { secret } : task.expected) }] }],
  });
}

globalThis.fetch = () => { throw new Error('Unexpected network access'); };
const { runBenchmark } = await import('../../scripts/benchmark-accuracy.mjs');
await runBenchmark(offlineFetch);
process.stderr.write(JSON.stringify(trace));
