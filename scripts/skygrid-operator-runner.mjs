import {
  applyOperatorMode,
  resolveOperatorConfig
} from "../config/skygrid-operator.mjs";

const args = process.argv.slice(2);
const command = args[0] || "status";

function argumentValue(name) {
  const prefix = `${name}=`;
  const direct = args.find((value) => value.startsWith(prefix));
  if (direct) return direct.slice(prefix.length);
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

if (args.some(arg => /^--vercel-bypass(?:=|$)/i.test(arg))) {
  throw new Error("invalid_vercel_bypass_mode");
}

const operator = argumentValue("--operator");

if (command === "status") {
  const config = resolveOperatorConfig({
    ...process.env,
    ...(operator ? { SKYGRID_OPERATOR: operator } : {})
  });
  console.log(JSON.stringify({ ok: true, ...config }, null, 2));
} else if (command === "local") {
  const config = applyOperatorMode({ operator, runtimeMode: "local" });
  console.log(`SKYGRID operator ${config.operator} starting local runtime`);
  await import("./skygrid-local-runtime-server.mjs");
} else if (command === "local-container") {
  const config = applyOperatorMode({ operator, runtimeMode: "local-container" });
  process.env.HOST ||= "0.0.0.0";
  console.log(
    `SKYGRID operator ${config.operator} starting local container`
  );
  await import("./skygrid-local-runtime-server.mjs");
} else {
  console.error(`Unknown operator command: ${command}`);
  process.exitCode = 2;
}
