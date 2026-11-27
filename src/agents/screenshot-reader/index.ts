// B2 Screenshot reader: image → claim {amount, ref} or unreadable. Reports via report_claim. Never decides anything.
import { createAgent, DeveloperMessageItem, ModelContext, SituationSpecification, type SituationContext } from "@mozaik-ai/core"
import type { EventPayloads } from "../../contracts.ts"
import { loadConfig } from "../../config.ts"
import { emit } from "../../emit.ts"
import { modelFor } from "../../inference/models.ts"
import { format, money } from "../../money.ts"
import { runLoop } from "../../runtime.ts"
import { task } from "../staff.ts"

const { config } = loadConfig()

type ReportArgs = { chatId: string; unreadable: boolean; amountMinor: number; ref: string }

/** report_claim body. chatId comes from the screenshot.sent event, never from the LLM's args (a misread id would route a claim to another chat). */
function report(chatId: string, { unreadable, amountMinor, ref }: ReportArgs): string {
  const claim = unreadable ? null : { amount: money(amountMinor, config.currency), ref: ref.trim() }
  emit("screenshot.read", screenshotReader.getId(), { chatId, claim }, claim ? `${claim.amount.minor} ref=${claim.ref}` : "unreadable")
  task(screenshotReader.getId(), chatId, "payments", "Reading the payment screenshot", "done", claim ? `Screenshot says ${format(claim.amount, config.locale)}, reference "${claim.ref || "none"}"; checking the bank` : "Couldn't read the screenshot")
  return "reported"
}

export const screenshotReader = createAgent({
  name: "Screenshot reader",
  capabilities: ["read_screenshot"],
  instruction: `You read payment screenshots for a shop. Each message is "[chatId] screenshot: <image>".
Extract the paid amount (integer minor units, e.g. 4.999,00 → 499900) and the payment reference/note exactly as shown.
Call report_claim exactly once. If you can't read amount or reference, call it with unreadable=true, amountMinor=0, ref="".
Do not judge whether the payment is real; just report what the image says. Then answer "done".`,
  tools: [
    {
      type: "function",
      name: "report_claim",
      description: "Report what the screenshot claims.",
      strict: true,
      parameters: {
        type: "object",
        properties: { chatId: { type: "string" }, unreadable: { type: "boolean" }, amountMinor: { type: "integer" }, ref: { type: "string" } },
        required: ["chatId", "unreadable", "amountMinor", "ref"],
        additionalProperties: false,
      },
      // Placeholder: each loop gets a copy whose invoke closes over the event's chatId (see handler). Never trust the model's.
      invoke: async () => "error: report_claim called outside a screenshot loop",
    },
  ],
  handlers: [
    {
      specification: new (class extends SituationSpecification {
        isSatisfiedBy = (c: SituationContext) => c.event.type === "screenshot.sent"
      })(),
      processor: {
        apply: ({ event }: SituationContext) => {
          const { chatId, image } = event.payload as EventPayloads["screenshot.sent"]
          task(screenshotReader.getId(), chatId, "payments", "Reading the payment screenshot", "started", "Reading amount and reference")
          // Stateless: fresh context per screenshot, so concurrent reads never share items.
          const context = ModelContext.create().addContextItem(DeveloperMessageItem.create(screenshotReader.getDeveloperMessage()))
          try {
            runLoop(screenshotReader.getId(), `[${chatId}] screenshot: ${JSON.stringify(image)}`, { model: modelFor("screenshot"), context, tools: screenshotReader.getTools().map((t) => ({ ...t, invoke: async (args: ReportArgs) => report(chatId, args) })) })
          } catch (e) {
            console.error("[screenshot reader] runLoop failed:", e)
          }
        },
      },
    },
  ],
})
