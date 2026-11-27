// Money Desk owner UI (WhatsApp Business look, ported from wabby/pixel). Vanilla JS, no deps.
// Consumes SSE /events (UiEvent, see src/ui/contract.ts). Owner-facing text is plain language; ids/rules live in "details".
"use strict"
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
/** "Try as a customer" chats: chat-guest-N, one fresh chat per click (server names them "Guest N"). */
const isGuest = (chatId) => /^chat-guest-\d+$/.test(chatId ?? "")
let ASSISTANT = "Front desk" // staff name for this market (internally: the Concierge agent); set from the roster in render()
const OPEN_MIN = 20 * 60, SHOP_MIN = 4 * 60 // the evening after the 8 PM live: 20:00–00:00 shop time (I1)
const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(Math.floor(min % 60)).padStart(2, "0")}`
/** Virtual day ms → shop clock "10:32". */
const clk = (t) => hhmm(OPEN_MIN + Math.min(1, Math.max(0, t) / (S.info?.dayMs ?? 240000)) * SHOP_MIN)

// wabby Avatar: initials = first + last word; soft colour per name.
const AV = [["#d9f2ec", "#0b5e53"], ["#e8e1fb", "#5b3fb0"], ["#fde7d2", "#9a4a0b"], ["#dde9fd", "#1d4fb3"], ["#fbdfee", "#a02467"], ["#dff3e3", "#1c7a3a"], ["#fff1c9", "#8a6100"], ["#e0f2f8", "#0b6b85"]]
const hash = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h }
const initials = (n) => { const p = n.replace(/[^\p{L}\p{N}\s.]/gu, "").trim().split(/\s+/); return (p.length > 1 ? p[0][0] + (/^\d+$/.test(p.at(-1)) ? p.at(-1) : p.at(-1)[0]) : (p[0] ?? "?").slice(0, 2)).toUpperCase() } // "Guest 10" → "G10"
const avatar = (name, cls = "") => { const [bg, fg] = AV[hash(name) % AV.length]; return `<div class="avatar ${cls}" style="background:${bg};color:${fg}">${esc(initials(name))}</div>` }
const ticks = (read) => `<svg class="ticks ${read ? "read" : ""}" aria-label="${read ? "Read" : "Delivered"}"><use href="#i-ticks"/></svg>`
/** Only touch the DOM when the markup changed: re-rendering every clock tick ate clicks and closed expanders. */
const setHTML = (el, html) => { if (el._h === html) return false; el._h = html; el.innerHTML = html; return true }
/** Escaped text with order codes kept on one line ("MD-0002" must not wrap at its hyphen). */
const txt = (s) => esc(s).replace(/\b[A-Z]{1,3}-\d+\b/g, '<span class="nw">$&</span>')
/** AI replies: one sentence per line. Breaks only before a capital letter, so "₹8,499.00" and "approx. 3 days" stay intact. */
const aiTxt = (s) => txt(s).replace(/([.!?])\s+(?=\p{Lu})/gu, "$1<br>")
const details = (lines) => (lines?.length ? `<details class="det"><summary>details</summary><div>${lines.map(esc).join("<br>")}</div></details>` : "")

let S
let speed = "normal"
// Per-chat "read up to t", persisted so replayed history doesn't bring badges back after a refresh.
let readMarks = {}
try { readMarks = JSON.parse(localStorage.getItem("md-read")) ?? {} } catch {}
const saveMarks = () => { try { localStorage.setItem("md-read", JSON.stringify(readMarks)) } catch {} }
function markRead(chatId) { const c = chat(chatId); c.unread = 0; if ((readMarks[chatId] ?? -1) < c.lastT) { readMarks[chatId] = c.lastT; saveMarks() } }
function fresh() {
  return {
    info: null, t: 0, running: false, ended: false, problems: [],
    chats: new Map(), // chatId → { chatId, name, items[], lastT, unread, fake }
    orderChat: new Map(), payments: new Map(), approvalsSeen: new Map(), // approvalId → needs_human payload
    req: new Map(), // chatId → payment-request card waiting for Mila's text (they go out as ONE message)
    payCard: new Map(), // paymentId → "Payment received" card
    orderCard: new Map(), // orderId → latest "Payment received" card
    orderItems: new Map(), // orderId → line items
    await: new Map(), // chatId → orderId whose next Mila reply becomes the caption of that order's card (no duplicate thank-you)
    askNote: new Map(), // `${chatId}:${paymentId}` → "needs you" notice
    orders: [], approvals: [], firstSeen: new Map(), decisions: [], lanes: [],
    selected: null, summary: null,
    typing: new Map(), // chatId → real ms until which the customer is "typing…"
    ownerHas: new Set(), // chats you replied in and haven't marked handled: the AI is quiet there
    milaTyping: new Map(), // chatId → real ms until which "Mila is typing…" (cleared by her reply)
    narr: null, // { text, chatId, tone, t } latest important thing (narration bar)
    asked: new Set(), // approvalIds already toasted
    deferAsk: new Map(), // chatId → needs_human payloads waiting for that chat's own claim
    decidedT: new Map(), // paymentId → when the owner decided (one time for the chat notice and the panel)
    handled: new Map(), // chatId → t the owner replied / marked it handled (clears "Needs you" until a newer alert)
    needN: 0, firstNeed: null, firstNeedSeen: false, // first "Needs you" of the evening gets a calm pulse + narration
  }
}
S = fresh()

// ───────── chats & thread items ─────────
function chat(chatId) {
  if (!S.chats.has(chatId)) {
    const known = S.info?.chats.find((c) => c.chatId === chatId)
    S.chats.set(chatId, { chatId, name: known?.name ?? chatId, items: [], lastT: 0, unread: 0, fake: false })
  }
  return S.chats.get(chatId)
}
const nameOfChat = (chatId) => (chatId ? chat(chatId).name : "?")
function push(chatId, item) {
  if (!chatId) return item
  const c = chat(chatId)
  // A payment request still waiting for Mila's text goes out first (it was sent before whatever comes now).
  const req = S.req.get(chatId)
  if (req && req !== item) { S.req.delete(chatId); push(chatId, req) }
  c.items.push(item)
  c.lastT = Math.max(c.lastT, item.t) // a deferred pay card carries an older t
  const loud = item.kind === "in" || item.kind === "shot" // only what the customer sent counts as unread
  if (S.selected === chatId) markRead(chatId)
  else if (loud && item.t > (readMarks[chatId] ?? -1)) c.unread++
  return item
}
/** Centered WhatsApp-style notice. parts are appended by later events (grouping), det = technical details. */
const note = (chatId, t, icon, text, tone = "info", det = []) => push(chatId, { kind: "note", t, icon, text, parts: [], tone, det })

/** The market's QR name: "UPI QR" (India) / "IPS QR" (Serbia), from day.started.paymentMethod (market.payment.qrName). */
const qrName = () => S.info?.paymentMethod ?? "QR"
const METHOD = { link: "Payment link", get ips_qr() { return qrName() }, bank_transfer: "Bank transfer" }
/** Staff member's first name for a role, from the market roster ("payments" → "Neha"). */
const staffName = (role, fallback) => window.R2?.staff().find((m) => m.role === role)?.name ?? fallback
/** WhatsApp-style business message card. card: "request" | "paid" | "shipped". */
const card = (chatId, t, kind, fields) => push(chatId, { kind: "card", card: kind, t, text: "", det: [], ...fields })
function paidCard(chatId, paymentId, orderId, t) {
  if (S.payCard.has(paymentId)) return S.payCard.get(paymentId)
  const p = S.payments.get(paymentId)
  if (!p || !chatId) return null
  const c = card(chatId, t, "paid", { paymentId, orderId, amount: p.amount, method: p.method ?? "bank_transfer", status: "received",
    det: [`payment ${paymentId} · bank line from "${p.payerName}"`, `bank reference: ${p.ref ? `"${p.ref}"` : "(none)"}`] })
  S.payCard.set(paymentId, c)
  S.orderCard.set(orderId, c)
  return c
}
/** Mila's reply to a money event becomes the text of that order's card when nothing else came in between. */
function caption(chatId, text) {
  const orderId = S.await.get(chatId)
  if (!orderId) return false
  S.await.delete(chatId)
  const items = chat(chatId).items
  const target = S.orderCard.get(orderId)
  const at = items.lastIndexOf(target)
  if (at < 0 || target.text) return false
  const between = items.slice(at + 1).filter((i) => i.kind !== "note")
  if (between.some((i) => !(i.kind === "card" && i.orderId === orderId))) return false // e.g. a blocked draft: keep the story in order
  target.text = text
  return true
}
function askIn(chatId, p, t) {
  const key = `${chatId}:${p.paymentId}`
  const pay = S.payments.get(p.paymentId)
  const ask = S.askNote.get(key) ?? note(chatId, t, "🙋", `Handed to you: is the ${pay?.amount.display ?? "payment"} from ${pay?.payerName ?? "?"} for this order?`, "warn", [])
  ask.det.push(`${p.approvalId}: ${p.reason}`)
  ask.ask = true
  ask.paymentId = p.paymentId
  ask.q = `the ${pay?.amount.display ?? "payment"} from ${pay?.payerName ?? "?"}`
  S.askNote.set(key, ask)
}
const claimed = (chatId) => chat(chatId).items.some((i) => i.kind === "shot" || (i.kind === "in" && /\bpaid\b/i.test(i.text)))
/** A held question waiting for this chat's claim: post it now, at the claim, if the money is still undecided. */
function flushAsks(chatId, t) {
  const xs = S.deferAsk.get(chatId)
  if (!xs || !claimed(chatId)) return
  S.deferAsk.delete(chatId)
  for (const p of xs) if (S.approvals.some((a) => a.paymentId === p.paymentId)) askIn(chatId, p, t)
}
/** Narration bar: one plain line about the latest important thing; click → that chat. */
function narrate(text, chatId, tone = "info") { S.narr = { text, chatId, tone, t: S.t, n: (S.narr?.n ?? 0) + 1 } }
const first = (name) => String(name ?? "?").split(" ")[0]
/** Mila (the Concierge) wakes on these: show "Mila is typing…" until her reply lands (or 8 s). */
const milaThinks = (chatId) => { if (chatId && live && !S.ownerHas.has(chatId)) S.milaTyping.set(chatId, Date.now() + 8000) } // no "typing…" while you have the chat
const productOf = (sku) => S.info?.catalog.find((x) => x.sku === sku)
const img = (sku, cls) => `<img class="${cls}" src="products/${esc(sku)}.svg" alt="${esc(productOf(sku)?.name ?? sku)}" loading="lazy" onerror="this.style.visibility='hidden'">`
const RULES = { ref: "the order number was on the transfer", order_code: "the order number was in the transfer note", human: "owner decision", screenshot: "screenshot + bank line agree" }

function onDomain(e) {
  const p = e.payload, t = e.t
  switch (e.type) {
    case "chat.message": {
      S.typing.delete(p.chatId)
      milaThinks(p.chatId)
      const c = chat(p.chatId)
      if (!c.items.some((i) => i.kind === "in") && !isGuest(p.chatId)) { const src = window.R2?.sourceLine(R2.sourceOf(p.chatId)); narrate(`New enquiry${src ? ` ${src}` : ""}: ${c.name}${p.photo ? " sent a photo" : ""} · “${p.text}”`, p.chatId) }
      push(p.chatId, { kind: "in", t, text: p.text, photo: p.photo ?? p.attachment?.sku, live: p.attachment?.source === "live_screenshot" })
      return void flushAsks(p.chatId, t)
    }
    case "chat.reply": {
      S.milaTyping.delete(p.chatId)
      const req = S.req.get(p.chatId)
      if (req) { S.req.delete(p.chatId); req.text = p.text; req.t = t; return void push(p.chatId, req) } // text + pay card = one message (the order card already shows the item)
      if (p.product) return void push(p.chatId, { kind: "out", t, text: p.text, product: p.product })
      if (caption(p.chatId, p.text)) return
      return void push(p.chatId, { kind: "out", t, text: p.text })
    }
    case "screenshot.sent":
      S.typing.delete(p.chatId)
      narrate(`${nameOfChat(p.chatId)} sent a payment screenshot · checking it against the bank…`, p.chatId, "warn")
      push(p.chatId, { kind: "shot", t, image: p.image })
      return void flushAsks(p.chatId, t)
    case "screenshot.read": {
      const shot = chat(p.chatId).items.findLast((i) => i.kind === "shot")
      if (shot) shot.read = p.claim ?? "unreadable"
      return
    }
    case "order.created":
      S.orderChat.set(p.orderId, p.chatId)
      S.orderItems.set(p.orderId, p.items ?? [])
      S.req.set(p.chatId, { kind: "card", card: "request", t, orderId: p.orderId, due: p.due, items: p.items ?? [], text: "",
        det: [`order ${p.orderId} created by ${e.actor}`, `pay link ${S.info?.payLinkBase ?? ""}${p.orderId} and the ${S.info?.paymentMethod ?? "QR"} code both carry ${p.orderId} → link/QR payments auto-match`] })
      return
    case "payment.received": {
      S.payments.set(p.paymentId, p)
      const chatId = S.orderChat.get(String(p.ref).toUpperCase())
      // Link / QR payers: the customer visibly opens the link, then the payment card follows.
      if (chatId && (p.method === "link" || p.method === "ips_qr")) push(chatId, { kind: "opened", t, text: p.method === "link" ? `🔗 Opened the payment link · paid ${p.amount.display}` : `▦ Scanned the ${qrName()} code · paid ${p.amount.display}` })
      if (!chatId) narrate(`A payment of ${p.amount.display} from ${p.payerName} has no order number · the desk is checking whose it is`, null, "warn")
      return
    }
    case "match.made": {
      const c = paidCard(S.orderChat.get(p.orderId), p.paymentId, p.orderId, t)
      if (c) c.det.push(`matched ${p.paymentId} → ${p.orderId} (rule "${p.rule}": ${RULES[p.rule] ?? p.rule})`)
      const pay = S.payments.get(p.paymentId)
      if (pay) narrate(`${nameOfChat(S.orderChat.get(p.orderId))} paid ${pay.amount.display}${pay.method === "link" ? " with the payment link" : pay.method === "ips_qr" ? ` by ${qrName()}` : " by bank transfer"} · matched to ${p.orderId}${p.rule === "human" ? " by your decision" : " automatically"}`, S.orderChat.get(p.orderId), "good")
      milaThinks(S.orderChat.get(p.orderId))
      return
    }
    case "owner.decided":
      if (!S.decidedT.has(p.paymentId)) S.decidedT.set(p.paymentId, t)
      return
    case "match.needs_human":
      S.approvalsSeen.set(p.approvalId, p)
      for (const c of p.candidates) {
        const chatId = S.orderChat.get(c.orderId)
        // The notice goes into a chat only once that customer has claimed a payment (else it reads as if they were suspected first).
        if (claimed(chatId)) askIn(chatId, p, t)
        else S.deferAsk.set(chatId, [...(S.deferAsk.get(chatId) ?? []), p])
      }
      {
        const pay = S.payments.get(p.paymentId)
        const who = p.candidates.map((c) => first(nameOfChat(S.orderChat.get(c.orderId)))).join(" or ")
        const msg = `Needs you: ${pay?.amount.display ?? "a payment"} from ${pay?.payerName ?? "?"} has no order number · is it ${who}'s? Money is held until you decide`
        narrate(msg, S.orderChat.get(p.candidates[0]?.orderId), "warn")
        if (live && !S.asked.has(p.approvalId)) { S.asked.add(p.approvalId); toast(`🙋 ${msg}`, "need") }
      }
      return
    case "amount.mismatch": {
      const c = S.orderCard.get(p.orderId)
      if (!c) return void note(p.chatId, t, "⚠️", `${p.paid.display} of ${p.due.display} paid so far`, "warn")
      c.status = p.paid.minor < p.due.minor ? "part" : "over"
      c.paid = p.paid; c.due = p.due; c.left = p.remaining
      S.await.set(p.chatId, p.orderId)
      milaThinks(p.chatId)
      if (p.paid.minor < p.due.minor) narrate(`${nameOfChat(p.chatId)} paid ${p.paid.display} of ${p.due.display} · ${ASSISTANT} asks for the rest (${p.remaining?.display ?? ""})`, p.chatId, "warn")
      return
    }
    case "claim.unverified":
      chat(p.chatId).fake = true
      milaThinks(p.chatId)
      narrate(`We can't find ${first(nameOfChat(p.chatId))}'s screenshot payment in your bank yet · nothing ships until the money arrives`, p.chatId, "warn")
      return void note(p.chatId, t, "🔎", "We can't find this payment in your bank yet. It may still be on its way, or the screenshot may not match. Nothing ships until the money arrives.", "warn", [`screenshot reference "${p.ref}" not in the bank feed`])
    case "order.paid": {
      const c = S.orderCard.get(p.orderId)
      if (c) { c.status = "paid"; c.det.push(`order ${p.orderId} fully paid`) }
      S.await.set(p.chatId, p.orderId)
      milaThinks(p.chatId)
      return
    }
    case "order.shipped": {
      narrate(`${nameOfChat(p.chatId)}'s order ${p.orderId} shipped 📦`, p.chatId, "good")
      return void card(p.chatId, t, "shipped", { orderId: p.orderId, items: S.orderItems.get(p.orderId) ?? [], det: [`order.shipped ${p.orderId} (Ship gate allowed: paid, no refund request)`] })
    }
    case "refund.requested": {
      // Already shipped/delivered → a return, not a paused shipment; unpaid → nothing to pause, the order is just cancelled.
      const o = S.orders.find((x) => x.orderId === p.orderId)
      const shipped = o?.status === "shipped" || chat(p.chatId).items.some((i) => i.kind === "card" && i.card === "shipped" && i.orderId === p.orderId)
      const unpaid = !shipped && o && !o.received.minor
      const text = shipped ? "Return requested after delivery" : unpaid ? "Customer cancelled this order (nothing was paid)" : "Customer asked for a refund · parcel held, not shipped"
      narrate(`${nameOfChat(p.chatId)}: ${text.toLowerCase()}`, p.chatId, "warn")
      return void note(p.chatId, t, "↩️", text, unpaid ? "info" : "warn", [`refund requested for ${p.orderId}`])
    }
    case "guard.vetoed": {
      const chatId = p.chatId ?? S.orderChat.get(p.orderId)
      if (p.guard === "ship_gate") {
        narrate(`Dispatch check held ${first(nameOfChat(chatId))}'s parcel: ${/refund/i.test(p.reason) ? "a refund was requested" : "the payment isn't confirmed yet"}`, chatId, "warn")
        return void note(chatId, t, "🔒", /refund/i.test(p.reason) ? "Parcel held: the customer asked for a refund" : "Parcel held until the payment is confirmed", "warn", [`Dispatch check (ship gate): ${p.reason}`])
      }
      if (p.guard === "stale_chase") {
        narrate(`${ASSISTANT}'s draft to ${first(nameOfChat(chatId))} asked for money that already arrived · stopped, the customer never saw it`, chatId, "bad")
        return void push(chatId, { kind: "blocked", t, draft: p.draft ?? "(draft text not available)", why: "Stale: money already arrived.", det: [`Stale chase check: ${p.reason}`] })
      }
      const o = S.orders.filter((x) => x.chatId === chatId).at(-1)
      const cur = S.info?.currency ?? ""
      const said = (p.bad ?? []).map((n) => `${n} ${cur}`).join(", ")
      const why = o ? `Said ${said}, but your records show ${o.received.display} received for ${o.orderId}.` : `Said ${said}, which isn't in your records.`
      narrate(`${ASSISTANT}'s draft to ${first(nameOfChat(chatId))} was stopped by the Fact check: it said ${said}${o ? ` but records show ${o.received.display}` : ""} · the customer never saw it`, chatId, "bad")
      milaThinks(chatId)
      return void push(chatId, { kind: "blocked", t, draft: p.draft ?? "(draft text not available)", why, det: [`Fact checker: ${p.reason}`] })
    }
  }
}

