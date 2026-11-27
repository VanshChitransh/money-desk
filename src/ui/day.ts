// One sale day for the UI, in a child process forked by src/ui/server.ts (fresh module singletons per run).
// Runs the SAME runScenario as `npm run demo`, plus: a bridge participant that forwards every domain event / lane line
// to the server over IPC, a Concierge per "Try as a customer" guest chat, and the Owner in manual (click) mode.
import { createHuman, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import { check, loadScenario, runScenario } from "../main.ts"
import { EVENTS, type EventPayloads, type EventType, type Money } from "../contracts.ts"
import { loadConfig } from "../config.ts"
import { emit } from "../emit.ts"
import { format, money, sub } from "../money.ts"
import { join, resolveRuntime } from "../runtime.ts"
import { note, noteTaps } from "../output/lanes.ts"
import { buildReport } from "../output/report.ts"
import { lastReconcile, refundHeld } from "../agents/books/index.ts"
import { makeConcierge } from "../agents/concierge/index.ts"
import { ownerDesk } from "../world/owner.ts"
import { customerDesk } from "../world/player.ts"
import { pay } from "../world/bank-feed.ts"
import { clock, isPaused, pauseClock, resumeClock, setTimeScale } from "../world/clock.ts"
import { owner } from "../world/owner.ts"
import { deliveryItems } from "../agents/staff.ts"
import { loadMarket, marketId } from "../market.ts"
import { TIME_SCALES, UI_DAY_MS, type AgentRole, type PayMethod, type Speed, type ToDay, type UiEvent } from "./contract.ts"

const { config, catalog } = loadConfig()
const { market } = loadMarket(marketId())
const { scenario, bankPayerName } = await loadScenario(market.id)
const nb = () => resolveRuntime().state
const send = (e: UiEvent) => process.send?.(e)
const now = () => clock.now()
const show = (m: Money) => ({ ...m, display: format(m, config.locale) })
/** Deep-copy a payload, adding `display` to every Money. */
const withDisplay = (x: any): any =>
  Array.isArray(x) ? x.map(withDisplay)
  : x && typeof x === "object" ? ("minor" in x && "currency" in x ? show(x) : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, withDisplay(v)])))
  : x

let lastState = ""
function sendState(): void {
  const n = nb()
  const orders = n.orders.all().map((o) => ({
    orderId: o.orderId, chatId: o.chatId, status: o.status, due: show(o.due), received: show(n.ledger.balanceOf(o.orderId)), shipped: n.shipments.has(o.orderId),
    left: show(money(Math.max(0, o.due.minor - n.ledger.balanceOf(o.orderId).minor), o.due.currency)),
  }))
  const approvals = n.approvals.pending().map((a) => {
    const p = n.payments.get(a.paymentId)
    const twice = a.reason.startsWith("overpaid") ? n.orders.get(a.candidates[0]?.orderId ?? "") : undefined
    return {
      id: a.id, paymentId: a.paymentId, reason: a.reason,
      payment: p && { amount: show(p.amount), ref: p.ref, payerName: p.payerName },
      candidates: n.approvals.liveCandidates(a).map((c) => ({ ...c, chatId: n.orders.get(c.orderId)?.chatId })), // live: drops orders since paid/shipped/refunded
      paidTwice: twice && { orderId: twice.orderId, chatId: twice.chatId, due: show(twice.due) },
    }
  })
  const key = JSON.stringify([orders, approvals])
  if (key === lastState) return
  lastState = key
  send({ kind: "state", t: now(), orders, approvals })
}

function summary(final: boolean, problems: string[] = []): UiEvent {
  const r = buildReport(nb())
  const gaps = (lastReconcile()?.gaps ?? []).map((g) => ({ id: g.id, kind: g.kind, amount: format(g.amount, config.locale), sentence: g.sentence }))
  return { kind: "summary", t: now(), final, lines: r.lines, reconciled: r.reconciled, gaps, problems }
}

