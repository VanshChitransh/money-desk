// Browser stand-in for node:fs/promises: report files are not written in the browser.
export const mkdir = async (..._: unknown[]) => undefined
export const writeFile = async (..._: unknown[]) => undefined
export const readFile = async (p: unknown): Promise<never> => { throw new Error(`no filesystem in the browser: ${p}`) }