// ───────── status chip ─────────
function statusOf(chatId) {
  // Only an order that can still take money makes this chat "Needs you" (a paid/shipped candidate shows its real status).
  const takesMoney = (orderId) => ["open", "part_paid", undefined].includes(S.orders.find((x) => x.orderId === orderId)?.status)
  if (S.approvals.some((a) => a.candidates.some((c) => c.chatId === chatId && takesMoney(c.orderId)))) return ["Needs you", "warn"]
  const o = S.orders.filter((x) => x.chatId === chatId).at(-1)
  if (!o) return chat(chatId).items.length ? ["Chatting", "muted"] : ["", "muted"]
  if (o.status === "shipped") return ["Shipped", "good"]
  if (o.status === "refund_held") return ["Refund requested", "bad"]
  if (o.status === "paid") return ["Paid", "good"]
  if (chat(chatId).fake) return ["Payment not found", "warn"]
  if (o.status === "part_paid") return ["Part paid", "warn"]
  return ["Awaiting payment", "muted"]
}

// ───────── render ─────────
const isRead = (c, i) => c.items.some((x) => x.kind === "in" && x.t > i.t) || S.t - i.t > 8000
const typingNow = (m, chatId) => (m.get(chatId) ?? 0) > Date.now()
function preview(c) {
  if (typingNow(S.typing, c.chatId)) return `<span class="typ">typing…</span>`
  if (typingNow(S.milaTyping, c.chatId)) return `<span class="typ">${ASSISTANT} is typing…</span>`
  const last = c.items.findLast((i) => i.kind !== "note" && i.kind !== "opened")
  if (!last) return c.items.length ? esc(c.items.at(-1).text) : "<i>No messages yet</i>"
  if (last.kind === "out") return `${ticks(isRead(c, last))}<span>${esc(last.text)}</span>`
  if (last.kind === "shot") return "📷 Payment screenshot"
  if (last.kind === "in" && (last.photo || last.live)) return `📷 ${last.live ? "Live screenshot" : "Photo"} · ${esc(last.text)}`
  if (last.kind === "blocked") return "🚫 Draft blocked before sending"
  if (last.kind === "card") {
    const label = last.card === "request" ? `🧾 Order ${last.orderId} · Pay ${last.due.display}` : last.card === "paid" ? `${last.status === "part" ? "Part payment" : "Payment received"} · ${last.amount.display}` : `📦 Order ${last.orderId} shipped`
    return `${ticks(isRead(c, last))}<span>${esc(label)}</span>`
  }
  return esc(last.text)
}
/** Latest alert in a chat (handoff marker or a warning notice); the owner's reply / "handled" must be newer to clear it. */
const lastAlertT = (c) => Math.max(-1, ...c.items.filter((i) => i.kind === "handoff" || (i.kind === "note" && !i.ask && (i.tone === "warn" || i.tone === "bad"))).map((i) => i.t))
/** Does this chat need a person (owner)? "bad" | "warn" | null. Leaves the list once resolved:
 *  money questions → only an Approvals decision; anything else → the owner replies / marks it handled, or the order completes. */
