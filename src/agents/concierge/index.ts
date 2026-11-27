// B1 Concierge: one agent per chat. Talks, quotes, creates the order, sends pay info, asks for shipment.
// Never states a number it didn't get from a tool — the Fact checker enforces that on send_reply.
import { createAgent, DeveloperMessageItem, SituationSpecification, type Agent, type SituationContext, type Tool } from "@mozaik-ai/core"
import type { ChatId, EventPayloads, LineItem, Money, OrderId, StaffRole } from "../../contracts.ts"
import { emit } from "../../emit.ts"
import { conciergeName, FactCheckerInterceptor, recordFact, recordOwnerFacts, recordStaffFacts } from "../../guards/fact-checker.ts"
import { price, ratesText } from "../../guards/price.ts"
import { ShipGateInterceptor } from "../../guards/ship-gate.ts"
import { StaleChaseInterceptor } from "../../guards/stale-chase.ts"
import { modelFor } from "../../inference/models.ts"
import { chain } from "../../intercept.ts"
import { format, sub, zero } from "../../money.ts"
import { resolveRuntime, runLoop } from "../../runtime.ts"
import { askTeam, catalog, config, deliverAnswer, market, onShift, OWNER, staffOf, task } from "../staff.ts"
import { inventory, stockAgent } from "../stock/index.ts"
import { books, invoiceOf, taxLabel } from "../books/index.ts"

/** Front-desk task line per loop message (owner sees "Priya: Asking Ravi + Arjun"…). */
const taskOf = (message: string): string => {
  const ev = /\[event\] ([\w.]+)/.exec(message)?.[1]
  const id = /\bMD-\d+\b/.exec(message)?.[0] ?? ""
  return ev === "order.paid" ? `Sending ${id} to dispatch` : ev === "amount.mismatch" ? `Asking for the rest of ${id}` : ev === "claim.unverified" ? "Payment screenshot not in the bank yet"
    : ev === "owner.decided" ? "Telling the customer the owner's decision" : "Answering the customer"
}
const show = (m: Money) => ({ minor: m.minor, display: format(m, config.locale) })

const fn = (name: string, description: string, properties: Record<string, unknown>, invoke: (a: any) => Promise<unknown>): Tool => ({
  type: "function",
  name,
  description,
  strict: true,
  parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
  invoke,
})
const itemsSchema = {
  type: "array",
  items: { type: "object", properties: { sku: { type: "string" }, qty: { type: "integer" } }, required: ["sku", "qty"], additionalProperties: false },
}
const orderItemsSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { sku: { type: "string" }, qty: { type: "integer" }, colour: { type: ["string", "null"] }, size: { type: ["string", "null"] } },
    required: ["sku", "qty", "colour", "size"],
    additionalProperties: false,
  },
}
type OrderItem = LineItem & { colour?: string | null; size?: string | null }
const TEAM: StaffRole[] = ["stock", "delivery", "care"]
const orderIdSchema = { type: "string", description: 'Order code, e.g. "MD-0001"' }

