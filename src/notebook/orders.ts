import type * as C from "../contracts.ts"

/** Allowed forward moves. shipped and refund_held are terminal. */
const NEXT: Record<C.OrderStatus, C.OrderStatus[]> = {
  open: ["part_paid", "paid", "refund_held"],
  part_paid: ["part_paid", "paid", "refund_held"], // part_paid → part_paid = another partial payment (still bumps version)
  paid: ["shipped", "refund_held"],
  shipped: [],
  refund_held: [],
}

export class Orders implements C.OrdersPage {
  private readonly byId = new Map<C.OrderId, C.Order>()
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog) {}

  create(input: { chatId: C.ChatId; items: C.LineItem[]; due: C.Money }, source: C.Source): C.Order {
    if (input.due.currency !== this.ctx.currency) throw new Error(`order due in ${input.due.currency}, notebook is ${this.ctx.currency}`)
    const orderId = `MD-${String(this.byId.size + 1).padStart(4, "0")}`
    const order: C.Order = Object.freeze({
      orderId,
      chatId: input.chatId,
      items: input.items.map((i) => ({ ...i })),
      due: input.due,
      status: "open" as const,
      createdAt: this.ctx.now(),
      version: 1,
      source,
    })
    this.byId.set(orderId, order)
    this.log.append({ actor: source, action: "orders.create", refs: { orderId, chatId: input.chatId } })
    return order
  }
  get(orderId: C.OrderId) {
    return this.byId.get(orderId)
  }
  byChat(chatId: C.ChatId) {
    return this.all().filter((o) => o.chatId === chatId)
  }
  all() {
    return [...this.byId.values()]
  }
  setStatus(orderId: C.OrderId, status: C.OrderStatus, expectedVersion: number, source: C.Source): C.CommitResult {
    const o = this.byId.get(orderId)
    if (!o) return { ok: false, reason: "not_found" }
    if (o.version !== expectedVersion) return { ok: false, reason: "stale", detail: `version ${o.version} ≠ ${expectedVersion}` }
    if (!NEXT[o.status].includes(status)) return { ok: false, reason: "invalid", detail: `${o.status} → ${status} not allowed` }
    this.byId.set(orderId, Object.freeze({ ...o, status, version: o.version + 1, source }))
    this.log.append({ actor: source, action: "orders.status", refs: { orderId }, detail: `${o.status} → ${status}` })
    return { ok: true }
  }
}
