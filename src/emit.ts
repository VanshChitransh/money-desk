import { SemanticEvent } from "@mozaik-ai/core"
import type { EventPayloads, EventType } from "./contracts.ts"
import { resolveRuntime, sendEvent } from "./runtime.ts"

/**
 * Publish a domain event AND record it in the notebook's EventLog.
 * Log first, then publish: handlers run synchronously inside sendEvent and may log their own
 * follow-ups, so logging first keeps cause before effect in the log.
 * refs = every string payload field whose key ends in "Id" (orderId, paymentId, chatId, approvalId).
 * producerId must be a joined participant id (sendEvent throws otherwise).
 */
export function emit<K extends EventType>(type: K, producerId: string, payload: EventPayloads[K], detail?: string): void {
  const runtime = resolveRuntime()
  const refs: Record<string, string> = {}
  for (const [k, v] of Object.entries(payload)) if (k.endsWith("Id") && typeof v === "string") refs[k] = v
  const actor = runtime.getParticipant(producerId)?.getManifest().name ?? producerId
  runtime.state.log.append({ actor, action: type, refs, ...(detail ? { detail } : {}) })
  sendEvent(SemanticEvent.create(type, producerId, payload), producerId)
}

/** Typed payload read inside a SituationProcessor: `const p = payloadOf(ctx.event, EVENTS.matchMade)`. */
export function payloadOf<K extends EventType>(event: SemanticEvent, type: K): EventPayloads[K] | undefined {
  return event.type === type ? (event.payload as EventPayloads[K]) : undefined
}
