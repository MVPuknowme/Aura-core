import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runL2ObservationCli } from "../scripts/skygrid-l2-observations.mjs";

function io() {
  let output = "", errors = "";
  return { stdout: { write: (text) => { output += text; } }, stderr: { write: (text) => { errors += text; } }, output: () => output, errors: () => errors };
}
test("CLI defaults to zero network calls and explicit blocked observations", async () => {
  const capture = io(); let requests = 0;
  const exit = await runL2ObservationCli({ args: [], env: {}, ...capture, fetchImpl: () => { requests++; throw new Error("must not run"); } });
  assert.equal(exit, 2);
  assert.equal(requests, 0);
  const report = JSON.parse(capture.output());
  assert.equal(report.counts.blocked, 3);
  assert.equal(report.observations.every((r) => r.failures.includes("observation_not_enabled")), true);
});
test("CLI rejects unknown and duplicate flags without echoing their contents", async () => {
  for (const args of [["--sign=private-key"], ["--live", "--live"], ["--out"], ["--out", "--live"]]) {
    const capture = io();
    assert.equal(await runL2ObservationCli({ args, ...capture }), 1);
    assert.match(capture.errors(), /arguments_invalid/);
    assert.doesNotMatch(capture.errors(), /private-key/);
  }
});
test("CLI writes private evidence and never overwrites an existing receipt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "skygrid-l2-"));
  const output = join(directory, "receipts", "sample.json");
  try {
    const capture = io();
    assert.equal(await runL2ObservationCli({ args: ["--out", output], env: {}, ...capture }), 2);
    const original = await readFile(output, "utf8");
    assert.equal(JSON.parse(original).counts.blocked, 3);
    if (process.platform !== "win32") assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(capture.output()).receipt_written, true);
    assert.equal(await runL2ObservationCli({ args: ["--out", output], env: {}, ...io() }), 1);
    assert.equal(await readFile(output, "utf8"), original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
