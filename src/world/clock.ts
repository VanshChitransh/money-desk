import { createHuman, type Participant } from "@mozaik-ai/core"
import { EVENTS } from "../contracts.ts"
import { emit } from "../emit.ts"
import { join, resolveRuntime } from "../runtime.ts"

/** Real ms per virtual ms. Default 1 → the 60 s virtual day takes ≈ 60 s real. TIME_SCALE=0.1 → 6 s. */
const scale = (): number => Number(process.env.TIME_SCALE ?? 1)
export const DAY_MS = 60_000

let startedAt: number | undefined
/** World timers scheduled but not yet fired (lets main wait for "nothing left to happen"). */
let pendingTimers = 0
export const pendingWorldTimers = (): number => pendingTimers
/** Fire fn after `ms` VIRTUAL ms. Re-checks the deadline in small real steps, so a speed change mid-day (setTimeScale) applies to timers already waiting. */
const afterVirtual = (ms: number, fn: () => void): void => {
  const deadline = clock.now() + Math.max(0, ms)
  const tick = () => {
    const left = deadline - clock.now()
    if (left <= 0) return fn()
    setTimeout(tick, Math.min(left * scale(), 250))
  }
  setTimeout(tick, Math.min(Math.max(0, ms) * scale(), 250))
}
const later = (ms: number, fn: () => void): void => {
  pendingTimers++
  afterVirtual(ms, () => {
    pendingTimers--
    fn()
  })
}

/** Virtual time while the live is stopped (UI "Stop live"); undefined = running. Waiting timers just keep waiting. */
let pausedAt: number | undefined
export const isPaused = (): boolean => pausedAt !== undefined
export function pauseClock(): void {
  if (pausedAt === undefined) pausedAt = clock.now()
}
export function resumeClock(): void {
  if (pausedAt === undefined) return
  if (startedAt !== undefined) startedAt = Date.now() - pausedAt * scale()
  pausedAt = undefined
}

export const clock = {
  /** Virtual ms since day start (0 before startClock). Pass this as Notebook's `now`. */
  now: (): number => pausedAt ?? (startedAt === undefined ? 0 : Math.round((Date.now() - startedAt) / scale())),
  sleep: (virtualMs: number): Promise<void> => new Promise((r) => later(virtualMs, r)),
  /** Run fn at absolute virtual time (immediately if already past). */
  at: (virtualMs: number, fn: () => void): void => later(virtualMs - clock.now(), fn),
}

/**
 * Change speed mid-day (UI Normal ↔ Fast). Virtual time stays continuous; waiting timers and the mock LLM latency
 * (scripted-runner reads TIME_SCALE per call) follow the new scale.
 */
export function setTimeScale(next: number): void {
  if (!(next > 0)) return
  const v = clock.now()
  process.env.TIME_SCALE = String(next)
  if (startedAt !== undefined && pausedAt === undefined) startedAt = Date.now() - v * next
}

/** Producer of day.closed. */
export const clockParticipant = createHuman({ name: "Clock", capabilities: [], handlers: [] })

/** World participants join themselves so T5 can't forget one. Safe to call twice. */
export function ensureJoined(p: Participant): void {
  if (!resolveRuntime().state.getParticipant(p.getId())) join(p)
}

/**
 * Starts the day; emits day.closed at dayLength, but not before `ready()` resolves (e.g. "desk is idle"),
 * so a fast TIME_SCALE can't close the books while agents are still mid-thought. Resolves after day.closed.
 */
export function startClock(dayLengthVirtualMs = DAY_MS, ready: () => Promise<void> = async () => {}): Promise<void> {
  ensureJoined(clockParticipant)
  startedAt = Date.now()
  // Plain setTimeout (not clock.at): the day timer itself must not count as pending world work.
  return new Promise<void>((r) => afterVirtual(dayLengthVirtualMs, r))
    .then(ready)
    .then(() => emit(EVENTS.dayClosed, clockParticipant.getId(), {}))
}
