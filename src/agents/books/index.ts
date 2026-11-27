// B4 Books: sole Ledger writer. Code posts every number; the LLM only words the reconcile gaps.
import { createAgent, DeveloperMessageItem, ModelContext } from "@mozaik-ai/core"
import { ACCOUNTS, EVENTS, type Money, type Order, type OrderId, type OrderStatus, type PriceResult } from "../../contracts.ts"
import { price, ratesText } from "../../guards/price.ts"
import { loadConfig } from "../../config.ts"
import { emit } from "../../emit.ts"
import { modelFor } from "../../inference/models.ts"
import { format, money, sum } from "../../money.ts"
import { resolveRuntime, runLoop } from "../../runtime.ts"
import { on } from "../matcher/on.ts"
import { catalog, task } from "../staff.ts"

const nb = () => resolveRuntime().state
const BY = "Books"
const { config } = loadConfig()

export type Gap = { id: string; kind: "unbooked_payment" | "refund_out" | "unknown_bank_entry" | "refund_due" | "overpaid_order"; amount: Money; refs: Record<string, string>; sentence?: string }
export type ReconcileResult = { ledgerBank: Money; feedTotal: Money; ok: boolean; gaps: Gap[] }

/** Invoice split of an order (integer minor units, the same numbers bookShip posts): price() of its items, so each
 *  piece gets its slab rate (GST 5%/18%) and delivery the principal item's rate. Orders whose items don't price to their
 *  due (tests, legacy) fall back to one group at config rateBp: total·rate/(1+rate), Math.round. */
export const invoiceOf = (o: Pick<Order, "items" | "due">): { net: Money; tax: Money; total: Money; byRate: PriceResult["byRate"] } => {
  try {
    const p = price(o.items, catalog, config)
    if (p.total.minor === o.due.minor && p.total.currency === o.due.currency) return { net: p.subtotal, tax: p.tax, total: o.due, byRate: p.byRate }
  } catch { /* fall through */ }
  const r = config.tax.rateBp
  const tax = money(Math.round((o.due.minor * r) / (10000 + r)), o.due.currency)
  const net = money(o.due.minor - tax.minor, o.due.currency)
  return { net, tax, total: o.due, byRate: [{ rateBp: r, net, tax }] }
}
const fmt = (m: Money) => format(m, config.locale)
/** "GST 5%" / "GST 5%/18%" / "PDV 20%" (+ "(rate VERIFY)" while config.tax.source says so). */
export const taxLabel = (byRate: PriceResult["byRate"]): string => `${config.tax.name} ${ratesText(byRate)}${/VERIFY/.test(config.tax.source) ? " (rate VERIFY)" : ""}`
/** Mixed rates: "5% ₹95.24 + 18% ₹1,982.90"; one rate: "". */
export const rateSplit = (byRate: PriceResult["byRate"]): string => (byRate.length > 1 ? byRate.map((g) => `${g.rateBp / 100}% ${fmt(g.tax)}`).join(" + ") : "")
/** "sale ₹8,188.57 + GST 5% ₹409.43", mixed: "sale ₹X + GST 5%/18% ₹Y (5% ₹a + 18% ₹b)". */
export const splitText = (o: Pick<Order, "items" | "due">): string => {
  const v = invoiceOf(o)
  const mix = rateSplit(v.byRate)
  return `sale ${fmt(v.net)} + ${taxLabel(v.byRate)} ${fmt(v.tax)}${mix ? ` (${mix})` : ""}`
}

function post(lines: Parameters<ReturnType<typeof nb>["ledger"]["post"]>[0]): boolean {
  const r = nb().ledger.post(lines, BY)
  if (!r.ok) console.error(`[Books] post rejected: ${r.reason} ${r.detail ?? ""}`)
  return r.ok
}

/** CAS status change; on stale re-read once. */
function setStatus(orderId: OrderId, status: OrderStatus, when: (o: Order) => boolean): boolean {
  for (let i = 0; i < 2; i++) {
    const o = nb().orders.get(orderId)
    if (!o || !when(o)) return false
    if (nb().orders.setStatus(orderId, status, o.version, BY).ok) return true
  }
  return false
}

