import { SituationSpecification, type SituationHandler } from "@mozaik-ai/core"
import type { EventPayloads, EventType } from "../../contracts.ts"

/** Handler for one event type. Never throws (a throw inside Mozaik dispatch can crash the process). */
export function on<K extends EventType>(type: K, fn: (p: EventPayloads[K]) => void): SituationHandler {
  const specification = new (class extends SituationSpecification {
    isSatisfiedBy = ({ event }: { event: { type: string } }) => event.type === type
  })()
  return {
    specification,
    processor: {
      apply: ({ event }) => {
        try {
          fn(event.payload as EventPayloads[K])
        } catch (e) {
          console.error(`[${type}] handler error:`, e)
        }
      },
    },
  }
}
