// FX-A: the front desk reads like a real shop — greets once, remembers the city, adds the courier fee to the order,
// and puts reserved stock back on a cancel before dispatch.
import { before, test } from "node:test"
import assert from "node:assert/strict"

process.env.MARKET = "in"
process.env.COUNTRY = "in"
process.env.LATENCY_MS = "20"
process.env.TIME_SCALE = "0.05"

const { createHuman } = await import("@mozaik-ai/core")
await import("../src/inference/scripts/index.ts")
const { ScriptedRunner } = await import("../src/inference/scripted-runner.ts")
const { Notebook } = await import("../src/notebook/notebook.ts")
const { initializeRuntime, join, resolveRuntime } = await import("../src/runtime.ts")
const { emit } = await import("../src/emit.ts")
const { EVENTS } = await import("../src/contracts.ts")
const { makeConcierge } = await import("../src/agents/concierge/index.ts")
const { stockAgent, inventory } = await import("../src/agents/stock/index.ts")
const { deliveryAgent } = await import("../src/agents/delivery/index.ts")
const { careAgent } = await import("../src/agents/care/index.ts")
const { inventoryCatalog, market, config } = await import("../src/agents/staff.ts")
const { format } = await import("../src/money.ts")

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nb = () => resolveRuntime().state
const replies = (chatId: string) => nb().log.all().filter((e) => e.action === EVENTS.chatReply && e.refs.chatId === chatId).map((e) => e.detail ?? "")
const customer = createHuman({ name: "Customer", capabilities: [], handlers: [] })
/** Send, then wait for the shop's next reply. */
async function ask(chatId: string, text: string): Promise<string> {
  const n = replies(chatId).length
  emit(EVENTS.chatMessage, customer.getId(), { chatId, text, from: "test" })
  const t0 = Date.now()
  while (replies(chatId).length <= n) {
    if (Date.now() - t0 > 8_000) throw new Error(`no reply to "${text}"`)
    await wait(20)
  }
  return replies(chatId).at(-1)!
}
const GREETING = /welcome|namaste|which piece/i

before(() => {
  console.log = () => {}
  initializeRuntime({ state: new Notebook({ currency: "INR" }), inferenceRunnerConfig: { runner: new ScriptedRunner() } })
  for (const x of [customer, stockAgent, deliveryAgent, careAgent]) join(x)
  for (const c of ["chat-greet", "chat-city", "chat-buy"]) join(makeConcierge(c))
})

test("greets once per chat; later small talk never resets to a welcome", async () => {
  assert.match(await ask("chat-greet", "hello"), GREETING)
  const discount = await ask("chat-greet", "too expensive 😅 any discount?")
  assert.doesNotMatch(discount, GREETING)
  assert.match(discount, /discount|lowest|best price/i)
  assert.doesNotMatch(await ask("chat-greet", "ok will think. thank you"), GREETING)
})

test("delivery remembers the city the customer already gave (COD question without a city)", async () => {
  const rest = market.delivery.zones.find((z) => !z.cod)!
  await ask("chat-city", `delivery to ${rest.cities[0]} ${rest.postalPrefixes[0]}016? how many days`)
  const cod = await ask("chat-city", "cash on delivery possible?")
  assert.doesNotMatch(cod, /which city|pincode should/i)
  assert.match(cod, new RegExp(rest.cities[0]!))
  assert.match(cod, /prepaid/i)
})

test("courier fee is a line on the order; cancel before dispatch puts the piece back on the shelf", async () => {
  const p = inventoryCatalog.items[0]!
  const colour = p.colours.find((c) => c.stock > 0)!.name
  const metro = market.delivery.zones.find((z) => z.feeMinor > 0 && z.cod)!
  const before = inventory.available(p.sku, colour)
  await ask("chat-buy", `delivery to ${metro.cities[0]}?`)
  const booked = await ask("chat-buy", `ok book the ${p.name} in ${colour}`)
  const o = nb().orders.byChat("chat-buy").at(-1)!
  assert.equal(o.due.minor, p.priceMinor + metro.feeMinor)
  assert.ok(o.items.some((i) => i.sku.startsWith("DELIVERY-")))
  assert.ok(booked.includes(format(o.due, config.locale)), booked)
  assert.ok(!nb().log.all().some((e) => e.action === EVENTS.guardVetoed), "Fact check vetoed the fee line")
  assert.equal(inventory.available(p.sku, colour), before - 1)
  emit(EVENTS.refundRequested, customer.getId(), { orderId: o.orderId, chatId: "chat-buy" })
  await wait(50)
  assert.equal(inventory.available(p.sku, colour), before)
})

