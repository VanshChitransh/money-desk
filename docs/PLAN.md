# PLAN: Money Desk (HLD + LLD)

> Deadline: **Sat 28 Nov, 04:30 IST**. Early submission by ~midnight.
> Built on `@mozaik-ai/core@6.0.0` (API checked against the package and `mozaik-examples`).

---

# Part 1: HLD (High-Level Design)

## 1.1 Goal in one line

Simulate a busy sale day for a small chat seller. Show that concurrent agents on one shared notebook **collect, verify, match, book and ship safely**, and that every money decision is made by code with a source.

## 1.2 Scope

```
In scope
├── Simulated world: scripted customers + simulated bank credit-alert feed
├── Our agents on Mozaik: Concierge ×N, Screenshot reader, Matcher, Books
├── Guards in plain code: Price calculator, Fact checker, Ship gate
├── Shared notebook (in memory, single owner per page)
├── Mock mode (no API key) + live mode (real model)
└── Terminal lanes + end-of-day report + race tests

Out of scope (say so in README)
├── Real WhatsApp API, real bank, real money, real customers
├── Database / persistence across runs
└── Web dashboard (stretch only)
```

## 1.3 System context

```
            ┌───────────────── SIMULATED WORLD ─────────────────┐
            │  Customer scripts ×6        Bank feed (timers)     │
            └──────┬──────────────────────────────┬─────────────┘
          chat.msg / screenshot.sent        payment.received
                   │                              │
   ════════════════╪════ Mozaik runtime: publish() → every participant ═══
                   │                              │
   ┌───────────────▼──────────┐   ┌───────────────▼──────────┐
   │ 🧠 Concierge ×N (LLM)     │   │ 🧠 Matcher (code + LLM)   │
   │ 🧠 Screenshot reader (LLM)│   │ 🧠 Books agent (code+LLM) │
   └───────────────┬──────────┘   └───────────────┬──────────┘
                   │ tool calls                    │ proposals
          ┌────────▼────────┐                      │
          │ ⚙️ Interceptors  │  Fact checker, Ship gate (veto before run)
          └────────┬────────┘                      │
                   ▼                               ▼
          ┌─────────────────────────────────────────────────┐
          │ 📒 NOTEBOOK (sync methods = atomic, versioned)  │
          │ Orders · Payments · Matches · Ledger · Shipments │
          │ ApprovalQueue · EventLog                         │
          └─────────────────────────────────────────────────┘
                   │
                   ▼
          📺 Terminal lanes  +  report.md  +  report.json
```

## 1.4 Components (tree)

```
Money Desk
├── A. World (simulation; not "our product")
│   ├── A1 Customer scripts ...... plain code personas, timed messages
│   └── A2 Bank feed ............. emits credit alerts (like a bank SMS/notification)
├── B. Agents (Mozaik createAgent; LLM judges messy input)
│   ├── B1 Concierge ×N .......... one per chat; talks, creates order, sends pay info
│   ├── B2 Screenshot reader ..... extracts {amount, ref, time} from a screenshot
│   ├── B3 Matcher ............... code matches exact; LLM only suggests fuzzy ones
│   └── B4 Books agent ........... code posts entries; LLM writes plain-language gap notes
├── C. Guards (plain code; exact)
│   ├── C1 Price calculator ...... pure function: catalog → total
│   ├── C2 Fact checker .......... InterceptionHandler on Concierge's send_reply
│   └── C3 Ship gate ............. InterceptionHandler on request_shipment + sole writer of Shipments
├── D. Notebook .................. RuntimeState subclass; pages with single owners
├── E. Inference
│   ├── E1 ScriptedRunner ........ mock mode, deterministic, no key
│   └── E2 Real provider ......... live mode
└── F. Output
    ├── F1 Lane printer .......... a Human participant that renders events
    ├── F2 Report ................ collected, pending, fakes caught, races handled
    └── F3 Tests ................. race tests + money invariants
```

## 1.5 Key design decisions and trade-offs

