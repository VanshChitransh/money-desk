# Money Desk

A team of named AI staff that answers a live-selling shop's WhatsApp for one evening. Plain code checks the money.
Built on Mozaik (`@mozaik-ai/core` 6.0.0). **Everything is simulated**: customers, lives, bank, payments. No API key needed.

> A payment link handles the easy money. The desk handles everything that doesn't come through the link.

**Live demo: https://money-desk-ai.vercel.app** — no install, no API key. The whole sale day (all AI staff, the shared notebook and the simulated bank) runs in your browser with the scripted mock model. Pick India or Serbia and Fast, press **Start live**, open any chat to watch the team work, then **＋ Try as a customer** to order and pay through the simulated checkout link (keep the desk tab open: the checkout talks to it). Decide held payments in **Approvals** and open **Summary** when the shop closes. Each visitor gets a private day; refreshing starts over. For the server version (`npm run ui`), clone the repo.

## 1. Problem (seen firsthand)

A friend's saree business (Meera Sarees in the demo) sells only through **Instagram, Facebook and YouTube lives**. The
live shows a WhatsApp number. After each live, a flood of WhatsApp messages, usually with a screenshot from the live:

- Is this in stock? Which colours? Blouse 36?
- Price? Delivery to my pincode, how many days? COD?
- Can I return it? Is it pure silk?

Then people pay by **UPI QR or bank transfer** and send **payment screenshots** (some fake). Some underpay, pay in two
parts, or ask for a refund. There is no ERP and no gateway webhook saying "order X is paid". A gateway would cost about
2% + 18% GST on that fee = **2.36% per order**; a direct UPI QR costs about nothing, so most money arrives outside any
link. The shop **hires several people just to answer chats and check payments against the bank**.

## 2. Solution

A **named AI staff team**, like real employees, each with one job (from `config/markets/*.json`):

| Job | India · Meera Sarees | Serbia · Lana Moda |
|---|---|---|
| Front desk (talks to the customer) | Priya | Mila |
| Stock & catalogue | Arjun | Stefan |
| Delivery (pincode, days, fee, COD) | Ravi | Jovan |
| Payments (screenshots, bank matching) | Neha | Vesna |
| Accounts (ledger, GST/PDV, end-of-day books) | Suresh | Dragan |
| Returns & care | Kavya | Maja |

For every chat the owner sees who is working on what (**Team** panel). **Uncertain money always waits for the owner;
nothing is auto-decided.** The owner can reply in any chat (the AI goes quiet there and later remembers what the owner
said) or click **Mark as handled**.

### Screenshots

| | |
|---|---|
| ![Intro: the problem](docs/screenshots/01-intro.png) | ![Live desk: chats arriving, one chat open, Team panel shows who worked on it](docs/screenshots/02-live-desk-team.png) |
| Intro: the problem, firsthand | Live desk: chats arrive, the Team panel shows who did what |
| ![Live network: every agent across all chats, the Notebook, the two checks](docs/screenshots/03-live-network.png) | ![Needs you: a payment screenshot that never reached the bank, handed to the owner](docs/screenshots/04-needs-you-fake-screenshot.png) |
| Live network: every agent, the Notebook, who checks whom | Needs you: screenshot not in the bank, handed to the owner |
| ![Approvals: paid twice and "who sent this payment?" cards, money held](docs/screenshots/05-approval-card.png) | ![Test checkout opened from a "Try as a customer" chat](docs/screenshots/06-checkout.png) |
| Approvals: money waits for the owner, no timeout | Test checkout (pay link) from "Try as a customer" |

## 3. Quickstart (60 seconds)

```bash
# Node >= 20.6
npm install
npm run ui                # owner UI → http://localhost:3000   (PORT=3014 npm run ui for another port)
```

Open the page, read the 3-step intro (Problem / Solution / Prototype), pick India or Serbia, click **Start live**.
**Normal** speed ≈ 5 min per evening, **Fast** ≈ 1¼ min.

Other commands:

```bash
npm test                  # 56 tests: notebook, CAS races, agents, conversations, scenarios, story check
npm run demo              # terminal version, India; ends with STORY CHECK OK (exit 0 = all money stories passed)
MARKET=rs npm run demo    # Serbia
TIME_SCALE=0.1 npm run demo   # faster (≈ 20 s)
npm run bench             # same evening, sequential vs concurrent front desk (shows waiting overlapped, not a like-for-like speedup)
npm run typecheck
```

## 4. What to try in 5 minutes (India)

Start live (Fast is fine). Chats arrive on the left. Click a chat, then look at the **Team** panel on the right.

1. **Anjali Sharma**: asks stock, silk, delivery to 400053, books, **pays on the link**. Team panel: Priya asks Arjun
   (stock) and Ravi (delivery) at the same time; Neha matches the payment by order code; Suresh books the sale with GST;
   it ships. Nobody bothers the owner.
