// npm run trace -- <chatId> [market] — one chat, traced through the real (mock-LLM) evening, step by step.
// Runs the SAME runScenario as `npm run demo`, headless and fast, then prints every EventLog entry that touches the chat:
// virtual time, EventLog #seq, action, who acted (market roster names), a plain line, and the other chats' front-desk
// loops that were mid-thought at that moment (concurrency). Seq numbers can shift by a few between runs: loops finish
// on real timers, so two chats' events may interleave differently.
process.env.TIME_SCALE ??= "0.05"
process.env.LATENCY_MS ??= "100"
const [chatId, mkt] = process.argv.slice(2)
if (!chatId) {
  console.error("usage: npm run trace -- <chatId> [in|rs]   e.g. npm run trace -- chat-rekha")
  process.exit(1)
}
if (mkt) process.env.MARKET = mkt

const { createHuman, SituationSpecification } = await import("@mozaik-ai/core")
const { runScenario } = await import("../src/main.ts")
const { resolveRuntime } = await import("../src/runtime.ts")
const { clock } = await import("../src/world/clock.ts")
const { loadMarket, marketId } = await import("../src/market.ts")
const { format } = await import("../src/money.ts")

const { market } = loadMarket(marketId())
const nb = () => resolveRuntime().state
const payloads = new Map<number, any>() // EventLog seq → event payload (the log keeps ids only)
type Span = { agent: string; start: number; end?: number }
const spans = new Map<string, Span>() // loopId → span

const recorder = createHuman({
  name: "Trace recorder",
  capabilities: [],
  handlers: [{
    specification: new (class extends SituationSpecification { isSatisfiedBy = () => true })(),
    processor: {
      apply: ({ event }) => {
        const p = event.payload as any
        if (event.type === "message_received.started" || event.type === "model.answer") {
          const id = String(p?.loopId ?? event.producerId)
          const agent = nb().getParticipant(event.producerId)?.getManifest().name ?? event.producerId
          if (event.type === "message_received.started") spans.set(id, { agent, start: clock.now() })
          else { const s = spans.get(id); if (s) s.end = clock.now() }
          return
        }
        // emit() appends to the log BEFORE publishing, and handlers run synchronously → the last entry is this event.
        const last = nb().log.all().at(-1)
        if (last?.action === event.type) payloads.set(last.seq, p)
      },
    },
  }],
})

const log = console.log
console.log = () => {} // the day's lane lines; we print our own table
const { problems } = await runScenario({ participants: [recorder] })
console.log = log

// ── Which entries belong to this chat ──
const n = nb()
const orders = new Set(n.orders.byChat(chatId).map((o) => o.orderId))
const payments = new Set(n.payments.all().filter((p) => orders.has(p.ref) || orders.has(n.matches.byPayment(p.paymentId)?.orderId ?? "")).map((p) => p.paymentId))
const approvals = new Set<string>()
for (const e of n.log.all()) {
  const c = payloads.get(e.seq)?.candidates as { orderId: string }[] | undefined
  if (e.action === "match.needs_human" && (payments.has(e.refs.paymentId) || c?.some((x) => orders.has(x.orderId)))) approvals.add(e.refs.approvalId)
}
const mine = (e: { refs: Record<string, string>; seq: number }) => {
  const p = payloads.get(e.seq)
  return e.refs.chatId === chatId || p?.chatId === chatId || p?.chatIds?.includes(chatId) || orders.has(e.refs.orderId) || payments.has(e.refs.paymentId) || approvals.has(e.refs.approvalId)
}

// ── Who: participant names → the market roster ──
const staff = (id?: string) => market.staff.find((s) => s.id === id)
const byRole = (role: string) => market.staff.find((s) => s.role === role)!.name
const customer = (await import(`../src/world/scenarios/${market.id}.ts`)).default.customers.find((c: any) => c.id === chatId)?.name ?? chatId
function who(actor: string, p: any): string {
  const s = staff(p?.staffId) ?? staff(p?.fromStaffId)
  if (s) return s.name
  if (/^concierge/i.test(actor)) return byRole("frontDesk")
  if (actor === "Matcher" || actor === "Screenshot reader") return byRole("payments")
  if (actor === "Books") return byRole("accounts")
  if (actor === "Ship gate") return "Dispatch check"
  if (actor === "Customers") return customer.split(" ")[0]
  if (actor === "Bank feed" || actor === "bank_feed") return "Bank"
  return actor.replace(/ \(.+\)$/, "")
}

