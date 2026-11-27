// Browser stand-in for node:fs: src/market.ts reads config JSON by URL, here it comes from the bundle.
import inMarket from "../../config/markets/in.json"
import rsMarket from "../../config/markets/rs.json"
import inCatalog from "../../config/catalog.in.json"
import rsCatalog from "../../config/catalog.rs.json"

const FILES: Record<string, unknown> = { "markets/in.json": inMarket, "markets/rs.json": rsMarket, "catalog.in.json": inCatalog, "catalog.rs.json": rsCatalog }

export function readFileSync(u: URL | string): string {
  const key = Object.keys(FILES).find((k) => String(u).endsWith(`/config/${k}`))
  if (!key) throw new Error(`not bundled for the browser: ${u}`)
  return JSON.stringify(FILES[key])
}
