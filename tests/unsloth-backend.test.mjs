import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readUnslothHost, selectUnslothBackend as select } from '../lib/unsloth-backend.mjs';

const strix = {
  platform: 'linux', hasRocm: true, physicalTargets: ['gfx1151'], activeTarget: 'gfx1151',
  hasNvidia: false, cudaCaps: false, kfdReadWrite: true, amdVulkan: true
};
const nodes = '/sys/class/kfd/kfd/topology/nodes';
const pci = '/sys/bus/pci/devices';
const icd = '/usr/share/vulkan/icd.d';
const manifest = icd + '/radeon_icd.x86_64.json';
const driver = library_path => JSON.stringify({ ICD: { library_path } });

// No actual device nodes or drivers are needed. Unknown files fail like unreadable sysfs.
function topology(overrides = {}, { character = true, writable = true } = {}) {
  const files = {
    [nodes]: ['0', '1'], [nodes + '/0/gpu_id']: '0\n', [nodes + '/1/gpu_id']: '42\n',
    [nodes + '/1/properties']: 'cpu_cores_count 0\ngfx_target_version 110501\n',
    [pci]: ['a'], [pci + '/a/class']: '0x030000\n', [pci + '/a/vendor']: '0x1002\n',
    [icd]: ['radeon_icd.x86_64.json'], [manifest]: driver('libvulkan_radeon.so'), ...overrides
  };
  const read = async path => {
    if (files[path] == null) throw new Error('ENOENT');
    return files[path];
  };
  return {
    readdir: read, readFile: read,
    stat: async path => ({
      isCharacterDevice: () => path === '/dev/kfd' && character,
      isFile: () => typeof files[path] === 'string'
    }),
    access: async (path, mode) => {
      if (path !== '/dev/kfd') return read(path);
      if (!writable || mode !== (constants.R_OK | constants.W_OK)) throw new Error('EACCES');
    }
  };
}
const probe = io => readUnslothHost({ io, platform: 'linux' });

test('KFD topology skips CPU nodes and plans ROCm without granting execution', async () => {
  const host = await probe(topology());
  assert.deepEqual(host.physicalTargets, ['gfx1151']);
  assert.equal(host.amdVulkan, true);
  const plan = select(host);
  assert.equal(plan.backend, 'rocm');
  assert.deepEqual(plan.installerEnv, { UNSLOTH_LLAMA_CPP_BACKEND: 'rocm' });
  assert.equal(plan.allowedToExecute, false);
  assert.ok(plan.proofRequired && plan.humanApprovalRequired);
});

test('missing, incomplete, malformed or mixed hardware preserves native detection', async () => {
  for (const io of [
    topology({ [nodes]: null }), topology({ [nodes]: ['0'] }),
    topology({ [nodes + '/1/gpu_id']: 'bad' }), topology({ [nodes + '/1/properties']: 'gfx_target_version 120001' }),
    topology({ [pci + '/a/class']: 'unknown' }), topology({ [pci + '/a/vendor']: '0x10de' }),
    topology({ [pci]: ['a', 'b'], [pci + '/b/class']: '0x030000', [pci + '/b/vendor']: '0x1002' })
  ]) assert.deepEqual(select(await probe(io)).installerEnv, {});
  for (const unknown of [{ hasNvidia: true }, { cudaCaps: true }, { hasRocm: false }, { physicalTargets: [] },
    { activeTarget: 'gfx1150' }, { physicalTargets: ['gfx1151', 'gfx1201'] }]) {
    assert.equal(select({ ...strix, ...unknown }).backend, 'auto');
  }
});

test('non-Linux platforms never consult Linux device files', async () => {
  let accesses = 0;
  const io = new Proxy({}, { get: () => { accesses++; } });
  for (const platform of ['win32', 'darwin']) {
    const host = await readUnslothHost({ io, platform });
    assert.equal(select(host).backend, 'auto');
    assert.equal(select({ ...strix, platform }).backend, 'auto');
  }
  assert.equal(accesses, 0);
});