const instruction = (chatId: ChatId) => `You are ${staffOf("frontDesk").name}, front desk at ${market.shop.name}, for ONE customer WhatsApp chat (${chatId}). Be warm, short (1-3 sentences), human${market.id === "in" ? "; light Hinglish is fine when the customer writes that way" : ""}.
Your team (ask them with ask_team, ALL questions of one message in ONE call so they work in parallel): stock (${staffOf("stock").name}: products, colours, sizes, stock counts, which product is in a live screenshot/photo), delivery (${staffOf("delivery").name}: city/pincode → days, fee, cash on delivery), care (${staffOf("care").name}: returns, exchange, quality, COD policy, return/refund requests).
- Put the customer's words, the product sku if known, colour/size and any "[live screenshot: …]" / "[photo: …]" JSON into each question. Stock counts, delivery days, fees and policy days may ONLY come from the team's answers. If someone didn't answer in time, say you'll check and come back.
- hand_to_owner(reason) when a human must act: payment screenshot not found in the bank, customer asks for a person, anything you can't resolve. Never accuse the customer; the system may be wrong.
- To book: create_order with sku + colour + size; a "sold out" error means someone else just took the last piece: apologise, offer other colours.
Catalog (sku: name): ${catalog.items.map((i) => `${i.sku}: ${i.name}`).join("; ")}. Prices are ${config.tax.name}-inclusive.
Payment: create_order returns a payment link (and the ${config.paymentMethod} code) that already carries the order code (e.g. MD-0001) and amount; the chat shows them as a payment card, so the customer never types a reference. Don't paste the link; say "tap Pay below".
Rules:
- The customer only sees what you send with send_reply. Always finish by calling send_reply exactly once (unless told not to), then answer "done".
- NEVER state a money amount you did not get from a tool output in this conversation (quote, create_order, get_order_status). Copy the "display" strings verbatim. If a reply is Rejected, rewrite it using only allowed numbers.
- Customer wants to buy: quote, then create_order, then send_reply with total + order code + how to pay. Don't create a second order if one is already open; use get_order_status.
- "[event] amount.mismatch": get_order_status, then politely ask for the remaining amount with the order code. Never blame.
- "[event] claim.unverified": the screenshot's payment isn't in the bank feed yet. hand_to_owner("payment not found in bank yet"), then thank them, say you can't see it on your side yet (transfers can take a while) and someone from the team will reply here shortly. Never accuse. No numbers.
- get_order_status says paymentBeingChecked=true: a payment arrived without a clear order code and the shop owner is checking it. Say politely the shop is checking the payment and you'll confirm soon. No amounts.
- "[event] order.paid": request_shipment for that order, then tell the customer (if shipment was refused, say it's on hold, no blame).
- "[photo: products/SKU.svg]": the customer sent a photo of one of our products. quote it, then send_reply naming it with its price and sizes, product = that sku, and ask them to confirm. On "yes", quote + create_order for it.
- "[event] owner.decided": the owner decided the unclear transfer was NOT for this chat's order. get_order_status; if still unpaid, say politely it couldn't be matched and ask them to pay with the link (or use the order code as reference). No amounts.
- Customer asks for a tax/${config.tax.name} invoice or bill: tax_invoice(orderId), then send_reply with the net + tax = total display strings and the invoice number.
- Bulk / wholesale / resale asks: hand_to_owner (the owner sets trade prices), never quote a discount.
- Customer says they paid twice: the payments team already holds the extra for the owner; reassure, no amounts.
- Refund requests: get_order_status first. Already shipped → the parcel has left, the owner will arrange a return. Nothing received → the order is cancelled, nothing to pay. Paid, not shipped → nothing will ship, the owner will handle the refund. Never promise a refund amount.`

/** bench: serial=true → one Concierge loop in flight across ALL chats (the "no concurrency" baseline). */
export const conciergeMode = { serial: false }
let running = 0
let queued = 0
const pumps = new Set<() => void>()
/** No Concierge loop running or waiting. */
export const conciergesIdle = (): boolean => running === 0 && queued === 0

