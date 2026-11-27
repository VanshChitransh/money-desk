// B3 Matcher: code rules first (exact ref, claim check, amount check), LLM only for fuzzy → Approvals.
import { createAgent, DeveloperMessageItem, ModelContext } from "@mozaik-ai/core"
import { EVENTS, type Candidate, type MatchRule, type Order, type Payment, type PaymentId } from "../../contracts.ts"
import { emit } from "../../emit.ts"
import { modelFor } from "../../inference/models.ts"
import { money, sum } from "../../money.ts"
import { resolveRuntime, runLoop } from "../../runtime.ts"
import { on } from "./on.ts"
import { clock } from "../../world/clock.ts"
import { OWNER, task } from "../staff.ts"

/** A screenshot can beat its bank credit by a few seconds; only flag refs still missing after this (virtual ms). */
const CLAIM_GRACE_MS = 3_000

const nb = () => resolveRuntime().state
const BY = "Matcher"
const norm = (s: string) => s.trim().toLowerCase()
const isOpen = (o: Order) => o.status === "open" || o.status === "part_paid"

/** Fuzzy jobs in flight: what the code saw BEFORE the LLM await. The tool may only pick from these. */
const pending = new Map<PaymentId, { seenVersion: number; candidates: Candidate[] }>()

function escalate(paymentId: PaymentId, candidates: Candidate[], reason: string, seenVersion = nb().matches.versionOf(paymentId)): void {
  const a = nb().approvals.add({ paymentId, candidates, reason, seenVersion }, BY)
  emit(EVENTS.matchNeedsHuman, matcher.getId(), { approvalId: a.id, paymentId, candidates, reason })
  const why = /screenshot/.test(reason) ? "payment screenshot doesn't match the bank" : /fuzzy/.test(reason) ? "transfer without order code" : /overpaid/.test(reason) ? "paid more than the order owes (paid twice?)" : "payment claimed twice"
  for (const chatId of new Set(candidates.map((c) => nb().orders.get(c.orderId)?.chatId).filter((x): x is string => !!x)))
    task(matcher.getId(), chatId, "payments", `Whose payment is ${paymentId}?`, "handoff", `${why}: ${paymentId} waits for the owner (${a.id})`, { toStaffId: OWNER })
}

/** Amount check: everything matched to the order vs due. Books still books what arrived. */
function checkAmount(order: Order): void {
  const { matches, payments } = nb()
  const paid = sum(matches.byOrder(order.orderId).map((m) => payments.get(m.paymentId)!.amount), order.due.currency)
  if (paid.minor !== order.due.minor)
    emit(EVENTS.amountMismatch, matcher.getId(), { orderId: order.orderId, chatId: order.chatId, due: order.due, paid, remaining: money(Math.max(0, order.due.minor - paid.minor), order.due.currency) })
}

/** read version → CAS commit; on stale re-read once; still failing → owner. Sync = atomic. */
function claim(p: Payment, order: Order, why: string, rule: MatchRule = "ref"): void {
  const { matches } = nb()
  let r = matches.commit(p.paymentId, order.orderId, matches.versionOf(p.paymentId), rule, BY)
  if (!r.ok && r.reason === "stale") r = matches.commit(p.paymentId, order.orderId, matches.versionOf(p.paymentId), rule, BY)
  // Paid twice / more than owed: the commit itself refuses (Σ matched ≤ due). The owner decides (refund or keep aside).
  if (!r.ok && r.reason === "invalid")
    return escalate(p.paymentId, [{ orderId: order.orderId, reason: `${why}, but ${r.detail}`, confidence: 0 }],
      `overpaid: ${p.paymentId} is more than ${order.orderId} still owes`)
  if (r.ok) {
    emit(EVENTS.matchMade, matcher.getId(), { paymentId: p.paymentId, orderId: order.orderId, rule }, why)
    task(matcher.getId(), order.chatId, "payments", `Matching payment ${p.paymentId}`, "done", `Payment ${p.paymentId} belongs to ${order.orderId} (${why})`)
    return checkAmount(order)
  }
  const holder = matches.byPayment(p.paymentId)
  if (holder?.orderId === order.orderId) return // already ours, nothing to do
  escalate(p.paymentId, [{ orderId: order.orderId, reason: `${why}, but payment already matched to ${holder?.orderId ?? "?"}`, confidence: 0 }],
    `${p.paymentId} claimed by ${order.orderId} but ${r.reason}${holder ? ` (held by ${holder.orderId})` : ""}`)
}

function onPayment(p: Payment): void {
  const { orders, matches } = nb()
  if (matches.byPayment(p.paymentId)) return
  const exact = p.ref ? orders.all().find((o) => norm(o.orderId) === norm(p.ref)) : undefined
  if (exact) return claim(p, exact, `ref "${p.ref}" = order code`)
  // Fuzzy: unpaid orders whose remaining due equals this amount. Several (or one) → LLM ranks → owner decides.
  const candidates = orders.all().filter((o) => isOpen(o) && o.due.minor - nb().ledger.balanceOf(o.orderId).minor === p.amount.minor)
  if (candidates.length) startFuzzy(p, candidates)
  // none → stays unmatched; Books books it to Unmatched cash at day.closed
}

