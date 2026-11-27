// C2 Fact checker: vetoes a Concierge send_reply that states a money number not in this chat's facts.
import {
  FunctionCallOutputItem,
  type ExecutableTransition,
  type FunctionCallItem,
  type InferenceInput,
  type InterceptionHandler,
} from "@mozaik-ai/core"
import type { ChatId, Fact, Money } from "../contracts.ts"
import { emit } from "../emit.ts"
import { format, money, sub } from "../money.ts"
import { resolveRuntime } from "../runtime.ts"
import { loadConfig } from "../config.ts"
import { loadMarket, marketId } from "../market.ts"

/** Participant name of a chat's Concierge (the veto is emitted with its id as producer). */
export const conciergeName = (chatId: ChatId): string => `Concierge ${chatId}`

const recorded = new Map<ChatId, Money[]>()
/** Concierge tools / handlers call this for numbers that came from code (quote totals, mismatch payloads). */
export function recordFact(chatId: ChatId, ...ms: Money[]): void {
  recorded.set(chatId, [...(recorded.get(chatId) ?? []), ...ms])
}

// ── Staff facts (W2): stock counts, delivery days, policy days, fees. Money labels go to the money facts above. ──
type Counts = { count: Set<number>; days: Set<number>; literals: Set<string> }
const counts = new Map<ChatId, Counts>()
const countsOf = (chatId: ChatId): Counts => {
  let c = counts.get(chatId)
  if (!c) counts.set(chatId, (c = { count: new Set(), days: new Set(), literals: new Set() }))
  return c
}
/** Facts from staff answers (Fact.label decides the kind: price/fee → money, "day" → days, stock → count, place → literal). */
export function recordStaffFacts(chatId: ChatId, facts: Fact[], currency = loadConfig().config.currency): void {
  const c = countsOf(chatId)
  for (const f of facts) {
    const nums = String(f.value).match(/\d+/g)?.map(Number) ?? []
    if (/price|fee|amount|total/i.test(f.label) && typeof f.value === "number") recordFact(chatId, money(f.value, currency))
    else if (/day/i.test(f.label)) nums.forEach((n) => c.days.add(n))
    else if (/stock|left|pieces/i.test(f.label)) nums.forEach((n) => c.count.add(n))
    else if (/place/i.test(f.label)) c.literals.add(String(f.value))
  }
}
/** The owner typed it to the customer, so Mila may repeat it: every number in it is allowed (money, days, counts). */
export function recordOwnerFacts(chatId: ChatId, text: string, locale = loadConfig().config.locale, currency = loadConfig().config.currency): void {
  const c = countsOf(chatId)
  for (const tok of numbersIn(text)) {
    const minor = toMinor(tok, locale)
    if (minor !== null) recordFact(chatId, money(minor, currency))
  }
  for (const n of text.match(/\d+/g)?.map(Number) ?? []) (c.days.add(n), c.count.add(n))
}
export const allowedCounts = (chatId: ChatId): Counts => countsOf(chatId)

const DAYS = (locale: string) => new RegExp(`(\\d+)(?:\\s*(?:-|–|to|do)\\s*(\\d+))?\\s*(?:working\\s+|business\\s+|radnih\\s+)?(?:days?|dana${locale === "en-IN" ? "|din" : ""})\\b`, "gi")
const PIECES = /(?<![\d.,])(\d+)\s*(?:pieces?|pcs|left|in stock|komad\w*)\b|\bonly\s+(\d+)\b/gi
/** Stock counts / day numbers in text that no staff tool said for this chat. "3 pieces", "only 1", "2–4 days", "14 dana". */
export function unknownCounts(text: string, allowed: Counts, locale = loadConfig().config.locale): string[] {
  const bad: string[] = []
  text = text.replace(/\bMD-\d+\b/gi, "")
  for (const m of text.matchAll(DAYS(locale))) for (const n of [m[1], m[2]]) if (n && !allowed.days.has(Number(n))) bad.push(`${n} days`)
  for (const m of text.matchAll(PIECES)) {
    const n = m[1] ?? m[2]
    if (n && !allowed.count.has(Number(n))) bad.push(`${n} pieces`)
  }
  return bad
}

/** Every money value this chat's Concierge may state: recorded quotes + live order due / ledger balance / open remainder / matched payments. */
export function allowedFacts(chatId: ChatId): Money[] {
  const nb = resolveRuntime().state
  const out = [...(recorded.get(chatId) ?? [])]
  for (const o of nb.orders.byChat(chatId)) {
    const bal = nb.ledger.balanceOf(o.orderId)
    out.push(o.due, bal)
    if (bal.minor < o.due.minor) out.push(sub(o.due, bal))
    for (const m of nb.matches.byOrder(o.orderId)) {
      const p = nb.payments.get(m.paymentId)
      if (p) out.push(p.amount)
    }
  }
  return out
}

/** Number tokens as written ("4.999,00", "4,999.00", "4999"). Order codes (MD-0001) are ids, not numbers. */
export function numbersIn(text: string): string[] {
  return text.replace(/\bMD-\d+\b/gi, "").match(/\d[\d.,\u00a0\u202f]*\d|\d/g) ?? []
}

/**
 * A money token → minor units, read with the locale's separators ("4.999,00" sr-RS / "4,999.00" en-IN → 499900).
 * Strict: the integer part must be grouped exactly as the locale prints it and decimals must be 2 digits, so
 * "4999", "499.900" (as 4.999,00) or "49,9" never slip through as "the same digits". null = not a valid amount.
 */
