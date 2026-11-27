// Static (Vercel) build: the browser plays the part of src/ui/server.ts. Loaded before app.js / pay.js.
// - Desk tab: window.fetch("/api/*") and new EventSource("/events") are answered here; the day runs in a Web Worker (day.js).
// - Checkout tab (/pay/:id): its /api calls go over a BroadcastChannel to the desk tab that holds the day.
// Mirrors server.ts route-for-route; keep the two in step when an endpoint changes.
import { loadMarket } from "../src/market.ts"
import { orderFromHistory } from "../src/ui/pay-routes.ts"
import { isGuestChat, MAX_GUESTS, TIME_SCALES, type PayMethod, type Speed, type ToDay, type UiEvent } from "../src/ui/contract.ts"

type Res = [status: number, body: unknown]
const realFetch = window.fetch.bind(window)
const PAY_PAGE = location.pathname.startsWith("/pay")
const chan = new BroadcastChannel("money-desk")

let day: Worker | undefined
let running = false
let history: UiEvent[] = []
let lastSummary: UiEvent | undefined
let guests = 0
let now = 0
const clients = new Set<FakeEventSource>()
const pendingReports: ((e: UiEvent) => void)[] = []
const inFlight = new Map<string, number>() // pay-link double-click guard, as in pay-routes.ts

function broadcast(e: UiEvent): void {
  now = Math.max(now, e.t)
  if (e.kind !== "tick") history.push(e)
  if (e.kind === "summary") {
    lastSummary = e
    for (const r of pendingReports.splice(0)) r(e)
  }
  for (const c of clients) c.emit(e)
}

function start(speed: Speed, market: "in" | "rs"): void {
  history = []
  now = 0
  lastSummary = undefined
  guests = 0
  running = true
  day?.terminate() // Run again = a fresh worker = fresh module singletons
  const w = new Worker(`/day.js?speed=${speed}&market=${market}&ts=${TIME_SCALES[speed]}`, { type: "module" })
  day = w
  w.onmessage = ({ data: e }: MessageEvent<UiEvent>) => {
    if (day !== w) return
    if (e.kind === "day.ended") running = false
    broadcast(e)
  }
  w.onerror = (err) => {
    if (day !== w) return
    if (running) broadcast({ kind: "error", t: now, message: `day worker failed: ${err.message}` })
    running = false
    for (const r of pendingReports.splice(0)) r(lastSummary ?? { kind: "error", t: 0, message: "no summary" })
  }
}

const toDay = (m: ToDay): boolean => (day ? (day.postMessage(m), true) : false)
const hasChat = (chatId: unknown) => history.some((e) => e.kind === "domain" && e.payload?.chatId === chatId)

function payLink(orderId: string, method: PayMethod): Res {
  const id = orderId.toUpperCase()
  const o = /^MD-\d{1,6}$/.test(id) ? orderFromHistory(history, id) : undefined
  if (!o) return [404, { error: `unknown order ${id}` }]
  if (o.paid || o.status === "refund_held") return [409, { error: o.paid ? "already paid" : "order closed (refund requested)", order: o }]
  if (Date.now() - (inFlight.get(id) ?? -Infinity) < 5000) return [409, { error: "already paid / payment in progress", order: o }]
  if (!day) return [409, { error: "the shop is closed for tonight: start a new live" }]
  inFlight.set(id, Date.now())
  toDay({ type: "pay_order", orderId: id, method })
  return [200, { ok: true, orderId: id, amount: o.due }]
}

