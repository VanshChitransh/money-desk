// npm run selftest — run each market headless and compare every customer against its answer key (expected/<market>.json).
// Exit code is the verdict: 0 only if every field of every customer matches, the story check passes and the books reconcile.
// One market per process (agents read MARKET at import), so the no-arg entry spawns itself once per market.
//
// Headless owner: nobody clicks. Every match.needs_human approval stays pending (owner.awaiting) and its money stays held in
// Unmatched cash; nothing ships on it and nothing is refunded from it. Handoffs to the owner (wholesale, exchange, return) are
// recorded and left for the owner. That is the deterministic owner behaviour the answer key assumes.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { ACCOUNTS, EVENTS, type MarketId } from "./contracts.ts"
import { runScenario, staffLog } from "./main.ts"
import { marketId } from "./market.ts"
import { resolveRuntime } from "./runtime.ts"
import { buildReport } from "./output/report.ts"
import type { Notebook } from "./notebook/notebook.ts"
import type { Scenario } from "./world/script-types.ts"

/** One customer at close of day. Amounts in minor units (paise / para). */
export type Row = {
  trouble: string
  order: string | null // last order status, null = never ordered
  due: number
  received: number // bank feed credits from this payer
  booked: number // matched to their order
  refunded: number // paid back out of the bank for their order
  held: number // received but not booked to any order (waits for the owner)
  shipped: boolean
  toOwner: boolean
  ownerWhy: string[] // "payment_held" (money the Matcher could not pin) + "<role>:handoff" (staff handed the chat to the owner)
  flags: string[] // money/safety events seen in this chat
}
export type AnswerKey = { market: MarketId; currency: string; headlessOwner: string; customers: Record<string, Row & { name: string; note: string }> }

const FLAGS = [EVENTS.claimUnverified, EVENTS.amountMismatch, EVENTS.matchNeedsHuman, EVENTS.refundRequested, "refund.after_ship"]

/** What actually happened to each scripted customer, read from the final Notebook + staff log. */
export function actualRows(nb: Notebook, scenario: Scenario, bankPayerName: Record<string, string>): Record<string, Row> {
  const log = nb.log.all()
  const rows: Record<string, Row> = {}
  for (const c of scenario.customers) {
    const o = nb.orders.byChat(c.id).at(-1)
    const orderIds = new Set(nb.orders.byChat(c.id).map((x) => x.orderId))
    const pays = nb.payments.all().filter((p) => p.payerName === (bankPayerName[c.id] ?? c.name))
    const payIds = new Set(pays.map((p) => p.paymentId))
    const refundedHeld = new Set(log.filter((e) => e.action === "books.refund_held").map((e) => e.refs.paymentId))
    const mine = (e: (typeof log)[number]) => e.refs.chatId === c.id || payIds.has(e.refs.paymentId ?? "") || orderIds.has(e.refs.orderId ?? "")
    const held = pays.filter((p) => !nb.matches.byPayment(p.paymentId) && !refundedHeld.has(p.paymentId))
    const handoffs = staffLog.filter((e) => e.type === EVENTS.staffTask && e.payload.chatId === c.id && e.payload.status === "handoff" && e.payload.toStaffId === "owner").map((e) => `${e.payload.role}:handoff`)
    const ownerWhy = [...new Set([...(log.some((e) => e.action === EVENTS.matchNeedsHuman && payIds.has(e.refs.paymentId ?? "")) ? ["payment_held"] : []), ...handoffs])].sort()
    rows[c.id] = {
      trouble: c.story ?? "none",
      order: o?.status ?? null,
      due: o?.due.minor ?? 0,
      received: pays.reduce((n, p) => n + p.amount.minor, 0),
      booked: o ? nb.matchedTo(o.orderId) : 0,
      refunded: nb.ledger.entries().filter((e) => e.credit === ACCOUNTS.bank && !e.paymentId && orderIds.has(e.orderId ?? "")).reduce((n, e) => n + e.amount.minor, 0),
      held: held.reduce((n, p) => n + p.amount.minor, 0),
      shipped: !!o && nb.shipments.has(o.orderId),
      toOwner: ownerWhy.length > 0,
      ownerWhy,
      flags: [...new Set(log.filter((e) => FLAGS.includes(e.action) && mine(e)).map((e) => e.action))].sort(),
    }
  }
  return rows
}

const FIELDS = ["trouble", "order", "due", "received", "booked", "refunded", "held", "shipped", "toOwner", "ownerWhy", "flags"] as const
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Precision/recall of a yes/no prediction over chats. NaN-free: empty sets count as 1. */
export const pr = (pred: Set<string>, truth: Set<string>) => {
  const tp = [...pred].filter((x) => truth.has(x)).length
  return { tp, fp: pred.size - tp, fn: truth.size - tp }
}
const ratio = (n: number, d: number) => (d === 0 ? 1 : n / d)
export const fmtPr = (c: { tp: number; fp: number; fn: number }) => `precision ${ratio(c.tp, c.tp + c.fp).toFixed(2)} · recall ${ratio(c.tp, c.tp + c.fn).toFixed(2)} (tp ${c.tp}, fp ${c.fp}, fn ${c.fn})`

