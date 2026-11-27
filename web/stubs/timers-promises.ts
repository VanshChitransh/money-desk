export const setTimeout = <T>(ms: number, value?: T) => new Promise<T | undefined>((r) => globalThis.setTimeout(() => r(value), ms))