function needOf(chatId) {
  const o = S.orders.filter((x) => x.chatId === chatId).at(-1)
  if (statusOf(chatId)[0] === "Needs you") return "warn"
  if (o?.status === "refund_held" && !o.received.minor) return null // cancelled before paying: nothing left to do
  if ((S.handled.get(chatId) ?? -1) >= lastAlertT(chat(chatId)) && S.handled.has(chatId)) return null
  if (chat(chatId).fake && (!o || o.status === "open" || o.status === "part_paid")) return "bad"
  if (window.R2?.handedOff(chatId)) return "warn"
  if (o?.status === "shipped" && chat(chatId).items.some((i) => i.kind === "note" && i.icon === "↩️")) return "warn" // return asked after delivery
  return null
}
let filter = "all"
const FILTERS = [["all", "All"], ["need", "Needs you"], ["unread", "Unread"], ["orders", "Orders"]]
const passes = (c, f) => f === "all" || (f === "need" ? !!needOf(c.chatId) : f === "unread" ? c.unread > 0 : S.orders.some((o) => o.chatId === c.chatId))
function renderChats() {
  // Guests stay listed even before their first message (refresh-safe); a scripted customer appears when they start typing.
  const all = [...S.chats.values()].filter((c) => c.items.length || c.chatId === S.selected || isGuest(c.chatId) || typingNow(S.typing, c.chatId)).sort((a, b) => b.lastT - a.lastT)
  const needN = (S.needN = all.filter((c) => needOf(c.chatId)).length)
  // The evening's first "Needs you": one calm narration line + a soft pulse on that row until it is opened.
  if (live && needN && !S.firstNeed) {
    const c = all.find((x) => needOf(x.chatId))
    const what = statusOf(c.chatId)[0] === "Needs you" || c.fake ? "payment" : c.items.some((i) => i.icon === "↩️") ? "return request" : "chat"
    S.firstNeed = c.chatId
    narrate(`${first(c.name)}'s ${what} needs you · click to see why`, c.chatId, "warn")
    setTimeout(render)
  }
  if (S.selected && S.selected === S.firstNeed) S.firstNeedSeen = true
  setHTML($("filters"), FILTERS.map(([k, label]) => { const n = k === "all" ? "" : all.filter((c) => passes(c, k)).length; return `<button data-filter="${k}" class="${filter === k ? "on" : ""} ${k === "need" && n ? "need" : ""}" role="tab" aria-selected="${filter === k}">${label}${n !== "" ? ` <span class="n">${n}</span>` : ""}</button>` }).join(""))
  $("needsPill").textContent = `🙋 ${needN} need${needN === 1 ? "s" : ""} you`
  $("needsPill").classList.toggle("hidden", !needN)
  const list = all.filter((c) => passes(c, filter) || c.chatId === S.selected)
  if (!list.length && all.length) return void setHTML($("chats"), `<div class="empty">${filter === "need" ? "Nothing needs you right now. ✓" : "No chats here."}</div>`)
  if (!list.length) {
    setHTML($("chats"), S.running ? `<div class="empty">Shop is open. Waiting for the first customer…</div>` : `<div class="empty">No chats yet.<br>Press <b>Start live</b> to open the shop.</div>`)
    return
  }
  setHTML($("chats"), list.map((c) => {
    const [st, tone] = statusOf(c.chatId)
    const need = needOf(c.chatId)
    return `<button class="row-chat ${S.selected === c.chatId ? "sel" : ""} ${need ? `need ${need}` : ""} ${need && c.chatId === S.firstNeed && !S.firstNeedSeen ? "pulse" : ""}" data-chat="${esc(c.chatId)}">
      ${avatar(c.name)}
      <div class="rc-main">
        <div class="rc-top"><span class="rc-name">${esc(c.name)}</span><span class="rc-time ${c.unread ? "hot" : ""}">${clk(c.lastT)}</span></div>
        <div class="rc-mid"><div class="rc-prev">${preview(c)}</div>${c.unread ? `<span class="unread">${c.unread}</span>` : ""}</div>
        ${st || need ? `<div class="rc-bot">${st ? `<span class="status ${tone}">${st}</span>` : ""}${need && st !== "Needs you" ? `<span class="need-dot">Needs you</span>` : ""}</div>` : ""}
      </div></button>`
  }).join(""))
}

