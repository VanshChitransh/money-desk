// Agents live — visual view of the multi-agent day. Vanilla SVG, no deps, offline.
// AgentsViz.mount(el) → { onEvent(uiEvent), reset(), destroy() }. Consumes the same UiEvents app.js gets from SSE /events
// (src/ui/contract.ts). "Thinking" windows and races are MEASURED from the "loop" / "race" UiEvents (day.ts forwards Mozaik
// loop start/end + EventLog CAS rejects). Until the first "loop" event arrives (older server) they are inferred from domain events.
;(function () {
  const NS = "http://www.w3.org/2000/svg"
  const PAGES = ["Orders", "Payments", "Matches", "Ledger", "Shipments", "Approvals", "EventLog"]
  // id → label, kind, short glyph. Gates sit ON the edge they protect. People = the active market's staff roster
  // (relabelled from day.started.market.staff by setRoster); checks are code, not people.
  const NODES = {
    cust: { label: "Customers", sub: "from the live", kind: "world", g: "C" },
    bank: { label: "Bank feed", sub: "world", kind: "world", g: "₿" },
    fact: { label: "Fact check", sub: "check · code", kind: "gate", g: "✓" },
    front: { label: "Front desk", sub: "front desk", kind: "agent", g: "F", role: "frontDesk" },
    stock: { label: "Stock", sub: "stock", kind: "agent", g: "S", role: "stock" },
    delivery: { label: "Delivery", sub: "delivery", kind: "agent", g: "D", role: "delivery" },
    care: { label: "Returns", sub: "returns & care", kind: "agent", g: "R", role: "care" },
    ship: { label: "Dispatch check", sub: "check · code", kind: "gate", g: "⛨" },
    nb: { label: "Notebook", sub: "shared state", kind: "hub", g: "" },
    pay: { label: "Payments", sub: "payments", kind: "agent", g: "P", role: "payments" },
    books: { label: "Accounts", sub: "accounts", kind: "agent", g: "A", role: "accounts" },
    owner: { label: "You", sub: "owner", kind: "human", g: "🙋" },
  }
  const N = (id) => NODES[id].label
  const CHECK_NODE = { factCheck: "fact", dispatchGate: "ship" }
  /** Relabel people + checks from the market roster (MarketView). */
  let ROSTER = []
  const ROLE_NODE = { frontDesk: "front", stock: "stock", delivery: "delivery", care: "care", payments: "pay", accounts: "books" }
  const nodeOfStaff = (id) => ROLE_NODE[ROSTER.find((x) => x.id === id)?.role] ?? ROLE_NODE[id]
  function setRoster(m) {
    ROSTER = m?.staff ?? []
    for (const n of Object.values(NODES)) {
      const s = n.role && m?.staff?.find((x) => x.role === n.role)
      if (s) { n.label = s.name; n.sub = s.roleLabel.toLowerCase(); n.g = s.initial || s.name[0] }
    }
    for (const c of m?.checks ?? []) if (CHECK_NODE[c.id]) NODES[CHECK_NODE[c.id]].label = c.label
  }
  const EDGES = [["cust", "fact"], ["fact", "front"], ["front", "nb"], ["front", "ship"], ["ship", "nb"], ["front", "stock"], ["front", "delivery"], ["front", "care"], ["front", "pay"], ["bank", "nb"], ["nb", "pay"], ["nb", "books"], ["pay", "owner"], ["nb", "owner"]]
  const LAYOUT = {
    wide: { w: 820, h: 420, nbW: 132, nbH: 150, p: { cust: [60, 95], fact: [160, 95], front: [270, 95], ship: [470, 45], stock: [110, 225], delivery: [225, 240], care: [320, 355], bank: [60, 355], nb: [430, 240], pay: [620, 110], books: [620, 345], owner: [760, 225] } },
    tall: { w: 400, h: 520, nbW: 116, nbH: 140, p: { cust: [45, 55], fact: [125, 55], front: [210, 55], ship: [340, 55], stock: [40, 175], delivery: [125, 150], care: [100, 300], bank: [45, 420], nb: [225, 290], pay: [345, 190], books: [345, 370], owner: [225, 455] } },
  }
  const COL = { msg: "var(--av-blue)", money: "var(--av-green)", rw: "var(--av-grey)", veto: "var(--av-red)", owner: "var(--av-amber)" }
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag)
    for (const k in attrs) n.setAttribute(k, attrs[k])
    if (parent) parent.appendChild(n)
    return n
  }
  const h = (html) => { const d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild }
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  const cut = (s, n = 60) => (s = String(s ?? ""), s.length > n ? s.slice(0, n - 1) + "…" : s)

  function mount(root) {
    root.classList.add("av")
    root.innerHTML = `
      <div class="av-stats">
        <div class="av-stat av-hero"><b data-s="loops">0</b><span>agents thinking now</span><i data-s="peak">peak 0</i></div>
        <div class="av-stat"><b data-s="epm">0</b><span>events / min</span></div>
        <div class="av-stat"><b data-s="matched">0</b><span>payments matched</span></div>
        <div class="av-stat av-red"><b data-s="vetoes">0</b><span>blocked by guards</span></div>
        <div class="av-stat av-amber"><b data-s="waiting">0</b><span>waiting for you</span></div>
        <div class="av-stat"><b data-s="races">0</b><span>races caught</span></div>
      </div>
      <div class="av-graph"><svg class="av-svg" role="img" aria-label="Agents and the shared notebook, with live traffic between them"></svg>
        <div class="av-legend"><span><i style="background:${COL.msg}"></i>message</span><span><i style="background:${COL.money}"></i>money</span><span><i style="background:${COL.rw}"></i>notebook read/write</span><span><i style="background:${COL.veto}"></i>blocked</span><span><i style="background:${COL.owner}"></i>needs owner</span></div>
        <div class="av-latest" aria-live="polite"></div>
        <div class="av-detail hidden"></div>
      </div>
      <div class="av-tl"><div class="av-tl-head"><span>Who is working, last 30 s</span><span class="av-tl-hint">overlapping bars = agents running at the same time</span></div><svg class="av-tl-svg"></svg></div>`
    const svg = root.querySelector(".av-svg"), tl = root.querySelector(".av-tl-svg")
    const detail = root.querySelector(".av-detail"), latest = root.querySelector(".av-latest")
    const stat = (k, v) => { const b = root.querySelector(`[data-s="${k}"]`); if (b.textContent !== String(v)) { b.textContent = v; b.parentElement.classList.remove("bump"); void b.offsetWidth; b.parentElement.classList.add("bump") } }

    let S, mode, pos, gEdges, gNodes, gParts, nodeEls, edgeEls, pageEls, raf = 0, openNode = null
    function fresh() {
      S = {
        chats: new Map(), // chatId → name
        loops: new Map(), // key → {node, label, start, end?, row}
        done: [], // finished loops for the timeline
        times: [], // event arrival times (events/min)
        hist: Object.fromEntries(Object.keys(NODES).map((k) => [k, []])),
        counts: Object.fromEntries(Object.keys(NODES).map((k) => [k, 0])),
        pages: Object.fromEntries(PAGES.map((p) => [p, 0])),
        heat: {}, parts: [], pulses: [], claimed: new Set(),
        matched: 0, vetoes: 0, races: 0, peak: 0, waiting: 0,
        measured: false, raceIds: new Set(), ts: 1, off: now(), // measured = saw a real "loop" event: inferred spans/races switch off
      }
    }

    // ───────── layout ─────────
    function layout() {
      const m = root.clientWidth < 600 ? "tall" : "wide"
      if (m === mode) return
      mode = m
      const L = LAYOUT[m]
      pos = L.p
      svg.setAttribute("viewBox", `0 0 ${L.w} ${L.h}`)
      svg.innerHTML = `<defs><filter id="av-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`
      gEdges = el("g", {}, svg); gNodes = el("g", {}, svg); gParts = el("g", {}, svg)
      edgeEls = {}
      for (const [a, b] of EDGES) {
        const [x1, y1] = pos[a], [x2, y2] = pos[b]
        const g = el("g", { class: "av-edge" }, gEdges)
        el("line", { x1, y1, x2, y2, class: "av-edge-base" }, g)
        edgeEls[key(a, b)] = el("line", { x1, y1, x2, y2, class: "av-edge-heat" }, g)
      }
      nodeEls = {}; pageEls = {}
      for (const [id, n] of Object.entries(NODES)) {
        const [x, y] = pos[id]
        const g = el("g", { class: `av-node av-${n.kind}`, transform: `translate(${x},${y})`, tabindex: 0, role: "button", "aria-label": `${n.label}: show recent actions` }, gNodes)
        g.dataset.id = id
        if (n.kind === "hub") {
          const w = L.nbW, hh = L.nbH
          el("rect", { x: -w / 2, y: -hh / 2, width: w, height: hh, rx: 12, class: "av-hub-box" }, g)
          el("text", { x: 0, y: -hh / 2 + 17, class: "av-hub-title" }, g).textContent = "Notebook"
          const rowH = (hh - 30) / PAGES.length
          PAGES.forEach((p, i) => {
            const ry = -hh / 2 + 25 + i * rowH
            const row = el("g", { class: "av-page" }, g)
            el("rect", { x: -w / 2 + 6, y: ry, width: w - 12, height: rowH - 2, rx: 4 }, row)
            el("text", { x: -w / 2 + 12, y: ry + rowH / 2 + 2, class: "av-page-name" }, row).textContent = p
            pageEls[p] = { row, n: el("text", { x: w / 2 - 12, y: ry + rowH / 2 + 2, class: "av-page-n" }, row) }
          })
        } else if (n.kind === "gate") {
          el("rect", { x: -13, y: -13, width: 26, height: 26, rx: 5, transform: "rotate(45)", class: "av-shape" }, g)
          el("text", { y: 1, class: "av-glyph" }, g).textContent = n.g
          el("text", { y: 32, class: "av-label" }, g).textContent = n.label
        } else {
          if (id === "front") for (const d of [8, 4]) el("circle", { cx: d, cy: -d, r: 22, class: "av-stack" }, g)
          el("circle", { r: 26, class: "av-ring" }, g)
          el("circle", { r: 22, class: "av-shape" }, g)
          el("text", { y: 1, class: "av-glyph" }, g).textContent = n.g
          el("text", { y: 40, class: "av-label" }, g).textContent = n.label
          el("text", { y: 52, class: "av-sub" }, g).textContent = n.sub
          if (id === "front") {
            const b = el("g", { class: "av-badge", transform: "translate(22,-24)" }, g)
            el("rect", { x: -2, y: -9, width: 62, height: 18, rx: 9 }, b)
            el("text", { x: 29, y: 1 }, b).textContent = "×0 chats"
          }
        }
        g.addEventListener("click", () => showDetail(id))
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showDetail(id) } })
        nodeEls[id] = g
      }
      for (const p of PAGES) pageEls[p].n.textContent = S.pages[p] || ""
      S.parts = []; S.pulses = []
    }
    const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`)
    const ro = new ResizeObserver(layout)

    // ───────── animation primitives ─────────
    const SPEED = 0.32 // viewBox px per ms
    function send(route, color, label, opts = {}) {
      if (!S.instant) for (let i = 0; i < route.length - 1; i++) S.heat[key(route[i], route[i + 1])] = Math.min(1, (S.heat[key(route[i], route[i + 1])] || 0) + 0.35)
      if (S.instant || reduced() || !pos) return arrive(route, color, label, opts)
      if (S.parts.length > 80) S.parts.shift().g.remove()
      const g = el("g", { class: "av-part" }, gParts)
      for (const r of [3, 4.5]) el("circle", { r, fill: color, opacity: r === 3 ? 0.35 : 1, class: r === 3 ? "trail" : "" }, g)
      g.firstChild.setAttribute("filter", "url(#av-glow)")
      if (label) { const t = el("text", { y: -9, class: "av-part-label" }, g); t.textContent = label; t.style.fill = color }
      S.parts.push({ g, route, seg: 0, t: 0, color, label, opts, born: performance.now() })
    }
    function arrive(route, color, label, opts) {
      const end = route[route.length - 1]
      if (opts.veto) pulse(end, "var(--av-red)", "BLOCKED")
      else if (opts.pass) pulse(opts.pass, "var(--av-green)", "OK", true)
      if (opts.page) touchPage(opts.page)
      if (!opts.veto) flash(end, color)
    }
    function pulse(id, color, text, small) {
      if (!pos || S.instant) return
      const [x, y0] = pos[id], y = id === "nb" ? y0 - LAYOUT[mode].nbH / 2 - 14 : y0 // above the Notebook box, not over its rows
      const g = el("g", { transform: `translate(${x},${y})`, class: "av-pulse" + (small ? " small" : "") }, gParts)
      el("circle", { r: 16, stroke: color }, g)
      const t = el("text", { y: -22 }, g); t.textContent = text; t.style.fill = color
      setTimeout(() => g.remove(), reduced() ? 2400 : 1600)
    }
    function flash(id, color) {
      const n = nodeEls?.[id]; if (!n) return
      n.style.setProperty("--flash", color)
      n.classList.remove("flash"); void n.getBBox(); n.classList.add("flash")
    }
    function touchPage(p) {
      S.pages[p]++
      const pe = pageEls?.[p]; if (!pe) return
      pe.n.textContent = S.pages[p]
      pe.row.classList.remove("hot"); void pe.row.getBBox(); pe.row.classList.add("hot")
    }

    // ───────── loops (inferred thinking windows) ─────────
    const now = () => performance.now()
    // Measured loops keep the day's virtual time (vs/ve, from e.t) and map it to the page clock when drawn, so a
    // late-opened tab replaying history draws them where they really were, not all piled at "now".
    const real = (v) => S.off + v * S.ts
    function startLoop(k, node, label, vt) {
      const l = S.loops.get(k)
      if (l) { l.label = label || l.label; return }
      const rows = new Set([...S.loops.values()].filter((x) => x.node === node).map((x) => x.row))
      let row = 0; while (rows.has(row)) row++
      S.loops.set(k, vt == null ? { node, label, start: now(), row }
        : { node, label, row, vs: vt, get start() { return real(this.vs) }, get end() { return this.ve == null ? undefined : real(this.ve) } })
      S.peak = Math.max(S.peak, S.loops.size)
    }
    function endLoop(k, vt) {
      const l = S.loops.get(k); if (!l) return
      S.loops.delete(k)
      if (l.vs != null) l.ve = vt ?? (now() - S.off) / S.ts
      else l.end = now()
      if (l.end - l.start > 1) S.done.push(l) // inferred catch-up replays open+close in the same tick: nothing to draw
      if (S.done.length > 300) S.done.splice(0, 100)
    }
    // Inferred fallback (only before any measured "loop" event): trigger → response domain events.
    const iStart = (k, node, label) => { if (!S.measured) startLoop(k, node, label) }
    const iEnd = (k) => { if (!S.measured) endLoop(k) }
    // brief loops (Books, Screenshot reader when its end event is missing): auto-close.
    const blip = (k, node, label, ms = 900) => { if (S.instant || S.measured) return; startLoop(k, node, label); setTimeout(() => endLoop(k), ms) }
    const ROLE = { concierge: "front", matcher: "pay", books: "books", screenshot: "pay", stock: "stock", delivery: "delivery", care: "care" }
    function onLoop(e) {
      const node = ROLE[e.role]; if (!node) return
      if (!S.measured) { // switch from inferred to measured: drop the guesses
        S.measured = true; S.races = S.raceIds.size; S.peak = 0
        for (const k of [...S.loops.keys()]) if (!k.startsWith("L:")) S.loops.delete(k)
      }
      const k = "L:" + e.loopId
      if (e.phase === "end") return endLoop(k, e.t)
      startLoop(k, node, e.role === "concierge" ? `${N("front")} · ${name(e.chatId)}` : `${N(node)}${e.chatId ? ` · ${name(e.chatId)}` : ""}`, e.t)
    }

    // ───────── events → plain language + motion ─────────
    const name = (chatId) => S.chats.get(chatId) || String(chatId ?? "").replace(/^chat-/, "")
    function log(node, text, tech) {
      S.counts[node]++
      S.hist[node].unshift({ text, tech, t: now() })
      S.hist[node].length = Math.min(S.hist[node].length, 5)
      latest.innerHTML = `<span class="av-dot" style="background:var(--av-${node === "owner" ? "amber" : "blue"})"></span>${esc(text)}`
      latest.title = tech || ""
      if (openNode === node) showDetail(node, true)
    }
    // opt.instant: apply state without motion (catch-up replay of history, e.g. a late-opened tab).
    function onEvent(e, opt) {
      S.instant = !!opt?.instant
      try { handle(e) } finally { S.instant = false }
    }
    function handle(e) {
      if (!e) return
      if (typeof e.t === "number") S.off = now() - e.t * S.ts // day clock → page clock (virtual ms × timeScale = real ms)
      if (e.kind === "tick") return
      if (e.kind === "day.started") { setRoster(e.market); reset(); S.ts = Number(e.timeScale) || 1; S.off = now(); for (const c of e.chats || []) S.chats.set(c.chatId, c.name); return }
      if (e.kind === "speed") { S.ts = Number(e.timeScale) || S.ts; return }
      if (e.kind === "guest.created") { S.chats.set(e.chatId, e.name); return }
      if (e.kind === "lane") return onLane(e)
      if (e.kind === "state") { S.waiting = (e.approvals || []).length; return }
      if (e.kind === "loop") return onLoop(e)
      if (e.kind === "race") { // measured: one per payment, like out/report.md
        const id = e.paymentId || `${e.action}#${S.raceIds.size}`
        if (!S.raceIds.has(id)) { S.raceIds.add(id); race() }
        return
      }
      if (e.kind !== "domain") return
      S.times.push(now())
      const p = e.payload || {}, who = name(p.chatId), tech = `${e.type} · ${e.actor}${p.orderId ? " · " + p.orderId : ""}${p.paymentId ? " · " + p.paymentId : ""}`
      const amt = (m) => m?.display || ""
      touchPage("EventLog")
      switch (e.type) {
        case "staff.request": {
          const n = ROLE_NODE[p.toRole]; if (!n || n === "front") break
          send(["front", n], COL.msg, "asks")
          iStart(n + ":" + p.chatId, n, `${N(n)} · ${who}`)
          log(n, `${N("front")} asked ${N(n)} about ${who}'s question`, tech); break
        }
        case "staff.answer": {
          const n = nodeOfStaff(p.staffId); if (!n || n === "front") break
          send([n, "front"], COL.msg, "answer")
          iEnd(n + ":" + p.chatId)
          log(n, `${N(n)} answered for ${who}: “${cut(p.answer, 50)}”`, tech); break
        }
        case "staff.task": {
          const n = nodeOfStaff(p.staffId)
          if (n && (p.status === "blocked" || (p.status === "handoff" && (!p.toStaffId || p.toStaffId === "owner")))) {
            send(n === "pay" ? ["pay", "owner"] : n === "front" ? ["front", "nb", "owner"] : [n, "front", "nb", "owner"], COL.owner, "needs you")
            log("owner", `${N(n)} handed ${who}'s chat to you: ${cut(p.summary || p.task, 70)}`, tech)
          }
          break
        }
        case "chat.message":
          send(["cust", "fact", "front"], COL.msg, who)
          iStart("front:" + p.chatId, "front", `${N("front")} · ${who}`)
          log("cust", `${who} wrote: “${cut(p.text, 50)}”`, tech); break
        case "refund.requested":
          send(["cust", "fact", "front"], COL.msg, "refund")
          iStart("front:" + p.chatId, "front", `${N("front")} · ${who}`)
          log("cust", `${who} asked for a refund on ${p.orderId}`, tech); break
        case "chat.reply":
          send(["front", "fact", "cust"], COL.msg, who, { pass: "fact" })
          iEnd("front:" + p.chatId)
          log("front", `${N("front")} replied to ${who}: “${cut(p.text, 50)}”`, tech)
          log("fact", `Checked ${N("front")}'s reply to ${who}: facts match the notebook`, tech); break
        case "guard.vetoed": {
          const gate = p.guard === "ship_gate" ? "ship" : "fact"
          send(gate === "ship" ? ["front", "ship"] : ["front", "fact"], COL.veto, "✕", { veto: true })
          S.vetoes++
          if (/refund/i.test(p.reason) && !S.measured) race()
          log(gate, gate === "ship" ? `Stopped shipping ${p.orderId || who}: ${cut(p.reason, 70)}` : `Blocked ${N("front")}'s reply to ${who}: ${cut(p.reason, 70)}`, tech); break
        }
        case "order.created":
          send(["front", "nb"], COL.rw, p.orderId, { page: "Orders" })
          log("front", `Opened order ${p.orderId} for ${who} · ${amt(p.due)}`, tech); break
        case "screenshot.sent":
          send(["cust", "pay"], COL.msg, "screenshot")
          iStart("pay:" + p.chatId, "pay", `Reading ${who}'s screenshot`)
          log("cust", `${who} sent a payment screenshot`, tech); break
        case "screenshot.read":
          send(["pay", "nb"], COL.rw, p.claim ? amt(p.claim.amount) : "unreadable")
          iEnd("pay:" + p.chatId)
          log("pay", p.claim ? `Read ${who}'s screenshot: ${amt(p.claim.amount)}, code ${p.claim.ref}` : `Couldn't read ${who}'s screenshot`, tech); break
        case "claim.unverified":
          send(["pay", "owner"], COL.owner, "check?")
          log("pay", `${who}'s screenshot has no matching bank payment: flagged for you`, tech); break
        case "payment.received":
          send(["bank", "nb", "pay"], COL.money, amt(p.amount), { page: "Payments" })
          iStart("pay:" + p.paymentId, "pay", `Matching ${p.paymentId}`)
          log("bank", `${amt(p.amount)} arrived from ${p.payerName}${p.ref ? ` (code “${p.ref}”)` : ""}`, tech); break
        case "match.made":
          if (p.rule === "human") {
            send(["owner", "nb"], COL.owner, "approved", { page: "Matches" })
            log("owner", `You matched ${p.paymentId} to ${p.orderId}`, tech)
          } else {
            send(["pay", "nb"], COL.money, p.orderId, { page: "Matches" })
            log("pay", `Matched ${p.paymentId} → ${p.orderId} (by ${p.rule})`, tech)
          }
          iEnd("pay:" + p.paymentId)
          S.matched++; S.claimed.add(p.paymentId)
          blip("books:" + p.paymentId, "books", "Booking payment")
          setTimeout(() => touchPage("Ledger"), reduced() ? 0 : 500); break
        case "match.needs_human":
          if (S.claimed.has(p.paymentId) && !S.measured) race(); S.claimed.add(p.paymentId)
          send(["pay", "owner"], COL.owner, "needs you", { page: "Approvals" })
          iEnd("pay:" + p.paymentId)
          log("pay", `Not sure where ${p.paymentId} belongs: asked you`, tech); break
        case "amount.mismatch":
          send(["pay", "nb"], COL.owner, "short")
          log("pay", `${p.orderId} got ${amt(p.paid)} of ${amt(p.due)}`, tech); break
        case "order.paid":
          send(["nb", "front"], COL.rw, "paid ✓")
          iStart("front:" + p.chatId, "front", `${N("front")} · ${who}`)
          log("books", `${p.orderId} is fully paid`, tech); break
        case "order.shipped":
          send(["front", "ship", "nb"], COL.money, "ship", { pass: "ship", page: "Shipments" })
          blip("books:" + p.orderId, "books", "Booking sale + tax")
          setTimeout(() => touchPage("Ledger"), reduced() ? 0 : 700)
          log("ship", `Let ${p.orderId} ship: paid in full, no refund pending`, tech); break
        case "day.closed":
          send(["nb", "books"], COL.rw, "close")
          blip("books:close", "books", "Closing the day", 2500)
          log("books", "Shop closed: reconciling every payment", tech); break
      }
    }
    // "Race caught" = two agents went for the same thing and the Notebook's version check let only one win:
    // a second claim on an already-claimed payment, or a refund that beat the shipment (same rule family as out/report.md).
    function race() { S.races++; if (!S.instant) setTimeout(() => pulse("nb", "var(--av-amber)", "RACE CAUGHT"), reduced() ? 0 : 600) }
    function onLane(e) {
      const a = String(e.agent || "")
      const tool = /^tool (\w+)/.exec(e.text)?.[1] // only tool lines: other lane lines repeat domain events
      if (/^Concierge /.test(a) && tool) {
        const chat = "chat-" + a.slice(10)
        iStart("front:" + chat, "front", `${N("front")} · ${name(chat)}`)
        if (tool === "quote") send(["front", "nb"], COL.rw, "price")
      } else if (/^Owner/.test(a) && !/waiting/i.test(e.text)) {
        log("owner", e.text.replace(/^A-\d+ /, ""), `lane · ${a}`)
      }
    }

    // ───────── detail panel ─────────
    function showDetail(id, refresh) {
      if (!refresh && openNode === id) { openNode = null; detail.classList.add("hidden"); return }
      openNode = id
      const n = NODES[id], H = S.hist[id]
      const live = [...S.loops.values()].filter((l) => l.node === id).length
      const extra = id === "nb" ? `<div class="av-d-pages">${PAGES.map((p) => `<span>${p} <b>${S.pages[p]}</b></span>`).join("")}</div>` : ""
      detail.innerHTML = `<div class="av-d-head"><b>${esc(n.label)}</b><span>${esc(n.sub)}</span><button class="av-d-x" aria-label="Close">✕</button></div>
        <div class="av-d-counts"><span><b>${S.counts[id]}</b> actions</span><span><b>${live}</b> running now</span>${id === "front" ? `<span><b>${S.chats.size}</b> chats</span>` : ""}</div>${extra}
        <ol>${H.length ? H.map((x) => `<li title="${esc(x.tech)}">${esc(x.text)}</li>`).join("") : `<li class="av-empty">Nothing yet.</li>`}</ol>`
      detail.querySelector(".av-d-x").onclick = () => { openNode = null; detail.classList.add("hidden") }
      detail.classList.remove("hidden")
      Object.entries(nodeEls).forEach(([k, g]) => g.classList.toggle("sel", k === id))
    }

    // ───────── frame ─────────
    let last = now(), lastSlow = 0
    function frame() {
      raf = requestAnimationFrame(frame)
      const t = now(), dt = Math.min(64, t - last); last = t
      // particles
      for (let i = S.parts.length - 1; i >= 0; i--) {
        const p = S.parts[i], a = pos[p.route[p.seg]], b = pos[p.route[p.seg + 1]]
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
        p.t += (dt * SPEED) / len
        if (p.t >= 1) {
          if (p.opts.pass === p.route[p.seg + 1]) pulse(p.opts.pass, "var(--av-green)", "OK", true)
          p.seg++; p.t = 0
          if (p.seg >= p.route.length - 1) { arrive(p.route, p.color, p.label, { ...p.opts, pass: undefined }); p.g.remove(); S.parts.splice(i, 1); continue }
        }
        const A = pos[p.route[p.seg]], B = pos[p.route[p.seg + 1]], e = p.t
        const x = A[0] + (B[0] - A[0]) * e, y = A[1] + (B[1] - A[1]) * e
        p.g.setAttribute("transform", `translate(${x.toFixed(1)},${y.toFixed(1)})`)
        const tx = -(B[0] - A[0]) / len * 7, ty = -(B[1] - A[1]) / len * 7
        p.g.firstChild.setAttribute("cx", tx.toFixed(1)); p.g.firstChild.setAttribute("cy", ty.toFixed(1))
      }
      // edge heat decays
      for (const k in edgeEls) {
        const hv = (S.heat[k] = Math.max(0, (S.heat[k] || 0) - dt / 4000))
        edgeEls[k].style.strokeWidth = (hv * 5).toFixed(2)
        edgeEls[k].style.opacity = Math.min(1, hv * 1.4).toFixed(2)
      }
      if (t - lastSlow < 150) return
      lastSlow = t
      // node states
      for (const [k, l] of S.loops) if (t - l.start > 120000) endLoop(k) // a loop that never answered: stop counting it
      const busy = {}
      for (const l of S.loops.values()) busy[l.node] = (busy[l.node] || 0) + 1
      for (const [id, g] of Object.entries(nodeEls)) g.classList.toggle("thinking", !!busy[id])
      const waiting = window.needCount?.() ?? S.waiting
      nodeEls.owner?.classList.toggle("waiting", waiting > 0)
      const badge = nodeEls.front?.querySelector(".av-badge text")
      if (badge) badge.textContent = `×${S.chats.size || 0} chats`
      while (S.times.length && t - S.times[0] > 60000) S.times.shift()
      const span = Math.max(10000, Math.min(60000, t - (S.times[0] ?? t)))
      stat("loops", S.loops.size); stat("epm", Math.round((S.times.length * 60000) / span)); stat("matched", S.matched)
      stat("vetoes", S.vetoes); stat("waiting", waiting); stat("races", S.races)
      root.querySelector('[data-s="peak"]').textContent = `peak ${S.peak} at once`
      drawTimeline(t)
    }

    // ───────── concurrency timeline ─────────
    // One lane per agent kind. Parallel loops of one kind (front desk's chats) stack into sub-rows; beyond MAXR they fold into
    // the last row and the right margin shows "+N". Live bars end at the "now" line, never past it.
    const LANES = ["front", "stock", "delivery", "care", "pay", "books"]
    const WIN = 30000, MAXR = 3
    function drawTimeline(t) {
      const W = Math.max(280, tl.clientWidth || 600), labelW = 84, padR = 30, rowH = 12, gap = 2, laneGap = 8
      const plotW = W - labelW - padR, X = (ms) => labelW + Math.max(0, Math.min(1, 1 - (t - ms) / WIN)) * plotW
      const all = [...S.done.filter((l) => t - l.end < WIN), ...S.loops.values()]
      let y = 2, out = ""
      for (const id of LANES) {
        const label = N(id)
        const mine = all.filter((l) => l.node === id)
        const rows = Math.min(MAXR, Math.max(1, ...mine.map((l) => l.row + 1)))
        const hgt = rows * rowH + (rows - 1) * gap, cy = y + hgt / 2
        const live = mine.filter((l) => !l.end).length, folded = mine.filter((l) => l.row >= MAXR && !l.end).length
        out += `<text x="${labelW - 8}" y="${cy + 3.5}" text-anchor="end" class="av-tl-name">${label}${live ? ` <tspan class="av-tl-live">${live}</tspan>` : ""}</text>`
        out += `<rect x="${labelW}" y="${y}" width="${plotW}" height="${hgt}" rx="3" class="av-tl-track"/>`
        for (const l of mine) {
          const x1 = X(l.start), x2 = X(l.end ?? t), r = Math.min(l.row, MAXR - 1)
          out += `<rect x="${x1.toFixed(1)}" y="${y + r * (rowH + gap)}" width="${Math.max(3, x2 - x1).toFixed(1)}" height="${rowH}" rx="3" class="av-tl-bar av-tl-${id}${l.end ? "" : " live"}"><title>${esc(l.label)}</title></rect>`
        }
        if (folded) out += `<text x="${W}" y="${cy + 3.5}" text-anchor="end" class="av-tl-axis">+${folded}</text>`
        y += hgt + laneGap
      }
      const nowX = labelW + plotW, gy = y - laneGap
      for (const sec of [10, 20]) { const gx = X(t - sec * 1000); out += `<line x1="${gx}" x2="${gx}" y1="0" y2="${gy}" class="av-tl-grid"/><text x="${gx}" y="${y + 6}" text-anchor="middle" class="av-tl-axis">−${sec} s</text>` }
      out += `<line x1="${nowX}" x2="${nowX}" y1="0" y2="${gy}" class="av-tl-now"/><text x="${nowX}" y="${y + 6}" text-anchor="middle" class="av-tl-axis">now</text><text x="${labelW}" y="${y + 6}" class="av-tl-axis">−30 s</text>`
      tl.setAttribute("viewBox", `0 0 ${W} ${y + 10}`)
      tl.setAttribute("height", y + 10)
      tl.innerHTML = out
    }

    function reset() {
      for (const p of S?.parts || []) p.g.remove()
      fresh()
      mode = null; layout()
      detail.classList.add("hidden"); openNode = null
      latest.textContent = "Waiting for the sale day to start…"
    }
    fresh(); reset()
    ro.observe(root)
    raf = requestAnimationFrame(frame)
    return {
      onEvent,
      reset,
      destroy() { cancelAnimationFrame(raf); ro.disconnect(); root.innerHTML = ""; root.classList.remove("av") },
    }
  }
  window.AgentsViz = { mount }
})()
