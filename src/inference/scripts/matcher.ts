// mock-matcher: ranks fuzzy candidates. Payer name sharing a token with the chatId ranks first.
import { callTool, lastToolResult, lastUserText, registerScript, say } from "../scripted-runner.ts"

type In = { payment: { paymentId: string; payerName: string }; candidates: { orderId: string; chatId: string }[] }

registerScript("mock-matcher", (input) => {
  if (lastToolResult(input)) return say("Filed for the owner.")
  try {
    const { payment, candidates } = JSON.parse(lastUserText(input)) as In
    const words = payment.payerName.toLowerCase().split(/\W+/).filter((w) => w.length > 2)
    const score = (chatId: string) => (words.some((w) => chatId.toLowerCase().includes(w)) ? 0.7 : 0.3)
    const ranked = [...candidates].sort((a, b) => score(b.chatId) - score(a.chatId))
      .map((c) => ({ orderId: c.orderId, confidence: score(c.chatId), reason: `amount equals due; payer "${payment.payerName}" vs ${c.chatId}` }))
    return callTool("suggest_match", { paymentId: payment.paymentId, candidates: ranked })
  } catch {
    return say("Could not read input.") // never throw in a script
  }
})
