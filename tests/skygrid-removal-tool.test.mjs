import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { run } from "../scripts/skygrid-removal-tool.mjs";

async function makeFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "skygrid-removal-"));
  await mkdir(path.join(root, "config"), { recursive: true });
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });

  await writeFile(path.join(root, "config/skygrid-removal-map.v1.json"), JSON.stringify({
    schema_version: "1.0.0",
    tool: "skygrid-removal-tool",
    principles: ["fail_closed", "receipt_first"],
    targets: {
      "legacy-public-runtime-edge": {
        safe_default: true,
        operations: [
          {
            type: "prune_json_array_items",
            path: "legacy-routes.json",
            array_path: "rewrites",
            match_any: [{ source: "/" }, { source: "/health.json" }]
          }
        ]
      },
      "remote-public-ci-edge": {
        safe_default: true,
        operations: [
          {
            type: "assert_text",
            path: ".github/workflows/skygrid-ramp-smoke.yml",
            patterns: ["SKYGRID_CHECK_REMOTE_PUBLIC: \"false\""]
          },
          {
            type: "assert_absent_text",
            path: "scripts/skygrid-ramp-smoke.sh",
            patterns: ["AUTOMATION_BYPASS_SECRET"]
          }
        ]
      }
    }
  }, null, 2));

  await writeFile(path.join(root, "legacy-routes.json"), JSON.stringify({
    rewrites: [
      { source: "/", destination: "/api/runtime" },
      { source: "/health.json", destination: "/api/runtime" },
      { source: "/dispatch", destination: "/api/runtime" }
    ]
  }, null, 2));

  await writeFile(path.join(root, ".github/workflows/skygrid-ramp-smoke.yml"), "SKYGRID_CHECK_REMOTE_PUBLIC: \"false\"\n");
  await writeFile(path.join(root, "scripts/skygrid-ramp-smoke.sh"), "#!/usr/bin/env bash\necho local\n");
  return root;
}

test("dry-run plans removal without mutating legacy-routes.json", async () => {
  const root = await makeFixture();
  const logger = { log() {}, warn() {}, error() {} };

  const receipt = await run(["--dry-run"], root, logger);
  const parsed = JSON.parse(await readFile(path.join(root, "legacy-routes.json"), "utf8"));

  assert.equal(receipt.ok, true);
  assert.equal(receipt.mode, "dry-run");
  assert.equal(parsed.rewrites.length, 3);
  assert.equal(receipt.results.some((result) => result.status === "would_remove"), true);
});

test("apply removes only mapped rewrites and leaves local route", async () => {
  const root = await makeFixture();
  const logger = { log() {}, warn() {}, error() {} };

  const receipt = await run(["--apply", "--approved", "--target=legacy-public-runtime-edge"], root, logger);
  const parsed = JSON.parse(await readFile(path.join(root, "legacy-routes.json"), "utf8"));

  assert.equal(receipt.ok, true);
  assert.deepEqual(parsed.rewrites, [
    { source: "/dispatch", destination: "/api/runtime" }
  ]);
});

test("the repository removal plan verifies local CI without retired project files", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const receipt = await run(["--dry-run", "--no-receipt"], root, { log() {} });
  assert.equal(receipt.ok, true);
  assert.ok(receipt.results.some(result => result.target === "remote-public-ci-edge"));
  assert.ok(receipt.results.some(result => result.target === "smoke-bypass-secret-edge"));
  for (const result of receipt.results) {
    assert.doesNotMatch(result.path, /vercel/i);
    assert.match(result.status, /^verified(_absent)?$/);
  }
});