const DOMAIN = new Set<string>(Object.values(EVENTS))
const on = (match: (type: string) => boolean, apply: (ctx: SituationContext) => void) =>
  ({ specification: new (class extends SituationSpecification { isSatisfiedBy = ({ event }: SituationContext) => match(event.type) })(), processor: { apply } })

/** Measured loop spans: every runLoop publishes message_received.started first and model.answer last, both with payload.loopId. */
const LOOP = { "message_received.started": "start", "model.answer": "end" } as const
function loopEvent({ event }: SituationContext): void {
  const agent = nb().getParticipant(event.producerId)?.getManifest().name ?? event.producerId
  const chatId = /^Concierge (.+)$/.exec(agent)?.[1]
  // Specialists are named "<Name> (<roleLabel>)" (W2); every agent maps to the staff member who owns its kind.
  const specialist = market.staff.find((s) => agent === `${s.name} (${s.roleLabel})`)
  const role: AgentRole = chatId ? "concierge" : agent === "Matcher" ? "matcher" : agent === "Books" ? "books" : agent === "Screenshot reader" ? "screenshot" : specialist && (specialist.role === "stock" || specialist.role === "delivery" || specialist.role === "care") ? specialist.role : "other"
  const staffId = specialist?.id ?? market.staff.find((s) => s.agentKinds.includes(role as never))?.id
  send({ kind: "loop", t: now(), phase: LOOP[event.type as keyof typeof LOOP], loopId: String((event.payload as any)?.loopId ?? event.producerId), agent, role, ...(chatId && { chatId }), ...(staffId && { staffId }) })
}

/** CAS losers live only in the EventLog: forward new ones (by seq) as "race" events. */
let logSeq = 0
function sendRaces(): void {
  const all = nb().log.all()
  for (const e of all.slice(logSeq))
    if (e.action === "matches.commit_rejected" || e.action === "owner.resolve_failed")
      send({ kind: "race", t: now(), action: e.action, paymentId: e.refs.paymentId, detail: e.detail })
  logSeq = all.length
}
const bridge = createHuman({
  name: "UI bridge",
  capabilities: [],
  handlers: [
    on((t) => DOMAIN.has(t), ({ event }) => {
      const actor = nb().getParticipant(event.producerId)?.getManifest().name ?? event.producerId
      send({ kind: "domain", t: now(), type: event.type as EventType, actor, payload: withDisplay(event.payload) })
      sendState()
      sendRaces()
    }),
    on((t) => t in LOOP, loopEvent),
  ],
})

