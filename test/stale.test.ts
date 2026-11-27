// STALE-1: a chase for money that already arrived is vetoed at send time (model-independent).
import { before, test } from "node:test"
import assert from "node:assert/strict"

process.env.MARKET = "in"
process.env.COUNTRY = "in"
process.env.LATENCY_MS = "60"
process.env.TIME_SCALE = "0.05"

const { createHuman, FunctionCallOutputItem } = await import("@mozaik-ai/core")
await import("../src/inference/scripts/index.ts")
const { ScriptedRunner } = await import("../src/inference/scripted-runner.ts")
const { Notebook } = await import("../src/notebook/notebook.ts")
const { initializeRuntime, join, resolveRuntime } = await import("../src/runtime.ts")
const { emit } = await import("../src/emit.ts")
const { EVENTS } = await import("../src/contracts.ts")
const { makeConcierge } = await import("../src/agents/concierge/index.ts")
const { matcher } = await import("../src/agents/matcher/index.ts")
const { books } = await import("../src/agents/books/index.ts")
const { shipGate } = await import("../src/guards/ship-gate.ts")
const { staleChase } = await import("../src/guards/stale-chase.ts")
const { money, format } = await import("../src/money.ts")

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nb = () => resolveRuntime().state
const inr = (minor: number) => money(minor, "INR")
const bank = createHuman({ name: "Bank", capabilities: [], handlers: [] })
let n = 0
const pay = (orderId: string, minor: number) => {
  const p = nb().payments.append({ amount: inr(minor), ref: orderId, payerName: "T", at: 0 }, "bank")
  emit(EVENTS.paymentReceived, bank.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "T", at: n++ })
}
const replies = (chatId: string) => nb().log.all().filter((e) => e.action === EVENTS.chatReply && e.refs.chatId === chatId).map((e) => e.detail ?? "")
const vetoes = (chatId: string) => nb().log.all().filter((e) => e.action === EVENTS.guardVetoed && e.refs.chatId === chatId)

let race: ReturnType<typeof makeConcierge>
before(() => {
  console.log = () => {}
  initializeRuntime({ state: new Notebook({ currency: "INR" }), inferenceRunnerConfig: { runner: new ScriptedRunner() } })
  race = makeConcierge("chat-race")
  for (const x of [bank, matcher, books, shipGate, race]) join(x)
})

test("unit: '₹4,299 still to go' is STALE once the balance landed, passes while it is still open", () => {
  const o = nb().orders.create({ chatId: "chat-unit", items: [], due: inr(629900) }, "t")
  pay(o.orderId, 200000)
  const draft = `Thanks, ₹2,000.00 is in! ₹4,299.00 still to go. The payment link above takes the rest, ${o.orderId} is already on it 🙂`
  assert.equal(staleChase("chat-unit", draft), null, "balance still open → not stale")
  assert.equal(staleChase("chat-unit", `Payment received, thank you! ₹6,299.00, all paid. Your order ${o.orderId} is packed 📦`), null, "no chase → never stale")
  pay(o.orderId, 429900)
  assert.deepEqual(staleChase("chat-unit", draft), { orderId: o.orderId, asked: 429900, now: 0, currency: "INR" })
  // Hinglish / Serbian wording, no number: a chase to a fully paid order is stale.
  assert.ok(staleChase("chat-unit", `${o.orderId} ka baaki payment link se kar dijiye`))
  assert.ok(staleChase("chat-unit", `Preostali iznos za ${o.orderId} možete uplatiti preko linka`))
})

test("race: balance lands between amount.mismatch and the reply → no chase reaches the customer, they get the paid confirmation", async () => {
  const o = nb().orders.create({ chatId: "chat-race", items: [], due: inr(629900) }, "t")
  pay(o.orderId, 200000) // advance → amount.mismatch → front desk: get_order_status, then "₹4,299.00 still to go"
  const statusRead = () => race.getMemory().getContext().getItems().some((i) => i instanceof FunctionCallOutputItem && i.output.text.includes('"remaining"'))
  const t0 = Date.now()
  while (!statusRead()) {
    if (Date.now() - t0 > 5_000) throw new Error("front desk never read the order status")
    await wait(5)
  }
  pay(o.orderId, 429900) // the balance lands while the reply is being written
  while (!replies("chat-race").some((r) => /all paid/.test(r))) {
    if (Date.now() - t0 > 8_000) throw new Error(`no paid confirmation; replies: ${replies("chat-race").join(" | ")}`)
    await wait(20)
  }
  await wait(200)
  const sent = replies("chat-race")
  assert.ok(!sent.some((r) => /still to go|left to pay/.test(r) || r.includes(format(inr(429900)))), `a chase got out: ${sent.join(" | ")}`)
  const v = vetoes("chat-race")
  assert.equal(v.length, 1, "the stale draft was vetoed")
  assert.match(v[0]!.detail ?? "", /still to go/)
  assert.equal(nb().orders.get(o.orderId)!.status, "shipped")
})