test("handed to the owner: 'dispatched or not?' never gets 'the payment link works' (before and after Mark as handled)", async () => {
  const { makeConcierge } = await import("../src/agents/concierge/index.ts")
  join(makeConcierge("chat-handoff"))
  const p = inventoryCatalog.items[1]!
  await ask("chat-handoff", `ok book the ${p.name} in ${p.colours.find((c) => c.stock > 0)!.name}`)
  const n = replies("chat-handoff").length
  emit(EVENTS.claimUnverified, customer.getId(), { chatId: "chat-handoff", ref: "UTR 1" })
  while (replies("chat-handoff").length <= n) await wait(20)
  const before = await ask("chat-handoff", "hello?? dispatched or not")
  assert.match(before, /team is (checking|looking into) your payment/i)
  assert.doesNotMatch(before, /payment link/i)
  const m = replies("chat-handoff").length
  emit("owner.handled" as any, customer.getId(), { chatId: "chat-handoff" } as any)
  while (replies("chat-handoff").length <= m) await wait(20)
  const after = await ask("chat-handoff", "hello?? dispatched or not")
  assert.match(after, /team will message you here about the payment/i)
  assert.doesNotMatch(after, /payment link/i)
})

test("owner replied in person: the AI says nothing (no thank-you, no answers) until Mark as handled", async () => {
  const { makeConcierge } = await import("../src/agents/concierge/index.ts")
  join(makeConcierge("chat-owner-talks"))
  const p = inventoryCatalog.items[1]!
  await ask("chat-owner-talks", `ok book the ${p.name} in ${p.colours.find((c) => c.stock > 0)!.name}`)
  const n = replies("chat-owner-talks").length
  emit(EVENTS.claimUnverified, customer.getId(), { chatId: "chat-owner-talks", ref: "UTR 9" })
  while (replies("chat-owner-talks").length <= n) await wait(20)
  const m = replies("chat-owner-talks").length
  emit("owner.replied" as any, customer.getId(), { chatId: "chat-owner-talks" } as any)
  emit(EVENTS.chatMessage, customer.getId(), { chatId: "chat-owner-talks", text: "can I pay cash on delivery?", from: "test" })
  emit("owner.handled" as any, customer.getId(), { chatId: "chat-owner-talks" } as any)
  await wait(300)
  assert.equal(replies("chat-owner-talks").length, m, "AI spoke over the owner")
  // After "Mark as handled" the AI is back on duty for new messages.
  assert.ok(await ask("chat-owner-talks", "hello?? dispatched or not"))
})

test("Mila remembers the owner: after Mark as handled, a COD question gets the owner's 'advance only', not the shop default", async () => {
  const { makeConcierge } = await import("../src/agents/concierge/index.ts")
  join(makeConcierge("chat-owner-rule"))
  const p = inventoryCatalog.items[1]!
  await ask("chat-owner-rule", `ok book the ${p.name} in ${p.colours.find((c) => c.stock > 0)!.name}`)
  const n = replies("chat-owner-rule").length
  emit(EVENTS.claimUnverified, customer.getId(), { chatId: "chat-owner-rule", ref: "UTR 7" })
  while (replies("chat-owner-rule").length <= n) await wait(20)
  emit("owner.replied" as any, customer.getId(), { chatId: "chat-owner-rule", text: "Sorry, we only take advance payments. 200 off if you pay today." } as any)
  emit("owner.handled" as any, customer.getId(), { chatId: "chat-owner-rule" } as any)
  await wait(200)
  const a = await ask("chat-owner-rule", "can I pay cash on delivery?")
  assert.match(a, /only take advance payments/i)
  assert.match(a, /200 off/) // the owner's own number passes the Fact checker
})

