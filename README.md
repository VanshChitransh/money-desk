# Money Desk

Money Desk follows every rupee a live-selling shop earns, from the WhatsApp chat to the account books. Named AI staff
close the sale and prove the payment against the bank; plain code checks the money.
Built on Mozaik (`@mozaik-ai/core` 6.0.0). **Because of the short hackathon window, the customers, WhatsApp, bank feed
and payments are simulated for now with synthetic data**, so it runs anywhere with no API key. Next, we plan to connect
a real WhatsApp Business number through Meta's WhatsApp Business API and run it for a real shop.

> **Which brain runs the agents? A scripted mock model, by default and everywhere** (UI, terminal demo, tests,
> benchmark, live link). It is deterministic code behind Mozaik's `InferenceRunner`, so every run gives the same result
> and needs no API key. **A real-LLM mode is built in (`DEMO_MODE=live`) but NOT tested.** I only had a Gemini key, and
> Gemini stops at its second tool call because of a Mozaik adapter bug (see §7). I had no Claude or OpenAI key, so those
> paths are wired up but have never been run. The money rules don't depend on the model: amounts, matching and shipping
> are checked by plain code in both modes.

> A payment link handles the easy money. The desk handles everything that doesn't come through the link.

**Demo video (3 min): https://youtu.be/2LwL4SWI8uA**