| # | Decision | Chosen | Rejected | Why |
|---|---|---|---|---|
| 1 | Framework version | `@mozaik-ai/core@6.0.0` | `@jigjoy/mozaik-*` | 6.0.0 is final and stable; the new packages are "early, not yet stable". A deadline tonight can't absorb API churn |
| 2 | Storage | In-memory objects in `RuntimeState` | SQLite/Postgres | One process, one run. A DB adds setup that can break "runs from README" (25 pts) |
| 3 | Who decides money | **Code** decides; LLM reads and suggests | LLM decides | Rubric: "no invented numbers" (15 pts). LLM output is a proposal, never a write |
| 4 | Race safety | Sync notebook methods + version check (CAS) on commit | Locks/mutexes | JS is single-threaded: a sync method can't be interrupted. Races only happen across `await` (LLM thinking). CAS catches stale decisions after the await |
| 5 | Coordination | Events + situation handlers (no boss) | Orchestrator agent calling others | Judges' core question: "what can Mozaik do that a pipeline can't?" Winners had no boss agent |
| 6 | Guards | Interception (veto before the tool runs) | Check after the fact | A bad reply or a wrong shipment must **never happen**, not be corrected later. This was the winning pattern for Quorum |
| 7 | Customers | Scripted code personas | LLM customer agents | Deterministic demo + tests. Customers are the world, not our product. Live mode can still let the Concierge be real |
| 8 | Mock mode | Custom `InferenceRunner` that returns scripted outputs | Recorded HTTP fixtures | Mozaik supports custom runners officially (`custom-inference-runner` example). No network, no key |
| 9 | Money type | Integer minor units (paise / para) | JS floats | `0.1 + 0.2 !== 0.3`. Money must be exact |
| 10 | Ledger | Append-only, double-entry | Mutable balances | Corrections are new entries, so history can't be erased. Debits = credits is a free invariant check |
| 11 | Matching | Exact first (ref / order code), fuzzy → human queue | LLM matches everything | Exact matches are provable. Fuzzy ones need a human; that's the "human approves" pattern |
| 12 | Time | Virtual clock (scaled) | Real time | A "sale day" in ~60 s; also lets tests run fast |
| 13 | Output | Terminal lanes + report file | Web dashboard | The terminal always works. A dashboard is a stretch goal |
| 14 | Country | One config file; default **RS** (RSD, IPS QR, PDV), switch to **IN** | Hard-coded India | The judges are Serbian; India is the origin story |

## 1.6 Event catalog (the "nervous system")

Mozaik `publish()` sends **every event to every participant**. Each handler's `specification` decides whether that participant cares. That is our dependency graph.

| Event (`type`) | Producer | Payload | Who wakes up |
|---|---|---|---|
| `chat.message` | Customer script | `{chatId, text}` | Concierge for that `chatId` |
| `screenshot.sent` | Customer script | `{chatId, image}` | Screenshot reader (Concierge keeps chatting) |
| `screenshot.read` | Screenshot reader | `{chatId, claim:{amount, ref}}` | Matcher |
| `order.created` | Concierge (via tool) | `{orderId, chatId, due}` | Matcher, Books |
| `payment.received` | Bank feed | `{paymentId, amount, ref, payerName, at}` | Matcher |
| `match.made` | Matcher | `{paymentId, orderId, rule}` | Books, Ship gate watcher, Concierge |
| `match.needs_human` | Matcher | `{paymentId, candidates, reason}` | Owner (Human participant) |
| `amount.mismatch` | Matcher | `{orderId, due, paid}` | Concierge (asks politely) |
| `claim.unverified` | Matcher | `{chatId, ref}` | Concierge (fake screenshot path) |
| `order.paid` | Books | `{orderId}` | Concierge (ship request), Books (invoice) |
| `refund.requested` | Customer script | `{orderId}` | Books, Ship gate |
| `day.closed` | Clock | `{}` | Books (reconcile) → report |

Plus Mozaik's own events: `message.sent`, `function_call.started/completed`, `model.answer`, `interception.started/finished`. The lane printer renders those.

## 1.7 Concurrency model (what judges score)

```
Concurrency sources
├── 1. Across chats ...... 6 Concierge loops in flight at once
├── 2. Background ........ Matcher + Books react to the bank feed while chats run
└── 3. Fan-out ........... a screenshot is read while the Concierge keeps replying
```

