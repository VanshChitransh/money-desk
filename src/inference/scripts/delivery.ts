// mock-delivery: check_delivery(place, by) → one short line: days, fee/free, COD — or just the part that was asked
// (a day: yes / maybe / no; COD: yes / prepaid only). Varied phrasing per chat.
import { isIndia, pick } from "../../agents/staff.ts"
import { callTool, lastUserText, registerScript, say } from "../scripted-runner.ts"
import { field, parseRequest, steps } from "./steps.ts"

registerScript("mock-delivery", (input) => {
  try {
    const { chatId, question } = parseRequest(lastUserText(input))
    const done = steps(input)
    if (done.at(-1)?.name === "answer") return say("done")
    const place = field(question, "Place")
    const focus = field(question, "Focus") // "cod" | undefined
    const by = field(question, "By") ?? null
    const answer = (text: string) => callTool("answer", { text })
    if (!place) return answer(isIndia() ? "Which city or pincode should we deliver to? I'll tell you the days and charges." : "Which city or postal code is it going to? Then I can tell you days and the fee.")
    const d = done.find((x) => x.name === "check_delivery")?.json
    if (!d) return callTool("check_delivery", { place, by })
    const where = place
    // The shop answers after the evening live, past any same-day cut-off (same rule as byWhen): say so every time (QA-E m4).
    const days = /^\d/.test(d.days) ? `${d.days} days` : /before/.test(d.days) ? `${d.days}, so tomorrow for an order placed now` : d.days
    if (focus === "days") return answer(`${/^\d/.test(d.days) ? `${days} to ${where}` : `${cap(where)}: ${days}`} 🚚`)
    const fee = d.free ? pick(`del-free-${chatId}`, ["free delivery", "no delivery charge", "free shipping"]) : `${d.fee.display} delivery`
    const codRule = /^[^.]*\./.exec(d.codRule)?.[0] ?? ""
    if (focus === "cod")
      return answer(d.cod
        ? `Yes, COD works for ${where} 👍 ${codRule}`
        : `Sorry, no cash on delivery for ${where}, it's prepaid only there. You can pay in parts though (link, ${isIndia() ? "UPI" : "IPS"} QR or bank transfer).`)
    if (d.by) {
      const b = d.by
      const head = b.verdict === "yes" ? pick(`del-yes-${chatId}`, [`Yes, it reaches ${where} by ${b.asked} 👍`, `${b.asked} is fine for ${where} 👍`])
        : b.verdict === "maybe" ? `${b.asked} should work but it's tight: ${days} means ${b.earliest}–${b.latest}. Pay tonight and it goes out first thing tomorrow.`
        : b.asked === "today" && b.cutoff ? `Today's cut-off was ${b.cutoff}, so it'll reach you tomorrow.`
        : `Sorry, ${b.asked} is too soon for ${where}, earliest is ${b.earliest}.`
      return answer(b.verdict === "maybe" ? `${cap(head)} ${cap(fee)}.` : `${cap(head)} (${/^\d/.test(d.days) ? `${days}, ` : ""}${fee})`)
    }
    const said = /Customer asks: "([\s\S]*?)"\./.exec(question)?.[1] ?? ""
    // They asked about COD too ("how many days? COD milega?"): the rule's first sentence, as the COD-only answer gives.
    const cod = d.cod ? (/\bcod\b|cash on delivery|pouze/i.test(said) && codRule ? `COD works. ${codRule.replace(/\.$/, "")}` : pick(`del-cod-${chatId}`, ["COD available", "cash on delivery works too"])) : "prepaid only there (no COD)"
    if (!/^\d/.test(d.days)) return answer(`${cap(where)}: ${days}, ${fee}, ${cod}.`)
    return answer(pick(`del-${chatId}`, [
      `${cap(where)}: ${days}, ${fee}, ${cod}.`,
      `To ${where} it's ${days}, ${fee}; ${cod}.`,
      `${days} to ${where}, ${fee}. ${cap(cod)}.`,
    ]))
  } catch (e) {
    return say(`(mock-delivery error: ${e})`)
  }
})
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)
