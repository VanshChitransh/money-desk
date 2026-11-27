// Shared by mock scripts: the tool calls + outputs made since the last user message (= this loop).
import { FunctionCallItem, FunctionCallOutputItem, UserMessageItem, type InferenceInput } from "@mozaik-ai/core"

export type Step = { name: string; args: any; output: string; json: any }

export function steps(input: InferenceInput): Step[] {
  const items = input.context.getItems()
  let start = 0
  items.forEach((it, i) => it instanceof UserMessageItem && (start = i))
  const out: Step[] = []
  for (const it of items.slice(start)) {
    if (!(it instanceof FunctionCallOutputItem)) continue
    const call = items.find((c): c is FunctionCallItem => c instanceof FunctionCallItem && c.callId === it.callId)
    let json: any
    try {
      json = JSON.parse(it.output.text)
    } catch {}
    out.push({ name: call?.name ?? "?", args: call ? JSON.parse(call.args) : {}, output: it.output.text, json })
  }
  return out
}

/** "[chatId] [R-1] rest" → parts. */
export const parseRequest = (msg: string) => {
  const m = /^\[([^\]]+)\]\s*\[([^\]]+)\]\s*([\s\S]*)$/.exec(msg)
  return { chatId: m?.[1] ?? "", requestId: m?.[2] ?? "", question: m?.[3] ?? msg }
}
/** `Key: value.` field from a front-desk question ("Product: SAREE-X."). "unknown"/"any"/"none" → undefined. */
export const field = (q: string, key: string): string | undefined => {
  const v = new RegExp(`${key}: (\\{.*\\}|[^.]*)\\.`).exec(q)?.[1]?.trim()
  return v && !/^(unknown|any|none)$/i.test(v) ? v : undefined
}

/** What happened in this chat BEFORE the current loop (the agent's own context = per-chat memory, no globals). */
/** waiting: handed to a person (hand_to_owner, or Care's return/complaint handoff) and no owner.handled since.
 *  ownerWindow: customer messages sent while the owner had the chat (owner.replied → owner.handled): the AI stayed quiet. */
export type History = { said: string[]; replies: { text: string; product: string | null }[]; calls: string[]; waiting: boolean; ownerWindow: string[] }
export function history(input: InferenceInput): History {
  const items = input.context.getItems()
  let start = 0
  items.forEach((it, i) => it instanceof UserMessageItem && (start = i))
  const h: History = { said: [], replies: [], calls: [], waiting: false, ownerWindow: [] }
  let ownerHas = false
  for (const it of items.slice(0, start)) {
    if (it instanceof UserMessageItem) {
      const t = it.content.text.replace(/^\[[^\]]+\]\s*/, "")
      h.said.push(t)
      if (t.startsWith("[event] owner.replied")) [ownerHas, h.ownerWindow] = [true, []]
      else if (t.startsWith("[event] owner.handled")) [ownerHas, h.waiting] = [false, false]
      else if (ownerHas && !t.startsWith("[event]")) h.ownerWindow.push(t)
    } else if (it instanceof FunctionCallItem) {
      h.calls.push(it.name)
      if (it.name === "hand_to_owner" || (it.name === "ask_team" && /Topic: (return_request|complaint)\./.test(it.args))) h.waiting = true
      if (it.name === "send_reply") {
        // A vetoed draft never reached the customer.
        const out = items.find((o): o is FunctionCallOutputItem => o instanceof FunctionCallOutputItem && o.callId === it.callId)
        if (out?.output.text.startsWith("Rejected")) continue
        if (!ownerHas) h.ownerWindow = [] // the first reply after Mark as handled picked those messages up
        const a = JSON.parse(it.args)
        h.replies.push({ text: String(a.text ?? ""), product: a.product ?? null })
      }
    }
  }
  return h
}