- **One Node process, one event loop.** Agents mostly wait on the LLM, so their waits overlap (concurrency, not parallelism). Say this honestly in the README.
- **Proof:** `npm run bench` runs the same scenario **sequentially vs concurrently** with simulated latency and prints both wall times. Measured numbers won Separation and BringUp.

## 1.8 Consistency model (how races are handled)

**Rule: read → think (await) → commit with the version you read.**

```
Matcher reads payment P (version 3) → asks LLM (2 s) → commit(P, expectedVersion=3)
                                         ↑ meanwhile another match bumped P to v4
                                         → commit REJECTED → re-read → retry or escalate
```

| Race | Guard |
|---|---|
| One payment, two orders | `Matches` keyed by `paymentId` + CAS: second commit rejected |
| Advance + balance at the same second | Ledger is append-only: both entries land; balance = sum, never read-modify-write |
| Ship vs refund | Ship gate checks `refund.requested` state inside the sync commit |
| Last piece, two buyers (stretch) | `reserveStock()` is sync, so only one decrement succeeds |

## 1.9 Failure modes

| Failure | Behavior |
|---|---|
| LLM returns garbage / bad JSON | Validate with a schema; on failure → `match.needs_human`, never a guess |
| LLM invents a number in a reply | Fact checker vetoes `send_reply`, returns the reason to the model, model retries |
| Provider down / 429 in live mode | Retry with backoff ×2, then fall back to a mock reply and mark it in the log |
| Payment with no claim / no order | Stays `unmatched`; appears in the report as "money without an order" |
| Screenshot ref not in the feed | `claim.unverified`; order never ships |

## 1.10 The demo scenario (one run)

| t (virtual) | Customer | What happens | Problem shown |
|---|---|---|---|
| 0 s | All 6 | start chatting at once | concurrency |
| 5 s | Ana (honest) | pays with ref → exact match → paid → ships | happy path |
| 8 s | Marko (fake) | sends screenshot, ref not in feed → blocked | #1 fake proof |
| 10 s | Jelena (under) | pays 4,990 for 4,999 → Concierge asks for 9 | #5 wrong amount |
| 12 s | Ivan (advance) | 50% + balance arrive same second → both booked | #6, race 2 |
| 14 s | Nina + Petar | both claim one payment → one wins, other to owner | #2, race 1 |
| 18 s | Luka (refund) | refund + ship request together → gate holds | #3, race 3 |
| 60 s | — | `day.closed` → reconcile → report | #4 books vs bank |

---

# Part 2: LLD (Low-Level Design)

## 2.1 Folder structure

```
money-desk/
├── package.json            # "demo", "demo:live", "bench", "test"
├── config/
│   ├── rs.json             # currency RSD, tax PDV, payment "IPS QR", language
│   └── in.json             # INR, GST, "UPI QR"
├── src/
│   ├── main.ts             # wires runtime, joins participants, starts scenario
│   ├── runtime.ts          # defineRuntime<Notebook>()
│   ├── money.ts            # Money type + helpers (integer minor units)
│   ├── notebook/
│   │   ├── notebook.ts     # Notebook extends RuntimeState
│   │   ├── orders.ts  payments.ts  matches.ts  ledger.ts
│   │   ├── shipments.ts  approvals.ts  eventlog.ts
│   ├── agents/
│   │   ├── concierge/      # index.ts, tools.ts, situations/*.ts
│   │   ├── screenshot-reader/
│   │   ├── matcher/
│   │   └── books/
│   ├── guards/
│   │   ├── price.ts        # pure function
│   │   ├── fact-checker.ts # InterceptionHandler
│   │   └── ship-gate.ts    # InterceptionHandler
│   ├── world/
│   │   ├── customers.ts    # 6 scripted personas
│   │   ├── bank-feed.ts
│   │   └── clock.ts        # virtual time
│   ├── inference/
│   │   └── scripted-runner.ts
│   └── output/
│       ├── lanes.ts        # Human participant that prints events
│       └── report.ts
└── test/
    ├── races.test.ts
    └── invariants.test.ts
```

