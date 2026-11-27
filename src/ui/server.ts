// npm run ui — owner's WhatsApp-style view of the sale day. node:http only, no deps.
// GET /            static ui/ (index.html, app.js, style.css)
// GET /events      SSE: replays this day's UiEvents, then streams live ones (src/ui/contract.ts)
// POST /api/start  {speed, market?, restart?}   GET /api/market?id=in|rs → roster → forks src/ui/day.ts (a fresh process = a clean shop on "Run again")
// POST /api/approve {approvalId, orderId|null}   POST /api/guest/new → {chatId, name}   POST /api/guest {chatId, action, text?, photo?}   POST /api/owner {chatId, text} (owner replies in a handed-off chat)   GET /api/summary
// GET /pay/:id  simulated checkout page (ui/pay.html)   GET /api/order/:id → PayOrder   POST /api/pay-link {orderId, method?} → pays what's left via the link (src/ui/pay-routes.ts)
import { fork, type ChildProcess } from "node:child_process"
import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { handlePayRoutes, orderFromHistory } from "./pay-routes.ts"
import { isGuestChat, MAX_GUESTS, TIME_SCALES, type PayMethod, type Speed, type ToDay, type UiEvent } from "./contract.ts"
import { loadMarket } from "../market.ts"
import type { MarketId } from "../contracts.ts"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const STATIC = join(ROOT, "ui")
const PORT = Number(process.env.PORT ?? 3000)
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" }

let day: ChildProcess | undefined
let running = false
let history: UiEvent[] = [] // this day's events (ticks excluded) → replayed to late/refreshing tabs
let lastSummary: UiEvent | undefined
let guests = 0 // "Try as a customer" chats opened this day
let now = 0 // latest virtual t seen (ticks included) → stamps owner messages
const clients = new Set<ServerResponse>()
const pendingReports: ((e: UiEvent) => void)[] = []

function broadcast(e: UiEvent): void {
  now = Math.max(now, e.t)
  if (e.kind !== "tick") history.push(e)
  if (e.kind === "summary") {
    lastSummary = e
    for (const r of pendingReports.splice(0)) r(e)
  }
  const line = `data: ${JSON.stringify(e)}\n\n`
  for (const c of clients) c.write(line)
}

function start(speed: Speed, market: MarketId): void {
  history = []
  now = 0
  lastSummary = undefined
  guests = 0
  running = true
  day?.kill() // the previous day stays alive after close (late approvals); Run again replaces it
  const child = fork(join(ROOT, "src/ui/day.ts"), [], {
    cwd: ROOT,
    execArgv: ["--import", "tsx"],
    env: { ...process.env, TIME_SCALE: String(TIME_SCALES[speed]), UI_SPEED: speed, MARKET: market, NO_COLOR: "1" },
    stdio: ["ignore", process.env.UI_VERBOSE ? "inherit" : "ignore", "inherit", "ipc"],
  })
  day = child
  child.on("message", (e: UiEvent) => {
    if (day !== child) return
    if (e.kind === "day.ended") running = false
    if (e.kind === "day.ended") console.log(`[ui] day ended: ${e.problems.length ? `story check: ${e.problems.length} problem(s)` : "STORY CHECK OK"} (${(e.ms / 1000).toFixed(1)} s)`)
    broadcast(e)
  })
  child.on("exit", (code) => {
    if (day !== child) return
    if (running && code !== 0) broadcast({ kind: "error", t: 0, message: `day process exited with code ${code}` })
    running = false
    for (const r of pendingReports.splice(0)) r(lastSummary ?? { kind: "error", t: 0, message: "no summary" })
  })
  console.log(`[ui] sale day started (market ${market}, speed ${speed}, TIME_SCALE ${TIME_SCALES[speed]}, pid ${child.pid})`)
}

/** The day process stays alive after close, so late approvals and summaries still reach it. */
const toDay = (m: ToDay): boolean => !!(day?.connected && day.send(m))

