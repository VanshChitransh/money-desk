// W1: scripted scenarios only reference real catalog data, cover every money story, and every product has its images.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { loadMarket } from "../src/market.ts"
import { missingStories, type Scenario } from "../src/world/script-types.ts"
import inScenario, { bankPayerName as inBank } from "../src/world/scenarios/in.ts"
import rsScenario, { bankPayerName as rsBank } from "../src/world/scenarios/rs.ts"

const ui = (p: string) => new URL(`../ui/${p}`, import.meta.url)
const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

for (const [s, bank] of [[inScenario, inBank], [rsScenario, rsBank]] as [Scenario, Record<string, string>][]) {
  test(`scenario ${s.market}: stories, catalog refs, delivery zones, images`, () => {
    const { market, catalog } = loadMarket(s.market)
    assert.deepEqual(missingStories(s), [])
    assert.ok(s.customers.length >= 8 && s.customers.length <= 16)
    assert.equal(new Set(s.customers.map((c) => c.id)).size, s.customers.length)
    const prefixes = market.delivery.zones.flatMap((z) => z.postalPrefixes)
    const cities = market.delivery.zones.flatMap((z) => z.cities)
    for (const c of s.customers) {
      assert.ok(cities.includes(c.city), `${c.id}: city ${c.city} not in a delivery zone`)
      if (c.steps.some((st) => st.kind === "pay")) assert.ok(bank[c.id], `${c.id}: no bank payer name`)
      for (const st of c.steps) {
        if ("sku" in st && st.sku) assert.ok(catalog.items.some((i) => i.sku === st.sku), `${c.id}: unknown sku ${st.sku}`)
        if (st.kind === "askStock") {
          const p = catalog.items.find((i) => i.sku === st.sku)!
          if (st.colour) assert.ok(p.colours.some((x) => x.name === st.colour), `${c.id}: colour ${st.colour}`)
          if (st.size) assert.ok(p.sizes.some((x) => x.size === st.size), `${c.id}: size ${st.size}`)
        }
        if (st.kind === "askDelivery" && /^\d+$/.test(st.place)) assert.ok(prefixes.some((p) => st.place.startsWith(p)), `${c.id}: no zone for ${st.place}`)
      }
    }
    // The unreferenced transfer must look like another open order (same product price) or the owner has nothing to decide.
    const firstSku = (id: string) => (s.customers.find((c) => c.id === id)!.steps.find((st) => "sku" in st && st.sku) as { sku: string }).sku
    const unref = s.customers.find((c) => c.story === "unreferenced_transfer")!
    assert.ok(s.customers.some((c) => c !== unref && firstSku(c.id) === firstSku(unref.id)), "no look-alike order for the unreferenced transfer")
    for (const i of catalog.items) {
      assert.ok(existsSync(ui(i.image)) && existsSync(ui(`products/live/${i.sku}.svg`)), `${i.sku}: image missing (npx tsx ui/products/gen.ts)`)
      for (const col of i.colours) assert.ok(existsSync(ui(`products/${i.sku}--${slug(col.name)}.svg`)), `${i.sku} ${col.name}: colour image missing`)
    }
  })
}