## 2.2 Mozaik mapping (how our pieces become Mozaik pieces)

| Our concept | Mozaik primitive | Note |
|---|---|---|
| Shared notebook | `class Notebook extends RuntimeState` | Read via `resolveRuntime().state` |
| LLM agent | `createAgent({name, instruction, tools, handlers})` | Loop started with `runLoop(id, msg, input, interceptor?)` |
| Code-only worker (bank feed, lane printer, owner) | `createHuman({name, handlers})` | A participant without an LLM |
| "Who wakes up" | `SituationHandler = {specification, processor}` | `isSatisfiedBy(ctx)` filters events |
| Domain event | `sendEvent(SemanticEvent.create(type, producerId, payload), senderId)` | Broadcast to all participants |
| Veto before action | `InterceptionHandler` on `runLoop` | Return the transition to allow; return to `"inference"` with a rejection output to veto |
| Mock mode | custom `InferenceRunner` in `initializeRuntime({inferenceRunnerConfig})` | See 2.8 |

⚠️ `processor.apply()` is **synchronous**. Anything async inside it is fire-and-forget. Async work (LLM calls) must commit through notebook methods that re-check versions.

## 2.3 Money type

```ts
// money.ts
export type Money = { minor: number; currency: "RSD" | "INR" | "USD" } // integer only
export const money = (minor: number, currency: Money["currency"]): Money => {
  if (!Number.isInteger(minor)) throw new Error("money must be integer minor units")
  return { minor, currency }
}
```

Every function that adds money asserts the same currency.

## 2.4 Notebook (shared state)

Every record carries `version` and `source` (which event or agent wrote it). Every mutation is a **sync method** that appends to the `EventLog`.

```ts
class Notebook extends RuntimeState {
  orders = new OrdersPage()       // writer: Concierge (create) / Books (status)
  payments = new PaymentsPage()   // writer: Bank feed only, append-only
  matches = new MatchesPage()     // writer: Matcher only
  ledger = new Ledger()           // writer: Books only, append-only
  shipments = new ShipmentsPage() // writer: Ship gate only
  approvals = new ApprovalQueue() // writer: Matcher (add) / Owner (resolve)
  log = new EventLog()            // everyone appends, nobody deletes
}
```

### Pages: records and methods

| Page | Record | Key methods | Invariant enforced in code |
|---|---|---|---|
| Orders | `{orderId, chatId, items, due: Money, status, version}` | `create()`, `setStatus(id, status, expectedVersion)` | status moves forward only: `open → part_paid → paid → shipped` (or `refund_held`) |
| Payments | `{paymentId, amount, ref, payerName, at}` | `append()`, `findByRef(ref)` | append-only; no updates |
| Matches | `{paymentId, orderId, rule: "ref"\|"order_code"\|"human", by}` | `commit(paymentId, orderId, expectedPaymentVersion)` | **one payment → at most one order** |
| Ledger | `{entryId, debit, credit, amount, orderId?, paymentId?, source}` | `post(entries[])`, `balanceOf(orderId)` | append-only; sum(debits) = sum(credits) per post |
| Shipments | `{orderId, at}` | `allow(orderId)` (only called by Ship gate) | order fully paid, matched, no refund pending |
| Approvals | `{id, paymentId, candidates, reason, resolved?}` | `add()`, `resolve(id, orderId)` | resolve goes through `matches.commit` |
| EventLog | `{at, actor, action, refs}` | `append()` | no delete method exists |

### CAS commit (the core race guard)

```ts
// matches.ts (sketch, not final)
commit(paymentId: string, orderId: string, seenVersion: number, by: string): CommitResult {
  const p = this.paymentVersion(paymentId)
  if (p !== seenVersion) return { ok: false, reason: "stale" }        // someone changed it meanwhile
  if (this.byPayment.has(paymentId)) return { ok: false, reason: "taken" }
  this.byPayment.set(paymentId, { paymentId, orderId, by })
  this.bump(paymentId)
  return { ok: true }
}
```

Because this method has **no `await`**, nothing can interleave inside it.

### Ledger accounts (double-entry, minimal)

