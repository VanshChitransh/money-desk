// W2 Returns & care (Kavya / Maja): returns / exchange / quality / COD answers from market.policies, and return
// requests: Care explains the policy, the money part goes to the owner (Care never promises an amount).
import type { PolicyTopic } from "../../world/script-types.ts"
import { resolveRuntime } from "../../runtime.ts"
import { toMinor } from "../../guards/fact-checker.ts"
import { format, money } from "../../money.ts"
import { config, fn, makeSpecialist, market, OWNER, product, task } from "../staff.ts"

const TOPICS: PolicyTopic[] = ["returns", "exchange", "quality", "cod"]

export const careAgent = makeSpecialist(
  "care",
  `Tools: policy(topic) for returns / exchange / quality / cod questions; product_info(sku) for "is it pure / real / itchy / see-through / warm" (answer from the fabric, honestly); complaint(about) when a delivered piece disappoints (apologise, explain return/exchange, never sell); return_request when the customer wants to send something back or get money back (it tells the owner). Never promise a refund amount or date the policy doesn't state.`,
  (ctx) => {
    // Every number in a policy text may be repeated ("7 days", "5–7 working days").
    const policyFacts = (topic: PolicyTopic) => {
      const p = market.policies[topic]
      const source = `markets/${market.id}.json policies.${topic}`
      for (const n of p.text.match(/\d+/g) ?? []) ctx.facts.push({ label: `policy ${topic} days`, value: Number(n), source })
      // Amounts in the policy ("₹10,000", "₹50 COD charge") may be repeated too.
      for (const tok of p.text.match(/\d[\d.,]*\d|\d/g) ?? []) {
        const minor = toMinor(tok, config.locale)
        if (minor !== null) ctx.facts.push({ label: `policy ${topic} amount`, value: minor, source })
      }
      if ("days" in p) ctx.facts.push({ label: `policy ${topic} days`, value: p.days, source })
      return p
    }
    return [
    fn("policy", "The shop's policy text for a topic.", { topic: { type: "string", enum: TOPICS } }, ({ topic }: { topic: PolicyTopic }) => {
      const t = TOPICS.includes(topic) ? topic : "returns"
      return { topic: t, ...policyFacts(t) }
    }),
    fn("return_request", "Customer wants to return / get a refund for this chat's latest order. Hands the money part to the owner.", { reason: { type: "string" } }, ({ reason }: { reason: string }) => {
      const nb = resolveRuntime().state
      const o = nb.orders.byChat(ctx.chatId).at(-1)
      if (!o) return { order: null, note: "no order in this chat" }
      policyFacts("returns")
      const shipped = nb.shipments.has(o.orderId)
      const paid = nb.matches.byOrder(o.orderId).length > 0
      if (shipped) task(ctx.agentId, ctx.chatId, "care", `Return after delivery for ${o.orderId}`, "handoff", `Return after delivery for ${o.orderId}: owner arranges pickup, refund once it's back (${reason})`, { toStaffId: OWNER })
      // Paid, not shipped: Dispatch check holds the parcel and Books already books the refund out — nothing left for the owner.
      else if (paid) task(ctx.agentId, ctx.chatId, "care", `Refund for ${o.orderId}`, "done", `Refund for ${o.orderId} (paid, not shipped): parcel held, refund booked to the same payment method`)
      const received = nb.matches.byOrder(o.orderId).reduce((n, m) => n + (nb.payments.get(m.paymentId)?.amount.minor ?? 0), 0)
      if (received) ctx.facts.push({ label: "refund amount", value: received, source: "ledger (matched payments)" })
      return { orderId: o.orderId, status: o.status, shipped, paid, refund: paid && !shipped ? { display: format(money(received, config.currency), config.locale) } : null, policy: market.policies.returns.text }
    }),
    fn("product_info", "Fabric and description of a catalog product (for quality / authenticity / feel questions).", { sku: { type: "string" } }, ({ sku }: { sku: string }) => {
      const p = product(String(sku))
      return p ? { sku: p.sku, name: p.name, fabric: p.fabric, description: p.description } : { error: `unknown sku ${sku}` }
    }),
    fn("complaint", "Customer is unhappy with a delivered order (colour, fit, damage). Tells the owner; returns the order.", { about: { type: "string" } }, ({ about }: { about: string }) => {
      const o = resolveRuntime().state.orders.byChat(ctx.chatId).at(-1)
      policyFacts("returns")
      policyFacts("exchange")
      if (o) task(ctx.agentId, ctx.chatId, "care", `Complaint on ${o.orderId}`, "handoff", `Unhappy with ${o.orderId} after delivery: ${String(about).slice(0, 100)}`, { toStaffId: OWNER })
      return { orderId: o?.orderId ?? null, returnDays: market.policies.returns.days, exchangeDays: market.policies.exchange.days, returns: market.policies.returns.text, exchange: market.policies.exchange.text, quality: market.policies.quality.text }
    }),
    ]
  },
  (q) => (/return|refund|povra/i.test(q) ? "Handling a return / refund request" : "Answering a policy question"),
)
