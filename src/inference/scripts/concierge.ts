// mock-concierge: deterministic, keyword/state-driven. Each turn looks at the tool results since the last user
// message and picks the next step. Deliberately states ONE wrong amount once (advance/2-payment order) so the
// Fact checker veto shows up; the retry uses the tool's numbers.
import { type InferenceInput } from "@mozaik-ai/core"
import { allowedFacts } from "../../guards/fact-checker.ts"
import { format, money } from "../../money.ts"
import { resolveRuntime } from "../../runtime.ts"
import { catalog, config, onShift, pick } from "../../agents/staff.ts"
import { callTool, lastUserText, registerScript, say } from "../scripted-runner.ts"
import { history, steps, type Step } from "./steps.ts"
import { COMMIT, DELIVERY_Q, teamTurn } from "./front-desk.ts"
// First match wins (a message names one item); specific words before generic ones ("t-shirt"/"oxford" before "shirt").
const KEYWORDS: [RegExp, string][] = [
  [/frock|haljinic/i, "GIRL-FROCK"],
  [/cardigan|džemper/i, "GIRL-CARDIGAN"],
  [/t-?shirt|majic/i, "BOY-TSHIRT"],
  [/shorts|šorc/i, "BOY-SHORTS"],
  [/hoodie|duks/i, "BOY-HOODIE"],
  [/chinos/i, "MEN-CHINOS"],
  [/oxford/i, "MEN-SHIRT"],
  [/blazer|sako/i, "MEN-BLAZER"],
  [/jeans|farmerk/i, "MEN-JEANS"],
  [/saree|sari/i, "SAREE-SILK"],
  [/dress|haljin/i, "DRESS-MIDI"],
  [/coat|kaput/i, "COAT-WOOL"],
  [/scarf|šal/i, "SCARF-SILK"],
  [/shirt|kurta|košulj|linen/i, "KURTA-BLUE"],
]
/** Customer message → line items: exact SKU codes if named, else the first keyword hit. Exported for the test. */
export function itemsIn(body: string): { sku: string; qty: number }[] {
  const codes = catalog.items.filter((i) => new RegExp(`\\b${i.sku}\\b`).test(body)).map((i) => i.sku)
  const hit = KEYWORDS.find(([re]) => re.test(body))
  const skus = codes.length ? codes : hit ? [hit[1]] : []
  return skus.map((sku) => {
    const q = /(\d+)\s*(?:x|×|pcs|pieces?)?\s+[A-Za-z]/.exec(body)
    return { sku, qty: skus.length === 1 && q && Number(q[1]) > 0 && Number(q[1]) < 10 ? Number(q[1]) : 1 }
  })
}
/** Product last shown in this chat (photo → product card); "yes" orders it. */
const shown = new Map<string, string>()
const nameOf = (sku: string) => catalog.items.find((i) => i.sku === sku)?.name ?? sku

// ponytail: keyword topics, a live model reads the owner's message directly from its context.
const TOPICS: Record<string, RegExp> = {
  payment: /\bpay|payment|\bcod\b|cash|advance|prepaid|upi|\bqr\b|transfer|uplat|plaćanj|placanj|pouzeć|pouzec/i,
  delivery: /deliver|ship|dispatch|courier|parcel|dostav|isporu/i,
  returns: /return|refund|exchange|povra|zamen/i,
  price: /price|discount|cheap|less|offer|deal|cena|popust/i,
}
const topicsOf = (t: string) => Object.keys(TOPICS).filter((k) => TOPICS[k]!.test(t))
/** A customer QUESTION on a topic the owner already answered in this chat → the owner's latest words on it.
 *  Not when the message also books or asks for days (QA-E M1): normal handling does that, honouring the owner's word. */
