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

test("desktop probes and Postman use the primary PNPK origin for read-only checks", () => {
  const policy = JSON.parse(read("bridge/skygrid-emergency-onramp.pnpk"));
  const origin = policy.platforms.cloudflare_worker.domain;
  assert.equal(origin, "https://api.skygrid-protocol.net");
  const { allowed_routes } = JSON.parse(read("desktop-gpt/aura-route-policy.json"));
  const collection = JSON.parse(read("postman/skygrid-aura-desktop.generated.collection.json"));
  assert.ok(allowed_routes.length > 0);
  assert.deepEqual(collection.item.map(item => item.request.url.raw), allowed_routes);
  for (const item of collection.item) {
    assert.equal(item.request.method, "GET");
    assert.equal(new URL(item.request.url.raw).origin, origin);
    assert.equal(item.request.url.host.join("."), new URL(origin).hostname);
  }
  for (const file of ["desktop-gpt/main.cjs", "apps/speak/index.html", "desktop-gpt/index.html",
    "config/aura-core-ramp-decisions.manifest.json", "scripts/aura-core-ai-ramp-switch.mjs"]) {
    assert.doesNotMatch(read(file), /\.vercel\.app\b|_vercel\/|platforms\?\.vercel/i, file);
  }
});