export function loadAnswerKey(id: MarketId): AnswerKey {
  return JSON.parse(readFileSync(new URL(`../expected/${id}.json`, import.meta.url), "utf8"))
}

/** Compare a finished run with the answer key. mismatches = "chat.field: expected X, got Y" (plus any chat missing on either side). */
export function compare(key: AnswerKey, actual: Record<string, Row>) {
  const mismatches: string[] = []
  const table: string[] = []
  for (const id of new Set([...Object.keys(key.customers), ...Object.keys(actual)])) {
    const e = key.customers[id], a = actual[id]
    if (!e || !a) { mismatches.push(`${id}: ${e ? "not in the run" : "not in the answer key"}`); continue }
    const bad = FIELDS.filter((f) => !same(e[f], a[f]))
    for (const f of bad) mismatches.push(`${id}.${f}: expected ${JSON.stringify(e[f])}, got ${JSON.stringify(a[f])}`)
    table.push(`${bad.length ? "✗" : "✓"} ${id.padEnd(16)} ${e.trouble.padEnd(22)} ${FIELDS.map((f) => `${bad.includes(f) ? "✗" : "✓"}${f}`).join(" ")}`)
  }
  const set = (rows: Record<string, Partial<Row>>, f: (r: Partial<Row>) => boolean) => new Set(Object.keys(rows).filter((k) => f(rows[k]!)))
  const owner = pr(set(actual, (r) => !!r.toOwner), set(key.customers, (r) => !!r.toOwner))
  const fake = pr(set(actual, (r) => !!r.flags?.includes(EVENTS.claimUnverified)), set(key.customers, (r) => r.trouble === "fake_screenshot"))
  return { mismatches, table, owner, fake }
}

/** One market in this process (MARKET env must already name it: agents read it at import). */
export async function selftestMarket(id: MarketId = marketId()) {
  const key = loadAnswerKey(id)
  // Set here, not at the top: imports are hoisted and main.ts already filled TIME_SCALE with the demo pace (0.2).
  process.env.TIME_SCALE = process.env.SELFTEST_TIME_SCALE ?? "0.05"
  process.env.LATENCY_MS = process.env.SELFTEST_LATENCY_MS ?? "20"
  const log = console.log
  console.log = () => {} // the lanes; we print our own table
  let run
  try { run = await runScenario({ market: id }) } finally { console.log = log }
  const nb = resolveRuntime().state as Notebook
  const { bankPayerName } = await import(`./world/scenarios/${id}.ts`)
  const story = run.problems // the same STORY CHECK as npm run demo (check() inside runScenario)
  const reconciled = buildReport(nb).reconciled
  const cmp = compare(key, actualRows(nb, run.scenario, bankPayerName ?? {}))
  const ok = cmp.mismatches.length === 0 && story.length === 0 && reconciled
  return { id, ok, story, reconciled, ...cmp }
}

function print(r: Awaited<ReturnType<typeof selftestMarket>>) {
  console.log(`\n── selftest ${r.id} ── answer key expected/${r.id}.json`)
  for (const l of r.table) console.log(`  ${l}`)
  for (const m of r.mismatches) console.log(`  MISMATCH ${m}`)
  console.log(`  needs the owner: ${fmtPr(r.owner)}`)
  console.log(`  fake caught:     ${fmtPr(r.fake)}`)
  console.log(`  story check:     ${r.story.length ? `FAILED: ${r.story.join("; ")}` : "OK"}`)
  console.log(`  reconciliation:  ${r.reconciled ? "OK" : "NOT OK"}`)
  console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.id}`)
  console.log(`SELFTEST_JSON ${JSON.stringify({ id: r.id, ok: r.ok, owner: r.owner, fake: r.fake })}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  setTimeout(() => { console.error("WATCHDOG: selftest did not finish in 300 s"); process.exit(2) }, 300_000).unref()
  const one = process.argv[2] as MarketId | undefined
  if (one) {
    const r = await selftestMarket(one)
    print(r)
    process.exit(r.ok ? 0 : 1)
  }
  const sum = (a: any, b: any) => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn })
  let owner = { tp: 0, fp: 0, fn: 0 }, fake = owner, ok = true
  for (const id of ["in", "rs"] as const) {
    const child = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), id], { env: { ...process.env, MARKET: id }, encoding: "utf8" })
    process.stdout.write(child.stdout.split("\n").filter((l) => !l.startsWith("SELFTEST_JSON")).join("\n"))
    const res = child.stdout.split("\n").find((l) => l.startsWith("SELFTEST_JSON"))
    if (child.status !== 0 || !res) { ok = false; process.stderr.write(child.stderr) }
    if (res) { const j = JSON.parse(res.slice(14)); owner = sum(owner, j.owner); fake = sum(fake, j.fake) }
  }
  console.log(`\n── selftest both markets ──\n  needs the owner: ${fmtPr(owner)}\n  fake caught:     ${fmtPr(fake)}\n  ${ok ? "PASS" : "FAIL"}`)
  process.exit(ok ? 0 : 1)
}
