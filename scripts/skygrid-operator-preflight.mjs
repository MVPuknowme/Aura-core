import { spawnSync } from "node:child_process";

if (!/^24\.\d+\.\d+$/.test(process.versions.node)) {
  console.error("SKYGRID operator preflight requires Node 24.x.");
  process.exit(1);
}

const production = process.argv.includes("--production");
// The eight operator checks have no need for release evidence.
let childEnv = process.env;
if (process.env.SKYGRID_RELEASE_EVIDENCE !== undefined || process.env.SKYGRID_RELEASE_TRUST !== undefined) {
  childEnv = { ...process.env };
  delete childEnv.SKYGRID_RELEASE_EVIDENCE;
  delete childEnv.SKYGRID_RELEASE_TRUST;
}

const gates = [
  {
    name: "operator_policy_and_artifact",
    args: [
      "--test",
      "tests/skygrid-operator-mode.test.mjs",
      "tests/skygrid-operator-artifact.test.mjs",
      "tests/skygrid-operator-preflight.test.mjs"
    ]
  },
  { name: "runtime_security", args: ["scripts/test-runtime-security.mjs"] },
  { name: "aerodrome_rpc", args: ["scripts/test-aerodrome-wallet-rpc.mjs"] },
  { name: "dual_lane_rpc", args: ["scripts/test-dual-lane-wallet-rpc.mjs"] },
  { name: "local_routing", args: ["scripts/test-local-wallet-routing.mjs"] },
  { name: "pnpk_policy", args: ["scripts/validate-pnpk.mjs"] },
  { name: "manifest_sync", args: ["scripts/verify-skygrid-manifest-sync.mjs"] },
  { name: "mcp_sdk", args: ["scripts/check-mcp-sdk.mjs"] }
];

for (const gate of gates) {
  console.log(`SKYGRID operator preflight: ${gate.name}`);
  const result = spawnSync(process.execPath, gate.args, {
    cwd: process.cwd(),
    env: childEnv,
    encoding: "utf8"
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`operator_preflight_failed:${gate.name}`);
  }
}

if (production) {
  const { runnerGate9 } = await import("../lib/skygrid-production-gate.mjs");
  const approval = runnerGate9(process.env);
  console.log(JSON.stringify(approval));
  if (approval.decision !== "PASS") process.exit(1);
  gates.push({ name: "production_signature" });
}

console.log(JSON.stringify({
  ok: true,
  check: "skygrid_operator_preflight",
  executionAllowed: false,
  gates: gates.map((gate) => gate.name)
}, null, 2));
