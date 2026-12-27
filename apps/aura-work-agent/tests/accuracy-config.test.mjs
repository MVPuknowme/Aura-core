import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import ts from 'typescript';
import { setDefaultModelProvider, setTracingDisabled, Usage } from '@openai/agents';
import { readAuraModelConfig } from '../src/lib/model-config.ts';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(join(appRoot, '.accuracy-test-'));
after(() => rm(temporary, { recursive: true, force: true }));
setTracingDisabled(true);
const captured = [];
let providerFailure;
setDefaultModelProvider({
  getModel(name) {
    return {
      async getResponse(request) {
        captured.push({ model: name, request });
        if (providerFailure) throw providerFailure;
        return {
          usage: new Usage(),
          output: [{
            type: 'message', role: 'assistant', status: 'completed', id: 'offline-fixture',
            content: [{ type: 'output_text', text: 'offline fixture; accuracy not measured', annotations: [] }],
          }],
        };
      },
      async *getStreamedResponse() { throw new Error('Unexpected streaming request'); },
    };
  },
});

async function loadAgent(sourcePath, name) {
  const source = await readFile(sourcePath, 'utf8');
  let { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  outputText = outputText.replace(/from ["']@\/lib\/([^"']+)["']/g, (_, module) =>
    `from ${JSON.stringify(pathToFileURL(join(appRoot, 'src/lib', module + '.ts')).href)}`);
  const target = join(temporary, name + '.mjs');
  await writeFile(target, outputText);
  return import(pathToFileURL(target).href);
}

test('missing and blank model IDs fail instead of selecting a mini model', () => {
  for (const model of [undefined, '', '  ']) {
    assert.throws(() => readAuraModelConfig({ OPENAI_MODEL: model }), /OPENAI_MODEL/);
  }
});

test('explicit model is preserved with high reasoning and no silent context truncation', () => {
  assert.deepEqual(readAuraModelConfig({ OPENAI_MODEL: 'project-model' }), {
    model: 'project-model', modelSettings: { reasoning: { effort: 'high' }, truncation: 'disabled' },
  });
});

test('reduced or invalid reasoning settings fail explicitly', () => {
  for (const effort of ['', 'none', 'minimal', 'low', 'medium', 'HIGH', 'typo']) {
    assert.throws(() => readAuraModelConfig({ OPENAI_MODEL: 'project-model', OPENAI_REASONING_EFFORT: effort }), /OPENAI_REASONING_EFFORT/);
  }
});

test('explicit higher reasoning settings are passed through for provider validation', () => {
  for (const effort of ['xhigh', 'max']) {
    assert.equal(readAuraModelConfig({ OPENAI_MODEL: 'project-model', OPENAI_REASONING_EFFORT: effort }).modelSettings.reasoning.effort, effort);
  }
});

test('identical tasks reach the real Agents SDK before and after the patch', async () => {
  const previous = { model: process.env.OPENAI_MODEL, effort: process.env.OPENAI_REASONING_EFFORT };
  process.env.OPENAI_MODEL = 'project-model';
  delete process.env.OPENAI_REASONING_EFFORT;
  try {
    const before = await loadAgent(new URL('fixtures/before-agent.ts.txt', import.meta.url), 'before');
    const after = await loadAgent(join(appRoot, 'src/lib/agent.ts'), 'after');
    const tasks = JSON.parse(await readFile(new URL('accuracy-tasks.json', import.meta.url), 'utf8'));
    for (const task of tasks) {
      const input = { prompt: task.prompt, actorId: 'offline-test', actorName: 'Offline test', outputMode: 'local' };
      captured.length = 0;
      await before.runAuraAgent(input);
      await after.runAuraAgent(input);
      assert.equal(captured.length, 2, task.id);
      const [original, patched] = captured;
      assert.equal(original.model, 'project-model');
      assert.equal(patched.model, original.model);
      assert.deepEqual(patched.request.input, original.request.input, task.id);
      assert.equal(patched.request.systemInstructions, original.request.systemInstructions, task.id);
      assert.notEqual(original.request.modelSettings.reasoning?.effort, 'high');
      assert.equal(patched.request.modelSettings.reasoning.effort, 'high');
      assert.equal(patched.request.modelSettings.truncation, 'disabled');
      assert.deepEqual(patched.request.tools, original.request.tools, task.id);
    }
    delete process.env.OPENAI_MODEL;
    captured.length = 0;
    const beforeWithoutModel = await loadAgent(new URL('fixtures/before-agent.ts.txt', import.meta.url), 'before-no-model');
    await beforeWithoutModel.runAuraAgent({ prompt: 'check', actorId: 'offline-test', actorName: 'Offline test' });
    assert.equal(captured[0].model, 'gpt-5.4-mini');
    await assert.rejects(after.runAuraAgent({ prompt: 'check', actorId: 'offline-test', actorName: 'Offline test' }), /OPENAI_MODEL/);
    assert.equal(captured.length, 1, 'patched app must not invoke a fallback model');
    process.env.OPENAI_MODEL = 'project-model';
    captured.length = 0;
    providerFailure = new Error('Provider does not support this reasoning setting');
    await assert.rejects(after.runAuraAgent({ prompt: 'check', actorId: 'offline-test', actorName: 'Offline test' }), /does not support/);
    assert.equal(captured.length, 1, 'provider errors must not retry with another model');
  } finally {
    providerFailure = undefined;
    if (previous.model === undefined) delete process.env.OPENAI_MODEL; else process.env.OPENAI_MODEL = previous.model;
    if (previous.effort === undefined) delete process.env.OPENAI_REASONING_EFFORT; else process.env.OPENAI_REASONING_EFFORT = previous.effort;
  }
});
