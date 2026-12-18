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
  assert.doesNotMatch(read("public/index.html"), /_vercel\//);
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
