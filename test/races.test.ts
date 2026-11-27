// PLAN §2.10 race tests. One full scenario runs first (fast clock), then each race is checked
// both in that run and in a focused case.
import { before, test } from "node:test"
import assert from "node:assert/strict"
import { runScenario, check, loadScenario, staffLog } from "../src/main.ts"
import type { Scenario } from "../src/world/script-types.ts"
import { resolveRuntime } from "../src/runtime.ts"
import { Notebook } from "../src/notebook/notebook.ts"
import { ACCOUNTS, EVENTS } from "../src/contracts.ts"
import { emit } from "../src/emit.ts"
import { format, money } from "../src/money.ts"
import { shipGate, tryShip } from "../src/guards/ship-gate.ts"
import { screenshotReader } from "../src/agents/screenshot-reader/index.ts"
import { unknownNumbers } from "../src/guards/fact-checker.ts"

process.env.TIME_SCALE = "0.05" // 60 s virtual day ≈ 3 s real
process.env.LATENCY_MS = "20"

// The full run is the default market (India, INR). Standalone notebooks below stay in RSD.
const rsd = (n: number) => money(n, "RSD")
const cur = (n: number) => money(n, nb().ctx.currency)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nb = () => resolveRuntime().state
const actions = (a: string) => nb().log.all().filter((e) => e.action === a)

let problems: string[] = []
let scenario: Scenario
before(async () => {
  console.log = () => {} // lanes are for humans; node:test reports via its own stream
  ;({ problems, scenario } = await runScenario({ concurrent: true }))
})

test("ledger after a full scenario: debits = credits, Bank = Σ feed − refunds, every story happened", async () => {
  assert.deepEqual(problems, [])
  assert.deepEqual(check(nb(), scenario, (await loadScenario("in")).bankPayerName), [])
  const e = nb().ledger.entries()
  assert.equal(Object.values(ACCOUNTS).reduce((n, a) => n + nb().ledger.accountBalance(a).minor, 0), 0)
  const feed = nb().payments.all().reduce((n, p) => n + p.amount.minor, 0)
  const refunds = e.filter((x) => x.credit === ACCOUNTS.bank && !x.paymentId).reduce((n, x) => n + x.amount.minor, 0)
  assert.equal(nb().ledger.accountBalance(ACCOUNTS.bank).minor, feed - refunds)
})

test("double claim: two concurrent commits on one payment → exactly one ok", async () => {
  // In the run: Meenakshi's transfer has no order code and Shalini's open order owes the same → ONE approval, money held.
  const p = nb().payments.all().find((x) => x.payerName === "MEENAKSHI D")!
  assert.equal(nb().matches.byPayment(p.paymentId), undefined, "held, not matched")
  assert.ok(actions(EVENTS.matchNeedsHuman).some((e) => e.refs.paymentId === p.paymentId))
  const asks = nb().approvals.pending().filter((a) => a.paymentId === p.paymentId)
  assert.equal(asks.length, 1, "duplicate questions about one payment merge into one approval")
  assert.ok(asks[0]!.candidates.some((c) => c.orderId === nb().orders.byChat("chat-meenakshi")[0]!.orderId), "the real payer's order is a candidate")
  assert.equal(nb().orders.byChat("chat-shalini")[0]!.status, "shipped", "the look-alike paid by UPI QR and shipped on her own money")
  // Focused: read version → await (LLM) → commit, twice at once.
  const n = new Notebook({ currency: "RSD" })
  const pay = n.payments.append({ amount: rsd(189000), ref: "TX-1", payerName: "N", at: 0 }, "bank")
  const [a, b] = ["c1", "c2"].map((chatId) => n.orders.create({ chatId, items: [], due: rsd(189000) }, "t"))
  const claim = async (orderId: string) => {
    const v = n.matches.versionOf(pay.paymentId)
    await wait(Math.random() * 5)
    return n.matches.commit(pay.paymentId, orderId, v, "ref", "t")
  }
  const rs = await Promise.all([claim(a!.orderId), claim(b!.orderId)])
  assert.equal(rs.filter((r) => r.ok).length, 1)
  assert.equal(n.matches.all().length, 1)
})

