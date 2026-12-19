// docs/10 section 3.4. Optional, off by default. A model may only explain a decision; rules decide.
export interface LlmProvider {
  explain(decision: { agent: string; action: string; reason: string }): Promise<string | null>;
}

export const noLlm: LlmProvider = { explain: async () => null };

/** Returns the empty provider unless AGENT_LLM_PROVIDER is set and a provider is registered for it. */
export function llmFromEnv(registry: Record<string, () => LlmProvider> = {}): LlmProvider {
  const name = process.env.AGENT_LLM_PROVIDER;
  return name && registry[name] ? registry[name]() : noLlm;
}