2. **Rekha Iyer**: sends a GPay **screenshot whose UTR never reaches the bank**. Neha flags it; Priya replies without
   accusing anyone and hands the chat to you. It shows red under **Needs you**. Type a reply as the owner: the AI goes
   quiet in that chat. (Or click **✓ Mark as handled** instead of replying.)
3. **Divya Reddy**: transfers ₹13,008 instead of ₹13,098 (typo). Priya asks for the exact rest; she tops up; it ships.
4. **Meenakshi Das**: transfers money **with no order number**, same amount as Shalini's open order. The **Approvals**
   tab shows "Who sent this payment?" with the evidence. The money is held until you click. No timeout.
5. **Farah Khan**: pays, then cancels. The Dispatch check holds the parcel; Kavya arranges the refund.
6. **Harpreet Kaur**: gets the kurta, wants to return it. Kavya takes it and hands the return to the owner.
7. **Live network** (button in the Team panel): every agent, what it is doing, who checks whom.
8. **⏹ Stop live / ▶ Resume live**: no new customers or messages while stopped; you can still reply and approve.
9. **＋ Try as a customer**: your own chat. Ask anything, book, then **🔒 Pay** opens the test checkout in a new tab
   (pay link). Or underpay, send a fake screenshot, ask for a refund. Same agents and checks as the scripted chats.
10. **Summary** (top bar): received, refunded, net, pending, held, fakes, vetoes, reconciliation. Rows open to the
    payment / order ids behind them.

Toggle **Serbia** in the intro (`?` button) to run the same evening in RSD with IPS QR and PDV.

## 5. Architecture

```
 World (simulated)                  Staff (Mozaik agents)                       Checks (plain code)
 Customers ─chat.message──────────▶ Front desk (Priya), one loop per chat
           ─screenshot.sent──┐         │ staff.request × N, same tick
                             │         ├──▶ Stock (Arjun)     ─┐
                             │         ├──▶ Delivery (Ravi)    ├─ staff.answer {requestId, facts from tools}
                             │         └──▶ Care (Kavya)      ─┘
                             │         │ send_reply ──────────────────────────▶ Fact checker (interceptor)
                             └───────▶ Payments (Neha): screenshot reader + matcher
 Bank feed ─payment.received──────▶      │ request_shipment ──────────────────▶ Dispatch check (interceptor)
 Clock ────day.closed─────────────▶ Accounts (Suresh): ledger, GST, reconcile
 Owner ◀───match.needs_human / handoffs     owner replies, Mark as handled, approvals
                                        │ reads / writes
                                        ▼
   Notebook: Orders · Payments · Matches (CAS) · Ledger (double-entry) · Shipments · Approvals · EventLog
```

- **No boss agent.** Every agent and every simulated actor is a Mozaik participant. An event goes to everyone; each
  participant's situation handlers decide whether to wake and start a loop. Nobody calls anybody directly.
- **Event-driven fan-out.** The front desk emits one `staff.request` per needed role in the same tick, so Arjun's and
  Ravi's loops run at the same time (one Node process; their model waits overlap). Answers come back as
  `staff.answer`, joined to the question by `requestId`. Their facts come from tool outputs, and only those facts are
  allowed in the reply. `test/agents.test.ts` asserts the specialists' work overlaps.
- **Shared Notebook** with one writer per page and versioned compare-and-swap commits.
- **Owner UI**: browser ↔ SSE (`/events`) ↔ `src/ui/server.ts` ↔ a forked day process (`src/ui/day.ts`) running the
  same agents as the terminal demo.

| What | File |
|---|---|
| Runtime, participants | `src/runtime.ts`, `src/participants.ts` |
| Front desk (participant "Concierge &lt;chatId&gt;") | `src/agents/concierge/index.ts` |
| Fan-out (`askTeam`, `staff.task`) | `src/agents/staff.ts` |
| Stock / Delivery / Care | `src/agents/{stock,delivery,care}/index.ts` |
| Payments, Accounts | `src/agents/screenshot-reader/`, `src/agents/matcher/`, `src/agents/books/` |
| Checks (interceptors) | `src/intercept.ts`, `src/guards/fact-checker.ts`, `src/guards/ship-gate.ts`, `src/guards/price.ts` |
| Notebook + CAS | `src/notebook/*`, race tests `test/races.test.ts` |
| Scripted chats, bank feed, clock, owner | `src/world/scenarios/{in,rs}.ts`, `src/world/*.ts` |
| Markets, catalogs | `config/markets/{in,rs}.json`, `config/catalog.{in,rs}.json` |
| Mock model | `src/inference/scripted-runner.ts`, `src/inference/scripts/*` |
| Owner UI | `src/ui/*`, `ui/*` |