// ───────── Guest ("Play as a customer"): same world path as the scripted customers. ─────────
// Each guest = its own chat, Concierge, orders and payer name, so actions in one never touch another.
const guests = new Map<string, string>() // chatId → "Guest N"
function newGuest({ chatId, name }: Extract<ToDay, { type: "guest_new" }>): void {
  if (guests.has(chatId)) return
  join(makeConcierge(chatId))
  guests.set(chatId, name)
  send({ kind: "guest.created", t: now(), chatId, name })
}
function guest(msg: Extract<ToDay, { type: "guest" }>): void {
  const { chatId } = msg
  const payer = guests.get(chatId)
  if (!payer) return void send({ kind: "error", t: now(), message: "This test chat is closed. Click Try as a customer to open a new one." })
  const order = nb().orders.byChat(chatId).at(-1)
  const remaining = order ? sub(order.due, nb().ledger.balanceOf(order.orderId)) : undefined
  const fail = (message: string) => void send({ kind: "error", t: now(), message })
  if (msg.action === "msg") {
    const photo = catalog.items.some((i) => i.sku === msg.photo) ? msg.photo : undefined
    const text = String(msg.text).slice(0, 200)
    // live: the guest's photo is a screenshot of the live (W0 PhotoAttachment).
    const live = msg.live === true
    return emit(EVENTS.chatMessage, customerDesk.getId(), { chatId, text, from: "You (guest)", ...(photo && { photo, kind: "photo" as const, attachment: { type: "photo" as const, sku: photo, caption: text, source: live ? "live_screenshot" as const : "photo" as const } }) })
  }
  if (!order || !remaining) return fail("Order an item first.")
  if (msg.action === "fake_shot") {
    // A screenshot of a transfer that never happened: right amount, a code the bank feed has never seen.
    const ref = market.id === "in" ? `UTR ${Math.floor(100_000_000_000 + Math.random() * 899_999_999_999)}` : `RF ${Math.floor(10 + Math.random() * 89)} ${Math.floor(1000 + Math.random() * 8999)} ${Math.floor(1000 + Math.random() * 8999)}`
    return emit(EVENTS.screenshotSent, customerDesk.getId(), { chatId, image: { amount: order.due, ref, time: "now" } })
  }
  if (msg.action === "refund") {
    emit(EVENTS.chatMessage, customerDesk.getId(), { chatId, text: "Changed my mind, I want a refund please.", from: "You (guest)" })
    return emit(EVENTS.refundRequested, customerDesk.getId(), { orderId: order.orderId, chatId }, "guest changed mind")
  }
  if (remaining.minor <= 0) return fail(`Order ${order.orderId} is already paid in full.`)
  const cut = Math.max(100, Math.round(remaining.minor / 10 / 100) * 100) // underpay by ~10%, whole dinars
  const amount = msg.action === "underpay" ? money(Math.max(100, remaining.minor - cut), remaining.currency) : remaining
  // Link / QR: the order code travels inside the payment. Underpay = a bank transfer where the guest typed the code + a short amount.
  const method = msg.action === "pay_link" ? "link" : msg.action === "pay_qr" ? "ips_qr" : "bank_transfer"
  pay({ at: now(), payerName: payer, ref: order.orderId, amount, method })
  if (closed) lateRefresh()
}

/** Checkout page: pays what is still owed on any open order (guest or scripted chat) via the link → order code rides along. */
function payOrder(orderId: string, method: PayMethod): void {
  const o = nb().orders.get(orderId)
  if (!o) return void send({ kind: "error", t: now(), message: `There is no order ${orderId}.` })
  const left = sub(o.due, nb().ledger.balanceOf(orderId))
  if (left.minor <= 0 || o.status === "refund_held") return void send({ kind: "error", t: now(), message: `Order ${orderId} has nothing left to pay.` })
  const payer = guests.get(o.chatId) ?? bankPayerName[o.chatId] ?? scenario.customers.find((c) => c.id === o.chatId)?.name ?? "Customer"
  pay({ at: now(), payerName: payer, ref: orderId, amount: left, method })
  if (closed) lateRefresh()
}
/** After close no clock tick runs: push state + the final books ourselves once the late payment settles. */
const lateRefresh = () => setTimeout(() => { sendState(); sendRaces(); send(summary(true, check(nb(), scenario, bankPayerName, market))) }, 1500)

