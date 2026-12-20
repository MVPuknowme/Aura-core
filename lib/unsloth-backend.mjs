// Independent integration of the Linux Strix Halo preference from unslothai/unsloth#24612.
// Select a llama.cpp prebuilt for setup only. No model, subprocess or driver is started.
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';

const modes = new Set(['auto', 'cpu', 'cuda', 'vulkan', 'rocm']);
const truthy = new Set(['1', 'true', 'yes', 'on']);
const optOut = new Set(['0', 'false', 'no', 'off']);
const masks = [
  'HIP_VISIBLE_DEVICES', 'ROCR_VISIBLE_DEVICES', 'GPU_DEVICE_ORDINAL',
  'CUDA_VISIBLE_DEVICES', 'GGML_VK_VISIBLE_DEVICES'
];
const loaderOverrides = [
  'VK_ICD_FILENAMES', 'VK_DRIVER_FILES', 'VK_ADD_DRIVER_FILES',
  'VK_LOADER_DRIVERS_SELECT', 'VK_LOADER_DRIVERS_DISABLE'
];
const normalize = value => String(value ?? '').trim().toLowerCase();

function result(backend, reason) {
  return {
    backend, reason,
    installerEnv: backend === 'auto' ? {} : { UNSLOTH_LLAMA_CPP_BACKEND: backend },
    proofRequired: true, humanApprovalRequired: true, allowedToExecute: false
  };
}

export function selectUnslothBackend(host, env = {}, requested) {
  if (truthy.has(normalize(env.UNSLOTH_FORCE_CPU))) return result('cpu', 'force_cpu');
  const choice = normalize(requested ?? env.UNSLOTH_LLAMA_CPP_BACKEND);
  if (choice === 'hip') return result('rocm', 'explicit');
  if (choice && !modes.has(choice)) return result('auto', 'invalid_override');
  if (choice && choice !== 'auto') return result(choice, 'explicit');
  if (!choice && truthy.has(normalize(env.UNSLOTH_FORCE_VULKAN))) return result('vulkan', 'legacy_override');
  if (host.platform !== 'linux') return result('auto', 'platform_default');
  if (masks.some(name => Object.hasOwn(env, name))) return result('auto', 'device_mask');
  if (host.hasNvidia !== false || host.cudaCaps !== false) return result('auto', 'mixed_or_unknown_gpu');
  const targets = host.physicalTargets;
  const override = normalize(env.UNSLOTH_ROCM_GFX_ARCH);
  if (override && override !== host.activeTarget) return result('auto', 'target_override');
  if (host.hasRocm !== true || !Array.isArray(targets) || !targets.length ||
      !host.activeTarget || !targets.includes(host.activeTarget) ||
      targets.some(t => typeof t !== 'string' || !/^gfx115[0-3]$/.test(t))) {
    return result('auto', 'unverified_or_other_gpu');
  }
  const strix = targets.every(t => t === 'gfx1151');
  const disabled = optOut.has(normalize(env.UNSLOTH_LINUX_APU_ROCM));
  if (strix && !disabled && host.kfdReadWrite === true) return result('rocm', 'linux_strix_halo');
  if (loaderOverrides.some(key => Object.hasOwn(env, key))) {
    return result('auto', 'vulkan_loader_override');
  }
  if (host.amdVulkan !== true) return result('auto', 'no_verified_fallback');
  return result('vulkan', !strix ? 'other_apu' : disabled ? 'rocm_opt_out' : 'kfd_unavailable');
}

async function kfdAccessible(io) {
  try {
    if (!(await io.stat('/dev/kfd')).isCharacterDevice()) return false;
    await io.access('/dev/kfd', constants.R_OK | constants.W_OK);
    return true;
  } catch { return false; }
}

async function amdIcd(io) {
  for (const dir of ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d']) {
    let names;
    try { names = await io.readdir(dir); } catch { continue; }
    for (const name of names) {
      if (!/^(?:radeon|amd|amdvlk|amd_pro)_icd(?:[.\-_](?:x86_64|64|aarch64))?\.json$/i.test(name)) continue;
      try {
        const manifest = JSON.parse(await io.readFile(dir + '/' + name, 'utf8'));
        const library = manifest?.ICD?.library_path;
        if (typeof library !== 'string' || !library.trim()) continue;
        if (library.includes('/')) {
          const file = resolve(dir, library);
          if (!(await io.stat(file)).isFile()) continue;
          await io.access(file, constants.R_OK);
        }
        return true;
      } catch { /* Ignore stale or malformed manifests. */ }
    }
  }
  return false;
}

// Use the kernel's unmasked topology. Never rely on HSA_OVERRIDE_GFX_VERSION.
// A matching device count prevents a partial KFD view from hiding a discrete GPU.
export async function readUnslothHost({ io = fs, platform = process.platform } = {}) {
  const unknown = { platform, hasRocm: false, physicalTargets: [], kfdReadWrite: false };
  if (platform !== 'linux') return unknown;
  try {
    const kfd = '/sys/class/kfd/kfd/topology/nodes';
    const targets = [];
    for (const id of await io.readdir(kfd)) {
      if (!/^\d+$/.test(id)) continue;
      const root = kfd + '/' + id;
      const gpuId = (await io.readFile(root + '/gpu_id', 'utf8')).trim();
      if (gpuId === '0') continue; // CPU node
      if (!/^[1-9]\d*$/.test(gpuId)) return unknown;
      const props = await io.readFile(root + '/properties', 'utf8');
      const version = /^gfx_target_version\s+(\d+)$/m.exec(props)?.[1];
      if (!/^11050[0-3]$/.test(version ?? '')) return unknown;
      targets.push('gfx115' + version.at(-1));
    }
    if (!targets.length) return unknown;
    const pci = '/sys/bus/pci/devices';
    let amdCount = 0;
    for (const id of await io.readdir(pci)) {
      const root = pci + '/' + id;
      const cls = (await io.readFile(root + '/class', 'utf8')).trim();
      if (!/^0x[0-9a-f]{6}$/i.test(cls)) return unknown;
      if (!/^0x(?:03|12)/.test(cls)) continue;
      const vendor = (await io.readFile(root + '/vendor', 'utf8')).trim();
      if (vendor === '0x10de') return { ...unknown, hasNvidia: true };
      if (vendor === '0x1002' && cls.startsWith('0x03')) amdCount++;
      else if (cls.startsWith('0x03')) return unknown;
    }
    if (targets.length !== amdCount) return unknown;
    return {
      platform, physicalTargets: targets, activeTarget: targets[0],
      hasNvidia: false, cudaCaps: false, hasRocm: true,
      kfdReadWrite: await kfdAccessible(io), amdVulkan: await amdIcd(io)
    };
  } catch { return unknown; }
}

export async function unslothPreflight({ env = process.env, requested, nvidiaDetected = false } = {}) {
  const host = await readUnslothHost();
  if (nvidiaDetected) host.hasNvidia = true;
  const plan = selectUnslothBackend(host, env, requested);
  if (normalize(requested) === 'auto' && plan.backend === 'auto') {
    plan.installerEnv.UNSLOTH_LLAMA_CPP_BACKEND = 'auto';
  }
  return {
    ...plan,
    evidence: {
      platform: host.platform, compatibleApuCount: host.physicalTargets.length,
      kfdReadWrite: host.kfdReadWrite, amdIcdDetected: host.amdVulkan === true,
      runtimeTested: false
    }
  };
}
