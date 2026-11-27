import type { ExecutableTransition, InterceptionHandler } from "@mozaik-ai/core"

/** runLoop takes ONE interceptor; this chains several. The first handler whose isSatisfiedBy is true handles it. */
export const chain = (...hs: InterceptionHandler[]): InterceptionHandler => ({
  isSatisfiedBy: (t: ExecutableTransition) => hs.some((h) => h.isSatisfiedBy(t)),
  handle: (t: ExecutableTransition) => hs.find((h) => h.isSatisfiedBy(t))!.handle(t),
})
