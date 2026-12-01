import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const main = new URL('../desktop-gpt/main.cjs', import.meta.url);
const requireFromDesktop = createRequire(main);

function desktop() {
  const handlers = new Map();
  const requests = [];
  const effects = [];
  const app = {
    whenReady: () => ({ then() {} }), on() {}, setPath() {},
    commandLine: { appendSwitch() {} },
  };
  const context = vm.createContext({
    __dirname: path.dirname(fileURLToPath(main)),
    process: { env: {} },
    require(name) {
      if (name === 'electron') return { app, ipcMain: { handle: (key, fn) => handlers.set(key, fn) } };
      if (name === 'fs') return {
        ...fs, existsSync: () => false, mkdirSync() {},
        writeFileSync: () => effects.push('file write'),
      };
      return requireFromDesktop(name);
    },
    fetch() { effects.push('route probe'); throw new Error('unexpected probe'); },
    provider: { responses: { create: async request => {
      requests.push(request);
      return { output_text: 'provider response' };
    } } },
  });
  vm.runInContext(fs.readFileSync(main, 'utf8'), context);
  vm.runInContext('OpenAIClient = provider', context);
  return { ask: text => handlers.get('ask-gpt')(null, text), requests, effects };
}

test("Jaxon's Aura aliases take precedence over infrastructure actions and provider fallback", async () => {
  const { ask, effects, requests } = desktop();
  const { triggers } = requireFromDesktop('./aura-command-dictionary.json').rules.find(rule => rule.intent === 'jaxons_aura');
  for (const label of [...triggers, 'JAXON’S AURA', 'apps/jaxons-aura', 'jaxons_aura']) {
    for (const command of ['route probe', 'postman api gen', 'answer the question']) {
      const answer = await ask(label + '\n' + command);
      assert.match(answer, /Jaxon's Aura/);
      assert.match(answer, /No API call used/);
    }
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(effects, []);
});

test('ordinary desktop commands and model requests retain their routes', async () => {
  const { ask, requests } = desktop();
  assert.match(await ask('github status'), /GitHub Aura-Core context/);
  assert.equal(requests.length, 0);
  const prompt = 'Explain the cloud capacity plan';
  assert.equal(await ask(prompt), 'provider response');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input, prompt);
  assert.doesNotMatch(requests[0].instructions, /jaxon|neurodivergent translation|azure assistants/i);
});
