// market.ts — Round 2 market loader (W0). One market = shop + staff roster + delivery + policies + catalog with stock.
// MARKET env ("in" default | "rs"); COUNTRY is accepted as an alias. Until I1 wires it in, src/config.ts (COUNTRY, default rs)
// still drives the running demo, so the current scenario is unchanged.
import { readFileSync } from "node:fs"
import type { Catalog, Config, Market, MarketCatalog, MarketId, Product, StaffMember, StaffRole } from "./contracts.ts"

const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(`../config/${file}`, import.meta.url), "utf8"))

export const marketId = (raw = process.env.MARKET ?? process.env.COUNTRY ?? "in"): MarketId => {
  const id = raw.toLowerCase()
  if (id !== "in" && id !== "rs") throw new Error(`MARKET must be in|rs, got ${raw}`)
  return id
}

export function loadMarket(id: MarketId = marketId()): { market: Market; catalog: MarketCatalog } {
  return { market: read<Market>(`markets/${id}.json`), catalog: read<MarketCatalog>(`catalog.${id}.json`) }
}

/** Legacy Config view of a market, for price() / money formatting / existing agents. */
export const configOf = (m: Market): Config => ({ country: m.id, currency: m.currency, locale: m.locale, language: m.language, paymentMethod: m.payment.qrName, tax: m.tax })

/** Legacy Catalog view (sizes as names), for price() and the current Concierge. */
export const catalogOf = (m: Market, c: MarketCatalog): Catalog => ({
  version: c.version,
  shop: { name: m.shop.name, tagline: m.shop.tagline },
  items: c.items.map((p: Product) => ({ sku: p.sku, name: p.name, priceMinor: p.priceMinor, category: p.category, image: p.image, sizes: p.sizes.map((s) => s.size), description: p.description })),
})

export const staffByRole = (m: Market, role: StaffRole): StaffMember => m.staff.find((s) => s.role === role)!
