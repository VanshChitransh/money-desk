import { RuntimeState } from "@mozaik-ai/core"
import type { Currency, OrderId, PageCtx, PaymentId, VirtualMs } from "../contracts.ts"
import { format, money } from "../money.ts"
import { Approvals } from "./approvals.ts"
import { Log } from "./eventlog.ts"
import { LedgerPage } from "./ledger.ts"
import { Matches } from "./matches.ts"
import { Orders } from "./orders.ts"
import { Payments } from "./payments.ts"
import { Shipments } from "./shipments.ts"

/** Shared state = Mozaik RuntimeState. One writer per page (see comments). Access: resolveRuntime().state */
export class Notebook extends RuntimeState {
  readonly ctx: PageCtx
  readonly log: Log // everyone appends, nobody deletes
  readonly orders: Orders // Concierge (create) / Books + Ship gate (status)
  readonly payments: Payments // Bank feed only, append-only
  readonly matches: Matches // Matcher only (+ approvals.resolve)
  readonly ledger: LedgerPage // Books only, append-only
  readonly shipments: Shipments // Ship gate only
  readonly approvals: Approvals // Matcher (add) / Owner (resolve)

  /** `now` = virtual clock (T4 clock.now). Default 0 keeps tests deterministic. */
  constructor(opts: { currency: Currency; now?: () => VirtualMs }) {
    super()
    this.ctx = { currency: opts.currency, now: opts.now ?? (() => 0) }
    this.log = new Log(this.ctx)
    this.orders = new Orders(this.ctx, this.log)
    this.payments = new Payments(this.ctx, this.log)
    this.matches = new Matches(this.ctx, this.log, (paymentId, orderId) => this.overpays(paymentId, orderId))
    this.ledger = new LedgerPage(this.ctx, this.log)
    this.shipments = new Shipments(this.ctx, this.log)
    this.approvals = new Approvals(this.ctx, this.log, this.matches, (paymentId, orderId) => this.cannotTake(paymentId, orderId))
  }

  /** Money matched to an order so far (from Matches, so it is exact even before Books has booked it). */
  matchedTo(orderId: OrderId): number {
    return this.matches.byOrder(orderId).reduce((n, m) => n + (this.payments.get(m.paymentId)?.amount.minor ?? 0), 0)
  }

  /** Why `orderId` can't take `paymentId` right now; undefined = it can (open/part-paid and enough still owed). */
  cannotTake(paymentId: PaymentId, orderId: OrderId): string | undefined {
    const o = this.orders.get(orderId)
    const p = this.payments.get(paymentId)
    if (!o) return `${orderId} does not exist`
    if (!p) return `${paymentId} does not exist`
    if (o.status !== "open" && o.status !== "part_paid") return `${orderId} is already ${o.status === "refund_held" ? "cancelled (refund requested)" : o.status}`
    return this.overpays(paymentId, orderId)
  }

  /** Invariant Σ matched ≤ due, checked inside matches.commit: two payments in flight can't both take the same remaining due. */
  overpays(paymentId: PaymentId, orderId: OrderId): string | undefined {
    const o = this.orders.get(orderId)
    const p = this.payments.get(paymentId)
    if (!o || !p) return undefined
    const left = o.due.minor - this.matchedTo(orderId)
    if (left < p.amount.minor) return `${orderId} has only ${format(money(Math.max(0, left), o.due.currency))} left to pay, less than ${format(p.amount)} (paid twice?)`
    return undefined
  }
}
