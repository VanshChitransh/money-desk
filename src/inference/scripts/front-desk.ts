// mock front desk, Round 2 (Priya / Mila): reads what the customer asks, fans out to stock + delivery + care in ONE
// ask_team call, then writes one short WhatsApp reply from their answers. Books on "book/order/take it/confirm".
// Memory = this chat's own history (agent context): product talked about, city/pincode, colour/size, greeted or not.
// Returns undefined when nothing here applies → the Round-1 script handles it (payments, status, legacy catalog).
import type { InferenceOutput } from "@mozaik-ai/core"
import type { Order, Product, StaffRole } from "../../contracts.ts"
import { inventoryCatalog, isIndia, market, pick, product } from "../../agents/staff.ts"
import { deliveryLine } from "../../agents/delivery/index.ts"
import { inventory } from "../../agents/stock/index.ts"
import { callTool } from "../scripted-runner.ts"
import type { History, Step } from "./steps.ts"

const lower = (s: string) => s.toLowerCase()
const strip = (t: string) => t.replace(/^customer:\s*/i, "").replace(/\[(?:live screenshot|photo): \{.*?\}\]\s*/, "")

/** Product named in text: most sku words present ("banarasi", "kanjeevaram"); ties → first. Whole words only:
 *  "looked silky" must not name the Silk blouse (QA-E M3). Exported for the test. */
export function productIn(body: string, items: Product[] = inventoryCatalog.items): Product | undefined {
  const b = lower(body)
  let best: Product | undefined
  let score = 0
  for (const p of items) {
    const n = p.sku.split("-").slice(1).filter((w) => w.length >= 4 && new RegExp(`\\b${lower(w)}(?:s|es)?\\b`).test(b)).length + (b.includes(lower(p.name)) ? 2 : 0)
    if (n > score) [best, score] = [p, n]
  }
  return best
}
// ponytail: a short colour word list; a live model just reads the colour.
const COLOUR_WORD = /\b(pink|red|blue|green|yellow|black|white|gr[ae]y|purple|violet|orange|brown|beige|cream|gold|silver|maroon|navy|wine|peach|mint|lavender|lilac|ivory|teal|mustard|magenta|olive|rust|camel|ro[zž][ea]|crven[aoi]?|plav[aoi]?|zelen[aoi]?|crn[aoi]|bel[aoi]|žut[aoi]?)\b/i
/** Colour named first in the text ("only mustard, I have cream already" → Mustard); else a plain colour word that is
 *  part of one catalog colour ("red" → Ruby red). */