/** "answered with Arjun · Ravi": the staff who helped just before this reply (Team panel has the full story). */
const withLine = (c, i) => { const h = window.R2?.helpers(c.chatId, i.t) ?? []; return h.length ? `<div class="with">answered with ${esc(h.join(" · "))}</div>` : "" }
function renderItem(c, i) {
  const time = `<span class="mt">${clk(i.t)}</span>`
  switch (i.kind) {
    case "note":
      if (i.ask && i.tone === "warn" && ["paid", "shipped"].includes(S.orders.filter((x) => x.chatId === c.chatId).at(-1)?.status))
        return `<div class="note info"><span>${i.icon} An unclear transfer looked like this order, but this order is already paid by its own payment · nothing to decide here</span>${details(i.det)}</div>`
      if (i.decided) return `<div class="note info"><span>${i.icon} You were asked about ${esc(i.q)} · you decided at ${clk(S.decidedT.get(i.paymentId) ?? i.decided)}</span>${details(i.det)}</div>`
      return `<div class="note ${i.tone}"><span>${i.icon} ${esc([i.text, ...i.parts].join(" · "))}</span><span class="nt">${clk(i.t)}</span>
        ${i.ask && i.tone === "warn" ? `<button class="note-btn" data-goto="approvals">Open Approvals</button>` : ""}${details(i.det)}</div>`
    case "shot": {
      const img = i.image
      const body = img.unreadable ? `<div class="shot-amt">unreadable</div>` : `<div class="shot-amt">${esc(img.amount.display)}</div><div class="shot-ref">ref ${esc(img.ref)} · ${esc(img.time)}</div>`
      const read = !i.read ? "" : i.read === "unreadable" ? `<div class="shot-read">🔍 ${esc(staffName("payments", "Payments"))} couldn't read this image</div>` : `<div class="shot-read">🔍 ${esc(staffName("payments", "Payments"))} read: ${esc(i.read.amount.display)}, ref ${esc(i.read.ref)}</div>`
      return `<div class="msg in"><div class="bubble shot"><div class="shot-card"><div class="shot-bank">🏦 Bank app · transfer</div>${body}<div class="shot-ok">✔ Completed</div></div>${read}<div class="meta">${time}</div></div></div>`
    }
    case "blocked":
      return `<div class="msg out"><div class="bubble blocked"><div class="by"><span class="ai">AI</span> ${ASSISTANT} · draft blocked before sending</div>
        <div class="draft">${esc(i.draft)}</div><div class="bwhy">🛡️ ${esc(i.why)} The customer never saw this.</div>${details(i.det)}<div class="meta">${time}<span class="only">only you see this</span></div></div></div>`
    case "card": return renderCard(c, i, time)
    case "handoff": return `<div class="handoff">🙋 Handed to a person · waiting for you (owner) <span class="nt">${clk(i.t)}</span></div>`
    case "opened": return `<div class="opened">${esc(i.text)} <span class="nt">${clk(i.t)}</span></div>`
    case "out":
      if (i.product) {
        const pr = productOf(i.product) ?? { name: i.product, price: "", sizes: [] }
        return `<div class="msg out"><div class="bubble card-msg"><div class="by"><span class="ai">AI</span> ${ASSISTANT}</div><div class="wa-text">${aiTxt(i.text)}</div>${withLine(c, i)}
          <div class="wa-card"><div class="prod">${img(i.product, "")}<div><div class="pn">${esc(pr.name)}</div><div class="pp">${esc(pr.price)}</div><div class="ps">Sizes: ${esc((pr.sizes ?? []).join(", ") || "one size")}</div></div></div></div>
          <div class="meta">${time}${ticks(isRead(c, i))}</div></div></div>`
      }
      if (i.owner) return `<div class="msg out"><div class="bubble"><div class="by">You · owner</div>${txt(i.text)}<div class="meta">${time}${ticks(isRead(c, i))}</div></div></div>`
      return `<div class="msg out"><div class="bubble"><div class="by"><span class="ai">AI</span> ${ASSISTANT}</div>${aiTxt(i.text)}${withLine(c, i)}<div class="meta">${time}${ticks(isRead(c, i))}</div></div></div>`
    default:
      if (i.live) { const src = window.R2?.sourceOf(c.chatId); return `<div class="msg in"><div class="bubble photo"><div class="live-shot">${i.photo ? `<img class="photo-img shot-live" src="products/live/${esc(i.photo)}.svg" alt="Screenshot of the live: ${esc(productOf(i.photo)?.name ?? i.photo)}" loading="lazy" onerror="this.onerror=null;this.src='products/${esc(i.photo)}.svg'">` : `<span class="ls-badge">● LIVE</span>`}${src?.liveTitle ? `<span class="ls-src">${esc(src.liveTitle)}</span>` : ""}</div><div class="photo-cap">${txt(i.text)}</div><div class="meta">${time}</div></div></div>` }
      if (i.photo) return `<div class="msg in"><div class="bubble photo">${img(i.photo, "photo-img")}<div class="photo-cap">${txt(i.text)}</div><div class="meta">${time}</div></div></div>`
      return `<div class="msg in"><div class="bubble">${txt(i.text)}<div class="meta">${time}</div></div></div>`
  }
}

