// mock-screenshot: the "image" is a JSON fixture; report exactly what it says. Never decides.
import { callTool, lastToolResult, lastUserText, registerScript, say } from "../scripted-runner.ts"

registerScript("mock-screenshot", (input) => {
  if (lastToolResult(input)) return say("done")
  const msg = lastUserText(input)
  const chatId = /^\[([^\]]+)\]/.exec(msg)?.[1] ?? ""
  try {
    const img = JSON.parse(msg.slice(msg.indexOf("screenshot:") + "screenshot:".length))
    if (img.unreadable || !img.amount) return callTool("report_claim", { chatId, unreadable: true, amountMinor: 0, ref: "" })
    return callTool("report_claim", { chatId, unreadable: false, amountMinor: img.amount.minor, ref: String(img.ref ?? "") })
  } catch {
    return callTool("report_claim", { chatId, unreadable: true, amountMinor: 0, ref: "" })
  }
})
