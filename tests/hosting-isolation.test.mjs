import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");

test("no deployment or promotion entry points remain", () => {
  for (const workflow of ["vercel-production-promote.yml", "promote-speak-245.yml"]) {
    assert.equal(existsSync(new URL(".github/workflows/" + workflow, root)), false, workflow);
  }
  for (const dir of ["", "apps/aura-work-agent/"]) {
    const pkg = JSON.parse(read(dir + "package.json"));
    assert.doesNotMatch(JSON.stringify(pkg), /@vercel\/|\bvercel (deploy|promote|build)\b/i);
    assert.deepEqual(JSON.parse(read(dir + "vercel.json")), { git: { deploymentEnabled: false } });
  }
  for (const page of ["public/index.html", "desktop-gpt/index.html", "apps/speak/index.html"]) {
    assert.doesNotMatch(read(page), /_vercel\/|window\.siq?\b/, page);
  }
  assert.doesNotMatch(read("apps/aura-work-agent/src/app/layout.tsx"), /@vercel\//);
});

test("route defaults do not send traffic to retired Vercel aliases", () => {
  for (const path of [
    "config/aurasky-domain.json", "postman/skygrid-autodrill.environment.template.json",
    "scripts/verify-skygrid-routes.mjs", "scripts/check-skygrid-public-routes.mjs",
    "scripts/skygrid-local-worker-start.mjs", "scripts/skygrid-training-drill.mjs",
    "scripts/skygrid-day1-smoke.mjs", "scripts/test-skygrid-routing-success.mjs",
    "scripts/aura-core-ai-selection-watch.mjs"
  ]) assert.doesNotMatch(read(path), /\.vercel\.app\b/i, path);
});

test("desktop and Postman use the local read-only Node API", async () => {
  const { default: handler } = await import("../api/runtime.mjs");
  const origin = "http://127.0.0.1:3000";
  const { allowed_routes } = JSON.parse(read("desktop-gpt/aura-route-policy.json"));
  const collection = JSON.parse(read("postman/skygrid-aura-desktop.generated.collection.json"));
  assert.equal(allowed_routes.length, 6);
  assert.deepEqual(collection.item.map(item => item.request.url.raw), allowed_routes);
  for (const item of collection.item) {
    assert.equal(item.request.method, "GET");
    assert.equal(new URL(item.request.url.raw).origin, origin);
    const url = new URL(item.request.url.raw);
    assert.equal(item.request.url.host.join("."), url.hostname);
    assert.equal(item.request.url.port, url.port);
    assert.equal(item.request.url.protocol + ":", url.protocol);
    const headers = new Map();
    const res = {
      setHeader(key, value) { headers.set(key.toLowerCase(), value); },
      getHeader(key) { return headers.get(key.toLowerCase()); },
      end(body) { this.payload = JSON.parse(body); }
    };
    await handler({ url: url.pathname, method: "GET", headers: { host: url.host },
      socket: { remoteAddress: "127.0.0.1" } }, res);
    assert.equal(res.statusCode, 200, url.pathname);
    assert.equal(res.payload.ok, true, url.pathname);
    if (url.pathname === "/api/compat/ios") assert.equal(res.payload.policy.failoverUnlockAllowed, false);
    if (url.pathname === "/api/panels/summary") assert.equal(res.payload.status.failover.state, "blocked");
  }
  for (const file of ["desktop-gpt/main.cjs", "apps/speak/index.html", "desktop-gpt/index.html",
    "config/aura-core-ramp-decisions.manifest.json", "scripts/aura-core-ai-ramp-switch.mjs"]) {
    assert.doesNotMatch(read(file), /\.vercel\.app\b|_vercel\/|platforms\?\.vercel/i, file);
  }
});

test("the advisory ramp check can read the configured Worker's health response", async () => {
  const { spawnSync } = await import("node:child_process");
  const script = `
    import worker from "./src/worker.js";
    globalThis.fetch = async (url, options) => {
      if (url !== "https://api.skygrid-protocol.net/health.json" || options.redirect !== "error") {
        throw new Error("unexpected destination");
      }
      return worker.fetch(new Request(url, options), {});
    };
    await import("./scripts/aura-core-ai-ramp-switch.mjs");
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root, encoding: "utf8", timeout: 15000,
    env: { ...process.env, PNPK_PATH: "bridge/skygrid-emergency-onramp.pnpk", ALLBRIDGE_STATUS_URL: "" }
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.active_ramp, "cloudflare_worker");
  assert.equal(result.health_url, "https://api.skygrid-protocol.net/health.json");
});

test("runtime packages contain no hosted gateway or deployment SDK", () => {
  for (const dir of ["", "apps/aura-work-agent/"]) {
    const pkg = JSON.parse(read(dir + "package.json"));
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(pkg[section] || {})) {
        assert.doesNotMatch(name, /^(?:ai$|vercel$|@vercel\/|@ai-sdk\/gateway$)/i);
      }
    }
    assert.equal(existsSync(new URL(dir + "vercel.ts", root)), false);
  }
  // Optional peer names in upstream metadata do not install packages.
  const snapshots = read("pnpm-lock.yaml").split(/^snapshots:\s*$/m)[1];
  assert.ok(snapshots);
  assert.doesNotMatch(snapshots, /^  ['"]?(?:@vercel\/|@ai-sdk\/gateway@|vercel@|ai@)/im);
});

test("retired public jobs have no authorized destination or replacement node", () => {
  const queue = JSON.parse(read("configs/skygrid-validation-node-work-queue.v1.json"));
  for (const id of ["job-public-route-sentinel-001", "job-domain-ownership-002"]) {
    const job = queue.jobs.find(item => item.job_id === id);
    assert.ok(job, id);
    assert.equal(job.node_id, null);
    assert.deepEqual(job.owned_targets, []);
    assert.match(job.status, /^blocked_/);
    assert.equal(job.validation_output_values.payout_status_change_allowed, false);
  }
  for (const file of ["configs/skygrid-validation-node-distribution.v1.json",
    "configs/skygrid-validation-node-work-queue.v1.json", "config/skygrid-route-manifest.json"]) {
    assert.doesNotMatch(read(file), /vercel/i, file);
  }
});
