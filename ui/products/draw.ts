// Flat, offline SVG drawings of ethnic wear (P1 style: flat fills, dark outlines, soft shadow).
// draw(kind, colours) → inner <g> markup for a 600×600 canvas; product(...) wraps it in an <svg>.
export type Kind = "saree" | "kurta" | "lehenga" | "dupatta" | "dress" | "blouse" | "scarf" | "cardigan" | "coat"
export type Pattern = "plain" | "butti" | "floral" | "checks" | "stripes" | "sequin" | "bandhani" | "chikan" | "zari" | "polka" | "knit"
export type Look = { kind: Kind; body: string; border: string; accent: string; pattern: Pattern; sheer?: boolean; sheen?: boolean }

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const toHex = (rgb: number[]) => "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")
/** f<0 darker, f>0 lighter */
export const shade = (h: string, f: number) => toHex(hex(h).map((v) => (f < 0 ? v * (1 + f) : v + (255 - v) * f)))

let uid = 0
const P = (d: string, fill: string, extra = "") =>
  `<path d="${d}" fill="${fill}" stroke="${fill === "none" ? "#000" : shade(fill.startsWith("url") ? "#555555" : fill, -0.45)}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" ${extra}/>`
const line = (d: string, c: string, w = 2.5, op = 0.6) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"/>`

/** Motifs inside a clip path. */
function motifs(clip: string, box: [number, number, number, number], p: Pattern, c: string, base: string): string {
  const [x0, y0, x1, y1] = box
  const out: string[] = []
  const grid = (step: number, f: (x: number, y: number, i: number) => string) => {
    let i = 0
    for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2 + ((i++ % 2) * step) / 2; x < x1; x += step) out.push(f(x, y, i))
  }
  if (p === "butti") grid(44, (x, y) => `<path d="M${x},${y - 7} L${x + 5},${y} L${x},${y + 7} L${x - 5},${y} Z" fill="${c}"/>`)
  if (p === "zari") grid(36, (x, y) => `<circle cx="${x}" cy="${y}" r="3.5" fill="${c}"/><circle cx="${x}" cy="${y}" r="7" fill="none" stroke="${c}" stroke-width="1.5" opacity=".7"/>`)
  if (p === "floral")
    grid(56, (x, y) => [0, 72, 144, 216, 288].map((a) => `<ellipse cx="${x}" cy="${y - 7}" rx="4.5" ry="8" fill="${c}" transform="rotate(${a} ${x} ${y})"/>`).join("") + `<circle cx="${x}" cy="${y}" r="3.5" fill="${shade(c, -0.4)}"/>`)
  if (p === "sequin") grid(22, (x, y, i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 1.8 : 2.8}" fill="${c}" opacity=".9"/>`)
  if (p === "bandhani") grid(26, (x, y) => `<circle cx="${x}" cy="${y}" r="4" fill="none" stroke="${c}" stroke-width="2"/><circle cx="${x}" cy="${y}" r="1.3" fill="${c}"/>`)
  if (p === "chikan") grid(40, (x, y) => `<path d="M${x - 8},${y} Q${x},${y - 10} ${x + 8},${y} Q${x},${y + 10} ${x - 8},${y} Z" fill="none" stroke="${c}" stroke-width="1.8"/><circle cx="${x}" cy="${y}" r="1.8" fill="${c}"/>`)
  if (p === "polka") grid(34, (x, y) => `<circle cx="${x}" cy="${y}" r="5" fill="${c}"/>`)
  if (p === "checks") {
    for (let x = x0; x < x1; x += 30) out.push(`<rect x="${x}" y="${y0}" width="9" height="${y1 - y0}" fill="${c}" opacity=".45"/>`)
    for (let y = y0; y < y1; y += 30) out.push(`<rect x="${x0}" y="${y}" width="${x1 - x0}" height="9" fill="${c}" opacity=".45"/>`)
  }
  if (p === "stripes") for (let x = x0; x < x1; x += 22) out.push(`<rect x="${x}" y="${y0}" width="6" height="${y1 - y0}" fill="${c}" opacity=".55"/>`)
  if (p === "knit") for (let y = y0; y < y1; y += 16) for (let x = x0; x < x1; x += 16) out.push(`<path d="M${x},${y} L${x + 8},${y + 10} L${x + 16},${y}" fill="none" stroke="${shade(base, -0.25)}" stroke-width="2" opacity=".6"/>`)
  return out.length ? `<g clip-path="url(#${clip})">${out.join("")}</g>` : ""
}

