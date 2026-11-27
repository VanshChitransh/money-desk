// W2 Stock & catalogue (Arjun / Stefan): stock per colour + size, colours list, product from a live screenshot,
// and the sync reservation the front desk's create_order uses (last piece to two buyers → exactly one wins).
import type { Fact, MarketCatalog, Product } from "../../contracts.ts"
import { format, money } from "../../money.ts"
import { config, fn, inventoryCatalog, makeSpecialist } from "../staff.ts"

const lc = (s?: string | null) => (s ?? "").trim().toLowerCase()

/** Live stock. Every read and the check-and-decrement in reserve() are sync, so no await can split them. */
export class Inventory {
  private items: Product[]
  /** Bumps on every reservation; lets callers that read before an await see that stock moved. */
  version = 0
  constructor(c: MarketCatalog = inventoryCatalog) {
    this.items = structuredClone(c.items)
  }
  get(sku: string): Product | undefined {
    return this.items.find((p) => p.sku === sku)
  }
  /** Pieces available for that colour (or all colours), capped by the size's stock when a size is named. */
  available(sku: string, colour?: string | null, size?: string | null): number {
    const p = this.get(sku)
    if (!p) return 0
    const c = colour ? p.colours.find((x) => lc(x.name) === lc(colour))?.stock ?? 0 : p.colours.reduce((n, x) => n + x.stock, 0)
    const s = size ? p.sizes.find((x) => lc(x.size) === lc(size))?.stock ?? 0 : Infinity
    return Math.min(c, s)
  }
  /**
   * Check + decrement in one sync block. Untracked skus (legacy catalog) are not limited.
   * colour omitted → takes from the first colour with stock.
   */
  reserve(sku: string, qty: number, colour?: string | null, size?: string | null): { ok: true; left: number; colour?: string; size?: string | null } | { ok: false; reason: string; left: number } {
    const p = this.get(sku)
    if (!p) return { ok: true, left: Infinity }
    const left = this.available(sku, colour, size)
    if (left < qty) return { ok: false, reason: left === 0 ? "sold out" : `only ${left} left`, left }
    const col = colour ? p.colours.find((x) => lc(x.name) === lc(colour))! : p.colours.find((x) => x.stock >= qty)!
    col.stock -= qty
    const sz = size ? p.sizes.find((x) => lc(x.size) === lc(size)) : undefined
    if (sz) sz.stock -= qty
    this.version++
    return { ok: true, left: left - qty, colour: col.name, size: sz?.size ?? null }
  }
  /** Pieces put aside per order, so a cancel / refund before dispatch puts them back on the shelf. */
  private held = new Map<string, { sku: string; qty: number; colour: string; size: string | null }[]>()
  hold(orderId: string, lines: { sku: string; qty: number; colour: string; size: string | null }[]): void {
    this.held.set(orderId, lines)
  }
  /** Back to stock (idempotent: a second call finds nothing held). Returns what went back. */
  release(orderId: string): { sku: string; qty: number; colour: string; size: string | null }[] {
    const lines = this.held.get(orderId) ?? []
    this.held.delete(orderId)
    for (const l of lines) {
      const p = this.get(l.sku)
      const col = p?.colours.find((x) => x.name === l.colour)
      if (col) col.stock += l.qty
      const sz = l.size ? p?.sizes.find((x) => x.size === l.size) : undefined
      if (sz) sz.stock += l.qty
    }
    if (lines.length) this.version++
    return lines
  }
}

/** The shop's stock for this process (fresh per day: the UI runs each day in a new process). */
export let inventory = new Inventory()
export const resetInventory = (c?: MarketCatalog): Inventory => (inventory = new Inventory(c))

/** Mock vision: a live screenshot fixture names its sku; no sku = blurry. A live model would get the real image. */
function identify(image: string): { sku: string | null; name?: string; confidence: number } {
  let img: { sku?: string; caption?: string } = {}
  try {
    img = JSON.parse(image)
  } catch {}
  const p = img.sku ? inventory.get(img.sku) : undefined
  return p ? { sku: p.sku, name: p.name, confidence: 0.92 } : { sku: null, confidence: 0.2 }
}

export const stockAgent = makeSpecialist(
  "stock",
  `Tools: identify_from_screenshot (live screenshot / photo → sku), check_stock, list_colours. If the product can't be identified, say so and ask for a clearer screenshot or the product name. Mention price, colours and stock counts exactly as the tools give them.`,
  (ctx) => {
    const note = (...fs: Fact[]) => ctx.facts.push(...fs)
    const productFacts = (p: Product) => {
      note({ label: `price ${p.sku}`, value: p.priceMinor, source: `catalog.${inventoryCatalog.market}.json` })
      for (const c of p.colours) note({ label: `stock ${p.sku} ${c.name}`, value: inventory.available(p.sku, c.name), source: "check_stock" })
      for (const s of p.sizes) note({ label: `stock ${p.sku} size ${s.size}`, value: s.stock, source: "check_stock" })
    }
    return [
      fn("identify_from_screenshot", "Which product is in this live screenshot / photo? image = the attachment JSON.", { image: { type: "string" } }, ({ image }: { image: string }) => {
        const r = identify(image)
        if (r.sku) note({ label: "sku", value: r.sku, source: "identify_from_screenshot" })
        return r
      }),
      fn(
        "check_stock",
        "Stock for a product, optionally one colour and/or size. Returns price, every colour + size with pieces left.",
        { sku: { type: "string" }, colour: { type: ["string", "null"] }, size: { type: ["string", "null"] } },
        ({ sku, colour, size }: { sku: string; colour?: string | null; size?: string | null }) => {
          const p = inventory.get(sku)
          if (!p) return { error: `unknown sku ${sku}` }
          productFacts(p)
          note({ label: "sku", value: p.sku, source: "check_stock" })
          const asked = colour || size ? { colour: colour ?? null, size: size ?? null, piecesLeft: inventory.available(sku, colour, size) } : null
          if (asked) note({ label: `stock ${sku} asked`, value: asked.piecesLeft, source: "check_stock" })
          return {
            sku,
            name: p.name,
            fabric: p.fabric,
            price: { minor: p.priceMinor, display: format(money(p.priceMinor, config.currency), config.locale) },
            colours: p.colours.map((c) => ({ name: c.name, piecesLeft: inventory.available(sku, c.name) })),
            sizes: p.sizes.map((s) => ({ size: s.size, piecesLeft: s.stock })),
            asked,
          }
        },
      ),
      fn("list_colours", "Colour names of a product that are in stock right now.", { sku: { type: "string" } }, ({ sku }: { sku: string }) => {
        const p = inventory.get(sku)
        if (!p) return { error: `unknown sku ${sku}` }
        return { sku, inStock: p.colours.filter((c) => inventory.available(sku, c.name) > 0).map((c) => c.name), soldOut: p.colours.filter((c) => inventory.available(sku, c.name) === 0).map((c) => c.name) }
      }),
    ]
  },
  (q) => (/screenshot|photo|image/i.test(q) ? "Spotting the product in the screenshot + checking stock" : "Checking stock and colours"),
)