async function body(req: IncomingMessage): Promise<any> {
  let s = ""
  for await (const chunk of req) if ((s += chunk).length > 10_000) throw new Error("body too large")
  return s ? JSON.parse(s) : {}
}
const json = (res: ServerResponse, code: number, x: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x))

/** Checkout page "Pay": any open order of this day (pay-routes already rejected unknown / paid / refund_held). */
// After close the day process stays alive (late approvals), so open orders can still be paid by link: no dead Pay button.
const payLink = (orderId: string, method: PayMethod): { ok: true } | { error: string } =>
  !day?.connected ? { error: "the shop is closed for tonight: start a new live" }
  : toDay({ type: "pay_order", orderId, method }) ? { ok: true } : { error: "no day running" }

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x")
  try {
    if (await handlePayRoutes(req, res, { getOrder: (id) => orderFromHistory(history, id), payLink })) return
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" })
      res.write(`retry: 2000\n\n`)
      for (const e of history) res.write(`data: ${JSON.stringify(e)}\n\n`)
      clients.add(res)
      req.on("close", () => clients.delete(res))
      return
    }
    if (req.method === "POST" && url.pathname === "/api/start") {
      // restart: the market toggle replaces a running day (new process, new MARKET).
      const { speed = "normal", market = "in", restart = false } = await body(req)
      if (running && !restart) return json(res, 409, { error: "a sale day is already running" })
      if (!(speed in TIME_SCALES)) return json(res, 400, { error: "speed must be normal|fast" })
      if (market !== "in" && market !== "rs") return json(res, 400, { error: "market must be in|rs" })
      start(speed, market)
      return json(res, 200, { ok: true })
    }
    if (req.method === "POST" && url.pathname === "/api/approve") {
      const { approvalId, orderId = null, refund } = await body(req)
      if (typeof approvalId !== "string" || (orderId !== null && typeof orderId !== "string")) return json(res, 400, { error: "approvalId (string), orderId (string|null)" })
      return toDay({ type: "approve", approvalId, orderId, refund: refund === true }) ? json(res, 200, { ok: true }) : json(res, 409, { error: "no day running" })
    }
    if (req.method === "POST" && url.pathname === "/api/guest/new") {
      if (!running) return json(res, 409, { error: "the shop is closed: start a sale day" })
      if (guests >= MAX_GUESTS) return json(res, 409, { error: `You already have ${MAX_GUESTS} test customers today. Click Run again for a fresh day.` })
      const n = guests + 1
      const g = { chatId: `chat-guest-${n}`, name: `Guest ${n}` }
      if (!toDay({ type: "guest_new", ...g })) return json(res, 409, { error: "no day running" })
      guests = n
      return json(res, 200, g)
    }
    if (req.method === "POST" && url.pathname === "/api/guest") {
      const b = await body(req)
      if (!["msg", "pay_link", "pay_qr", "pay_exact", "underpay", "pay_rest", "fake_shot", "refund"].includes(b.action)) return json(res, 400, { error: "unknown action" })
      if (!isGuestChat(b.chatId) || Number(b.chatId.split("-").at(-1)) > guests) return json(res, 400, { error: "unknown test chat: click Try as a customer" })
      if (b.action === "msg" && (typeof b.text !== "string" || (b.photo !== undefined && typeof b.photo !== "string"))) return json(res, 400, { error: "text required" })
      if (b.action === "msg") {
        b.text = b.text.trim().slice(0, 1000) // same cap as the owner path
        if (!b.text && !b.photo) return json(res, 400, { error: "Type a message first." })
      }
      // Closed shop: no new messages, but paying an open order (link / QR) still works.
      if (!running && !(b.action === "pay_link" || b.action === "pay_qr")) return json(res, 409, { error: "The shop is closed for tonight. Open orders can still be paid by link." })
      return toDay({ type: "guest", ...b }) ? json(res, 200, { ok: true }) : json(res, 409, { error: "no day running" })
    }
    if (req.method === "POST" && url.pathname === "/api/owner") {
      // ponytail: UI-only broadcast; scripted customers / Concierge don't read it. Route via toDay as chat.reply if they must react.
      const { chatId, text } = await body(req)
      if (typeof chatId !== "string" || typeof text !== "string" || !text.trim()) return json(res, 400, { error: "chatId and text required" })
      if (!history.some((e) => e.kind === "domain" && e.payload?.chatId === chatId)) return json(res, 400, { error: "unknown chat" })
      broadcast({ kind: "owner.msg", t: now, chatId, text: text.trim().slice(0, 1000) })
      toDay({ type: "owner_reply", chatId, text: text.trim().slice(0, 1000) }) // a person is talking: the AI goes quiet in this chat until "Mark as handled"
      return json(res, 200, { ok: true })
    }
    if (req.method === "POST" && url.pathname === "/api/pause") {
      // Stop / resume the live: no new customers or customer messages while stopped; the owner can still act.
      const { paused } = await body(req)
      if (typeof paused !== "boolean") return json(res, 400, { error: "paused must be true or false" })
      return running && toDay({ type: "pause", paused }) ? json(res, 200, { ok: true }) : json(res, 409, { error: "no live running" })
    }
    if (req.method === "POST" && url.pathname === "/api/speed") {
      const { speed } = await body(req)
      if (!(speed in TIME_SCALES)) return json(res, 400, { error: "speed must be normal|fast" })
      return running && toDay({ type: "speed", speed }) ? json(res, 200, { ok: true }) : json(res, 409, { error: "no day running" })
    }
    if (req.method === "POST" && url.pathname === "/api/owner/handled") {
      // The owner clears a chat from "Needs you" (broadcast so every tab and a refresh agree).
      const { chatId } = await body(req)
      if (typeof chatId !== "string" || !history.some((e) => e.kind === "domain" && e.payload?.chatId === chatId)) return json(res, 400, { error: "unknown chat" })
      broadcast({ kind: "owner.handled", t: now, chatId })
      toDay({ type: "owner_handled", chatId })
      return json(res, 200, { ok: true })
    }
    if (req.method === "GET" && url.pathname === "/api/market") {
      // Roster for the intro / Team panel before a day runs (no prices: those come with day.started).
      const id = url.searchParams.get("id") ?? "in"
      if (id !== "in" && id !== "rs") return json(res, 400, { error: "id must be in|rs" })
      const { market: m } = loadMarket(id)
      return json(res, 200, { id: m.id, shop: m.shop, staff: m.staff, checks: m.checks })
    }
    if (req.method === "GET" && url.pathname === "/api/summary") {
      if (!toDay({ type: "report" })) return lastSummary ? json(res, 200, lastSummary) : json(res, 404, { error: "no sale day yet: POST /api/start" })
      const e = await Promise.race([new Promise<UiEvent>((r) => pendingReports.push(r)), new Promise<undefined>((r) => setTimeout(r, 3000))])
      return e ? json(res, 200, e) : json(res, 504, { error: "day process did not answer" })
    }
    if (req.method === "GET") {
      const file = normalize(join(STATIC, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)))
      if (!file.startsWith(STATIC)) return json(res, 403, { error: "forbidden" })
      const data = await readFile(file).catch(() => undefined)
      if (!data) return json(res, 404, { error: "not found" })
      return res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(data)
    }
    json(res, 404, { error: "not found" })
  } catch (e) {
    json(res, 400, { error: String(e) })
  }
})

// SSE keep-alive through proxies.
setInterval(() => { for (const c of clients) c.write(": ping\n\n") }, 15_000).unref()
const stop = () => {
  day?.kill()
  process.exit(0)
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
server.listen(PORT, () => console.log(`Money Desk owner UI → http://localhost:${PORT}  (click "Start live")`))