const colourIn = (p: Product | undefined, body: string) => {
  const exact = p?.colours.map((c) => ({ c: c.name, at: lower(body).indexOf(lower(c.name)) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0]?.c
  const w = COLOUR_WORD.exec(body)?.[1]
  return exact ?? (w ? p?.colours.find((c) => lower(c.name).split(/\W+/).includes(lower(w)))?.name : undefined)
}
/** A colour the customer asked for that this product doesn't come in ("in pink?" on a Black/Wine/Navy saree). */
const missingColour = (p: Product | undefined, body: string) => (p && !colourIn(p, body) ? COLOUR_WORD.exec(body)?.[1] : undefined)
/** "blouse 36" matches "36"; letter sizes ("M", "XL") match only as a capitalised word. */
const sizeIn = (p: Product | undefined, body: string) =>
  p?.sizes.find((s) => !/free/i.test(s.size) && new RegExp(`\\b${/\d/.test(s.size) ? s.size.match(/\d+/)![0] : s.size.replace(/\W/g, "")}\\b`).test(body))?.size
const placeIn = (body: string) => {
  // Whole words: "Lucknowi chikankari" is a kurta, not a delivery to Lucknow.
  const city = market.delivery.zones.flatMap((z) => z.cities).find((c) => new RegExp(`(?<!\\p{L})${lower(c)}(?!\\p{L})`, "u").test(lower(body)))
  return city ?? new RegExp(`\\b\\d{${market.id === "in" ? 6 : 5}}\\b`).exec(body)?.[0]
}
/** Latest value a finder returns over the customer's earlier messages (newest first). */
const recall = <T>(said: string[], find: (t: string) => T | undefined): T | undefined => {
  for (const t of [...said].reverse()) {
    const v = find(strip(t))
    if (v) return v
  }
}
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : xs[0] ?? "")

const HUMAN = /\b(human|real person|talk to (?:the )?(?:owner|someone|a person)|manager|insaan|kisi se baat|call me|čovek|vlasni)/i
export const COMMIT = /\b(book|order|take it|confirm)\b/i
const OWNER_FREE = /free (?:delivery|shipping)|delivery (?:is |for )?free|no delivery charge|besplatn/i
const STOCK_Q = /stock|available|availab|colou?r|size|blouse|piece|hai kya|milega|ima li|boj|veličin|price|kitne ka|cost|rate|how much|cena|koliko|this one|ye wali|this saree/i
const WHEN = /\b(today|tomorrow|aaj|danas|sutra|(?:mon|tues|wednes|thurs|fri|satur|sun)day|subot[aeu]|petak|nedelj[aeu])\b/i
export const DELIVERY_Q = /deliver|shipping|courier|how many days|kitne din|kab tak|kab aayega|dostav|stiže|poštarin|pincode/i
const RETURN_REQ = /(want|wanna|like|need) to return|send (?:it )?back|refund|vratim|povra(?:t|ćaj) novca|return karna|wapas/i
const COMPLAINT = /\b(but|not|cream|different|faded|tight|loose|too small|too big|damage|torn|defect|wrong|stain|hole)\b/i
const QUALITY = /pure|original|quality|kvalitet|asli|genuine|\breal\b|handloom|\bmix\b|silk mark|\bitch|scratch|see.?through|sheer|lined|lining|warm|winter|wool is it|fabric|material/i
const careTopic = (b: string) =>
  /exchange|zamen|badal/i.test(b) ? "exchange" : /\bcod\b|cash on delivery|pouze/i.test(b) ? "cod" : QUALITY.test(b) ? "quality" : /return|povra/i.test(b) ? "returns" : undefined
const LEAVE = /will think|think and|let me think|later|not now|next time|\bbye\b|razmisl|soch(?:ti|ungi|enge)|baad me/i
const DISCOUNT = /discount|expensive|costly|kam kar|best price|less price|popust|skupo|a bit much|too much for me/i
const RESTOCK = /let me know when|tell me when|when .{0,20}\b(back|restock)|javi(?:te)? kad|notify/i
const INVOICE = /\binvoice|\bgst\b|\bbill\b|ra[čc]un|faktur|\bpdv\b/i
const WHOLESALE = /wholesale|\bbulk\b|resale|reseller|veleprodaj|na veliko|\b\d{2,}\s*(?:pieces|pcs|komad)/i
const PAID_TWICE = /twice|two times|\bdouble\b|charged (?:me )?again|paid again|dva puta|duplo/i
const HINGLISH = /\b(ji|hai|kya|nahi|milega|kitne|kar|doon|wali|haan|accha|acha|bhej|kab|kal|aaj|din)\b/i

export function teamTurn(chatId: string, body: string, done: Step[], latest: Order | undefined, h: History): InferenceOutput | undefined {
  if (body.startsWith("[event]")) return undefined
  const reply = (text: string, product?: string) => callTool("send_reply", { text, product: product ?? null })
  const hi = isIndia()
  const desi = hi && [...h.said, body].some((t) => HINGLISH.test(strip(t)))
  const ji = hi ? " ji" : ""

  // Customer wants a person → owner, at once.
  if (HUMAN.test(body)) {
    if (!done.some((d) => d.name === "hand_to_owner")) return callTool("hand_to_owner", { reason: "customer asked to talk to a person" })
    return reply(pick(`human-${chatId}`, [
      `Of course${ji}! I've asked someone from our team to take over, they'll reply here shortly 🙏`,
      `Sure, I've passed this chat to our team, a person will message you here soon 🙂`,
    ]))
  }

  const said0 = strip(body)
  // Tax invoice → Accounts (tax_invoice tool: net + tax = total from code, same split Books posts).
  if (latest && INVOICE.test(said0)) {
    const inv = done.find((d) => d.name === "tax_invoice")?.json
    if (!inv) return callTool("tax_invoice", { orderId: latest.orderId })
    return reply(`Sure${ji}! ${inv.staff} from accounts made it: invoice ${inv.invoiceNo}, ${inv.net.display} + ${inv.taxName} ${inv.rates} ${inv.tax.display}${inv.split ? ` (${inv.split})` : ""} = ${inv.total.display} (${inv.taxName} is included in our prices). It's saved with your order 🧾`)
  }
  // Wholesale / bulk → the owner sets trade prices; never a discount from the bot.
  if (WHOLESALE.test(said0)) {
    if (!done.some((d) => d.name === "hand_to_owner") && !h.calls.includes("hand_to_owner")) return callTool("hand_to_owner", { reason: "bulk / wholesale ask: the owner sets trade prices" })
    return reply(pick(`bulk-${chatId}`, [
      `Lovely, thank you${ji}! Bulk and wholesale prices are set by our owner personally, I've passed your message on and they'll reply here soon 🙏`,
      `For bulk orders our owner gives the rate herself${ji}. I've shared your request, she'll message you here shortly 🙏`,
    ]))
  }
  // Paid twice: the Matcher already held the extra payment for the owner (Payments task); reassure, no amounts.
  if (latest && PAID_TWICE.test(said0))
    return reply(`Don't worry${ji}, our payments team sees the second payment too. It isn't booked to ${latest.orderId}, it's held aside and the owner will send it back to you 🙏`)

  const shot = /\[(?:live screenshot|photo): (\{.*?\})\]/.exec(body)?.[1]
  const photo = /\[photo: \{/.test(body)
  const text = strip(body)
  const named = productIn(text)
  const prod = named ?? product([...h.replies].reverse().find((r) => r.product)?.product ?? "") ?? recall(h.said, productIn)
  const told = !!prod && h.replies.some((r) => r.product === prod.sku)
  const open = latest && (latest.status === "open" || latest.status === "part_paid") ? latest : undefined
  const delivered = latest?.status === "shipped" ? latest : undefined
  const place = placeIn(text) ?? recall(h.said, placeIn)
  const asked = h.replies.at(-1)?.text ?? ""

  // ── Booking: "ok book the red one" (or the answer to our "which colour?") ──
  const answersPick = /Which colou?r|which size/i.test(asked) && (colourIn(prod, text) || sizeIn(prod, text))
  if (prod && (((COMMIT.test(text) || answersPick) && !open && !shot && !delivered) || done.some((d) => d.name === "quote"))) {
    const colour = colourIn(prod, text) ?? recall(h.said, (t) => colourIn(prod, t)) ?? null
    const size = sizeIn(prod, text) ?? recall(h.said, (t) => sizeIn(prod, t)) ?? null
    // QA-E M1: the owner promised free delivery in this chat → no courier line on the order, and say so (never charge
    // silently against the owner's word). A days question asked while the owner had the chat gets answered here.
    const ownerFree = h.said.some((t) => t.startsWith("[event] owner.replied") && OWNER_FREE.test(t))
    const pendingDays = place ? h.ownerWindow.find((t) => DELIVERY_Q.test(t)) : undefined
    if (pendingDays && !done.some((d) => d.name === "ask_team"))
      return callTool("ask_team", { questions: [{ role: "delivery", question: `Customer asks: "${strip(pendingDays).trim()}". Place: ${place}. Focus: days.` }] })
    const extra = `${ownerFree ? ` Delivery is free, as our team promised 🙏` : ""}${(done.find((d) => d.name === "ask_team")?.json?.answers ?? []).map((a: any) => ` ${a.answer}`).join("")}`
    if (!done.some((d) => d.name === "quote")) {
      // Never book "a scarf" when it comes in 3 colours: ask first (and the size, for S/M/L clothes).
      const colours = (inventory.get(prod.sku)?.colours ?? prod.colours).filter((c) => inventory.available(prod.sku, c.name) > 0).map((c) => c.name)
      const sizes = prod.sizes.filter((s) => s.stock > 0 && !/blouse|unstitched|free/i.test(s.size)).map((s) => s.size)
      const needColour = !colour && colours.length > 1
      const needSize = !size && sizes.length > 1
      if (needColour || needSize)
        return reply(`Sure${ji}! ${needColour ? `Which colour: ${list(colours)}` : ""}${needColour && needSize ? `, and which size (${list(sizes)})?` : needColour ? "?" : `Which size: ${list(sizes)}?`}${extra}`)
    }
    const fee = place && !ownerFree ? deliveryLine(place) : undefined
    const items = [{ sku: prod.sku, qty: 1 }, ...(fee ? [{ sku: fee.sku, qty: 1 }] : [])]
    if (!done.some((d) => d.name === "quote")) return callTool("quote", { items })
    const last = done.at(-1)!
    const pickColour = colour ?? (inventory.get(prod.sku)?.colours.find((c) => inventory.available(prod.sku, c.name) > 0)?.name ?? null)
    if (last.name === "quote") return callTool("create_order", { items: [{ sku: prod.sku, qty: 1, colour: pickColour, size }, ...(fee ? [fee] : [])] })
    const o = last.json
    if (o?.error === "sold out")
      return reply(pick(`soldout-${chatId}`, [
        `Oh no, so sorry${ji}! ${colour ?? "That one"} just got booked by someone else a moment ago 😔 Shall I check another colour for you?`,
        `Sorry, the last ${colour ?? ""} piece was taken just now 😔 Want me to see what else we have in this design?`,
      ]))
    const q = done.find((d) => d.name === "quote")!.json
    const what = [prod.name, pickColour, size].filter(Boolean).join(", ")
    const sum = fee ? `${q.lines[0].total.display} + ${q.lines[1].total.display} delivery = ${o.due.display}` : o.due.display
    return reply(pick(`booked-${chatId}`, [
      `Booked ✅ ${what}. ${sum} (${market.tax.name} incl.).${extra} Tap Pay below, ${o.orderId} is already on it 🙂`,
      `Done${ji}, it's yours! ${what}: ${sum}, ${market.tax.name} incl.${extra} Tap Pay below, your order number ${o.orderId} is already on it.`,
    ]), prod.sku)
  }

  // "place the order" / "in stock? which colours?" with no product known yet: ask which piece, never a blank nudge.
  if (!prod && !shot && !latest && (COMMIT.test(text) || (STOCK_Q.test(text) && !DELIVERY_Q.test(text) && !careTopic(text))))
    return reply(pick(`which-${chatId}`, [
      `Happy to${ji}! Which piece is it? Send me a screenshot from the live or tell me its name 🙂`,
      `Sure${ji} 😊 Which item from the live do you mean? A screenshot is easiest.`,
    ]))

  // ── Small talk that needs nobody: restock wish, discount, "will think" ──
  if (RESTOCK.test(text)) return reply(`Sure${ji}, I'll message you here as soon as ${colourIn(prod, text) ?? recall(h.said, (t) => colourIn(prod, t)) ?? "it"} is back 🙏`)
  if (!latest && (LEAVE.test(text) || DISCOUNT.test(text))) {
    const noDiscount = DISCOUNT.test(text) ? pick(`disc-${chatId}`, [`The live price is already our best price${ji}, sorry, no extra discount.`, `Sorry${ji}, prices on the live are already the lowest we can do.`]) : ""
    const bye = LEAVE.test(text) ? pick(`bye-${chatId}`, [`No problem${ji}, take your time 🙏 It's here if you change your mind.`, `Sure${ji}, no rush! Message me here whenever you decide 😊`]) : `Message me if you'd like to book it 🙂`
    return reply(`${noDiscount} ${bye}`.trim())
  }

  // "paid, see screenshot. pls dispatch today" is payment talk, not a delivery question: the payment path answers it.
  if (open && /paid|screenshot|sen[dt]|transfer|uplat|platio|poslao/i.test(text)) return undefined

  // ── Questions → fan out ──
  const asks: { role: StaffRole; question: string }[] = []
  const said = `Customer asks: "${text.trim()}".`
  const colour = colourIn(prod, text)
  const size = sizeIn(prod, text)
  const topic = careTopic(text)
  const noSuch = missingColour(prod, text)
  const stockQ = (sz = size) => ({ role: "stock" as const, question: `${said} Product: ${shot ? "unknown" : prod?.sku ?? "unknown"}. Colour: ${colour ?? noSuch ?? "any"}. Size: ${sz ?? "any"}. Screenshot: ${shot ?? "none"}. Told: ${told && !shot ? "yes" : "no"}.` })

  // A delivered order that disappoints (photo, "too tight", "not the colour") → Care, never a sales pitch.
  if (delivered && !RETURN_REQ.test(text) && (photo || COMPLAINT.test(text))) {
    asks.push({ role: "care", question: `${said} Topic: complaint. Order: ${delivered.orderId}.` })
    // "S is too tight" → can we swap to the next size?
    const worn = sizeIn(prod, text) ?? recall(h.said, (t) => sizeIn(prod, t))
    const i = prod?.sizes.findIndex((s) => s.size === worn) ?? -1
    const next = /tight|small|short/i.test(text) ? prod?.sizes[i + 1] : /loose|big|long/i.test(text) ? prod?.sizes[i - 1] : undefined
    if (prod && i >= 0 && next) asks.push({ role: "stock", question: `${said} Product: ${prod.sku}. Colour: ${recall(h.said, (t) => colourIn(prod, t)) ?? "any"}. Size: ${next.size}. Screenshot: none. Told: yes.` })
  } else {
    if (shot || (prod && (colour || size || noSuch || (STOCK_Q.test(text) && !topic && !DELIVERY_Q.test(text))))) asks.push(stockQ())
    const by = WHEN.exec(text)?.[1] // first day named: "by saturday? function on sunday" → saturday
    // "Pune 411038, how many days? COD milega?": a new place or a days question gets days + fee + COD (QA-E M5).
    if (topic === "cod" && place && !placeIn(text) && !DELIVERY_Q.test(text)) asks.push({ role: "delivery", question: `${said} Place: ${place}. Focus: cod.` })
    else if (placeIn(text) || DELIVERY_Q.test(text) || by) asks.push({ role: "delivery", question: `${said} Place: ${place ?? "unknown"}.${by ? ` By: ${by}.` : ""}` })
    if (latest && RETURN_REQ.test(text)) asks.push({ role: "care", question: `${said} Topic: return_request. Order: ${latest.orderId}.` })
    else if (topic && !(topic === "cod" && place)) asks.push({ role: "care", question: `${said} Topic: ${topic}.${prod ? ` Product: ${prod.sku}.` : ""}` })
    if (!asks.length && named) asks.push(stockQ()) // just named a product: tell them about it
  }
  if (!asks.length) {
    if (latest || done.length) return undefined
    if (h.replies.length) return reply(pick(`nudge-${chatId}`, [`Tell me what you'd like to know${ji} 🙂`, `Sure${ji} 😊 Anything else about it?`]))
    return reply(pick(`hello-${chatId}`, hi
      ? [`Namaste 🙏 Welcome to ${market.shop.name}! Send me a screenshot from the live or tell me which saree you liked.`, `Hi ji 😊 Which piece from the live caught your eye? A screenshot works best.`]
      : [`Zdravo! Welcome to ${market.shop.name} 🙂 Send me a screenshot from the live or tell me what you liked.`, `Hi! Which piece from the live are you looking at? A screenshot is easiest 🙂`]))
  }

  const team = done.find((d) => d.name === "ask_team")?.json
  if (!team) return callTool("ask_team", { questions: asks })
  const sku = team.answers.find((a: any) => a.sku)?.sku as string | undefined
  const order: StaffRole[] = ["care", "stock", "delivery"] // complaint/return first, then stock, then delivery
  const answers = [...team.answers].sort((a: any, b: any) => (delivered ? order.indexOf(a.role) - order.indexOf(b.role) : 0))
  // Restating a pick ("white, size M") gets the same stock line back: never send the same sentence twice (QA-E m2).
  const fresh = answers.filter((a: any) => !h.replies.some((r) => r.text.includes(a.answer)))
  if (answers.length && !fresh.length && !team.missing?.length)
    return reply(/sold out|don't have/i.test(answers.map((a: any) => a.answer).join(" ")) ? `Still not available in that one, sorry${ji} 😔 Shall I check another colour?`
      : open || delivered ? `Yes${ji}, that's the one 👍` : pick(`again-${chatId}`, [`Yes${ji}, still there 👍 Shall I book it for you?`, `Still available${ji} 👍 Want me to book it?`]))
  const body2 = fresh.map((a: any) => a.answer).join(" ")
  const missing: string[] = team.missing ?? []
  const later = missing.length ? ` Let me check the ${missing.map((m) => (m === "stock" ? "stock" : m === "delivery" ? "delivery" : "policy")).join(" and ")} part and come right back to you.` : ""
  // Greet once per chat (first reply), never mid-chat. Later replies just answer, like a real seller.
  const greet = h.replies.length ? "" : pick(`greet-${chatId}`, hi ? ["Namaste 🙏", "Hi ji 😊", ""] : ["Zdravo 🙂", "Hi!", ""])
  const intro = asks.some((a) => a.role === "stock") && sku && !open && !delivered && !told
  const close = intro ? " " + pick(`close-${chatId}`, desi ? ["Book kar doon? 🙂", "Shall I keep one for you?"] : hi ? ["Shall I book it for you?", "Want me to keep one aside?"] : ["Shall I book it for you?", "Want me to reserve one?"]) : ""
  // The product card goes with the first introduction only (it also marks the product as "told" for later turns).
  return reply(`${greet} ${body2}${later}${close}`.trim(), intro ? sku : undefined)
}
