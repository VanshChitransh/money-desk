// W2 Delivery (Ravi / Jovan): city or pincode → zone, days, fee, COD. Data: market.delivery.
import { format, money } from "../../money.ts"
import { toMinor } from "../../guards/fact-checker.ts"
import { config, deliverySku, fn, makeSpecialist, market } from "../staff.ts"

/** Zone for a city name or a pincode / postal code (prefix match). Unknown → market.delivery.otherwise. */
export function zoneFor(place: string) {
  const p = place.trim().toLowerCase()
  const digits = p.replace(/\D/g, "")
  const z = market.delivery.zones.find((z) => z.cities.some((c) => c.toLowerCase() === p || p.includes(c.toLowerCase())) || (digits.length >= 5 && z.postalPrefixes.some((x) => digits.startsWith(x))))
  return z ? { zone: z.name, days: z.days, feeMinor: z.feeMinor, cod: z.cod, known: true } : { zone: "other", ...market.delivery.otherwise, known: false }
}
/** Order line for the courier charge (undefined when delivery is free). */
export const deliveryLine = (place: string) => {
  const z = zoneFor(place)
  return z.feeMinor > 0 ? { sku: deliverySku(z.zone), qty: 1, colour: null, size: null } : undefined
}

// ponytail: the demo evening is a fixed weekday (the shop clock has times, not dates); make it a market field if a demo needs another day.
export const SHOP_WEEKDAY = 2 // Tuesday evening, after the 8 PM live
const WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
const WEEK_SR = ["nedelj", "ponedelj", "utor", "sred", "četvrt", "petak", "subot"]
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)

/** "can it come by saturday / today?" against the zone's days, counted from tonight. */
export function byWhen(asked: string, days: string) {
  const a = asked.toLowerCase()
  const range = /^(\d+)(?:\s*[–-]\s*(\d+))?/.exec(days)
  const min = range ? Number(range[1]) : 0 // "same day if paid before 6 PM"
  const max = range ? Number(range[2] ?? range[1]) : 0
  const cutoff = /before (.+)$/.exec(days)?.[1]
  const offset = /today|aaj|danas/.test(a) ? 0 : /tomorrow|kal\b|sutra/.test(a) ? 1
    : (() => { const d = WEEK.findIndex((w, i) => a.includes(w) || a.includes(w.slice(0, 3) + " ") || a.includes(WEEK_SR[i]!)); return d < 0 ? -1 : ((d - SHOP_WEEKDAY + 7) % 7 || 7) })()
  if (offset < 0) return undefined
  const day = (n: number) => cap(WEEK[(SHOP_WEEKDAY + n) % 7]!)
  // The shop answers in the evening, after any same-day cut-off: same-day zones deliver tomorrow.
  const first = range ? min : 1
  const last = range ? max : 1
  return {
    asked: offset === 0 ? "today" : offset === 1 ? "tomorrow" : day(offset),
    verdict: offset >= last ? "yes" : offset >= first ? "maybe" : "no",
    earliest: first === 1 ? "tomorrow" : day(first),
    latest: last === 1 ? "tomorrow" : day(last),
    cutoff: cutoff ?? null,
  }
}

export const deliveryAgent = makeSpecialist(
  "delivery",
  `Tool: check_delivery(place, by) with the city or pincode/postal code from the question, and the day the customer needs it ("saturday", "today") or null. If no place is given, ask the customer for their city or pincode. Say days, fee (or "free") and whether cash on delivery is possible; if they asked about a day, say yes / maybe / no from the tool's "by".`,
  (ctx) => [
    fn("check_delivery", `Courier zone for a city or ${market.id === "in" ? "6-digit pincode" : "postal code"}: days, fee, COD, and whether it can arrive by a day.`, { place: { type: "string" }, by: { type: ["string", "null"] } }, ({ place, by }: { place: string; by?: string | null }) => {
      const z = zoneFor(String(place))
      ctx.facts.push(
        { label: `delivery days ${z.zone}`, value: z.days, source: "check_delivery" },
        { label: `delivery fee ${z.zone}`, value: z.feeMinor, source: "check_delivery" },
        { label: "place", value: String(place), source: "customer" }, // a pincode is not an amount
      )
      // The COD rule (limit, COD charge) may be repeated with its numbers.
      const codRule = market.policies.cod.text
      for (const tok of codRule.match(/\d[\d.,]*\d|\d/g) ?? []) {
        const minor = toMinor(tok, config.locale)
        if (minor !== null) ctx.facts.push({ label: "cod amount", value: minor, source: `markets/${market.id}.json policies.cod` })
      }
      return { place, zone: z.zone, courier: market.delivery.courier, days: z.days, fee: { minor: z.feeMinor, display: format(money(z.feeMinor, config.currency), config.locale) }, free: z.feeMinor === 0, cod: z.cod, codRule, knownArea: z.known, by: by ? byWhen(by, z.days) ?? null : null }
    }),
  ],
  () => "Checking delivery days, fee and COD",
)
