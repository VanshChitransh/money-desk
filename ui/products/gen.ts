// Generates every product image (per colour) + a live-stream phone screenshot per product/colour, for both markets.
// Run: npx tsx ui/products/gen.ts   (reads config/catalog.{in,rs}.json + config/markets/*.json; offline, no deps)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { liveShot, product, esc, type Look, type Kind, type Pattern } from "./draw.ts"

type Item = { sku: string; name: string; priceMinor: number; image: string; colours: { name: string; hex: string; stock: number }[]; liveShownAt?: { channel: string; liveTitle: string; time: string } }
type Style = { kind: Kind; pattern: Pattern; border: string; accent: string; sheen?: boolean; sheer?: boolean; borderFromColour?: Record<string, string> }

const GOLD = "#d4a017", ZARI = "#f2c94c", SILVER = "#c9ccd3"
/** How each SKU is drawn; body colour comes from the catalog colour. */
const STYLE: Record<string, Style> = {
  // India · Meera Sarees
  "SAREE-BANARASI": { kind: "saree", pattern: "butti", border: GOLD, accent: ZARI, sheen: true, borderFromColour: { Gold: "#7b1030" } },
  "SAREE-KANJEEVARAM": { kind: "saree", pattern: "zari", border: "#7b1030", accent: ZARI, sheen: true, borderFromColour: { "Peacock blue": "#c2185b", "Rani pink": "#0b5d3b" } },
  "SAREE-GEORGETTE": { kind: "saree", pattern: "floral", border: "#6b4f8a", accent: "#ffffff", sheer: true },
  "SAREE-CHIFFON": { kind: "saree", pattern: "plain", border: SILVER, accent: "#ffffff", sheer: true },
  "SAREE-COTTON-TANT": { kind: "saree", pattern: "checks", border: "#c62828", accent: "#c62828", borderFromColour: { Mustard: "#2e3a87", Indigo: "#f5f1e6" } },
  "SAREE-ORGANZA": { kind: "saree", pattern: "floral", border: "#e6a4b4", accent: "#d9467a", sheer: true },
  "SAREE-CHANDERI": { kind: "saree", pattern: "butti", border: GOLD, accent: ZARI, sheen: true },
  "SAREE-BANDHANI": { kind: "saree", pattern: "bandhani", border: GOLD, accent: "#fff3d6" },
  "SAREE-LINEN": { kind: "saree", pattern: "stripes", border: SILVER, accent: "#ffffff" },
  "SAREE-SATIN": { kind: "saree", pattern: "plain", border: SILVER, accent: "#ffffff", sheen: true },
  "KURTA-SET": { kind: "kurta", pattern: "butti", border: "#ffffff", accent: "#7a3b2e" },
  "KURTA-CHIKANKARI": { kind: "kurta", pattern: "chikan", border: "#ffffff", accent: "#ffffff" },
  "LEHENGA-BRIDAL": { kind: "lehenga", pattern: "zari", border: GOLD, accent: ZARI, sheen: true },
  "LEHENGA-GEORGETTE": { kind: "lehenga", pattern: "sequin", border: SILVER, accent: "#ffffff" },
  "DUPATTA-BANARASI": { kind: "dupatta", pattern: "butti", border: GOLD, accent: ZARI, sheen: true },
  "DUPATTA-PHULKARI": { kind: "dupatta", pattern: "floral", border: "#e91e63", accent: "#ffd54f" },
  // Serbia · Lana Moda
  "DRESS-MIDI": { kind: "dress", pattern: "polka", border: "#1b1b1f", accent: "#ffffff", borderFromColour: { Emerald: "#e9c46a" } },
  "DRESS-SATIN": { kind: "dress", pattern: "plain", border: "#1b1b1f", accent: "#ffffff", sheen: true, borderFromColour: { Black: "#6b6b6b" } },
  "DRESS-KNIT": { kind: "dress", pattern: "knit", border: "#5b4128", accent: "#ffffff" },
  "DRESS-SEQUIN": { kind: "dress", pattern: "sequin", border: "#3a3a3a", accent: "#ffffff", sheen: true },
  "DRESS-LINEN": { kind: "dress", pattern: "stripes", border: "#ffffff", accent: "#ffffff" },
  "BLOUSE-SILK": { kind: "blouse", pattern: "plain", border: "#d8c3a5", accent: "#d8c3a5", sheen: true },
  "BLOUSE-VEZ": { kind: "blouse", pattern: "chikan", border: "#c62828", accent: "#c62828", borderFromColour: { "Ecru with blue": "#1f4e9c" } },
  "CARDIGAN-KNIT": { kind: "cardigan", pattern: "knit", border: "#8a6a3a", accent: "#8a6a3a" },
  "COAT-WOOL": { kind: "coat", pattern: "plain", border: "#3d2b1f", accent: "#3d2b1f", borderFromColour: { Black: "#555555" } },
  "COAT-TRENCH": { kind: "coat", pattern: "plain", border: "#7a6648", accent: "#2b2b2b" },
  "SCARF-SILK": { kind: "scarf", pattern: "floral", border: "#e9c46a", accent: "#f4a261", sheen: true },
  "SCARF-WOOL": { kind: "scarf", pattern: "checks", border: "#2b2b2b", accent: "#1b1b1f" },
}

