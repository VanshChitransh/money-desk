// Worker-side stand-in for the bits of `process` src/ui/day.ts and the engine use (env, IPC send/on, exit).
// The page passes the env on the worker URL: day.js?speed=fast&market=in&ts=0.3
const q = new URLSearchParams(self.location.search)
const env: Record<string, string | undefined> = { TIME_SCALE: q.get("ts") ?? "1.2", UI_SPEED: q.get("speed") ?? "normal", MARKET: q.get("market") ?? "in", NO_COLOR: "1" }
;(globalThis as any).process = {
  env,
  argv: [],
  stdout: { isTTY: false },
  send: (m: unknown) => (self.postMessage(m), true),
  on: (ev: string, fn: (m: any) => void) => { if (ev === "message") self.addEventListener("message", (e) => fn((e as MessageEvent).data)) },
  exit: () => self.close(),
}
// Node timers have .unref(); browser timers are numbers. ponytail: no-op unref on Number, scoped to this worker.
;(Number.prototype as any).unref = function () { return this }
console.log = () => {} // lanes print the terminal view; the server path drops the child's stdout too
