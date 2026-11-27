import { test } from "node:test"
import assert from "node:assert/strict"
import { Notebook } from "../src/notebook/notebook.ts"
import { price } from "../src/guards/price.ts"
import { loadConfig } from "../src/config.ts"
import { money } from "../src/money.ts"
import { ACCOUNTS, type Order } from "../src/contracts.ts"

const rsd = (n: number) => money(n, "RSD")
const nb = () => new Notebook({ currency: "RSD" })
const pay = (n: Notebook) => n.payments.append({ amount: rsd(499900), ref: "MD-0001", payerName: "Ana", at: 0 }, "bank")

test("double claim: two commits with same seen version → exactly one ok", async () => {
  const n = nb()
  const p = pay(n)
  const a = n.orders.create({ chatId: "c1", items: [], due: rsd(499900) }, "t")
  const b = n.orders.create({ chatId: "c2", items: [], due: rsd(499900) }, "t")
  const v = n.matches.versionOf(p.paymentId)
  assert.equal(v, 0)
  const tryCommit = async (orderId: string) => {
    await new Promise((r) => setTimeout(r, Math.random() * 5)) // simulated LLM await between read and commit
    return n.matches.commit(p.paymentId, orderId, v, "ref", "matcher")
  }
  const rs = await Promise.all([tryCommit(a.orderId), tryCommit(b.orderId)])
  assert.equal(rs.filter((r) => r.ok).length, 1)
  assert.deepEqual(rs.find((r) => !r.ok), { ok: false, reason: "stale", detail: "version 1 ≠ 0" })
  // re-read after stale → taken
  const again = n.matches.commit(p.paymentId, b.orderId, n.matches.versionOf(p.paymentId), "ref", "matcher")
  assert.equal(again.ok === false && again.reason, "taken")
  assert.equal(n.matches.all().length, 1)
})

test("approval resolve goes through CAS; reject marks resolved", () => {
  const n = nb()
  const p = pay(n)
  const o = n.orders.create({ chatId: "c1", items: [], due: rsd(499900) }, "t")
  const a = n.approvals.add({ paymentId: p.paymentId, candidates: [], reason: "fuzzy", seenVersion: 0 }, "matcher")
  assert.equal(a.id, "A-01")
  n.matches.commit(p.paymentId, o.orderId, 0, "ref", "matcher") // matcher won meanwhile
  const r = n.approvals.resolve(a.id, o.orderId, "owner")
  assert.equal(r.ok === false && r.reason, "stale")
  assert.equal(n.approvals.pending().length, 1)
  assert.deepEqual(n.approvals.resolve(a.id, null, "owner"), { ok: true })
  assert.equal(n.approvals.pending().length, 0)
  assert.equal(n.approvals.resolve(a.id, null, "owner").ok, false)
})

test("ledger: balanced posts, rejects bad input all-or-nothing", () => {
  const n = nb()
  const { bank, customerAdvances, sales, taxPayable } = ACCOUNTS
  assert.ok(n.ledger.post([{ debit: bank, credit: customerAdvances, amount: rsd(300000), orderId: "MD-0001" }], "books").ok)
  assert.ok(n.ledger.post([{ debit: bank, credit: customerAdvances, amount: rsd(199900), orderId: "MD-0001" }], "books").ok)
  assert.deepEqual(n.ledger.balanceOf("MD-0001"), rsd(499900))
  for (const bad of [
    [],
    [{ debit: bank, credit: sales, amount: money(5, "INR") }],
    [{ debit: bank, credit: sales, amount: rsd(0) }],
    [{ debit: bank, credit: bank, amount: rsd(5) }],
    [{ debit: bank, credit: sales, amount: rsd(5) }, { debit: bank, credit: sales, amount: money(5, "USD") }],
  ]) assert.equal(n.ledger.post(bad, "books").ok, false)
  assert.equal(n.ledger.entries().length, 2) // nothing partial written
  n.ledger.post([
    { debit: customerAdvances, credit: sales, amount: rsd(416583), orderId: "MD-0001" },
    { debit: customerAdvances, credit: taxPayable, amount: rsd(83317), orderId: "MD-0001" },
  ], "books")
  const total = Object.values(ACCOUNTS).reduce((s, a) => s + n.ledger.accountBalance(a).minor, 0)
  assert.equal(total, 0) // Σdebits = Σcredits
  assert.equal(n.ledger.accountBalance(bank).minor, 499900)
  assert.equal(n.ledger.accountBalance(customerAdvances).minor, 0)
})