function bookMatch(paymentId: string, orderId: OrderId): void {
  const { ledger, payments } = nb()
  const p = payments.get(paymentId)
  if (!p) return
  const mine = ledger.entries().filter((e) => e.paymentId === paymentId)
  if (mine.some((e) => e.credit === ACCOUNTS.customerAdvances)) return // already booked (idempotent)
  // Was parked in Unmatched cash at day close (owner resolved late) → move it out first.
  if (mine.some((e) => e.credit === ACCOUNTS.unmatchedCash))
    post([{ debit: ACCOUNTS.unmatchedCash, credit: ACCOUNTS.bank, amount: p.amount, paymentId, memo: "reclass from unmatched" }])
  post([{ debit: ACCOUNTS.bank, credit: ACCOUNTS.customerAdvances, amount: p.amount, orderId, paymentId, memo: "payment matched" }])
  const o = nb().orders.get(orderId)
  if (!o) return
  // Money for an order the customer already cancelled: we owe it back. Flag it loudly (reconcile lists it as refund_due).
  if (o.status === "refund_held") {
    nb().log.append({ actor: BY, action: "books.refund_due", refs: { orderId, paymentId }, detail: `${paymentId} matched after refund request; ${p.amount.minor} owed back to customer` })
    task(books.getId(), o.chatId, "accounts", `Money for cancelled ${orderId}`, "blocked", `Booked ${fmt(p.amount)} in (Bank ↑, customer advance) but ${orderId} is cancelled: owed back, the owner sends it`)
    return
  }
  const bal = nb().ledger.balanceOf(orderId)
  if (bal.minor >= o.due.minor) {
    if (setStatus(orderId, "paid", (x) => x.status === "open" || x.status === "part_paid")) {
      // Task first: order.paid can trigger a refund (and its reversal line) synchronously.
      task(books.getId(), o.chatId, "accounts", `Booking ${orderId}`, "done",
        `Booked ${fmt(p.amount)} (Bank ↑, customer advance). ${orderId} fully paid ${fmt(bal)} = ${splitText(o)}; moves to Sales + Tax payable on dispatch`)
      emit(EVENTS.orderPaid, books.getId(), { orderId, chatId: o.chatId })
    }
  } else if (bal.minor > 0) {
    setStatus(orderId, "part_paid", (x) => x.status === "open")
    task(books.getId(), o.chatId, "accounts", `Part payment on ${orderId}`, "done",
      `Booked ${fmt(p.amount)} as a customer advance (Bank ↑). ${fmt(money(o.due.minor - bal.minor, o.due.currency))} of ${fmt(o.due)} still due; not a sale until it ships`)
  }
}

/** Money the Matcher could not pin to one order: not booked to anyone, held until the owner decides (Unmatched cash at close). */
function bookHeld(paymentId: string, chatIds: string[]): void {
  const p = nb().payments.get(paymentId)
  if (!p) return
  for (const chatId of chatIds)
    task(books.getId(), chatId, "accounts", `Holding ${paymentId}`, "blocked", `${fmt(p.amount)} (${paymentId}) not booked to any order: held aside until the owner decides`)
}

/**
 * Owner clicked "Refund" on a held payment (paid twice): send it back through the ledger. Never automatic.
 * Bank ↑ into suspense (tagged with the payment, so reconcile sees it received), then suspense → Bank ↓ (refund out, no paymentId,
 * like every refund). Returns why not, or undefined when booked.
 */