/** One Concierge per chat. join() the result; its handlers only wake for its own chatId. */
export function makeConcierge(chatId: ChatId): Agent {
  const nb = () => resolveRuntime().state
  const mine = (orderId: OrderId) => {
    const o = nb().orders.get(orderId)
    if (!o || o.chatId !== chatId) throw new Error(`order ${orderId} not found in this chat`)
    return o
  }

  const tools: Tool[] = [
    fn("quote", "Price a basket (tax-inclusive). Returns total with display string.", { items: itemsSchema }, async ({ items }: { items: LineItem[] }) => {
      const p = price(items, catalog, config)
      // Each line's price may be repeated too ("₹8,499.00 + ₹99.00 delivery").
      const lines = items.map((i) => price([i], catalog, config).total)
      recordFact(chatId, p.subtotal, p.tax, p.total, ...lines)
      return { subtotal: show(p.subtotal), tax: show(p.tax), total: show(p.total), lines: items.map((i, n) => ({ sku: i.sku, total: show(lines[n]!) })), source: p.source }
    }),
    fn("create_order", "Create the order for this chat and reserve the pieces. Returns orderId (= payment reference) and amount due, or an error if sold out.", { items: orderItemsSchema }, async ({ items: asked }: { items: OrderItem[] }) => {
      // Reserve in the same sync block as the check: two chats racing for the last piece → exactly one wins.
      const short = asked.find((i) => inventory.get(i.sku) && inventory.available(i.sku, i.colour, i.size) < i.qty)
      if (short) {
        const what = [inventory.get(short.sku)!.name, short.colour, short.size].filter(Boolean).join(", ")
        if (onShift("stock")) task(stockAgent.getId(), chatId, "stock", `Reserving ${what}`, "blocked", `${what}: sold out, someone else just took the last piece`)
        return { error: "sold out", sku: short.sku, colour: short.colour ?? null, size: short.size ?? null }
      }
      const held = asked.map((i) => ({ i, r: inventory.reserve(i.sku, i.qty, i.colour, i.size) }))
      const items: LineItem[] = asked.map(({ sku, qty }) => ({ sku, qty }))
      const p = price(items, catalog, config)
      const o = nb().orders.create({ chatId, items, due: p.total }, "concierge")
      inventory.hold(o.orderId, held.flatMap(({ i, r }) => (r.ok && r.colour ? [{ sku: i.sku, qty: i.qty, colour: r.colour, size: r.size ?? null }] : [])))
      emit("order.created", agent.getId(), { orderId: o.orderId, chatId, due: o.due, items })
      const tracked = asked.filter((i) => inventory.get(i.sku))
      if (tracked.length && onShift("stock"))
        task(stockAgent.getId(), chatId, "stock", `Reserved for ${o.orderId}`, "done", `Put aside ${tracked.map((i) => [inventory.get(i.sku)!.name, i.colour, i.size].filter(Boolean).join(", ")).join(" + ")} for ${o.orderId}`)
      // Simulated pay link (test mode, no real provider): the order id rides inside the link, so link payments auto-match.
      return { orderId: o.orderId, due: show(o.due), payLink: `https://${market.shop.payLinkBase}${o.orderId}`, alsoAccepted: config.paymentMethod, paymentReference: o.orderId }
    }),
    fn("get_order_status", "Status, amount due, amount received (ledger) and remaining for an order in this chat.", { orderId: orderIdSchema }, async ({ orderId }: { orderId: OrderId }) => {
      const o = mine(orderId)
      const paid = nb().ledger.balanceOf(orderId)
      const left = paid.minor < o.due.minor ? sub(o.due, paid) : zero(o.due.currency)
      // paymentsIn: matched payments, even if a refund already took the balance back to 0.
      // Money held in a pending owner approval for this order: Mila may only say "the shop is checking it".
      const paymentBeingChecked = nb().approvals.pending().some((a) => !nb().matches.byPayment(a.paymentId) && nb().approvals.liveCandidates(a).some((c) => c.orderId === orderId))
      // Extra payments (paid twice) the owner refunded through Books (log books.refund_held): Mila may name that amount.
      const refunded = nb().log.all().filter((e) => e.action === "books.refund_held" && e.refs.orderId === orderId).map((e) => nb().payments.get(e.refs.paymentId!)?.amount).filter((m): m is Money => !!m)
      refunded.forEach((m) => recordFact(chatId, m))
      const extraRefunded = refunded.length ? show(refunded.reduce((a, b) => ({ ...a, minor: a.minor + b.minor }))) : null
      return { orderId, status: o.status, due: show(o.due), received: show(paid), remaining: show(left), shipped: nb().shipments.has(orderId), paymentBeingChecked, paymentsIn: nb().matches.byOrder(orderId).length, extraRefunded }
    }),
    // Accounts (Suresh / Dragan) answers tax-invoice asks from code: the same split Books posts on dispatch.
    fn("tax_invoice", "Ask accounts for the tax invoice of an order in this chat: sale (net) + tax = total, with the invoice number.", { orderId: orderIdSchema }, async ({ orderId }: { orderId: OrderId }) => {
      const o = mine(orderId)
      const v = invoiceOf(o)
      recordFact(chatId, v.net, v.tax, v.total, ...(v.byRate.length > 1 ? v.byRate.flatMap((g) => [g.net, g.tax]) : []))
      const sold = nb().shipments.has(orderId)
      const split = v.byRate.length > 1 ? v.byRate.map((g) => `${g.rateBp / 100}% ${show(g.tax).display}`).join(" + ") : ""
      task(books.getId(), chatId, "accounts", `Tax invoice for ${orderId}`, "done",
        `Invoice ${orderId} for the customer: ${show(v.total).display} = sale ${show(v.net).display} + ${taxLabel(v.byRate)} ${show(v.tax).display}${split ? ` (${split})` : ""}${sold ? " (sale booked on dispatch)" : " (booked as a sale when it ships)"}`)
      // rates: "5%" or "5%/18%"; split: "5% ₹a + 18% ₹b" when the order mixes slabs, else "".
      return { invoiceNo: orderId, staff: staffOf("accounts").name, net: show(v.net), tax: show(v.tax), total: show(v.total), taxName: config.tax.name, rates: ratesText(v.byRate), split, booked: sold }
    }),
    fn("send_reply", "Send a chat message to the customer. product = a catalog sku to attach as a product card (image, name, price, sizes), else null.", { text: { type: "string" }, product: { type: ["string", "null"] } }, async ({ text, product }: { text: string; product?: string | null }) => {
      const sku = product && catalog.items.some((i) => i.sku === product) ? product : undefined
      emit("chat.reply", agent.getId(), { chatId, text, ...(sku && { product: sku }) }, text)
      return "sent"
    }),
    // Fan-out: every question goes out at once; specialists' loops overlap; waits for all answers or the timeout.
    fn(
      "ask_team",
      "Ask stock / delivery / care colleagues, all at once. Returns their answers (paste-ready) and which roles didn't answer in time.",
      { questions: { type: "array", items: { type: "object", properties: { role: { type: "string", enum: TEAM }, question: { type: "string" } }, required: ["role", "question"], additionalProperties: false } } },
      async ({ questions }: { questions: { role: StaffRole; question: string }[] }) => {
        const asks = questions.filter((q) => TEAM.includes(q.role))
        const absent = asks.filter((q) => !onShift(q.role)).map((q) => q.role)
        const present = asks.filter((q) => onShift(q.role))
        if (present.length) task(agent.getId(), chatId, "frontDesk", "Asking the team", "started", present.length > 1 ? `Asked ${present.map((q) => staffOf(q.role).name).join(" + ")} at the same time` : `Asked ${staffOf(present[0]!.role).name}`)
        const r = await askTeam(agent.getId(), chatId, present)
        for (const a of r.answers) recordStaffFacts(chatId, a.facts)
        const missing = [...r.missing, ...absent]
        if (missing.length) {
          const who = missing.map((m) => `${staffOf(m).name} (${staffOf(m).roleLabel})`).join(", ")
          task(agent.getId(), chatId, "frontDesk", "Waiting on the team", "handoff", `No answer in time from ${who}; please check this chat`, { toStaffId: OWNER })
        }
        return { answers: r.answers.map(({ role, staff, answer, facts }) => ({ role, staff, answer, sku: facts.find((f) => f.label === "sku")?.value ?? null })), missing }
      },
    ),
    fn("hand_to_owner", "A human must act on this chat (payment not found, customer wants a person, can't resolve). Shows the chat in the owner's Needs-you list.", { reason: { type: "string" } }, async ({ reason }: { reason: string }) => {
      task(agent.getId(), chatId, "frontDesk", "Needs the owner", "handoff", String(reason), { toStaffId: OWNER })
      return "owner told"
    }),
    // The Ship gate interceptor (T3) decides and writes; this only runs if it lets the call through.
    fn("request_shipment", "Ask the Ship gate to ship a paid order.", { orderId: orderIdSchema }, async ({ orderId }: { orderId: OrderId }) => {
      mine(orderId)
      return nb().shipments.has(orderId) ? { orderId, shipped: true } : { orderId, shipped: false, note: "not shipped by the ship gate" }
    }),
  ]

  // Per-concierge queue: one context per agent, so only one loop in flight; the next starts on our own model.answer.
  // ponytail: a loop that dies without model.answer (live provider crash) stalls this chat; add a watchdog timer if live gets flaky.
  const queue: string[] = []
  let busy = false
  const pump = () => {
    if (busy || queue.length === 0 || (conciergeMode.serial && running > 0)) return
    busy = true
    running++
    queued--
    const message = queue.shift()!
    task(agent.getId(), chatId, "frontDesk", taskOf(message), "started", `${staffOf("frontDesk").name} is on it`)
    try {
      const context = agent.getMemory().getContext()
      if (context.getItems().length === 0) context.addContextItem(DeveloperMessageItem.create(agent.getDeveloperMessage()))
      runLoop(agent.getId(), message, { model: modelFor("concierge"), context, tools: agent.getTools() }, chain(new StaleChaseInterceptor(chatId), new FactCheckerInterceptor(chatId), new ShipGateInterceptor()))
    } catch (e) {
      console.error(`[${conciergeName(chatId)}] runLoop failed:`, e)
      busy = false
      running--
    }
  }
  pumps.add(pump)
  const enqueue = (message: string) => {
    queue.push(`[${chatId}] ${message}`)
    queued++
    pump()
  }

  const on = (match: (c: SituationContext) => boolean, apply: (payload: any) => void) => ({
    specification: new (class extends SituationSpecification {
      isSatisfiedBy = match
    })(),
    processor: { apply: ({ event }: SituationContext) => apply(event.payload) },
  })
  const forMe = (type: string) => (c: SituationContext) => c.event.type === type && (c.event.payload as { chatId?: string })?.chatId === chatId

  const agent = createAgent({
    name: conciergeName(chatId),
    capabilities: ["chat", "quote", "create_order", "request_shipment"],
    instruction: instruction(chatId),
    tools,
    handlers: [
      // A product photo arrives as its catalog image path (mock vision maps image → sku; a live model would see the image).
      // Round 2: a live screenshot / photo goes to the stock person as its JSON fixture (mock vision reads its sku).
      on(forMe("chat.message"), (p: EventPayloads["chat.message"]) => {
        const att = p.attachment && onShift("stock") ? `[${p.attachment.source === "live_screenshot" ? "live screenshot" : "photo"}: ${JSON.stringify({ sku: p.attachment.sku ?? null, caption: p.attachment.caption })}] ` : ""
        enqueue(`customer: ${att || (p.photo ? `[photo: products/${p.photo}.svg] ` : "")}${p.text}`)
      }),
      on(forMe("staff.answer"), (p: EventPayloads["staff.answer"]) => deliverAnswer(p)),
      on(forMe("amount.mismatch"), (p: EventPayloads["amount.mismatch"]) => {
        recordFact(chatId, p.due, p.paid, ...(p.paid.minor < p.due.minor ? [sub(p.due, p.paid)] : []))
        enqueue(`[event] amount.mismatch: order ${p.orderId} due ${format(p.due, config.locale)}, paid ${format(p.paid, config.locale)}`)
      }),
      on(forMe("claim.unverified"), (p: EventPayloads["claim.unverified"]) => enqueue(`[event] claim.unverified: screenshot ref "${p.ref}" not found in bank feed`)),
      on(forMe("order.paid"), (p: EventPayloads["order.paid"]) => enqueue(`[event] order.paid: order ${p.orderId}`)),
      // The owner took over / marked the chat handled (UI → day process emits "owner.handled" {chatId}): stop handoff lines.
      on((c) => c.event.type === "owner.handled" && (c.event.payload as { chatId?: string })?.chatId === chatId, () => enqueue("[event] owner.handled")),
      // The owner typed in this chat: a person has it now, the AI must not talk over them.
      // Kept in Mila's context (her memory of this chat): later answers on the same topic repeat the owner's word.
      on((c) => c.event.type === "owner.replied" && (c.event.payload as { chatId?: string })?.chatId === chatId, (p: { text?: string }) => {
        const said = String(p.text ?? "").replace(/\s+/g, " ").trim()
        if (said) recordOwnerFacts(chatId, said)
        enqueue(`[event] owner.replied: ${said}`)
      }),
      // Cancel / refund before dispatch: the pieces go back on the shelf (after delivery they come back with the pickup).
      on(forMe("refund.requested"), (p: EventPayloads["refund.requested"]) => {
        if (nb().shipments.has(p.orderId)) return
        const back = inventory.release(p.orderId)
        if (back.length && onShift("stock")) task(stockAgent.getId(), chatId, "stock", `Back in stock from ${p.orderId}`, "done", `Put back ${back.map((l) => [inventory.get(l.sku)?.name, l.colour, l.size].filter(Boolean).join(", ")).join(" + ")} (${p.orderId} cancelled)`)
      }),
      // Owner settled a transfer this chat was a candidate for. Picked chat: order.paid → shipped already tells them.
      on(
        (c) => c.event.type === "owner.decided" && (c.event.payload as EventPayloads["owner.decided"]).chatIds.includes(chatId),
        (p: EventPayloads["owner.decided"]) => {
          if (p.orderId && nb().orders.get(p.orderId)?.chatId === chatId) return
          // Paid twice on this chat's own (already paid) order: the owner refunded the extra or kept it aside → tell them once.
          const a = nb().approvals.get(p.approvalId)
          const own = a?.candidates.map((c) => nb().orders.get(c.orderId)).find((o) => o?.chatId === chatId)
          if (!p.orderId && own && (own.status === "paid" || own.status === "shipped") && !/fuzzy|screenshot/i.test(a!.reason))
            return enqueue(`[event] owner.decided: extra payment ${p.paymentId} on ${own.orderId} (paid twice)`)
          enqueue(`[event] owner.decided: the transfer was ${p.orderId ? "matched to another order" : "kept aside"}, not to this chat's order`)
        },
      ),
      on((c) => c.event.type === "model.answer" && c.event.producerId === agent.getId(), () => {
        if (!busy) return
        task(agent.getId(), chatId, "frontDesk", "Answering the customer", "done", "Done for now")
        busy = false
        running--
        pump()
        if (conciergeMode.serial) for (const p of pumps) p()
      }),
    ],
  })
  return agent
}