test("screenshot claim never auto-matches: Petar's TX-7781 screenshot first → owner, not Petar", async () => {
  const pOrder = nb().orders.create({ chatId: "chat-petar2", items: [], due: cur(189000) }, "t")
  const nOrder = nb().orders.create({ chatId: "chat-nina2", items: [], due: cur(189000) }, "t")
  // In the feed (no payment.received, so the fuzzy path stays out of this test); bank note, no order code.
  const pay = nb().payments.append({ amount: cur(189000), ref: "TX-9901", payerName: "N. Test", at: 0 }, "bank")
  const read = (chatId: string, ref: string, minor = 189000) =>
    emit(EVENTS.screenshotRead, screenshotReader.getId(), { chatId, claim: { amount: cur(minor), ref } })
  read("chat-petar2", "TX-9901") // Petar first
  read("chat-nina2", "TX-9901")
  assert.equal(nb().matches.byPayment(pay.paymentId), undefined, "no auto-claim on a bank-note ref")
  assert.equal(actions(EVENTS.matchNeedsHuman).filter((e) => e.refs.paymentId === pay.paymentId).length, 2, "both escalated")
  // Order code but wrong amount → owner too.
  const own = nb().payments.append({ amount: cur(100000), ref: pOrder.orderId, payerName: "P", at: 0 }, "bank")
  read("chat-petar2", pOrder.orderId, 189000)
  assert.equal(nb().matches.byPayment(own.paymentId), undefined, "claimed amount ≠ feed → no auto-claim")
  assert.ok(actions(EVENTS.matchNeedsHuman).some((e) => e.refs.paymentId === own.paymentId))
  await wait(300)
  assert.equal(nb().matches.byPayment(pay.paymentId), undefined)
  assert.ok(!["paid", "shipped"].includes(nb().orders.get(pOrder.orderId)!.status))
  assert.equal(nb().orders.get(nOrder.orderId)!.status, "open")
})

test("an escalated payment is never matched without an owner action (no timeout, no auto-decide)", async () => {
  const o = nb().orders.create({ chatId: "chat-held", items: [], due: cur(189000) }, "t")
  const pay = nb().payments.append({ amount: cur(189000), ref: "TX-HELD", payerName: "Held Payer", at: 0 }, "bank")
  emit(EVENTS.screenshotRead, screenshotReader.getId(), { chatId: "chat-held", claim: { amount: cur(189000), ref: "TX-HELD" } })
  await wait(2_000) // = 40 s virtual, longer than any old auto-decide window
  assert.equal(nb().matches.byPayment(pay.paymentId), undefined, "desk never matched it")
  assert.equal(nb().orders.get(o.orderId)!.status, "open")
  assert.equal(nb().approvals.pending().filter((a) => a.paymentId === pay.paymentId).length, 1, "still waiting for the owner")
  assert.ok(!actions("approvals.resolve").some((e) => e.refs.paymentId === pay.paymentId))
})

test("advance + balance at once → balance = sum of both", async () => {
  const ivan = nb().orders.byChat("chat-lakshmi")[0]! // split payment: half by transfer, rest by link
  assert.equal(nb().matches.byOrder(ivan.orderId).length, 2)
  const booked = nb().ledger.entries().filter((e) => e.orderId === ivan.orderId && e.debit === ACCOUNTS.bank).reduce((n, e) => n + e.amount.minor, 0)
  assert.equal(booked, ivan.due.minor) // both halves booked, nothing lost
  const n = new Notebook({ currency: "RSD" })
  const post = async (minor: number) => {
    await wait(Math.random() * 5)
    return n.ledger.post([{ debit: ACCOUNTS.bank, credit: ACCOUNTS.customerAdvances, amount: rsd(minor), orderId: "MD-0001" }], "Books")
  }
  const rs = await Promise.all([post(249950), post(249950)])
  assert.ok(rs.every((r) => r.ok))
  assert.equal(n.ledger.balanceOf("MD-0001").minor, 499900)
})

test("ship vs refund: refund before the gate check → allow() never called", () => {
  const luka = nb().orders.byChat("chat-farah")[0]! // refund before dispatch
  assert.equal(nb().shipments.has(luka.orderId), false)
  assert.ok(actions(EVENTS.guardVetoed).some((e) => e.refs.orderId === luka.orderId))
  assert.ok(!nb().log.all().some((e) => e.action === "shipments.allow" && e.refs.orderId === luka.orderId))
  // Focused: paid order, refund lands, then the Concierge asks to ship.
  const o = nb().orders.create({ chatId: "chat-test", items: [], due: cur(75000) }, "t")
  const p = nb().payments.append({ amount: cur(75000), ref: o.orderId, payerName: "T", at: 0 }, "bank")
  emit(EVENTS.paymentReceived, shipGate.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "T", at: 0 }) // Matcher → Books → paid
  assert.equal(nb().orders.get(o.orderId)!.status, "paid")
  emit(EVENTS.refundRequested, shipGate.getId(), { orderId: o.orderId, chatId: "chat-test" })
  assert.match(tryShip(o.orderId), /Rejected by ship gate: refund requested/)
  assert.equal(nb().shipments.has(o.orderId), false)
})

