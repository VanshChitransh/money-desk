// npm run bench — the REAL scenario (src/main.ts), sequential vs concurrent, same simulated LLM latency.
// sequential = one front-desk loop in flight across all chats; concurrent = one per chat (their LLM waits overlap).
// Each run is a fresh child process: agents/notebook/runtime are module singletons, so a clean process = a clean shop.
// Proves concurrency = overlapping waits on ONE Node event loop (not parallel CPU).
import { spawnSync } from "node:child_process"

const env = { TIME_SCALE: process.env.TIME_SCALE ?? "0.1", LATENCY_MS: process.env.LATENCY_MS ?? "300", NO_COLOR: "1" }

function run(sequential: boolean): { s: number; story: string } {
  const r = spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ...env, SEQUENTIAL: sequential ? "1" : "0" },
    encoding: "utf8",
  })
  const s = Number(/scenario wall time: ([\d.]+) s/.exec(r.stdout)?.[1] ?? NaN)
  const problems = r.stdout.split("STORY CHECK FAILED:")[1]?.split("scenario wall time")[0]?.trim()
  return { s, story: problems ? `stories broken:\n${problems.split("\n").map((l) => `      ${l.trim()}`).join("\n")}` : "all stories OK" }
}

console.log(`bench: the full evening (MARKET=${process.env.MARKET ?? "in"}, 10 chats, every money story), LATENCY_MS=${env.LATENCY_MS} per LLM call, TIME_SCALE=${env.TIME_SCALE}`)
const seq = run(true)
console.log(`sequential   ${seq.s.toFixed(2)} s   ${seq.story}`)
const con = run(false)
console.log(`concurrent   ${con.s.toFixed(2)} s   ${con.story}`)
console.log(`wall ratio   ${(seq.s / con.s).toFixed(1)}× — agent waiting time overlapped (one Node process; LLM waits overlap, CPU work doesn't)`)
console.log(`caveat: SEQUENTIAL=1 serializes only the Concierge loops (Matcher, Screenshot reader, Books stay concurrent). The world clock`)
console.log(`        doesn't wait, so the sequential desk falls behind and ${seq.story === "all stories OK" ? "(this time) still passed" : "breaks stories"}: the two runs did not do`)
console.log(`        identical work, so read the ratio as "waiting overlapped", not a like-for-like speedup.`)
