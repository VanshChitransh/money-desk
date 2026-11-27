import { defineRuntime } from "@mozaik-ai/core"
import type { Notebook } from "./notebook/notebook.ts"

// One runtime per process. State = the Notebook (read via resolveRuntime().state).
const rt = defineRuntime<Notebook>()
export const { resolveRuntime, resolveParticipant, join, leave, sendMessage, sendEvent } = rt

/** Model calls in flight now / at most (bench + test read these). */
export const modelCalls = { inFlight: 0, max: 0 }
let gate: Promise<unknown> = Promise.resolve()
/**
 * Bench baseline seam, default off. SERIAL=1 → one model call in flight across the WHOLE shop (one brain thinks for
 * everyone, in arrival order). Not a loop mutex: a front-desk loop awaits its specialists' loops inside ask_team, so a
 * loop-level lock would deadlock. Same agents, prompts, tools, guards and latency either way.
 */
export const initializeRuntime: typeof rt.initializeRuntime = (cfg) => {
  const runner = cfg.inferenceRunnerConfig?.runner
  if (runner) {
    const run = runner.run.bind(runner)
    const counted = async (input: Parameters<typeof run>[0]) => {
      modelCalls.max = Math.max(modelCalls.max, ++modelCalls.inFlight)
      try { return await run(input) } finally { modelCalls.inFlight-- }
    }
    runner.run = (input) => {
      if (process.env.SERIAL !== "1") return counted(input)
      const next = gate.then(() => counted(input))
      gate = next.catch(() => {})
      return next
    }
  }
  return rt.initializeRuntime(cfg)
}

/** Loops started minus loops answered (main decrements on model.answer). Used only to detect "desk idle". */
export const loops = { inFlight: 0 }
export const runLoop: typeof rt.runLoop = (...args) => {
  loops.inFlight++
  return rt.runLoop(...args)
}