export function ownerRuleFor(body: string, said: string[]): string | undefined {
  if (COMMIT.test(body) || DELIVERY_Q.test(body.replace(/deliver\w*|shipping|dostav\w*/gi, ""))) return
  if (!/\?|^(can|could|do|does|is|are|will|how|what|any|kya|mogu|da li|može|moze)\b/i.test(body.trim())) return
  const asked = topicsOf(body)
  if (!asked.length) return
  const owner = said.filter((t) => t.startsWith("[event] owner.replied: ")).map((t) => t.slice("[event] owner.replied: ".length))
  return [...owner].reverse().find((o) => topicsOf(o).some((k) => asked.includes(k)))
}

let wrongUsed = false
/** I1: the split-payment chat of each scenario (Round 1: Ivan; IN: Lakshmi; RS: Teodora) gets the one deliberate wrong amount. */
const SPLIT_CHATS = new Set(["chat-ivan", "chat-lakshmi", "chat-teodora"])

registerScript("mock-concierge", (input) => {
  try {
    return next(input)
  } catch (e) {
    return say(`(mock-concierge error: ${e})`) // scripts must never throw
  }
})

function next(input: InferenceInput) {
  const saidBalance = (st: any) => saidBalanceIn(history(input), st)
  const msg = lastUserText(input)
  const chatId = /^\[([^\]]+)\]/.exec(msg)?.[1] ?? ""
  const body = msg.replace(/^\[[^\]]+\]\s*/, "")
  const done = steps(input)
  const h = history(input)
  const last = done[done.length - 1]
  const reply = (text: string) => callTool("send_reply", { text })

  // Reply went out → end loop. Reply vetoed → rewrite from the facts we got from tools.
  if (last?.name === "send_reply") {
    if (!last.output.startsWith("Rejected")) return say(String(last.args.text))
    // Never argue with the guard forever: 2 vetoes in one loop → stay silent, the next event will update the customer.
    if (done.filter((d) => d.name === "send_reply" && d.output.startsWith("Rejected")).length >= 2) return say("Vetoed twice; not replying.")
    return reply(correctedReply(done))
  }

  const orders = resolveRuntime().state.orders.byChat(chatId)
  const latest = orders[orders.length - 1]
  const orderInMsg = /\bMD-\d+\b/i.exec(body)?.[0].toUpperCase()

  // ── Events ──
  if (body.startsWith("[event] order.paid")) {
    const orderId = orderInMsg!
    if (!done.length) return callTool("get_order_status", { orderId })
    if (last.name === "get_order_status") return callTool("request_shipment", { orderId })
    const st = done.find((d) => d.name === "get_order_status")!.json
    const shipped = last.output.startsWith("Shipped") || last.json?.shipped === true
    // Refused because the customer asked for a refund: their refund message gets its own reply, don't talk past it.
    if (/refund/i.test(last.output)) return say("Shipment stopped by the refund request; the refund reply covers it.")
    const held = `Your payment for ${orderId} is in, thank you! I'm holding the parcel for a moment while the owner checks one thing. I'll message you soon.`
    if (!shipped) return reply(held)
    // Deliberate mistake (once): an order paid in 2+ parts → "rounds" the amount like a sloppy model would.
    const matches = resolveRuntime().state.matches.byOrder(orderId)
    // Only in Ivan's chat (the advance+balance story): with staggered arrivals Jelena's top-up (also 2 parts) can come first.
    if (!wrongUsed && matches.length >= 2 && SPLIT_CHATS.has(chatId)) {
      wrongUsed = true
      const facts = new Set(allowedFacts(chatId).map((f) => f.minor))
      let wrong = Math.round(st.due.minor / 2 / 10000) * 10000
      while (facts.has(wrong) || wrong <= 0) wrong += 10000
      return reply(`Got your ${format(money(wrong, config.currency), config.locale)}, all settled! ${orderId} is packed and on its way.`)
    }
    return reply(`Payment received, thank you! ${st.received.display}, all paid. Your order ${orderId} is packed and on its way 📦`)
  }
  if (body.startsWith("[event] amount.mismatch")) {
    const orderId = orderInMsg!
    if (!done.length) return callTool("get_order_status", { orderId })
    const st = last.json
    // Stale event: the rest landed meanwhile (Ivan's balance, same second) → order.paid will tell the customer.
    if (st.remaining.minor === 0 && st.received.minor === st.due.minor) return say("Already fully paid; no reply needed.")
    // The customer's "sent it" message already got this exact balance → one bubble, not two.
    if (st.remaining.minor > 0 && saidBalance(st)) return say("Balance already told; no second message.")
    if (st.remaining.minor > 0)
      return reply(`Thanks, ${st.received.display} is in! ${st.remaining.display} still to go, whenever you're ready. The payment link above takes the rest, ${orderId} is already on it 🙂`)
    return reply(`Thank you! ${st.received.display} came in, a little more than the order. The owner will sort out the difference with you.`)
  }
  if (body.startsWith("[event] claim.unverified")) {
    // Never accusing (the reader may be wrong): hand the chat to a human, tell the customer someone will reply.
    if (!done.length) return callTool("hand_to_owner", { reason: "payment not found in bank yet" })
    return reply(`Thanks for sending this! I can't see the payment on our side yet, sometimes transfers take a little while. I've passed it to one of our team, someone will reply here shortly 🙏`)
  }

  // The owner is talking to the customer themselves: never speak over them.
  if (body.startsWith("[event] owner.replied")) return say("Owner is replying in person; staying quiet.")
  if (body.startsWith("[event] owner.handled")) {
    if (h.said.some((t) => t.startsWith("[event] owner.handled"))) return say("Already told; no reply needed.")
    // The owner already spoke to the customer: a "thanks for waiting" on top of that reads like a bot not listening.
    if (h.said.some((t) => t.startsWith("[event] owner.replied"))) return say("Owner already replied in person; no thank-you needed.")
    return reply(`Thanks for waiting 🙏 Our team has taken care of this. Anything else I can help with?`)
  }
  if (body.startsWith("[event] owner.decided: extra payment")) {
    // FX-D's Refund (books.refund_held) runs right after the reject; get_order_status sees it and gives the amount.
    if (!done.length) return callTool("get_order_status", { orderId: orderInMsg! })
    const st = last.json
    return reply(st.extraRefunded
      ? `We've sent back the extra ${st.extraRefunded.display} you paid by mistake for ${orderInMsg} 🙏 It goes back the way you paid.`
      : `About the second payment for ${orderInMsg}: the owner will sort out the extra payment with you personally 🙏`)
  }
  if (body.startsWith("[event] owner.decided")) {
    // Only chats whose order did NOT get the transfer are told (the picked one hears it via order.paid → shipped).
    if (!latest || !["open", "part_paid"].includes(latest.status)) return say("Order already settled; no reply needed.")
    return reply(`About the bank transfer without an order number: the shop checked it and couldn't match it to your order ${latest.orderId}. Please pay with the link above, or put ${latest.orderId} as the payment reference, and I'll ship as soon as it lands 🙏`)
  }

  // ── Customer messages ──
  // Owner replied and hasn't clicked "Mark as handled" yet: the chat is theirs, the AI stays out.
  const lastOwner = [...h.said].reverse().find((t) => t.startsWith("[event] owner.replied") || t.startsWith("[event] owner.handled"))
  if (lastOwner?.startsWith("[event] owner.replied")) return say("Owner has this chat; staying quiet.")
  // The owner already answered this topic for this customer: their word beats the shop's default policy.
  const rule = ownerRuleFor(body, h.said)
  if (rule) return reply(`As our team told you here: “${rule}” 🙏 Anything else I can help with?`)
  // Round 2: with stock / delivery / care on shift, questions fan out to them; anything they don't cover falls through.
  if (["stock", "delivery", "care"].some((r) => onShift(r as "stock"))) {
    const t = teamTurn(chatId, body, done, latest, h)
    if (t) return t
  }
  if (/refund|return|povra/i.test(body)) {
    if (!latest) return reply(`There's no order here to refund yet 🙂`)
    if (!done.length) return callTool("get_order_status", { orderId: latest.orderId })
    const st = last.json
    if (st.shipped) return reply(`Your parcel for ${latest.orderId} has already left us, so I can't stop it. I've told the owner, they'll arrange the return with you 🙏`)
    if (!st.paymentsIn) return reply(`No problem, I've cancelled ${latest.orderId}. Nothing to pay 🙂`)
    return reply(`No problem, nothing will ship. I've passed your refund request for ${latest.orderId} to the owner, they'll send your money back.`)
  }
  // Cancelled for a refund: never "nothing to pay" to someone who paid. Their refund message got the real answer.
  if (latest?.status === "refund_held") {
    const paidIn = resolveRuntime().state.matches.byOrder(latest.orderId).length > 0
    if (/paid|sen[dt]|done|link|uplat|platio/i.test(body)) return say("Refund request covers it; no reply needed.")
    return reply(paidIn ? `Your refund for ${latest.orderId} is being arranged, the money goes back to the same payment method 🙏` : `${latest.orderId} is cancelled, nothing was paid so there's nothing to refund. Want something else? Just tell me 🙂`)
  }
  // Handed to a person (payment not found / asked for a human): don't re-ask for money, just reassure.
  const open0 = latest && (latest.status === "open" || latest.status === "part_paid") ? latest : undefined
  // Handed to the owner: never "the payment link works" to someone who says she paid.
  const handed = h.calls.includes("hand_to_owner")
  // Handled = the owner clicked Mark as handled AFTER the latest handoff (an older click doesn't count, QA-E M2).
  const handled = handed && !h.waiting
  if (open0 && handed)
    return reply(handled
      ? `Our team will message you here about the payment for ${open0.orderId} 🙏`
      : pick(`handed-${chatId}`, [`Our team is checking your payment, they'll update you here shortly 🙏`, `Someone from our team is looking into your payment right now and will update you here shortly 🙏`]))
  // Resolved by the owner (paid / shipped): give the real status instead of silence or a generic line.
  if (handed && handled && latest && !/paid|sen[dt]|thank|hvala|shukriya/i.test(body)) {
    if (latest.status === "shipped") return reply(`Good news, ${latest.orderId} is paid and already on its way 📦`)
    if (latest.status === "paid") return reply(`${latest.orderId} is paid, thank you! It's being packed now 📦`)
  }
  // "paid 👍" after the order already turned paid/shipped: the order.paid reply was the confirmation; don't greet again (I1).
  if (latest && (latest.status === "paid" || latest.status === "shipped") && /paid|sen[dt]|transfer|uplat|platio|poslao|done|link|\bqr\b|hvala|thank|shukriya|dhanyavad/i.test(body)) return say("Already confirmed by the order.paid reply; no reply needed.")
  // Still with a person (return pickup, complaint, asked for a human): no status line over it, just a neutral hold (QA-E M2).
  if (h.waiting && !open0) return reply(pick(`hold-${chatId}`, [`Our team has your message and will reply here shortly 🙏`, `Someone from our team will get back to you here soon 🙏`]))
  const open = latest && latest.status !== "shipped" ? latest : undefined
  // Not while a new order is being placed ("I'll send it by transfer" in the order message itself).
  if (open && !done.some((d) => d.name === "quote") && /paid|sen[dt]|transfer|status|uplat|platio|poslao|did you|got it/i.test(body)) {
    if (!done.length) return callTool("get_order_status", { orderId: open.orderId })
    const st = last.json
    // Money arrived without a clear order code; the owner is checking whose it is. No numbers we can't prove.
    if (st.paymentBeingChecked && st.remaining.minor > 0) return reply(`Thank you! A transfer without the order number came in and the shop is checking it's yours. I'll confirm here as soon as that's done 🙏`)
    // Fully paid → the order.paid event's reply ("paid, on its way") is the one confirmation; don't send a second.
    if (st.remaining.minor === 0) return say("Fully paid; the order.paid reply confirms it.")
    // A screenshot is being checked by the Screenshot reader; its outcome (claim.unverified / match) gets the one answer.
    if (st.received.minor === 0 && /screenshot/i.test(body)) return say("Screenshot under check; its result will be the reply.")
    // "0,00" stays a checkable number: if a payment lands while we type, the Fact checker catches the stale amount.
    if (st.received.minor === 0) return reply(`Hmm, nothing has arrived for ${open.orderId} yet (${st.received.display} so far). It's ${st.remaining.display}; the payment link above works any time, ${open.orderId} is already on it 🙏`)
    if (saidBalance(st)) return say("Balance already told; no second message.")
    return reply(`We have ${st.received.display} so far, ${st.remaining.display} left to pay. The payment link above takes the rest.`)
  }
  // Product photo → mock vision (image path → sku) → product card + "shall I order it?".
  const photo = /\[photo: products\/([A-Z0-9-]+)\.svg\]/.exec(body)?.[1]
  const pic = photo && catalog.items.find((i) => i.sku === photo)
  if (pic) {
    shown.set(chatId, pic.sku)
    if (!done.length) return callTool("quote", { items: [{ sku: pic.sku, qty: 1 }] })
    const sizes = pic.sizes ?? []
    const asked = /\bin (?:size )?(XS|S|M|L|XL|\d+-\d+y)\b/i.exec(body)?.[1]
    const fit = asked ? (sizes.some((z) => z.toLowerCase() === asked.toLowerCase()) ? `Yes, we have it in ${asked}! ` : `Sorry, no ${asked} in this one. `) : ""
    return callTool("send_reply", { text: `${fit}That's our ${pic.name}, ${last.json.total.display} (${config.tax.name} incl.). ${sizes.length > 1 ? `Sizes: ${sizes.join(", ")}.` : "One size fits all."} Shall I order it for you?`, product: pic.sku })
  }
  let items = itemsIn(body)
  if (!items.length && shown.has(chatId) && /\b(yes|da|take it|i'll take|order it|please)\b/i.test(body)) items = [{ sku: shown.get(chatId)!, qty: 1 }]
  if (items.length && (!open || done.some((d) => d.name === "quote"))) {
    if (!done.length) return callTool("quote", { items })
    if (last.name === "quote") return callTool("create_order", { items })
    const o = last.json
    const what = items.map((i) => (i.qty > 1 ? `${i.qty}x ${nameOf(i.sku)}` : nameOf(i.sku))).join(" + ")
    return reply(`Lovely choice! ${what} is ${o.due.display} (${config.tax.name} incl.). Tap Pay below, your order number ${o.orderId} travels with the payment, nothing to type 🙂`)
  }
  if (open) return reply(`Your order ${open.orderId} is saved. The payment link above works whenever you're ready.`)
  if (latest?.status === "shipped") return reply(pick(`shipped-${chatId}`, [`Your order ${latest.orderId} is already on its way 📦 Anything else I can help with?`, `${latest.orderId} has left us 📦 Tell me if you need anything else 🙂`]))
  // Greet once per chat, never mid-chat.
  if (h.replies.length) return reply(pick(`nudge-${chatId}`, [`Tell me what you'd like to know 🙂`, `Sure 😊 Anything else I can check for you?`]))
  return reply(`Hi, welcome to ${catalog.shop?.name ?? "our shop"}! Send me a screenshot from the live or tell me what you're looking for 🙂`)
}

/** This chat already heard exactly this received/remaining pair (mismatch reply vs "sent it" reply race). */
function saidBalanceIn(h: ReturnType<typeof history>, st: any): boolean {
  return h.replies.some((r) => r.text.includes(st.received.display) && r.text.includes(st.remaining.display))
}
/** Rewrite after a veto, using only numbers that came back from get_order_status in this loop. */
function correctedReply(done: Step[]): string {
  const st = done.find((d) => d.name === "get_order_status")?.json
  // Facts moved while we were thinking (e.g. owner matched a payment) → no stale numbers, just a promise to confirm.
  // The customer never saw the blocked draft, so no apology: just the clean message.
  if (!st || st.received.minor !== st.due.minor) return `Let me check the latest${st ? ` on ${st.orderId}` : ""} and get right back to you.`
  return `Payment received, thank you! ${st.received.display}, all paid. Your order ${st.orderId} is packed and on its way 📦`
}
