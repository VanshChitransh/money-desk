// mock-books: one plain sentence per reconcile gap. No amounts — code prints the numbers.
import { callTool, lastToolResult, lastUserText, registerScript, say } from "../scripted-runner.ts"

type Gap = { id: string; kind: string; refs: Record<string, string> }
const words: Record<string, (r: Record<string, string>) => string> = {
  unbooked_payment: (r) => `Payment ${r.paymentId} is in the bank feed but not fully in the books.`,
  refund_out: (r) => `Refund for order ${r.orderId ?? "?"} left the bank; it will show on the bank statement, not in the credit feed.`,
  refund_due: (r) => `Order ${r.orderId} was cancelled but still holds customer money; refund it.`,
  unknown_bank_entry: (r) => `Ledger entry ${r.entryId} moved bank money with no matching bank credit.`,
}

registerScript("mock-books", (input) => {
  if (lastToolResult(input)) return say("Notes written.")
  try {
    const { gaps } = JSON.parse(lastUserText(input)) as { gaps: Gap[] }
    return callTool("write_gap_notes", { notes: gaps.map((g) => ({ gapId: g.id, sentence: (words[g.kind] ?? (() => `Gap ${g.id} needs a look.`))(g.refs) })) })
  } catch {
    return say("Could not read input.")
  }
})
