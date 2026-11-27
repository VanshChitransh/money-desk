// mock-stock: screenshot → identify, then check_stock, then ONE short answer built only from tool output.
// First time a product comes up: name + price + colours. After that ("Told: yes"): only what was asked.
import { pick } from "../../agents/staff.ts"
import { callTool, lastUserText, registerScript, say } from "../scripted-runner.ts"
import { field, parseRequest, steps } from "./steps.ts"

/** "Ruby red, Royal blue (2 left) and Gold": counts only where they matter (low stock). */
const list = (cs: { name: string; piecesLeft: number }[]) => {
  const xs = cs.map((c) => (c.piecesLeft <= 2 ? `${c.name} (${c.piecesLeft === 1 ? "last piece" : `${c.piecesLeft} left`})` : c.name))
  return xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? ""
}

registerScript("mock-stock", (input) => {
  try {
    const { chatId, question } = parseRequest(lastUserText(input))
    const done = steps(input)
    const last = done.at(-1)
    if (last?.name === "answer") return say("done")
    const shot = field(question, "Screenshot")
    const seen = done.find((d) => d.name === "identify_from_screenshot")?.json
    if (shot && !seen) return callTool("identify_from_screenshot", { image: shot })
    const sku = seen?.sku ?? field(question, "Product")
    const answer = (text: string) => callTool("answer", { text })
    if (!sku)
      return answer(pick(`stock-blurry-${chatId}`, [
        "I can't make out which piece this is from the screenshot. Could you send a clearer one, or tell me the name shown on the live?",
        "The screenshot is a bit blurry, can you share another one or the colour/name?",
      ]))
    const st = done.find((d) => d.name === "check_stock")?.json
    if (!st) return callTool("check_stock", { sku, colour: field(question, "Colour") ?? null, size: field(question, "Size") ?? null })
    if (st.error) return answer("I couldn't find that piece in our catalogue, could you tell me its name from the live?")

    const said = /Customer asks: "([\s\S]*?)"\./.exec(question)?.[1] ?? ""
    const told = field(question, "Told") === "yes"
    const only = /\bonly\b|\bsirf\b|\bsamo\b/i.test(said) // "only mustard" → don't push other colours
    const inStock = st.colours.filter((c: any) => c.piecesLeft > 0)
    const head = told ? (/price|kitne ka|cost|rate|how much|cena|koliko/i.test(said) ? `It's ${st.price.display}.` : "")
      : `${seen ? pick(`stock-seen-${chatId}`, ["Yes, that's our", "That one is our", "Our"]) : "Our"} ${st.name}, ${st.price.display}.`
    let body: string
    const noSuch = st.asked?.colour && !st.colours.some((c: any) => c.name.toLowerCase() === String(st.asked.colour).toLowerCase())
    // A colour this piece never came in ("in pink?" on Black / Wine / Navy): say so, offer what there is (QA-E M4).
    if (noSuch) body = `We don't have it in ${String(st.asked.colour).toLowerCase()}, sorry.${inStock.length ? ` ${list(inStock)} ${inStock.length > 1 ? "are" : "is"} there.` : ""}`
    else if (st.asked) {
      const what = [st.asked.colour, st.asked.size].filter(Boolean).join(", ")
      const n = st.asked.piecesLeft
      const others = inStock.filter((c: any) => c.name.toLowerCase() !== String(st.asked.colour ?? "").toLowerCase())
      body = n === 0
        ? `${what} is sold out right now 😔${!only && others.length ? ` ${list(others)} ${others.length > 1 ? "are" : "is"} there.` : ""}`
        : n === 1 ? pick(`stock-last-${chatId}`, [`Only 1 left in ${what}!`, `${what}: last piece, it's going fast.`])
        : n <= 3 ? `${what} is there, ${n} left 👍` : pick(`stock-yes-${chatId}`, [`Yes, ${what} is there 👍`, `${what} available 👍`])
    } else if (!inStock.length) body = "Sold out in every colour right now 😔"
    else {
      const out = st.colours.filter((c: any) => c.piecesLeft === 0).map((c: any) => c.name)
      body = `${pick(`stock-col-${chatId}`, ["In stock:", "Available in", "We have"])} ${list(inStock)}${out.length ? ` (${out.join(", ")} sold out)` : ""}.`
      // Sizes only when they asked about sizes without naming one.
      const free = st.sizes.length === 1 && /free/i.test(st.sizes[0].size)
      if (!free && /size|blouse|fit/i.test(said)) body += ` Sizes: ${st.sizes.filter((s: any) => s.piecesLeft > 0).map((s: any) => s.size).join(", ")}.`
    }
    const out = `${head} ${body}`.trim()
    return answer(out[0]!.toUpperCase() + out.slice(1))
  } catch (e) {
    return say(`(mock-stock error: ${e})`) // scripts never throw
  }
})
