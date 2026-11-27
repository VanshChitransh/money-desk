import type * as C from "../contracts.ts"
import { ACCOUNTS } from "../contracts.ts"
import { money } from "../money.ts"

/** Append-only double-entry. Each line is one debit/credit pair, so every post balances by construction. */
export class LedgerPage implements C.Ledger {
  private readonly rows: C.LedgerEntry[] = []
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog) {}

  /** All-or-nothing: validates every line before writing any. */
  post(lines: C.LedgerLine[], source: C.Source): C.CommitResult {
    if (lines.length === 0) return { ok: false, reason: "invalid", detail: "empty post" }
    for (const l of lines) {
      if (l.amount.currency !== this.ctx.currency) return { ok: false, reason: "invalid", detail: `currency ${l.amount.currency} ≠ ${this.ctx.currency}` }
      if (!Number.isSafeInteger(l.amount.minor) || l.amount.minor <= 0) return { ok: false, reason: "invalid", detail: `amount must be positive integer, got ${l.amount.minor}` }
      if (l.debit === l.credit) return { ok: false, reason: "invalid", detail: `debit = credit (${l.debit})` }
    }
    const at = this.ctx.now()
    const ids: string[] = []
    for (const l of lines) {
      const entryId = `E-${String(this.rows.length + 1).padStart(4, "0")}`
      ids.push(entryId)
      this.rows.push(Object.freeze({ ...l, entryId, at, source }))
    }
    const refs: Record<string, string> = { entryIds: ids.join(",") }
    const orderId = lines.find((l) => l.orderId)?.orderId
    const paymentId = lines.find((l) => l.paymentId)?.paymentId
    if (orderId) refs.orderId = orderId
    if (paymentId) refs.paymentId = paymentId
    this.log.append({ actor: source, action: "ledger.post", refs })
    return { ok: true }
  }
  entries() {
    return [...this.rows]
  }
  balanceOf(orderId: C.OrderId): C.Money {
    let n = 0
    for (const e of this.rows) {
      if (e.orderId !== orderId) continue
      if (e.debit === ACCOUNTS.bank) n += e.amount.minor
      if (e.credit === ACCOUNTS.bank) n -= e.amount.minor
    }
    return money(n, this.ctx.currency)
  }
  accountBalance(account: C.Account): C.Money {
    let n = 0
    for (const e of this.rows) {
      if (e.debit === account) n += e.amount.minor
      if (e.credit === account) n -= e.amount.minor
    }
    return money(n, this.ctx.currency)
  }
}