test("order status: forward-only + CAS", () => {
  const n = nb()
  const o = n.orders.create({ chatId: "c1", items: [{ sku: "KURTA-BLUE", qty: 1 }], due: rsd(499900) }, "concierge")
  assert.equal(o.orderId, "MD-0001")
  assert.equal(n.orders.setStatus(o.orderId, "paid", 1, "books").ok, true)
  const stale = n.orders.setStatus(o.orderId, "shipped", 1, "gate")
  assert.equal(stale.ok === false && stale.reason, "stale")
  const back = n.orders.setStatus(o.orderId, "open", 2, "books")
  assert.equal(back.ok === false && back.reason, "invalid")
  assert.equal(n.orders.setStatus(o.orderId, "shipped", 2, "gate").ok, true)
  assert.equal(n.orders.setStatus(o.orderId, "refund_held", 3, "books").ok, false)
  assert.equal(n.orders.setStatus("MD-9999", "paid", 1, "x").ok, false)
  assert.equal(n.orders.get(o.orderId)?.status, "shipped")
})

test("append-only: no delete methods, records frozen, log grows", () => {
  const n = nb()
  const p = pay(n)
  assert.throws(() => ((p as { ref: string }).ref = "hack"))
  n.payments.all().pop() // mutating the returned copy doesn't touch the page
  assert.equal(n.payments.all().length, 1)
  assert.deepEqual(n.payments.findByRef("  md-0001 ").map((x) => x.paymentId), ["P-01"])
  for (const page of [n.log, n.payments, n.ledger, n.matches]) assert.equal("delete" in page || "remove" in page, false)
  assert.equal(n.shipments.allow("MD-0001", "gate").ok, true)
  assert.equal(n.shipments.allow("MD-0001", "gate").ok, false)
  const log = n.log.all()
  assert.deepEqual(log.map((e) => e.action), ["payments.append", "shipments.allow"]) // failed allow() is not logged
  assert.deepEqual(log.map((e) => e.seq), [1, 2])
})

test("price: tax-inclusive extraction with source", () => {
  const { config, catalog } = loadConfig("rs")
  const sku = catalog.items[0]!.sku
  const gross = catalog.items[0]!.priceMinor
  const r = price([{ sku, qty: 1 }], catalog, config)
  assert.deepEqual(r.total, rsd(gross))
  assert.deepEqual(r.tax, rsd(Math.round((gross * 2000) / 12000))) // PDV 20% inside the gross price
  assert.equal(r.subtotal.minor + r.tax.minor, r.total.minor)
  assert.match(r.source, /catalog\.rs@v1/)
  assert.throws(() => price([{ sku: "NOPE", qty: 1 }], catalog, config))
  assert.throws(() => price([{ sku, qty: 0 }], catalog, config))
  const excl = price([{ sku, qty: 2 }], catalog, { ...config, tax: { ...config.tax, pricesIncludeTax: false } })
  assert.deepEqual([excl.subtotal.minor, excl.tax.minor, excl.total.minor], [2 * gross, Math.round(2 * gross * 0.2), 2 * gross + Math.round(2 * gross * 0.2)])
})

test("mock Concierge reads the item from the message: SKU code first, specific words before 'shirt'", async () => {
  const { itemsIn } = await import("../src/inference/scripts/concierge.ts")
  assert.deepEqual(itemsIn("1 Boys' striped T-shirt (BOY-TSHIRT), thanks."), [{ sku: "BOY-TSHIRT", qty: 1 }])
  assert.deepEqual(itemsIn("A men's oxford shirt for my husband"), [{ sku: "MEN-SHIRT", qty: 1 }])
  assert.deepEqual(itemsIn("2 linen shirts please"), [{ sku: "KURTA-BLUE", qty: 2 }])
  assert.deepEqual(itemsIn("Hi! What do you sell?"), [])
})

