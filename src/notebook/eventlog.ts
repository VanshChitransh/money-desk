import type * as C from "../contracts.ts"

/** Append-only. There is deliberately no delete/update method. */
export class Log implements C.EventLog {
  private readonly entries: C.LogEntry[] = []
  constructor(private readonly ctx: C.PageCtx) {}
  append(entry: Omit<C.LogEntry, "seq" | "at">): C.LogEntry {
    const e: C.LogEntry = Object.freeze({ ...entry, refs: { ...entry.refs }, seq: this.entries.length + 1, at: this.ctx.now() })
    this.entries.push(e)
    return e
  }
  all(): C.LogEntry[] {
    return [...this.entries]
  }
}
