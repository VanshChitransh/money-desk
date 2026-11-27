// UI contract: what the browser receives on SSE /events (one JSON UiEvent per `data:` line) and what it POSTs.
// The day runs in a child process (src/ui/day.ts) so "Run again" gets fresh module singletons; it sends UiEvents over IPC.
import type { CatalogItem, EventType, MarketId, OrderStatus, Product, StaffCheck, StaffMember } from "../contracts.ts"

/** Money as the UI sees it: display string is formatted server-side by money.ts (never format in the browser). */
export type UiMoney = { minor: number; currency: string; display: string }

export type OrderView = { orderId: string; chatId: string; status: OrderStatus; due: UiMoney; received: UiMoney; left: UiMoney; shipped: boolean }
export type ApprovalView = {
  id: string
  paymentId: string
  payment?: { amount: UiMoney; ref: string; payerName: string }
  reason: string
  candidates: { orderId: string; chatId?: string; reason: string; confidence: number }[]
  /** The Matcher held this payment because its own order was already paid in full (paid twice): offer a refund. */
  paidTwice?: { orderId: string; chatId?: string; due: UiMoney }
}
export type SummaryLine = { label: string; value: string; ids: string[] }

/** Round 2 (W0): who works at the shop + stock-aware catalog. Sent on day.started once I1 wires markets (optional until then). */
export type MarketView = {
  id: MarketId
  shop: { name: string; tagline: string; liveChannels: string[]; liveSchedule: string; whatsappNumber: string }
  staff: StaffMember[]
  checks: StaffCheck[]
  products: (Product & { price: string })[]
}

// Round-2 domain events (chat.opened, staff.task, staff.request, staff.answer) arrive as kind "domain" like every EVENTS type.
export type UiEvent =
  | { kind: "owner.handled"; t: number; chatId: string } // owner cleared a chat from "Needs you"
  | { kind: "speed"; t: number; speed: Speed; timeScale: number } // Normal ↔ Fast switched mid-day
  | { kind: "paused"; t: number; paused: boolean } // owner stopped / resumed the live (virtual clock frozen)
  | { kind: "day.started"; t: number; speed: Speed; timeScale: number; dayMs: number; business: string; currency: string; paymentMethod: string; taxName: string; payLinkBase: string; chats: { chatId: string; name: string }[]; catalog: (CatalogItem & { price: string })[]; market?: MarketView }
  /** A domain event from the bus (EVENTS). Money fields carry `display`. actor = participant name. */
  | { kind: "domain"; t: number; type: EventType; actor: string; payload: any }
  /** One lane line (same text the terminal prints). */
  | { kind: "lane"; t: number; agent: string; text: string }
  /** Full snapshot after every domain event: per-order status + pending approvals. */
  | { kind: "state"; t: number; orders: OrderView[]; approvals: ApprovalView[] }
  /** Not stored in history; the clock. */
  | { kind: "tick"; t: number }
  | { kind: "summary"; t: number; final: boolean; lines: SummaryLine[]; reconciled: boolean; gaps: { id: string; kind: string; amount: string; sentence?: string }[]; problems: string[] }
  | { kind: "day.ended"; t: number; problems: string[]; ms: number }
  | { kind: "error"; t: number; message: string }
  /** A fresh "Try as a customer" chat joined the day (its Concierge is live). */
  | { kind: "guest.created"; t: number; chatId: string; name: string }
  /** The owner typed into a chat handed to them (UI-only: the day process / AI never sees it). */
  | { kind: "owner.msg"; t: number; chatId: string; text: string }
  /** A scripted customer is about to send something (sent ~2 s real before it): the UI shows "typing…". Not a domain event. */
  | { kind: "typing"; t: number; chatId: string }
  /** MEASURED agent loop span: Mozaik message_received.started (start) → model.answer (end), same loopId. role groups lanes. */
  | { kind: "loop"; t: number; phase: "start" | "end"; loopId: string; agent: string; role: AgentRole; chatId?: string; staffId?: string /* W0: market.staff[].id once I1 maps agents → people */ }
  /** A CAS loser from the EventLog (matches.commit_rejected / owner.resolve_failed): a race the Notebook caught. */
  | { kind: "race"; t: number; action: string; paymentId?: string; detail?: string }

export type AgentRole = "concierge" | "matcher" | "books" | "screenshot" | "stock" | "delivery" | "care" | "other"

export type Speed = "normal" | "fast"
/** POST /api/start body. market = UI India/Serbia toggle → day process gets MARKET=<id> (I1 wires it; default "in"). */
export type StartRequest = { speed?: Speed; market?: MarketId }
/** Real ms per virtual ms (I1, measured): the scenario's ≈230 s virtual evening (customers arrive 0–160 s, each waits for the
 *  shop's replies) takes ≈ 4–5 min real at Normal, ≈ 1–1.5 min at Fast. */
export const TIME_SCALES: Record<Speed, number> = { normal: 1.2, fast: 0.3 }
/** Minimum UI evening (virtual). The day also waits until every scripted customer finished and the desk is idle. */
export const UI_DAY_MS = 240_000
/** "Try as a customer": every click = a fresh guest chat chat-guest-N ("Guest N") with its own Concierge. */
export const MAX_GUESTS = 10
export const isGuestChat = (chatId: unknown): chatId is string => typeof chatId === "string" && /^chat-guest-\d+$/.test(chatId)

/** Browser → server (POST JSON). Server forwards to the day process as-is. */
/** pay_link / pay_qr = pay the amount still owed through the (simulated) link / IPS QR: the order code rides along → instant match. */
/** msg.photo = a catalog sku: the guest sends a photo of that product (Mila recognizes it and answers with a product card). */
export type GuestAction = { chatId: string } & ({ action: "msg"; text: string; photo?: string; live?: boolean /* photo is a screenshot of the live */ } | { action: "pay_link" | "pay_qr" | "pay_exact" | "underpay" | "pay_rest" | "fake_shot" | "refund" })
export type ToDay = { type: "approve"; approvalId: string; orderId: string | null; refund?: boolean } | { type: "speed"; speed: Speed } | { type: "owner_handled"; chatId: string } | { type: "owner_reply"; chatId: string; text: string } | { type: "pause"; paused: boolean } | ({ type: "guest" } & GuestAction) | { type: "guest_new"; chatId: string; name: string } | { type: "report" }
  /** Checkout page (/pay/MD-x): pay what is still owed on ANY open order through the simulated link. */
  | { type: "pay_order"; orderId: string; method: PayMethod }
export type PayMethod = "link" | "ips_qr"
