// W2 — the named staff team. Shared by every agent: who is who (market roster), staff.task emits,
// the front desk's fan-out (staff.request → staff.answer, with a timeout), and a factory for the specialists.
import { createAgent, DeveloperMessageItem, ModelContext, SituationSpecification, type Agent, type SituationContext, type Tool } from "@mozaik-ai/core"
import type { ChatId, EventPayloads, Fact, StaffId, StaffRole } from "../contracts.ts"
import { loadConfig } from "../config.ts"
import { emit } from "../emit.ts"
import { catalogOf, loadMarket, marketId, staffByRole } from "../market.ts"
import { latencyMs } from "../inference/scripted-runner.ts"
import { modelFor } from "../inference/models.ts"
import { resolveRuntime, runLoop } from "../runtime.ts"

// ── Shop data ──
// Legacy config.ts still drives money (currency/locale/price) until I1 switches it to market.ts. The market follows
// MARKET, else the legacy country, so names/currency agree when neither is set.
const legacy = loadConfig()
export const { market, catalog: inventoryCatalog } = loadMarket(marketId(process.env.MARKET ?? legacy.config.country))
export const config = legacy.config
/** Catalog the front desk prices from: legacy items + this market's items (same sku → legacy wins). */
/** FX-A: the courier charge is a line on the order (price() → due → ledger/report all agree). One sku per paid zone. */
export const deliverySku = (zone: string): string => `DELIVERY-${zone.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "")}`
export const deliveryItems = [...market.delivery.zones, { name: "other", ...market.delivery.otherwise }]
  .filter((z) => z.feeMinor > 0)
  .map((z) => ({ sku: deliverySku(z.name), name: z.name === "other" ? "Delivery" : `Delivery (${z.name})`, priceMinor: z.feeMinor, category: "delivery", sizes: [] as string[], description: market.delivery.courier }))
export const catalog = {
  ...legacy.catalog,
  items: [...legacy.catalog.items, ...catalogOf(market, inventoryCatalog).items.filter((i) => !legacy.catalog.items.some((l) => l.sku === i.sku)), ...deliveryItems],
}
export const product = (sku: string) => inventoryCatalog.items.find((p) => p.sku === sku)

export const staffOf = (role: StaffRole) => staffByRole(market, role)
/** The owner is not on the roster; handoffs to the human use this id. */
export const OWNER: StaffId = "owner"

/** staff.task: one line the owner reads per chat ("Arjun is checking stock"). producerId = the acting agent. */
export function task(producerId: string, chatId: ChatId, role: StaffRole, what: string, status: EventPayloads["staff.task"]["status"], summary: string, extra: { toStaffId?: StaffId; facts?: Fact[] } = {}): void {
  try {
    emit("staff.task", producerId, { chatId, staffId: staffOf(role).id, role, task: what, status, summary, ...extra }, summary)
  } catch (e) {
    console.error("[staff.task] emit failed:", e) // never let a status line break the money path
  }
}

// ── Fan-out ──
type Answer = EventPayloads["staff.answer"]
const waiting = new Map<string, (a: Answer) => void>()
let seq = 0
/** Real ms the front desk waits for the team before saying "let me check". STAFF_TIMEOUT_MS overrides. */
export const staffTimeoutMs = (): number => Number(process.env.STAFF_TIMEOUT_MS ?? Math.max(3_000, latencyMs() * 10))

/** Is someone in this role joined (on shift)? Front desk only fans out to people who are there. */
export const onShift = (role: StaffRole): boolean => {
  try {
    return [...resolveRuntime().state.participants.values()].some((p) => p.getManifest().name === specialistName(role))
  } catch {
    return false
  }
}
export const specialistName = (role: StaffRole): string => `${staffOf(role).name} (${staffOf(role).roleLabel})`

/**
 * Ask several roles at once. All staff.request events go out in the same tick, so the specialists' loops overlap;
 * resolves when every answer is in or after the timeout (missing roles listed, never thrown).
 */
