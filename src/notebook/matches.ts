import type * as C from "../contracts.ts"

/** One payment → at most one order, guarded by a per-payment CAS version. */
export class Matches implements C.MatchesPage {
  private readonly versions = new Map<C.PaymentId, number>()
  private readonly byPay = new Map<C.PaymentId, C.Match>()
  /** overpays(paymentId, orderId) → why this match would put more on the order than it owes (undefined = fine). Read live, in the same sync block as the write. */
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog,
    private readonly overpays: (paymentId: C.PaymentId, orderId: C.OrderId) => string | undefined = () => undefined) {}

  versionOf(paymentId: C.PaymentId) {
    return this.versions.get(paymentId) ?? 0
  }
  /** Sync, no await → nothing interleaves between check and write. Order: stale, taken, then overpay (invalid). */
  commit(paymentId: C.PaymentId, orderId: C.OrderId, seenVersion: number, rule: C.MatchRule, by: string): C.CommitResult {
    const v = this.versionOf(paymentId)
    const prev = this.byPay.get(paymentId)
    const fail: C.CommitResult | undefined =
      v !== seenVersion ? { ok: false, reason: "stale", detail: `version ${v} ≠ ${seenVersion}` }
      : prev ? { ok: false, reason: "taken", detail: `already matched to ${prev.orderId}` }
      : this.overpaid(paymentId, orderId)
    if (fail) {
      // Lost CAS = a race the guard caught; logged so the report can count it.
      // invalid = would overpay the order (not a CAS race): logged apart so the report doesn't count it as a race.
      this.log.append({ actor: by, action: fail.reason === "invalid" ? "matches.commit_refused" : "matches.commit_rejected", refs: { paymentId, orderId }, detail: `${fail.reason}: ${fail.detail}` })
      return fail
    }
    const version = v + 1
    this.byPay.set(paymentId, Object.freeze({ paymentId, orderId, rule, by, at: this.ctx.now(), version, source: by }))
    this.versions.set(paymentId, version)
    this.log.append({ actor: by, action: "matches.commit", refs: { paymentId, orderId }, detail: rule })
    return { ok: true }
  }
  private overpaid(paymentId: C.PaymentId, orderId: C.OrderId): { ok: false; reason: "invalid"; detail: string } | undefined {
    const why = this.overpays(paymentId, orderId)
    return why ? { ok: false, reason: "invalid", detail: why } : undefined
  }
  byPayment(paymentId: C.PaymentId) {
    return this.byPay.get(paymentId)
  }
  byOrder(orderId: C.OrderId) {
    return this.all().filter((m) => m.orderId === orderId)
  }
  all() {
    return [...this.byPay.values()]
  }
}
