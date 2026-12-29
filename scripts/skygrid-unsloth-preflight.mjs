import { parseArgs } from 'node:util';
import { unslothPreflight } from '../lib/unsloth-backend.mjs';

const { values } = parseArgs({ options: {
  'llama-backend': { type: 'string' },
  'env': { type: 'boolean' }
} });
const plan = await unslothPreflight({ requested: values['llama-backend'] });
if (plan.reason === 'invalid_override') {
  console.error('Expected auto, rocm, vulkan, cpu or cuda.');
  process.exitCode = 2;
} else if (values.env) {
  // An empty result preserves the installer's native selection on all other machines.
  const backend = plan.installerEnv.UNSLOTH_LLAMA_CPP_BACKEND;
  if (backend) console.log('UNSLOTH_LLAMA_CPP_BACKEND=' + backend);
} else {
  console.log(JSON.stringify(plan, null, 2));
}