```
Bank            (asset)      ← money actually received
Customer advances (liability) ← paid but not yet shipped
Sales           (revenue)    ← recognized on ship
Tax payable     (liability)  ← PDV/GST part of the sale
Unmatched cash  (suspense)   ← money with no order yet
```

| Event | Entry |
|---|---|
| payment matched | Dr Bank / Cr Customer advances |
| payment unmatched | Dr Bank / Cr Unmatched cash |
| order shipped | Dr Customer advances / Cr Sales + Cr Tax payable |
| refund | Dr Customer advances / Cr Bank |

Reconciliation at `day.closed`: `Bank balance in ledger == sum(payments feed)`. Any gap is reported with the ids that cause it.

## 2.5 Agents in detail

Each agent: **job → tools → handlers (when it wakes) → interception → mock script**.

### B1 Concierge (one instance per chat)

- **Job:** chat with one customer; never states a number it didn't get from a tool.
- **Tools:**
  - `quote(items)` → calls Price calculator, returns total + source
  - `create_order(items)` → `orders.create()`, emits `order.created`
  - `get_order_status(orderId)` → reads Orders + Ledger balance
  - `send_reply(text)` → message to the customer (**intercepted by Fact checker**)
  - `request_shipment(orderId)` → (**intercepted by Ship gate**)
- **Wakes on:** `chat.message` where `chatId` is its own; `amount.mismatch` / `claim.unverified` / `order.paid` for its order.
- **Behavior rules:** instruction includes modes: normal / balance due (reminder) / unverified claim (polite, no accusation).
- **Factory:** `makeConcierge(chatId)` → `createAgent(...)`; the `chatId` is captured in the handler specs.

### B2 Screenshot reader

- **Job:** turn an image into `{amount, ref, time}` or `"unreadable"`.
- **Tool:** `report_claim({amount, ref})` → emits `screenshot.read`. **It does not decide anything.**
- **Wakes on:** `screenshot.sent`.
- **Mock:** the "image" is a JSON fixture; the scripted runner returns the claim directly.

### B3 Matcher (code first, LLM second)

```
on payment.received or screenshot.read or order.created:
├── 1. Exact rule (code): payment.ref == order code in the pay instructions → commit
├── 2. Claim check (code): screenshot ref found in feed? no → claim.unverified
├── 3. Amount check (code): matched but amount ≠ due → amount.mismatch
└── 4. Fuzzy (LLM): payer name ≈ customer, amount equal, several open orders
      → LLM ranks candidates WITH reasons → approvals.add() → owner decides
```

- LLM tool: `suggest_match({paymentId, orderId, reason, confidence})`. It **only writes to Approvals**, never to Matches.

### B4 Books agent

- **Code part:** on `match.made` → post entries; when `balanceOf(order) >= due` → set `paid`, emit `order.paid`; on ship → recognize sale + tax.
- **LLM part:** on `day.closed` gaps → write a one-line plain explanation per gap, citing ids. Numbers come from code; the LLM only writes the words around them.

## 2.6 Guards

### C1 Price calculator (pure)

`price(items, catalog, config) → {subtotal, tax, total, source: "catalog@v1"}`. No state, easy to test.

### C2 Fact checker (`InterceptionHandler`)

```
isSatisfiedBy: next step is function_call AND call.name === "send_reply"
handle:
├── extract all numbers from the text (regex on digits + currency)
├── each number must equal a value in the "allowed facts" for this chat
│   (quote totals, order due, ledger balance)
├── all good → return transition (reply goes out)
└── unknown number → FunctionCallOutputItem("Rejected: 2,500 not in facts: due=4,999")
                     → back to "inference"; model rewrites
```

Pattern taken from the `human-in-the-loop` example.

### C3 Ship gate (`InterceptionHandler` + sole writer)

```
on request_shipment(orderId):
├── order.status === "paid"
├── ledger.balanceOf(orderId) >= order.due
├── every payment for it exists in the Payments feed (not just a screenshot)
├── no refund requested
└── all true → shipments.allow(orderId), else veto with the failed rule
```

The checks and `allow()` run in **one sync block**, so a refund can't sneak in between check and write.

## 2.7 World (simulation)