const itemName = (sku) => S.info?.catalog.find((x) => x.sku === sku) ?? { name: sku, price: "" }
const lines = (items) => items.map((it) => `${itemName(it.sku).name}${it.qty > 1 ? ` × ${it.qty}` : ""}`).join(", ")
/** Placeholder QR (not scannable): deterministic modules from the order id + the three finder squares. */
function fakeQr(seed) {
  let h = hash(seed), cells = ""
  const finder = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7" fill="none" stroke="#111" stroke-width="1"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
    if ((x < 8 && y < 8) || (x > 16 && y < 8) || (x < 8 && y > 16)) continue
    h = (h * 1103515245 + 12345) >>> 0
    if (h & 0x10000) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`
  }
  return `<svg class="qr-svg" viewBox="-1 -1 27 27" aria-label="${esc(qrName())} code (placeholder)" fill="#111">${finder(0.5, 0.5)}${finder(17.5, 0.5)}${finder(0.5, 17.5)}${cells}</svg>`
}
const row = (k, v, cls = "") => `<div class="wa-row ${cls}"><span>${k}</span><b>${v}</b></div>`

/** WhatsApp Business card bubble on the business (right) side: header strip, optional text from Mila, rows, buttons. */
function renderCard(c, i, time) {
  const o = S.orders.find((x) => x.orderId === i.orderId)
  const guest = isGuest(c.chatId)
  const foot = `${details(i.det)}<div class="meta">${time}${ticks(isRead(c, i))}</div>`
  const by = `<div class="by"><span class="ai">AI</span> ${ASSISTANT}</div>`
  const text = i.text ? `<div class="wa-text">${txt(i.text)}</div>` : ""
  if (i.card === "request") {
    const open = !o || o.status === "open" || o.status === "part_paid"
    // A transfer for this order is held for the owner: no Pay button (the customer may already have paid).
    const held = open && claimed(c.chatId) && S.approvals.some((a) => a.candidates.some((x) => x.orderId === i.orderId))
    const owed = o && o.status === "part_paid" ? o.left.display : i.due.display
    const method = qrName()
    const itemsHtml = i.items.map((it) => row(`<span class="wa-it">${itemName(it.sku).category === "delivery" ? "🚚 " : img(it.sku, "wa-thumb")}${esc(itemName(it.sku).name)}${it.qty > 1 ? ` × ${it.qty}` : ""}</span>`, esc(itemName(it.sku).price))).join("")
    const pay = held ? `<span class="wa-btn held">⏳ A transfer is being checked by the shop</span>`
      : open ? (guest && S.info ? `<a class="wa-btn primary" href="/pay/${esc(i.orderId)}" target="_blank" rel="noopener" title="Opens the simulated checkout (test mode) in a new tab">🔒 Pay ${esc(owed)}</a>` : `<span class="wa-btn primary" title="What the customer sees (simulated)">🔒 Pay ${esc(owed)}</span>`)
      : o.status === "refund_held" ? `<span class="wa-btn held">↩ Refund requested</span>` : `<span class="wa-btn done">✓ Paid</span>`
    const qr = open && !held ? `<details class="wa-qr"><summary class="wa-btn">▦ Pay with ${esc(method)}</summary>
        <div class="qr-box">${fakeQr(i.orderId)}<div class="qr-txt">Scan in any bank app. The code already holds <b>${esc(owed)}</b> and reference <b>${esc(i.orderId)}</b>, so there's nothing to type.</div>
        ${guest && S.info ? `<button class="wa-btn primary" data-act="pay_qr">Simulate scan &amp; pay</button>` : ""}</div></details>` : ""
    return `<div class="msg out"><div class="bubble card-msg">${by}${text}
      <div class="wa-card"><div class="wa-head brand">🧾 Order ${esc(i.orderId)}</div>
        <div class="wa-body">${itemsHtml}${row("Total", esc(i.due.display), "total")}<div class="wa-note">${esc(S.info?.taxName ?? "VAT")} incl. · ${esc(S.info?.business?.split(" · ")[0] ?? "")}</div></div>
        <div class="wa-btns">${pay}${qr}</div>
        <div class="wa-link">Secure payment link · test mode · ${esc(S.info?.payLinkBase ?? "")}${esc(i.orderId)}</div>
      </div>${foot}</div></div>`
  }
  if (i.card === "paid") {
    const status = i.status === "paid" ? row("Status", "✓ Paid", "good")
      : i.status === "part" ? row("Status", `${esc(i.paid.display)} of ${esc(i.due.display)}${i.left ? ` · ${esc(i.left.display)} left` : ""}`, "warn")
      : i.status === "over" ? row("Status", `${esc(i.paid.display)} for ${esc(i.due.display)} · the shop will sort out the difference`, "warn")
      : row("Status", "Received")
    return `<div class="msg out"><div class="bubble card-msg">${by}
      <div class="wa-card"><div class="wa-head ${i.status === "part" || i.status === "over" ? "warn" : "good"}">${i.status === "part" ? "◐ Part payment received" : "✓ Payment received"}</div>
        ${text ? `<div class="wa-body">${text}</div>` : ""}
        <div class="wa-body">${row("Amount", esc(i.amount.display))}${row("Method", esc(METHOD[i.method] ?? i.method))}${row("Order", esc(i.orderId))}${status}</div>
      </div>${foot}</div></div>`
  }
  const step = (label, on) => `<span class="st ${on ? "on" : ""}">${on ? "✓" : "○"} ${label}</span>`
  return `<div class="msg out"><div class="bubble card-msg">${by}
    <div class="wa-card"><div class="wa-head good">📦 Order shipped</div>
      ${text ? `<div class="wa-body">${text}</div>` : ""}
      <div class="wa-body">${row("Order", esc(i.orderId))}${i.items.length ? row("Item", esc(lines(i.items))) : ""}${row("Status", "Shipped", "good")}${row("Tracking", "added when the courier scans it")}</div>
      <div class="wa-steps">${step("Ordered", true)}<i></i>${step("Paid", true)}<i></i>${step("Shipped", true)}</div>
    </div>${foot}</div></div>`
}

const PLACEHOLDER = document.getElementById("messages").innerHTML
let pickChat = null
function renderThread() {
  if (pickChat !== S.selected) { pickChat = S.selected; setPick(null) } // a picked item never carries over to another guest
  const c = S.selected && S.chats.get(S.selected)
  $("composer").classList.toggle("hidden", !isGuest(S.selected))
  // Guest item picker: open until this guest has an order, then collapsed (the toggle overrides per chat).
  const pickOpen = pickerOpen.get(S.selected) ?? !S.orders.some((o) => o.chatId === S.selected)
  $("composer").classList.toggle("picker-closed", !pickOpen)
  $("pickToggle").textContent = pickOpen ? "Hide items ▴" : "Show items ▾"
  $("pickToggle").setAttribute("aria-expanded", String(pickOpen))
  $("ownerBar").classList.toggle("hidden", !c || isGuest(S.selected))
  $("ownerBar").querySelector("b").textContent = `${ASSISTANT} (AI)`
  // Handed to the owner → the AI stops speaking for you here: the bar becomes your own input.
  const mine = !!c && (!!window.R2?.handedOff(c.chatId) || c.items.some((i) => i.kind === "handoff"))
  for (const id of ["obAi", "obBot"]) $(id).classList.toggle("hidden", mine)
  $("obText").classList.toggle("hidden", !mine)
  $("ownerBar").querySelector(".ob-send").disabled = !mine
  // After your own reply the AI is quiet until you hand the chat back, so the button must stay.
  $("obDone").classList.toggle("hidden", !c || (!S.ownerHas.has(c.chatId) && (!needOf(c.chatId) || statusOf(c.chatId)[0] === "Needs you")))
  document.body.classList.toggle("in-thread", !!c)
  if (!c) {
    // No chat open (e.g. right after a market switch): never leave the previous market's thread on screen.
    $("tName").textContent = S.info?.business?.split(" · ")[0] ?? "Your shop"
    $("tSrc").textContent = ""; $("tStatus").textContent = ""; $("tStatus").className = "status"
    $("tSub").textContent = "Pick a chat on the left"
    $("tAvatar").outerHTML = '<div class="avatar md" id="tAvatar"></div>'
    const box = $("messages")
    if (box.dataset.chat !== "") { box._h = null; box.dataset.chat = ""; box.innerHTML = PLACEHOLDER }
    return
  }
  $("tName").textContent = c.name
  $("tSrc").textContent = window.R2?.sourceLine(R2.sourceOf(c.chatId)) ?? ""
  $("tAvatar").outerHTML = avatar(c.name, "md").replace('class="avatar md"', 'class="avatar md" id="tAvatar"')
  const o = S.orders.filter((x) => x.chatId === c.chatId).at(-1)
  $("tSub").textContent = o
    ? `Order ${o.orderId} · ${o.due.display}${o.received.minor ? ` · ${o.received.display} received` : ""}`
    : isGuest(c.chatId) ? "Pick an item below to place an order" : "No order yet"
  const [st, tone] = statusOf(c.chatId)
  $("tStatus").className = `status ${tone}`
  $("tStatus").textContent = st
  const box = $("messages")
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120
  const open = new Set([...box.querySelectorAll("details[open]")].map((d) => d.dataset.k))
  const changed = setHTML(box, `<div class="day-chip">Today</div>
    <div class="biz-note"><svg class="ic"><use href="#i-lock"/></svg> ${ASSISTANT} (AI) answers this chat for ${esc(S.info?.business ?? "the shop")}. Payments are checked against your bank before anything ships.</div>` +
    (c.items.length ? c.items.map((i) => renderItem(c, i)).join("") : `<div class="note info"><span>No messages yet. ${isGuest(c.chatId) ? "Pick an item below to start." : ""}</span></div>`) +
    (typingNow(S.typing, c.chatId) ? `<div class="msg in"><div class="bubble"><div class="typing" aria-label="${esc(c.name)} is typing"><i></i><i></i><i></i></div></div></div>` : "") +
    (typingNow(S.milaTyping, c.chatId) ? `<div class="msg out"><div class="bubble"><div class="typing-lbl">${ASSISTANT} is typing…</div><div class="typing"><i></i><i></i><i></i></div></div></div>` : ""))
  if (!changed) return
  box.querySelectorAll("details").forEach((d, k) => { d.dataset.k = k; if (open.has(String(k))) d.open = true })
  if (atBottom || box.dataset.chat !== c.chatId) box.scrollTop = box.scrollHeight
  box.dataset.chat = c.chatId
}

function plainWhy(c, payerName) {
  const out = []
  if (/screenshot/i.test(c.reason)) out.push(`${nameOfChat(c.chatId)} sent a screenshot of this payment`)
  if (/amount equals due/i.test(c.reason)) out.push("amount matches this order")
  if (payerName) out.push(`bank says the payer is "${payerName}"`)
  return out.join(" · ") || c.reason
}
function renderApprovals() {
  const n = S.approvals.length
  for (const b of [$("apprCount"), $("apprBadge")]) { b.textContent = n; b.classList.toggle("hidden", !n) }
  // One card per payment: the Matcher may open several questions (A-01, A-02, A-03) about the same money.
  const byPay = new Map()
  for (const a of S.approvals) byPay.set(a.paymentId, [...(byPay.get(a.paymentId) ?? []), a])
  setHTML($("approvals"), !n
    ? `<div class="empty-card"><div class="ec-icon">✓</div><b>Nothing needs you right now</b><p>${ASSISTANT} and the desk handle payments that prove themselves (payment link, QR, the right order number). Anything uncertain waits here for you: the desk never decides it, so nothing ships on money you haven't confirmed.</p></div>`
    : [...byPay.values()].map((as) => {
      const pay = as[0].payment
      const twice = as.find((a) => a.paidTwice)?.paidTwice
      const ids = esc(as.map((a) => a.id).join(","))
      // Paid twice: her own order is already paid in full, so this is extra money. Offer to send it back (or keep it aside).
      if (twice && pay && !as.some((a) => a.candidates.length)) return `<div class="card">
        <div class="card-top"><b>Paid twice on ${esc(twice.orderId)}</b><span class="countdown" title="Uncertain money always waits for you">Waiting for you · money held</span></div>
        <div class="amt">${esc(pay.amount.display)}</div>
        <div class="from">from <b>${esc(pay.payerName)}</b> · reference “${esc(pay.ref || twice.orderId)}” is ${esc(nameOfChat(twice.chatId))}'s order, already paid in full (${esc(twice.due.display)}). This payment is extra.</div>
        <button class="approve" data-appr="${ids}" data-refund="1">↩ Refund ${esc(pay.amount.display)} to ${esc(pay.payerName)}
          <span class="sub">Accounts books it: held money → Bank ↓ (refund out)</span></button>
        <button class="reject" data-appr="${ids}">Keep the money aside for now</button>
        ${details(as.map((a) => `${a.id} · payment ${a.paymentId}: ${a.reason}`))}
      </div>`
      const cands = new Map() // orderId → { approval, candidate, reasons[] }
      for (const a of as) for (const c of a.candidates) {
        const x = cands.get(c.orderId) ?? { a, c, why: [] }
        x.why.push(plainWhy(c, pay?.payerName))
        cands.set(c.orderId, x)
      }
      const btns = [...cands.values()].map(({ a, c, why }) => {
        const o = S.orders.find((x) => x.orderId === c.orderId)
        return `<button class="approve" data-appr="${esc(a.id)}" data-order="${esc(c.orderId)}">✓ It's ${esc(nameOfChat(c.chatId))}'s order
          <span class="sub">Order ${esc(c.orderId)}${o ? ` · ${esc(o.due.display)}` : ""}</span></button>
          <div class="why">${esc([...new Set(why.join(" · ").split(" · "))].join(" · "))}</div>`
      }).join("")
      return `<div class="card">
        <div class="card-top"><b>Who sent this payment?</b><span class="countdown" title="Uncertain money always waits for you: nothing is matched or shipped until you decide">Waiting for you · money held</span></div>
        ${pay ? `<div class="amt">${esc(pay.amount.display)}</div><div class="from">from <b>${esc(pay.payerName)}</b> · ${pay.ref ? `reference “${esc(pay.ref)}” is not an order number` : "no reference on the transfer"}</div>` : ""}
        ${btns}
        <button class="reject" data-appr="${esc(as.map((a) => a.id).join(","))}">✕ ${cands.size > 1 ? "None of these" : "Not this order"} · keep the money aside</button>
        ${details(as.flatMap((a) => [`${a.id} · payment ${a.paymentId}: ${a.reason}`, ...a.candidates.map((c) => `  ${c.orderId}: ${c.reason} (confidence ${Math.round(c.confidence * 100)}%)`)]))}
      </div>`
    }).join(""))
  setHTML($("decisions"), S.decisions.length
    ? `<div class="h">Decisions today</div>` + S.decisions.map((d) => `<div class="dec click"><div>${esc(d.text)}</div><div class="how">👆 You decided at ${clk(S.decidedT.get(d.paymentId) ?? d.t)}</div>${details([d.raw])}</div>`).join("")
    : "")
}