async function handle(method: string, path: string, q: URLSearchParams, b: any): Promise<Res> {
  const order = path.match(/^\/api\/order\/([^/]+)$/)
  if (method === "GET" && order) {
    const id = decodeURIComponent(order[1]).toUpperCase()
    const o = /^MD-\d{1,6}$/.test(id) ? orderFromHistory(history, id) : undefined
    return o ? [200, o] : [404, { error: `unknown order ${id}` }]
  }
  if (method === "POST" && path === "/api/pay-link") return payLink(String(b.orderId ?? ""), b.method === "ips_qr" ? "ips_qr" : "link")
  if (method === "POST" && path === "/api/start") {
    const { speed = "normal", market = "in", restart = false } = b
    if (running && !restart) return [409, { error: "a sale day is already running" }]
    if (!(speed in TIME_SCALES)) return [400, { error: "speed must be normal|fast" }]
    if (market !== "in" && market !== "rs") return [400, { error: "market must be in|rs" }]
    start(speed, market)
    return [200, { ok: true }]
  }
  if (method === "POST" && path === "/api/approve") {
    const { approvalId, orderId = null, refund } = b
    if (typeof approvalId !== "string" || (orderId !== null && typeof orderId !== "string")) return [400, { error: "approvalId (string), orderId (string|null)" }]
    return toDay({ type: "approve", approvalId, orderId, refund: refund === true }) ? [200, { ok: true }] : [409, { error: "no day running" }]
  }
  if (method === "POST" && path === "/api/guest/new") {
    if (!running) return [409, { error: "the shop is closed: start a sale day" }]
    if (guests >= MAX_GUESTS) return [409, { error: `You already have ${MAX_GUESTS} test customers today. Click Run again for a fresh day.` }]
    const g = { chatId: `chat-guest-${guests + 1}`, name: `Guest ${guests + 1}` }
    if (!toDay({ type: "guest_new", ...g })) return [409, { error: "no day running" }]
    guests++
    return [200, g]
  }
  if (method === "POST" && path === "/api/guest") {
    if (!["msg", "pay_link", "pay_qr", "pay_exact", "underpay", "pay_rest", "fake_shot", "refund"].includes(b.action)) return [400, { error: "unknown action" }]
    if (!isGuestChat(b.chatId) || Number(b.chatId.split("-").at(-1)) > guests) return [400, { error: "unknown test chat: click Try as a customer" }]
    if (b.action === "msg" && (typeof b.text !== "string" || (b.photo !== undefined && typeof b.photo !== "string"))) return [400, { error: "text required" }]
    if (b.action === "msg") {
      b.text = b.text.trim().slice(0, 1000)
      if (!b.text && !b.photo) return [400, { error: "Type a message first." }]
    }
    if (!running && !(b.action === "pay_link" || b.action === "pay_qr")) return [409, { error: "The shop is closed for tonight. Open orders can still be paid by link." }]
    return toDay({ type: "guest", ...b }) ? [200, { ok: true }] : [409, { error: "no day running" }]
  }
  if (method === "POST" && path === "/api/owner") {
    const { chatId, text } = b
    if (typeof chatId !== "string" || typeof text !== "string" || !text.trim()) return [400, { error: "chatId and text required" }]
    if (!hasChat(chatId)) return [400, { error: "unknown chat" }]
    broadcast({ kind: "owner.msg", t: now, chatId, text: text.trim().slice(0, 1000) })
    toDay({ type: "owner_reply", chatId, text: text.trim().slice(0, 1000) })
    return [200, { ok: true }]
  }
  if (method === "POST" && path === "/api/pause") {
    if (typeof b.paused !== "boolean") return [400, { error: "paused must be true or false" }]
    return running && toDay({ type: "pause", paused: b.paused }) ? [200, { ok: true }] : [409, { error: "no live running" }]
  }
  if (method === "POST" && path === "/api/speed") {
    if (!(b.speed in TIME_SCALES)) return [400, { error: "speed must be normal|fast" }]
    return running && toDay({ type: "speed", speed: b.speed }) ? [200, { ok: true }] : [409, { error: "no day running" }]
  }
  if (method === "POST" && path === "/api/owner/handled") {
    if (typeof b.chatId !== "string" || !hasChat(b.chatId)) return [400, { error: "unknown chat" }]
    broadcast({ kind: "owner.handled", t: now, chatId: b.chatId })
    toDay({ type: "owner_handled", chatId: b.chatId })
    return [200, { ok: true }]
  }
  if (method === "GET" && path === "/api/market") {
    const id = q.get("id") ?? "in"
    if (id !== "in" && id !== "rs") return [400, { error: "id must be in|rs" }]
    const { market: m } = loadMarket(id)
    return [200, { id: m.id, shop: m.shop, staff: m.staff, checks: m.checks }]
  }
  if (method === "GET" && path === "/api/summary") {
    if (!toDay({ type: "report" })) return lastSummary ? [200, lastSummary] : [404, { error: "no sale day yet: POST /api/start" }]
    const e = await Promise.race([new Promise<UiEvent>((r) => pendingReports.push(r)), new Promise<undefined>((r) => setTimeout(r, 3000))])
    return e ? [200, e] : [504, { error: "day worker did not answer" }]
  }
  return [404, { error: "not found" }]
}

/** Checkout tab → desk tab. No desk tab open = nobody answers. */
function remote(method: string, path: string, body: unknown): Promise<Res> {
  const id = Math.random().toString(36).slice(2)
  return new Promise((resolve) => {
    const done = (r: Res) => { chan.removeEventListener("message", onMsg); clearTimeout(timer); resolve(r) }
    const onMsg = ({ data }: MessageEvent) => { if (data?.re === id) done(data.res) }
    const timer = setTimeout(() => done([503, { error: "The Money Desk tab is closed. Open the desk, start a live, then use the Pay button in a chat." }]), 3000)
    chan.addEventListener("message", onMsg)
    chan.postMessage({ id, method, path, body })
  })
}
if (!PAY_PAGE) chan.onmessage = async ({ data }) => {
  if (!data?.id || data.re) return
  chan.postMessage({ re: data.id, res: await handle(data.method, data.path, new URLSearchParams(), data.body ?? {}) })
}

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init)
  const method = (init?.method ?? "GET").toUpperCase()
  let body: any = {}
  try { body = init?.body ? JSON.parse(String(init.body)) : {} } catch { return Response.json({ error: "bad json" }, { status: 400 }) }
  const [status, json] = PAY_PAGE ? await remote(method, url.pathname, body) : await handle(method, url.pathname, url.searchParams, body).catch((e): Res => [400, { error: String(e) }])
  return Response.json(json, { status })
}

/** Just enough EventSource for app.js: onmessage, replay of this day's history, then live events. */
class FakeEventSource extends EventTarget {
  onmessage: ((m: MessageEvent) => void) | null = null
  readyState = 1
  constructor(_url: string) {
    super()
    setTimeout(() => { for (const e of history) this.emit(e); clients.add(this) }) // after the caller sets onmessage
  }
  emit(e: UiEvent): void {
    const m = new MessageEvent("message", { data: JSON.stringify(e) })
    this.onmessage?.(m)
    this.dispatchEvent(m)
  }
  close(): void { this.readyState = 2; clients.delete(this) }
}
;(window as any).EventSource = FakeEventSource
