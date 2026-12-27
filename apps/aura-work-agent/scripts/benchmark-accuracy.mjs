import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { readAuraModelConfig } from '../src/lib/model-config.ts';

const { values } = parseArgs({ options: {
  output: { type: 'string' }, repeats: { type: 'string', default: '3' },
} });
const tasks = JSON.parse(await readFile(new URL('../tests/accuracy-tasks.json', import.meta.url), 'utf8'));
const repeats = Number(values.repeats);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) throw new Error('repeats must be 1–10');
const report = {
  status: 'BLOCKED', kind: 'live_model_comparison',
  baselineBasis: 'source settings reconstructed; deployed runtime is not verified',
  tasksSha256: createHash('sha256').update(JSON.stringify(tasks)).digest('hex'),
  taskCount: tasks.length, repeats, completedCalls: 0,
  accuracyImprovementVerified: false, before: null, after: null, results: [],
};

async function finish(code) {
  const output = JSON.stringify(report, null, 2) + '\n';
  if (values.output) await writeFile(values.output, output);
  console.log(output);
  process.exitCode = code;
}

// Do not inspect env-file contents or print credentials. The operator loads the
// existing project key into this process, for example with Node's --env-file.
if (!process.env.OPENAI_API_KEY?.trim()) {
  report.blocker = 'Existing project OPENAI_API_KEY is not available to this process.';
  await finish(2);
} else {
  await compare();
}

async function compare() {
  let config;
  try { config = readAuraModelConfig(); }
  catch {
    report.blocker = 'Supply an explicit OPENAI_MODEL and a supported high reasoning setting.';
    await finish(2); return;
  }
  report.before = { model: config.model, reasoningEffort: 'provider default; not set by original app' };
  report.after = { model: config.model, reasoningEffort: config.modelSettings.reasoning.effort, truncation: 'disabled' };
  const headers = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' };
  try {
    const available = await fetch(`https://api.openai.com/v1/models/${encodeURIComponent(config.model)}`, {
      headers, signal: AbortSignal.timeout(30_000), redirect: 'error',
    });
    if (!available.ok) {
      report.blocker = `Requested model availability check failed with HTTP ${available.status}. No fallback was used.`;
      await finish(2); return;
    }
    const model = await available.json();
    if (model.id !== config.model) {
      report.blocker = 'Model availability response did not match the requested ID.';
      await finish(2); return;
    }
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const task of tasks) {
        // Alternate phase order to reduce systematic order/latency bias.
        for (const phase of repeat % 2 ? ['after', 'before'] : ['before', 'after']) {
          const body = {
            model: config.model,
            instructions: 'Use only the supplied facts. Return exactly one JSON object with the requested keys. Do not claim external access or actions.',
            input: task.prompt, max_output_tokens: 8192, store: false,
            text: { format: { type: 'json_object' } },
            ...(phase === 'after' ? config.modelSettings : {}),
          };
          const started = performance.now();
          const response = await fetch('https://api.openai.com/v1/responses', {
            method: 'POST', headers, body: JSON.stringify(body),
            signal: AbortSignal.timeout(180_000), redirect: 'error',
          });
          const latencyMs = Math.round(performance.now() - started);
          if (!response.ok) {
            report.blocker = `Comparison stopped at ${phase}/${task.id}: HTTP ${response.status}. No automatic retries or fallback were used.`;
            await finish(2); return;
          }
          const data = await response.json();
          report.completedCalls++;
          const text = (data.output ?? []).filter(item => item.type === 'message')
            .flatMap(item => item.content ?? []).filter(item => item.type === 'output_text')
            .map(item => item.text).join('');
          let actual = null, passed = false;
          try {
            actual = JSON.parse(text);
            assert.deepEqual(actual, task.expected);
            passed = data.status === 'completed';
          } catch { /* An incomplete, malformed or incorrect answer is a failure. */ }
          report.results.push({
            task: task.id, repeat: repeat + 1, phase, passed, actual,
            responseStatus: data.status, returnedModel: data.model, responseId: data.id,
            latencyMs, usage: data.usage,
          });
        }
      }
    }
  } catch {
    // Error objects can carry request headers. Report only a fixed safe message.
    report.blocker = 'Model comparison could not complete because of a network or response error.';
    await finish(2); return;
  }
  report.status = 'COMPLETED';
  report.scores = Object.fromEntries(['before', 'after'].map(phase => {
    const rows = report.results.filter(row => row.phase === phase);
    const times = rows.map(row => row.latencyMs).sort((a, b) => a - b);
    return [phase, { passed: rows.filter(row => row.passed).length, total: rows.length,
      accuracy: rows.filter(row => row.passed).length / rows.length,
      medianLatencyMs: times[Math.floor(times.length / 2)] }];
  }));
  report.observedAccuracyDelta = report.scores.after.accuracy - report.scores.before.accuracy;
  report.observedTaskAccuracyImproved = report.observedAccuracyDelta > 0;
  report.limitation = 'A small synthetic comparison establishes only observed task performance, not general model accuracy or deployed behavior.';
  await finish(0);
}
