// contracts.ts — SINGLE SOURCE OF TRUTH for shapes shared across T1–T5.
// Types only (plus the EVENTS / ACCOUNTS / AGENT_KINDS consts). Change = log in DECISIONS.md first.

// ───────────────────────── Money ─────────────────────────
export type Currency = "RSD" | "INR" | "USD"
/** Integer minor units (para / paise / cents). Never a float. Build with money() from money.ts. */
export type Money = { readonly minor: number; readonly currency: Currency }

// ───────────────────────── Ids ─────────────────────────
// Plain string aliases (readability, no branding ceremony).
export type ChatId = string // "chat-ana"
export type OrderId = string // "MD-0001" — ALSO the pay ref/"order code" printed in pay instructions (IPS QR / UPI note)
export type PaymentId = string // "P-01"
export type ApprovalId = string // "A-01"
export type EntryId = string // "E-0001"
export type Sku = string
/** Who/what wrote a record: an event type, agent name, or "seed". Every record carries one. */
export type Source = string
/** Virtual-clock milliseconds since day start (from the world clock, not Date.now()). */
export type VirtualMs = number

// ───────────────────────── Records ─────────────────────────
export type LineItem = { sku: Sku; qty: number }

/** Forward-only: open → part_paid → paid → shipped. refund_held reachable from open/part_paid/paid. */
export type OrderStatus = "open" | "part_paid" | "paid" | "shipped" | "refund_held"

export type Order = {
  orderId: OrderId
  chatId: ChatId
  items: LineItem[]
  due: Money // tax-inclusive total from price()
  status: OrderStatus
  createdAt: VirtualMs
  version: number // bumps on every change; CAS for setStatus
  source: Source
}

/** A bank credit alert. Append-only, never updated. */
export type Payment = {
  paymentId: PaymentId
  amount: Money
  ref: string // free text the payer typed; "" if none
  payerName: string
  at: VirtualMs
  version: number // always 1 (append-only); match-claim versions live in MatchesPage.versionOf()
  source: Source
}

export type MatchRule = "ref" | "order_code" | "human" | "screenshot"
export type Match = {
  paymentId: PaymentId // KEY: one payment → at most one order
  orderId: OrderId
  rule: MatchRule
  by: string // agent / human name
  at: VirtualMs
  version: number
  source: Source
}

/** Double-entry accounts (PLAN §2.4). */
export const ACCOUNTS = {
  bank: "bank", // asset — money actually received
  customerAdvances: "customer_advances", // liability — paid, not yet shipped
  sales: "sales", // revenue — recognized on ship
  taxPayable: "tax_payable", // liability — PDV/GST part of sale
  unmatchedCash: "unmatched_cash", // suspense — money with no order yet
} as const
export type Account = (typeof ACCOUNTS)[keyof typeof ACCOUNTS]

/** One debit/credit pair. A `post()` is a list of these; each line is balanced by construction. */
export type LedgerEntry = {
  entryId: EntryId
  debit: Account
  credit: Account
  amount: Money
  orderId?: OrderId
  paymentId?: PaymentId
  memo?: string
  at: VirtualMs
  source: Source
}
export type LedgerLine = Omit<LedgerEntry, "entryId" | "at" | "source">

export type Shipment = { orderId: OrderId; at: VirtualMs; source: Source }

export type Candidate = { orderId: OrderId; reason: string; confidence: number /* 0..1 */ }
export type Approval = {
  id: ApprovalId
  paymentId: PaymentId
  candidates: Candidate[]
  reason: string
  /** Matches version the Matcher saw; resolve() commits with it. */
  seenVersion: number
  resolved?: { orderId: OrderId | null /* null = rejected all */; by: string; at: VirtualMs }
  version: number
  source: Source
}

export type LogEntry = {
  seq: number // monotonic, 1-based
  at: VirtualMs
  actor: string // participant name
  action: string // event type or verb, e.g. "match.made", "ship_gate.veto"
  refs: Record<string, string> // ids involved: { orderId, paymentId, ... }
  detail?: string
}

// ───────────────────────── Commit result ─────────────────────────
export type CommitFailReason =
  | "stale" // version you read is no longer current → re-read, retry or escalate
  | "taken" // payment already matched
  | "not_found"
  | "invalid" // invariant would break (backwards status, unbalanced post, currency mix, …)
export type CommitResult = { ok: true } | { ok: false; reason: CommitFailReason; detail?: string }

// ───────────────────────── Page interfaces (T1 implements) ─────────────────────────
// ALL methods are synchronous: a sync method can't be interleaved → atomic. Every mutation appends to EventLog.

