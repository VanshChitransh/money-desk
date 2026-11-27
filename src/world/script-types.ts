// script-types.ts — Round 2 (W0) DSL for scripted WhatsApp customers. W1 writes one scenario per market with it
// (e.g. src/world/scenarios/in.ts → `export default scenario`); I1 writes the interpreter that plays steps on the clock.
// Steps run in order; `pauseMs` (or wait()) is the delay BEFORE the step, virtual ms, so chats read slow like real typing.
import type { ChatChannel, MarketId, PayMethod, Sku } from "../contracts.ts"

export type PolicyTopic = "returns" | "exchange" | "quality" | "cod"
/** "due" = everything still owed, "half" = half of due (rounded down), "rest" = whatever is left after earlier payments,
 *  "repeat" = the full order amount again (a customer who pays twice by mistake). */
export type PayAmount = "due" | "half" | "rest" | "repeat" | number /* minor units */

export type ScriptStep = { pauseMs?: number } & (
  | { kind: "say"; text: string }
  | { kind: "liveScreenshot"; sku?: Sku /* absent = blurry, staff can't tell */; caption: string }
  | { kind: "photo"; sku?: Sku; caption: string }
  | { kind: "askStock"; sku: Sku; colour?: string; size?: string; text: string }
  | { kind: "askDelivery"; place: string /* city or pincode/postal code */; text: string }
  | { kind: "askPolicy"; topic: PolicyTopic; text: string }
  /** link / ips_qr carry the order code; bank_transfer carries it only if withRef. */
  | { kind: "pay"; method: PayMethod; amount: PayAmount; withRef: boolean; text?: string }
  /** fake = the screenshot shows a payment that never reaches the bank feed. ref "order" = the chat's order code. */
  | { kind: "paymentScreenshot"; ref: string | "order"; amount: PayAmount; fake?: boolean; text?: string }
  | { kind: "askRefund"; text: string }
  | { kind: "wait"; ms: number }
)

export type ScriptedCustomer = {
  id: string // chatId, e.g. "chat-anjali"
  name: string // full name = payer name on bank credits
  city: string
  channel: ChatChannel
  liveTitle?: string
  arriveAtMs: number // virtual ms from day start (UI staggering)
  story?: MoneyStory // which money story this chat proves (the story check reads it)
  steps: ScriptStep[]
}
export type Scenario = { market: MarketId; customers: ScriptedCustomer[] }

/** Every scenario must cover each of these at least once (W1 tags the chat with `story`). */
export const MONEY_STORIES = [
  "link_payer", // pays via link → instant match
  "qr_payer", // pays via UPI / IPS QR → instant match
  "fake_screenshot", // screenshot of a payment that never arrives → claim.unverified, nothing ships
  "underpay_topup", // pays less, Front desk asks for the rest, customer tops up → ships
  "split_payment", // half now, rest later (both referenced)
  "unreferenced_transfer", // bank transfer without order code, ambiguous → owner decides
  "refund_before_ship", // refund requested while paid, not shipped → Dispatch check holds it
  "refund_after_ship", // refund after shipping → Returns & care + owner arrange return
  "paid_twice", // pays the full amount again by mistake → extra never booked to the order, held for the owner
  "tax_invoice", // asks for a GST / PDV invoice → Accounts answers with net + tax = total from the books
  "exchange_size", // delivered, wrong size → Care offers an exchange, Stock checks the next size, owner arranges it
  "wholesale", // bulk / resale ask → owner sets trade prices (handoff), no discount from the bot
] as const
export type MoneyStory = (typeof MONEY_STORIES)[number]

// ── Builders (so scenario files read like a chat) ──
const p = (pauseMs?: number) => (pauseMs === undefined ? {} : { pauseMs })
export const say = (text: string, pauseMs?: number): ScriptStep => ({ kind: "say", text, ...p(pauseMs) })
export const sendLiveScreenshot = (sku: Sku | undefined, caption: string, pauseMs?: number): ScriptStep => ({ kind: "liveScreenshot", sku, caption, ...p(pauseMs) })
export const sendPhoto = (sku: Sku | undefined, caption: string, pauseMs?: number): ScriptStep => ({ kind: "photo", sku, caption, ...p(pauseMs) })
export const askStock = (sku: Sku, text: string, opts: { colour?: string; size?: string; pauseMs?: number } = {}): ScriptStep => ({ kind: "askStock", sku, text, colour: opts.colour, size: opts.size, ...p(opts.pauseMs) })
export const askDelivery = (place: string, text: string, pauseMs?: number): ScriptStep => ({ kind: "askDelivery", place, text, ...p(pauseMs) })
export const askPolicy = (topic: PolicyTopic, text: string, pauseMs?: number): ScriptStep => ({ kind: "askPolicy", topic, text, ...p(pauseMs) })
export const pay = (o: { method: PayMethod; amount: PayAmount; withRef: boolean; text?: string; pauseMs?: number }): ScriptStep => ({ kind: "pay", method: o.method, amount: o.amount, withRef: o.withRef, text: o.text, ...p(o.pauseMs) })
export const sendPaymentScreenshot = (o: { ref: string | "order"; amount: PayAmount; fake?: boolean; text?: string; pauseMs?: number }): ScriptStep => ({ kind: "paymentScreenshot", ref: o.ref, amount: o.amount, fake: o.fake, text: o.text, ...p(o.pauseMs) })
export const askRefund = (text: string, pauseMs?: number): ScriptStep => ({ kind: "askRefund", text, ...p(pauseMs) })
export const wait = (ms: number): ScriptStep => ({ kind: "wait", ms })

/** Missing stories in a scenario (empty = complete). */
export const missingStories = (s: Scenario): MoneyStory[] => MONEY_STORIES.filter((m) => !s.customers.some((c) => c.story === m))