export const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const dir = new URL("./", import.meta.url)
const read = (f: string) => JSON.parse(readFileSync(new URL(`../../config/${f}`, import.meta.url), "utf8"))
mkdirSync(new URL("live/", dir), { recursive: true })

const CHANNEL: Record<string, string> = { instagram: "Instagram Live", facebook: "Facebook Live", youtube: "YouTube Live" }
const CHAT: Record<string, [string, string][]> = {
  in: [["priya_k", "price plz?"], ["meena.r", "blue me hai?"], ["shalu_23", "so pretty 😍"]],
  rs: [["jeca_bg", "cena?"], ["milica.ns", "ima li M?"], ["ana_m", "predivno 😍"]],
}
const sheet: Record<string, string[]> = { in: [], rs: [] }

for (const m of ["in", "rs"] as const) {
  const market = read(`markets/${m}.json`)
  const items: Item[] = read(`catalog.${m}.json`).items
  const handle = m === "in" ? "@meera.sarees.live" : "@lanamoda.boutique"
  const fmt = (minor: number) => new Intl.NumberFormat(market.locale, { style: "currency", currency: market.currency, maximumFractionDigits: 0 }).format(minor / 100)
  items.forEach((it, n) => {
    const st = STYLE[it.sku]
    if (!st) throw new Error(`no STYLE for ${it.sku}`)
    const lookOf = (c: Item["colours"][number]): Look => ({ kind: st.kind, pattern: st.pattern, body: c.hex, border: st.borderFromColour?.[c.name] ?? st.border, accent: st.accent, sheen: st.sheen, sheer: st.sheer })
    const shot = (c: Item["colours"][number]) =>
      liveShot(lookOf(c), {
        handle, platform: CHANNEL[it.liveShownAt?.channel ?? "instagram"], live: (it.liveShownAt?.liveTitle ?? "Live").split(" · ").pop()!,
        viewers: ["1.2K", "864", "2.4K", "517", "1.9K"][n % 5], whatsapp: `WhatsApp to order: ${market.shop.whatsappNumber.replace(" number)", ")")}`,
        tag: `#${n + 1} ${it.name}`, tag2: `${c.name} · ${fmt(it.priceMinor)}`, comments: CHAT[m], label: `Live screenshot: ${it.name}, ${c.name}`,
      })
    const main = it.colours.find((c) => c.stock > 0) ?? it.colours[0]
    for (const c of it.colours) {
      writeFileSync(new URL(`${it.sku}--${slug(c.name)}.svg`, dir), product(lookOf(c), `${it.name}, ${c.name}`))
      writeFileSync(new URL(`live/${it.sku}--${slug(c.name)}.svg`, dir), shot(c))
      sheet[m].push(`<figure><img src="${it.sku}--${slug(c.name)}.svg" alt=""><figcaption><b>${esc(it.name)}</b> · ${esc(c.name)}<small>${it.sku} · ${c.stock ? `${c.stock} in stock` : "<em>sold out</em>"}</small></figcaption></figure>`)
    }
    writeFileSync(new URL(`${it.sku}.svg`, dir), product(lookOf(main), it.name))
    writeFileSync(new URL(`live/${it.sku}.svg`, dir), shot(main))
    sheet[m].push(`<figure class="live"><img src="live/${it.sku}.svg" alt=""><figcaption><b>Live screenshot</b><small>${it.sku}</small></figcaption></figure>`)
  })
}

writeFileSync(
  new URL("preview.html", dir),
  `<!doctype html><meta charset="utf-8"><title>Product images</title>
<style>body{font:13px system-ui,sans-serif;margin:24px;background:#fff;color:#252525}h1{color:#0f3b35}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
figure{margin:0;border:1px solid #e5e5e5;border-radius:10px;overflow:hidden}img{width:100%;display:block}figcaption{padding:6px 8px;display:grid;gap:2px}small{color:#737373}em{color:#c92a2a;font-style:normal}figure.live{background:#222;color:#eee}</style>
<h1>India · Meera Sarees</h1><div class="grid">${sheet.in.join("")}</div><h1>Serbia · Lana Moda</h1><div class="grid">${sheet.rs.join("")}</div>
<p><small>Generated by ui/products/gen.ts. Simulated shop, demo images.</small></p>\n`,
)
console.log(`images: in ${sheet.in.length}, rs ${sheet.rs.length} (incl. live screenshots)`)