/** Shape filled with base colour (+ silk sheen) and its motif layer, clipped. */
function cloth(d: string, look: Look, motif: Pattern, base = look.body, motifColour = look.accent): string {
  const id = `c${++uid}`
  const g = `g${uid}`
  const xs = [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [+m[1], +m[2]])
  const box: [number, number, number, number] = [Math.min(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[1]))]
  const defs = `<defs><clipPath id="${id}"><path d="${d}"/></clipPath>${
    look.sheen ? `<linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${shade(base, 0.08)}"/><stop offset=".45" stop-color="${shade(base, 0.32)}"/><stop offset=".55" stop-color="${base}"/><stop offset="1" stop-color="${shade(base, -0.18)}"/></linearGradient>` : ""
  }</defs>`
  const fill = look.sheen ? `url(#${g})` : base
  return defs + `<path d="${d}" fill="${fill}" ${look.sheer ? 'fill-opacity=".86"' : ""} stroke="${shade(base, -0.45)}" stroke-width="3" stroke-linejoin="round"/>` + motifs(id, box, motif, motifColour, base)
}

/** Decorative border band: solid band + small repeating triangles ("temple" border) along it. */
function band(d: string, look: Look): string {
  const id = `b${++uid}`
  const xs = [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => [+m[1], +m[2]])
  const [x0, y0, x1, y1] = [Math.min(...xs.map((p) => p[0])), Math.min(...xs.map((p) => p[1])), Math.max(...xs.map((p) => p[0])), Math.max(...xs.map((p) => p[1]))]
  const tri: string[] = []
  for (let x = x0; x < x1; x += 14) for (let y = y0; y < y1; y += 14) tri.push(`<path d="M${x},${y + 10} L${x + 5},${y + 2} L${x + 10},${y + 10} Z" fill="${look.accent}" opacity=".75"/>`)
  return `<defs><clipPath id="${id}"><path d="${d}"/></clipPath></defs><path d="${d}" fill="${look.border}" stroke="${shade(look.border, -0.45)}" stroke-width="2" stroke-linejoin="round"/><g clip-path="url(#${id})">${tri.join("")}</g>`
}

const stand = () => P("M292,40 L308,40 L308,95 L292,95 Z", "#8a7b6b") + `<circle cx="300" cy="38" r="10" fill="#8a7b6b" stroke="#5c5045" stroke-width="2"/>`
const shadow = (rx = 190) => `<ellipse cx="300" cy="560" rx="${rx}" ry="14" fill="#000" opacity=".07"/>`

const BLOUSE = "M260,102 Q300,144 340,102 L392,120 L430,190 L410,208 L378,210 L372,250 L228,250 L222,210 L190,208 L170,190 L208,120 Z"

function saree(l: Look): string {
  const skirt = "M228,252 L372,252 L430,522 L170,522 Z"
  const pallu = "M232,100 L282,100 L420,420 L372,446 Z"
  const palluEnd = "M372,446 L420,420 L446,474 L398,500 Z"
  const fringe = [0, 1, 2, 3, 4, 5].map((i) => line(`M${400 + i * 8},${500 - i * 4.4} l6,14`, shade(l.accent, -0.3), 2, 0.9)).join("")
  return (
    shadow() + stand() +
    cloth(BLOUSE, { ...l, sheen: false }, "plain", l.accent) +
    cloth(skirt, l, l.pattern) +
    line("M262,262 L240,520 M282,262 L272,520 M300,262 L300,520 M318,262 L328,520", shade(l.body, -0.45), 2.5, 0.5) +
    band("M178,488 L422,488 L430,522 L170,522 Z", l) +
    cloth(pallu, l, l.pattern) +
    band("M232,100 L246,100 L384,439 L372,446 Z", l) +
    band("M268,100 L282,100 L420,420 L408,427 Z", l) +
    band(palluEnd, l) + fringe
  )
}