test("fake screenshot: ref not in feed → claim.unverified, order never paid", async () => {
  const marko = nb().orders.byChat("chat-rekha")[0]! // fake UPI screenshot
  assert.ok(!["paid", "shipped"].includes(nb().orders.get(marko.orderId)!.status))
  assert.ok(actions(EVENTS.claimUnverified).some((e) => e.refs.chatId === "chat-rekha"))
  // Focused: grace window passes (3 s virtual = 150 ms here), still not in feed → flagged.
  const o = nb().orders.create({ chatId: "chat-fake", items: [], due: cur(99000) }, "t")
  emit(EVENTS.screenshotRead, screenshotReader.getId(), { chatId: "chat-fake", claim: { amount: cur(99000), ref: "NOPE-1" } })
  assert.equal(actions(EVENTS.claimUnverified).filter((e) => e.refs.chatId === "chat-fake").length, 0, "not flagged before grace")
  await wait(400)
  assert.equal(actions(EVENTS.claimUnverified).filter((e) => e.refs.chatId === "chat-fake").length, 1)
  assert.equal(nb().orders.get(o.orderId)!.status, "open")
})

test("fact checker: reply with an unknown number → vetoed", () => {
  const veto = actions(EVENTS.guardVetoed).find((e) => e.refs.chatId === "chat-lakshmi")
  assert.ok(veto, "deliberate wrong number was vetoed in the run")
  const due = nb().orders.byChat("chat-lakshmi")[0]!.due.minor / 100
  const dueText = due.toLocaleString("en-IN", { minimumFractionDigits: 2 })
  assert.ok(actions(EVENTS.chatReply).some((e) => e.refs.chatId === "chat-lakshmi" && e.seq > veto.seq && (e.detail ?? "").includes(dueText) && !(e.detail ?? "").includes("9,500.00")), "clean retry sent")
  const facts = [rsd(499900), rsd(249950)]
  assert.deepEqual(unknownNumbers("Got your advance of 2.500,00 RSD", facts, "sr-RS"), ["2.500,00"])
  assert.deepEqual(unknownNumbers("We received 4.999,00 RSD in total for MD-0004", facts, "sr-RS"), [])
})

test("fact checker compares minor units with the locale's separators, not digit strings", () => {
  const only = [rsd(499900)]
  for (const bad of ["49,99", "4999", "499.900"]) assert.deepEqual(unknownNumbers(`You paid ${bad} RSD`, only, "sr-RS"), [bad], bad)
  assert.deepEqual(unknownNumbers("You paid 4.999,00 RSD", only, "sr-RS"), [])
  assert.deepEqual(unknownNumbers("Send 90 RSD more", only, "sr-RS"), ["90"]) // short, but next to a currency
  assert.deepEqual(unknownNumbers("2 items, ready in 3 days", only, "sr-RS"), [])
  assert.deepEqual(unknownNumbers("₹4,999.00 received", [money(499900, "INR")], "en-IN"), [])
})

test("payment matched to a refund_held order → refund_due flagged, not silently parked", () => {
  const o = nb().orders.create({ chatId: "chat-late", items: [], due: cur(75000) }, "t")
  emit(EVENTS.refundRequested, shipGate.getId(), { orderId: o.orderId, chatId: "chat-late" })
  assert.equal(nb().orders.get(o.orderId)!.status, "refund_held")
  const p = nb().payments.append({ amount: cur(75000), ref: o.orderId, payerName: "L", at: 0 }, "bank")
  emit(EVENTS.paymentReceived, shipGate.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "L", at: 0 }) // Matcher → Books
  assert.ok(actions("books.refund_due").some((e) => e.refs.paymentId === p.paymentId))
  assert.equal(nb().orders.get(o.orderId)!.status, "refund_held")
})

// ACC-1: Accounts (Suresh) visibly does the books in each chat, with the ledger's own numbers.
const accountsTasks = (chatId: string) => staffLog.filter((e) => e.type === EVENTS.staffTask && e.payload.chatId === chatId && e.payload.role === "accounts").map((e) => e.payload.summary as string)

