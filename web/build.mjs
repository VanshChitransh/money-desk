// npm run build:web — static build for Vercel: ui/ + the day engine bundled for the browser → dist/.
// The `npm run ui` server path is untouched; this only adds web/desk.ts (fake server) + web/day-worker.ts (the day).
import { build } from "esbuild" // ponytail: esbuild comes with tsx (hoisted); add it to devDependencies if tsx ever drops it
import { cpSync, readFileSync, writeFileSync } from "node:fs"

const root = new URL("../", import.meta.url).pathname
const out = `${root}dist`
const STUBS = { "node:fs": "fs.ts", "node:fs/promises": "fs-promises.ts", "node:url": "url.ts", "node:timers/promises": "timers-promises.ts", "dotenv/config": "empty.ts", "@mozaik-ai/cloud-sdk": "cloud-sdk.ts" }
const stubs = {
  name: "node-stubs",
  setup(b) { b.onResolve({ filter: /^(node:|dotenv|@mozaik-ai\/cloud-sdk)/ }, (a) => STUBS[a.path] ? { path: `${root}web/stubs/${STUBS[a.path]}` } : { errors: [{ text: `no browser stub for ${a.path} (imported by ${a.importer})` }] }) },
}
const common = { bundle: true, platform: "browser", target: "es2022", plugins: [stubs], logLevel: "warning", minify: true, define: { "process.env.NODE_ENV": '"production"' } }

cpSync(`${root}ui`, out, { recursive: true })
await build({ ...common, entryPoints: [`${root}web/desk.ts`], outfile: `${out}/web.js`, format: "iife", define: { ...common.define, "import.meta.url": '"file:///src/ui/desk.ts"' } }) // iife has no import.meta; market.ts only needs a base URL
await build({ ...common, entryPoints: [`${root}web/day-worker.ts`], outfile: `${out}/day.js`, format: "esm" })
for (const page of ["index.html", "pay.html"]) {
  const f = `${out}/${page}`
  writeFileSync(f, readFileSync(f, "utf8").replace("<script", `<script src="/web.js"></script>\n  <script`))
}
console.log("built dist/ (static): open index.html via any static server with /pay/:id → /pay.html")
