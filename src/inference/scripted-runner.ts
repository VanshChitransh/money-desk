import {
  FunctionCallItem,
  FunctionCallOutputItem,
  ModelMessageItem,
  SemanticEvent,
  UserMessageItem,
  supportedModels as liveModels,
  type InferenceInput,
  type InferenceOutput,
  type InferenceRunner,
} from "@mozaik-ai/core"
import { setTimeout as sleep } from "node:timers/promises"
import type { AgentKind } from "../contracts.ts"

type GenerativeModel = (typeof liveModels)[number]

/**
 * Mock-mode brain. Mozaik's InferenceInput doesn't name the agent, so each agent kind gets its own
 * model name ("mock-concierge", …) and we switch on input.model.
 *
 * IMPORTANT (verified in index.mjs): when `inferenceRunnerConfig.runner` is set, Mozaik IGNORES
 * `supportedModels`. So this runner is ALWAYS installed, and any non-mock model name is forwarded to
 * the matching real endpoint from Mozaik's built-in `supportedModels` (live mode / mixed mode).
 */
export type Script = (input: InferenceInput) => InferenceOutput | Promise<InferenceOutput>

export const MOCK_MODELS = {
  concierge: "mock-concierge",
  screenshot: "mock-screenshot",
  matcher: "mock-matcher",
  books: "mock-books",
  // Round 2 (W0): W2 registers these with registerScript() in src/inference/scripts/{stock,delivery,care}.ts + imports them in scripts/index.ts.
  stock: "mock-stock",
  delivery: "mock-delivery",
  care: "mock-care",
} as const satisfies Record<AgentKind, string>

const scripts = new Map<string, Script>()
/** T2/T3 call this at import time of their scripts module. Last registration wins. */
export function registerScript(model: string, fn: Script): void {
  scripts.set(model, fn)
}

/**
 * Simulated LLM latency per call (bench relies on this). LATENCY_MS env; default 800 ms scaled by TIME_SCALE (≤ 1),
 * so a mock call costs the same VIRTUAL time at every speed (FX-A: at Fast 0.3 an unscaled 800 ms = 2.7 virtual s per
 * call ≈ 15 virtual s per fan-out reply, the "guest waits minutes" bug).
 */
export const latencyMs = (): number => Number(process.env.LATENCY_MS ?? Math.round(800 * Math.min(1, Number(process.env.TIME_SCALE ?? 1))))

export class ScriptedRunner implements InferenceRunner {
  constructor(private readonly live: GenerativeModel[] = liveModels) {}

  async run(input: InferenceInput): Promise<InferenceOutput> {
    const script = scripts.get(input.model)
    if (script) {
      await sleep(latencyMs())
      return script(input)
    }
    const real = this.live.find((m) => m.specification.name === input.model)
    if (!real) throw new Error(`No script or live model for "${input.model}" (did you import the scripts module?)`)
    return real.endpoint.infer(input) // ponytail: skips Mozaik's request validator (not exported)
  }

  async *stream(input: InferenceInput): AsyncGenerator<SemanticEvent> {
    yield SemanticEvent.create("inference.output", input.model, await this.run(input))
  }
}

// ─────────── Helpers for writing scripts ───────────

/** Script output: "call this tool". Mozaik will run tool.invoke(JSON.parse(args)) and loop back to inference. */
export const callTool = (name: string, args: Record<string, unknown>): InferenceOutput => ({
  items: [FunctionCallItem.rehydrate({ callId: `call_${crypto.randomUUID()}`, name, args: JSON.stringify(args) })],
  tokenUsage: undefined,
  rowResponse: { mock: true },
})

/** Script output: final answer. Ends the loop; Mozaik publishes "model.answer" with payload {answer, loopId}. */
export const say = (text: string): InferenceOutput => ({
  items: [ModelMessageItem.rehydrate({ text })],
  tokenUsage: undefined,
  rowResponse: { mock: true },
})

const items = (input: InferenceInput) => input.context.getItems()

/** Text of the most recent user message (what runLoop's `message` became). */
export const lastUserText = (input: InferenceInput): string =>
  [...items(input)].reverse().find((i): i is UserMessageItem => i instanceof UserMessageItem)?.content.text ?? ""

/**
 * If the LAST context item is a tool result, return it ({name, output}); else undefined.
 * Use it to decide "I already called the tool, now answer" vs "first turn, call a tool".
 */
export function lastToolResult(input: InferenceInput): { name: string; output: string } | undefined {
  const all = items(input)
  const last = all[all.length - 1]
  if (!(last instanceof FunctionCallOutputItem)) return undefined
  const call = all.find((i): i is FunctionCallItem => i instanceof FunctionCallItem && i.callId === last.callId)
  return { name: call?.name ?? "?", output: last.output.text }
}
