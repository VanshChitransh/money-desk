// npm run demo — one evening after the lives (Round 2), mock LLM, no API key. MARKET=in (default) | rs.
// Wiring order matters: Lanes joins first so it sees every event; agents + named staff before the world starts emitting.
import { pathToFileURL } from "node:url"
import { createHuman, SituationSpecification, type Participant, type SituationContext } from "@mozaik-ai/core"
import "dotenv/config"
import { ACCOUNTS, EVENTS, type EventPayloads, type Market, type MarketId } from "./contracts.ts"
import { loadMarket, marketId } from "./market.ts"
import "./inference/scripts/index.ts" // registers every mock-* script
import { ScriptedRunner } from "./inference/scripted-runner.ts"
import { Notebook } from "./notebook/notebook.ts"
import { initializeRuntime, join, loops, resolveRuntime } from "./runtime.ts"
import { lanes, note } from "./output/lanes.ts"
import { buildReport, writeReport } from "./output/report.ts"
import { matcher } from "./agents/matcher/index.ts"
import { books, whenReconciled } from "./agents/books/index.ts"
import { shipGate } from "./guards/ship-gate.ts"
import { screenshotReader } from "./agents/screenshot-reader/index.ts"
import { conciergeMode, conciergesIdle, makeConcierge } from "./agents/concierge/index.ts"
import { stockAgent } from "./agents/stock/index.ts"
import { deliveryAgent } from "./agents/delivery/index.ts"
import { careAgent } from "./agents/care/index.ts"
import { owner } from "./world/owner.ts"
import { clock, pendingWorldTimers, startClock } from "./world/clock.ts"
import { startPlayer, type PlayerOpts } from "./world/player.ts"
import type { Scenario } from "./world/script-types.ts"

// Terminal pace: the ≈200 s virtual evening in ≈ 45 s real (simulated LLM latency 400 ms per call).
process.env.TIME_SCALE ??= "0.2"
process.env.LATENCY_MS ??= "400"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const spec = (f: (c: SituationContext) => boolean) => new (class extends SituationSpecification { isSatisfiedBy = f })()

/** Every loop ends with model.answer → one less in flight. */
const loopWatcher = createHuman({
  name: "LoopWatcher",
  capabilities: [],
  handlers: [{ specification: spec(({ event }) => event.type === "model.answer"), processor: { apply: () => void (loops.inFlight = Math.max(0, loops.inFlight - 1)) } }],
})

/** Staff events with full payloads (the EventLog keeps only ids) — the story check reads facts and handoffs from here. */
export const staffLog: { type: string; seq: number; payload: any }[] = []
const staffRecorder = createHuman({
  name: "Staff recorder",
  capabilities: [],
  handlers: [{
    specification: spec(({ event }) => event.type.startsWith("staff.") || event.type === EVENTS.chatReply),
    processor: { apply: ({ event }) => void staffLog.push({ type: event.type, seq: resolveRuntime().state.log.all().length, payload: event.payload }) },
  }],
})

/** Close the day only when nothing is left to happen (or after a cap, so a stalled loop can't hang the run). */
async function deskIdle(capMs = 30_000): Promise<void> {
  const t0 = Date.now()
  let calm = 0
  while (Date.now() - t0 < capMs) {
    calm = loops.inFlight === 0 && conciergesIdle() && pendingWorldTimers() === 0 ? calm + 1 : 0
    if (calm >= 3) return // stable for 3 polls: no handler is about to start something
    await sleep(50)
  }
  note("Clock", `WARNING desk not idle after ${capMs / 1000}s (loops ${loops.inFlight}, timers ${pendingWorldTimers()}); closing anyway`)
}

export const loadScenario = async (id: MarketId): Promise<{ scenario: Scenario; bankPayerName: Record<string, string> }> => {
  const m = await import(`./world/scenarios/${id}.ts`)
  return { scenario: m.default, bankPayerName: m.bankPayerName ?? {} }
}

/** Soft wording: what the customer reads when something is handed to the owner never accuses them. */
const HARSH = /\b(fake|fraud|scam|lying|liar|forged|cheat)/i

/**
 * Story + invariant checks on the final Notebook, driven by the scenario's story tags (W0 MONEY_STORIES) plus the
 * Round-2 staff stories. Empty list = every story happened.
 */
