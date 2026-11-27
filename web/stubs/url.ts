export const fileURLToPath = (u: URL | string) => String(u)
export const pathToFileURL = (p: string) => new URL(`file://${p}`)
