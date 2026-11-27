// W2: named staff. Fan-out overlap, last-piece race, Fact checker on stock counts / days, non-accusing owner handoff.
import { before, test } from "node:test"
import assert from "node:assert/strict"

process.env.MARKET = "in"
process.env.COUNTRY = "in"
process.env.LATENCY_MS = "40"
process.env.TIME_SCALE = "0.05"

// Dynamic imports: config is read at import time, so env must be set first.
const { createHuman } = await import("@mozaik-ai/core")
await import("../src/inference/scripts/index.ts")
const { ScriptedRunner } = await import("../src/inference/scripted-runner.ts")
const { Notebook } = await import("../src/notebook/notebook.ts")
const { initializeRuntime, join, resolveRuntime } = await import("../src/runtime.ts")
const { emit } = await import("../src/emit.ts")
const { EVENTS } = await import("../src/contracts.ts")
const { makeConcierge } = await import("../src/agents/concierge/index.ts")
const { stockAgent, Inventory, resetInventory } = await import("../src/agents/stock/index.ts")
const { deliveryAgent } = await import("../src/agents/delivery/index.ts")
const { careAgent } = await import("../src/agents/care/index.ts")
const { inventoryCatalog, market } = await import("../src/agents/staff.ts")
const { allowedCounts, recordStaffFacts, unknownCounts } = await import("../src/guards/fact-checker.ts")

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nb = () => resolveRuntime().state
const replies = (chatId: string) => nb().log.all().filter((e) => e.action === EVENTS.chatReply && e.refs.chatId === chatId).map((e) => e.detail ?? "")
async function until(cond: () => boolean, ms = 8_000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out")
    await wait(20)
  }
}

const customer = createHuman({ name: "Customer", capabilities: [], handlers: [] })
/** staff.task timeline (real ms) for the overlap check. */
const timeline: { t: number; role: string; status: string; chatId: string; toStaffId?: string; summary: string }[] = []
const watcher = createHuman({
  name: "Watcher",
  capabilities: [],
  handlers: [{
    specification: { isSatisfiedBy: ({ event }: any) => event.type === "staff.task" } as any,
    processor: { apply: ({ event }: any) => void timeline.push({ t: performance.now(), ...event.payload }) },
  }],
})
const say = (chatId: string, text: string, attachment?: any) => emit(EVENTS.chatMessage, customer.getId(), { chatId, text, from: "test", ...(attachment && { attachment }) })

const p = inventoryCatalog.items[0]!
const colour = p.colours.find((c) => c.stock > 0)!.name
const metro = market.delivery.zones.find((z) => z.feeMinor > 0)!

before(() => {
  console.log = () => {}
  initializeRuntime({ state: new Notebook({ currency: "INR" }), inferenceRunnerConfig: { runner: new ScriptedRunner() } })
  for (const x of [watcher, customer, stockAgent, deliveryAgent, careAgent]) join(x)
  for (const c of ["chat-fan", "chat-a", "chat-b", "chat-fake"]) join(makeConcierge(c))
})

test("front desk fans out stock + delivery + care in parallel and replies with their facts", async () => {
  say("chat-fan", `Is this available in ${colour}? Delivery to ${metro.cities[0]} kitne din? And can I return it if I don't like it?`, { type: "photo", sku: p.sku, caption: "from the live", source: "live_screenshot" })
  await until(() => replies("chat-fan").length > 0)
  const mine = timeline.filter((x) => x.chatId === "chat-fan" && ["stock", "delivery", "care"].includes(x.role))
  const started = mine.filter((x) => x.status === "started")
  const done = mine.filter((x) => x.status === "done")
  assert.deepEqual(new Set(started.map((x) => x.role)), new Set(["stock", "delivery", "care"]))
  assert.equal(done.length, 3)
  // Overlap: every specialist started before the first one finished (sequential would be start,done,start,done…).
  assert.ok(Math.max(...started.map((x) => x.t)) < Math.min(...done.map((x) => x.t)), "specialists did not overlap")
  const text = replies("chat-fan")[0]!
  assert.match(text, new RegExp(p.name))
  assert.match(text, new RegExp(metro.days))
  assert.ok(!nb().log.all().some((e) => e.action === EVENTS.guardVetoed), "fact checker vetoed a staff fact")
})

test("last piece: two buyers book at once → exactly one order, the other is told it's gone", async () => {
  const one = structuredClone(inventoryCatalog)
  one.items[0]!.colours = one.items[0]!.colours.map((c, i) => ({ ...c, stock: i === 0 ? 1 : 0 }))
  const last = one.items[0]!.colours[0]!.name
  resetInventory(one)
  for (const c of ["chat-a", "chat-b"]) say(c, `ok please book the ${p.name} in ${last}`)
  await until(() => replies("chat-a").length > 0 && replies("chat-b").length > 0)
  const orders = [...nb().orders.byChat("chat-a"), ...nb().orders.byChat("chat-b")]
  assert.equal(orders.length, 1)
  assert.ok([...replies("chat-a"), ...replies("chat-b")].some((t) => /booked by someone else|taken just now/.test(t)))
  // Focused: read → await (thinking) → reserve, twice at once.
  const inv = new Inventory(one)
  const grab = async () => {
    inv.available(p.sku, last)
    await wait(Math.random() * 5)
    return inv.reserve(p.sku, 1, last)
  }
  const rs = await Promise.all([grab(), grab()])
  assert.equal(rs.filter((r) => r.ok).length, 1)
  assert.equal(inv.available(p.sku, last), 0)
})

test("fact checker vetoes a stock count or delivery days no staff tool said", () => {
  recordStaffFacts("chat-x", [{ label: "stock X Red", value: 3, source: "t" }, { label: "delivery days Metro", value: "2–4", source: "t" }])
  const ok = allowedCounts("chat-x")
  assert.deepEqual(unknownCounts("Red: 3 pieces in stock, delivery in 2–4 days", ok), [])
  assert.deepEqual(unknownCounts("Only 5 pieces left!", ok), ["5 pieces"])
  assert.deepEqual(unknownCounts("Reaches you in 1–2 days", ok), ["1 days"])
  assert.deepEqual(unknownCounts("aapko 7 din me mil jayega", ok, "en-IN"), ["7 days"])
})

test("payment screenshot not in the bank: polite reply, handed to the owner, nothing accusing", async () => {
  emit(EVENTS.claimUnverified, customer.getId(), { chatId: "chat-fake", ref: "UTR-NOPE" })
  await until(() => replies("chat-fake").length > 0)
  assert.match(replies("chat-fake")[0]!, /can't see the payment on our side yet/)
  assert.doesNotMatch(replies("chat-fake")[0]!, /fake|fraud|wrong/i)
  assert.ok(timeline.some((x) => x.chatId === "chat-fake" && x.status === "handoff" && x.toStaffId === "owner"))
})