/** Owner lane line → plain-language decision. "waiting for the owner" lines are not decisions. */
function decision(text, t) {
  const m = /^(A-\d+) (approved (MD-\d+)|rejected|refunded|approve failed)/.exec(text)
  if (!m) return null
  const ap = S.approvalsSeen.get(m[1])
  const pay = ap && S.payments.get(ap.paymentId)
  const what = pay ? `${pay.amount.display} from ${pay.payerName}` : "the payment"
  const plain = m[3] ? `You approved: ${what} → ${nameOfChat(S.orderChat.get(m[3]))}'s order (${m[3]})`
    : m[2] === "rejected" ? `You kept aside: ${what} (not matched to any order, nothing ships on it)`
    : m[2] === "refunded" ? `You refunded: ${what} went back (paid twice). Accounts booked it as a refund out (Bank ↓)`
    : `Couldn't approve ${what}: it was already booked to another order.`
  if (ap && !S.decidedT.has(ap.paymentId)) S.decidedT.set(ap.paymentId, t)
  return { text: plain, t, raw: text, paymentId: ap?.paymentId }
}

let lanesDrawn = -1
function renderLanes() {
  if (lanesDrawn === S.lanes.length) return
  lanesDrawn = S.lanes.length
  const box = $("lanes")
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60
  const who = (a) => a.replace(/^Concierge\b/, `${ASSISTANT} (AI) ·`)
  box.innerHTML = S.lanes.length ? S.lanes.slice(-300).map((l) => `<div class="lane"><span class="lt">${clk(l.t)}</span><span class="la" style="color:${AV[hash(l.agent) % AV.length][1]}">${esc(who(l.agent))}</span><span class="lx">${esc(l.text)}</span></div>`).join("") : `<div class="empty">Agent activity appears here once the day starts.</div>`
  if (atBottom) box.scrollTop = box.scrollHeight
}

function renderTop() {
  const dayMs = S.info?.dayMs ?? 240000
  $("clock").textContent = S.info ? clk(S.t) : hhmm(OPEN_MIN)
  $("clockEnd").textContent = S.running ? `closes ${hhmm(OPEN_MIN + SHOP_MIN)}` : S.ended ? "closed" : `opens ${hhmm(OPEN_MIN)}`
  $("progress").style.width = `${Math.min(100, (S.t / dayMs) * 100)}%`
  if (S.info) {
    $("biz").textContent = S.info.business
    // Logo initials follow the active shop ("Meera Sarees" → MS, "Lana Moda" → LM).
    document.querySelector(".logo").textContent = S.info.business.split(" · ")[0].split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()
  }
  $("daystate").textContent = S.ended
    ? (S.problems.length ? "Day closed · your choices changed the day (see Summary)" : "Day closed · books match the bank")
    : S.running ? `WhatsApp Business · ${S.info.speed === "fast" ? "fast" : "normal"} speed` : "WhatsApp Business · shop closed"
  $("start").textContent = S.ended ? "Run again" : "Start live"
  $("start").classList.toggle("hidden", S.running)
  $("live").classList.toggle("hidden", !S.running)
  $("live").classList.toggle("paused", !!S.paused)
  $("live").querySelector(".lv-shop").nextSibling.textContent = S.paused ? "stopped" : "open"
  $("stopBtn").classList.toggle("hidden", !S.running)
  $("stopBtn").textContent = S.paused ? "▶ Resume live" : "⏹ Stop live"
  $("stopBtn").classList.toggle("btn-brand", !!S.paused)
  $("stopBtn").classList.toggle("btn-ghost", !S.paused)
  const hasOrder = S.orders.some((o) => o.chatId === S.selected) // refund needs an order first
  const owes = S.orders.some((o) => o.chatId === S.selected && (o.status === "open" || o.status === "part_paid")) // pay/underpay/fake need money still owed
  // After close the shop takes no new messages, but an open order can still be paid by link (the day process stays alive).
  const canAct = (b) => S.running || (S.ended && b.dataset.act === "pay_link")
  $("composer").querySelectorAll("button").forEach((b) => (b.disabled = b.id !== "pickToggle" && (!canAct(b) || ((b.id === "sendPhoto" || b.id === "orderPick") && !pick) || (b.dataset.act && !(b.dataset.act === "refund" ? hasOrder : owes)))))
  $("guestText").disabled = !S.running
  $("guestText").placeholder = S.running ? `Type as the customer, e.g. “${S.info?.currency === "RSD" ? "Niš 18000, how many days?" : "Pune 411038, how many days?"}”` : S.ended ? "Shop closed for tonight · open orders can still be paid by link" : "Start live first"
  $("playBtn").disabled = !S.running
  $("summaryBtn").disabled = !S.info
  const n = S.narr, bar = $("narr")
  bar.classList.toggle("hidden", !n)
  if (n && bar._n !== n.n) {
    bar._n = n.n
    bar.className = `narr ${n.tone} flash`
    $("narrText").textContent = n.text
    $("narrTime").textContent = clk(n.t)
    bar.disabled = !n.chatId
    bar.querySelector(".go").classList.toggle("hidden", !n.chatId)
  }
}