export function refundHeld(paymentId: string, by: string): string | undefined {
  const { ledger, payments, matches, log } = nb()
  const p = payments.get(paymentId)
  if (!p) return `${paymentId} does not exist`
  if (matches.byPayment(paymentId)) return `${paymentId} is booked to ${matches.byPayment(paymentId)!.orderId}; it can't be refunded as extra money`
  if (log.all().some((e) => e.action === "books.refund_held" && e.refs.paymentId === paymentId)) return `${paymentId} was already refunded`
  const about = nb().approvals.all().find((a) => a.paymentId === paymentId)?.candidates[0]?.orderId
  const memo = `refund of ${paymentId} to ${p.payerName}${about ? ` (paid twice on ${about})` : ""}`
  const parked = ledger.entries().some((e) => e.paymentId === paymentId && e.debit === ACCOUNTS.bank)
  const ok = post([
    ...(parked ? [] : [{ debit: ACCOUNTS.bank, credit: ACCOUNTS.unmatchedCash, amount: p.amount, paymentId, memo: "held payment, owner refunds it" }]),
    { debit: ACCOUNTS.unmatchedCash, credit: ACCOUNTS.bank, amount: p.amount, memo },
  ])
  if (!ok) return "the ledger refused the refund"
  log.append({ actor: BY, action: "books.refund_held", refs: { paymentId, ...(about ? { orderId: about } : {}) }, detail: `${by}: ${memo}` })
  const chatId = about && nb().orders.get(about)?.chatId
  if (chatId) task(books.getId(), chatId, "accounts", `Refund ${paymentId}`, "done", `Refunded ${fmt(p.amount)} (${paymentId}) to ${p.payerName}: held money → Bank ↓ (refund out). ${about} stays paid once, no sale or ${config.tax.name} on the extra`)
  return undefined
}

function bookShip(orderId: OrderId): void {
  const o = nb().orders.get(orderId)
  if (!o || nb().ledger.entries().some((e) => e.orderId === orderId && e.credit === ACCOUNTS.sales)) return
  const v = invoiceOf(o)
  const ok = post([
    { debit: ACCOUNTS.customerAdvances, credit: ACCOUNTS.sales, amount: v.net, orderId, memo: "sale recognized on ship" },
    { debit: ACCOUNTS.customerAdvances, credit: ACCOUNTS.taxPayable, amount: v.tax, orderId, memo: `${config.tax.name} ${v.byRate.map((g) => `${g.rateBp / 100}% ${fmt(g.tax)}`).join(" + ")}` },
  ])
  if (ok) task(books.getId(), o.chatId, "accounts", `Invoice ${orderId}`, "done", `Invoice ${orderId}: ${fmt(v.total)} = ${splitText(o)} (customer advance → Sales + Tax payable)`)
}

function bookRefund(orderId: OrderId): void {
  const o = nb().orders.get(orderId)
  if (!o) return
  if (o.status === "shipped") {
    nb().log.append({ actor: BY, action: "refund.after_ship", refs: { orderId }, detail: "already shipped; owner handles return" })
    task(books.getId(), o.chatId, "accounts", `Return on ${orderId}`, "blocked", `Sale ${orderId} stays booked (${splitText(o)}) until the parcel is back; then the owner decides the refund and I reverse it`)
    return
  }
  setStatus(orderId, "refund_held", (x) => x.status !== "shipped" && x.status !== "refund_held")
  const bal = nb().ledger.balanceOf(orderId)
  if (bal.minor > 0) post([{ debit: ACCOUNTS.customerAdvances, credit: ACCOUNTS.bank, amount: bal, orderId, memo: "refund paid out" }])
  task(books.getId(), o.chatId, "accounts", `Refund on ${orderId}`, "done", bal.minor > 0
    ? `Reversed ${fmt(bal)} on ${orderId}: customer advance → Bank ↓ (refund out). No sale, no ${config.tax.name}`
    : `${orderId} cancelled, nothing was paid: nothing to book`)
}

