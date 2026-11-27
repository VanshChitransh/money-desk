import type { Catalog, Config, CountryCode } from "./contracts.ts"
import { catalogOf, configOf, loadMarket, marketId } from "./market.ts"

/**
 * Legacy view of the active market (Round 2, I1): MARKET env ("in" default | "rs"; COUNTRY alias) → config/markets/<id>.json
 * + config/catalog.<id>.json. Every agent that still calls loadConfig() now sees the same shop, prices and currency as
 * market.ts, so staff names, stock and money agree.
 */
export function loadConfig(country?: CountryCode): { config: Config; catalog: Catalog } {
  const { market, catalog } = loadMarket(marketId(country))
  return { config: configOf(market), catalog: catalogOf(market, catalog) }
}