// ── QA-E (FX-C) regressions ──
test("QA-E M4: a colour the piece doesn't come in gets a stock answer, never 'Sure ji'", async () => {
  join(makeConcierge("chat-pink"))
  await ask("chat-pink", "chiffon saree with sequin border, which colours?")
  const a = await ask("chat-pink", "do you have it in pink?")
  assert.match(a, /don't have it in pink/i)
  assert.match(a, /Black/)
  assert.doesNotMatch(a, /^Sure/)
})

test("QA-E M5: 'Pune 411038, how many days? COD milega?' answers days + fee + COD", async () => {
  join(makeConcierge("chat-multi"))
  const metro = market.delivery.zones.find((z) => z.cities.includes("Pune"))!
  const a = await ask("chat-multi", "Pune 411038, how many days? COD milega?")
  assert.ok(a.includes(metro.days), a)
  assert.ok(a.includes(format({ minor: metro.feeMinor, currency: config.currency } as any, config.locale)), a)
  assert.match(a, /COD|cash on delivery/i)
})

test("QA-E M3: 'looked silky' names no product; product words match whole words only", async () => {
  const { productIn } = await import("../src/inference/scripts/front-desk.ts")
  const { readFileSync } = await import("node:fs")
  const rs = JSON.parse(readFileSync(new URL("../config/catalog.rs.json", import.meta.url), "utf8")).items
  assert.equal(productIn("what fabric is it? looked silky on the live", rs), undefined)
  assert.equal(productIn("the silk blouse in navy?", rs)?.sku, "BLOUSE-SILK")
  assert.equal(productIn("any chiffon sarees?")?.sku, "SAREE-CHIFFON")
})

test("QA-E M1: owner promised free delivery → after Mark as handled, 'book it' books without the fee and answers the days asked meanwhile", async () => {
  join(makeConcierge("chat-promise"))
  const p = inventoryCatalog.items.find((x) => x.sku === "SAREE-CHIFFON")!
  const metro = market.delivery.zones.find((z) => z.cities.includes("Pune"))!
  await ask("chat-promise", `${p.name}, which colours?`)
  const n = replies("chat-promise").length
  emit("owner.replied" as any, customer.getId(), { chatId: "chat-promise", text: "Hi, owner here. For you I can do free delivery to Pune, just say yes." } as any)
  emit(EVENTS.chatMessage, customer.getId(), { chatId: "chat-promise", text: "yes please! and how many days to Pune 411038?", from: "test" })
  await wait(150)
  emit("owner.handled" as any, customer.getId(), { chatId: "chat-promise" } as any)
  await wait(150)
  assert.equal(replies("chat-promise").length, n, "AI spoke over the owner")
  const a = await ask("chat-promise", "so is delivery free like you said? please book the black one")
  const o = nb().orders.byChat("chat-promise").at(-1)!
  assert.equal(o.due.minor, p.priceMinor, "charged a courier fee against the owner's promise")
  assert.match(a, /free/i)
  assert.ok(a.includes(metro.days), a)
  assert.doesNotMatch(a, /As our team told you/)
  assert.ok(!nb().log.all().some((e) => e.action === EVENTS.guardVetoed && e.refs.chatId === "chat-promise"), "Fact check vetoed")
})

test("QA-E M2: an older Mark as handled doesn't let status lines talk over a NEW handoff (return after shipping)", async () => {
  join(makeConcierge("chat-m2"))
  const p = inventoryCatalog.items[2]!
  await ask("chat-m2", `ok book the ${p.name} in ${p.colours.find((c) => c.stock > 0)!.name}`)
  const o = nb().orders.byChat("chat-m2").at(-1)!
  let n = replies("chat-m2").length
  emit(EVENTS.claimUnverified, customer.getId(), { chatId: "chat-m2", ref: "UTR 3" })
  while (replies("chat-m2").length <= n) await wait(20)
  n = replies("chat-m2").length
  emit("owner.handled" as any, customer.getId(), { chatId: "chat-m2" } as any)
  while (replies("chat-m2").length <= n) await wait(20)
  nb().orders.setStatus(o.orderId, "paid", nb().orders.get(o.orderId)!.version, "test" as any)
  nb().orders.setStatus(o.orderId, "shipped", nb().orders.get(o.orderId)!.version, "test" as any)
  nb().shipments.allow(o.orderId, "test" as any)
  const ret = await ask("chat-m2", "Changed my mind, I want a refund please.")
  assert.match(ret, /left us/i)
  assert.doesNotMatch(ret, /delivered/i)
  const a = await ask("chat-m2", "aaaaaa")
  assert.doesNotMatch(a, /on its way|is paid|left us/i)
  assert.match(a, /team/i)
})

test("QA-E m2: restating the pick doesn't repeat the same stock line word for word", async () => {
  join(makeConcierge("chat-again"))
  const p = inventoryCatalog.items.find((x) => x.sku === "KURTA-CHIKANKARI")!
  const first = await ask("chat-again", `${p.name} in White, size M?`)
  const again = await ask("chat-again", "white, size M")
  assert.ok(!first.includes(again) && !again.includes("M is there"), `${first} || ${again}`)
})

test("QA-E m4: a same-day zone asked in the evening says the cut-off has passed", async () => {
  join(makeConcierge("chat-cutoff"))
  const same = market.delivery.zones.find((z) => !/^\d/.test(z.days))!
  const a = await ask("chat-cutoff", `delivery to ${same.cities[0]}?`)
  assert.match(a, /tomorrow/i)
})

test("FX-D follow-up: paid twice → owner's Refund tells the customer the amount once; Keep aside says the owner will sort it out", async () => {
  const { refundHeld } = await import("../src/agents/books/index.ts")
  const p = inventoryCatalog.items[3]!
  async function paidTwice(chatId: string) {
    join(makeConcierge(chatId))
    await ask(chatId, `ok book the ${p.name} in ${p.colours.find((c) => c.stock > 0)!.name}`)
    const o = nb().orders.byChat(chatId).at(-1)!
    nb().orders.setStatus(o.orderId, "paid", o.version, "test" as any)
    const extra = nb().payments.append({ amount: o.due, ref: o.orderId, payerName: "PRIYANKA M", at: 0 }, "bank")
    const a = nb().approvals.add({ paymentId: extra.paymentId, seenVersion: 0, reason: `${extra.paymentId} claimed by ${o.orderId} but overpaid`,
      candidates: [{ orderId: o.orderId, reason: "paid twice", confidence: 0 }] }, "Matcher")
    assert.ok(nb().approvals.resolve(a.id, null, "Owner").ok)
    return { o, extra, a }
  }
  const r = await paidTwice("chat-twice-refund")
  let n = replies("chat-twice-refund").length
  emit(EVENTS.ownerDecided, customer.getId(), { approvalId: r.a.id, paymentId: r.extra.paymentId, orderId: null, chatIds: ["chat-twice-refund"] })
  assert.equal(refundHeld(r.extra.paymentId, "Owner"), undefined) // day.ts: right after the reject (setTimeout 0)
  while (replies("chat-twice-refund").length <= n) await wait(20)
  const told = replies("chat-twice-refund").at(-1)!
  assert.match(told, /sent back the extra/i)
  assert.ok(told.includes(format(r.o.due, config.locale)), told)
  assert.ok(!nb().log.all().some((e) => e.action === EVENTS.guardVetoed && e.refs.chatId === "chat-twice-refund"), "Fact check vetoed the refund amount")

  const k = await paidTwice("chat-twice-keep")
  n = replies("chat-twice-keep").length
  emit(EVENTS.ownerDecided, customer.getId(), { approvalId: k.a.id, paymentId: k.extra.paymentId, orderId: null, chatIds: ["chat-twice-keep"] })
  while (replies("chat-twice-keep").length <= n) await wait(20)
  assert.match(replies("chat-twice-keep").at(-1)!, /owner will sort out the extra payment/i)
  await wait(300)
  assert.equal(replies("chat-twice-keep").length, n + 1, "told once")
})
