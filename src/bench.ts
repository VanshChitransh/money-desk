// npm run bench — fair concurrent vs serial: the same seeded evening (src/main.ts runScenario), same agents, prompts,
// tools, guards, mock-model latency and caps. ONLY difference: SERIAL=1 lets one model call run at a time across the
// whole shop (src/runtime.ts); concurrent lets every waiting agent overlap. Each run is a fresh child process
// (module singletons = one shop per process). Metrics come from the Notebook EventLog, in virtual (shop) seconds.
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"

const N = Number(process.env.BENCH_N ?? 3)
const CUTOFF_MS = 180_000 // "doors close": 20 virtual s after the last scripted customer arrives (160 s)
const env = { TIME_SCALE: process.env.TIME_SCALE ?? "0.02", LATENCY_MS: process.env.LATENCY_MS ?? "40", STAFF_TIMEOUT_MS: "600000", NO_COLOR: "1" }
type M = { p50: number; p90: number; paid: number; orders: number; backlog: number; maxCalls: number; closeS: number; wallS: number; story: string }

if (process.env.BENCH_CHILD) {
  const { runScenario } = await import("./main.ts")
  const { resolveRuntime, modelCalls } = await import("./runtime.ts")
  const log = console.log
  console.log = () => {}
  // Customers wait as long as it takes (no "carry on anyway"), so a slow desk does the same work, just later.
  const r = await runScenario({ player: { replyWaitMs: 3_600_000 } })
  const all = resolveRuntime().state.log.all()
  const waits: number[] = []
  const open = new Map<string, number[]>() // chatId → unanswered message times
  let backlog = 0
  for (const e of all) {
    const c = e.refs.chatId
    if (!c) continue
    if (e.action === "chat.message") open.set(c, [...(open.get(c) ?? []), e.at])
    if (e.action === "chat.reply") { for (const t of open.get(c) ?? []) waits.push(e.at - t); open.delete(c) }
    backlog = Math.max(backlog, open.size)
  }
  waits.sort((a, b) => a - b)
  const q = (p: number) => waits[Math.min(waits.length - 1, Math.floor(p * waits.length))]! / 1000
  const paid = new Set(all.filter((e) => e.action === "order.paid" && e.at <= CUTOFF_MS).map((e) => e.refs.orderId))
  const m: M = {
    p50: q(0.5), p90: q(0.9), paid: paid.size, orders: new Set(all.filter((e) => e.action === "order.paid").map((e) => e.refs.orderId)).size,
    backlog, maxCalls: modelCalls.max, closeS: (all.find((e) => e.action === "day.closed")?.at ?? NaN) / 1000,
    wallS: r.ms / 1000, story: r.problems.length ? `FAILED: ${r.problems.join("; ")}` : "OK",
  }
  log(`BENCH_JSON ${JSON.stringify(m)}`)
  process.exit(0)
}

function run(serial: boolean): M {
  const r = spawnSync(process.execPath, ["--import", "tsx", "src/bench.ts"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8",
    env: { ...process.env, ...env, BENCH_CHILD: "1", SERIAL: serial ? "1" : "0" },
  })
  const line = r.stdout.split("\n").find((l) => l.startsWith("BENCH_JSON "))
  if (!line) throw new Error(`bench child failed:\n${r.stdout.slice(-2000)}\n${r.stderr.slice(-2000)}`)
  return JSON.parse(line.slice(11))
}

console.log(`bench: MARKET=${process.env.MARKET ?? "in"}, ${N} pairs (alternating order), TIME_SCALE=${env.TIME_SCALE}, LATENCY_MS=${env.LATENCY_MS} per model call`)
const res: Record<"concurrent" | "serial", M[]> = { concurrent: [], serial: [] }
for (let i = 0; i < N; i++) for (const serial of i % 2 ? [true, false] : [false, true]) {
  const m = run(serial)
  res[serial ? "serial" : "concurrent"].push(m)
  console.log(`  pair ${i + 1} ${serial ? "serial    " : "concurrent"} reply p50 ${m.p50.toFixed(1)} s, p90 ${m.p90.toFixed(1)} s, paid by close ${m.paid}/${m.orders}, backlog ${m.backlog}, max model calls at once ${m.maxCalls}, story ${m.story}`)
}
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const row = (k: "concurrent" | "serial") => {
  const ms = res[k]
  const f = (g: (m: M) => number, d = 1) => med(ms.map(g)).toFixed(d)
  const ok = ms.filter((m) => m.story === "OK").length
  return `| ${k} | ${f((m) => m.p50)} s | ${f((m) => m.p90)} s | ${f((m) => m.paid, 0)} / ${f((m) => m.orders, 0)} | ${f((m) => m.backlog, 0)} | ${f((m) => m.closeS)} s | ${f((m) => m.wallS)} s | ${f((m) => m.maxCalls, 0)} | ${ok}/${ms.length} OK |`
}
const md = [
  `Same seeded evening (MARKET=${process.env.MARKET ?? "in"}, 15 scripted chats), same agents/prompts/tools/guards, mock model ${env.LATENCY_MS} ms real per call at TIME_SCALE ${env.TIME_SCALE} (= ${Number(env.LATENCY_MS) / Number(env.TIME_SCALE) / 1000} shop s per call). Medians of ${N} runs each, alternating order. Times are shop (virtual) seconds.`,
  ``,
  `| mode | reply wait p50 | reply wait p90 | orders paid by doors-close (${CUTOFF_MS / 1000} s) | max chats waiting | day closed at | wall | max model calls at once | STORY CHECK |`,
  `|---|---|---|---|---|---|---|---|---|`,
  row("concurrent"),
  row("serial"),
].join("\n")
console.log(`\n${md}`)
mkdirSync(new URL("../out/", import.meta.url), { recursive: true })
writeFileSync(new URL("../out/bench.md", import.meta.url), md + "\n")
console.log(`\nwrote out/bench.md`)