export function toMinor(tok: string, locale: string): number | null {
  const parts = new Intl.NumberFormat(locale).formatToParts(12345.6)
  const dec = parts.find((x) => x.type === "decimal")!.value
  const i = tok.lastIndexOf(dec)
  const [int, frac] = i >= 0 ? [tok.slice(0, i), tok.slice(i + 1)] : [tok, "00"]
  if (!/^\d{2}$/.test(frac)) return null
  const digits = int.replace(/\D/g, "")
  if (!digits || new Intl.NumberFormat(locale).format(BigInt(digits)) !== int.replace(/[\u00a0\u202f ]/g, "\u00a0")) return null
  return Number(digits) * 100 + Number(frac)
}

/** Every size name with a digit in the market catalog ("blouse 36", "180×35 cm", "38"-style sizes stay as words). */
const SIZE_LABELS = [...new Set(loadMarket(marketId()).catalog.items.flatMap((p) => p.sizes.map((x) => x.size)).filter((x) => /\d/.test(x) && /\D/.test(x)))].sort((a, b) => b.length - a.length)

const CURRENCY_NEAR = /^\s*(RSD|din|INR|Rs\.?|₹)|(RSD|din|INR|Rs\.?|₹)\s*$/i

/**
 * Money tokens in text whose minor units aren't a fact (exact compare). A token is treated as money if it has a
 * separator, >2 digits, or a currency next to it. ponytail: bare ≤2-digit numbers (qty, hours, "20%") pass; years would be vetoed.
 */
export function unknownNumbers(text: string, facts: Money[], locale = loadConfig().config.locale): string[] {
  const ok = new Set(facts.map((f) => f.minor))
  const clean = text.replace(/\bMD-\d+\b/gi, "")
  const bad: string[] = []
  for (const m of clean.matchAll(/\d[\d.,\u00a0\u202f]*\d|\d/g)) {
    const tok = m[0]
    const around = clean.slice(Math.max(0, m.index - 4), m.index) + "|" + clean.slice(m.index + tok.length, m.index + tok.length + 5)
    const moneyish = /[.,\u00a0\u202f]/.test(tok) || tok.length > 2 || around.split("|").some((side) => CURRENCY_NEAR.test(side))
    if (!moneyish) continue
    const minor = toMinor(tok, locale)
    if (minor === null || !ok.has(minor)) bad.push(tok)
  }
  return bad
}

export class FactCheckerInterceptor implements InterceptionHandler {
  constructor(readonly chatId: ChatId) {}

  isSatisfiedBy(t: ExecutableTransition): boolean {
    return t.nextStateId === "function_call" && (t.input as { call: FunctionCallItem }).call.name === "send_reply"
  }

  // Must never throw (unhandled rejection = process crash). On internal error it fails CLOSED: the draft is rejected
  // and the model must answer without numbers, so an unchecked amount never reaches a customer.
  async handle(t: ExecutableTransition): Promise<ExecutableTransition> {
    try {
      const { call, inferenceInput } = t.input as { call: FunctionCallItem; inferenceInput: InferenceInput }
      const raw = String(JSON.parse(call.args).text ?? "")
      const facts = allowedFacts(this.chatId)
      const counted = allowedCounts(this.chatId)
      // Places the customer named (pincode "395007") are not amounts.
      // Size names ("blouse 36", "180×35 cm") are labels, not amounts or counts (I1: "blouse 36 is ₹8,499.00" was vetoed).
      const text = [...counted.literals, ...SIZE_LABELS].reduce((t, l) => t.split(l).join(" "), raw).replace(/\b(?:blouse|size|eu|vel\.?|veli[čc]ina)\s*\d+\b/gi, " ")
      const bad = [...unknownNumbers(text, facts), ...unknownCounts(text, counted)]
      if (bad.length === 0) return t
      const allowed = [...new Set(facts.filter((f) => f.minor > 0).map((f) => format(f)))].join(", ") || "none"
      const list = (xs: Set<number>) => [...xs].sort((a, b) => a - b).join(", ") || "none"
      const reason = `${bad.join(", ")} not in facts for ${this.chatId} (allowed: ${allowed}; stock counts: ${list(counted.count)}; days: ${list(counted.days)})`
      const producer = [...resolveRuntime().state.participants.values()].find((p) => p.getManifest().name === conciergeName(this.chatId))
      if (producer) emit("guard.vetoed", producer.getId(), { guard: "fact_checker", reason, chatId: this.chatId, draft: raw, bad }, raw)
      inferenceInput.context.addContextItems([
        call,
        FunctionCallOutputItem.create(call.callId, `Rejected: ${reason}. Rewrite the reply using only these numbers, or none.`),
      ])
      return { nextStateId: "inference", input: inferenceInput }
    } catch (e) {
      console.error("[fact-checker] internal error, blocking the draft:", e)
      try {
        const { call, inferenceInput } = t.input as { call: FunctionCallItem; inferenceInput: InferenceInput }
        inferenceInput.context.addContextItems([call, FunctionCallOutputItem.create(call.callId, "Rejected: the fact check could not run. Rewrite the reply without any numbers.")])
        return { nextStateId: "inference", input: inferenceInput }
      } catch {
        return t // the transition itself is malformed: nothing to block
      }
    }
  }
}
