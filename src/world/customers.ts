import { createHuman, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import type { ChatId, CustomerScript, Money, VirtualMs } from "../contracts.ts"
import { EVENTS } from "../contracts.ts"
import { emit, payloadOf } from "../emit.ts"
import { resolveRuntime } from "../runtime.ts"
import { money, sub } from "../money.ts"
import { loadConfig } from "../config.ts"
import { pay } from "./bank-feed.ts"
import { clock, ensureJoined } from "./clock.ts"

const { config, catalog } = loadConfig()
const priceOf = (sku: string): Money => money(catalog.items.find((i) => i.sku === sku)!.priceMinor, config.currency)

/** Chats whose customer pays the missing amount after the Concierge asks (amount.mismatch). */
const TOP_UP_WHEN_ASKED = new Set<ChatId>(["chat-jelena"])
/** Chats whose customer asks for a refund the instant the order is paid (= when the Concierge requests shipment). */
const REFUND_WHEN_PAID = new Set<ChatId>(["chat-luka"])

// Customers write item names like people do; the mock Concierge's keyword table (itemsIn) maps them to SKUs. The first 7 are the PLAN §1.10 stories
// (checked by main.ts); the rest are ordinary customers (link / QR payers, product photos) so the inbox feels like a real day.
export const customers: CustomerScript[] = [
  { name: "Ana", chatId: "chat-ana", payerName: "Ana Marković", steps: [
    { at: 0, kind: "msg", text: "Zdravo! I'd like 1 Girls' party frock for my daughter. How do I pay?" },
  ] },
  { name: "Marko", chatId: "chat-marko", payerName: "Marko Nikolić", steps: [
    { at: 0, kind: "msg", text: "Hi, 1 Boys' cotton shorts please." },
    // Screenshot times are shop-clock times on the UI's staggered timeline (10:00–18:00), after the order. Ref never in feed.
    { at: 8_000, kind: "screenshot", image: { amount: priceOf("BOY-SHORTS"), ref: "MD-7731", time: "11:14" } },
    { at: 8_200, kind: "msg", text: "Paid from my bank app, here's the screenshot. Please ship today!" },
  ] },
  { name: "Jelena", chatId: "chat-jelena", payerName: "Jelena Stojanović", steps: [
    { at: 0, kind: "msg", text: "Hello, I want 1 Blue linen shirt." },
  ] },
  { name: "Ivan", chatId: "chat-ivan", payerName: "Ivan Ilić", steps: [
    { at: 0, kind: "msg", text: "1 Blue linen shirt please. I'll send it by bank transfer, half now, half right after." },
  ] },
  { name: "Nina", chatId: "chat-nina", payerName: "Nina Jovanović", steps: [
    { at: 0, kind: "msg", text: "Hi! One Silk scarf for me." },
    { at: 15_000, kind: "screenshot", image: { amount: priceOf("SCARF-SILK"), ref: "TX-7781", time: "14:24" } }, // bank feed pays at ≈14:24
    { at: 16_000, kind: "msg", text: "Paid by bank transfer! Forgot to write the code, sorry." },
  ] },
  { name: "Petar", chatId: "chat-petar", payerName: "Petar Petrović", steps: [
    { at: 0, kind: "msg", text: "Silk scarf, 1 piece." },
    // Same screenshot (forwarded from Nina's chat) → both claim ONE payment.
    { at: 15_000, kind: "screenshot", image: { amount: priceOf("SCARF-SILK"), ref: "TX-7781", time: "14:24" } },
    { at: 16_000, kind: "msg", text: "I paid by bank transfer, no code on it, same scarf." },
  ] },
  { name: "Luka", chatId: "chat-luka", payerName: "Luka Đorđević", steps: [
    { at: 0, kind: "msg", text: "1 Boys' striped T-shirt, thanks." },
  ] },
  // ── Everyday customers (happy paths) ──
  { name: "Sara", chatId: "chat-sara", payerName: "Sara Kovačević", steps: [
    { at: 0, kind: "msg", text: "Do you have this in M?", photo: "DRESS-MIDI" },
    { at: 5_000, kind: "msg", text: "Yes please, M!" },
  ] },
  { name: "Milan", chatId: "chat-milan", payerName: "Milan Popović", steps: [
    { at: 0, kind: "msg", text: "Hi, 1 Men's slim jeans please." },
  ] },
  { name: "Teodora", chatId: "chat-teodora", payerName: "Teodora Ristić", steps: [
    { at: 0, kind: "msg", text: "Saw this on your Instagram. Do you have it in 4-5y?", photo: "GIRL-CARDIGAN" },
    { at: 5_000, kind: "msg", text: "Great, I'll take it please" },
  ] },
  { name: "Stefan", chatId: "chat-stefan", payerName: "Stefan Marić", steps: [
    { at: 0, kind: "msg", text: "1 Boys' hoodie for my son please." },
  ] },
  { name: "Dragana", chatId: "chat-dragana", payerName: "Dragana Lukić", steps: [
    { at: 0, kind: "msg", text: "A Men's oxford shirt for my husband, size L. How do I pay?" },
  ] },
]

/**
 * UI pacing: customers arrive one by one (virtual ms offset per chat) and each story's own steps are stretched, so a
 * judge can follow one story at a time. Key stories are spread across the day. The terminal demo uses no offsets.
 */
export const UI_ARRIVALS: Record<ChatId, number> = {
  "chat-ana": 0, "chat-sara": 18_000, "chat-marko": 36_000, "chat-milan": 54_000, "chat-jelena": 72_000, "chat-teodora": 90_000,
  "chat-ivan": 108_000, "chat-stefan": 126_000, "chat-nina": 144_000, "chat-petar": 152_000, "chat-dragana": 170_000, "chat-luka": 188_000,
}
export type When = (chatId: ChatId | undefined, at: VirtualMs) => VirtualMs
export const asScripted: When = (_c, at) => at
export const staggered: When = (chatId, at) => (chatId ? (UI_ARRIVALS[chatId] ?? 0) : 0) + at * 1.5

const spec = (f: (c: SituationContext) => boolean) => new (class extends SituationSpecification { isSatisfiedBy = f })()
const nameOf = (chatId: ChatId) => customers.find((c) => c.chatId === chatId)?.name ?? chatId
const latestOrderId = (chatId: ChatId) => resolveRuntime().state.orders.byChat(chatId).at(-1)?.orderId

const toppedUp = new Set<string>()
const refunded = new Set<string>()

/** Producer of chat.message / screenshot.sent / refund.requested; also reacts like a real customer would. */
export const customerDesk = createHuman({
  name: "Customers",
  capabilities: [],
  handlers: [
    {
      // "Please send the missing 9" → customer pays the gap 3 s later, same ref.
      specification: spec(({ event }) => event.type === EVENTS.amountMismatch),
      processor: {
        apply: ({ event }) => {
          const p = payloadOf(event, EVENTS.amountMismatch)!
          if (!TOP_UP_WHEN_ASKED.has(p.chatId) || toppedUp.has(p.orderId) || p.paid.minor >= p.due.minor) return
          toppedUp.add(p.orderId)
          const gap = sub(p.due, p.paid)
          const who = customers.find((c) => c.chatId === p.chatId)!
          clock.at(clock.now() + 3_000, () => {
            say(p.chatId, "Sorry! Sending the rest by bank transfer now.")
            pay({ at: clock.now(), payerName: who.payerName, ref: p.orderId, amount: gap, method: "bank_transfer" })
          })
        },
      },
    },
    {
      // Ship-vs-refund race: refund lands the moment the order turns paid.
      specification: spec(({ event }) => event.type === EVENTS.orderPaid),
      processor: {
        apply: ({ event }) => {
          const p = payloadOf(event, EVENTS.orderPaid)!
          if (!REFUND_WHEN_PAID.has(p.chatId) || refunded.has(p.orderId)) return
          refunded.add(p.orderId)
          say(p.chatId, "Sorry, I changed my mind. I'd like a refund please, don't send it.")
          emit(EVENTS.refundRequested, customerDesk.getId(), { orderId: p.orderId, chatId: p.chatId }, `${nameOf(p.chatId)} changed mind`)
        },
      },
    },
  ],
})

function say(chatId: ChatId, text: string, photo?: string): void {
  emit(EVENTS.chatMessage, customerDesk.getId(), { chatId, text, from: nameOf(chatId), ...(photo && { photo }) })
}

export function startCustomers(scripts: CustomerScript[] = customers, when: When = asScripted): void {
  ensureJoined(customerDesk)
  for (const s of scripts)
    for (const step of s.steps)
      clock.at(when(s.chatId, step.at), () => {
        if (step.kind === "msg") say(s.chatId, step.text, step.photo)
        else if (step.kind === "screenshot") emit(EVENTS.screenshotSent, customerDesk.getId(), { chatId: s.chatId, image: step.image })
        else {
          const orderId = latestOrderId(s.chatId)
          if (!orderId) return
          say(s.chatId, "I'd like a refund please.")
          emit(EVENTS.refundRequested, customerDesk.getId(), { orderId, chatId: s.chatId })
        }
      })
}