export function check(nb: Notebook, scenario: Scenario, bankPayerName: Record<string, string> = {}, market: Market = loadMarket(scenario.market).market): string[] {
  const bad: string[] = []
  const log = nb.log.all()
  const order = (chat: string) => nb.orders.byChat(chat).at(-1)
  const status = (chat: string) => order(chat)?.status
  const shipped = (chat: string) => nb.shipments.has(order(chat)?.orderId ?? "")
  const expect = (cond: boolean, msg: string) => void (cond || bad.push(msg))
  const has = (action: string, chat: string) => log.some((e) => e.action === action && e.refs.chatId === chat)
  const ownerClicked = (paymentId?: string) => log.some((e) => e.action === "owner.clicked" && e.refs.paymentId === paymentId)

  const tasks = (chat: string) => staffLog.filter((e) => e.type === EVENTS.staffTask && e.payload.chatId === chat)

  // ── Invariants ──
  const total = Object.values(ACCOUNTS).reduce((n, a) => n + nb.ledger.accountBalance(a).minor, 0)
  expect(total === 0, `ledger out of balance by ${total}`)
  const feed = nb.payments.all().reduce((n, p) => n + p.amount.minor, 0)
  const refunds = nb.ledger.entries().filter((e) => e.credit === ACCOUNTS.bank && !e.paymentId).reduce((n, e) => n + e.amount.minor, 0)
  expect(nb.ledger.accountBalance(ACCOUNTS.bank).minor === feed - refunds, `bank ${nb.ledger.accountBalance(ACCOUNTS.bank).minor} ≠ feed ${feed} − refunds ${refunds}`)
  const byPay = new Map<string, number>()
  for (const m of nb.matches.all()) byPay.set(m.paymentId, (byPay.get(m.paymentId) ?? 0) + 1)
  expect([...byPay.values()].every((n) => n === 1), "a payment matched twice")
  for (const o of nb.orders.all()) expect(nb.matchedTo(o.orderId) <= o.due.minor, `${o.orderId} overpaid: ${nb.matchedTo(o.orderId)} matched > due ${o.due.minor}`)
  expect(!log.some((e) => e.action === EVENTS.claimUnverified && !scenario.customers.some((c) => c.id === e.refs.chatId && c.story === "fake_screenshot") && !/^chat-guest-/.test(e.refs.chatId ?? "")), "an honest screenshot was flagged unverified")
  expect(log.some((e) => e.action === "books.reconciled"), "no reconcile")

  // ── Money stories (W0 MONEY_STORIES), one chat each ──
  for (const c of scenario.customers) {
    const who = `${c.name} (${c.story})`
    switch (c.story) {
      case "link_payer": case "qr_payer":
        expect(status(c.id) === "shipped", `${who}: ${status(c.id)}, expected shipped`)
        break
      case "fake_screenshot":
        expect(has(EVENTS.claimUnverified, c.id), `${who}: no claim.unverified`)
        expect(!["paid", "shipped"].includes(status(c.id) ?? ""), `${who}: got paid/shipped on a screenshot`)
        break
      case "underpay_topup":
        expect(has(EVENTS.amountMismatch, c.id), `${who}: no amount.mismatch`)
        expect(status(c.id) === "shipped", `${who}: ${status(c.id)}, expected shipped after top-up`)
        break
      case "split_payment": {
        const o = order(c.id)
        expect(!!o && nb.matches.byOrder(o.orderId).length >= 2 && status(c.id) === "shipped", `${who}: two payments not both booked + shipped`)
        expect(log.some((e) => e.action === EVENTS.guardVetoed && e.refs.chatId === c.id && e.actor.startsWith("Concierge")), `${who}: Fact check never blocked the wrong amount`)
        break
      }
      case "unreferenced_transfer": {
        const payer = bankPayerName[c.id] ?? c.name
        const p = nb.payments.all().find((x) => x.payerName === payer)
        const acted = ownerClicked(p?.paymentId)
        expect(!!p && log.some((e) => e.action === EVENTS.matchNeedsHuman && e.refs.paymentId === p.paymentId), `${who}: transfer without order code never handed to the owner`)
        expect(acted || !nb.matches.byPayment(p?.paymentId ?? "") , `${who}: matched without an owner action`)
        expect(acted || !shipped(c.id), `${who}: shipped on held money`)
        break
      }
      case "refund_before_ship":
        expect(status(c.id) === "refund_held" && !shipped(c.id), `${who}: ${status(c.id)}, expected refund_held + not shipped`)
        break
      case "refund_after_ship":
        expect(shipped(c.id) && log.some((e) => e.action === EVENTS.refundRequested && e.refs.chatId === c.id), `${who}: no return asked after shipping`)
        expect(staffLog.some((e) => e.type === EVENTS.staffTask && e.payload.chatId === c.id && e.payload.status === "handoff" && e.payload.toStaffId === "owner"), `${who}: return not handed to the owner`)
        break
      case "paid_twice": {
        const o = order(c.id)
        const extra = o && nb.payments.all().find((p) => p.ref === o.orderId && !nb.matches.byPayment(p.paymentId))
        expect(status(c.id) === "shipped", `${who}: ${status(c.id)}, expected shipped on the first payment`)
        expect(!!extra && log.some((e) => e.action === EVENTS.matchNeedsHuman && e.refs.paymentId === extra.paymentId), `${who}: second payment not held for the owner`)
        break
      }
      case "tax_invoice":
        expect(tasks(c.id).some((e) => e.payload.role === "accounts" && /^Tax invoice/.test(e.payload.task)), `${who}: accounts never made the invoice`)
        expect(staffLog.some((e) => e.type === EVENTS.chatReply && e.payload.chatId === c.id && e.payload.text.includes(market.tax.name)), `${who}: invoice reply has no ${market.tax.name} split`)
        break
      case "exchange_size":
        expect(shipped(c.id) && tasks(c.id).some((e) => e.payload.role === "care" && e.payload.status === "handoff" && e.payload.toStaffId === "owner"), `${who}: exchange not handed to the owner after delivery`)
        expect(staffLog.filter((e) => e.type === EVENTS.staffRequest && e.payload.chatId === c.id && e.payload.toRole === "stock").length >= 2, `${who}: stock never checked the other size`)
        break
      case "wholesale":
        expect(tasks(c.id).some((e) => e.payload.role === "frontDesk" && e.payload.status === "handoff" && e.payload.toStaffId === "owner"), `${who}: bulk ask not handed to the owner`)
        expect(!order(c.id), `${who}: bot booked a bulk order itself`)
        break
    }
  }

  // ── Round-2 staff stories ──
  const sources = (staffId: string) => staffLog.filter((e) => e.type === EVENTS.staffAnswer && e.payload.staffId === staffId).flatMap((e) => (e.payload as EventPayloads["staff.answer"]).facts.map((f) => f.source))
  const roleId = (role: string) => market.staff.find((s) => s.role === role)?.id ?? role
  // Fan-out: two questions to different roles out at the same time, both still open when the other was asked (parallel).
  const reqs = staffLog.filter((e) => e.type === EVENTS.staffRequest)
  const answeredAt = new Map(staffLog.filter((e) => e.type === EVENTS.staffAnswer).map((e) => [e.payload.requestId, e.seq]))
  const parallel = reqs.some((a) => reqs.some((b) => a !== b && a.payload.chatId === b.payload.chatId && a.payload.toRole !== b.payload.toRole && b.seq >= a.seq && (answeredAt.get(a.payload.requestId) ?? Infinity) > b.seq && answeredAt.has(a.payload.requestId) && answeredAt.has(b.payload.requestId)))
  expect(parallel, "fan-out: front desk never asked two staff in parallel")
  expect(sources(roleId("stock")).some((s) => /check_stock|catalog\./.test(s)), "stock never answered from inventory (check_stock)")
  expect(sources(roleId("delivery")).includes("check_delivery"), "delivery never answered from the delivery zones (check_delivery)")
  // Accounts visibly books every dispatched sale (net + tax) in that chat; every role works in at least one chat.
  for (const o of nb.orders.all()) if (nb.shipments.has(o.orderId))
    expect(tasks(o.chatId).some((e) => e.payload.role === "accounts" && e.payload.task === `Invoice ${o.orderId}` && e.payload.summary.includes(market.tax.name)), `${o.orderId}: accounts never booked the sale + ${market.tax.name}`)
  const working = new Set(staffLog.filter((e) => e.type === EVENTS.staffTask).map((e) => e.payload.role))
  const idle = market.staff.map((s) => s.role).filter((r) => !working.has(r))
  expect(idle.length === 0, `roles with no task in any chat: ${idle.join(", ")}`)
  const handoffs = staffLog.filter((e) => e.type === EVENTS.staffTask && e.payload.status === "handoff" && e.payload.toStaffId === "owner")
  expect(handoffs.length > 0, "nothing was handed to the owner")
  const handedChats = new Set(handoffs.map((e) => e.payload.chatId))
  const harsh = staffLog.filter((e) => e.type === EVENTS.chatReply && handedChats.has(e.payload.chatId) && HARSH.test(e.payload.text))
  expect(harsh.length === 0, `harsh wording to a customer after a handoff: "${harsh[0]?.payload.text}"`)
  return bad
}