test("scenario pacing: customers arrive one by one; player amounts resolve against the order", async () => {
  const { amountOf } = await import("../src/world/player.ts")
  for (const id of ["in", "rs"]) {
    const sc = (await import(`../src/world/scenarios/${id}.ts`)).default
    const arrivals = sc.customers.map((c: { arriveAtMs: number }) => c.arriveAtMs)
    assert.equal(new Set(arrivals).size, arrivals.length, `${id}: two customers arrive at the same moment`)
  }
  const order: Order = { orderId: "MD-1", chatId: "c", items: [], due: rsd(1_000_050), status: "open", createdAt: 0, version: 1, source: "t" }
  assert.equal(amountOf("half", order).minor, 500_000) // whole currency units
  assert.equal(amountOf("rest", order, 500_000).minor, 500_050)
  assert.equal(amountOf("due", order).minor, 1_000_050)
  assert.equal(amountOf(990_000, order).minor, 990_000)
})

test("price: India GST 2.0 per-piece slabs (5% ≤ ₹2,500, 18% above), delivery at the principal rate, sums exact", () => {
  const { config } = loadConfig("in")
  const inr = (n: number) => money(n, "INR")
  const catalog = { version: "t", items: [
    { sku: "A", name: "₹2,500", priceMinor: 250000 }, { sku: "B", name: "₹2,626", priceMinor: 262600 }, { sku: "E", name: "₹2,625", priceMinor: 262500 },
    { sku: "C", name: "₹1,000", priceMinor: 100000 }, { sku: "DELIVERY-METRO", name: "Delivery", priceMinor: 9900, category: "delivery" },
  ] }
  const rates = (items: { sku: string; qty: number }[]) => price(items, catalog, config).byRate.map((g) => g.rateBp)
  assert.deepEqual(rates([{ sku: "A", qty: 1 }]), [500])
  assert.deepEqual(rates([{ sku: "B", qty: 1 }]), [1800]) // ₹2,626 incl. = ₹2,500.95 before tax → 18%
  assert.deepEqual(rates([{ sku: "E", qty: 1 }]), [500]) // ₹2,625 incl. = exactly ₹2,500 before tax → 5% (the limit is on the pre-tax value)
  assert.deepEqual(rates([{ sku: "C", qty: 3 }]), [500]) // slab is per piece: 3 × ₹1,000 = ₹3,000 stays 5%
  const a = price([{ sku: "A", qty: 1 }], catalog, config)
  assert.deepEqual(a.tax, inr(Math.round((250000 * 500) / 10500))) // ₹119.05
  const b = price([{ sku: "B", qty: 1 }], catalog, config)
  assert.deepEqual(b.tax, inr(Math.round((262600 * 1800) / 11800))) // ₹400.58
  // Mixed order + delivery: delivery follows the highest-value goods line (B, 18%).
  const m = price([{ sku: "C", qty: 1 }, { sku: "B", qty: 1 }, { sku: "DELIVERY-METRO", qty: 1 }], catalog, config)
  assert.deepEqual(m.byRate.map((g) => [g.rateBp, g.tax.minor]), [[500, Math.round((100000 * 500) / 10500)], [1800, Math.round(((262600 + 9900) * 1800) / 11800)]])
  assert.equal(m.total.minor, 100000 + 262600 + 9900)
  assert.equal(m.subtotal.minor + m.tax.minor, m.total.minor)
  assert.equal(m.byRate.reduce((n, g) => n + g.net.minor + g.tax.minor, 0), m.total.minor)
  // Only goods line is C (5%) → delivery 5% too.
  assert.deepEqual(rates([{ sku: "C", qty: 1 }, { sku: "DELIVERY-METRO", qty: 1 }]), [500])
  assert.match(m.source, /500bp\/1800bp/)
})
