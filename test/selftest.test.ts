// Answer key in the loop: the India evening, run headless, must match expected/in.json field by field.
// Plus: both keys must be consistent with their own story rules, so the key can't silently drift into a snapshot of a bug.
import { test } from "node:test"
import assert from "node:assert/strict"
import { loadAnswerKey, selftestMarket } from "../src/selftest.ts"

for (const id of ["in", "rs"] as const) {
  test(`answer key ${id}: every row obeys its story's money rule`, () => {
    for (const [chat, r] of Object.entries(loadAnswerKey(id).customers)) {
      const at = `${id}/${chat} (${r.trouble})`
      assert.equal(r.received, r.booked + r.held, `${at}: received ≠ booked + held`)
      assert.ok(r.booked <= r.due, `${at}: booked more than due`)
      assert.equal(r.shipped, r.order === "shipped", `${at}: shipped vs status`)
      assert.equal(r.toOwner, r.ownerWhy.length > 0, `${at}: toOwner vs ownerWhy`)
      assert.equal(r.held > 0, r.ownerWhy.includes("payment_held"), `${at}: held money must be waiting on the owner`)
      const rule: Record<string, () => boolean> = {
        none: () => r.order === null && r.received === 0 && !r.toOwner,
        wholesale: () => r.order === null && r.toOwner,
        fake_screenshot: () => r.received === 0 && !r.shipped && r.flags.includes("claim.unverified") && r.toOwner,
        unreferenced_transfer: () => r.received === r.due && r.booked === 0 && r.held === r.due && !r.shipped,
        paid_twice: () => r.received === 2 * r.due && r.booked === r.due && r.held === r.due && r.shipped,
        refund_before_ship: () => r.order === "refund_held" && r.refunded === r.received && !r.shipped,
        refund_after_ship: () => r.shipped && r.refunded === 0 && r.toOwner,
      }
      const ok = rule[r.trouble] ?? (() => r.shipped && r.received === r.due && r.booked === r.due && r.held === 0)
      assert.ok(ok(), `${at}: breaks its story rule`)
    }
  })
}

test("selftest India: headless run matches expected/in.json, story check OK, books reconcile", async () => {
  console.log = () => {}
  const r = await selftestMarket("in")
  assert.deepEqual(r.mismatches, [])
  assert.deepEqual(r.story, [])
  assert.ok(r.reconciled)
  assert.deepEqual([r.owner.fp, r.owner.fn, r.fake.fp, r.fake.fn], [0, 0, 0, 0])
})
