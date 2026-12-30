import type { ModelSettings } from "@openai/agents";

export type AuraModelConfig = {
  model: string;
  modelSettings: ModelSettings;
};

// A missing or unsupported configuration must never select a smaller model.
export function readAuraModelConfig(
  environment: NodeJS.ProcessEnv = process.env,
): AuraModelConfig {
  const model = environment.OPENAI_MODEL?.trim();
  if (!model) {
    throw new Error("OPENAI_MODEL must name a model available to this API project.");
  }

  const effort = environment.OPENAI_REASONING_EFFORT?.trim() ?? "high";
  if (effort !== "high" && effort !== "xhigh" && effort !== "max") {
    throw new Error("OPENAI_REASONING_EFFORT must be high, xhigh, or max.");
  }

  return {
    model,
    modelSettings: {
      reasoning: { effort },
      truncation: "disabled",
    },
  };
}
