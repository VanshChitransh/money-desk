// QA-B B1/B3: an approval card offered an order that was already paid + shipped; approving it paid that order twice.
import { test } from "node:test"
import assert from "node:assert/strict"
import { Notebook } from "../src/notebook/notebook.ts"
import { money } from "../src/money.ts"
import { buildReport } from "../src/output/report.ts"

const rsd = (n: number) => money(n, "RSD")

function qaB() {
  const nb = new Notebook({ currency: "RSD" })
  const guest = nb.orders.create({ chatId: "chat-guest-10", items: [], due: rsd(189000) }, "t")
  const nina = nb.orders.create({ chatId: "chat-nina", items: [], due: rsd(189000) }, "t")
  const petar = nb.orders.create({ chatId: "chat-petar", items: [], due: rsd(189000) }, "t")
  const tx = nb.payments.append({ amount: rsd(189000), ref: "TX-7781", payerName: "N. Jovanović", at: 0 }, "bank")
  // Fuzzy snapshot at payment time: all three were open with 1.890,00 left.
  const a = nb.approvals.add({ paymentId: tx.paymentId, reason: "fuzzy", seenVersion: 0,
    candidates: [guest, nina, petar].map((o) => ({ orderId: o.orderId, reason: "due = amount", confidence: 0.5 })) }, "Matcher")
  // Guest 10 then pays its own order through the link (ref = order code) → paid.
  const link = nb.payments.append({ amount: rsd(189000), ref: guest.orderId, payerName: "Guest 10", at: 1 }, "bank")
  assert.ok(nb.matches.commit(link.paymentId, guest.orderId, 0, "ref", "Matcher").ok)
  assert.ok(nb.orders.setStatus(guest.orderId, "paid", 1, "Books").ok)
  return { nb, a, guest, nina, tx }
}

test("B1: approving a transfer onto an order that is already paid is refused; approval stays pending", () => {
  const { nb, a, guest, nina, tx } = qaB()
  assert.deepEqual(nb.approvals.liveCandidates(nb.approvals.get(a.id)!).map((c) => c.orderId), ["MD-0002", "MD-0003"], "paid order dropped from the live card")
  const r = nb.approvals.resolve(a.id, guest.orderId, "Owner")
  assert.equal(r.ok, false)
  assert.match(r.ok ? "" : r.detail ?? "", /already paid/)
  assert.equal(nb.matches.byPayment(tx.paymentId), undefined, "TX-7781 not matched to the paid order")
  assert.equal(nb.approvals.pending().length, 1, "still waiting for the owner")
  assert.ok(nb.approvals.resolve(a.id, nina.orderId, "Owner").ok, "a valid pick still works")
  assert.equal(nb.matches.byPayment(tx.paymentId)?.orderId, nina.orderId)
})

test("B1/M6: matches.commit itself refuses a match that would overpay the order (no bypass left)", () => {
  const { nb, guest, tx } = qaB()
  const r = nb.matches.commit(tx.paymentId, guest.orderId, 0, "human", "bypass") // the old double-pay path
  assert.equal(r.ok, false)
  assert.equal(r.ok ? "" : r.reason, "invalid")
  assert.match(r.ok ? "" : r.detail ?? "", /paid twice/)
  assert.equal(nb.matchedTo(guest.orderId), guest.due.minor)
  assert.ok(nb.log.all().some((e) => e.action === "matches.commit_refused"), "logged apart from CAS races")
  const rep = buildReport(nb)
  assert.equal(rep.reconciled, true)
  assert.equal(rep.lines.find((l) => l.label.startsWith("Overpaid"))!.value, "none")
})

test("B3: mid-day, money awaiting the owner is not a books mismatch", () => {
  const { nb } = qaB()
  const r = buildReport(nb)
  assert.equal(r.reconciled, true)
  assert.match(r.lines.at(-1)!.value, /awaiting your decision/)
})