test('Vulkan fallback requires an AMD ICD and respects loader overrides', async () => {
  for (const device of [{ writable: false }, { character: false }]) {
    const host = await probe(topology({}, device));
    assert.equal(host.kfdReadWrite, false);
    assert.equal(select(host).backend, 'vulkan');
    for (const key of ['VK_ICD_FILENAMES', 'VK_DRIVER_FILES', 'VK_ADD_DRIVER_FILES',
      'VK_LOADER_DRIVERS_SELECT', 'VK_LOADER_DRIVERS_DISABLE']) {
      assert.equal(select(host, { [key]: '/custom.json' }).backend, 'auto', key);
    }
  }
  for (const value of [null, '{', '{}', driver(' '), driver(icd), driver('/absent.so'), driver('./absent.so')]) {
    const host = await probe(topology({ [manifest]: value }, { writable: false }));
    assert.equal(select(host).backend, 'auto', String(value));
  }
  const readable = await probe(topology({
    [icd]: ['amd_icd.json', 'radeon_icd.x86_64.json'], [icd + '/amd_icd.json']: '{',
    [manifest]: driver('./radeon.so'), [resolve(icd, 'radeon.so')]: ''
  }));
  assert.equal(readable.amdVulkan, true);
});

test('only homogeneous gfx1151 opts in, with a normalized opt-out', () => {
  for (const target of ['gfx1150', 'gfx1152', 'gfx1153']) {
    assert.equal(select({ ...strix, physicalTargets: [target], activeTarget: target }).backend, 'vulkan');
    assert.equal(select({ ...strix, physicalTargets: ['gfx1151', target] }).backend, 'vulkan');
  }
  for (const value of ['0', 'false', 'no', ' OFF ']) {
    assert.equal(select(strix, { UNSLOTH_LINUX_APU_ROCM: value }).backend, 'vulkan');
  }
  assert.equal(select({ ...strix, physicalTargets: ['gfx1151', 'gfx1151'], amdVulkan: false }).backend, 'rocm');
  assert.equal(select(strix, { UNSLOTH_ROCM_GFX_ARCH: 'gfx1201' }).backend, 'auto');
  assert.equal(select(strix, { UNSLOTH_ROCM_GFX_ARCH: 'gfx1151' }).backend, 'rocm');
});

test('any visible-device mask, including empty or -1, disables automatic routing', () => {
  for (const key of [
    'HIP_VISIBLE_DEVICES', 'ROCR_VISIBLE_DEVICES', 'GPU_DEVICE_ORDINAL',
    'CUDA_VISIBLE_DEVICES', 'GGML_VK_VISIBLE_DEVICES'
  ]) {
    for (const value of ['', '-1', '0']) assert.equal(select(strix, { [key]: value }).backend, 'auto', key);
  }
});

test('CPU force, explicit choices, auto and legacy Vulkan preserve precedence', () => {
  const env = { UNSLOTH_LLAMA_CPP_BACKEND: 'cuda', UNSLOTH_FORCE_VULKAN: 'yes' };
  assert.equal(select(strix, { ...env, UNSLOTH_FORCE_CPU: '1' }, 'rocm').backend, 'cpu');
  assert.equal(select(strix, env, 'vulkan').installerEnv.UNSLOTH_LLAMA_CPP_BACKEND, 'vulkan');
  assert.equal(select(strix, env, 'auto').backend, 'rocm');
  assert.equal(select(strix, env).backend, 'cuda');
  assert.equal(select(strix, env, 'HIP').backend, 'rocm');
  assert.equal(select(strix, { UNSLOTH_FORCE_VULKAN: 'yes' }).backend, 'vulkan');
});

test('CLI prints only a safe assignment or a plan, and rejects invalid backends', () => {
  const script = fileURLToPath(new URL('../scripts/skygrid-unsloth-preflight.mjs', import.meta.url));
  const env = { HIP_VISIBLE_DEVICES: '' };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  const cli = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 10000 });
  const plan = cli('--llama-backend', 'vulkan');
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).evidence.runtimeTested, false);
  const assignment = cli('--env', '--llama-backend', 'vulkan');
  assert.equal(assignment.status, 0, assignment.stderr);
  assert.equal(assignment.stdout.trim(), 'UNSLOTH_LLAMA_CPP_BACKEND=vulkan');
  const native = cli('--env');
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.stdout, '');
  assert.equal(cli('--env', '--llama-backend', 'auto').stdout.trim(), 'UNSLOTH_LLAMA_CPP_BACKEND=auto');
  const invalid = cli('--env', '--llama-backend', 'bad;value');
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.doesNotMatch(invalid.stderr, /bad;value/);
});