export interface OrdersPage {
  /** Writer: Concierge. Generates orderId ("MD-0001"…), status "open", version 1. */
  create(input: { chatId: ChatId; items: LineItem[]; due: Money }, source: Source): Order
  get(orderId: OrderId): Order | undefined
  byChat(chatId: ChatId): Order[]
  all(): Order[]
  /** Writer: Books (paid/part_paid/refund_held), Ship gate (shipped). Forward-only + CAS on version. */
  setStatus(orderId: OrderId, status: OrderStatus, expectedVersion: number, source: Source): CommitResult
}

export interface PaymentsPage {
  /** Writer: Bank feed only. Generates paymentId ("P-01"…). */
  append(input: { amount: Money; ref: string; payerName: string; at: VirtualMs }, source: Source): Payment
  get(paymentId: PaymentId): Payment | undefined
  findByRef(ref: string): Payment[] // exact, case-insensitive, trimmed
  all(): Payment[]
}

export interface MatchesPage {
  /** Current claim version for a payment (0 if never touched). Read this BEFORE the await. */
  versionOf(paymentId: PaymentId): number
  /** CAS: stale if versionOf ≠ seenVersion; taken if already matched. Bumps version on success. Writer: Matcher (+ Approvals.resolve). */
  commit(paymentId: PaymentId, orderId: OrderId, seenVersion: number, rule: MatchRule, by: string): CommitResult
  byPayment(paymentId: PaymentId): Match | undefined
  byOrder(orderId: OrderId): Match[]
  all(): Match[]
}

export interface Ledger {
  /** Writer: Books only. Append-only; all-or-nothing; rejects empty, non-positive, or mixed-currency lines. */
  post(lines: LedgerLine[], source: Source): CommitResult
  entries(): LedgerEntry[]
  /** Net cash received toward an order: Σ(debit bank, orderId) − Σ(credit bank, orderId). */
  balanceOf(orderId: OrderId): Money
  /** Debit-normal balance: Σ debits − Σ credits for that account. */
  accountBalance(account: Account): Money
}

export interface ShipmentsPage {
  /** Writer: Ship gate only, AFTER its checks, in the same sync block. "taken" if already shipped. */
  allow(orderId: OrderId, source: Source): CommitResult
  has(orderId: OrderId): boolean
  all(): Shipment[]
}

export interface ApprovalQueue {
  /** Writer: Matcher. Generates id ("A-01"…). */
  add(input: { paymentId: PaymentId; candidates: Candidate[]; reason: string; seenVersion: number }, source: Source): Approval
  /** Writer: Owner. orderId=null → reject. Otherwise goes through matches.commit(…, rule "human"). Caller emits match.made on ok. */
  resolve(id: ApprovalId, orderId: OrderId | null, by: string): CommitResult
  get(id: ApprovalId): Approval | undefined
  pending(): Approval[]
  all(): Approval[]
}

export interface EventLog {
  append(entry: Omit<LogEntry, "seq" | "at">): LogEntry
  all(): LogEntry[]
}

/** What every page constructor receives. */
export type PageCtx = { currency: Currency; now: () => VirtualMs }

// ───────────────────────── Events (PLAN §1.6 + additions) ─────────────────────────
export const EVENTS = {
  chatMessage: "chat.message",
  chatReply: "chat.reply", // + Concierge send_reply → customer (lanes/customers read it)
  screenshotSent: "screenshot.sent",
  screenshotRead: "screenshot.read",
  orderCreated: "order.created",
  paymentReceived: "payment.received",
  matchMade: "match.made",
  matchNeedsHuman: "match.needs_human",
  amountMismatch: "amount.mismatch",
  claimUnverified: "claim.unverified",
  orderPaid: "order.paid",
  orderShipped: "order.shipped", // + Ship gate after allow() → Books recognizes sale + tax
  refundRequested: "refund.requested",
  guardVetoed: "guard.vetoed", // + Fact checker / Ship gate veto → lanes + report
  dayClosed: "day.closed",
  ownerDecided: "owner.decided", // + F1: Owner resolved an approval → Concierge tells every candidate chat the outcome
  // ── Round 2 (W0): named staff team ──
  chatOpened: "chat.opened", // a customer messages the WhatsApp number shown on a live (or writes directly)
  staffTask: "staff.task", // a staff member started/finished/blocked/handed off a task in a chat (owner sees who does what)
  staffRequest: "staff.request", // front desk asks another role a question (fan-out, parallel)
  staffAnswer: "staff.answer", // that role answers; front desk composes the customer reply from answers
} as const
export type EventType = (typeof EVENTS)[keyof typeof EVENTS]

/** Mock "image": a JSON fixture standing in for a payment screenshot. */
export type ScreenshotImage = { amount: Money; ref: string; time: string } | { unreadable: true }
export type Claim = { amount: Money; ref: string }