function startFuzzy(p: Payment, orders: Order[]): void {
  const seenVersion = nb().matches.versionOf(p.paymentId) // read BEFORE the await
  const candidates = orders.map((o) => ({ orderId: o.orderId, reason: `due ${o.due.minor} = amount`, confidence: 0.5 }))
  pending.set(p.paymentId, { seenVersion, candidates })
  const context = ModelContext.create() // stateless agent: fresh context per loop
  context.addContextItem(DeveloperMessageItem.create(matcher.getDeveloperMessage()))
  const msg = JSON.stringify({ payment: { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: p.payerName },
    candidates: orders.map((o) => ({ orderId: o.orderId, chatId: o.chatId, due: o.due })) })
  runLoop(matcher.getId(), msg, { model: modelFor("matcher"), context, tools: matcher.getTools() })
}

type Suggestion = { paymentId: string; candidates: { orderId: string; reason: string; confidence: number }[] }

export const matcher = createAgent({
  name: BY,
  capabilities: ["matching"],
  instruction:
    "You rank which order a bank payment most likely belongs to. You get JSON {payment, candidates}. " +
    "Call suggest_match once with every candidate ranked best-first, each with a short reason and confidence 0..1. " +
    "You never confirm a match; the owner decides. Only use orderIds from the candidates list.",
  tools: [{
    type: "function",
    name: "suggest_match",
    description: "File ranked candidates for the owner to approve. Does NOT match anything.",
    strict: true,
    parameters: {
      type: "object",
      properties: {
        paymentId: { type: "string" },
        candidates: { type: "array", items: { type: "object", properties: { orderId: { type: "string" }, reason: { type: "string" }, confidence: { type: "number" } },
          required: ["orderId", "reason", "confidence"], additionalProperties: false } },
      },
      required: ["paymentId", "candidates"],
      additionalProperties: false,
    },
    invoke: async ({ paymentId, candidates }: Suggestion) => {
      const job = pending.get(paymentId)
      if (!job) return { error: `no pending fuzzy match for ${paymentId}` }
      pending.delete(paymentId)
      const holder = nb().matches.byPayment(paymentId)
      if (holder) return { skipped: `already matched to ${holder.orderId} while you were thinking` } // CAS-style: re-read after the await
      const allowed = new Set(job.candidates.map((c) => c.orderId))
      const ranked = (candidates ?? []).filter((c) => allowed.has(c.orderId))
        .map((c) => ({ orderId: c.orderId, reason: String(c.reason), confidence: Math.min(1, Math.max(0, Number(c.confidence) || 0)) }))
      // Garbage / invented orders → fall back to the code's list. Never a guess, never a Matches write.
      const final: Candidate[] = ranked.length ? ranked : job.candidates
      escalate(paymentId, final, ranked.length ? "fuzzy: no order code, LLM ranked candidates" : "fuzzy: LLM output invalid, code candidates", job.seenVersion)
      return { filed: true, candidates: final.map((c) => c.orderId) }
    },
  }],
  handlers: [
    on(EVENTS.paymentReceived, (e) => {
      const p = nb().payments.get(e.paymentId)
      if (p) onPayment(p)
    }),
    // Payment may have arrived before its order: look for unmatched payments carrying this order code.
    on(EVENTS.orderCreated, (e) => {
      const { payments, matches, orders } = nb()
      const order = orders.get(e.orderId)
      if (!order) return
      for (const p of payments.findByRef(e.orderId)) if (!matches.byPayment(p.paymentId)) claim(p, order, `ref "${p.ref}" = order code`)
    }),
    // Screenshot claim: ref must exist in the bank feed. Auto-claim ONLY when the ref is this chat's own order code AND
    // the claimed amount = the feed amount. Anything else (bank note like "TX-7781", wrong amount) → owner decides.
    on(EVENTS.screenshotRead, (e) => {
      if (!e.claim) return // unreadable: Concierge asks again
      const claimed = e.claim
      const check = (final: boolean) => {
        const hits = nb().payments.findByRef(claimed.ref)
        if (!hits.length) {
          if (!final) return clock.at(clock.now() + CLAIM_GRACE_MS, () => { try { check(true) } catch (err) { console.error("[Matcher] grace re-check:", err) } })
          emit(EVENTS.claimUnverified, matcher.getId(), { chatId: e.chatId, ref: claimed.ref })
          return task(matcher.getId(), e.chatId, "payments", "Checking the payment screenshot", "blocked", `Reference "${claimed.ref}" not in the bank feed yet; front desk hands it to the owner`)
        }
        // ponytail: first payment with that ref; refs are unique in the demo feed
        const p = hits[0]!
        const mine = nb().orders.byChat(e.chatId)
        if (mine.some((o) => nb().matches.byPayment(p.paymentId)?.orderId === o.orderId)) return // already ours
        const coded = mine.find((o) => isOpen(o) && norm(o.orderId) === norm(claimed.ref))
        if (coded && claimed.amount.minor === p.amount.minor) return claim(p, coded, `screenshot ref "${claimed.ref}" = own order code, amount = feed`, "screenshot")
        const order = coded ?? mine.filter(isOpen).at(-1)
        if (!order) return
        const why = coded ? `claimed ${claimed.amount.minor} ≠ feed ${p.amount.minor}` : `ref "${claimed.ref}" is not an order code`
        escalate(p.paymentId, [{ orderId: order.orderId, reason: `screenshot from ${e.chatId}: ${why}; payer on feed "${p.payerName}"`, confidence: 0.5 }],
          `screenshot claim needs owner: ${why}`)
      }
      check(false)
    }),
  ],
})