test("accounts: every shipped order shows its sale + GST split, and those are the exact ledger postings", () => {
  const shipped = nb().orders.all().filter((o) => nb().shipments.has(o.orderId))
  assert.ok(shipped.length >= 5)
  for (const o of shipped) {
    const posted = (acct: string) => nb().ledger.entries().find((e) => e.orderId === o.orderId && e.credit === acct)!.amount
    const sale = posted(ACCOUNTS.sales)
    const tax = posted(ACCOUNTS.taxPayable)
    assert.equal(sale.minor + tax.minor, o.due.minor, o.orderId) // integer split, nothing lost to rounding
    const line = accountsTasks(o.chatId).find((t) => t.startsWith(`Invoice ${o.orderId}:`))
    assert.ok(line, `${o.orderId}: no invoice line`)
    assert.ok(line!.includes(`sale ${format(sale)}`) && /GST (5%|18%|5%\/18%) /.test(line!) && line!.includes(format(tax)), line)
  }
  // Part payment = customer advance; refund = reversal; return after ship = sale stays until the parcel is back.
  assert.ok(accountsTasks("chat-lakshmi").some((t) => /as a customer advance .* still due/.test(t)))
  assert.ok(accountsTasks("chat-farah").some((t) => /^Reversed .*refund out/.test(t)))
  assert.ok(accountsTasks("chat-harpreet").some((t) => /stays booked .* until the parcel is back/.test(t)))
})

test("tax invoice chat (Swati): accounts answers with net + GST = total, Fact check lets it through", () => {
  const o = nb().orders.byChat("chat-swati").at(-1)!
  const sale = nb().ledger.entries().find((e) => e.orderId === o.orderId && e.credit === ACCOUNTS.sales)!.amount
  const reply = nb().log.all().filter((e) => e.action === EVENTS.chatReply && e.refs.chatId === "chat-swati").map((e) => e.detail ?? "").find((t) => /invoice/i.test(t))
  assert.ok(reply && reply.includes(format(sale)) && reply.includes(format(o.due)), reply)
  assert.ok(!nb().log.all().some((e) => e.action === EVENTS.guardVetoed && e.refs.chatId === "chat-swati"))
})

test("paid twice: the same order code paid again → held for the owner, never booked to the order", () => {
  const o = nb().orders.create({ chatId: "chat-twice", items: [], due: cur(50000) }, "t")
  const pay = () => {
    const p = nb().payments.append({ amount: cur(50000), ref: o.orderId, payerName: "T", at: 0 }, "bank")
    emit(EVENTS.paymentReceived, shipGate.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "T", at: 0 })
    return p
  }
  const first = pay()
  assert.equal(nb().matches.byPayment(first.paymentId)?.orderId, o.orderId)
  const second = pay()
  assert.equal(nb().matches.byPayment(second.paymentId), undefined)
  assert.ok(actions(EVENTS.matchNeedsHuman).some((e) => e.refs.paymentId === second.paymentId))
  assert.equal(nb().matchedTo(o.orderId), o.due.minor)
  assert.ok(accountsTasks("chat-twice").some((t) => t.includes(second.paymentId) && /held aside until the owner decides/.test(t)))
})

test("M6 race: two link payments for one order in flight at once → one matches, the other goes to the owner", async () => {
  // Focused, Notebook level: both read the version and the remaining due BEFORE either commits.
  const n = new Notebook({ currency: "RSD" })
  const o = n.orders.create({ chatId: "c", items: [], due: rsd(859800) }, "t")
  const pays = [1, 2].map((i) => n.payments.append({ amount: rsd(859800), ref: o.orderId, payerName: `P${i}`, at: i }, "bank"))
  const claim = async (pid: string) => {
    const v = n.matches.versionOf(pid)
    assert.ok(n.matchedTo(o.orderId) + 859800 <= o.due.minor, "both see the full due still owed")
    await wait(Math.random() * 5)
    return n.matches.commit(pid, o.orderId, v, "ref", "Matcher")
  }
  const rs = await Promise.all(pays.map((p) => claim(p.paymentId)))
  assert.equal(rs.filter((r) => r.ok).length, 1)
  assert.equal(rs.find((r) => !r.ok)?.ok === false && rs.find((r) => !r.ok)!.ok === false ? (rs.find((r) => !r.ok) as { reason: string }).reason : "", "invalid")
  assert.equal(n.matchedTo(o.orderId), o.due.minor, "never more than due")
  // Full runtime: back-to-back payment.received (the QA run's ~90 ms gap) → the loser is an owner Approval.
  const ord = nb().orders.create({ chatId: "chat-race2", items: [], due: cur(859800) }, "t")
  const ps = [1, 2].map(() => nb().payments.append({ amount: cur(859800), ref: ord.orderId, payerName: "R", at: 0 }, "bank"))
  for (const p of ps) emit(EVENTS.paymentReceived, shipGate.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "R", at: 0 })
  assert.equal(nb().matchedTo(ord.orderId), ord.due.minor)
  const loser = ps.find((p) => !nb().matches.byPayment(p.paymentId))!
  assert.ok(nb().approvals.pending().some((a) => a.paymentId === loser.paymentId && a.reason.startsWith("overpaid")))
})

