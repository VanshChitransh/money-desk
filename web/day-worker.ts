// One sale day in a Web Worker = the forked src/ui/day.ts process of `npm run ui`. Order matters: shim first.
import "./process-shim.ts"
import "../src/ui/day.ts"