export type ScenarioResult = { ms: number; problems: string[] }

/**
 * One evening. concurrent=false → front-desk loops run one at a time across all chats (bench baseline).
 * UI (src/ui/day.ts) passes extra participants (bridge) + player options (pace, typing); demo/tests pass nothing.
 */
export async function runScenario({ concurrent = true, dayMs = 60_000, participants = [], player = {}, market: id = marketId() }: { concurrent?: boolean; dayMs?: number; participants?: Participant[]; player?: PlayerOpts; market?: MarketId } = {}): Promise<ScenarioResult & { scenario: Scenario }> {
  const t0 = performance.now()
  conciergeMode.serial = !concurrent
  staffLog.length = 0
  const { market } = loadMarket(id)
  const { scenario, bankPayerName } = await loadScenario(id)
  const nb = new Notebook({ currency: market.currency, now: clock.now })
  initializeRuntime({ state: nb, inferenceRunnerConfig: { runner: new ScriptedRunner() } })

  join(lanes)
  for (const p of participants) join(p) // right after Lanes: the UI bridge must see each event before the reactions it causes
  join(loopWatcher)
  join(staffRecorder)
  for (const p of [matcher, books, shipGate, screenshotReader, stockAgent, deliveryAgent, careAgent, owner]) join(p)
  for (const c of scenario.customers) join(makeConcierge(c.id))

  // The day closes after dayMs AND once every customer's story has played out AND the desk is idle.
  const played = startPlayer(scenario, market, { bankPayerName, ...player })
  const day = startClock(dayMs, async () => { await played; await deskIdle() })
  await day
  // unref: this cap must not keep the process (or the test runner) alive once Books has answered.
  const rec = await Promise.race([whenReconciled(), new Promise<undefined>((r) => void setTimeout(() => r(undefined), 35_000).unref())])
  if (!rec) note("Books", "WARNING reconcile notes timed out")
  await deskIdle(5_000) // Books' note-writing loop

  const { mdPath } = await writeReport(nb)
  const r = buildReport(resolveRuntime().state)
  console.log(`\n── End of evening · ${market.shop.name} (${market.currency}) ── report: ${mdPath}`)
  for (const l of r.lines) console.log(`  ${l.label.padEnd(36)} ${l.value}`)
  for (const g of rec?.gaps ?? []) console.log(`  gap ${g.id} ${g.kind}: ${g.sentence ?? "(no note)"}`)
  const problems = check(nb, scenario, bankPayerName, market)
  const ms = performance.now() - t0
  const stories = scenario.customers.filter((c) => c.story).map((c) => c.story).join(", ")
  console.log(problems.length ? `\nSTORY CHECK FAILED:\n  - ${problems.join("\n  - ")}` : `\nSTORY CHECK OK (${market.id}): money stories [${stories}] + fan-out in parallel, stock from inventory, delivery from zones, soft handoffs to the owner; ledger balanced.`)
  console.log(`scenario wall time: ${(ms / 1000).toFixed(2)} s (${concurrent ? "concurrent" : "sequential"}, TIME_SCALE ${process.env.TIME_SCALE}, LATENCY_MS ${process.env.LATENCY_MS ?? 800})`)
  return { ms, problems, scenario }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Watchdog: whatever stalls, the process ends (non-zero).
  setTimeout(() => {
    console.error("WATCHDOG: scenario did not finish in 300 s")
    process.exit(2)
  }, 300_000).unref()
  const { problems } = await runScenario({ concurrent: process.env.SEQUENTIAL !== "1" })
  process.exit(problems.length ? 1 : 0)
}
