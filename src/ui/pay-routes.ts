// Simulated checkout page behind the chat card's "Pay" link (test mode, no real provider, no money moves).
// GET /pay/:id → ui/pay.html   GET /api/order/:id → PayOrder   POST /api/pay-link {orderId, method?: "link"|"ips_qr"} → deps.payLink
// Mount in server.ts before the static handler: `if (await handlePayRoutes(req, res, deps)) return`
import { readFile } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { fileURLToPath } from "node:url"
import type { OrderStatus } from "../contracts.ts"
import type { PayMethod, UiEvent } from "./contract.ts"

/** What the checkout page renders. Money is pre-formatted server-side (display strings), like the rest of the UI. */
export type PayOrder = {
  orderId: string
  chatId: string
  items: { sku: string; name: string; qty: number; price: string /* unit price, display */ }[]
  total: string // order total, display
  due: string // still owed (= total unless part paid), display
  paid: boolean
  status: OrderStatus
  currency: string
  shop: { name: string; initials: string }
  taxName: string
  qrName: string // "UPI QR" (India) | "IPS QR" (Serbia)
}

export type PayDeps = {
  getOrder(orderId: string): PayOrder | undefined
  /** Credit the exact amount owed WITH the order ref (same path as guest action pay_link). Return an error string to show it. */
  payLink(orderId: string, method: PayMethod): { ok: true } | { error: string }
}

const PAGE = fileURLToPath(new URL("../../ui/pay.html", import.meta.url))
const ID = /^MD-\d{1,6}$/i
// ponytail: in-process Map, one server; history lags the payment by an IPC hop, so this covers the gap. Move to the Notebook if pay-link ever goes multi-process.
const inFlight = new Map<string, number>() // orderId → when its pay-link was accepted
const IN_FLIGHT_MS = 5000
const json = (res: ServerResponse, code: number, x: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x))

/** Returns true when it handled the request. */
export async function handlePayRoutes(req: IncomingMessage, res: ServerResponse, deps: PayDeps): Promise<boolean> {
  const { pathname } = new URL(req.url ?? "/", "http://x")
  if (req.method === "GET" && /^\/pay\/[^/]+$/.test(pathname)) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(await readFile(PAGE))
    return true
  }
  const m = pathname.match(/^\/api\/order\/([^/]+)$/)
  if (req.method === "GET" && m) {
    const id = decodeURIComponent(m[1]).toUpperCase()
    const o = ID.test(id) ? deps.getOrder(id) : undefined
    o ? json(res, 200, o) : json(res, 404, { error: `unknown order ${id}` })
    return true
  }
  if (req.method === "POST" && pathname === "/api/pay-link") {
    let s = ""
    for await (const chunk of req) if ((s += chunk).length > 1000) return json(res, 413, { error: "body too large" }), true
    let orderId: unknown, method: unknown
    try { ({ orderId, method } = JSON.parse(s || "{}")) } catch { return json(res, 400, { error: "bad json" }), true }
    const id = typeof orderId === "string" ? orderId.toUpperCase() : ""
    const o = ID.test(id) ? deps.getOrder(id) : undefined
    if (!o) return json(res, 404, { error: `unknown order ${id}` }), true
    if (o.paid || o.status === "refund_held") return json(res, 409, { error: o.paid ? "already paid" : "order closed (refund requested)", order: o }), true
    if (Date.now() - (inFlight.get(id) ?? -Infinity) < IN_FLIGHT_MS) return json(res, 409, { error: "already paid / payment in progress", order: o }), true
    inFlight.set(id, Date.now())
    const r = deps.payLink(id, method === "ips_qr" ? "ips_qr" : "link")
    if ("error" in r) inFlight.delete(id)
    "error" in r ? json(res, 409, r) : json(res, 200, { ok: true, orderId: id, amount: o.due })
    return true
  }
  return false
}

/** Builds a PayOrder from the UI event history server.ts already keeps (day.started + order.created + latest state). */
export function orderFromHistory(history: UiEvent[], orderId: string): PayOrder | undefined {
  let info: Extract<UiEvent, { kind: "day.started" }> | undefined
  let created: any
  let view: Extract<UiEvent, { kind: "state" }>["orders"][number] | undefined
  for (const e of history) {
    if (e.kind === "day.started") info = e
    else if (e.kind === "domain" && e.type === "order.created" && e.payload?.orderId === orderId) created = e.payload
    else if (e.kind === "state") view = e.orders.find((o) => o.orderId === orderId) ?? view
  }
  if (!info || !created) return undefined
  const status: OrderStatus = view?.status ?? "open"
  const name = info.business.split(" · ")[0]
  return {
    orderId, chatId: created.chatId, status, currency: info.currency, taxName: info.taxName, qrName: info.paymentMethod,
    items: (created.items ?? []).map((it: { sku: string; qty: number }) => {
      const c = info!.catalog.find((x) => x.sku === it.sku)
      return { sku: it.sku, name: c?.name ?? it.sku, qty: it.qty, price: c?.price ?? "" }
    }),
    total: created.due.display,
    due: status === "part_paid" && view ? view.left.display : created.due.display,
    paid: status === "paid" || status === "shipped",
    shop: { name, initials: name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() },
  }
}
