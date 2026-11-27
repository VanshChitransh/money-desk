// STALE-1 Stale chase guard: a send_reply that asks for money is re-checked against the notebook at send time.
// The order's remaining due (due − ledger balance) may have dropped while the model was typing (balance landed between
// amount.mismatch and the reply) → the chase is STALE: vetoed, the customer is never asked for money that already arrived.
// Runs BEFORE the Fact checker; chain() hands a send_reply to the first handler whose isSatisfiedBy is true, so this one
// claims a call only when it is stale and every other draft falls through to the Fact checker.
import { FunctionCallOutputItem, type ExecutableTransition, type FunctionCallItem, type InferenceInput, type InterceptionHandler } from "@mozaik-ai/core"
import type { ChatId, Money, OrderId } from "../contracts.ts"
import { emit } from "../emit.ts"
import { format, money } from "../money.ts"
import { resolveRuntime } from "../runtime.ts"
import { loadConfig } from "../config.ts"
import { conciergeName, toMinor } from "./fact-checker.ts"

// ponytail: phrase list (en / Hinglish / Serbian); a live model's new wording for "pay the rest" slips past, add phrases as seen.
const CHASE = /still to go|remaining|\bbalance\b|left to pay|still due|\bowe[sd]?\b|please pay|pay (?:the rest|now)|pay ?link|payment link|link above|tap pay|takes? the rest|\bbaa?ki\b|bacha|pending|preosta\w*|ostat\w*|doplat\w*|uplatite|platite|link za pla[cć]anje/gi

export type Stale = { orderId: OrderId; asked: number; now: number; currency: Money["currency"] }

/**
 * Is this draft a chase for money that is no longer owed? Pure read of the notebook.
 * Order = the MD code in the text, else the chat's latest order. Amount asked = the money token nearest a chase phrase
 * (none → any chase to a fully paid order is stale). Stale when the remaining due now is below the amount asked.
 */
export function staleChase(chatId: ChatId, text: string, locale = loadConfig().config.locale): Stale | null {
  const phrases = [...text.matchAll(CHASE)].map((m) => m.index)
  if (!phrases.length) return null
  const nb = resolveRuntime().state
  const mine = nb.orders.byChat(chatId)
  const named = mine.filter((o) => new RegExp(`\\b${o.orderId}\\b`, "i").test(text))
  const orders = named.length ? named : mine.slice(-1)
  // Money tokens with their position (order codes blanked, same length). "₹0.00 so far" / "2 days" are not an ask.
  const clean = text.replace(/\bMD-\d+\b/gi, (m) => " ".repeat(m.length))
  const amounts = [...clean.matchAll(/\d[\d.,\u00a0\u202f]*\d|\d/g)].flatMap((m) => {
    const minor = /[.,\u00a0\u202f]/.test(m[0]) || m[0].length > 2 ? toMinor(m[0], locale) : null
    return minor && minor > 0 ? [{ minor, at: m.index }] : []
  })
  const dist = (at: number) => Math.min(...phrases.map((p) => Math.abs(p - at)))
  const asked = amounts.sort((a, b) => dist(a.at) - dist(b.at))[0]?.minor
  for (const o of orders) {
    const now = Math.max(0, o.due.minor - nb.ledger.balanceOf(o.orderId).minor)
    if (asked === undefined ? now === 0 : now < asked) return { orderId: o.orderId, asked: asked ?? 0, now, currency: o.due.currency }
  }
  return null
}

const argsOf = (t: ExecutableTransition) => (t.input as { call: FunctionCallItem; inferenceInput: InferenceInput })

export class StaleChaseInterceptor implements InterceptionHandler {
  constructor(readonly chatId: ChatId) {}

  // Fail closed: if the check itself throws, claim the call so handle() blocks it.
  isSatisfiedBy(t: ExecutableTransition): boolean {
    if (t.nextStateId !== "function_call" || argsOf(t).call.name !== "send_reply") return false
    try {
      return staleChase(this.chatId, String(JSON.parse(argsOf(t).call.args).text ?? "")) !== null
    } catch {
      return true
    }
  }

  // chain() calls handle in the same sync tick as isSatisfiedBy, so the notebook hasn't moved in between.
  async handle(t: ExecutableTransition): Promise<ExecutableTransition> {
    try {
      const { call, inferenceInput } = argsOf(t)
      let tell = "Rejected: the stale-payment check could not run. Don't ask for money; tell the customer you'll confirm the payment status."
      try {
        const raw = String(JSON.parse(call.args).text ?? "")
        const s = staleChase(this.chatId, raw)
        if (s) {
          const f = (minor: number) => format(money(minor, s.currency))
          const state = s.now === 0 ? `${s.orderId} is now fully paid` : `only ${f(s.now)} remains on ${s.orderId}`
          const reason = `${s.orderId}: draft asks for ${s.asked ? f(s.asked) : "payment"}, now due ${f(s.now)}`
          const producer = [...resolveRuntime().state.participants.values()].find((p) => p.getManifest().name === conciergeName(this.chatId))
          if (producer) emit("guard.vetoed", producer.getId(), { guard: "stale_chase", reason, chatId: this.chatId, orderId: s.orderId, draft: raw }, raw)
          tell = `Rejected: STALE — ${state}. Don't ask for money; confirm instead.`
        }
      } catch (e) {
        console.error("[stale-chase] internal error, blocking the draft:", e)
      }
      inferenceInput.context.addContextItems([call, FunctionCallOutputItem.create(call.callId, tell)])
      return { nextStateId: "inference", input: inferenceInput }
    } catch {
      return t // the transition itself is malformed: nothing to block
    }
  }
}