## How the agents run concurrently

**One Node process, one event loop.** This is concurrency, not parallelism: no threads, no workers. Almost all of an
agent's time is spent *waiting* (for the model, for a tool, for a teammate). While one loop waits, the event loop runs
another. So many agents are "working" at once, but only one line of JavaScript runs at any instant.

**Who runs at the same time**

- **One front desk loop per chat, many chats at once.** Each chat gets its own front desk participant
  (`makeConcierge(chatId)`, `src/agents/concierge/index.ts`); its handlers wake only for events with its `chatId`.
- **Fan-out inside a chat.** `askTeam` (`src/agents/staff.ts`) emits one `staff.request` per needed role (stock,
  delivery, care) in the same tick. Each specialist starts a separate loop with a fresh context per request, so Arjun,
  Ravi and Kavya work at the same time, even for different chats. Each answer comes back as `staff.answer` and is joined
  to its question by `requestId` (and only the chat whose `chatId` matches picks it up). A role that doesn't answer in
  time is listed as missing and the chat is handed to the owner; nothing throws.
- **Money reacts on its own.** The payments matcher wakes on `payment.received` from the bank feed; accounts wakes on
  `match.made`, `order.shipped`, `refund.requested`, `day.closed`. Neither waits for a chat.
- **No boss agent.** Every event is broadcast to every participant; each one's situation handlers decide whether to
  wake. Nobody calls anybody directly.

```
time ──────────────────────────────────────────────────────────────▶
chat A  Priya ─ask─┐                         ┌─ reply (fact-checked)
                   ├─ Arjun  [model…tool…answer]
                   └─ Ravi   [model…tool……answer]
chat B        Priya ─ask─┐                         ┌─ reply
                         └─ Arjun' [model…answer]─┘   (2nd stock loop, own context)
bank                  payment.received ─▶ Neha: match → Suresh: book
```

**One context per front desk, so its loops queue.** A chat's front desk keeps one memory (the conversation so far,
plus what the owner said). Two loops writing into the same context at once would interleave turns. So each chat has a
small queue: one loop in flight, the next starts when its own `model.answer` arrives. Chats never wait for each other;
messages inside one chat wait their turn.

**Shared state stays safe.**

- **Notebook** (`src/notebook/*`): each page has one writer (Orders, Payments, Matches, Ledger, Shipments, Approvals).
- **Versioned compare-and-swap.** `matches.commit(paymentId, orderId, seenVersion)` is synchronous: check and write
  happen in one block with no `await`, so nothing can interleave. Stale version → rejected (the matcher re-reads once);
  already matched → rejected.
- **The overpay race.** Two payments for the same order arrive about 90 ms apart (seen in a QA run). Both matcher loops
  read "full amount still owed". The commit re-checks "matched ≤ due" inside the same sync block, so the second one is
  refused (`invalid`) and becomes an owner approval ("overpaid"), never a double booking.
- **Interceptors veto mid-loop.** Between "the model wants to call a tool" and "the tool runs": the **Fact checker**
  blocks a `send_reply` with a number no tool produced for that chat; the **Dispatch check** blocks a `request_shipment`
  for an order that isn't fully paid with bank money or has a refund pending. The loop gets the veto and retries.

**Human in the loop.** Money that can't be proven (no order code, screenshot not in the bank, paid twice) waits in
**Approvals** for the owner. No timeout, no default.

**How to see it**

- UI: **Team** panel per chat ("Asked Arjun + Ravi at the same time"); **Live network** shows every agent across all chats.
- `npm test`: "front desk fans out stock + delivery + care in parallel…" asserts every specialist *started before any
  finished*; "last piece: two buyers book at once…", "double claim: two concurrent commits…", "M6 race: two link
  payments for one order in flight at once…" (`test/agents.test.ts`, `test/races.test.ts`).
- `npm run bench`: the same evening with one front desk loop at a time vs one per chat. On one run: sequential broke
  several stories, concurrent ≈ 28 s with all stories OK, wall ratio 2.6×. The runs don't do identical work, so read it
  as "waiting overlapped", not a clean speedup.

## 6. How we are careful with money

- **Integer minor units.** All amounts are paise / para in integers (`src/money.ts`). No floats.
- **Double-entry ledger** (`src/notebook/ledger.ts`): every posting debits one account and credits another; the story
  check fails if it doesn't balance. GST/PDV is split out of the tax-inclusive total when Suresh books the sale.
