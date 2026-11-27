// C3 Ship gate: intercepts request_shipment. Checks + shipments.allow() + order.shipped run in ONE sync block,
// so a refund can't land between check and write. The tool itself never runs: the gate answers for it.
import { createHuman, FunctionCallOutputItem, type ExecutableTransition, type FunctionCallItem, type InferenceInput, type InterceptionHandler } from "@mozaik-ai/core"
import { EVENTS } from "../contracts.ts"
import { emit } from "../emit.ts"
import { resolveRuntime } from "../runtime.ts"

/** Producer id for order.shipped / guard.vetoed. T5 must join() it. */
export const shipGate = createHuman({ name: "Ship gate", capabilities: ["shipping"], handlers: [] })

/** Returns the first failed rule, or null if the order may ship. Pure read. */
export function shipBlocker(orderId: string): string | null {
  const nb = resolveRuntime().state
  const o = nb.orders.get(orderId)
  if (!o) return `order ${orderId} not found`
  if (nb.log.all().some((e) => e.action === EVENTS.refundRequested && e.refs.orderId === orderId)) return "refund requested"
  if (o.status !== "paid") return `status is ${o.status}, not paid`
  const bal = nb.ledger.balanceOf(orderId)
  if (bal.minor < o.due.minor) return `balance ${bal.minor} < due ${o.due.minor}`
  const ms = nb.matches.byOrder(orderId)
  if (!ms.length) return "no matched payment"
  const ghost = ms.find((m) => !nb.payments.get(m.paymentId))
  if (ghost) return `payment ${ghost.paymentId} not in bank feed`
  if (nb.shipments.has(orderId)) return "already shipped"
  return null
}

/** Sync: check → allow → status → emit. Returns the tool output text. */
export function tryShip(orderId: string): string {
  const nb = resolveRuntime().state
  const veto = (reason: string) => {
    emit(EVENTS.guardVetoed, shipGate.getId(), { guard: "ship_gate", reason, orderId, chatId: nb.orders.get(orderId)?.chatId }, reason)
    return `Rejected by ship gate: ${reason}. Do not tell the customer it shipped.`
  }
  try {
    const blocker = shipBlocker(orderId)
    if (blocker) return veto(blocker)
    const r = nb.shipments.allow(orderId, "Ship gate")
    if (!r.ok) return veto(`allow failed: ${r.reason}`)
    const o = nb.orders.get(orderId)!
    nb.orders.setStatus(orderId, "shipped", o.version, "Ship gate") // same sync block → version is fresh
    emit(EVENTS.orderShipped, shipGate.getId(), { orderId, chatId: o.chatId })
    return `Shipped ${orderId}.`
  } catch (e) {
    return `Rejected by ship gate: internal error (${String(e)})` // never throw inside an interceptor
  }
}

export class ShipGateInterceptor implements InterceptionHandler {
  isSatisfiedBy(t: ExecutableTransition): boolean {
    return t.nextStateId === "function_call" && (t.input as { call: FunctionCallItem }).call.name === "request_shipment"
  }
  async handle(t: ExecutableTransition): Promise<ExecutableTransition> {
    const { call, inferenceInput } = t.input as { call: FunctionCallItem; inferenceInput: InferenceInput }
    let orderId = ""
    try {
      orderId = String(JSON.parse(call.args).orderId ?? "")
    } catch {}
    const out = orderId ? tryShip(orderId) : "Rejected by ship gate: missing orderId"
    inferenceInput.context.addContextItems([call, FunctionCallOutputItem.create(call.callId, out)])
    return { nextStateId: "inference", input: inferenceInput }
  }
}