function kurta(l: Look): string {
  const body = "M258,100 Q300,128 342,100 L388,116 L424,250 L398,258 L374,170 L380,420 L220,420 L226,170 L202,258 L176,250 L212,116 Z"
  const pants = "M234,418 L366,418 L360,540 L314,540 L300,440 L286,540 L240,540 Z"
  const dupatta = "M214,112 Q170,250 186,440 L214,446 Q206,260 246,104 Z"
  return (
    shadow(170) + stand() +
    cloth(pants, { ...l, sheen: false }, "plain", l.border) +
    cloth(body, l, l.pattern) +
    line("M300,118 L300,190", shade(l.body, -0.5), 2.5, 0.7) +
    band("M220,404 L380,404 L380,420 L220,420 Z", l) +
    band("M202,252 L176,244 L172,256 L198,264 Z", l) + band("M398,252 L424,244 L428,256 L402,264 Z", l) +
    cloth(dupatta, { ...l, sheer: true }, "plain", l.border) + band("M186,420 L214,424 L214,446 L186,440 Z", l)
  )
}

function lehenga(l: Look): string {
  const choli = "M262,102 Q300,140 338,102 L384,118 L412,178 L392,192 L366,188 L364,226 L236,226 L234,188 L208,192 L188,178 L216,118 Z"
  const skirt = "M236,226 L364,226 Q420,380 470,522 Q300,548 130,522 Q180,380 236,226 Z"
  const dupatta = "M338,104 L362,104 Q420,300 452,470 L424,478 Q384,300 338,104 Z"
  return (
    shadow(210) + stand() +
    cloth(choli, { ...l, sheen: false }, "zari", l.accent, l.border) +
    cloth(skirt, l, l.pattern) +
    line("M260,236 Q236,380 200,528 M300,236 L300,534 M340,236 Q364,380 400,528", shade(l.body, -0.45), 2.5, 0.45) +
    band("M150,486 Q300,512 452,486 L470,522 Q300,548 130,522 Z", l) +
    band("M238,226 L362,226 L363,244 L237,244 Z", l) +
    cloth(dupatta, { ...l, sheer: true }, "sequin", l.border, l.accent)
  )
}

function dupatta(l: Look): string {
  // Folded over a hanger bar: two panels, borders, tassels.
  const left = "M214,150 L300,150 L300,480 L214,500 Z"
  const right = "M300,150 L386,150 L386,500 L300,480 Z"
  const tassels = [222, 240, 258, 276, 294, 306, 324, 342, 360, 378].map((x) => line(`M${x},${x < 300 ? 500 - (x - 214) * 0.23 : 480 + (x - 300) * 0.23} l0,22`, l.accent, 3, 0.95)).join("")
  return (
    shadow(150) +
    `<path d="M300,96 q0,-22 16,-22 q14,0 14,14" fill="none" stroke="#6b6b6b" stroke-width="6" stroke-linecap="round"/>` +
    P("M300,110 L190,150 L410,150 Z", "#c9a66b") +
    cloth(left, l, l.pattern) + cloth(right, l, l.pattern) +
    band("M214,150 L230,150 L230,496 L214,500 Z", l) + band("M370,150 L386,150 L386,500 L370,496 Z", l) +
    band("M214,450 L300,440 L300,480 L214,500 Z", l) + band("M300,440 L386,450 L386,500 L300,480 Z", l) + tassels
  )
}

function dress(l: Look): string {
  const d = "M258,100 Q300,128 342,100 L384,116 L414,196 L390,206 L366,160 L360,250 Q420,400 440,520 L160,520 Q180,400 240,250 L234,160 L210,206 L186,196 L216,116 Z"
  return shadow() + stand() + cloth(d, l, l.pattern) + band("M236,240 L364,240 L362,262 L238,262 Z", l) + line("M300,262 L300,516 M262,270 L210,512 M338,270 L390,512", shade(l.body, -0.45), 2.5, 0.4)
}