window.needCount = () => S.needN // Advanced network shows the same "waiting for you" number as the top bar
let raf = 0
const render = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (window.R2) ASSISTANT = R2.front(); renderTop(); renderChats(); renderThread(); renderApprovals(); renderLanes(); window.R2?.renderPanel() }) }

// ───────── events ─────────
function apply(e) {
  if (e.t > S.t) S.t = e.t
  switch (e.kind) {
    case "day.started": {
      S = fresh()
      S.info = e
      S.running = true
      if (live) { readMarks = {}; saveMarks() } // a new day (Run again), not a replay
      else window.R2?.hideIntro() // refresh mid-day: the replay shows the running day, not the intro
      speed = e.speed
      document.querySelectorAll("[data-speed]").forEach((x) => x.classList.toggle("on", x.dataset.speed === e.speed))
      for (const c of e.chats) chat(c.chatId)
      // Item picker: image tiles grouped by the market catalog's own categories (sarees, lehengas… / dresses, coats…).
      const groups = [...new Set(e.catalog.map((i) => i.category ?? "accessories"))].filter((k) => k !== "delivery").map((k) => [k, k[0].toUpperCase() + k.slice(1)]) // courier fee lines are not products
      $("items").innerHTML = groups.map(([k, label]) => {
        const xs = e.catalog.filter((i) => (i.category ?? "accessories") === k)
        return xs.length ? `<div class="tile-grp">${label}</div><div class="tiles">${xs.map((i) => `<button class="tile" data-pick="${esc(i.sku)}">${img(i.sku, "")}<b>${esc(i.name)}</b><span>${esc(i.price)}</span></button>`).join("")}</div>` : ""
      }).join("")
      setPick(null)
      pickerOpen.clear()
      $("modal").classList.add("hidden")
      lanesDrawn = -1
      break
    }
    case "domain": onDomain(e); break
    case "lane": {
      S.lanes.push(e)
      if (e.agent === "Owner") { const d = decision(e.text, e.t); if (d) S.decisions = [d, ...S.decisions.filter((x) => !(/^A-\d+ refunded/.test(e.text) && x.paymentId === d.paymentId))] } // refund replaces its "kept aside" line
      break
    }
    case "state":
      S.orders = e.orders
      S.approvals = e.approvals
      for (const a of e.approvals) S.approvalsSeen.set(a.id, { ...S.approvalsSeen.get(a.id), ...a })
      // A question is answered once no approval about that payment is pending (approved, rejected or auto).
      for (const n of S.askNote.values())
        if (n.ask && !e.approvals.some((a) => a.paymentId === n.paymentId)) { n.ask = false; n.tone = "info"; n.decided = e.t }
      break
    case "summary": S.summary = e; if (e.final) S.problems = e.problems; if (!$("modal").classList.contains("hidden")) renderSummary(e); break
    case "day.ended":
      S.running = false; S.ended = true; S.problems = e.problems
      if (live) toast(S.approvals.length ? `Shop closed. ${S.approvals.length} payment still waits for your decision in Approvals.` : "Shop closed for tonight. Open orders can still be paid by link; Summary has the end-of-day report.")
      break
    case "error": if (live) toast(e.message, true); break
    case "owner.msg": push(e.chatId, { kind: "out", t: e.t, text: e.text, owner: true }); S.handled.set(e.chatId, e.t); S.ownerHas.add(e.chatId); break
    case "owner.handled": S.ownerHas.delete(e.chatId); S.handled.set(e.chatId, e.t); note(e.chatId, e.t, "✓", "You marked this chat as handled", "info"); break
    case "paused": S.paused = e.paused; if (e.paused) S.milaTyping.clear(); break
    case "speed":
      if (S.info) S.info.speed = e.speed
      speed = e.speed
      document.querySelectorAll("[data-speed]").forEach((x) => x.classList.toggle("on", x.dataset.speed === e.speed))
      break
    case "guest.created": { const c = chat(e.chatId); c.name = e.name; c.lastT = e.t; break }
    case "typing": if (live) { S.typing.set(e.chatId, Date.now() + 3500); const c = chat(e.chatId); if (!c.items.length) c.lastT = e.t } break
  }
  window.R2?.onEvent(e)
  render()
}

let pick = null // guest's picked sku (item tiles)
const pickerOpen = new Map() // guest chatId → picker toggled open/closed by the user
function setPick(sku) {
  pick = sku
  document.querySelectorAll("[data-pick]").forEach((x) => x.classList.toggle("on", x.dataset.pick === sku))
  $("pickName").textContent = sku ? `${productOf(sku)?.name} · ${productOf(sku)?.price}` : "No item picked"
  // Colour / size choices from the market catalogue, so "Order this item" says exactly what to book.
  const pr = sku && S.info?.market?.products?.find((x) => x.sku === sku)
  const opt = (label, xs, id) => xs.length > 1 ? `<label>${label} <select id="${id}">${xs.map(([v, n]) => `<option value="${esc(v)}" ${n ? "" : "disabled"}>${esc(v)}${n ? "" : " (sold out)"}</option>`).join("")}</select></label>` : ""
  $("pickOpts").innerHTML = pr ? opt("Colour", (pr.colours ?? []).map((c) => [c.name, c.stock]).sort((a, b) => !a[1] - !b[1]), "pickColour") + opt("Size", (pr.sizes ?? []).map((z) => [z.size, z.stock]).sort((a, b) => !a[1] - !b[1]), "pickSize") : ""
  $("sendPhoto").disabled = $("orderPick").disabled = !sku || !S.running
}
let live = false // the server replays the day's history on connect; no toasts for replayed events
setTimeout(() => (live = true), 1000)
// Agents live graph (ui/agents-viz.js): same events; replayed history is applied without motion.
const viz = window.AgentsViz?.mount($("agentsViz"))
$("showLog").onclick = (ev) => { const show = $("lanes").classList.toggle("hidden"); ev.target.textContent = show ? "Show log" : "Show graph"; $("agentsViz").classList.toggle("hidden", !show) }
new EventSource("/events").onmessage = (m) => { try { const e = JSON.parse(m.data); apply(e); viz?.onEvent(e, { instant: !live }) } catch (err) { console.error(err) } }

// ───────── summary ─────────
const LABELS = {
  "Received (bank feed)": ["💰", "Money received", "Everything that landed in your bank today"],
  "Refunded (paid out)": ["↩️", "Refunded", "Money sent back to customers"],
  "Net (received − refunded)": ["🏦", "Net", "Received minus refunds"],
  "Pending (orders not shipped)": ["⏳", "Still owed", "Orders not paid in full yet"],
  "Refund held (not shipped)": ["✋", "Cancelled by refund request", "Never shipped; money that came in is paid back (see Refunded)"],
  "Returns asked after shipping": ["📦", "Returns asked after shipping", "Parcel already left; you arrange the return"],
  "Overpaid orders (paid more than due)": ["⚠️", "Overpaid orders", "An order got more money than it costs: refund the extra"],
  "Awaiting owner decision (held)": ["🙋", "Awaiting your decision", "Held, not matched, nothing shipped on it. Decide in Approvals"],
  "Unmatched (money without an order)": ["❔", "Money without an order", "No order matched it; kept aside"],
  "Fakes caught": ["🔎", "Screenshot payments not found", "Screenshots whose payment hasn't reached your bank. Nothing shipped on them"],
  "Vetoes": ["🔒", "Mistakes blocked by checks", "Wrong amounts or unsafe shipments stopped before they happened"],
  "Races caught (CAS, per payment)": ["⚖️", "Double-booking stopped", "Two staff tried to book the same payment at the same moment; only one booking counted"],
  "Reconciliation (books bank vs feed)": ["🧮", "Books vs bank", "Bank feed minus refunds must equal the books"],
}
const ORDER_WORDS = { open: "awaiting payment", part_paid: "part paid", paid: "paid", shipped: "shipped", refund_held: "refund requested" }
/** Raw source ids → plain words: "MD-0003:open" → "MD-0003 · awaiting payment", "-MD-0012" → "MD-0012 · refunded". */
const plainId = (id) => String(id)
  .replace(/^(MD-\d+):(\w+)$/, (_, o, st) => `${o} · ${ORDER_WORDS[st] ?? st.replaceAll("_", " ")}`)
  .replace(/^-(MD-\d+)$/, "$1 · refunded")
  .replace(/\brefund_out\b/g, "refund paid out")
  .replace(/\b([a-z]+)_([a-z_]+)\b/g, (m) => m.replaceAll("_", " "))
