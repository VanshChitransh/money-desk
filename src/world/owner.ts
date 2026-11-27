import { createHuman, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import type { Candidate } from "../contracts.ts"
import { EVENTS } from "../contracts.ts"
import { emit, payloadOf } from "../emit.ts"
import { resolveRuntime } from "../runtime.ts"
import { note } from "../output/lanes.ts"

const spec = (f: (c: SituationContext) => boolean) => new (class extends SituationSpecification { isSatisfiedBy = f })()

/**
 * Uncertain money always waits for the owner: the loss is theirs, so only they decide. There is NO timeout and no
 * evidence rule. UI mode (manual=true) waits for a click (ownerDesk.decide), even after the day closes. The terminal
 * demo has no human, so its approvals simply stay pending (money held, nothing ships on it).
 */
export const ownerDesk = {
  manual: false,
  clicks: new Map<string, (orderId: string | null) => void>(),
  /** true = click delivered; false = not waiting for a click; string = refused (why), approval stays pending. */
  decide(approvalId: string, orderId: string | null): true | false | string {
    const f = this.clicks.get(approvalId)
    if (!f) return false
    const nb = resolveRuntime().state
    const a = nb.approvals.get(approvalId)
    const why = a && orderId ? nb.cannotTake(a.paymentId, orderId) : undefined
    if (why) return `Can't approve: ${why}. The payment stays held, pick another order or keep it aside.`
    this.clicks.delete(approvalId)
    f(orderId)
    return true
  },
}

export const owner = createHuman({
  name: "Owner",
  capabilities: [],
  handlers: [
    {
      specification: spec(({ event }) => event.type === EVENTS.matchNeedsHuman),
      processor: {
        apply: async ({ event }) => {
          const p = payloadOf(event, EVENTS.matchNeedsHuman)!
          const nb = resolveRuntime().state
          // Approvals merge per payment (same id); one waiter per approval.
          if (ownerDesk.clicks.has(p.approvalId)) return
          if (!ownerDesk.manual) {
            nb.log.append({ actor: "Owner", action: "owner.awaiting", refs: { approvalId: p.approvalId, paymentId: p.paymentId }, detail: "no owner present: money held until the owner decides" })
            note("Owner", `${p.approvalId} waiting for the owner (${p.paymentId} held; uncertain money is never decided automatically)`)
            return
          }
          // Loop: a refused/failed approve keeps the approval pending and waits for the next click (never auto-closes).
          let pick: Candidate | undefined
          let why = ""
          for (;;) {
            const orderId = await new Promise<string | null>((r) => ownerDesk.clicks.set(p.approvalId, r))
            const a = nb.approvals.get(p.approvalId)
            pick = orderId ? (a?.candidates.find((c) => c.orderId === orderId) ?? { orderId, reason: "owner pick", confidence: 1 }) : undefined
            why = `owner clicked ${orderId ? `Approve ${orderId}` : "Reject"} in the UI`
            nb.log.append({ actor: "Owner", action: "owner.clicked", refs: { approvalId: p.approvalId, paymentId: p.paymentId }, detail: why })
            const r = nb.approvals.resolve(p.approvalId, pick?.orderId ?? null, "Owner")
            if (r.ok) break
            nb.log.append({ actor: "Owner", action: "owner.resolve_failed", refs: { approvalId: p.approvalId, paymentId: p.paymentId }, detail: `${r.reason}${r.detail ? `: ${r.detail}` : ""}` })
            note("Owner", `${p.approvalId} approve refused: ${r.detail ?? r.reason} — still pending, waiting for another decision`)
          }
          const a = nb.approvals.get(p.approvalId)
          const chatIds = [...new Set((a?.candidates ?? []).map((c) => nb.orders.get(c.orderId)?.chatId).filter((x): x is string => !!x))]
          if (pick) {
            note("Owner", `${p.approvalId} approved ${pick.orderId}: ${why}`)
            emit(EVENTS.matchMade, owner.getId(), { paymentId: p.paymentId, orderId: pick.orderId, rule: "human" }, `owner approved: ${why}`)
          } else {
            nb.log.append({ actor: "Owner", action: "owner.rejected", refs: { approvalId: p.approvalId, paymentId: p.paymentId }, detail: why })
            note("Owner", `${p.approvalId} rejected: ${why}`)
          }
          emit(EVENTS.ownerDecided, owner.getId(), { approvalId: p.approvalId, paymentId: p.paymentId, orderId: pick?.orderId ?? null, chatIds })
        },
      },
    },
  ],
})
