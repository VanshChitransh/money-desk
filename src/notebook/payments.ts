import type * as C from "../contracts.ts"

const norm = (s: string) => s.trim().toLowerCase()

/** Append-only bank credits. No update method exists. */
export class Payments implements C.PaymentsPage {
  private readonly rows: C.Payment[] = []
  constructor(private readonly ctx: C.PageCtx, private readonly log: C.EventLog) {}

  append(input: { amount: C.Money; ref: string; payerName: string; at: C.VirtualMs }, source: C.Source): C.Payment {
    if (input.amount.currency !== this.ctx.currency) throw new Error(`payment in ${input.amount.currency}, notebook is ${this.ctx.currency}`)
    if (input.amount.minor <= 0) throw new Error(`payment amount must be positive, got ${input.amount.minor}`)
    const paymentId = `P-${String(this.rows.length + 1).padStart(2, "0")}`
    const p: C.Payment = Object.freeze({ paymentId, amount: input.amount, ref: input.ref, payerName: input.payerName, at: input.at, version: 1, source })
    this.rows.push(p)
    this.log.append({ actor: source, action: "payments.append", refs: { paymentId } })
    return p
  }
  get(paymentId: C.PaymentId) {
    return this.rows.find((p) => p.paymentId === paymentId)
  }
  findByRef(ref: string) {
    const r = norm(ref)
    return r === "" ? [] : this.rows.filter((p) => norm(p.ref) === r)
  }
  all() {
    return [...this.rows]
  }
}
