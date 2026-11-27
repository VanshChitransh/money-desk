// participants.ts — EXPORT-NAME REGISTRY. Types only; main.ts (T5) wires exactly these names.
// Each owner exports a value matching the type below from the listed file. Don't rename without a DECISIONS entry.
import type { Agent, Human, InterceptionHandler } from "@mozaik-ai/core"
import type { CustomerScript, BankCredit, PriceFn, ChatId } from "./contracts.ts"

// T1 — src/guards/price.ts
export type T1_price = PriceFn // export const price: PriceFn

// T2 — src/agents/concierge/index.ts
export type T2_makeConcierge = (chatId: ChatId) => Agent // one per chat; join() it; handlers filter on chatId
// T2 — src/agents/screenshot-reader/index.ts
export type T2_screenshotReader = Agent // export const screenshotReader
// T2 — src/guards/fact-checker.ts. Pass to runLoop(…, interceptor) for every Concierge loop.
//      Concierge passes chain(new FactCheckerInterceptor(chatId), new ShipGateInterceptor()) from src/intercept.ts.
export type T2_FactCheckerInterceptor = new (chatId: ChatId) => InterceptionHandler
// T2 — src/inference/scripts/index.ts: import side-effect registers mock-concierge + mock-screenshot
//      (T3 registers mock-matcher + mock-books from src/inference/scripts/{matcher,books}.ts — REQUEST→T2 to import them in index.ts)

// T3 — src/agents/matcher/index.ts, src/agents/books/index.ts
export type T3_matcher = Agent // export const matcher
export type T3_books = Agent // export const books
// T3 — src/guards/ship-gate.ts (handles request_shipment; calls shipments.allow; emits order.shipped)
export type T3_ShipGateInterceptor = new () => InterceptionHandler

// T4 — src/world/*
export type T4_bankFeed = Human // src/world/bank-feed.ts: export const bankFeed
export type T4_startBankFeed = (credits?: BankCredit[]) => void // schedules payments.append + payment.received
export type T4_customers = CustomerScript[] // src/world/customers.ts
export type T4_customerParticipant = Human // src/world/customers.ts: export const customerDesk (producerId for chat.message etc.)
export type T4_startCustomers = (scripts?: CustomerScript[]) => void
export type T4_owner = Human // src/world/owner.ts: export const owner (auto-resolves approvals in demo)
export type T4_clock = { now: () => number; sleep: (virtualMs: number) => Promise<void>; at: (virtualMs: number, fn: () => void) => void }
export type T4_startClock = (dayLengthVirtualMs?: number) => void // src/world/clock.ts: export const clock: T4_clock; emits day.closed at end
export type T4_lanes = Human // src/output/lanes.ts: export const lanes
export type T4_writeReport = () => Promise<{ mdPath: string; jsonPath: string }> // src/output/report.ts