export type PayMethod = "link" | "ips_qr" | "bank_transfer" // ips_qr = the market's QR (IPS in RS, UPI in IN); name from market.payment.qrName

// ── Round 2 (W0) ──
export type StaffRole = "frontDesk" | "stock" | "delivery" | "payments" | "accounts" | "care"
export type StaffId = string // "priya", "mila" — market.staff[].id
export type LiveChannel = "instagram" | "facebook" | "youtube"
export type ChatChannel = "instagram_live" | "facebook_live" | "youtube_live" | "whatsapp"
/** A number a staff member states, with where it came from (tool / config / catalog). Fact checker reads these. */
export type Fact = { label: string; value: string | number; source: Source }
/**
 * What a customer message carries. text = plain chat.message. photo = image of a product (screenshot of the live or own photo).
 * payment_screenshot keeps flowing as EVENTS.screenshotSent (Screenshot reader consumes it); the kind exists so UI/scripts can name it.
 */
export type CustomerMessageKind = "text" | "photo" | "payment_screenshot"
export type PhotoAttachment = { type: "photo"; sku?: Sku /* mock vision: image → sku; absent = unrecognizable */; caption: string; source: "live_screenshot" | "photo" }

export type EventPayloads = {
  /** photo (legacy, P3) = sku shortcut; attachment (W0) = full photo info. Producers set both for a recognised photo until I1 drops `photo`. */
  "chat.message": { chatId: ChatId; text: string; from: string; photo?: Sku /* product photo attached */; kind?: CustomerMessageKind; attachment?: PhotoAttachment }
  "chat.reply": { chatId: ChatId; text: string; product?: Sku /* reply carries a product card */ }
  "screenshot.sent": { chatId: ChatId; image: ScreenshotImage }
  "screenshot.read": { chatId: ChatId; claim: Claim | null /* null = unreadable */ }
  "order.created": { orderId: OrderId; chatId: ChatId; due: Money; items?: LineItem[] }
  /** method: how the money came in (simulated). link / ips_qr carry the order code themselves; bank_transfer = whatever the customer typed. */
  "payment.received": { paymentId: PaymentId; amount: Money; ref: string; payerName: string; at: VirtualMs; method?: PayMethod }
  "match.made": { paymentId: PaymentId; orderId: OrderId; rule: MatchRule }
  "match.needs_human": { approvalId: ApprovalId; paymentId: PaymentId; candidates: Candidate[]; reason: string }
  "amount.mismatch": { orderId: OrderId; chatId: ChatId; due: Money; paid: Money; remaining?: Money }
  "claim.unverified": { chatId: ChatId; ref: string }
  "order.paid": { orderId: OrderId; chatId: ChatId }
  "order.shipped": { orderId: OrderId; chatId: ChatId }
  "refund.requested": { orderId: OrderId; chatId: ChatId }
  "guard.vetoed": { guard: "fact_checker" | "ship_gate" | "stale_chase"; reason: string; chatId?: ChatId; orderId?: OrderId; draft?: string /* blocked reply text */; bad?: string[] /* numbers not in facts */ }
  "day.closed": Record<string, never>
  /** orderId = the order the owner picked (null = rejected / kept aside). chatIds = every chat that was a candidate. */
  "owner.decided": { approvalId: ApprovalId; paymentId: PaymentId; orderId: OrderId | null; chatIds: ChatId[] }
  "chat.opened": { chatId: ChatId; channel: ChatChannel; liveTitle?: string /* e.g. "Banarasi evening live" */; at: VirtualMs }
  /** status: started → done | blocked (needs owner/other) | handoff (toStaffId takes over). task + summary are plain language for the owner. */
  "staff.task": { chatId: ChatId; staffId: StaffId; role: StaffRole; task: string; status: "started" | "done" | "blocked" | "handoff"; summary: string; toStaffId?: StaffId; facts?: Fact[] }
  "staff.request": { requestId: string; chatId: ChatId; fromStaffId: StaffId; toRole: StaffRole; question: string }
  "staff.answer": { requestId: string; chatId: ChatId; staffId: StaffId; answer: string; facts: Fact[] }
}
// Compile-time check: every EVENTS value has a payload type and vice versa.
type _AllEventsTyped = [EventType] extends [keyof EventPayloads] ? ([keyof EventPayloads] extends [EventType] ? true : never) : never
const _check: _AllEventsTyped = true
void _check

