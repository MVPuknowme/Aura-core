import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function serialize(report) {
  return JSON.stringify({ ...report, checkpointSha256: digest(report) }, null, 2) + '\n';
}

const count = value => Number.isSafeInteger(value) && value >= 0;

export function tokenCounts(usage) {
  return Object.fromEntries(['input_tokens', 'output_tokens', 'total_tokens']
    .filter(key => count(usage?.[key])).map(key => [key, usage[key]]));
}

// Check integrity and replay only an exact prefix. Never restore provider strings,
// arbitrary metadata, totals or scores. A checksum is not an authenticated signature.
function restore(saved, report, plan) {
  const { checkpointSha256, ...prior } = saved;
  if (checkpointSha256 !== digest(prior) || prior.pending !== null ||
      !Array.isArray(prior.results) || prior.completedCalls !== prior.results.length ||
      prior.completedCalls > plan.length || !count(prior.retryNotBeforeMs) ||
      !['BLOCKED', 'COMPLETED'].includes(prior.status) ||
      (prior.status === 'COMPLETED' && prior.completedCalls !== plan.length)) throw new Error();
  for (const key of ['kind', 'planSha256', 'tasksSha256', 'taskCount', 'repeats', 'before', 'after']) {
    if (!isDeepStrictEqual(prior[key], report[key])) throw new Error();
  }
  const results = prior.results.map((row, index) => {
    const { task, repeat, phase } = plan[index];
    const { passed, latencyMs, responseStatus } = row;
    const clean = { task: task.id, repeat, phase, passed, latencyMs, responseStatus,
      returnedModel: report.after.model, usage: tokenCounts(row.usage) };
    if (!isDeepStrictEqual(row, clean) || !count(latencyMs) || typeof passed !== 'boolean' ||
        !['completed', 'incomplete'].includes(responseStatus) ||
        (passed && responseStatus !== 'completed')) throw new Error();
    return clean;
  });
  report.results = results;
  report.completedCalls = results.length;
  report.retryNotBeforeMs = prior.retryNotBeforeMs;
}

// A second process must not submit the same slot. A stale lock after a hard
// crash requires manual inspection, as does any ambiguous in-flight POST.
export async function withCheckpoint({ output, resume }, report, plan, run) {
  if (!output) return run(async () => {});
  const lock = output + '.lock';
  const handle = await open(lock, 'wx', 0o600);
  try {
    let fresh = !resume;
    if (resume) {
      const stat = await lstat(output);
      if (!stat.isFile() || stat.size > 1_000_000) throw new Error();
      const saved = JSON.parse(await readFile(output, 'utf8'));
      restore(saved, report, plan);
      // A read-only replay must leave the original attempt evidence intact.
      if (report.retryNotBeforeMs > Date.now()) {
        report.blocker = 'Retry-After has not elapsed. Resume later.';
        return;
      }
      if (saved.status === 'COMPLETED') return await run(async () => {});
    }
    async function save() {
      const temporary = output + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, serialize(report), { mode: 0o600, flag: 'wx', flush: true });
        if (fresh) await link(temporary, output); // Never overwrite an earlier run.
        else await rename(temporary, output);
        fresh = false;
      } finally {
        await rm(temporary, { force: true });
      }
    }
    if (fresh) await save();
    await run(save);
    await save();
  } finally {
    await handle.close();
    await rm(lock);
  }
}
