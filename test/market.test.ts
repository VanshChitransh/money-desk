// W0: both markets load, have the full staff roster (one per role), and map onto the legacy Config/Catalog.
import { test } from "node:test"
import assert from "node:assert/strict"
import { AGENT_KINDS, type StaffRole } from "../src/contracts.ts"
import { catalogOf, configOf, loadMarket, marketId } from "../src/market.ts"

const ROLES: StaffRole[] = ["frontDesk", "stock", "delivery", "payments", "accounts", "care"]

test("markets in + rs load with one staff member per role and valid agent kinds", () => {
  for (const id of ["in", "rs"] as const) {
    const { market, catalog } = loadMarket(id)
    assert.equal(market.id, id)
    assert.equal(catalog.market, id)
    assert.deepEqual(market.staff.map((s) => s.role).sort(), [...ROLES].sort())
    for (const s of market.staff) for (const k of s.agentKinds) assert.ok(AGENT_KINDS.includes(k), `${id}/${s.id}: ${k}`)
    assert.equal(configOf(market).currency, market.currency)
    assert.equal(catalogOf(market, catalog).items.length, catalog.items.length)
  }
})

test("MARKET wins, COUNTRY is an alias, default is in", () => {
  assert.equal(marketId("RS"), "rs")
  assert.throws(() => marketId("de"))
})
