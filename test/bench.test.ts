// The bench's only knob: SERIAL=1 → one model call in flight across the shop; default → calls overlap.
import { test } from "node:test"
import assert from "node:assert/strict"
import type { InferenceRunner } from "@mozaik-ai/core"
import { initializeRuntime, modelCalls } from "../src/runtime.ts"
import { Notebook } from "../src/notebook/notebook.ts"

const runner = { run: () => new Promise((r) => setTimeout(() => r({ items: [] }), 20)), stream: async function* () {} } as unknown as InferenceRunner
initializeRuntime({ state: new Notebook({ currency: "INR", now: () => 0 }), inferenceRunnerConfig: { runner } })
const burst = async (serial: boolean) => {
  process.env.SERIAL = serial ? "1" : "0"
  modelCalls.max = 0
  await Promise.all(Array.from({ length: 5 }, () => runner.run({} as never)))
  return modelCalls.max
}

test("SERIAL=1 runs one model call at a time; default overlaps them", async () => {
  assert.equal(await burst(true), 1)
  assert.equal(await burst(false), 5)
})
