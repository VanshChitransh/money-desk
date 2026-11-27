import type { Catalog, Config, LineItem, PriceResult } from "../contracts.ts"
import { money } from "../money.ts"

/**
 * C1: pure price calculator. Throws on unknown sku / bad qty (Concierge tool turns the throw into a tool error).
 * Rate per line: config.tax.slabs by UNIT price (first slab with unit ≤ upToMinor, or no upToMinor), else rateBp.
 *   India GST 2.0: 5% per piece ≤ ₹2,500, 18% above. Delivery lines (category "delivery" / DELIVERY-*) are part of a
 *   composite supply → the rate of the principal goods line (highest line value; first on a tie).
 * Rounding: lines are grouped by rate, ONE Math.round per rate group on integer minor units (half-up, all ≥ 0):
 *  - pricesIncludeTax: tax_r = round(gross_r·rate/(10000+rate)); net_r = gross_r − tax_r
 *  - else:             tax_r = round(net_r·rate/10000)
 *  total = Σ(net_r + tax_r) exactly. A single-rate market (Serbia) gets the same numbers as before (one group).
 */
export function price(items: LineItem[], catalog: Catalog, config: Config): PriceResult {
  if (items.length === 0) throw new Error("no items")
  const { rateBp, slabs, pricesIncludeTax, name } = config.tax
  const lines = items.map(({ sku, qty }) => {
    const item = catalog.items.find((i) => i.sku === sku)
    if (!item) throw new Error(`unknown sku ${sku}`)
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error(`bad qty ${qty} for ${sku}`)
    const delivery = item.category === "delivery" || sku.startsWith("DELIVERY-")
    // The slab limit is on the value BEFORE tax: with tax-inclusive prices, ₹2,625 incl. 5% is ₹2,500 net → still 5%.
    const under = (s: { upToMinor?: number; rateBp: number }) => s.upToMinor === undefined || (pricesIncludeTax ? item.priceMinor * 10000 <= s.upToMinor * (10000 + s.rateBp) : item.priceMinor <= s.upToMinor)
    const rate = slabs?.find(under)?.rateBp ?? rateBp
    return { amount: item.priceMinor * qty, rate, delivery }
  })
  const principal = lines.filter((l) => !l.delivery).reduce<(typeof lines)[number] | undefined>((a, l) => (!a || l.amount > a.amount ? l : a), undefined)
  const groups = new Map<number, number>()
  for (const l of lines) {
    const r = l.delivery ? (principal?.rate ?? rateBp) : l.rate
    groups.set(r, (groups.get(r) ?? 0) + l.amount)
  }
  const c = config.currency
  const byRate = [...groups].sort(([a], [b]) => a - b).map(([r, amt]) => {
    const tax = pricesIncludeTax ? Math.round((amt * r) / (10000 + r)) : Math.round((amt * r) / 10000)
    return { rateBp: r, net: money(pricesIncludeTax ? amt - tax : amt, c), tax: money(tax, c) }
  })
  const subtotal = byRate.reduce((n, g) => n + g.net.minor, 0)
  const tax = byRate.reduce((n, g) => n + g.tax.minor, 0)
  return {
    subtotal: money(subtotal, c),
    tax: money(tax, c),
    total: money(subtotal + tax, c),
    byRate,
    source: `${catalog.version} + ${name} ${byRate.map((g) => `${g.rateBp}bp`).join("/")} ${pricesIncludeTax ? "incl" : "excl"} (${config.tax.source})`,
  }
}

/** "5%" or "5%/18%" for a price split. */
export const ratesText = (byRate: PriceResult["byRate"]): string => byRate.map((g) => `${g.rateBp / 100}%`).join("/")