- **Customer script:** `{ name, chatId, steps: [{at, kind: "msg"|"screenshot"|"refund", data}] }`. A timer posts each step as an event at virtual time `at`.
- **Bank feed:** list of `{at, amount, ref, payerName}`; it is a Human participant that `sendEvent("payment.received")` on schedule and calls `payments.append()`.
- **Clock:** `TIME_SCALE` env (default 0.1). `sleep(virtualMs)`.

## 2.8 Mock mode: `ScriptedRunner`

Mozaik's `InferenceInput` doesn't name the agent, so we give each agent **its own model name** (`mock-concierge`, `mock-matcher`, …) registered in `supportedModels`, and the runner switches on `input.model`.

```ts
class ScriptedRunner implements InferenceRunner {
  async run(input) {
    await sleep(latencyFor(input.model))           // simulated LLM latency (for the bench)
    const script = scripts[input.model]             // per-agent script
    return script(lastUserText(input), input.context) // returns FunctionCallItem or ModelMessageItem
  }
}
```

- Concierge script: reads intent from the last message (keyword table) → calls the right tool.
- One script is **deliberately wrong once** (says a wrong balance), so the Fact checker veto shows up in the demo.
- ⚠️ Verify early: `FunctionCallItem.rehydrate({callId, name, args})` is accepted by the loop as a tool call from a custom runner. If not, fall back: mock at the tool level and keep the LLM text mocked.

Live mode: `DEMO_MODE=live` + key → the same agents with a real model (e.g. `claude-sonnet-5-5` or `gpt-5.4-mini`, both in Mozaik's supported list).

## 2.9 Output

- **Lanes:** a Human participant that prints every event as `[t=12.4s] [Matcher   ] match.made P-07 → O-03 (rule: ref)`. One color per agent.
- **Report** (`out/report.md` + `.json`): collected, pending, unmatched, fakes caught, vetoes, races caught, reconciliation result. Every number links to ids in the EventLog.
- Footer: "Simulated data. Not financial advice."

## 2.10 Tests (`node:test`, no framework)

| Test | Asserts |
|---|---|
| double claim | two concurrent `commit()` on one payment → exactly one `ok` |
| advance + balance | two posts at once → balance = sum of both |
| ship vs refund | refund before gate check → `allow()` never called |
| fake screenshot | ref not in feed → order never `paid` |
| ledger | after a full scenario: debits = credits; Bank = sum(feed) |
| fact checker | reply with an unknown number → vetoed |

## 2.11 Scripts

```json
"demo":      "tsx src/main.ts",                   // mock, no key, ~60 s
"demo:live": "DEMO_MODE=live tsx src/main.ts",
"bench":     "tsx src/bench.ts",                  // sequential vs concurrent wall time
"test":      "node --import tsx --test test/"
```

---

# Part 3: Build order (timeboxed)

| # | Block | Done when |
|---|---|---|
| 0 | Scaffold + verify the mock runner can emit a tool call (§2.8 ⚠️) | a mock agent calls a tool |
| 1 | `money.ts` + Notebook pages + tests for CAS and ledger | `npm test` green |
| 2 | Bank feed + Matcher (code rules) + Ship gate | payments match and gate blocks, no LLM yet |
| 3 | Concierge + customer scripts + Fact checker | 6 chats run at once in mock |
| 4 | Books agent + `day.closed` reconcile + report | report printed |
| 5 | Lanes output + bench | concurrent vs sequential numbers |
| 6 | README (what, architecture diagram, how to run, concurrency explanation, limits) + fresh-clone test | someone else can run it |
| 7 | Stretch: live mode, Screenshot reader with real vision, Serbia/India switch demo, dashboard | only if 0–6 are done |

**Submit after block 6. Everything after is a resubmit.**

---

# Open questions to settle before coding

1. Do we keep the Screenshot reader as an LLM agent in mock mode, or is it honest to call it an agent if the mock returns a fixture?
2. Is the Concierge per chat (6 agent instances) or one Concierge handling 6 chats? This plan says per chat. Why might that be better for context size?
3. Where exactly does the Matcher's `seenVersion` come from, and what happens on a `stale` result?
