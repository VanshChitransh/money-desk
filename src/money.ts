import type { Currency, Money } from "./contracts.ts"

/** The only way to build Money: integer minor units, never floats. */
export const money = (minor: number, currency: Currency): Money => {
  if (!Number.isSafeInteger(minor)) throw new Error(`money must be integer minor units, got ${minor}`)
  return { minor, currency }
}

const same = (a: Money, b: Money) => {
  if (a.currency !== b.currency) throw new Error(`currency mismatch: ${a.currency} vs ${b.currency}`)
}

export const add = (a: Money, b: Money): Money => (same(a, b), money(a.minor + b.minor, a.currency))
export const sub = (a: Money, b: Money): Money => (same(a, b), money(a.minor - b.minor, a.currency))
export const eq = (a: Money, b: Money): boolean => a.currency === b.currency && a.minor === b.minor
export const zero = (currency: Currency): Money => money(0, currency)
export const sum = (xs: Money[], currency: Currency): Money => xs.reduce(add, zero(currency))

/** "4.999,00 RSD" / "₹4,999.00". Display only — never parse this back. */
export const format = (m: Money, locale = m.currency === "INR" ? "en-IN" : "sr-RS"): string =>
  new Intl.NumberFormat(locale, { style: "currency", currency: m.currency }).format(m.minor / 100)