**Concurrency, measured** (`npm run bench`: the same evening, same AI staff, prompts and tools; the only change is
`SERIAL=1`, one model call at a time). Customers wait about **8 s** for a reply when the staff work together, about
**2 minutes** when they take turns. Details in [How the agents run concurrently](#how-the-agents-run-concurrently);
raw output of a fresh run in [docs/bench.md](docs/bench.md).

| mode | reply wait p50 | reply wait p90 | orders paid by doors-close (180 s) | model calls in flight at once | STORY CHECK |
|---|---|---|---|---|---|
| concurrent | 8.2 s | 10.3 s | 5 / 9 | 10 | 3/3 OK |
| serial (`SERIAL=1`) | 117.9 s | 173.8 s | 0 / 9 | 1 | 3/3 OK |

**Live demo: https://money-desk-ai.vercel.app** — no install, no API key. The whole sale day (all AI staff, the shared notebook and the simulated bank) runs in your browser with the scripted mock model. Pick India or Serbia and Fast, press **Start live**, open any chat to watch the team work, then **＋ Try as a customer** to order and pay through the simulated checkout link (keep the desk tab open: the checkout talks to it). Decide held payments in **Approvals** and open **Summary** when the shop closes. Each visitor gets a private day; refreshing starts over. For the server version (`npm start`), clone the repo.

## 1. Problem (seen firsthand)

### How this started (a real story)

Back in our college hostel, I sat next to a friend while they interviewed people for a job: answering the WhatsApp
chats of their saree business. Between interviews I asked what the problem actually was. After every Instagram or
YouTube live, hundreds of messages arrive at once: "is it in stock?", "delivery to my pincode?", "paid, see
screenshot". Someone has to answer each one and then check every payment against the bank by hand. That's the job
they were hiring for, and they needed more than one person to do it.

That stayed in my head. Later, scrolling online, I came across the JigJoy hackathon, read about Mozaik and how it lets
many agents work at the same time, and the idea came back: **what if the staff my friend was interviewing were AI
agents, each with one job, and plain code checked every rupee?** Money Desk is that idea.

**Who actually paid?**

A friend's saree shop sells on Instagram and YouTube lives. The sale happens on WhatsApp, and the money arrives as UPI
QR payments, bank transfers and screenshots (some fake). There's no payment gateway, because a payment gateway costs
**2.36% on every order, which is huge for a small business**. So nothing says "order X is paid".

The numbers behind it:
- **Scale:** UPI processed a record [25.47 billion transactions worth ₹31.53 lakh crore in October 2026](https://india.entrepreneur.com/business-news/upi-hits-record-25-47-bn-transactions-in-october-daily-value-crosses-inr-1-l-cr) (NPCI data). That is the rail these sellers already use.
- **Fraud:** in FY 2024-25 India recorded [12.64 lakh UPI fraud incidents involving ₹981 crore](https://www.freepressjournal.in/tech/india-reports-805-crore-upi-fraud-till-nov-fy26-amid-rising-digital-payments) (Finance Ministry reply in the Lok Sabha, Unstarred Q. 2481, 15 Dec 2025); FY26 had reached ₹805 crore by November.
- **Cost of the alternative:** a standard gateway such as [Razorpay charges 2% per successful transaction, plus 18% GST on that fee](https://razorpay.com/pricing/) = 2.36%. Direct UPI QR is free for small merchants under NPCI's P2PM framework, and at most 0.4% (capped at ₹300) on larger merchant payments ([Business Today, 15 Sep 2026](https://www.businesstoday.in/personal-finance/story/upi-payments-to-remain-free-for-p2p-transactions-0-4-mdr-applicable-only-on-merchant-payments-above-rs2000-555715-2026-09-15)). So sellers stay off gateways and confirm payments by hand.

**New to ₹, UPI or GST? Here is the 20-second version.** The story is Indian because I saw it in India, but the problem
is not: the same desk runs for a Serbian shop (Lana Moda), and every Indian term has a local twin.

| India (Meera Sarees) | Serbia (Lana Moda) | In plain words |
|---|---|---|
| ₹ rupee = 100 paise | RSD dinar = 100 para | Money is stored as whole paise / para in code, never floats |
| 1 lakh = 100,000 · 1 crore = 10 million | – | Indian ways of writing big numbers |
| UPI QR (run by NPCI, under the RBI) | IPS QR (National Bank of Serbia's instant payments) | Customer scans a QR in their bank app; money lands in seconds, no gateway |
| UTR / payment note | payment reference on the transfer | The reference on a payment: the payments agent looks for the order code in it, and checks a screenshot's reference against the bank |
| GST: 5% per piece up to ₹2,500 before tax, 18% above | PDV: flat 20% | Sales tax already inside the price; accounts splits it out |
| COD by pincode | COD by city | Cash on delivery, only in some areas |

I researched these Indian rules and numbers (GST slabs, UPI charges, the fraud figures) with the help of AI. Every number above links to its source, so please check any of
them. The Serbian side mirrors the same flows from public rules (IPS QR, PDV 20%); the firsthand story is the Indian one.

Every sale is a chain: **chat → payment → proof → books**. Today the shop hires people for every link of it.

Money Desk runs that chain as named AI staff. Front desk, stock and delivery close the sale. Payments proves the money
against the bank. Accounts books it with GST. Plain code checks every rupee, and the owner decides when the money is
doubtful.

Other finance tools start from a clean spreadsheet. This one starts in the chat.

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
npm start                 # owner UI → http://localhost:3000   (PORT=3014 npm start for another port)
```

Open the page, read the 3-step intro (Problem / Solution / Prototype), pick India or Serbia, click **Start live**.
**Normal** speed ≈ 5 min per evening, **Fast** ≈ 1¼ min.

Other commands:

```bash
npm test                  # 62 tests: notebook, CAS races, agents, conversations, guards, scenarios, answer key
npm run selftest          # both markets vs the answer key in expected/; exits 0 only if every field matches (~20 s)
npm run demo              # terminal version, India; ends with STORY CHECK OK (exit 0 = all money stories passed)
MARKET=rs npm run demo    # Serbia
TIME_SCALE=0.1 npm run demo   # faster (≈ 20 s)
npm run bench             # same evening 3× concurrent vs 3× serial, identical work (~80 s), see below
npm run trace -- chat-marko rs   # one chat's every step from the event log, with time and seq
npm run typecheck
```

## 4. What to try in 5 minutes (Serbia)

Pick **Serbia** in the intro (or the `?` button), then **Start live** (Fast is fine). Chats arrive on the left. Click a
chat, then look at the **Team** panel on the right.

1. **Jelena Stojanović**: asks about the wrap dress in M, whether it is see-through, delivery to Novi Sad; books and
   **pays on the link**. Team panel: Mila asks Stefan (stock) and Maja (care) at the same time; Vesna matches the
   payment by its order code; Dragan books the sale with PDV; it ships. Nobody bothers the owner.
2. **Marko Nikolić**: sends a **payment screenshot whose reference never reaches the bank**. Vesna flags it; Mila
   replies without accusing anyone and hands the chat to you. It shows red under **Needs you**. Type a reply as the
   owner: the AI goes quiet in that chat. (Or click **✓ Mark as handled** instead of replying.)
3. **Ivana Petrović**: transfers 14.900,00 RSD instead of 14.990,00 RSD (a typo). Mila asks for the exact rest; she
   tops up; it ships.
4. **Nina Jovanović**: transfers money **with no order number**. The **Approvals** tab shows "Who sent this payment?"
   with the evidence. The money is held until you click. No timeout.
5. **Sara Kovačević**: pays, then asks for her money back before it ships. The Dispatch check holds the parcel; Maja
   arranges the refund.
6. **Dragana Lukić**: gets the blouse, it's too tight, she wants to return it. Maja takes it and hands the return to
   the owner.
7. **Milena Popović**: the link charged her twice. **Approvals** shows "Paid twice" with **↩ Refund** or **Keep the
   money aside**.
8. **Live network** (button in the Team panel): every agent, what it is doing, who checks whom.
9. **⏹ Stop live / ▶ Resume live**: no new customers or messages while stopped; you can still reply and approve.
10. **＋ Try as a customer**: your own chat. Ask anything, book, then **🔒 Pay** opens the test checkout in a new tab
    (pay link). Or underpay, send a fake screenshot, ask for a refund. Same agents and checks as the scripted chats.
11. **Summary** (top bar): received, refunded, net, pending, held, fakes, vetoes, reconciliation. Rows open to the
    payment / order ids behind them.

The India day (Meera Sarees: ₹, UPI QR, GST) is one toggle away: the same jobs and the same kinds of trouble, with the
Indian staff names from the table in §2. **The [demo video](https://youtu.be/2LwL4SWI8uA) walks through the India day**, because that is the shop
this story comes from (Anjali pays by link, Rekha sends a fake screenshot, Priya and her team handle both).

## 5. Architecture

```mermaid
flowchart LR
  subgraph World["World (simulated for now)"]
    direction TB
    CU["Customers on WhatsApp"]
    BK["Bank feed"]
    CL["Clock"]
  end

  subgraph Staff["AI staff (Mozaik agents)"]
    direction TB
    FD["Front desk · Mila<br/>one loop per chat"]
    ST["Stock · Stefan"]
    DL["Delivery · Jovan"]
    CA["Care · Maja"]
    PY["Payments · Vesna<br/>screenshot reader + matcher"]
    AC["Accounts · Dragan<br/>ledger, PDV/GST, reconcile"]
  end

  subgraph Guard["Checks (plain code) and the owner"]
    direction TB
    FC{{"Stale-chase guard + Fact checker<br/>on send_reply"}}
    DC{{"Dispatch check<br/>on request_shipment"}}
    OW(["Owner<br/>replies · approvals"])
  end

  NB[("Notebook<br/>Orders · Payments · Matches (CAS)<br/>Ledger · Shipments · Approvals · EventLog")]

  CU -- "chat.message" --> FD
  CU -- "screenshot.sent" --> PY
  BK -- "payment.received" --> PY
  CL -- "day.closed" --> AC
  FD -- "staff.request ×N, same tick<br/>(answers come back as staff.answer)" --> ST
  FD --> DL & CA
  PY -- "match.made" --> AC
  FD --> FC & DC
  PY -- "match.needs_human" --> OW
  FD -- "handoff" --> OW
  PY -. "match (CAS commit)" .-> NB
  AC -. "ledger postings" .-> NB
```

**One payment's path** (who checks what, in order):

```mermaid
flowchart LR
  IN["Money arrives<br/>bank credit or a screenshot"] --> V["Vesna (Payments)<br/>matches it to an order<br/>CAS commit"]
  V -- "order code fits" --> D["Dragan (Accounts)<br/>books a customer advance"]
  V -- "paid less" --> R["Mila asks for<br/>the exact rest"]
  V -- "no order code · paid twice" --> O(["Owner approval<br/>money held, no timeout"])
  V -- "screenshot not in the bank" --> H(["Mila hands the chat to the owner<br/>nothing booked, nothing ships"])
  D -- "order.paid" --> M["Mila (Front desk)<br/>request_shipment"]
  M --> G{{"Dispatch check<br/>paid · in bank · no refund?"}}
  G -- "all pass" --> S["Shipped · Dragan books<br/>sale + PDV/GST"]
  G -- "any fails" --> X["Veto back to Mila<br/>nothing ships"]
```

- **No boss agent.** Every agent and every simulated actor is a Mozaik participant. Each event is broadcast to every
  participant; each one's situation handlers decide whether to wake and start a loop. Nobody calls anybody directly.
- **Event-driven fan-out.** The front desk emits one `staff.request` per needed role in the same tick, so Stefan's and
  Maja's loops run at the same time (one Node process; their model waits overlap). Answers come back as
  `staff.answer`, joined to the question by `requestId`. A reply may only contain numbers that came from a tool, the
  books or the owner for that chat (the Fact checker enforces it). `test/agents.test.ts` asserts the specialists' work
  overlaps.
- **Payments and Accounts are agents too.** "Vesna" is two agents in code (Screenshot reader and Matcher); "Dragan" is
  the Books agent. The names are what the owner sees.
- **Shared Notebook** (`src/notebook/*`): every match and every order-status change is a versioned compare-and-swap.
- **Owner UI**: browser ↔ SSE (`/events`) ↔ `src/ui/server.ts` ↔ a forked day process (`src/ui/day.ts`) running the
  same agents as the terminal demo.

| What | File |
|---|---|
| Runtime, participants | `src/runtime.ts`, `src/participants.ts` |
| Front desk (participant "Concierge &lt;chatId&gt;") | `src/agents/concierge/index.ts` |
| Fan-out (`askTeam`, `staff.task`) | `src/agents/staff.ts` |
| Stock / Delivery / Care | `src/agents/{stock,delivery,care}/index.ts` |
| Payments (Screenshot reader, Matcher), Accounts (Books) | `src/agents/screenshot-reader/`, `src/agents/matcher/`, `src/agents/books/` |
| Checks (interceptors) | `src/intercept.ts`, `src/guards/stale-chase.ts`, `src/guards/fact-checker.ts`, `src/guards/ship-gate.ts`, `src/guards/price.ts` |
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
  delivery, care) in the same tick. Each specialist starts a separate loop with a fresh context per request, so Stefan,
  Jovan and Maja work at the same time, even for different chats. Each answer comes back as `staff.answer` and is joined
  to its question by `requestId` (and only the chat whose `chatId` matches picks it up). A role that doesn't answer in
  time (or isn't on shift) is listed as missing: the chat goes to the owner's **Needs you** list and the front desk
  replies with the answers that did arrive. Nothing throws.
- **Money reacts on its own.** The matcher wakes on `payment.received` from the bank feed, on `screenshot.read`, and on
  `order.created` (a payment that arrived before its order). Accounts wakes on `match.made`, `order.shipped`,
  `refund.requested`, `match.needs_human` (to hold that money aside) and `day.closed`. Neither waits for a chat.

```
time ──────────────────────────────────────────────────────────────▶
chat A  Mila ─ask─┐                           ┌─ reply (fact-checked)
                  ├─ Stefan  [model…tool…answer]
                  └─ Maja    [model…tool……answer]
chat B       Mila ─ask─┐                           ┌─ reply
                       └─ Stefan' [model…answer]─┘   (2nd stock loop, own context)
bank                 payment.received ─▶ Vesna: match → Dragan: book
```

**One context per front desk, so its loops queue.** A chat's front desk keeps one memory (the conversation so far,
plus what the owner said). Two loops writing into the same context at once would interleave turns. So each chat has a
small queue: one loop in flight, the next starts when its own `model.answer` arrives. Chats never wait for each other;
messages inside one chat wait their turn.

**Shared state stays safe.**

- **Notebook pages have a small, fixed set of writers** (by convention, `src/notebook/notebook.ts`): Payments (bank
  feed), Ledger (Books) and Shipments (Dispatch check) have one; Orders (front desk creates, Books and the Dispatch
  check change status), Matches (Matcher, owner approvals) and Approvals (Matcher adds, owner resolves) have two.
- **Versioned compare-and-swap.** `matches.commit(paymentId, orderId, seenVersion, rule, by)` and
  `orders.setStatus(…)` are synchronous: check and write happen in one block with no `await`, so nothing can
  interleave. A stale version or an already-matched payment is rejected. A version can only go stale where it is
  carried across an `await`: the matcher's fuzzy path (it asks the model which order fits, then re-checks) and an owner
  approval. Those writers re-read once.
- **Paid twice.** Two payments for the same order: the commit re-checks "money matched ≤ due" inside the same sync
  block, so the second is refused (`invalid`) and becomes an "overpaid" owner approval (Refund or Keep aside), never a
  double booking. The "M6 race" test makes both payments read the old state before either commits and still gets one
  booking.
- **The last piece.** `create_order` checks and reserves stock in the same sync block, so when two chats race for the
  last piece exactly one gets it.
- **Checks veto mid-loop.** Between "the model wants to call a tool" and "the tool runs", three plain-code checks are
  chained (`src/intercept.ts`): the **stale-chase guard** and the **Fact checker** on `send_reply`, the **Dispatch
  check** on `request_shipment`. A veto goes back to the model as the tool's result ("Rejected: … rewrite using only
  these numbers"), and the model tries again. The Dispatch check does more than veto: when every rule passes it ships
  the order itself (check → allow → status → `order.shipped` in one sync block), so a refund can't slip in between.

**Human in the loop.** Money that can't be proven (no order code, screenshot not in the bank, paid twice) waits in
**Approvals** for the owner. No timeout, no default.

**How to see it**

- UI: **Team** panel per chat, one line per helper ("Mila → Stefan asked for help *at the same time*"); **Live
  network** shows every agent across all chats.
- `npm test`: "front desk fans out stock + delivery + care in parallel…" asserts every specialist *started before any
  finished*; "last piece: two buyers book at once…", "double claim: two concurrent commits…", "M6 race: two link
  payments for one order in flight at once…" (`test/agents.test.ts`, `test/races.test.ts`).
- `npm run bench` runs the same seeded evening (India market, 15 scripted chats) 3× concurrent and 3× serial,
  alternating, each in a fresh process. **Identical:** agents, prompts, tools, checks, the mock model's latency (2 shop
  s per call), the scripted customers, the timeouts and the work: customers wait as long as it takes for a reply and
  staff answers never time out, so both modes do every job and must pass the full STORY CHECK, and do. **The only
  difference:** `SERIAL=1` (`src/runtime.ts`) lets only one model call be in flight across the whole shop, so one brain
  thinks for every agent in turn. (It is not a loop lock: a front-desk loop waits inside `ask_team` for its
  specialists, so locking loops would deadlock.) This is concurrency on one Node event loop, not parallel CPU, and the
  numbers come from a mock model with fixed latency, not a live LLM. Full table: `out/bench.md` (about 80 s to run).

**Concurrency, measured** (`npm run bench`, medians of 3 runs per mode, shop seconds; they move by about ±1 s between
runs):

| mode | reply wait p50 | reply wait p90 | orders paid by doors-close (180 s) | max chats waiting | model calls in flight at once | day finished at | STORY CHECK |
|---|---|---|---|---|---|---|---|
| concurrent | 8.2 s | 10.3 s | 5 / 9 | 7 | 10 | 250 s | 3/3 OK |
| serial (`SERIAL=1`) | 117.9 s | 173.8 s | 0 / 9 | 15 | 1 | 991 s | 3/3 OK |

Same shop, same AI staff, same evening: answering chats together, customers wait about 8 s for a reply; one brain at a
time, about 2 minutes.

## One payment, traced

Every step below is a real row from the notebook's EventLog in one headless run of the Serbia day
(`npm run trace -- chat-marko rs` / `chat-jelena rs`). "Also running" lists the other customers' chats whose front-desk
loop was mid-thought at that same moment: one Node process, many conversations at once. Seq numbers and times can
shift a little between runs.

#### (a) Marko's fake payment screenshot (`npm run trace -- chat-marko rs`)

| t | # | event | who | what happened | also running |
|---|---|---|---|---|---|
| 68.5 s | 148 | `chat.message` | Marko | "ok take it, bordo" | dragana, jelena, jovana, biljana, ivana |
| 72.7 s | 166 | `order.created` | Mila | books order MD-0001, due 2.280,00 RSD | biljana, ivana, katarina |
| 72.7 s | 167 | `staff.task` | Stefan | puts aside the Silk scarf, Bordo for MD-0001 | biljana, ivana, katarina |
| 85.3 s | 210 | `screenshot.sent` | Marko | sends a payment screenshot: 2.280,00 RSD, reference RF 97 1520 4471 | dragana, jelena, teodora, biljana, ivana |
| 85.3 s | 211 | `staff.task` | Vesna | started: reading the payment screenshot | dragana, jelena, teodora, biljana, ivana |
| 87.3 s | 221 | `screenshot.read` | Vesna | reads it: claims 2.280,00 RSD, RF 97 1520 4471 | teodora, biljana, ivana, katarina |
| 90.4 s | 231 | `claim.unverified` | Vesna | no bank credit with that reference: claim NOT verified | teodora, ivana, katarina, milena |
| 90.4 s | 233 | `staff.task` | Vesna | blocked: reference not in the bank feed | teodora, ivana, katarina, milena |
| 92.4 s | 242 | `staff.task` | Mila | handoff → owner: payment not found in bank yet | ivana, katarina, milena, dragana |
| 94.5 s | 249 | `chat.reply` | Mila | "Thanks for sending this! I can't see the payment on our side yet…" (soft, no accusation) | ivana, katarina, milena, dragana |
| 114.2 s | 344 | `chat.message` | Marko | "did you send it?" | ana, milena, dragana, teodora |
| 116.3 s | 355 | `chat.reply` | Mila | "Our team is checking your payment, they'll update you here shortly 🙏" | milena, dragana, teodora, ivana |

End state: MD-0001 stays `open`, no money is booked and nothing ships (a screenshot alone never counts as payment).
With no owner present (headless), the handoff waits for a human.

#### (b) Jelena pays by link (`npm run trace -- chat-jelena rs`)

| t | # | event | who | what happened | also running |
|---|---|---|---|---|---|
| 23.2 s | 18 | `chat.message` | Jelena | "navy dots in M? is it see-through?" | milica |
| 25.2 s | 23 | `staff.request` | Mila | [R-3] asks Stefan (stock), same tick as R-4 | milica, jovana |
| 25.2 s | 25 | `staff.request` | Mila | [R-4] asks Maja (care), same tick as R-3 | milica, jovana |
| 29.3 s | 33 | `staff.answer` | Stefan | [R-3] "Navy dots, M is there, 2 left 👍" | milica, jovana |
| 31.3 s | 37 | `staff.answer` | Maja | [R-4] "Not see-through, it's lined 👍 (viscose, lined skirt)" | jovana |
| 33.4 s | 41 | `chat.reply` | Mila | one reply built from both answers | jovana |
| 78.0 s | 178 | `chat.message` | Jelena | "super, order it please. navy dots, M" | katarina, dragana |
| 82.0 s | 195 | `order.created` | Mila | books order MD-0002, due 5.880,00 RSD | dragana, teodora, jovana, biljana |
| 94.3 s | 248 | `payment.received` | Bank | P-01 5.880,00 RSD from JELENA STOJANOVIC, ref MD-0002 (link) | ivana, katarina, milena, marko, dragana |
| 94.3 s | 250 | `match.made` | Vesna | P-01 → MD-0002 (rule: ref) | ivana, katarina, milena, marko, dragana |
| 94.3 s | 254 | `order.paid` | Dragan | booked 5.880,00 RSD as customer advance; MD-0002 fully paid | ivana, katarina, milena, marko, dragana |
| 98.4 s | 272 | `order.shipped` | Dispatch check | every rule passed: MD-0002 shipped | milena, dragana, teodora |
| 98.4 s | 274 | `staff.task` | Dragan | Invoice MD-0002: 5.880,00 RSD = sale 4.900,00 RSD + PDV 20% 980,00 RSD | milena, dragana, teodora |
| 100.4 s | 286 | `chat.reply` | Mila | "Payment received, thank you! 5.880,00 RSD, all paid. Your order MD-0002 is packed and on its way 📦" | milena, dragana, teodora, nina, ivana |

Stefan and Maja were asked in the same tick (25.2 s) and both were working until 29.3 s: that overlap is the fan-out.
Folded rows (the full output shows them): (a) the `orders.create` write; (b) `matches.commit` #249, `ledger.post`
#251/#273, `orders.status` #252/#271, `shipments.allow` #270, and the "started" `staff.task` rows. Jovan (delivery) is
asked separately later (R-14, 62.3 s). The India day has the same two stories: `npm run trace -- chat-rekha` and
`chat-anjali`.

## 6. How we are careful with money

- **Integer minor units.** All amounts are paise / para in integers (`src/money.ts`). No floats.
- **Double-entry ledger** (`src/notebook/ledger.ts`): every posting debits one account and credits another; the story
  check fails if it doesn't balance. Money first lands as a customer advance; when the order ships, Accounts (Dragan)
  moves it to Sales + Tax payable, splitting out the PDV/GST.
- **GST (India).** Prices on the shop include GST. Under GST 2.0 (September 2025), apparel and sarees are taxed per
  piece: 5% when the piece's value before tax is ₹2,500 or less (₹2,625 including GST), 18% above that, so the rate
  depends on each piece's price, not the order total. The delivery fee is part of the same sale, so it takes the rate of
  the most valuable line in the order (price × quantity). Code takes the tax out of each price in whole paise: lines with the same rate are
  added up and rounded once (tax = gross × rate ÷ (1 + rate)), so sale + GST always equals what the customer paid, to
  the paisa. Accounts shows the split on every booking and invoice (e.g. "sale ₹7,286.44 + GST 18% ₹1,311.56"; a mixed
  order shows "GST 5%/18%" with the amount at each rate), and the day's Summary totals GST collected. Serbia uses one
  flat PDV rate of 20%, handled by the same code.
- **The model never decides money.** Prices, tax, delivery fee and totals come from code (`src/guards/price.ts`).
- **Fact checker** (interceptor on `send_reply`): blocks a reply with an amount (3+ digits, a separator or a currency
  sign), a day count or a stock count that didn't come from a tool, the books or the owner for that chat. The model
  gets "Rejected: rewrite using only these numbers" and writes again. The blocked draft is shown in the UI. If the
  check itself errors, the reply is blocked (fails closed).
- **Dispatch check** (interceptor on `request_shipment`, called "Ship gate" in code): ships only a fully paid order whose
  matched payments are all in the bank feed, with no refund requested and not already shipped. A screenshot alone
  never ships anything. When every rule passes, it ships the order itself in one sync block.
- **Stale-chase guard** (`src/guards/stale-chase.ts`, interceptor on `send_reply`, runs before the Fact checker): a
  reply that asks for money is re-checked against the books at the moment it is sent. If the balance landed while the
  front desk was typing "4.299,00 RSD still to go", the draft is blocked as STALE and the owner sees "Stale: money already
  arrived". It fails closed. Covered by `test/stale.test.ts` (it never fires in the scripted demo; it is the safety net
  for a live model).
- **Overpay refused at the commit.** "Money matched to an order ≤ its due" is checked inside `Matches.commit`, which
  every writer goes through; a second payment for a paid order becomes an owner approval (refund or keep aside).
- **Compare-and-swap** (`matches.commit(paymentId, orderId, seenVersion, rule, by)`): one payment can never be matched to two
  orders. Commits are synchronous, so nothing interleaves inside one; a stale version is rejected.
- **Auto-match only what proves itself.** A bank transfer that carries the order code is matched automatically (paying
  less makes the order part-paid; paying more than is owed is refused at the commit). A screenshot counts only if its
  reference is the order code and its amount equals a real bank credit. A transfer without a code that fits any open
  order, or a screenshot not in the bank feed, goes to the owner. No timeout, no default.
- **Soft wording.** Nobody is called a fraud: "I can't see the payment on our side yet, sometimes transfers take a
  little while. I've passed it to one of our team…"
- **Answer key + self test.** `expected/in.json` and `expected/rs.json` list, for each of the 15 scripted customers
  per market, the trouble we planted (link payer, QR payer, fake screenshot, underpay, split, unreferenced transfer, paid twice, refund
  before/after ship, wholesale, exchange, tax invoice, or none) and what must be true at close: order status, amounts
  received / booked / refunded / held (paise / para), shipped, sent to the owner and why, flags raised.
  `npm run selftest` runs both markets headless, compares every field for every customer, prints a ✓/✗ table plus
  precision/recall for "needs the owner" (14/14) and "fake caught" (2/2), and exits 0 only if everything matches. The
  headless owner never clicks, so uncertain money stays held and never ships.
- **Every report number has a source.** `out/report.md` and the UI Summary cite payment / order ids and EventLog
  entries. Reconciliation checks books against the bank feed.

![End-of-day Summary: received, refunded, net, sales booked, GST collected at 5% / 18% slabs, books match the bank](docs/screenshots/07-summary-reconciliation-gst.png)

*End of a Fast day (India): books match the bank; GST collected ₹6,725.25 at 5% / 18% per-piece slabs.*

## 7. Mozaik usage

- `defineRuntime<Notebook>()` (`src/runtime.ts`): one runtime, Notebook as state; `join`, `runLoop`, `sendEvent`.
- `createAgent` for every staff agent; `createHuman` for the simulated world (customers, bank feed, clock, owner,
  scenario player, UI bridge).
- `SituationSpecification` / `SituationHandler`: how each participant decides which events wake it.
- `InterceptionHandler` + `ExecutableTransition`: the stale-chase guard, Fact checker and Dispatch check veto tool calls
  before they run. `src/intercept.ts` chains the three (a loop takes one).
- Custom `InferenceRunner` (`ScriptedRunner`, `src/inference/scripted-runner.ts`): model names `mock-<agent>` run
  deterministic scripts; any other name is forwarded to Mozaik's built-in `supportedModels`.
- **Live model (optional, NOT tested):** `ANTHROPIC_API_KEY=… npm run demo:live` (sets `DEMO_MODE=live`). Model from
  `LIVE_MODEL` (default `claude-sonnet-5-5`) or per agent `MODEL_<KIND>` (e.g. `MODEL_CONCIERGE`), see
  `src/inference/models.ts`. Live mode uses the same tools and checks, but it is not covered by the tests and only
  Gemini was ever tried (it fails, see below). Claude and OpenAI were never run: I had no key for either.
- **Mozaik bug found (Gemini 3 in live mode):** with `LIVE_MODEL=gemini-3.5-flash` the first tool call works (the front desk
  reads a Hinglish message and asks Stock through `ask_team`), but the next model call fails with Google `400 INVALID_ARGUMENT:
  Function call is missing a thought_signature`. Gemini 3 returns a `thought_signature` with each function call and requires it
  back on the next turn; `@mozaik-ai/core` 6.0.0's Gemini adapter drops it, so any agent that makes more than one tool call
  stops. Repro: `GEMINI_API_KEY=… LIVE_MODEL=gemini-3.5-flash npm run demo:live`. Claude or OpenAI should avoid this bug (different adapters), but that is untested.

## 8. Limits (honest)

- **The model is a scripted mock everywhere by default; no real LLM has completed a run.** Customers are scripted too.
- With only a hackathon's time, WhatsApp, the lives, the bank feed, UPI / IPS QR, the pay link and the checkout page are
  simulated for now. No real money, no card data. Payment screenshots are structured data, not images. **Next:** a real
  WhatsApp Business number through Meta's WhatsApp Business API, so the same desk answers a real shop's chats.
- The 2.36% gateway cost is the standard 2% fee + 18% GST on the fee; real plans vary.
- Precision/recall 1.00 is measured against customers we scripted ourselves, so it proves the desk handles the planted
  troubles, not that it would catch every real-world fraud.
- The stale-chase guard spots a money request by phrases (English, Hinglish, Serbian); a live model could word one
  differently.
- The bank feed carries only credits, so refunds show as an explained reconciliation gap.
- One process, in-memory state. CAS on synchronous methods is enough in one Node process; a database would need real
  transactions.
- Shops, people, phone numbers and pincodes are demo data.
- Live mode is untested. I only had a Gemini key, and Gemini 3 is blocked by the Mozaik adapter bug above. I had no
  Claude or OpenAI key, so live mode with them has never been run.

## 9. What we're building next

None of this is built yet. It is the plan after the hackathon.

- **A real shop on a real number.** Connect a WhatsApp Business number through Meta's WhatsApp Business API and a real
  bank feed, so the same desk answers a real shop's chats.
- **The delivery agent pays other agents in USDC.** Today Ravi / Jovan only answer delivery questions from the shop's
  config. Next, he asks outside courier agents for a quote while the chat is live, picks one, and pays the courier's
  fee in USDC. The payment goes through the same plain-code checks and is posted to the same ledger as a *Courier fees*
  expense. The ledger keeps one currency per shop, so the USDC fee is booked in rupees / dinars at the rate on the
  moment of payment, and that rate is saved as the source.
- **Real screenshots.** Read the payment screenshot image itself, not structured demo data.
- **Real LLM runs.** Test live mode with Claude, OpenAI and (once the Mozaik adapter bug is fixed) Gemini.
- **A database.** Replace in-memory state with a database and real transactions, so the shop survives a restart.

## Owner UI API (for curl)

| Route | What |
|---|---|
| `GET /events` | SSE stream (replays the evening so far, then live) |
| `POST /api/start {"speed":"normal"\|"fast","market":"in"\|"rs","restart"?:true}` | start an evening |
| `POST /api/pause {"paused":true\|false}` | Stop / Resume live |
| `POST /api/speed {"speed":"normal"\|"fast"}` | change speed |
| `POST /api/approve {"approvalId","orderId"\|null,"refund"?:true}` | owner decision (`null` = keep the money aside; `null` + `refund:true` = refund the held payment) |
| `POST /api/owner {"chatId","text"}` | owner replies in a chat (AI goes quiet there) |
| `POST /api/owner/handled {"chatId"}` | Mark as handled |
| `POST /api/guest/new`, `POST /api/guest {"chatId","action",…}` | Try as a customer (`msg`, `pay_link`, `pay_qr`, `pay_exact`, `underpay`, `pay_rest`, `fake_shot`, `refund`) |
| `GET /api/market?id=in\|rs`, `GET /api/summary` | roster / current report |
| `GET /api/order/:id`, `POST /api/pay-link {orderId, method?}` | order for the checkout page / create a pay link |
| `GET /pay/:id` | simulated checkout page |

Synthetic data only. Not financial advice.
