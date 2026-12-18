#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Recovery snapshot: tracking main contains malformed binary-like input.
// Refresh this revision and digest together after validating the complete feed.
export const PINNED_SOURCE_REVISION = '8a01d90f48a5432b174c714efbc3181903ecf578';
export const PINNED_SOURCE_SHA256 = 'abea0ee15ae8e6c7f94ecf6cbc98a02ec7f143a1b0be157ae215d169bcf60936';
export const DEFAULT_SOURCE = `https://raw.githubusercontent.com/barry-far/V2ray-Config/${PINNED_SOURCE_REVISION}/All_Configs_Sub.txt`;
export const DEFAULT_RECEIPT = 'artifacts/pnpk/v2ray/skygrid-v2ray-ingest-receipt.json';
export const MAX_SOURCE_BYTES = 12 * 1024 * 1024;
export const MAX_FETCH_ATTEMPTS = 4;
export const FETCH_TIMEOUT_MS = 15_000;
export const FETCH_BUDGET_MS = 120_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
export const ALLOWED_SCHEMES = Object.freeze([
  'vmess',
  'vless',
  'trojan',
  'ss',
  'ssr',
  'hy2',
  'hysteria2',
  'tuic',
  'warp',
  'socks'
]);

export function parseArgs(argv = []) {
  const args = {
    source: DEFAULT_SOURCE,
    file: null,
    receipt: DEFAULT_RECEIPT,
    writeReceipt: true,
    minConfigs: 1
  };

  for (const arg of argv) {
    if (arg.startsWith('--source=')) args.source = arg.slice('--source='.length);
    else if (arg.startsWith('--file=')) args.file = arg.slice('--file='.length);
    else if (arg.startsWith('--receipt=')) args.receipt = arg.slice('--receipt='.length);
    else if (arg.startsWith('--min-configs=')) args.minConfigs = Number(arg.slice('--min-configs='.length));
    else if (arg === '--no-receipt') args.writeReceipt = false;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!Number.isInteger(args.minConfigs) || args.minConfigs < 1) {
    throw new Error('--min-configs must be an integer >= 1');
  }

  return args;
}

function helpText() {
  return `SKYGRID V2Ray read-only ingest\n\nUsage:\n  node scripts/skygrid-v2ray-ingest.mjs\n  node scripts/skygrid-v2ray-ingest.mjs --file=All_Configs_Sub.txt\n\nThis command validates and receipts the upstream subscription feed. It does not activate a proxy, change routes, scan devices, sign transactions, or move private data.`;
}

export function assertAllowedSource(source) {
  const url = new URL(source);
  const allowedHost = url.protocol === 'https:' && url.hostname === 'raw.githubusercontent.com';
  const allowedPath = /^\/barry-far\/V2ray-Config\/(?:main|master)\/All_Configs_Sub\.txt$/i.test(url.pathname)
    || url.pathname.toLowerCase() === new URL(DEFAULT_SOURCE).pathname.toLowerCase();

  if (!allowedHost || !allowedPath || url.username || url.password || url.port || url.search || url.hash) {
    throw new Error('V2Ray ingest source is not allowlisted');
  }

  return url.toString();
}

export function validateFeedText(text, { minConfigs = 1 } = {}) {
  if (typeof text !== 'string') throw new Error('Feed must be UTF-8 text');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes === 0) throw new Error('Feed is empty');
  if (bytes > MAX_SOURCE_BYTES) throw new Error(`Feed exceeds ${MAX_SOURCE_BYTES} bytes`);

  const counts = Object.fromEntries(ALLOWED_SCHEMES.map((scheme) => [scheme, 0]));
  const seen = new Set();
  const unsupported = new Map();
  const malformedLines = [];
  let configCount = 0;
  let duplicateCount = 0;

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;

    const marker = line.indexOf('://');
    const scheme = marker > 0 ? line.slice(0, marker).toLowerCase() : '<missing>';
    if (!ALLOWED_SCHEMES.includes(scheme)) {
      unsupported.set(scheme, (unsupported.get(scheme) || 0) + 1);
      malformedLines.push(index + 1);
      continue;
    }

    configCount += 1;
    counts[scheme] += 1;
    if (seen.has(line)) duplicateCount += 1;
    else seen.add(line);
  }

  if (unsupported.size > 0) {
    const detail = [...unsupported.entries()].map(([scheme, count]) => `${scheme}:${count}`).join(', ');
    const locations = malformedLines.slice(0, 10).map((lineNumber) => `line ${lineNumber}`).join(', ');
    throw new Error(
      `Feed contains unsupported or malformed schemes: ${detail}${locations ? ` (${locations})` : ''}`
    );
  }

  if (configCount < minConfigs) {
    throw new Error(`Feed contains ${configCount} configs; minimum is ${minConfigs}`);
  }

  return {
    bytes,
    config_count: configCount,
    unique_config_count: seen.size,
    duplicate_count: duplicateCount,
    protocols: Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0)),
    sha256: createHash('sha256').update(text, 'utf8').digest('hex')
  };
}