- **GST (India).** Prices on the shop include GST. Under GST 2.0 (September 2025), apparel and sarees are taxed per
  piece: 5% when the piece's value before tax is ₹2,500 or less (₹2,625 including GST), 18% above that, so the rate
  depends on each piece's price, not the order total. The delivery fee is part of the same sale, so it takes the rate of
  the most valuable item in the order. Code takes the tax out of each price in whole paise: lines with the same rate are
  added up and rounded once (tax = gross × rate ÷ (1 + rate)), so sale + GST always equals what the customer paid, to
  the paisa. Accounts shows the split on every booking and invoice (e.g. "sale ₹7,286.44 + GST 18% ₹1,311.56"; a mixed
  order shows "GST 5%/18%" with the amount at each rate), and the day's Summary totals GST collected. Serbia uses one
  flat PDV rate of 20%, handled by the same code.
- **The model never decides money.** Prices, tax, delivery fee and totals come from code (`src/guards/price.ts`).
- **Fact checker** (interceptor on `send_reply`): blocks any reply with an amount, day count or stock count that no
  tool produced for that chat. The agent retries with real numbers. The blocked draft is shown in the UI.
- **Dispatch check** (interceptor on `request_shipment`): ships only a fully paid order with confirmed bank money and
  no pending refund.
- **Compare-and-swap** (`matches.commit(paymentId, orderId, seenVersion)`): one payment can never be matched to two
  orders. Commits are synchronous, so nothing interleaves inside one; a stale version is rejected.
- **Auto-match only what proves itself** (order code + amount). A transfer without a code that fits two orders, or a
  screenshot not in the bank feed, goes to the owner. No timeout, no default.
- **Soft wording.** Nobody is called a fraud: "I can't see the payment on our side yet, sometimes transfers take a
  little while. I've passed it to one of our team…"
- **Every report number has a source.** `out/report.md` and the UI Summary cite payment / order ids and EventLog
  entries. Reconciliation checks books against the bank feed.

![End-of-day Summary: received, refunded, net, sales booked, GST collected at 5% / 18% slabs, books match the bank](docs/screenshots/07-summary-reconciliation-gst.png)

*End of a Fast day (India): books match the bank; GST collected ₹6,725.25 at 5% / 18% per-piece slabs.*

## 7. Mozaik usage

- `defineRuntime<Notebook>()` (`src/runtime.ts`): one runtime, Notebook as state; `join`, `runLoop`, `sendEvent`.
- `createAgent` for every staff agent; `createHuman` for the simulated world (customers, bank feed, clock, owner,
  scenario player, UI bridge).
- `SituationSpecification` / `SituationHandler`: how each participant decides which events wake it.
- `InterceptionHandler` + `ExecutableTransition`: Fact checker and Dispatch check veto tool calls before they run.
  `src/intercept.ts` chains several interceptors (a loop takes one).
- Custom `InferenceRunner` (`ScriptedRunner`, `src/inference/scripted-runner.ts`): model names `mock-<agent>` run
  deterministic scripts; any other name is forwarded to Mozaik's built-in `supportedModels`.
- **Live model (optional):** `ANTHROPIC_API_KEY=… npm run demo:live` (sets `DEMO_MODE=live`). Model from `LIVE_MODEL`
  (default `claude-sonnet-5-5`) or per agent `MODEL_<KIND>` (e.g. `MODEL_CONCIERGE`), see `src/inference/models.ts`.
  Live mode uses the same tools and checks but is not covered by the tests.

## 8. Limits (honest)

- Customers are scripted; the model is a deterministic mock by default.
- WhatsApp, the lives, the bank feed, UPI / IPS QR, the pay link and the checkout page are simulated. No real money,
  no card data. Payment screenshots are structured data, not images.
- The 2.36% gateway cost is the common 2% fee + 18% GST on the fee; real plans vary.
- The bank feed carries only credits, so refunds show as an explained reconciliation gap.
- One process, in-memory state. CAS on synchronous methods is enough in one Node process; a database would need real
  transactions.
- Shops, people, phone numbers and pincodes are demo data.

## Owner UI API (for curl)

| Route | What |
|---|---|
| `GET /events` | SSE stream (replays the evening so far, then live) |
| `POST /api/start {"speed":"normal"\|"fast","market":"in"\|"rs","restart"?:true}` | start an evening |
| `POST /api/pause {"paused":true\|false}` | Stop / Resume live |
| `POST /api/speed {"speed":"normal"\|"fast"}` | change speed |
| `POST /api/approve {"approvalId","orderId"\|null}` | owner decision (`null` = keep the money aside) |
| `POST /api/owner {"chatId","text"}` | owner replies in a chat (AI goes quiet there) |
| `POST /api/owner/handled {"chatId"}` | Mark as handled |
| `POST /api/guest/new`, `POST /api/guest {"chatId","action",…}` | Try as a customer (`msg`, `pay_link`, `pay_qr`, `pay_exact`, `underpay`, `pay_rest`, `fake_shot`, `refund`) |
| `GET /api/market?id=in\|rs`, `GET /api/summary` | roster / current report |
| `GET /pay/:id` | simulated checkout page |

Synthetic data only. Not financial advice.