/** Code's own sentence for every gap (amounts via format()); the LLM may reword it, never replace it with a placeholder. */
function plainGap(g: Gap): string {
  const r = g.refs, a = fmt(money(Math.abs(g.amount.minor), g.amount.currency))
  const memo = r.entryId ? nb().ledger.entries().find((e) => e.entryId === r.entryId)?.memo : undefined
  switch (g.kind) {
    case "unbooked_payment": return `Payment ${r.paymentId} (${a}) is in the bank feed but not fully in the books.`
    case "refund_out": return r.orderId ? `${a} went back to the customer of ${r.orderId} (refund); it shows on the bank statement, not in the credit feed.`
      : `${a} left the bank: ${memo ?? "money sent back"}. It shows on the bank statement, not in the credit feed.`
    case "unknown_bank_entry": return `Ledger entry ${r.entryId} put ${a} into the bank with no matching bank credit.`
    case "refund_due": return `${r.orderId} was cancelled but still holds ${a} of the customer's money: send it back.`
    case "overpaid_order": return `${r.orderId} was paid twice (${(r.paymentIds ?? "").split("+").join(" and ")}): it got ${a} more than it costs. That extra belongs to the customer: refund it or keep it aside.`
  }
}

/** Numbers: code only. Ledger Bank vs Σ bank feed, each gap with the ids that cause it. */
export function reconcile(): ReconcileResult {
  const { ledger, payments, matches } = nb()
  const cur = config.currency
  // Park every still-unmatched payment in suspense first. Money in a pending approval = "awaiting owner decision".
  const held = new Set(nb().approvals.pending().map((a) => a.paymentId))
  for (const p of payments.all())
    if (!matches.byPayment(p.paymentId) && !ledger.entries().some((e) => e.paymentId === p.paymentId && e.debit === ACCOUNTS.bank))
      post([{ debit: ACCOUNTS.bank, credit: ACCOUNTS.unmatchedCash, amount: p.amount, paymentId: p.paymentId, memo: held.has(p.paymentId) ? "awaiting owner decision" : "money without an order" }])
  const gaps: Gap[] = []
  const feedIds = new Set(payments.all().map((p) => p.paymentId))
  for (const p of payments.all()) {
    const net = ledger.entries().filter((e) => e.paymentId === p.paymentId)
      .reduce((n, e) => n + (e.debit === ACCOUNTS.bank ? e.amount.minor : 0) - (e.credit === ACCOUNTS.bank ? e.amount.minor : 0), 0)
    if (net !== p.amount.minor) gaps.push({ id: `G-${gaps.length + 1}`, kind: "unbooked_payment", amount: money(p.amount.minor - net, cur), refs: { paymentId: p.paymentId } })
  }
  for (const e of ledger.entries()) {
    if (e.credit === ACCOUNTS.bank && !e.paymentId) gaps.push({ id: `G-${gaps.length + 1}`, kind: "refund_out", amount: money(-e.amount.minor, cur), refs: { entryId: e.entryId, ...(e.orderId ? { orderId: e.orderId } : {}) } })
    if (e.debit === ACCOUNTS.bank && (!e.paymentId || !feedIds.has(e.paymentId)))
      gaps.push({ id: `G-${gaps.length + 1}`, kind: "unknown_bank_entry", amount: e.amount, refs: { entryId: e.entryId } })
  }
  for (const o of nb().orders.all()) {
    const owed = ledger.balanceOf(o.orderId)
    if (o.status === "refund_held" && owed.minor > 0) gaps.push({ id: `G-${gaps.length + 1}`, kind: "refund_due", amount: owed, refs: { orderId: o.orderId } })
    // Invariant: Σ matched to an order ≤ its due. More = paid twice / misattributed → never "books match".
    const over = nb().matchedTo(o.orderId) - o.due.minor
    if (over > 0) gaps.push({ id: `G-${gaps.length + 1}`, kind: "overpaid_order", amount: money(over, cur), refs: { orderId: o.orderId, paymentIds: matches.byOrder(o.orderId).map((m) => m.paymentId).join("+") } })
  }
  for (const g of gaps) g.sentence = plainGap(g)
  const ledgerBank = ledger.accountBalance(ACCOUNTS.bank)
  const feedTotal = sum(payments.all().map((p) => p.amount), cur)
  return { ledgerBank, feedTotal, ok: ledgerBank.minor === feedTotal.minor && gaps.length === 0, gaps }
}