// ── What: one plain line per action ──
const m = (x: any) => (x ? format(x, market.locale) : "?")
const cut = (s: string, k = 70) => (s.length > k ? s.slice(0, k - 1) + "…" : s)
function what(e: { action: string; refs: Record<string, string>; detail?: string }, p: any): string {
  const r = e.refs
  switch (e.action) {
    case "chat.opened": return `opens the chat from "${p.liveTitle ?? p.channel}"`
    case "chat.message": return `"${cut(p.text, 60)}"${p.attachment ? " + photo" : ""}`
    case "chat.reply": return `replies: "${cut(p.text, 120)}"`
    case "screenshot.sent": return "unreadable" in p.image ? "sends an unreadable screenshot" : `sends a payment screenshot: ${m(p.image.amount)}, ${p.image.ref}`
    case "screenshot.read": return p.claim ? `reads it: claims ${m(p.claim.amount)}, ${p.claim.ref}` : "can't read the screenshot"
    case "claim.unverified": return `no bank credit with ${p.ref}: claim NOT verified`
    case "order.created": return `books order ${p.orderId}, due ${m(p.due)}`
    case "payment.received": return `credit ${p.paymentId} ${m(p.amount)} from ${p.payerName}${p.ref ? `, ref ${p.ref}` : ", no ref"}${p.method ? ` (${p.method})` : ""}`
    case "match.made": return `matches ${p.paymentId} → ${p.orderId} (rule: ${p.rule})`
    case "match.needs_human": return `${p.approvalId}: ${p.paymentId} held for the owner (${cut(p.reason, 50)})`
    case "amount.mismatch": return `${p.orderId}: paid ${m(p.paid)} of ${m(p.due)}`
    case "order.paid": return `${p.orderId} fully paid`
    case "order.shipped": return `${p.orderId} shipped`
    case "refund.requested": return `asks a refund for ${p.orderId}`
    case "guard.vetoed": return `BLOCKED (${p.guard}): ${cut(p.reason, 60)}`
    case "owner.decided": return `${p.approvalId}: ${p.orderId ? `approved → ${p.orderId}` : "kept aside"}`
    case "staff.request": return `[${p.requestId}] asks ${byRole(p.toRole)}: "${cut(p.question, 50)}"`
    case "staff.answer": return `[${p.requestId}] answers: "${cut(p.answer, 50)}"`
    case "staff.task": return `${p.status}${p.toStaffId ? ` → ${staff(p.toStaffId)?.name ?? p.toStaffId}` : ""}: ${p.task} — ${cut(p.summary, 120)}`
    case "ledger.post": return `ledger post ${[r.orderId, r.paymentId].filter(Boolean).join(" ")}`
    default: return `${e.action}${e.detail ? `: ${cut(e.detail, 60)}` : ""}`
  }
}

// ── Concurrency: other chats' front-desk loops in flight at time t ──
function overlap(t: number): string {
  const others = new Set<string>()
  for (const s of spans.values()) {
    const c = /^Concierge (.+)$/.exec(s.agent)?.[1]
    if (c && c !== chatId && s.start <= t && (s.end ?? Infinity) >= t) others.add(c.replace(/^chat-/, ""))
  }
  return [...others].join(", ")
}

const rows = n.log.all().filter(mine)
log(`trace ${chatId} (${customer}) · market ${market.id} · TIME_SCALE ${process.env.TIME_SCALE} · ${rows.length} steps · story check ${problems.length ? "FAILED" : "OK"}\n`)
log("| t (virtual) | # | event | who | what happened | also running |")
log("|---|---|---|---|---|---|")
for (const e of rows) {
  const p = payloads.get(e.seq) ?? {}
  log(`| ${(e.at / 1000).toFixed(1)} s | ${e.seq} | \`${e.action}\` | ${who(e.actor, p)} | ${what(e, p).replace(/\|/g, "/")} | ${overlap(e.at)} |`)
}
process.exit(0)
export {}