function blouse(l: Look): string {
  const d = "M256,100 Q300,140 344,100 L392,118 L440,300 L410,310 L376,200 L380,380 L220,380 L224,200 L190,310 L160,300 L208,118 Z"
  return shadow(150) + stand() + cloth(d, l, l.pattern) + band("M256,100 Q300,140 344,100 L340,114 Q300,154 260,114 Z", l) + `${[160, 200, 240, 280].map((y) => `<circle cx="300" cy="${y}" r="4" fill="${l.accent}" stroke="${shade(l.accent, -0.4)}"/>`).join("")}`
}

function cardigan(l: Look): string {
  const d = "M252,100 L300,170 L348,100 L392,118 L440,330 L408,340 L380,220 L384,440 L216,440 L220,220 L192,340 L160,330 L208,118 Z"
  return shadow(160) + stand() + cloth(d, { ...l, sheen: false }, "knit") + line("M300,170 L300,440", shade(l.body, -0.5), 3, 0.8) + band("M216,420 L384,420 L384,440 L216,440 Z", l) +
    `${[200, 250, 300, 350, 400].map((y) => `<circle cx="292" cy="${y}" r="5" fill="${l.accent}" stroke="${shade(l.accent, -0.4)}"/>`).join("")}`
}

function coat(l: Look): string {
  const d = "M250,96 L300,150 L350,96 L398,116 L440,360 L406,370 L384,230 L392,530 L208,530 L216,230 L194,370 L160,360 L202,116 Z"
  return shadow() + stand() + cloth(d, { ...l, sheen: false }, l.pattern) +
    P("M250,96 L300,150 L280,250 L236,150 Z", shade(l.body, -0.12)) + P("M350,96 L300,150 L320,250 L364,150 Z", shade(l.body, -0.12)) +
    band("M212,300 L388,300 L388,322 L212,322 Z", l) +
    `${[200, 260, 360, 420].map((y) => `<circle cx="276" cy="${y}" r="6" fill="${l.accent}" stroke="${shade(l.accent, -0.4)}"/><circle cx="324" cy="${y}" r="6" fill="${l.accent}" stroke="${shade(l.accent, -0.4)}"/>`).join("")}`
}

function scarf(l: Look): string {
  const d = "M170,170 Q300,120 430,170 L430,410 Q300,460 170,410 Z"
  const fold = "M170,170 Q240,300 300,300 Q360,300 430,170 L430,250 Q300,380 170,250 Z"
  return shadow(170) + cloth(d, l, l.pattern) + cloth(fold, l, l.pattern, shade(l.body, -0.1)) + band("M170,396 Q300,446 430,396 L430,410 Q300,460 170,410 Z", l)
}

const DRAW: Record<Kind, (l: Look) => string> = { saree, kurta, lehenga, dupatta, dress, blouse, scarf, cardigan, coat }