export async function askTeam(producerId: string, chatId: ChatId, questions: { role: StaffRole; question: string }[], timeoutMs = staffTimeoutMs()) {
  const from = staffOf("frontDesk").id
  const pending = questions.map(({ role, question }) => {
    const requestId = `R-${++seq}`
    const got = new Promise<Answer>((resolve) => waiting.set(requestId, resolve))
    emit("staff.request", producerId, { requestId, chatId, fromStaffId: from, toRole: role, question }, `${role}: ${question}`)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), timeoutMs)))
    return Promise.race([got, late]).then((a) => {
      clearTimeout(timer)
      waiting.delete(requestId)
      return { role, answer: a }
    })
  })
  const all = await Promise.all(pending)
  return {
    answers: all.filter((x) => x.answer).map((x) => ({ role: x.role, staff: staffOf(x.role).name, answer: x.answer!.answer, facts: x.answer!.facts })),
    missing: all.filter((x) => !x.answer).map((x) => x.role),
  }
}

/** Front desk handler calls this on staff.answer for its chat. */
export const deliverAnswer = (a: Answer): void => waiting.get(a.requestId)?.(a)

// ── Specialist factory (stock / delivery / care) ──
type Ctx = { chatId: ChatId; requestId: string; facts: Fact[]; agentId: string }
export type SpecialistTools = (ctx: Ctx) => Tool[]

export const fn = (name: string, description: string, properties: Record<string, unknown>, invoke: (a: any) => Promise<unknown> | unknown): Tool => ({
  type: "function",
  name,
  description,
  strict: true,
  parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
  invoke: async (a: any) => invoke(a),
})

/**
 * A stateless specialist: every staff.request for its role starts its own loop with a fresh context (concurrent OK).
 * Tools push Facts (numbers + source); the answer tool sends staff.answer with those facts, never numbers from the model's text.
 */
export function makeSpecialist(role: "stock" | "delivery" | "care", instruction: string, tools: SpecialistTools, taskOf: (question: string) => string): Agent {
  const me = staffOf(role)
  const agent: Agent = createAgent({
    name: specialistName(role),
    capabilities: [role],
    instruction: `You are ${me.name}, ${me.roleLabel} at ${market.shop.name}. ${me.job}
Each message is "[chatId] [requestId] question" from the front desk (${staffOf("frontDesk").name}), not from the customer.
${instruction}
Rules: use your tools for every fact; never guess a number. Finish by calling answer exactly once with 1-2 short, friendly
sentences the front desk can paste to the customer (copy "display" strings verbatim), then reply "done".`,
    tools: [...tools({ chatId: "", requestId: "", facts: [], agentId: "" }), answerTool({ chatId: "", requestId: "", facts: [], agentId: "" })],
    handlers: [
      {
        specification: new (class extends SituationSpecification {
          isSatisfiedBy = (c: SituationContext) => c.event.type === "staff.request" && (c.event.payload as EventPayloads["staff.request"]).toRole === role
        })(),
        processor: {
          apply: ({ event }: SituationContext) => {
            const { chatId, requestId, question } = event.payload as EventPayloads["staff.request"]
            try {
              const ctx: Ctx = { chatId, requestId, facts: [], agentId: agent.getId() }
              task(agent.getId(), chatId, role, taskOf(question), "started", `${me.name} is on it`)
              const context = ModelContext.create().addContextItem(DeveloperMessageItem.create(agent.getDeveloperMessage()))
              runLoop(agent.getId(), `[${chatId}] [${requestId}] ${question}`, { model: modelFor(role), context, tools: [...tools(ctx), answerTool(ctx)] })
            } catch (e) {
              console.error(`[${me.name}] runLoop failed:`, e)
            }
          },
        },
      },
    ],
  })
  function answerTool(ctx: Ctx): Tool {
    return fn("answer", "Send your answer back to the front desk. Ends your job for this question.", { text: { type: "string" } }, ({ text }: { text: string }) => {
      if (!ctx.requestId) return "error: answer called outside a request"
      emit("staff.answer", ctx.agentId, { requestId: ctx.requestId, chatId: ctx.chatId, staffId: me.id, answer: String(text), facts: ctx.facts }, String(text))
      task(ctx.agentId, ctx.chatId, role, "Answered the front desk", "done", String(text), { facts: ctx.facts })
      return "sent"
    })
  }
  return agent
}

/** Deterministic phrase rotation: same key → next variant each time (varied, not random). */
const turns = new Map<string, number>()
export function pick<T>(key: string, variants: T[]): T {
  const n = turns.get(key) ?? [...key].reduce((h, c) => h + c.charCodeAt(0), 0)
  turns.set(key, n + 1)
  return variants[n % variants.length]!
}
export const isIndia = (): boolean => market.id === "in"
