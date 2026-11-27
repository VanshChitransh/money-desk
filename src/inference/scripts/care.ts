// mock-care: policy / product_info / complaint / return_request, then ONE short, kind answer. Amounts only from tools.
import { pick } from "../../agents/staff.ts"
import { callTool, lastUserText, registerScript, say } from "../scripted-runner.ts"
import { field, parseRequest, steps } from "./steps.ts"

const first = (t: string) => /^.*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t
const sentence = (t: string, re: RegExp) => t.split(/(?<=[.!?])\s+/).find((x) => re.test(x))

/** Quality / authenticity / feel, answered honestly from the catalog fabric + description. */
export function qualityAnswer(said: string, p: { fabric: string; description: string }, policy: string): string {
  const q = said.toLowerCase()
  const f = p.fabric
  const all = `${f} ${p.description}`
  // "100% linen" → "pure linen": a bare 100 would read as an amount to the Fact check.
  const fl = (f[0]!.toLowerCase() + f.slice(1)).replace(/\b100% /, "pure ")
  if (/\bitch|scratch|bocka|grebe/.test(q))
    return /lamb|merino|cashmere|silk/i.test(f) ? `It's ${fl}, very soft, not the scratchy kind 🙂` : /wool/i.test(f) ? `It's ${fl}, soft, though very sensitive skin may feel the wool.` : `No wool in it (${fl}), so not itchy.`
  if (/see.?through|sheer|transparent|providn|lined|lining/.test(q))
    return /lined|lining/i.test(all) ? `Not see-through, it's lined 👍 (${fl})` : /sheer|organza|chiffon|net/i.test(all) ? `It's a little sheer (${fl}), so a matching petticoat/slip is best.` : `Not see-through, ${fl} is opaque.`
  if (/warm|winter|cold|january|zima|hladn/.test(q))
    return /wool/i.test(f) ? `It's ${fl}, a proper winter piece, warm enough for January 👍` : `It's ${fl}, more for mild weather than deep winter.`
  // Authenticity: "pure silk?", "original kanchipuram or mix?", "real handloom?"
  const genuine = /pure|100%|handloom|handwoven|hand[- ]?(embroider|tied)|mulberry|lambswool/i.test(f) && !/blend|art silk|polyester/i.test(f)
  const mark = /silk/i.test(f) ? sentence(policy, /silk mark/i) : undefined
  if (/silk mark/.test(q) && mark) return `Yes 👍 ${mark}`
  if (!/pure|original|real|genuine|mix|handloom|asli/.test(q)) return `It's ${fl}. ${first(policy)}`
  const head = genuine ? pick(`q-yes-${said.length}`, [`Yes, fully genuine: ${fl}.`, `Yes, it's the real thing: ${fl}${/mix/.test(q) ? ", not a mix" : ""}.`]) : `Honestly, it's ${fl}.`
  // The fabric already says "(silk mark tag)": don't repeat the Silk Mark sentence right after it (QA-E m2).
  return `${head} ${mark ? (/silk mark/i.test(f) ? "" : mark) : first(policy)}`.trim()
}

registerScript("mock-care", (input) => {
  try {
    const { question } = parseRequest(lastUserText(input))
    const done = steps(input)
    if (done.at(-1)?.name === "answer") return say("done")
    const topic = field(question, "Topic") ?? "returns"
    const said = /Customer asks: "([\s\S]*?)"\./.exec(question)?.[1] ?? ""
    const sku = field(question, "Product")
    const answer = (text: string) => callTool("answer", { text })
    if (topic === "return_request") {
      const r = done.find((d) => d.name === "return_request")?.json
      if (!r) return callTool("return_request", { reason: said.slice(0, 120) })
      if (!r.orderId) return answer("I don't see an order in this chat yet, so there's nothing to return.")
      if (r.shipped) return answer(pick(`care-ret-${r.orderId}`, [
        `No problem, we'll take it back. ${r.orderId} has already left us, so I've asked the owner to arrange a pickup; the refund goes out once it reaches us. ${first(r.policy)}`,
        `Sure! ${r.orderId} has already left us, so I've passed it to the owner for a pickup, and the money comes back once it's with us. ${first(r.policy)}`,
      ]))
      if (r.paid) return answer(`Done, ${r.orderId} is cancelled and won't ship. Your ${r.refund.display} is being refunded to the same payment method 🙏`)
      return answer(`No problem, ${r.orderId} isn't paid yet, so nothing to refund. I've cancelled it.`)
    }
    if (topic === "complaint") {
      const c = done.find((d) => d.name === "complaint")?.json
      if (!c) return callTool("complaint", { about: said.slice(0, 120) })
      const colour = /colou?r|cream|white|shade|light|dark|different/i.test(said)
      const fit = /tight|loose|small|big|fit|short|long/i.test(said)
      const why = colour ? ` ${sentence(c.quality, /colou?r/i) ?? ""}` : ""
      const fix = fit ? ` We can exchange it for another size within ${c.exchangeDays} days (unworn, tag on).` : ` You can return or exchange it within ${c.returnDays} days if it's unworn with the tag on.`
      return answer(`So sorry about that 😔${why}${fix} I've told the owner, they'll sort it out with you here.`.replace(/\s+/g, " "))
    }
    if (topic === "quality" && sku) {
      const info = done.find((d) => d.name === "product_info")?.json
      if (!info) return callTool("product_info", { sku })
      const p = done.find((d) => d.name === "policy")?.json
      if (!p) return callTool("policy", { topic: "quality" })
      if (!info.error) return answer(qualityAnswer(said, info, String(p.text)))
    }
    const p = done.find((d) => d.name === "policy")?.json
    if (!p) return callTool("policy", { topic })
    // One or two sentences: the rule that answers the question, not the whole page.
    const text = String(p.text)
    const two = text.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ")
    return answer(topic === "returns" || topic === "exchange" ? two : first(text))
  } catch (e) {
    return say(`(mock-care error: ${e})`)
  }
})