function renderSummary(r) {
  $("sumTitle").textContent = r.final ? "End of day" : "So far today"
  $("summary").innerHTML = `${story()}
    <div class="recon ${r.reconciled ? "good" : "bad"}">${r.reconciled ? `✔ Your books match the bank, to the last ${S.info?.currency === "INR" ? "rupee" : "dinar"}` : "✖ Your books do NOT match the bank"}</div>
    <div class="lines">${r.lines.map((l) => {
      const [icon, label, hint] = LABELS[l.label] ?? ["•", l.label.replace(/\s*\(.*\)$/, ""), ""]
      return `<details class="line"><summary><span class="li">${icon}</span><span class="lbl">${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ""}</span><span class="val">${esc(l.value)}</span></summary>
      <div class="ids"><div class="src">Where this number comes from</div>${l.ids.length ? l.ids.map((i) => `<code>${esc(plainId(i))}</code>`).join(" ") : "<span class='muted'>none</span>"}</div></details>`
    }).join("")}</div>
    ${r.gaps.length ? `<h3>Notes from your bookkeeper</h3>` + r.gaps.map((g) => `<div class="gap"><div>${esc(g.sentence ?? "(no note)")}</div>${details([`${g.id} · ${g.kind} · ${g.amount}`])}</div>`).join("") : ""}
    ${r.final ? `<div class="check ${r.problems.length ? "warn" : "good"}">${r.problems.length ? "Your clicks changed how the day went: " + r.problems.map(esc).join(" · ") : "✔ Every customer's evening ended the way it should, and the books balance."}</div>` : ""}
    <p class="muted small">Every number is computed by code from the shop's records. Tap a row to see the payments, orders and log entries it came from.</p>`
}
/** One plain story line for the evening, counted from what the UI saw. */
function story() {
  const cs = [...S.chats.values()].filter((c) => c.items.some((i) => i.kind === "in" || i.kind === "shot"))
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`
  const notFound = cs.filter((c) => c.fake).length
  const waiting = new Set(S.approvals.map((a) => a.paymentId)).size
  const shipped = S.orders.filter((o) => o.status === "shipped").length
  const parts = [n(cs.length, "enquiry", "enquiries"), n(S.orders.length, "order", "orders"), n(shipped, "parcel shipped", "parcels shipped")]
  if (notFound) parts.push(`${n(notFound, "screenshot payment", "screenshot payments")} not found in the bank`)
  if (waiting) parts.push(`${n(waiting, "payment", "payments")} waiting for you`)
  return `<div class="story"><b>${S.ended ? "Tonight's live" : "So far tonight"}:</b> ${esc(parts.join(", "))}.</div>`
}
async function openSummary() {
  $("modal").classList.remove("hidden")
  $("summary").innerHTML = `<div class="empty">Loading…</div>`
  const r = await fetch("/api/summary").then((x) => x.json()).catch(() => ({ error: "server unreachable" }))
  if (r.error) $("summary").innerHTML = `<div class="empty">${esc(r.error)}</div>`
  else renderSummary(r)
}

// ───────── actions ─────────
let toastT
/** kind: false | true (error) | "need" (a decision waits for you; click → Approvals). */
function toast(msg, kind = false) {
  const el = $("toast")
  el.textContent = msg
  el.className = `toast ${kind === "need" ? "need" : kind ? "bad" : ""}`
  clearTimeout(toastT)
  toastT = setTimeout(() => el.classList.add("hidden"), kind === "need" ? 7000 : 4000)
}
$("guestForm").addEventListener("submit", (ev) => {
  ev.preventDefault()
  const text = $("guestText").value.trim()
  if (!text || !isGuest(S.selected)) return
  $("guestText").value = ""
  void post("/api/guest", { chatId: S.selected, action: "msg", text: text.slice(0, 200) })
})
$("ownerBar").addEventListener("submit", (ev) => {
  ev.preventDefault()
  const text = $("obText").value.trim()
  if (!text || !S.selected) return
  $("obText").value = ""
  void post("/api/owner", { chatId: S.selected, text })
})
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({ error: "server unreachable" }))
  if (r.error) toast(r.error, true)
  return r
}
function showTab(tab) {
  document.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x.dataset.tab === tab))
  $("tab-approvals").classList.toggle("hidden", tab !== "approvals")
  $("tab-team").classList.toggle("hidden", tab !== "team")
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button")
  if (!b) return
  if (b.dataset.pick) return setPick(b.dataset.pick)
  if (b.dataset.filter) { filter = b.dataset.filter; return render() }
  if (b.id === "needsPill") { filter = "need"; S.selected = null; document.body.classList.remove("in-thread"); return render() }
  if (b.id === "narr" && S.narr?.chatId) { S.selected = S.narr.chatId; markRead(S.selected); return render() }
  if ((b.id === "sendPhoto" || b.id === "orderPick") && pick && isGuest(S.selected)) {
    const it = productOf(pick)
    return void post("/api/guest", b.id === "sendPhoto"
      ? { chatId: S.selected, action: "msg", text: "Saw this on your live! Is it in stock? Which colours?", photo: pick, live: true }
      : { chatId: S.selected, action: "msg", text: `Please book 1 ${it.name}${$("pickColour") ? ` in ${$("pickColour").value}` : ""}${$("pickSize") ? `, ${/^\d|^[SMLX]+$/.test($("pickSize").value) ? "size " : ""}${$("pickSize").value}` : ""} for me` })
  }
  if (b.dataset.chat) { S.selected = b.dataset.chat; markRead(S.selected); return render() }
  if (b.dataset.speed) {
    speed = b.dataset.speed
    document.querySelectorAll("[data-speed]").forEach((x) => x.classList.toggle("on", x === b))
    if (S.running && S.info?.speed !== speed) void post("/api/speed", { speed }) // switch the running evening's pace
    return
  }
  if (b.dataset.tab) { showTab(b.dataset.tab); return render() }
  if (b.dataset.goto) { document.body.classList.remove("no-panel"); showTab("approvals"); return render() }
  if (b.dataset.appr) {
    b.disabled = true
    if (b.dataset.order) return void post("/api/approve", { approvalId: b.dataset.appr, orderId: b.dataset.order })
    if (b.dataset.refund) { const [first, ...rest] = b.dataset.appr.split(","); void post("/api/approve", { approvalId: first, orderId: null, refund: true }); for (const id of rest) void post("/api/approve", { approvalId: id, orderId: null }); return }
    for (const id of b.dataset.appr.split(",")) void post("/api/approve", { approvalId: id, orderId: null }) // reject every question about this money
    return
  }
  // A picked tile names the item in the message (a real customer would say which one).
  if (b.dataset.text && isGuest(S.selected)) return void post("/api/guest", { chatId: S.selected, action: "msg", text: pick && b.dataset.about ? b.dataset.about.replace("{item}", productOf(pick)?.name ?? "item") : b.dataset.text })
  if (b.dataset.act) return void post("/api/guest", { chatId: S.selected, action: b.dataset.act })
  switch (b.id) {
    case "obDone": return void post("/api/owner/handled", { chatId: S.selected })
    case "start": return void post("/api/start", { speed, market: window.R2?.market })
    case "stopBtn": return void post("/api/pause", { paused: !S.paused })
    case "summaryBtn": return void openSummary()
    case "closeModal": return $("modal").classList.add("hidden")
    case "panelBtn": {
      const off = document.body.classList.toggle("no-panel")
      b.setAttribute("aria-pressed", String(!off))
      return
    }
    case "pickToggle": pickerOpen.set(S.selected, b.getAttribute("aria-expanded") !== "true"); return render()
    case "panelClose": return closePanel()
    case "back": S.selected = null; document.body.classList.remove("in-thread"); return render()
    case "playBtn": return void post("/api/guest/new", {}).then((g) => {
      if (!g.chatId) return
      const c = chat(g.chatId)
      c.name = g.name
      c.lastT = S.t
      S.selected = g.chatId
      render()
    })
  }
})
$("toast").addEventListener("click", () => { if ($("toast").classList.contains("need")) { document.body.classList.remove("no-panel"); showTab("approvals"); render() } })
function closePanel() { document.body.classList.add("no-panel"); $("panelBtn").setAttribute("aria-pressed", "false") }
$("panelBackdrop").addEventListener("click", closePanel)
$("modal").addEventListener("click", (e) => { if (e.target === $("modal")) $("modal").classList.add("hidden") })
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("modal").classList.add("hidden") })
// Mobile: panel starts hidden.
if (matchMedia("(max-width: 900px)").matches) document.body.classList.add("no-panel")
setInterval(() => { if (S.typing.size || S.milaTyping.size) render() }, 700) // typing indicators expire on real time
render()
