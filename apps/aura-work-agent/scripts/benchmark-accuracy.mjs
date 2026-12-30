import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readAuraModelConfig } from '../src/lib/model-config.ts';
import { classifyHttpError } from './benchmark-errors.mjs';
import { digest, serialize, tokenCounts, withCheckpoint } from './benchmark-checkpoint.mjs';

const defaults = {
  instructions: 'Use only the supplied facts. Return exactly one JSON object with the requested keys. Do not claim external access or actions.',
  max_output_tokens: 8192, store: false, text: { format: { type: 'json_object' } },
};

function options() {
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, resume: { type: 'boolean' },
    repeats: { type: 'string', default: '3' },
    'max-calls': { type: 'string', default: '100' },
    'max-retries': { type: 'string', default: '0' },
  } });
  if (values.output === '' || (values.resume && !values.output) ||
      !/^(?:[1-9]|10)$/.test(values.repeats) || !/^(?:[1-9]\d?|100)$/.test(values['max-calls']) ||
      !/^[0-2]$/.test(values['max-retries'])) throw new Error();
  return { output: values.output, resume: values.resume, repeats: Number(values.repeats),
    maxCalls: Number(values['max-calls']), maxRetries: Number(values['max-retries']) };
}

function schedule(tasks, repeats) {
  if (!Array.isArray(tasks) || tasks.length !== 5 || new Set(tasks.map(task => task.id)).size !== 5 ||
      !tasks.every(task => typeof task.id === 'string' && task.id.trim() &&
        typeof task.prompt === 'string' && task.prompt.trim() &&
        task.expected && typeof task.expected === 'object' && !Array.isArray(task.expected))) throw new Error();
  const plan = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const task of tasks) {
      for (const phase of repeat % 2 ? ['before', 'after'] : ['after', 'before']) {
        plan.push({ task, repeat, phase });
      }
    }
  }
  return plan;
}

function score(report) {
  report.status = 'COMPLETED';
  report.scores = Object.fromEntries(['before', 'after'].map(phase => {
    const rows = report.results.filter(row => row.phase === phase);
    const times = rows.map(row => row.latencyMs).sort((a, b) => a - b);
    const middle = Math.floor(times.length / 2);
    const medianLatencyMs = times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    const passed = rows.filter(row => row.passed).length;
    return [phase, { passed, total: rows.length, accuracy: passed / rows.length,
      medianLatencyMs }];
  }));
  report.observedAccuracyDelta = report.scores.after.accuracy - report.scores.before.accuracy;
  report.observedTaskAccuracyImproved = report.observedAccuracyDelta > 0;
  report.limitation = 'A small synthetic comparison establishes only observed task performance, not general model accuracy or deployed behavior.';
}

function matches(data, expected) {
  if (data.status !== 'completed') return false;
  try {
    const text = data.output.filter(item => item.type === 'message')
      .flatMap(item => item.content ?? []).filter(item => item.type === 'output_text')
      .map(item => item.text).join('');
    return isDeepStrictEqual(JSON.parse(text), expected);
  } catch { return false; }
}

