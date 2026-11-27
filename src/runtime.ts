import { defineRuntime } from "@mozaik-ai/core"
import type { Notebook } from "./notebook/notebook.ts"

// One runtime per process. State = the Notebook (read via resolveRuntime().state).
const rt = defineRuntime<Notebook>()
export const { initializeRuntime, resolveRuntime, resolveParticipant, join, leave, sendMessage, sendEvent } = rt

/** Loops started minus loops answered (main decrements on model.answer). Used only to detect "desk idle". */
export const loops = { inFlight: 0 }
export const runLoop: typeof rt.runLoop = (...args) => {
  loops.inFlight++
  return rt.runLoop(...args)
}
