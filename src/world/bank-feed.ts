import { createHuman } from "@mozaik-ai/core"
import type { BankCredit, ChatId, Money, Order, PayMethod, VirtualMs } from "../contracts.ts"
import { EVENTS } from "../contracts.ts"
import { emit } from "../emit.ts"
import { resolveRuntime } from "../runtime.ts"
import { clock, ensureJoined } from "./clock.ts"

/** The bank. Sole writer of the Payments page. */
export const bankFeed = createHuman({ name: "Bank feed", capabilities: [], handlers: [] })

/**
 * A credit whose ref/amount may depend on the order the Concierge created at runtime.
 * - forChat: the chat whose latest order this pays (looked up at pay time)
 * - ref "order" → that order's id (the pay code); any other string is sent as-is ("" = no ref)
 * - amount as a function of the order's due (exact, underpay, 50% advance…)
 */
export type ScheduledCredit = {
  at: VirtualMs
  payerName: string
  forChat?: ChatId
  ref: string | "order"
  amount: Money | ((due: Money) => Money)
  /** Payment link / IPS QR put the order code in the ref for the customer; plain bank transfer carries what they typed. */
  method?: PayMethod
}

const latestOrder = (chatId: ChatId): Order | undefined => resolveRuntime().state.orders.byChat(chatId).at(-1)

/** Append to Payments + publish payment.received. Retries (virtual 1 s, max 600×, so a slow sequential bench still finds the order) while the chat has no order yet. */
export function pay(c: ScheduledCredit, tries = 0): void {
  const order = c.forChat ? latestOrder(c.forChat) : undefined
  if (c.forChat && !order) {
    if (tries < 600) clock.at(clock.now() + 1000, () => pay(c, tries + 1))
    else console.warn(`[bank feed] gave up: no order for ${c.forChat}`)
    return
  }
  const amount = typeof c.amount === "function" ? c.amount(order!.due) : c.amount
  const ref = c.ref === "order" ? (order?.orderId ?? "") : c.ref
  const p = resolveRuntime().state.payments.append({ amount, ref, payerName: c.payerName, at: clock.now() }, "bank_feed")
  const method = c.method ?? "bank_transfer"
  emit(EVENTS.paymentReceived, bankFeed.getId(), { paymentId: p.paymentId, amount, ref, payerName: c.payerName, at: p.at, method })
}

/** Schedules every credit at its virtual time. Plain BankCredit (static ref/amount) also works. */
export function startBankFeed(credits: (ScheduledCredit | BankCredit)[] = DEMO_CREDITS, when: (chatId: ChatId | undefined, at: VirtualMs) => VirtualMs = (_c, at) => at): void {
  ensureJoined(bankFeed)
  for (const c of credits) clock.at(when("forChat" in c ? c.forChat : undefined, c.at), () => pay(c))
}

// ───────── Demo feed (PLAN §1.10). Link / IPS QR payers get the order code for free (auto-match). The desk exists for
// everything else: bank transfers where the customer typed the code (Jelena short, Ivan in two parts) or forgot it (Nina).
const minus = (units: number) => (due: Money) => ({ ...due, minor: due.minor - units * 100 })
const half = (due: Money) => ({ ...due, minor: Math.floor(due.minor / 2) })
const rest = (due: Money) => ({ ...due, minor: due.minor - Math.floor(due.minor / 2) })
const exact = (due: Money) => due

export const DEMO_CREDITS: ScheduledCredit[] = [
  { at: 5_000, forChat: "chat-ana", payerName: "Ana Marković", ref: "order", amount: exact, method: "link" },
  // Marko (fake screenshot): deliberately NO credit — the bank never sees his money.
  { at: 10_000, forChat: "chat-jelena", payerName: "Jelena Stojanović", ref: "order", amount: minus(9), method: "bank_transfer" }, // typed 4,990 for 4,999
  { at: 12_000, forChat: "chat-ivan", payerName: "Ivan Ilić", ref: "order", amount: half, method: "bank_transfer" }, // advance…
  { at: 12_000, forChat: "chat-ivan", payerName: "Ivan Ilić", ref: "order", amount: rest, method: "bank_transfer" }, // …and balance, same second
  // Nina + Petar: ONE transfer, bank note "TX-7781" (no order code). Both later send a screenshot of it (customers.ts).
  { at: 14_000, forChat: "chat-nina", payerName: "N. Jovanović", ref: "TX-7781", amount: exact, method: "bank_transfer" },
  { at: 16_000, forChat: "chat-luka", payerName: "Luka Đorđević", ref: "order", amount: exact, method: "ips_qr" },
  // Everyday customers: link / QR, order code rides along → auto-match → ship. (Photo customers order after "yes".)
  { at: 10_000, forChat: "chat-sara", payerName: "Sara Kovačević", ref: "order", amount: exact, method: "link" },
  { at: 6_000, forChat: "chat-milan", payerName: "Milan Popović", ref: "order", amount: exact, method: "link" },
  { at: 10_000, forChat: "chat-teodora", payerName: "Teodora Ristić", ref: "order", amount: exact, method: "ips_qr" },
  { at: 7_000, forChat: "chat-stefan", payerName: "Stefan Marić", ref: "order", amount: exact, method: "link" },
  { at: 6_000, forChat: "chat-dragana", payerName: "Dragana Lukić", ref: "order", amount: exact, method: "link" },
]
