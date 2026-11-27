import { mkdir, writeFile } from "node:fs/promises"
import type { Money } from "../contracts.ts"
import { ACCOUNTS } from "../contracts.ts"
import { eq, format, money, sub, sum } from "../money.ts"
import type { Notebook } from "../notebook/notebook.ts"
import { resolveRuntime } from "../runtime.ts"
import { loadConfig } from "../config.ts"

type Line = { label: string; value: string; ids: string[] }

/** Every number comes from the Notebook and lists the ids (and EventLog seqs) it was computed from. */
export function buildReport(nb: Notebook) {
  const cur = nb.ctx.currency
  const log = nb.log.all()
  const payments = nb.payments.all()
  // Money in a pending approval is held for the owner, not "money without an order".
  const asks = nb.approvals.pending()
  const awaiting = payments.filter((p) => !nb.matches.byPayment(p.paymentId) && asks.some((a) => a.paymentId === p.paymentId))
  // Held money the owner chose to send back (paid twice) is a refund, not "money without an order".
  const refundedHeld = new Set(log.filter((e) => e.action === "books.refund_held").map((e) => e.refs.paymentId))
  const unmatched = payments.filter((p) => !nb.matches.byPayment(p.paymentId) && !awaiting.includes(p) && !refundedHeld.has(p.paymentId))
  const pending = nb.orders.all().filter((o) => o.status !== "shipped" && o.status !== "refund_held")
  const held = nb.orders.all().filter((o) => o.status === "refund_held")
  const owed = (o: (typeof pending)[number]) => sub(o.due, nb.ledger.balanceOf(o.orderId))
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`
  const paidIn = (o: { orderId: string }) => money(nb.matchedTo(o.orderId), cur)
  const returns = log.filter((e) => e.action === "refund.after_ship")
  const seqs = (pred: (a: string) => boolean) => log.filter((e) => pred(e.action))
  const fakes = seqs((a) => a === "claim.unverified")
  const vetoes = seqs((a) => a === "guard.vetoed")
  // Races = two writers on ONE payment where the CAS stopped the loser (commit_rejected / owner's stale approve). One per payment.
  const raceEvents = log.filter((e) => e.action === "matches.commit_rejected" || e.action === "owner.resolve_failed")
  const byPay = new Map<string, typeof raceEvents>()
  for (const e of raceEvents) byPay.set(e.refs.paymentId ?? `#${e.seq}`, [...(byPay.get(e.refs.paymentId ?? `#${e.seq}`) ?? []), e])
  const races = [...byPay]
  const amt = (xs: { amount: Money }[]) => format(sum(xs.map((x) => x.amount), cur))

  // Reconciliation: books' bank account vs the bank feed itself.
  const bankFeedTotal = sum(payments.map((p) => p.amount), cur)
  const booksBank = nb.ledger.accountBalance(ACCOUNTS.bank)
  // The feed only carries credits; refunds paid out are bank debits we booked ourselves (no paymentId).
  const refundEntries = nb.ledger.entries().filter((e) => e.credit === ACCOUNTS.bank && !e.paymentId)
  const refundsOut = sum(refundEntries.map((e) => e.amount), cur)
  // Mid-day, money waiting on the owner (or not yet booked) has no ledger line yet: it is in flight, not a mismatch.
  // At close Books parks every such payment in suspense, so this set is empty then.
  const unbooked = payments.filter((p) => !nb.ledger.entries().some((e) => e.paymentId === p.paymentId))
  const unbooked$ = sum(unbooked.map((p) => p.amount), cur)
  // Invariant: money matched to an order never exceeds what it owes (else it was paid twice / misattributed).
  const overpaid = nb.orders.all().map((o) => ({ o, over: nb.matchedTo(o.orderId) - o.due.minor })).filter((x) => x.over > 0)
  const bankOk = eq(sub(bankFeedTotal, refundsOut), sum([booksBank, unbooked$], cur))
  const reconciled = bankOk && overpaid.length === 0
  // Suspense is credit-normal (negative balance = money held). Say what it is instead of printing "-1.890,00".
  const susp = nb.ledger.accountBalance(ACCOUNTS.unmatchedCash)
  const held$ = { ...susp, minor: Math.abs(susp.minor) }
  const awaitingMinor = awaiting.reduce((n, p) => n + p.amount.minor, 0)
  const waitBook = unbooked.filter((p) => awaiting.includes(p)), restBook = unbooked.filter((p) => !awaiting.includes(p))
  const inFlight = (waitBook.length ? `; ${amt(waitBook)} awaiting your decision` : "") + (restBook.length ? `; ${amt(restBook)} arrived, booking in progress` : "")
  const suspense = (!susp.minor ? "nothing parked" : held$.minor === awaitingMinor ? `${format(held$)} awaiting your decision` : `${format(held$)} parked until you decide`) + inFlight

  const tax = loadConfig().config.tax
  const abs = (m: Money): Money => ({ ...m, minor: Math.abs(m.minor) })
  const taxIds = (acct: string) => nb.ledger.entries().filter((e) => e.credit === acct || e.debit === acct).map((e) => e.orderId ?? e.paymentId ?? "?")
  const ref = (e: (typeof log)[number]) => `#${e.seq} ${Object.values(e.refs).join("/")}`
  const lines: Line[] = [
    { label: "Received (bank feed)", value: amt(payments), ids: payments.map((p) => p.paymentId) },
    { label: "Refunded (paid out)", value: format(refundsOut), ids: refundEntries.map((e) => e.orderId ?? e.memo ?? "?") },
    { label: "Net (received − refunded)", value: format(sub(bankFeedTotal, refundsOut)), ids: [...payments.map((p) => p.paymentId), ...refundEntries.map((e) => `-${e.orderId}`)] },
    // Sales and tax are credit-normal ledger accounts, booked when an order ships (before that the money is a customer advance).
    { label: `Sales booked (excl. ${tax.name}, shipped orders)`, value: format(abs(nb.ledger.accountBalance(ACCOUNTS.sales))), ids: taxIds(ACCOUNTS.sales) },
    { label: `${tax.name} collected (owed to the government)`, value: `${format(abs(nb.ledger.accountBalance(ACCOUNTS.taxPayable)))} at ${tax.slabs ? `${tax.slabs.map((x) => `${x.rateBp / 100}%`).join(" / ")} slabs (per piece)` : `${tax.rateBp / 100}%`}${/VERIFY/.test(tax.source ?? "") ? " (rate to verify)" : ""}`, ids: taxIds(ACCOUNTS.taxPayable) },
    { label: "Pending (orders not shipped)", value: format(sum(pending.map(owed), cur)) + ` still owed across ${plural(pending.length, "order")}`, ids: pending.map((o) => `${o.orderId}:${o.status}`) },
    // Cancelled by a refund request: only money that actually came in counts (an unpaid order cancels with 0).
    { label: "Refund held (not shipped)", value: format(sum(held.map(paidIn), cur)) + ` received on ${plural(held.length, "cancelled order")}`, ids: held.map((o) => o.orderId) },
    { label: "Returns asked after shipping", value: `${plural(returns.length, "order")} · owner arranges the return`, ids: returns.map((e) => e.refs.orderId ?? "?") },
    {
      label: "Awaiting owner decision (held)",
      value: `${amt(awaiting)} · ${awaiting.length} payment${awaiting.length === 1 ? "" : "s"}`,
      ids: awaiting.map((p) => `${p.paymentId} (${asks.filter((a) => a.paymentId === p.paymentId).map((a) => `${a.id}: ${nb.approvals.liveCandidates(a).map((c) => c.orderId).join(" or ")}`).join(", ")})`),
    },
    { label: "Unmatched (money without an order)", value: amt(unmatched), ids: unmatched.map((p) => p.paymentId) },
    { label: "Fakes caught", value: String(fakes.length), ids: fakes.map(ref) },
    { label: "Vetoes", value: String(vetoes.length), ids: vetoes.map((e) => `${ref(e)}: ${e.detail ?? ""}`) },
    { label: "Overpaid orders (paid more than due)", value: overpaid.length ? `${plural(overpaid.length, "order")} · ${format(money(overpaid.reduce((n, x) => n + x.over, 0), cur))} too much` : "none", ids: overpaid.map((x) => `${x.o.orderId}: ${nb.matches.byOrder(x.o.orderId).map((m) => m.paymentId).join("+")}`) },
    { label: "Races caught (CAS, per payment)", value: String(races.length), ids: races.map(([pid, es]) => `${pid}: ${es.map((e) => `#${e.seq} ${e.action}`).join(" + ")}`) },
    {
      label: "Reconciliation (books bank vs feed)",
      // The equation can balance while an order is overpaid: then say in words why it still isn't OK.
      value: reconciled || !bankOk
        ? `${reconciled ? "OK" : "MISMATCH"} — feed ${format(bankFeedTotal)} − refunds out ${format(refundsOut)} ${bankOk ? "=" : "≠"} books ${format(booksBank)}; ${suspense}`
        : `NOT OK: the bank and the books agree (feed ${format(bankFeedTotal)} − refunds out ${format(refundsOut)} = books ${format(booksBank)}), but ${overpaid.map((x) => `${x.o.orderId} got ${format(money(x.over, cur))} more than it costs (paid twice)`).join("; ")}. That money belongs to the customer: refund it or keep it aside`,
      ids: payments.map((p) => p.paymentId),
    },
  ]
  return { lines, reconciled, diff: format(sub(sub(bankFeedTotal, refundsOut), booksBank)), logEntries: log.length }
}

export async function writeReport(nb: Notebook = resolveRuntime().state): Promise<{ mdPath: string; jsonPath: string }> {
  const r = buildReport(nb)
  const dir = new URL("../../out/", import.meta.url)
  await mkdir(dir, { recursive: true })
  const md = [
    "# Money Desk — end of day report",
    "",
    "| Metric | Value | From (ids / EventLog #seq) |",
    "|---|---|---|",
    ...r.lines.map((l) => `| ${l.label} | ${l.value} | ${l.ids.join(", ").replaceAll("|", "\\|") || "—"} |`),
    "",
    `EventLog entries: ${r.logEntries}.`,
    "",
    "---",
    "_Simulated data. Not financial advice._",
    "",
  ].join("\n")
  const mdPath = new URL("report.md", dir).pathname
  const jsonPath = new URL("report.json", dir).pathname
  await writeFile(mdPath, md)
  await writeFile(jsonPath, JSON.stringify({ ...r, footer: "Simulated data. Not financial advice." }, null, 2))
  return { mdPath, jsonPath }
}
