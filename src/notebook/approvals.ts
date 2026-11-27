import type * as C from "../contracts.ts"

export class Approvals implements C.ApprovalQueue {
  private readonly byId = new Map<C.ApprovalId, C.Approval>()
  /** blocker(paymentId, orderId) → why that order can't take that payment now (undefined = it can). Read live, never a snapshot. */
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog, private readonly matches: C.MatchesPage,
    private readonly blocker: (paymentId: C.PaymentId, orderId: C.OrderId) => string | undefined = () => undefined) {}

  /** Candidates that can still take the payment right now (open/part-paid, enough left to pay). */
  liveCandidates(a: C.Approval): C.Candidate[] {
    return a.candidates.filter((c) => !this.blocker(a.paymentId, c.orderId))
  }

  /** One open question per payment: a second escalation about the same money merges into the pending approval (same id). */
  add(input: { paymentId: C.PaymentId; candidates: C.Candidate[]; reason: string; seenVersion: number }, source: C.Source): C.Approval {
    const open = this.pending().find((x) => x.paymentId === input.paymentId)
    if (open) {
      const candidates = open.candidates.map((c) => ({ ...c }))
      for (const c of input.candidates) {
        const had = candidates.find((x) => x.orderId === c.orderId)
        if (!had) candidates.push({ ...c })
        else if (!had.reason.includes(c.reason)) Object.assign(had, { reason: `${had.reason}; ${c.reason}`, confidence: Math.max(had.confidence, c.confidence) })
      }
      const merged: C.Approval = Object.freeze({ ...open, candidates, reason: `${open.reason}; ${input.reason}`, version: open.version + 1 })
      this.byId.set(open.id, merged)
      this.log.append({ actor: source, action: "approvals.merge", refs: { approvalId: open.id, paymentId: input.paymentId }, detail: input.reason })
      return merged
    }
    const id = `A-${String(this.byId.size + 1).padStart(2, "0")}`
    const a: C.Approval = Object.freeze({ ...input, candidates: input.candidates.map((c) => ({ ...c })), id, version: 1, source })
    this.byId.set(id, a)
    this.log.append({ actor: source, action: "approvals.add", refs: { approvalId: id, paymentId: input.paymentId }, detail: input.reason })
    return a
  }
  /** null = reject all. Otherwise CAS via matches.commit(rule "human"); on failure the approval stays pending. */
  resolve(id: C.ApprovalId, orderId: C.OrderId | null, by: string): C.CommitResult {
    const a = this.byId.get(id)
    if (!a) return { ok: false, reason: "not_found" }
    if (a.resolved) return { ok: false, reason: "taken", detail: `${id} already resolved` }
    if (orderId !== null) {
      // Re-validate in the same sync block as the commit: the card may be minutes old (order since paid/shipped/refunded).
      // (If the payment itself is already taken, matches.commit below reports stale/taken: that is the truer reason.)
      const why = this.matches.byPayment(a.paymentId) ? undefined : this.blocker(a.paymentId, orderId)
      if (why) {
        this.log.append({ actor: by, action: "approvals.resolve_refused", refs: { approvalId: id, paymentId: a.paymentId, orderId }, detail: why })
        return { ok: false, reason: "invalid", detail: why }
      }
      const r = this.matches.commit(a.paymentId, orderId, a.seenVersion, "human", by)
      if (!r.ok) return r
    }
    this.byId.set(id, Object.freeze({ ...a, resolved: { orderId, by, at: this.ctx.now() }, version: a.version + 1 }))
    const refs: Record<string, string> = { approvalId: id, paymentId: a.paymentId }
    if (orderId) refs.orderId = orderId
    this.log.append({ actor: by, action: "approvals.resolve", refs, detail: orderId ? "approved" : "rejected" })
    return { ok: true }
  }
  get(id: C.ApprovalId) {
    return this.byId.get(id)
  }
  pending() {
    return this.all().filter((a) => !a.resolved)
  }
  all() {
    return [...this.byId.values()]
  }
}
