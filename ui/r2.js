// Round 2 UI (W3): demo intro, per-chat Team panel, Team roster. Loaded AFTER app.js; uses its globals
// (S, $, esc, avatar, clk, hhmm, nameOfChat, post, render, speed, productOf, isGuest).
// Staff activity comes from `staff.*` domain events (W0 contract). Until a day emits them, it is DERIVED from the
// Round-1 domain events below (marked "mock") so the panel works on the old engine too.
"use strict"
window.R2 = (() => {
  // Roster + checks: day.started.market (MarketView, W0) once a day runs; before that GET /api/market?id= (intro, roster).
  const fetched = {} // market id → { staff, checks, shop }
  const load = (id) => fetched[id] ? Promise.resolve(fetched[id]) : fetch(`/api/market?id=${id}`).then((r) => r.json()).then((m) => (m.staff ? (fetched[id] = m) : null)).catch(() => null)
  const OWNER = { id: "owner", name: "You", initial: "🙋", color: "#8a5300", roleLabel: "Owner", job: "Decides anything uncertain" }
  const MARKETS = { in: "India", rs: "Serbia" }
  const STATUS = { working: "working…", done: "done", waiting: "waiting", blocked: "blocked" }

  let market = "in"
  try { market = localStorage.getItem("md-market") ?? "in" } catch {}
  if (!MARKETS[market]) market = "in"
  let chats = new Map() // chatId → { tasks: Map staffId → {status,text,t}, flow: [{t, ids[], text}], source, handoff }
  let real = false // a staff.* event arrived this day → stop deriving
  let tab = "team" // panel view: team | net

  const view = () => S.info?.market ?? fetched[market] ?? { staff: [], checks: [] }
  const staff = () => view().staff
  const checks = () => view().checks
  const isCheck = (id) => checks().some((c) => c.id === id)
  /** key = staff id ("priya") or role ("frontDesk"), a check id, or "owner". */
  const member = (key) => key === "owner" ? OWNER
    : staff().find((m) => m.id === key || m.role === key)
    ?? (isCheck(key) ? { id: key, name: checks().find((c) => c.id === key).label, roleLabel: "check" } : { id: key, name: key, roleLabel: "" })
  const front = () => staff().find((m) => m.role === "frontDesk")?.name ?? "Front desk"
  const of = (chatId) => { if (!chats.has(chatId)) chats.set(chatId, { tasks: new Map(), flow: [], runs: [], source: null, handoff: false }); return chats.get(chatId) }

  /** One staff step in a chat: updates the member's card and appends to the handoff timeline. */
  function task(chatId, id, status, text, t) {
    if (!chatId) return
    const c = of(chatId), m = member(id)
    c.tasks.set(m.id, { status, text, t })
    const last = c.flow.at(-1)
    // Parallel work (same instant ±1.5 s, different people) shares one timeline step: "Arjun · Ravi".
    const fd = member("frontDesk").id
    if (last && !last.ids.includes(m.id) && m.id !== fd && !last.ids.includes(fd) && t - last.t < 1500 && last.status !== "blocked") { last.ids.push(m.id); last.text += ` · ${text}` }
    else if (!(last && last.ids.length === 1 && last.ids[0] === m.id && last.status === status)) c.flow.push({ t, ids: [m.id], text, status })
    else last.text = text
    if (m.id === "owner") {
      // "Handed to a person" marker in the thread, once per handoff (whichever event hands it over first).
      if (status !== "done" && !c.handoff) push(chatId, { kind: "handoff", t })
      c.handoff = status !== "done"
    }
  }

  // ───── derive staff work from Round-1 domain events (mock until W0's staff.* events) ─────
  const STOCK_RX = /stock|colou?r|size|available|ima li|boj|veli[čc]/i
  const DELIV_RX = /deliver|cod|cash on|pincode|ship|days|dostav|pouze|po[šs]tar|return|vrać/i
  function derive(e) {
    const p = e.payload, t = e.t, chatId = p?.chatId ?? (p?.orderId && S.orderChat.get(p.orderId))
    switch (e.type) {
      case "chat.message":
        task(chatId, "frontDesk", "working", "reading the customer's message", t)
        if (p.photo) { const pr = productOf(p.photo); task(chatId, "stock", "done", `checked stock: ${pr?.name ?? "the item in the photo"} — in stock`, t + 1) }
        else if (STOCK_RX.test(p.text)) task(chatId, "stock", "working", "checking stock and colours", t + 1)
        if (DELIV_RX.test(p.text ?? "")) task(chatId, "delivery", "done", "delivery time and cash-on-delivery checked", t + 2)
        return
      case "chat.reply": {
        const st = of(chatId).tasks.get(member("stock").id)
        if (st?.status === "working") task(chatId, "stock", "done", "stock confirmed", t - 1)
        return task(chatId, "frontDesk", "done", "replied to the customer", t)
      }
      case "order.created": return task(chatId, "frontDesk", "done", `took order ${p.orderId} · ${p.due?.display ?? ""}`, t)
      case "screenshot.sent": return task(chatId, "payments", "working", "checking the payment screenshot against the bank", t)
      case "payment.received": { const c = S.orderChat.get(String(p.ref).toUpperCase()); return c && task(c, "payments", "working", `${p.amount.display} arrived · checking it`, t) }
      case "match.made": return task(chatId, "payments", "done", `payment matched to ${p.orderId}`, t)
      case "amount.mismatch": return task(chatId, "payments", "waiting", `${p.paid.display} of ${p.due.display} paid · waiting for the rest`, t)
      case "claim.unverified": return task(chatId, "payments", "blocked", "screenshot payment not found in the bank yet — passed to you", t)
      case "match.needs_human":
        for (const c of p.candidates ?? []) { const id = S.orderChat.get(c.orderId); task(id, "payments", "waiting", "can't prove whose transfer it is — asked you", t); task(id, "owner", "waiting", "decide in Approvals", t + 1) }
        return
      case "order.paid": return task(chatId, "payments", "done", `${p.orderId} fully paid`, t)
      case "order.shipped": return task(chatId, "delivery", "done", `parcel for ${p.orderId} sent`, t + 1)
      case "refund.requested": return task(chatId, "delivery", "waiting", "refund asked · dispatch paused", t)
    }
  }
  const first = (n) => String(n ?? "?").split(" ")[0]

  // ───── cascade: one outside event (customer, bank, you) → which agents woke and what each did ─────
  const trig = (chatId, t, icon, label, text) => chatId && of(chatId).runs.push({ t, icon, label, text, steps: [], woke: new Set() })
  function addStep(chatId, t, who, kind, text, extra = {}) {
    if (!chatId) return
    const c = of(chatId)
    if (!c.runs.length) trig(chatId, t, "⚙️", "Background work", "")
    const r = c.runs.at(-1)
    // Parallel asks: another ask in this run within 100 ms (a wake-up step can sit between them).
    r.steps.push({ t, who, kind, text, ...extra, par: kind === "ask" && r.steps.some((x) => x.kind === "ask" && t - x.t < 100) })
    if (staff().some((m) => m.id === who)) r.woke.add(who)
  }
  const chatOf = (p) => p?.chatId ?? (p?.orderId && S.orderChat.get(p.orderId))
  function cascade(e) {
    const p = e.payload, t = e.t, id = chatOf(p), fd = member("frontDesk").id
    switch (e.type) {
      case "chat.message": {
        const q = `${p.photo || p.attachment ? "📷 " : ""}“${p.text}”`, r = of(p.chatId).runs.at(-1)
        return r && t - r.t < 500 ? addStep(p.chatId, t, "cust", "msg", `also wrote ${q}`) : trig(p.chatId, t, "💬", "Customer message", q)
      }
      case "screenshot.sent": return trig(p.chatId, t, "🧾", "Payment screenshot sent", `shows ${p.image?.amount?.display ?? "?"} · ref ${p.image?.ref ?? "?"}`)
      case "payment.received": return trig(S.orderChat.get(String(p.ref).toUpperCase()), t, "🏦", "Money arrived in the bank", `${p.amount.display} from ${p.payerName}${p.ref ? ` · ref ${p.ref}` : ""}`)
      case "owner.decided": for (const c of p.chatIds ?? []) trig(c, t, "🙋", "You decided", p.orderId ? `the payment belongs to ${p.orderId}` : "not this order's money"); return
      case "refund.requested": return addStep(id, t, "cust", "msg", "asked for a refund")
      case "staff.task": {
        if (p.status === "started") return p.task !== "Asking the team" && !of(p.chatId).runs.at(-1)?.woke.has(p.staffId) && addStep(p.chatId, t, p.staffId, "wake", p.task)
        if (p.status === "done") return p.task !== "Answered the front desk" && p.summary !== "Done for now" && addStep(p.chatId, t, p.staffId, "did", p.summary || p.task)
        return addStep(p.chatId, t, p.staffId, p.status === "blocked" ? "block" : "did", p.summary || p.task)
      }
      case "staff.request": return addStep(p.chatId, t, p.fromStaffId, "ask", "", { to: member(p.toRole).id })
      case "staff.answer": return addStep(p.chatId, t, p.staffId, "answer", p.answer, { to: fd })
      case "order.created": return addStep(id, t, fd, "did", `created order ${p.orderId} · ${p.due?.display ?? ""}`)
      case "chat.reply": return addStep(id, t, fd, "reply", p.text)
      case "guard.vetoed": return p.guard === "ship_gate" ? addStep(id, t, "dispatchGate", "block", /refund/i.test(p.reason) ? "held the parcel: a refund was asked" : "held the parcel: payment not confirmed")
        : addStep(id, t, "factCheck", "block", "stopped a reply with a wrong amount · the customer never saw it")
      case "order.shipped": return addStep(id, t, "dispatchGate", "ok", "paid in full → parcel cleared to ship")
      case "amount.mismatch": return addStep(id, t, member("payments").id, "did", `${p.paid?.display ?? "?"} of ${p.due?.display ?? "?"} paid · waiting for the rest`)
      case "claim.unverified": return addStep(id, t, member("payments").id, "block", "payment not found in the bank → passed to you")
      case "match.needs_human": for (const c of p.candidates ?? []) addStep(S.orderChat.get(c.orderId), t, member("payments").id, "block", "can't prove whose transfer it is → asked you in Approvals"); return
    }
  }

  /** Every SSE event (after app.js apply). */
  function onEvent(e) {
    if (e.kind === "day.started") { chats = new Map(); real = false; if (e.market?.id) setMarket(e.market.id); return }
    if (e.kind === "owner.msg" || e.kind === "owner.handled") trig(e.chatId, e.t, "🙋", e.kind === "owner.msg" ? "You replied" : "You marked it handled", e.text ? `“${e.text}”` : "")
    if (e.kind === "owner.msg" || e.kind === "owner.handled") return void (of(e.chatId).handoff && task(e.chatId, "owner", "done", e.kind === "owner.msg" ? "you replied to the customer" : "you marked it handled", e.t))
    if (e.kind !== "domain") return
    const p = e.payload
    cascade(e)
    // Checks (code, not people) always show what they did in this chat, with or without staff.* events.
    if (e.type === "guard.vetoed") {
      const id = p.chatId ?? S.orderChat.get(p.orderId)
      if (p.guard === "ship_gate") task(id, "dispatchGate", "blocked", /refund/i.test(p.reason) ? "held the parcel: a refund was asked" : "held the parcel: payment not confirmed yet", e.t)
      else task(id, "factCheck", "blocked", "stopped a reply with a wrong amount (customer never saw it)", e.t)
    }
    if (e.type === "order.shipped") task(p.chatId, "dispatchGate", "done", "paid in full · cleared to ship", e.t)
    if (e.type === "chat.opened") { of(p.chatId).source = p; return }
    if (e.type === "staff.task") {
      real = true
      // status started|done|blocked|handoff (W0). blocked/handoff to nobody = the chat is handed to a person (owner).
      const st = { started: "working", done: "done", blocked: "blocked", handoff: "done" }[p.status] ?? "working"
      task(p.chatId, p.staffId, st, p.summary || p.task, e.t)
      if (p.status === "handoff" && p.toStaffId) task(p.chatId, p.toStaffId, "working", `took over from ${member(p.staffId).name}`, e.t + 1)
      if (p.status === "blocked" || (p.status === "handoff" && (!p.toStaffId || p.toStaffId === "owner"))) {
        task(p.chatId, "owner", "waiting", p.summary || "a customer needs a person", e.t + 2)
        of(p.chatId).handoffRole = p.role
      }
      return
    }
    // The request text is an internal prompt ("Customer asks: … Topic: cod."): show a plain line instead.
    if (e.type === "staff.request") { real = true; return task(p.chatId, p.toRole, "working", `${member(p.fromStaffId).name} asked for help with the customer's question`, e.t) }
    if (e.type === "staff.answer") { real = true; return task(p.chatId, p.staffId, "done", p.answer, e.t) }
    if (e.type === "owner.decided") for (const id of p.chatIds ?? []) task(id, "owner", "done", "you decided", e.t)
    // I1: a chat flagged only as a look-alike candidate for an unclear transfer stops needing you once its own money ships it.
    if (e.type === "order.shipped" && of(p.chatId).handoff && of(p.chatId).handoffRole !== "care") task(p.chatId, "owner", "done", "order completed: paid and shipped, nothing to decide", e.t)
    if (e.type === "claim.unverified") task(p.chatId, "owner", "waiting", "check this payment", e.t + 2)
    if (!real) derive(e)
  }

  // ───── per-chat facts for app.js ─────
  const sourceOf = (chatId) => of(chatId).source
  const handedOff = (chatId) => of(chatId).handoff
  /** "answered with Arjun · Ravi": helpers active in this chat in the 8 s before a front-desk reply. */
  function helpers(chatId, t) {
    const c = chats.get(chatId)
    if (!c) return []
    const ids = new Set()
    const fd = member("frontDesk").id
    for (const f of c.flow) if (f.t <= t && t - f.t < 8000) for (const id of f.ids) if (id !== fd && id !== "owner" && !isCheck(id) && staff().some((m) => m.id === id)) ids.add(id)
    return [...ids].map((id) => member(id).name)
  }
  const CHANNEL = { instagram_live: "Instagram Live", facebook_live: "Facebook Live", youtube_live: "YouTube Live", whatsapp: "WhatsApp" }
  const sourceLine = (src) => !src ? "" : [`from ${CHANNEL[src.channel] ?? src.channel}`, src.liveTitle].filter(Boolean).join(" · ")

  // ───── panel ─────
  const avatarOf = (m) => m.color ? `<div class="avatar sm" style="background:${esc(m.color)}22;color:${esc(m.color)}">${esc(m.initial ?? m.name[0])}</div>` : avatar(m.name, "sm")
  const pill = (st) => `<span class="tm-st ${st}">${STATUS[st] ?? st}</span>`
  const lock = `<svg class="ic"><use href="#i-lock"/></svg>`
  const netBtn = (sub) => `<button class="tm-net" data-r2="net"><span class="tm-net-ic" aria-hidden="true">◉</span><span><b>Live network</b><small>${sub}</small></span><span aria-hidden="true">→</span></button>`
  const sec = (ms) => ms < 1000 ? "<1 s" : `${(ms / 1000).toFixed(1)} s`
  function stepHtml(chatId, x) {
    const who = x.who === "cust" ? { name: first(nameOfChat(chatId)) } : member(x.who)
    const b = `<b>${esc(who.name)}</b>`
    const body = x.kind === "wake" ? `${b} woke up <span class="cx-d">· ${esc(x.task ?? x.text)}</span>`
      : x.kind === "ask" ? `${b} <span class="cx-arr">→</span> <b>${esc(member(x.to).name)}</b> <span class="cx-d">asked for help${x.par ? ` <em class="cx-par">at the same time</em>` : ""}</span>`
      : x.kind === "answer" ? `${b} <span class="cx-arr">→</span> <b>${esc(member(x.to).name)}</b><div class="cx-say">${esc(x.text)}</div>`
      : x.kind === "reply" ? `${b} replied to the customer<div class="cx-say out">${esc(x.text)}</div>`
      : `${b} <span class="cx-d">${esc(x.text)}</span>`
    const mark = isCheck(x.who) ? `<span class="cx-av chk">${lock}</span>` : x.who === "cust" ? `<span class="cx-av cust">${esc(who.name[0])}</span>` : avatarOf(who)
    return `<li class="cx-s ${x.kind}">${mark}<div class="cx-b">${body}</div><span class="tm-t">${clk(x.t)}</span></li>`
  }
  function runHtml(chatId, r, latest) {
    const end = r.steps.at(-1)?.t ?? r.t
    const woke = [...r.woke].map((k) => member(k))
    return `<section class="cx${latest ? " latest" : ""}">
      <div class="cx-trig"><span class="cx-ic" aria-hidden="true">${r.icon}</span><div class="cx-tm"><div class="cx-top"><b>${esc(r.label)}</b>${latest ? `<span class="cx-new">latest</span>` : ""}<span class="tm-t">${clk(r.t)}</span></div>${r.text ? `<div class="cx-q">${esc(r.text)}</div>` : ""}</div></div>
      ${woke.length ? `<div class="cx-sum"><span class="cx-avs">${woke.map(avatarOf).join("")}</span><span>Woke <b>${woke.length}</b> ${woke.length === 1 ? "agent" : "agents"} · ${r.steps.length} steps · ${sec(end - r.t)}</span></div>` : ""}
      ${r.steps.length ? `<ol class="cx-steps">${r.steps.map((x) => stepHtml(chatId, x)).join("")}</ol>` : `<div class="cx-wait">waiting for the team…</div>`}
    </section>`
  }
  function teamPanel() {
    const id = S.selected
    if (!id || !S.chats.has(id)) return rosterHtml()
    const c = of(id)
    const name = nameOfChat(id)
    const people = [...c.tasks.entries()].filter(([k]) => !isCheck(k))
    const chk = checks().map((x) => [x, c.tasks.get(x.id)])
    const runs = c.runs.slice().reverse()
    return `<div class="tm">
      <button class="link-btn tm-back" data-r2="roster">← Whole team</button>
      <div class="tm-h">Working on ${esc(first(name))}'s chat</div>
      ${netBtn("See every agent and message across all chats, live")}
      ${c.handoff ? `<div class="tm-hand">🙋 Handed to a person · <b>waiting for you (owner)</b></div>` : ""}
      ${people.length ? `<div class="tm-chips">${people.map(([k, x]) => { const m = member(k); return `<div class="tm-chip ${x.status}" title="${esc(x.text)}">${avatarOf(m)}<span><b>${esc(m.name)}</b><small>${esc(m.roleLabel)}</small></span>${pill(x.status)}</div>` }).join("")}</div>` : ""}
      <div class="tm-checks">${chk.map(([x, s]) => `<div class="tm-chk ${s?.status ?? ""}" title="${esc(x.description)}">${lock}<span>${esc(x.label)}</span><em>${s ? esc(s.text) : "standing by"}</em></div>`).join("")}</div>
      <div class="tm-sub">Event → who woke up → what they did</div>
      ${runs.length ? runs.map((r, i) => runHtml(id, r, i === 0)).join("") : `<div class="empty">Nothing has happened in this chat yet.</div>`}
    </div>`
  }
  function rosterHtml() {
    const busy = (id) => [...chats.values()].filter((c) => ["working", "waiting", "blocked"].includes(c.tasks.get(id)?.status)).length
    const total = (id) => [...chats.values()].filter((c) => c.tasks.has(id)).length
    return `<div class="tm">
      <div class="tm-h">Your team tonight</div>
      <p class="tm-note">AI staff, one job each. Pick a chat to see, event by event, who woke up and what they did.</p>
      ${netBtn("Every agent, the shared notebook and who checks whom")}
      ${staff().map((m) => `<div class="tm-card">${avatarOf(m)}<div class="tm-main"><div class="tm-top"><b>${esc(m.name)}</b><span class="tm-role">${esc(m.roleLabel)}</span></div><div class="tm-txt">${esc(m.job ?? "")}</div></div><div class="tm-n"><b>${total(m.id)}</b><small>chats today${busy(m.id) ? ` · ${busy(m.id)} now` : ""}</small></div></div>`).join("")}
      <div class="tm-sub">Checks run by code, not by AI</div>
      ${checks().map((x) => `<div class="tm-chk">${lock}<span>${esc(x.label)}</span><em>${esc(x.description)}</em></div>`).join("")}
      <div class="tm-chk own">🙋<span>You</span><em>Uncertain money always comes to you</em></div>
    </div>`
  }
  function renderPanel() {
    const shop = view().shop
    if (!S.info && shop) { $("biz").textContent = `${shop.name} · ${shop.tagline}`; $("tName").textContent = shop.name; document.querySelector(".logo").textContent = shop.name.split(" ").map((w) => w[0]).join("").slice(0, 2) }
    const box = $("tab-team")
    if (!box) return
    $("teamView").classList.toggle("hidden", tab !== "team")
    $("netView").classList.toggle("hidden", tab !== "net")
    if (tab === "team") setHTML($("teamView"), teamPanel())
  }

  // ───── intro overlay ─────
  const PROBLEM_RS = `A clothing shop sells only on Instagram, Facebook and YouTube lives. A WhatsApp number is shown on the live. Hundreds of people message at once: is it in stock? which colours? delivery to my town? pay on delivery? returns? Then they pay by link, IPS QR or bank transfer and send screenshots — some fake. The shop hires several people just to answer and check payments.`
  const BUBBLES_RS = ["Ima li u M? 😍", "which colours for the scarf", "dostava u Niš koliko dana", "može pouzećem?", "Uplatila 5.490 — screenshot 👇", "return if size is wrong?", "cena?", "sent by IPS, check"]
  const PROBLEM = `Our friend sells sarees on Instagram, Facebook and YouTube lives. A WhatsApp number is shown on the live. Hundreds of people message at once: is it in stock? which colours? delivery to my city? COD? returns? Then they pay by link, QR or bank transfer and send screenshots — some fake. The shop hires several people just to answer and check payments.`
  const BUBBLES = ["Is the red one in stock?? 😍", "which colours in this saree", "delivery to Pune how many days", "COD available?", "Paid ₹2,499 — screenshot 👇", "return if colour is diff?", "price pls", "sent on GPay, check"]
  /** Masked WhatsApp number of the active market's shop ("+91 98•• •••••"). */
  const phone = () => { const n = view().shop?.whatsappNumber ?? (market === "rs" ? "+381 64 000 0000" : "+91 98000 00000"); const d = n.replace(/[^\d+ ]/g, ""); return d.slice(0, d.indexOf(" ") + 3) + d.slice(d.indexOf(" ") + 3).replace(/\d/g, "•") }
  let step = 0
  function introHtml() {
    const dots = [0, 1, 2].map((i) => `<i class="${i === step ? "on" : ""}"></i>`).join("")
    const body = step === 0 ? `
      <div class="in-kick">1 · The problem, firsthand</div>
      <h2>One live stream. Hundreds of WhatsApp messages.</h2>
      <div class="in-art" aria-hidden="true">
        <div class="in-phone"><div class="in-live"><span class="in-badge">● LIVE</span><span class="in-view">👁 1.2k</span>
          <div class="in-saree"></div><div class="in-wa">💬 WhatsApp to order · ${esc(phone())}</div></div></div>
        <div class="in-arrow">→</div>
        <div class="in-bubs">${(market === "rs" ? BUBBLES_RS : BUBBLES).map((b, i) => `<span style="animation-delay:${i * 0.35}s">${esc(b)}</span>`).join("")}</div>
      </div>
      <p>${esc(market === "rs" ? PROBLEM_RS : PROBLEM)}</p>`
      : step === 1 ? `
      <div class="in-kick">2 · The solution</div>
      <h2>An AI staff team, each with one job.</h2>
      <div class="in-roster">${staff().map((m) => `<div class="in-card">${avatarOf(m).replace("avatar sm", "avatar")}<b>${esc(m.name)}</b><span>${esc(m.roleLabel)}</span><small>${esc(m.job ?? "")}</small></div>`).join("")}</div>
      <ul class="in-rules"><li>${lock}<span><b>Money is checked by code</b>, never by the AI: every amount must match the bank.</span></li>
        <li>🙋<span><b>Uncertain money always goes to the owner.</b> Nothing ships until the money is proven.</span></li></ul>`
      : `
      <div class="in-kick">3 · The prototype</div>
      <h2>Watch a sale evening.</h2>
      <p>Everything here is <b>simulated</b>: customers, lives, payments and bank. No real money.</p>
      <ul class="in-watch"><li><b>Watch the chat list:</b> customers arrive from the lives.</li><li><b>Click any chat</b> to see which staff member is working on it (Team panel, right).</li><li><b>Red = needs you.</b> Uncertain money and problems wait for your decision.</li></ul>
      <div class="in-mkt"><span>Market</span><div class="seg light" role="group" aria-label="Market">${Object.entries(MARKETS).map(([k, v]) => `<button data-market="${k}" class="${k === market ? "on" : ""}">${v}</button>`).join("")}</div></div>
      <p class="in-small">${market === "rs" ? "Dinars, IPS QR and pay link, PDV." : "Rupees, UPI QR and pay link, GST."} Same team, same money rules.</p>`
    return `<div class="in-sheet" role="dialog" aria-modal="true" aria-label="About this demo">
      <button class="in-skip" data-r2="close">Skip intro ✕</button>
      ${body}
      <div class="in-foot"><div class="in-dots">${dots}</div>
        ${step ? `<button class="btn-ghost dark" data-r2="back">Back</button>` : ""}
        ${step < 2 ? `<button class="btn-brand" data-r2="next">Next →</button>` : `<button class="btn-brand" data-r2="go">${!S.running ? "▶ Start live" : running() !== market ? `▶ Restart live in ${MARKETS[market]}` : "Watch the live"}</button>`}</div>
    </div>`
  }
  function showIntro(on) {
    let el = $("intro")
    if (!el) { el = document.createElement("div"); el.id = "intro"; el.className = "intro"; document.body.append(el) }
    el.classList.toggle("hidden", !on)
    document.body.classList.toggle("intro-on", on)
    if (on) el.innerHTML = introHtml()
  }
  function setMarket(k) {
    if (!MARKETS[k]) return
    market = k
    try { localStorage.setItem("md-market", k) } catch {}
    document.querySelectorAll("[data-market]").forEach((b) => b.classList.toggle("on", b.dataset.market === k))
    load(k).then(() => { render(); if ($("intro") && !$("intro").classList.contains("hidden")) showIntro(true) })
  }
  /** Market of the day that is running (undefined before the first day). */
  const running = () => S.info?.market?.id
  /** Leaving the intro without confirming: the toggle snaps back to the running day's market. */
  const cancel = () => { showIntro(false); if (running() && running() !== market) setMarket(running()) }
  /** Start (or restart) the day with the chosen market. A running day is replaced (server kills it). */
  const start = (restart = false) => post("/api/start", { speed, market, ...(restart && { restart: true }) })

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-r2],[data-market],#helpBtn")
    if (!b) return
    if (b.id === "helpBtn") { step = 0; return showIntro(true) }
    if (b.dataset.market) {
      setMarket(b.dataset.market)
      if (b.closest("#intro")) return showIntro(true)
      // Top-bar toggle once a day exists (running or closed): never restart on the spot. Ask on the "Watch a sale evening" slide first.
      if (running() && running() !== b.dataset.market) { step = 2; showIntro(true) }
      return
    }
    switch (b.dataset.r2) {
      case "close": return cancel()
      case "next": step = Math.min(2, step + 1); return showIntro(true)
      case "back": step = Math.max(0, step - 1); return showIntro(true)
      case "go": {
        const restart = S.running && running() !== market
        showIntro(false)
        if (restart) { S.selected = null; document.body.classList.remove("in-thread"); render() }
        if (!S.running || restart) void start(restart)
        return
      }
      case "roster": S.selected = null; document.body.classList.remove("in-thread"); return render()
      case "net": case "team": tab = b.dataset.r2; $("tab-team").scrollTop = 0; return render()
    }
  })
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("intro")?.classList.contains("hidden")) cancel() })
  setMarket(market)
  showIntro(true) // every page load starts on the intro

  return { hideIntro: () => showIntro(false), onEvent, renderPanel, sourceOf, sourceLine, helpers, handedOff, front, staff, get market() { return market }, setMarket }
})()