export function parseRetryAfter(value, nowMs = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const header = value.trim();
  if (/^\d+$/.test(header)) return Number(header) * 1000;

  // Only HTTP-date forms are accepted: Date.parse also accepts invalid delay
  // strings such as "1.5" and "-1" as unrelated calendar dates.
  const httpDate = /^(?:[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/;
  if (!httpDate.test(header)) return null;
  const obsoleteDate = /^[A-Za-z]+, (\d{2})-([A-Za-z]{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(header);
  let dateText = header;
  if (obsoleteDate) {
    // HTTP's two-digit-year rule depends on the current year; Date.parse's
    // fixed century pivot can turn a valid future retry time into a past one.
    const [, day, month, shortYear, clock] = obsoleteDate;
    let year = Math.floor(new Date(nowMs).getUTCFullYear() / 100) * 100 + Number(shortYear);
    const futureLimit = new Date(nowMs);
    futureLimit.setUTCFullYear(futureLimit.getUTCFullYear() + 50);
    if (Date.parse(`${day} ${month} ${year} ${clock} GMT`) > futureLimit.getTime()) year -= 100;
    dateText = `${day} ${month} ${year} ${clock} GMT`;
  } else if (!header.endsWith('GMT')) {
    // asctime HTTP dates are GMT even though they omit the zone marker.
    dateText = `${header} GMT`;
  }
  const deadline = Date.parse(dateText);
  return Number.isFinite(deadline) ? Math.max(0, deadline - nowMs) : null;
}

async function readRemote(source, {
  fetchImpl, logger, sleepImpl, nowImpl, wallTimeImpl, randomImpl
}) {
  const allowlistedSource = assertAllowedSource(source);
  const deadline = nowImpl() + FETCH_BUDGET_MS;

  for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt += 1) {
    const remaining = deadline - nowImpl();
    if (remaining <= 0) throw new Error(`Upstream fetch exceeded its ${FETCH_BUDGET_MS} ms time budget`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(FETCH_TIMEOUT_MS, remaining));
    let response;
    let retryAfter = null;

    try {
      try {
        response = await fetchImpl(allowlistedSource, {
          method: 'GET',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            'accept': 'text/plain',
            'user-agent': 'SKYGRID-PNPK-V2Ray-Ingest/1.0'
          }
        });
      } catch {
        // Fetch/redirect errors can contain network details. They are terminal;
        // retry only the explicitly eligible HTTP status responses below.
        throw new Error(`Upstream request ${controller.signal.aborted ? 'timed out' : 'failed'} (attempt ${attempt}/${MAX_FETCH_ATTEMPTS})`);
      }

      if (response.ok) {
        const declaredLength = Number(response.headers.get('content-length') || 0);
        if (declaredLength > MAX_SOURCE_BYTES) throw new Error(`Upstream declares ${declaredLength} bytes; limit is ${MAX_SOURCE_BYTES}`);
        let text;
        try {
          text = await response.text();
        } catch {
          throw new Error(`Upstream response ${controller.signal.aborted ? 'timed out' : 'could not be read'} (attempt ${attempt}/${MAX_FETCH_ATTEMPTS})`);
        }
        if (nowImpl() >= deadline) throw new Error(`Upstream fetch exceeded its ${FETCH_BUDGET_MS} ms time budget`);
        return {
          text,
          source: allowlistedSource,
          etag: response.headers.get('etag'),
          last_modified: response.headers.get('last-modified')
        };
      }

      if (!RETRYABLE_HTTP_STATUSES.has(response.status)) throw new Error(`Upstream returned HTTP ${response.status}`);
      if (attempt === MAX_FETCH_ATTEMPTS) {
        throw new Error(`Upstream returned HTTP ${response.status} after ${MAX_FETCH_ATTEMPTS} attempts; retry limit reached`);
      }
      retryAfter = parseRetryAfter(response.headers.get('retry-after'), wallTimeImpl());
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.bodyUsed) {
        try { await response.body.cancel(); } catch { /* The aborted response may already be closed. */ }
      }
    }

    const jitter = Math.floor(Math.max(0, Math.min(1, randomImpl())) * 1000);
    const backoff = 5000 * (2 ** (attempt - 1)) + jitter;
    const waitMs = Math.max(backoff, retryAfter ?? 0);
    if (!Number.isFinite(waitMs) || waitMs >= deadline - nowImpl()) {
      throw new Error(`Upstream returned HTTP ${response.status}; required retry wait exceeds the remaining ${FETCH_BUDGET_MS} ms time budget; no early retry attempted`);
    }
    logger.warn?.(`Upstream returned HTTP ${response.status} (attempt ${attempt}/${MAX_FETCH_ATTEMPTS}); retrying in ${waitMs} ms`);
    await sleepImpl(waitMs);
  }
}

async function readInput(args, remoteOptions) {
  if (args.file) {
    const text = await readFile(path.resolve(args.file), 'utf8');
    return { text, source: `file:${path.resolve(args.file)}`, etag: null, last_modified: null };
  }
  return readRemote(args.source, remoteOptions);
}

function buildReceipt(input, validation) {
  const pinned = input.source.toLowerCase() === DEFAULT_SOURCE.toLowerCase();
  return {
    ok: true,
    profile: 'skygrid.v2ray.read_only_ingest',
    schema_version: '1.0.0',
    timestamp: new Date().toISOString(),
    mode: 'production_read_only_ingest',
    sentinel: 'fail_closed',
    source: {
      location: input.source,
      selection: pinned ? 'pinned_snapshot' : input.source.startsWith('file:') ? 'local_file' : 'tracking_branch',
      revision: pinned ? PINNED_SOURCE_REVISION : null,
      snapshot_committed_at: pinned ? '2026-09-20T15:30:12Z' : null,
      etag: input.etag || null,
      last_modified: input.last_modified || null,
      bytes: validation.bytes,
      sha256: validation.sha256
    },
    validation: {
      config_count: validation.config_count,
      unique_config_count: validation.unique_config_count,
      duplicate_count: validation.duplicate_count,
      protocols: validation.protocols
    },
    authority: {
      proxy_activation_allowed: false,
      os_route_change_allowed: false,
      dns_change_allowed: false,
      device_discovery_allowed: false,
      wifi_probe_allowed: false,
      bluetooth_probe_allowed: false,
      wallet_signing_allowed: false,
      transaction_broadcast_allowed: false,
      private_data_movement_allowed: false
    },
    boundary: 'This receipt validates an allowlisted public V2Ray subscription feed only. It does not connect to listed proxy nodes or grant them trust or execution authority.'
  };
}

async function writeReceipt(receiptPath, receipt) {
  const absolute = path.resolve(receiptPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return absolute;
}

export async function run(argv = process.argv.slice(2), {
  fetchImpl = fetch,
  logger = console,
  sleepImpl = sleep,
  nowImpl = () => performance.now(),
  wallTimeImpl = Date.now,
  randomImpl = Math.random
} = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    logger.log(helpText());
    return { ok: true, help: true };
  }

  const input = await readInput(args, { fetchImpl, logger, sleepImpl, nowImpl, wallTimeImpl, randomImpl });
  const validation = validateFeedText(input.text, { minConfigs: args.minConfigs });
  if (input.source.toLowerCase() === DEFAULT_SOURCE.toLowerCase() && validation.sha256 !== PINNED_SOURCE_SHA256) {
    throw new Error('Pinned V2Ray snapshot SHA-256 mismatch');
  }
  const receipt = buildReceipt(input, validation);

  let receiptPath = null;
  if (args.writeReceipt) receiptPath = await writeReceipt(args.receipt, receipt);

  logger.log(`V2Ray ingest verified: ${validation.config_count} configs (${validation.unique_config_count} unique)`);
  logger.log(`Protocols: ${JSON.stringify(validation.protocols)}`);
  logger.log(`SHA-256: ${validation.sha256}`);
  logger.log(`Source selection: ${receipt.source.selection}${receipt.source.revision ? ` (${receipt.source.revision})` : ''}`);
  logger.log('Authority: read-only ingest; proxy activation and route mutation are blocked.');
  if (receiptPath) logger.log(`Receipt: ${receiptPath}`);

  return { ok: true, validation, receipt, receipt_path: receiptPath };
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  run().catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  });
}
