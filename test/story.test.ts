// Customer-story checks (India run: Farah refund before dispatch, Anjali shipped, Rekha fake screenshot, Meenakshi/Shalini look-alike): what the front desk says after refunds and owner decisions. One full day first, then focused events.
import { before, test } from "node:test"
import assert from "node:assert/strict"
import { runScenario } from "../src/main.ts"
import { resolveRuntime } from "../src/runtime.ts"
import { EVENTS } from "../src/contracts.ts"
import { emit } from "../src/emit.ts"
import { customerDesk } from "../src/world/player.ts"
import { owner } from "../src/world/owner.ts"

process.env.TIME_SCALE = "0.05"
process.env.LATENCY_MS = "20"

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nb = () => resolveRuntime().state
const order = (chatId: string) => nb().orders.byChat(chatId).at(-1)!
const lastSeq = () => nb().log.all().length
/** Mila's replies in a chat after log position `since`. */
const repliesAfter = (chatId: string, since: number) =>
  nb().log.all().filter((e) => e.seq > since && e.action === EVENTS.chatReply && e.refs.chatId === chatId).map((e) => e.detail ?? "")
const refund = (chatId: string) => {
  emit(EVENTS.chatMessage, customerDesk.getId(), { chatId, text: "I'd like a refund please.", from: "test" })
  emit(EVENTS.refundRequested, customerDesk.getId(), { orderId: order(chatId).orderId, chatId })
}

before(async () => {
  console.log = () => {}
  assert.deepEqual((await runScenario()).problems, [])
})

test("Farah (refund before dispatch): her refund message is in the thread, and Mila answers it without a dangling 'I'll message you soon'", () => {
  const log = nb().log.all()
  const paid = log.find((e) => e.action === EVENTS.orderPaid && e.refs.chatId === "chat-farah")!
  const ask = log.find((e) => e.action === EVENTS.refundRequested && e.refs.chatId === "chat-farah")!
  // His own chat bubble comes right with the refund request (not just a system notice).
  assert.ok(log.some((e) => e.action === EVENTS.chatMessage && e.refs.chatId === "chat-farah" && e.seq > paid.seq && e.seq < ask.seq))
  const said = repliesAfter("chat-farah", 0)
  assert.ok(said.some((t) => /refund/i.test(t)), "refund acknowledged")
  assert.ok(!said.some((t) => /message you soon/i.test(t)))
})

test("refund after the parcel shipped: no 'nothing will ship', says it already left", async () => {
  assert.equal(order("chat-anjali").status, "shipped")
  const since = lastSeq()
  refund("chat-anjali")
  await wait(500)
  const said = repliesAfter("chat-anjali", since)
  assert.equal(said.length, 1)
  assert.doesNotMatch(said[0]!, /nothing will ship/i)
  assert.match(said[0]!, /already (left|been delivered)/i)
})

test("refund on an unpaid order: cancelled, nothing to pay, and no payment nagging afterwards", async () => {
  assert.equal(nb().ledger.balanceOf(order("chat-rekha").orderId).minor, 0)
  let since = lastSeq()
  refund("chat-rekha")
  await wait(500)
  assert.match(repliesAfter("chat-rekha", since).join(" "), /nothing to (pay|refund).*cancel|cancelled.*nothing to pay/i)
  since = lastSeq()
  emit(EVENTS.chatMessage, customerDesk.getId(), { chatId: "chat-rekha", text: "Did you get my payment?", from: "test" })
  await wait(500)
  const said = repliesAfter("chat-rekha", since)
  assert.equal(said.length, 1)
  assert.doesNotMatch(said[0]!, /payment link/i)
})

test("owner.decided: picked chat hears it via order.paid (no extra reply); the other candidate is told it wasn't matched", async () => {
  const since = lastSeq()
  emit(EVENTS.ownerDecided, owner.getId(), { approvalId: "AP-T1", paymentId: "P-T1", orderId: order("chat-shalini").orderId, chatIds: ["chat-shalini", "chat-meenakshi"] })
  await wait(500)
  assert.deepEqual(repliesAfter("chat-shalini", since), [])
  const petar = repliesAfter("chat-meenakshi", since)
  assert.equal(petar.length, 1)
  assert.match(petar[0]!, /couldn't match/)
})

test("owner.decided reject: every candidate chat gets a reply, with no numbers the Fact checker would veto", async () => {
  const since = lastSeq()
  emit(EVENTS.ownerDecided, owner.getId(), { approvalId: "AP-T2", paymentId: "P-T2", orderId: null, chatIds: ["chat-meenakshi"] })
  await wait(500)
  for (const chat of ["chat-meenakshi"]) {
    const said = repliesAfter(chat, since)
    assert.equal(said.length, 1, chat)
    assert.match(said[0]!, /couldn't match.*link/)
  }
  assert.ok(!nb().log.all().some((e) => e.seq > since && e.action === EVENTS.guardVetoed))
})
