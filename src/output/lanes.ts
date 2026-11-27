import { createHuman, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import type { EventPayloads, Money } from "../contracts.ts"
import { format } from "../money.ts"
import { resolveRuntime } from "../runtime.ts"
import { clock } from "../world/clock.ts"

// Mozaik prints this once per loop; it's noise in the lanes view.
const warn = console.warn
console.warn = (...a: unknown[]) => {
  if (typeof a[0] === "string" && a[0].startsWith("mozaik cloud: no API key")) return
  warn(...a)
}

const COLORS = [36, 33, 35, 32, 34, 91, 92, 93, 94, 95, 96] // ANSI fg
const colorOf = new Map<string, number>()
const paint = (name: string, s: string) => {
  if (!process.stdout.isTTY || process.env.NO_COLOR) return s
  if (!colorOf.has(name)) colorOf.set(name, COLORS[colorOf.size % COLORS.length])
  return `\x1b[${colorOf.get(name)}m${s}\x1b[0m`
}
const m = (x: Money) => format(x)
const cut = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + "…" : s)

type P<K extends keyof EventPayloads> = EventPayloads[K]
// One line per event type; undefined = hidden.
const LINE: Record<string, (p: any) => string | undefined> = {
  "chat.message": (p: P<"chat.message">) => `${p.chatId} ← "${cut(p.text)}"`,
  "chat.reply": (p: P<"chat.reply">) => `${p.chatId} → "${cut(p.text)}"`,
  "screenshot.sent": (p: P<"screenshot.sent">) => `${p.chatId} sent screenshot ${"unreadable" in p.image ? "(unreadable)" : `${m(p.image.amount)} ref ${p.image.ref}`}`,
  "screenshot.read": (p: P<"screenshot.read">) => `${p.chatId} claim ${p.claim ? `${m(p.claim.amount)} ref ${p.claim.ref}` : "unreadable"}`,
  "order.created": (p: P<"order.created">) => `order ${p.orderId} for ${p.chatId}, due ${m(p.due)}`,
  "payment.received": (p: P<"payment.received">) => `${p.paymentId} ${m(p.amount)} from ${p.payerName} ref "${p.ref}"`,
  "match.made": (p: P<"match.made">) => `match.made ${p.paymentId} → ${p.orderId} (rule: ${p.rule})`,
  "match.needs_human": (p: P<"match.needs_human">) => `${p.approvalId}: ${p.paymentId} needs owner — ${p.candidates.map((c) => `${c.orderId}@${c.confidence}`).join(", ")} (${cut(p.reason, 60)})`,
  "amount.mismatch": (p: P<"amount.mismatch">) => `${p.orderId} paid ${m(p.paid)} of ${m(p.due)}`,
  "claim.unverified": (p: P<"claim.unverified">) => `FAKE? ${p.chatId} ref ${p.ref} not in bank feed`,
  "order.paid": (p: P<"order.paid">) => `${p.orderId} PAID`,
  "order.shipped": (p: P<"order.shipped">) => `${p.orderId} SHIPPED`,
  "refund.requested": (p: P<"refund.requested">) => `${p.chatId} wants refund for ${p.orderId}`,
  "guard.vetoed": (p: P<"guard.vetoed">) => `VETO (${p.guard}) ${p.orderId ?? p.chatId ?? ""}: ${cut(p.reason)}`,
  "day.closed": () => `day closed → reconcile`,
  // Round 2 staff: the fan-out (asks go out in the same tick, answers come back with tool facts) and handoffs to the owner.
  "staff.request": (p: P<"staff.request">) => `${p.chatId} asks ${p.toRole}: "${cut(p.question, 60)}"`,
  "staff.answer": (p: P<"staff.answer">) => `${p.chatId} answer (${p.facts.map((f) => f.source).filter((x, i, a) => a.indexOf(x) === i).join(", ") || "no facts"}): "${cut(p.answer, 60)}"`,
  "staff.task": (p: P<"staff.task">) => (p.status === "handoff" && p.toStaffId === "owner" ? `${p.chatId} HANDED TO OWNER: ${cut(p.summary, 70)}` : undefined),
  "chat.opened": (p: P<"chat.opened">) => `${p.chatId} opened from ${p.channel.replace("_", " ")}${p.liveTitle ? ` · ${p.liveTitle}` : ""}`,
  // Only tool calls that don't already surface as a domain event; model.answer just repeats the reply → hidden.
  "function_call.started": (p: { call: { name: string; args: string } }) =>
    ["request_shipment", "write_gap_notes", "quote"].includes(p.call.name) ? `tool ${p.call.name}(${cut(p.call.args, 70)})` : undefined,
}

/** Extra listeners for every lane line (the UI bridge). */
export const noteTaps: ((who: string, text: string) => void)[] = []

/** Print a lane line for something that isn't an event (e.g. the Owner's decision). */
export function note(name: string, text: string): void {
  const who = name.replace("Concierge chat-", "Concierge ")
  for (const tap of noteTaps) tap(who, text)
  const t = (clock.now() / 1000).toFixed(1).padStart(5)
  console.log(paint(who, `[t=${t}s] [${who.slice(0, 17).padEnd(17)}] ${text}`))
}

const spec = new (class extends SituationSpecification {
  isSatisfiedBy = ({ event }: SituationContext) => event.type in LINE
})()

/** Prints `[t=12.4s] [Matcher   ] match.made P-07 → MD-0003 (rule: ref)`. Hides inference.* / message_received.* noise. */
export const lanes = createHuman({
  name: "Lanes",
  capabilities: [],
  handlers: [
    {
      specification: spec,
      processor: {
        apply: ({ event }) => {
          let text: string | undefined
          try {
            text = LINE[event.type](event.payload)
          } catch {
            text = event.type // never crash the bus over a print
          }
          if (!text) return
          note(resolveRuntime().state.getParticipant(event.producerId)?.getManifest().name ?? event.producerId, text)
        },
      },
    },
  ],
})
