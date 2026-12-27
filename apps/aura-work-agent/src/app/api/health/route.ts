import { readAuraModelConfig } from "@/lib/model-config";

export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const required = [
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "DISCORD_BOT_TOKEN",
    "DISCORD_PUBLIC_KEY",
    "DISCORD_APPLICATION_ID",
    "GITHUB_TOKEN",
    "DISCORD_OPERATOR_USER_IDS",
  ];

  const missing = required.filter((name) => !process.env[name]);
  let modelConfigurationValid = false;
  try {
    readAuraModelConfig();
    modelConfigurationValid = true;
  } catch {
    // Report configuration validity without returning environment values.
  }

  return Response.json(
    {
      ok: missing.length === 0 && modelConfigurationValid,
      service: "Aura Work Agent",
      product: "SKYGRID Emergency Data On-Ramp",
      runtime: "discord-openai-github",
      state: process.env.REDIS_URL ? "redis" : "memory",
      missing,
      modelConfigurationValid,
      timestamp: new Date().toISOString(),
    },
    { status: missing.length === 0 && modelConfigurationValid ? 200 : 503 },
  );
}