async function compare(report, plan, config, send, save) {
  if (report.completedCalls === plan.length) return score(report);
  const headers = { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' };

  async function request(stage, path, body) {
    for (;;) {
      report.retryNotBeforeMs = 0;
      if (body) {
        report.attemptedCalls++;
        report.pending = report.completedCalls;
        await save(); // Persist intent before sending a potentially billable request.
      }
      const started = performance.now();
      let response;
      try {
        response = await send('https://api.openai.com/v1/' + path, {
          headers, signal: AbortSignal.timeout(body ? 180_000 : 30_000), redirect: 'error',
          ...(body ? { method: 'POST', body } : {}),
        });
        if (response.ok) {
          const data = await response.json();
          return { data, latencyMs: Math.round(performance.now() - started) };
        }
      } catch {
        report.blocker = 'Network or response error during ' + stage + '. No automatic replay.';
        return;
      }
      const error = await classifyHttpError(response);
      // Only explicit rejections clear an in-flight slot. A 5xx can be ambiguous.
      if (response.status >= 400 && response.status < 500 && response.status !== 408) report.pending = null;
      const delay = Math.max(1000 * 2 ** report.retriesUsed, error.retryAfterMs ?? 0);
      if (error.retryAfterMs !== null) {
        report.retryNotBeforeMs = Math.min(Number.MAX_SAFE_INTEGER, Date.now() + error.retryAfterMs);
      }
      if (error.category !== 'rate_limit' || report.retriesUsed >= report.maxRetries ||
          delay > 30_000 || report.attemptedCalls >= report.maxCalls ||
          (response.headers.has('retry-after') && error.retryAfterMs === null)) {
        report.error = { stage, ...error };
        report.blocker = stage + ' stopped with HTTP ' + error.status + ' (' + error.category + ').';
        return;
      }
      report.retriesUsed++;
      await save();
      await sleep(delay);
    }
  }

  const model = await request('availability', 'models/' + encodeURIComponent(config.model));
  if (!model) return;
  if (model.data?.id !== config.model) {
    report.blocker = 'Model availability response did not match the requested ID.';
    return;
  }
  while (report.completedCalls < plan.length) {
    if (report.attemptedCalls >= report.maxCalls) {
      report.blocker = 'Invocation call limit reached. Resume with the same comparison settings.';
      return;
    }
    const { task, repeat, phase } = plan[report.completedCalls];
    const body = JSON.stringify({ ...defaults, model: config.model, input: task.prompt,
      ...(phase === 'after' ? config.modelSettings : {}) });
    const result = await request('inference', 'responses', body);
    if (!result) return;
    const { data, latencyMs } = result;
    if (data?.model !== config.model || !['completed', 'incomplete'].includes(data.status) ||
        data.error != null || !Array.isArray(data.output)) {
      report.blocker = 'Unexpected model or invalid response envelope. Review pending request before continuing.';
      return;
    }
    report.results.push({ task: task.id, repeat, phase, passed: matches(data, task.expected),
      latencyMs, responseStatus: data.status, returnedModel: config.model, usage: tokenCounts(data.usage) });
    report.completedCalls++;
    report.pending = null;
    await save();
  }
  score(report);
}

export async function runBenchmark(offlineFetch) {
  const report = {
    status: 'BLOCKED', kind: offlineFetch ? 'offline_fixture' : 'live_model_comparison',
    baselineBasis: 'source settings reconstructed; deployed runtime is not verified',
    completedCalls: 0,
    attemptedCalls: 0, retriesUsed: 0, retryNotBeforeMs: 0, pending: null,
    accuracyImprovementVerified: false, before: null, after: null, results: [],
  };
  let failure = 'Invalid options. Use --repeats 1–10, --max-calls 1–100, --max-retries 0–2 and --output with --resume.';
  try {
    const opts = options();
    const { repeats, maxCalls, maxRetries } = opts;
    failure = 'Invalid comparison task set.';
    const tasks = JSON.parse(await readFile(new URL('../tests/accuracy-tasks.json', import.meta.url), 'utf8'));
    const plan = schedule(tasks, repeats);
    Object.assign(report, { tasksSha256: digest(tasks), taskCount: tasks.length, repeats, maxCalls, maxRetries });
    let config;
    try {
      config = readAuraModelConfig();
      const key = process.env.OPENAI_API_KEY?.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(config.model) ||
          /^sk-/i.test(config.model) || (key && config.model.includes(key))) throw new Error();
      report.before = { model: config.model, reasoningEffort: 'provider default; not set by original app' };
      report.after = { model: config.model, reasoningEffort: config.modelSettings.reasoning.effort, truncation: 'disabled' };
      report.planSha256 = digest({ version: 1, kind: report.kind, defaults, config, plan });
    } catch {
      report.blocker = 'Supply an explicit OPENAI_MODEL and a supported high reasoning setting.';
    }
    if (!process.env.OPENAI_API_KEY?.trim()) report.blocker = 'Existing project OPENAI_API_KEY is unavailable.';
    failure = 'Checkpoint unavailable, locked, changed or incompatible. Review saved progress and any pending request.';
    if (!report.blocker || !opts.resume) {
      await withCheckpoint(opts, report, plan, async save => {
        if (!report.blocker) await compare(report, plan, config, offlineFetch ?? fetch, save);
      });
    }
  } catch {
    // Neither exception text, CLI values nor rejected checkpoint content is evidence.
    report.status = 'BLOCKED';
    report.blocker = failure;
    delete report.scores;
    delete report.observedAccuracyDelta;
    delete report.observedTaskAccuracyImproved;
  }
  process.stdout.write(serialize(report));
  process.exitCode = report.status === 'COMPLETED' ? 0 : 2;
}

// Early Node 24 releases did not expose import.meta.main.
if (import.meta.main ?? (import.meta.filename === process.argv[1])) await runBenchmark();
