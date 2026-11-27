# TASKS — implementation of PLAN.md (orchestrated)

Code lives in `money-desk/`. Design source: `../PLAN.md`. Shared context: `DECISIONS.md`.
Each task OWNS its files. Never edit a file owned by another task; if you need a change, log it in DECISIONS.md under "REQUEST →<owner>".

## Phase 0 — Contracts (T0, one agent, everyone waits)
- T0.1 package.json, tsconfig, npm install (`@mozaik-ai/core@6.0.0`, dotenv, tsx, typescript, @types/node)
- T0.2 `src/contracts.ts`: Money, ids, records, event names + payload types, page interfaces, CommitResult, Config
- T0.3 `src/money.ts`, `src/runtime.ts` (defineRuntime<Notebook>), `config/rs.json`, `config/in.json`, `config/catalog.json`
- T0.4 `src/notebook/*.ts` class skeletons implementing the page interfaces (methods throw "TODO T1")
- T0.5 SPIKE: prove a custom InferenceRunner can return a FunctionCallItem that Mozaik executes as a tool call; write `src/inference/scripted-runner.ts` base + model-name registry
- T0.6 `src/participants.ts` export-name registry (factory names each task must export)

## Phase 1 — Parallel (start after T0)
- T1 Notebook + Price (owns `src/notebook/**`, `src/guards/price.ts`, `test/notebook.test.ts`)
  - T1.1 Orders, Payments, EventLog · T1.2 Matches (CAS) · T1.3 Ledger (double-entry) · T1.4 Shipments, Approvals · T1.5 price() · T1.6 tests
- T2 Concierge + Fact checker + mock scripts (owns `src/agents/concierge/**`, `src/agents/screenshot-reader/**`, `src/guards/fact-checker.ts`, `src/inference/scripts/**`)
  - T2.1 tools · T2.2 situations · T2.3 makeConcierge(chatId) · T2.4 Fact checker interceptor · T2.5 Screenshot reader · T2.6 mock scripts (incl. one deliberate wrong number)
- T3 Matcher + Books + Ship gate (owns `src/agents/matcher/**`, `src/agents/books/**`, `src/guards/ship-gate.ts`)
  - T3.1 Matcher code rules · T3.2 Matcher fuzzy → approvals · T3.3 Books postings + order.paid · T3.4 Books reconcile on day.closed · T3.5 Ship gate
- T4 World + Output + Bench (owns `src/world/**`, `src/output/**`, `src/bench.ts`)
  - T4.1 clock · T4.2 bank feed · T4.3 6 customer scripts (PLAN §1.10) · T4.4 owner participant (auto-resolves approvals in demo) · T4.5 lanes printer · T4.6 report · T4.7 bench

## Phase 2 — Integrate (T5, one agent)
- T5.1 `src/main.ts` wiring · T5.2 run `npm run demo` until clean · T5.3 race tests `test/races.test.ts` · T5.4 README · T5.5 fresh-clone check (`rm -rf node_modules` NOT allowed → use `npm ci` in a copy under /tmp)

## Phase 3 — Review (T6, one agent): run everything, check PLAN invariants, fix small bugs, log.