// ───────────────────────── Config + catalog ─────────────────────────
export type CountryCode = "rs" | "in"
export type Config = {
  country: CountryCode
  currency: Currency
  locale: string // for Intl number formatting, e.g. "sr-RS"
  language: string
  paymentMethod: string // "IPS QR" | "UPI QR"
  tax: {
    name: string // "PDV" | "GST"
    rateBp: number // basis points: 2000 = 20%; the rate when there are no slabs (and delivery-only orders)
    slabs?: { upToMinor?: number; rateBp: number }[] // per-piece rate by UNIT price, first match wins; last slab has no upToMinor
    pricesIncludeTax: boolean // true → catalog prices are gross; tax is extracted, not added
    source: string // where the rate came from; contains "VERIFY" if unconfirmed
  }
}
export type CatalogItem = { sku: Sku; name: string; priceMinor: number /* in config.currency */; category?: string; image?: string; sizes?: string[]; description?: string }
export type Catalog = { version: string /* "catalog@v2" */; shop?: { name: string; tagline: string }; items: CatalogItem[] }

/** C1 price() output. Every number has a source. */
export type PriceResult = { subtotal: Money; tax: Money; total: Money; byRate: { rateBp: number; net: Money; tax: Money }[] /* one per rate, ascending */; source: string }
export type PriceFn = (items: LineItem[], catalog: Catalog, config: Config) => PriceResult

// ───────────────────────── Agents / inference ─────────────────────────
// concierge = frontDesk, screenshot + matcher = payments, books = accounts; stock / delivery / care are Round-2 staff (W2).
export const AGENT_KINDS = ["concierge", "screenshot", "matcher", "books", "stock", "delivery", "care"] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

// ───────────────────────── World (T4) ─────────────────────────
export type CustomerStep =
  | { at: VirtualMs; kind: "msg"; text: string; photo?: Sku /* product photo the customer attaches (mock vision: image → sku) */ }
  | { at: VirtualMs; kind: "screenshot"; image: ScreenshotImage }
  | { at: VirtualMs; kind: "refund" } // refunds the chat's latest order
export type CustomerScript = { name: string; chatId: ChatId; payerName: string; steps: CustomerStep[] }
export type BankCredit = { at: VirtualMs; amount: Money; ref: string; payerName: string }

// ───────────────────────── Markets (Round 2, W0) ─────────────────────────
// config/markets/<id>.json → Market; loaded by src/market.ts (MARKET env). Money in market.currency minor units.
export type MarketId = CountryCode
export type StaffMember = {
  id: StaffId
  name: string // "Priya"
  role: StaffRole
  roleLabel: string // "Front desk"
  job: string // one line: what they do
  goToWhen: string // "Go to me when …" (owner-facing)
  color: string // hex
  initial: string // avatar letter
  agentKinds: AgentKind[] // which code agents act as this person (frontDesk → concierge; payments → screenshot+matcher; …)
}
/** Code guards — NOT people. Shown as checks, never with a face. */
export type CheckId = "factCheck" | "dispatchGate"
export type StaffCheck = { id: CheckId; label: string; description: string }
export type DeliveryZone = { name: string; cities: string[]; postalPrefixes: string[] /* pincode / postal code prefixes */; days: string /* "2–4" */; feeMinor: number; cod: boolean }
export type Market = {
  id: MarketId
  shop: { name: string; tagline: string; liveChannels: LiveChannel[]; liveSchedule: string; whatsappNumber: string /* fake, demo */; payLinkBase: string }
  currency: Currency
  locale: string // Intl, e.g. "en-IN"
  language: string
  tax: Config["tax"]
  payment: { methods: PayMethod[]; qrName: string /* "UPI QR" | "IPS QR" */ }
  staff: StaffMember[]
  checks: StaffCheck[]
  delivery: { courier: string; zones: DeliveryZone[]; otherwise: { days: string; feeMinor: number; cod: boolean } }
  policies: {
    returns: { days: number; text: string }
    exchange: { days: number; text: string }
    quality: { text: string }
    cod: { available: boolean; text: string }
  }
  names: { first: string[]; last: string[] } // customer name pools
}

/** Product with live inventory (config/catalog.<market>.json). priceMinor feeds price() unchanged. */
export type ColourStock = { name: string; hex: string; stock: number }
export type SizeStock = { size: string /* "S" | "free size" | blouse "34" */; stock: number }
export type Product = {
  sku: Sku
  name: string
  category: string
  priceMinor: number // market.currency minor units, tax-inclusive
  image: string // "products/<sku>.svg" (under ui/)
  colours: ColourStock[]
  sizes: SizeStock[] // sarees: blouse sizes; "free size" if none
  fabric: string
  description: string
  liveShownAt?: { channel: LiveChannel; liveTitle: string; time: string /* "20:14" shop clock */ }
}
export type MarketCatalog = { version: string; market: MarketId; items: Product[] }
