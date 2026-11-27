// player.ts — Round 2 (I1) scenario player: plays a W1 Scenario (script-types.ts DSL) on the virtual clock.
// Every customer is one async story: arrives (chat.opened from the live), types, sends, then WAITS for the shop's reply
// before the next turn, like a real WhatsApp chat. Money goes through the bank feed (pay()), payment screenshots through
// screenshot.sent, so the real Matcher / Fact check / Dispatch check / Books handle everything.
import { createHuman, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import type { ChatId, Market, Money, Order } from "../contracts.ts"
import { EVENTS } from "../contracts.ts"
import { emit, payloadOf } from "../emit.ts"
import { money } from "../money.ts"
import { resolveRuntime } from "../runtime.ts"
import { bankFeed, pay as bankPay } from "./bank-feed.ts"
import { clock, ensureJoined } from "./clock.ts"
import type { PayAmount, Scenario, ScriptedCustomer, ScriptStep } from "./script-types.ts"

export type PlayerOpts = {
  /** Multiplies arrivals and pauses (UI uses > 1 so a judge can follow; terminal demo 1). */
  pace?: number
  /** Bank's spelling of the payer ("PRIYA S"); default = customer name. W1 exports it per scenario. */
  bankPayerName?: Record<ChatId, string>
  /** Called right before a customer starts typing (UI shows "typing…"). */
  typing?: (chatId: ChatId) => void
  /** Max virtual ms a customer waits for the shop's reply before carrying on anyway. */
  replyWaitMs?: number
}

const spec = (f: (c: SituationContext) => boolean) => new (class extends SituationSpecification { isSatisfiedBy = f })()

/** Per chat: how many shop replies so far (a customer waits until this grows), money already sent per order. */
const replies = new Map<ChatId, number>()
const sentTo = new Map<string, number>()
/** refund_before_ship: the refund fires the instant the order turns paid (= when the desk asks for dispatch). */
const armedRefunds = new Map<ChatId, string>()
let customers: ScriptedCustomer[] = []

/** Producer of chat.opened / chat.message / screenshot.sent / refund.requested. */
export const customerDesk = createHuman({
  name: "Customers",
  capabilities: [],
  handlers: [
    {
      specification: spec(({ event }) => event.type === EVENTS.chatReply),
      processor: { apply: ({ event }) => { const c = payloadOf(event, EVENTS.chatReply)!.chatId; replies.set(c, (replies.get(c) ?? 0) + 1) } },
    },
    {
      specification: spec(({ event }) => event.type === EVENTS.orderPaid),
      processor: {
        apply: ({ event }) => {
          const p = payloadOf(event, EVENTS.orderPaid)!
          const text = armedRefunds.get(p.chatId)
          if (text === undefined) return
          armedRefunds.delete(p.chatId)
          refund(p.chatId, text, p.orderId)
        },
      },
    },
  ],
})

const nb = () => resolveRuntime().state
const latestOrder = (chatId: ChatId): Order | undefined => nb().orders.byChat(chatId).at(-1)
const nameOf = (chatId: ChatId) => customers.find((c) => c.id === chatId)?.name ?? chatId

function message(chatId: ChatId, text: string, extra: Partial<{ kind: "text" | "photo"; attachment: { type: "photo"; sku?: string; caption: string; source: "live_screenshot" | "photo" } }> = {}): void {
  const sku = extra.attachment?.sku
  emit(EVENTS.chatMessage, customerDesk.getId(), { chatId, text, from: nameOf(chatId), kind: extra.kind ?? "text", ...(extra.attachment && { attachment: extra.attachment }), ...(sku && { photo: sku }) })
}

function refund(chatId: ChatId, text: string, orderId = latestOrder(chatId)?.orderId): void {
  message(chatId, text)
  if (orderId) emit(EVENTS.refundRequested, customerDesk.getId(), { orderId, chatId }, `${nameOf(chatId)} asked for a refund`)
}

/** Resolve a PayAmount against the chat's latest order (sent so far = what THIS customer already transferred for it). */
export function amountOf(a: PayAmount, order: Order, sent = sentTo.get(order.orderId) ?? 0): Money {
  const due = order.due
  if (typeof a === "number") return money(a, due.currency)
  // Half in whole rupees / dinars: nobody transfers ₹9,499.50.
  if (a === "repeat") return due
  if (a === "half") return money(Math.floor(due.minor / 200) * 100, due.currency)
  return money(Math.max(0, due.minor - sent), due.currency) // "due" | "rest"
}

/** Shop clock text for screenshots ("20:14"): shop opens at `opensAt` and 1 virtual s = 1 shop minute (cosmetic). */
const shopTime = (opensAt: number) => {
  const m = opensAt * 60 + Math.floor(clock.now() / 1000)
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
}

/** Typing time: people type slowly; long messages take longer (virtual ms). */
const typingMs = (text = "") => Math.min(4_000, 1_200 + text.length * 35)

async function waitFor(cond: () => boolean, capMs: number): Promise<void> {
  const t0 = clock.now()
  while (!cond() && clock.now() - t0 < capMs) await clock.sleep(300)
}

/** Text the customer writes for a step (undefined = no chat bubble). */
const textOf = (s: ScriptStep): string | undefined =>
  s.kind === "say" || s.kind === "askStock" || s.kind === "askDelivery" || s.kind === "askPolicy" || s.kind === "askRefund" ? s.text
  : s.kind === "liveScreenshot" || s.kind === "photo" ? s.caption
  : s.kind === "pay" || s.kind === "paymentScreenshot" ? s.text
  : undefined

async function play(c: ScriptedCustomer, o: Required<Omit<PlayerOpts, "typing" | "bankPayerName">> & PlayerOpts, opensAt: number): Promise<void> {
  const payer = o.bankPayerName?.[c.id] ?? c.name
  // Bank note for a transfer without the order code = the id the customer later shows on a screenshot (so the screenshot can be checked).
  const noteRef = c.steps.find((s): s is Extract<ScriptStep, { kind: "paymentScreenshot" }> => s.kind === "paymentScreenshot" && !s.fake && s.ref !== "order")?.ref ?? ""
  const refundEarly = c.story === "refund_before_ship" ? c.steps.find((s) => s.kind === "askRefund") : undefined

  await clock.sleep(c.arriveAtMs * o.pace)
  emit(EVENTS.chatOpened, customerDesk.getId(), { chatId: c.id, channel: c.channel, ...(c.liveTitle && { liveTitle: c.liveTitle }), at: clock.now() }, `${c.name} from ${c.city}`)
  let seen = replies.get(c.id) ?? 0
  let prev: ScriptStep | undefined
  for (const s of c.steps) {
    if (s.kind === "wait") { await clock.sleep(s.ms * o.pace); continue }
    if (s === refundEarly) { if (!armedRefunds.delete(c.id)) continue } // fired on order.paid already; else play it now
    // A burst (short explicit pause, e.g. photo then "is this available?") doesn't wait; otherwise wait for the shop's answer.
    const burst = s.pauseMs !== undefined && s.pauseMs < 3_000
    if (prev && !burst) await waitFor(() => (replies.get(c.id) ?? 0) > seen, o.replyWaitMs)
    seen = replies.get(c.id) ?? 0
    await clock.sleep((s.pauseMs ?? 1_500) * o.pace)
    const text = textOf(s)
    if (text) {
      o.typing?.(c.id)
      await clock.sleep(typingMs(text))
    }
    prev = s
    // refund_before_ship: armed BEFORE paying (Matcher → Books can turn the order paid inside the same tick); fires on order.paid.
    if (refundEarly && s.kind === "pay" && refundEarly.kind === "askRefund") armedRefunds.set(c.id, refundEarly.text)
    await step(c, s, payer, noteRef, opensAt)
  }
}

async function step(c: ScriptedCustomer, s: ScriptStep, payer: string, noteRef: string, opensAt: number): Promise<void> {
  switch (s.kind) {
    case "say": case "askStock": case "askDelivery": case "askPolicy":
      return message(c.id, s.text)
    case "liveScreenshot": case "photo":
      return message(c.id, s.caption, { kind: "photo", attachment: { type: "photo", ...(s.sku && { sku: s.sku }), caption: s.caption, source: s.kind === "liveScreenshot" ? "live_screenshot" : "photo" } })
    case "askRefund":
      return refund(c.id, s.text)
    case "pay": {
      await waitFor(() => !!latestOrder(c.id), 30_000) // can't pay before the shop sent the order
      const order = latestOrder(c.id)
      if (!order) return
      const amount = amountOf(s.amount, order)
      if (amount.minor <= 0) return
      sentTo.set(order.orderId, (sentTo.get(order.orderId) ?? 0) + amount.minor)
      const ref = s.method !== "bank_transfer" || s.withRef ? order.orderId : noteRef
      // "paid 👍" lands after the money, so the desk sees the payment when it answers. Exception: an armed refund fires
      // inside bankPay (order.paid), and the customer's "paid" must come before their "please cancel".
      // "sending the balance now" is said BEFORE the money moves (else the desk confirms it before she says it).
      const early = armedRefunds.has(c.id) || (!!s.text && /\bsending\b|šaljem/i.test(s.text))
      if (s.text && early) message(c.id, s.text)
      bankPay({ at: clock.now(), payerName: payer, ref, amount, method: s.method })
      if (s.text && !early) message(c.id, s.text)
      return
    }
    case "paymentScreenshot": {
      const order = latestOrder(c.id)
      const ref = s.ref === "order" ? (order?.orderId ?? "") : s.ref
      const amount = order ? amountOf(s.amount, order, 0) : money(typeof s.amount === "number" ? s.amount : 0, nb().ctx.currency)
      emit(EVENTS.screenshotSent, customerDesk.getId(), { chatId: c.id, image: { amount, ref, time: shopTime(opensAt) } })
      if (s.text) message(c.id, s.text)
      return
    }
  }
}

/** Plays every customer of the scenario concurrently (each waits for its own arrival). Resolves when all stories ended. */
export function startPlayer(scenario: Scenario, market: Market, opts: PlayerOpts = {}): Promise<void> {
  ensureJoined(customerDesk)
  ensureJoined(bankFeed)
  customers = scenario.customers
  const o = { pace: 1, replyWaitMs: 25_000, ...opts }
  const opensAt = 20 // evening after the 8 PM live, same shop clock as the UI (cosmetic: screenshot timestamps)
  return Promise.all(scenario.customers.map((c) => play(c, o, opensAt).catch((e) => console.error(`[player] ${c.id}:`, e)))).then(() => undefined)
}

/** Guest / UI helpers reuse the same producer and message shape. */
export const playerSay = message
export const playerRefund = refund