export function drawing(l: Look): string {
  return DRAW[l.kind](l)
}
export function product(l: Look, label: string, bg = "#f6ebe4"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600" role="img" aria-label="${esc(label)}"><rect width="600" height="600" fill="${bg}"/>${drawing(l)}</svg>\n`
}
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** Phone screenshot of a live stream: product held up in frame, LIVE badge, viewers, comments, WhatsApp banner. 400×760. */
export function liveShot(l: Look, o: { handle: string; platform: string; live: string; viewers: string; whatsapp: string; tag: string; tag2: string; comments: [string, string][]; label: string }): string {
  const hearts = [[360, 640, "#ff4d6d"], [372, 600, "#ff8fab"], [354, 566, "#ff4d6d"], [374, 540, "#ffb3c1"]]
    .map(([x, y, c]) => `<path d="M${x},${+y + 6} l-9,-9 a6,6 0 0 1 9,-8 a6,6 0 0 1 9,8 z" fill="${c}" opacity=".9"/>`).join("")
  const comments = o.comments.map(([who, text], i) => {
    const y = 548 + i * 34
    return `<g><rect x="16" y="${y}" width="${Math.min(300, 60 + (who.length + text.length) * 7)}" height="26" rx="13" fill="#000" opacity=".35"/><text x="28" y="${y + 17.5}" font-size="12.5" fill="#fff"><tspan font-weight="700">${esc(who)}</tspan> ${esc(text)}</text></g>`
  }).join("")
  const platformColour = /youtube/i.test(o.platform) ? "#ff0000" : /facebook/i.test(o.platform) ? "#1877f2" : "#d62976"
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 760" width="400" height="760" role="img" aria-label="${esc(o.label)}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif">
<defs><linearGradient id="room" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a3d2b"/><stop offset=".55" stop-color="#8b5e3c"/><stop offset="1" stop-color="#3b271b"/></linearGradient>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset=".18" stop-color="#000" stop-opacity="0"/><stop offset=".62" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></linearGradient>
<clipPath id="screen"><rect x="8" y="8" width="384" height="744" rx="36"/></clipPath></defs>
<rect width="400" height="760" rx="44" fill="#111"/>
<g clip-path="url(#screen)">
<rect x="8" y="8" width="384" height="744" fill="url(#room)"/>
<rect x="40" y="70" width="320" height="300" rx="8" fill="#000" opacity=".12"/>
<g transform="translate(-10,110) scale(0.7)"><rect x="40" y="20" width="520" height="560" rx="18" fill="#f3e6d8" opacity=".95"/>${drawing(l)}</g>
<rect x="8" y="8" width="384" height="744" fill="url(#fade)"/>
<text x="200" y="30" font-size="12" fill="#fff" text-anchor="middle" opacity=".85">9:41</text>
<circle cx="36" cy="62" r="17" fill="${platformColour}"/><circle cx="36" cy="62" r="14" fill="#f3e6d8"/><text x="36" y="67" font-size="13" font-weight="800" fill="${platformColour}" text-anchor="middle">${esc(o.handle.replace(/^@/, "").slice(0, 1).toUpperCase())}</text>
<text x="60" y="58" font-size="13.5" font-weight="700" fill="#fff">${esc(o.handle)}</text>
<text x="60" y="75" font-size="11" fill="#fff" opacity=".85">${esc(o.platform)} · ${esc(o.live)}</text>
<rect x="268" y="48" width="44" height="22" rx="4" fill="#ff1744"/><text x="290" y="63.5" font-size="12" font-weight="800" fill="#fff" text-anchor="middle">LIVE</text>
<rect x="316" y="48" width="62" height="22" rx="4" fill="#000" opacity=".45"/>
<path d="M326,59 q7,-7 14,0 q-7,7 -14,0 z" fill="none" stroke="#fff" stroke-width="1.6"/><circle cx="333" cy="59" r="2.2" fill="#fff"/><text x="346" y="63.5" font-size="12" font-weight="700" fill="#fff">${esc(o.viewers)}</text>
<rect x="24" y="96" width="352" height="40" rx="10" fill="#25d366"/>
<circle cx="46" cy="116" r="10" fill="#fff"/><path d="M38,126 l2,-6 l5,4 z" fill="#fff"/><path d="M42,112 q1,5 7,8 l2,-2 l3,1.5 q-1,3 -4,2.5 q-8,-2 -10,-9 q0,-3 2.5,-3.5 l1.5,3 z" fill="#25d366"/>
<text x="64" y="121" font-size="12.5" font-weight="800" fill="#fff">${esc(o.whatsapp)}</text>
<rect x="24" y="478" width="${Math.min(352, 28 + Math.max(o.tag.length, o.tag2.length) * 7.1)}" height="50" rx="8" fill="#fff" opacity=".94"/>
<text x="38" y="499" font-size="13.5" font-weight="700" fill="#2b1d14">${esc(o.tag)}</text><text x="38" y="518" font-size="12.5" fill="#5c4a3d">${esc(o.tag2)}</text>
${comments}${hearts}
<rect x="16" y="700" width="300" height="38" rx="19" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="1.5"/><text x="34" y="724" font-size="13" fill="#fff" opacity=".7">Add a comment…</text>
<path d="M348,708 l-11,-11 a7.5,7.5 0 0 1 11,-10 a7.5,7.5 0 0 1 11,10 z" fill="none" stroke="#fff" stroke-width="2.2"/>
</g></svg>
`
}
