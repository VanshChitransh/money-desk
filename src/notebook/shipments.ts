import type * as C from "../contracts.ts"

/** Only the Ship gate calls allow(), after its own checks, in the same sync block. */
export class Shipments implements C.ShipmentsPage {
  private readonly byId = new Map<C.OrderId, C.Shipment>()
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog) {}

  allow(orderId: C.OrderId, source: C.Source): C.CommitResult {
    if (this.byId.has(orderId)) return { ok: false, reason: "taken", detail: `${orderId} already shipped` }
    this.byId.set(orderId, Object.freeze({ orderId, at: this.ctx.now(), source }))
    this.log.append({ actor: source, action: "shipments.allow", refs: { orderId } })
    return { ok: true }
  }
  has(orderId: C.OrderId) {
    return this.byId.has(orderId)
  }
  all() {
    return [...this.byId.values()]
  }
}
