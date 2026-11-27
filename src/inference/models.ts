import type { AgentKind } from "../contracts.ts"
import { MOCK_MODELS } from "./scripted-runner.ts"

export const isLive = (): boolean => process.env.DEMO_MODE === "live"

/**
 * Model name to put in InferenceInput.model for an agent kind.
 * mock (default): "mock-<kind>" → ScriptedRunner script.
 * live: MODEL_<KIND> env (e.g. MODEL_MATCHER) ?? LIVE_MODEL ?? "claude-sonnet-5-5"; must be a name in
 * Mozaik's supportedModels (claude-sonnet-5-5 → AnthropicMessages reads ANTHROPIC_API_KEY;
 * gpt-5.4-mini → OpenAIResponses reads OPENAI_API_KEY). Per-kind overrides allow mixed mode
 * (e.g. live Concierge, mock everything else: DEMO_MODE=live with MODEL_MATCHER=mock-matcher …).
 */
export function modelFor(kind: AgentKind): string {
  if (!isLive()) return MOCK_MODELS[kind]
  return process.env[`MODEL_${kind.toUpperCase()}`] ?? process.env.LIVE_MODEL ?? "claude-sonnet-5-5"
}