test("M8: owner refunds a paid-twice payment → Bank ↓ through the ledger, books still reconcile", async () => {
  const { refundHeld } = await import("../src/agents/books/index.ts")
  const { buildReport } = await import("../src/output/report.ts")
  const o = nb().orders.create({ chatId: "chat-refund2", items: [], due: cur(40000) }, "t")
  const ps = [1, 2].map(() => nb().payments.append({ amount: cur(40000), ref: o.orderId, payerName: "TWICE", at: 0 }, "bank"))
  for (const p of ps) emit(EVENTS.paymentReceived, shipGate.getId(), { paymentId: p.paymentId, amount: p.amount, ref: p.ref, payerName: "TWICE", at: 0 })
  const extra = ps[1]!
  const bankBefore = nb().ledger.accountBalance(ACCOUNTS.bank).minor
  assert.equal(refundHeld(extra.paymentId, "Owner"), undefined)
  assert.match(refundHeld(extra.paymentId, "Owner") ?? "", /already refunded/, "never twice")
  assert.match(refundHeld(ps[0]!.paymentId, "Owner") ?? "", /booked to/, "a matched payment can't be refunded as extra")
  assert.equal(nb().ledger.accountBalance(ACCOUNTS.bank).minor, bankBefore, "in and straight back out")
  assert.equal(Object.values(ACCOUNTS).reduce((n, a) => n + nb().ledger.accountBalance(a).minor, 0), 0, "debits = credits")
  // Reconcile view of this payment: received in full (tagged line), and one refund-out line of the same amount.
  const tagged = nb().ledger.entries().filter((x) => x.paymentId === extra.paymentId)
  assert.equal(tagged.reduce((n, x) => n + (x.debit === ACCOUNTS.bank ? x.amount.minor : 0) - (x.credit === ACCOUNTS.bank ? x.amount.minor : 0), 0), extra.amount.minor)
  assert.equal(nb().ledger.entries().filter((x) => x.credit === ACCOUNTS.bank && !x.paymentId && x.memo?.includes(extra.paymentId)).reduce((n, x) => n + x.amount.minor, 0), extra.amount.minor)
  assert.equal(nb().matchedTo(o.orderId), o.due.minor)
  const rep = buildReport(nb())
  assert.ok(rep.lines.find((l) => l.label.startsWith("Refunded"))!.ids.some((i) => i.includes(extra.paymentId) && i.includes("paid twice")))
  assert.ok(!rep.lines.find((l) => l.label.startsWith("Unmatched"))!.ids.includes(extra.paymentId))
  assert.ok(accountsTasks("chat-refund2").some((t) => t.startsWith("Refunded") && t.includes("Bank ↓")))
})

test("M7: every reconcile gap has a real sentence (code-written, money formatted), never a placeholder", async () => {
  const { lastReconcile } = await import("../src/agents/books/index.ts")
  const gaps = lastReconcile()?.gaps ?? []
  assert.ok(gaps.length > 0, "the full run has refunds → refund_out gaps")
  for (const g of gaps) {
    assert.ok(g.sentence && !/needs a look|\?/.test(g.sentence), `${g.id}: ${g.sentence}`)
    assert.ok(!/\d{5,}/.test(g.sentence!), `${g.id}: raw minor units in "${g.sentence}"`)
  }
})

test("Fact checker fails closed: an internal error blocks the draft instead of sending it unchecked", async () => {
  const { FactCheckerInterceptor } = await import("../src/guards/fact-checker.ts")
  let added: unknown[] = []
  const call = { name: "send_reply", args: "{not json", callId: "c-err" } // JSON.parse throws inside the checker
  const t = { nextStateId: "function_call", input: { call, inferenceInput: { context: { addContextItems: (xs: unknown[]) => (added = xs) } } } }
  const out = await new FactCheckerInterceptor("chat-err").handle(t as any)
  assert.equal(out.nextStateId, "inference")
  assert.match(JSON.stringify(added), /could not run/)
})