let last: ReconcileResult | undefined
let done: (r: ReconcileResult) => void = () => {}
const reconciled = new Promise<ReconcileResult>((r) => (done = r))
/** Report (T4) awaits this after day.closed. Resolves once gap sentences are written (or timed out → code-only). */
export const whenReconciled = (): Promise<ReconcileResult> => reconciled
export const lastReconcile = (): ReconcileResult | undefined => last

let finished = false
function finish(r: ReconcileResult): void {
  if (finished) return
  finished = true
  nb().log.append({ actor: BY, action: "books.reconciled", refs: {}, detail: `ledger bank ${r.ledgerBank.minor} vs feed ${r.feedTotal.minor}, ${r.gaps.length} gap(s)` })
  for (const g of r.gaps) nb().log.append({ actor: BY, action: "books.gap", refs: g.refs, detail: `${g.id} ${g.kind} ${g.amount.minor}${g.sentence ? ` — ${g.sentence}` : ""}` })
  done(r)
}

type Notes = { notes: { gapId: string; sentence: string }[] }

export const books = createAgent({
  name: BY,
  capabilities: ["bookkeeping"],
  instruction:
    "You explain bookkeeping gaps to a shop owner. You get JSON gaps {id, kind, refs}. Call write_gap_notes once with ONE plain sentence per gap. " +
    "Cite the ids from refs. Do NOT write any amounts or other numbers: the report prints numbers from code.",
  tools: [{
    type: "function",
    name: "write_gap_notes",
    description: "Attach one plain-language sentence to each reconcile gap. No numbers except ids.",
    strict: true,
    parameters: {
      type: "object",
      properties: { notes: { type: "array", items: { type: "object", properties: { gapId: { type: "string" }, sentence: { type: "string" } }, required: ["gapId", "sentence"], additionalProperties: false } } },
      required: ["notes"],
      additionalProperties: false,
    },
    invoke: async ({ notes }: Notes) => {
      if (!last) return { error: "nothing to explain" }
      const bad: string[] = []
      for (const n of notes ?? []) {
        const g = last.gaps.find((x) => x.id === n.gapId)
        if (!g) continue
        let s = String(n.sentence)
        for (const id of [g.id, ...Object.values(g.refs)]) s = s.split(id).join("")
        if (/\d/.test(s)) bad.push(n.gapId) // a number not from code → reject, model rewrites
        // Must cite one of the gap's refs (the instruction says so): "Gap G-2 needs a look." keeps the code sentence.
        else if (Object.values(g.refs).some((id) => id && String(n.sentence).includes(id))) g.sentence = String(n.sentence)
      }
      if (bad.length) return `Rejected: sentences for ${bad.join(", ")} contain numbers. Use ids only, no amounts.`
      finish(last)
      return { ok: true }
    },
  }],
  handlers: [
    on(EVENTS.matchMade, (e) => bookMatch(e.paymentId, e.orderId)),
    on(EVENTS.orderShipped, (e) => bookShip(e.orderId)),
    on(EVENTS.refundRequested, (e) => bookRefund(e.orderId)),
    on(EVENTS.matchNeedsHuman, (e) => bookHeld(e.paymentId, [...new Set(e.candidates.map((c) => nb().orders.get(c.orderId)?.chatId).filter((x): x is string => !!x))])),
    on(EVENTS.dayClosed, () => {
      last = reconcile()
      if (!last.gaps.length) return finish(last)
      const r = last
      setTimeout(() => finish(r), 30_000).unref() // ponytail: LLM never answers → code-only report
      const context = ModelContext.create()
      context.addContextItem(DeveloperMessageItem.create(books.getDeveloperMessage()))
      runLoop(books.getId(), JSON.stringify({ gaps: r.gaps.map(({ id, kind, refs }) => ({ id, kind, refs })) }), { model: modelFor("books"), context, tools: books.getTools() })
    }),
  ],
})
