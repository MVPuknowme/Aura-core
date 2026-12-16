import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { collectL2Status } from "../lib/skygrid-l2-observations.mjs";

const HELP = `SKYGRID L2 observations
Usage: node scripts/skygrid-l2-observations.mjs [--live] [--out path]

Without --live, records blocked observations and makes no network requests.
--live reads explicitly configured Arbitrum, Scroll, and MegaETH endpoints.
--out writes a new private JSON file; an existing file is never overwritten.
Exit 0: all three heads observed; 2: partial/unavailable; 1: CLI/output error.
See docs/skygrid-l2-observations.md for endpoint and source-reference variables.
`;

export async function runL2ObservationCli({
  args = process.argv.slice(2), env = process.env, fetchImpl = globalThis.fetch,
  stdout = process.stdout, stderr = process.stderr
} = {}) {
  let enabled = false, outputPath = null;
  if (args.length === 1 && args[0] === "--help") {
    stdout.write(HELP);
    return 0;
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--live" && !enabled) enabled = true;
    else if (arg === "--out" && outputPath === null && args[index + 1] && !args[index + 1].startsWith("--")) outputPath = args[++index];
    else {
      stderr.write("SKYGRID L2 observations: arguments_invalid; use --help.\n");
      return 1;
    }
  }

  let runtimePolicy;
  try {
    runtimePolicy = JSON.parse(await readFile(new URL("../bridge/skygrid-emergency-onramp.pnpk", import.meta.url), "utf8"));
  } catch {
    stderr.write("SKYGRID L2 observations: runtime_policy_unavailable.\n");
    return 1;
  }
  let report;
  try {
    report = await collectL2Status({ env, enabled, runtimePolicy, fetchImpl });
  } catch {
    stderr.write("SKYGRID L2 observations: collection_failed.\n");
    return 1;
  }
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath !== null) {
    try {
      await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
      await writeFile(outputPath, json, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch {
      stderr.write("SKYGRID L2 observations: receipt_write_failed; choose a new private output path.\n");
      return 1;
    }
    stdout.write(`${JSON.stringify({ schema: report.schema, status: report.status, counts: report.counts, report_hash: report.report_hash, receipt_written: true }, null, 2)}\n`);
  } else stdout.write(json);
  return report.status === "observed" ? 0 : 2;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runL2ObservationCli();
}