process.on("message", (m: ToDay) => {
  try {
    if (m.type === "approve") {
      const a = nb().approvals.get(m.approvalId)
      // Refund = the owner sets the money aside (reject) AND Books sends it back through the ledger. Never automatic.
      const r: boolean | string = m.refund && m.orderId ? "A refund sends the money back; it can't also go to an order." : ownerDesk.decide(m.approvalId, m.orderId)
      // After the owner loop's reject has settled (its note first, then ours replaces it in the UI's decisions).
      if (r === true && m.refund && a) setTimeout(() => {
        const why = refundHeld(a.paymentId, "Owner")
        if (why) send({ kind: "error", t: now(), message: `Refund not booked: ${why}. The money stays aside.` })
        else { note("Owner", `${m.approvalId} refunded ${a.paymentId}: owner clicked Refund in the UI`); sendState() }
      }, 0)
      if (r !== true) send({ kind: "error", t: now(), message: typeof r === "string" ? r : `${m.approvalId} is not waiting for a decision (already decided?)` })
      // After close no event may follow a reject: push the new state + books ourselves (late approval re-books via Books).
      else if (closed) lateRefresh()
    } else if (m.type === "guest") guest(m)
    else if (m.type === "guest_new") newGuest(m)
    else if (m.type === "pay_order") payOrder(m.orderId, m.method === "ips_qr" ? "ips_qr" : "link")
    else if (m.type === "speed") { setTimeScale(TIME_SCALES[m.speed]); send({ kind: "speed", t: now(), speed: m.speed, timeScale: TIME_SCALES[m.speed] }) }
    // The owner replied / marked the chat handled: the front desk thanks the customer once and stops handoff lines (FX-A).
    else if (m.type === "owner_handled") emit("owner.handled" as EventType, owner.getId(), { chatId: m.chatId } as unknown as EventPayloads[EventType])
    else if (m.type === "pause") {
      if (m.paused) { pauseClock(); clearTimeout(watchdog) } else resumeClock() // ponytail: watchdog off once paused (a stopped live may sit for long)
      send({ kind: "paused", t: now(), paused: isPaused() })
    }
    else if (m.type === "owner_reply") emit("owner.replied" as EventType, owner.getId(), { chatId: m.chatId, text: m.text } as unknown as EventPayloads[EventType])
    else if (m.type === "report") send(closed ? summary(true, check(nb(), scenario, bankPayerName, market)) : summary(false))
  } catch (e) {
    send({ kind: "error", t: now(), message: String(e) })
  }
})
process.on("disconnect", () => process.exit(0)) // server gone → stop
const watchdog = setTimeout(() => {
  send({ kind: "error", t: now(), message: "WATCHDOG: day did not finish in 15 min" })
  process.exit(2)
}, 900_000).unref()
let closed = false

const speed = (process.env.UI_SPEED ?? "normal") as Speed
ownerDesk.manual = true
noteTaps.push((agent, text) => send({ kind: "lane", t: now(), agent, text }))
send({
  kind: "day.started", t: 0, speed, timeScale: Number(process.env.TIME_SCALE), dayMs: UI_DAY_MS, 
  business: `${market.shop.name} · ${market.shop.tagline}`, currency: config.currency, paymentMethod: config.paymentMethod, taxName: config.tax.name, payLinkBase: market.shop.payLinkBase,
  chats: scenario.customers.map((c) => ({ chatId: c.id, name: c.name })), // full names in the UI
  // + courier fee lines (DELIVERY-<zone>, category "delivery") so order cards / checkout show "Delivery (Pune zone)" not the sku.
  catalog: [...catalog.items, ...deliveryItems].map((i) => ({ ...i, price: format(money(i.priceMinor, config.currency), config.locale) })),
  market: marketView(),
})
/** MarketView (W0) for the Team panel / intro. Same MARKET as the engine (config.ts reads market.ts). */
function marketView() {
  const { market: m, catalog: c } = loadMarket(market.id)
  return { id: m.id, shop: m.shop, staff: m.staff, checks: m.checks, products: c.items.map((p) => ({ ...p, price: format(money(p.priceMinor, m.currency), m.locale) })) }
}
const tick = setInterval(() => {
  send({ kind: "tick", t: now() })
  try { sendState(); sendRaces() } catch {} // before the runtime exists
}, 500)

// The scenario player says when a customer starts typing (it then waits a typing delay before the message lands).
const typing = (chatId: string) => send({ kind: "typing", t: now(), chatId })
const { problems, ms } = await runScenario({ dayMs: UI_DAY_MS, participants: [bridge], player: { typing }, market: market.id })
clearInterval(tick)
sendState()
sendRaces()
send(summary(true, problems))
send({ kind: "day.ended", t: now(), problems, ms })
clearTimeout(watchdog)
closed = true
// Stay alive after close: pending approvals remain clickable (uncertain money waits for the owner). Exits on disconnect / Run again.
