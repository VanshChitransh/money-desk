// Simulated checkout (test mode). Reads the order id from /pay/MD-xxxx or ?order=MD-xxxx,
// GET /api/order/:id to render, POST /api/pay-link {orderId} on Pay. No card data leaves the page.
const app = document.getElementById("app")
const rawId = location.pathname.match(/\/pay\/([^/?#]+)/)?.[1]
const decode = (s) => { try { return decodeURIComponent(s) } catch { return s } } // malformed %-escapes: keep as typed
const orderId = ((rawId && decode(rawId)) || new URLSearchParams(location.search).get("order") || "").toUpperCase()
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let order, tab = "card"

function hash(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h }
function fakeQr(seed) {
  let h = hash(seed), cells = ""
  const finder = (x, y) => `<rect x="${x}" y="${y}" width="7" height="7" fill="none" stroke="#111" stroke-width="1"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
    if ((x < 8 && y < 8) || (x > 16 && y < 8) || (x < 8 && y > 16)) continue
    h = (h * 1103515245 + 12345) >>> 0
    if (h & 0x10000) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`
  }
  return `<svg class="qr" viewBox="-1 -1 27 27" role="img" aria-label="${esc(order?.qrName || "QR")} code (placeholder)" fill="#111">${finder(0.5, 0.5)}${finder(17.5, 0.5)}${finder(0.5, 17.5)}${cells}</svg>`
}

const head = (o) => `<header class="shop"><div class="logo">${esc(o.shop.initials)}</div>
  <div><div class="shop-name">${esc(o.shop.name)}</div><div class="muted small">Order ${esc(o.orderId)}</div></div></header>`

/** Product image falls back to a lettered tile when ui/products/<sku>.svg is missing. */
const thumb = (it) => `<div class="thumb" data-l="${esc(it.name[0] || "?")}"><img src="/products/${encodeURIComponent(it.sku)}.svg" alt="" onerror="this.remove()"></div>`

function summary(o) {
  const lines = o.items.map((it) => `<li>${thumb(it)}<div class="it"><div>${esc(it.name)}</div><div class="muted small">Qty ${it.qty} · ${esc(it.price)}</div></div></li>`).join("")
  const part = o.due !== o.total ? `<div class="row"><span>Order total</span><span>${esc(o.total)}</span></div>` : ""
  return `<section class="summary"><h2>Order summary</h2><ul class="items">${lines || `<li class="muted">Order ${esc(o.orderId)}</li>`}</ul>
    ${part}<div class="row total"><span>${o.due !== o.total ? "Left to pay" : "Total"}</span><span>${esc(o.due)}</span></div>
    <div class="muted small">${esc(o.taxName || "VAT")} incl. · reference <b>${esc(o.orderId)}</b></div></section>`
}

function payForm(o) {
  const card = `<form id="card" class="form" autocomplete="off">
      <label>Card number<input inputmode="numeric" value="4242 4242 4242 4242" aria-describedby="tc"></label>
      <div class="two"><label>Expiry<input value="12 / 34"></label><label>CVC<input inputmode="numeric" value="123"></label></div>
      <label>Name on card<input value="Test Customer"></label>
      <p id="tc" class="hint">Test card, prefilled. Nothing is charged and no card data is sent anywhere.</p>
      <button class="pay" type="submit">🔒 Pay ${esc(o.due)}</button></form>`
  const qr = `<div class="qr-pane">${fakeQr(o.orderId)}
      <p>Scan in any bank app. The QR already carries the amount <b>${esc(o.due)}</b> and reference <b>${esc(o.orderId)}</b>, so there's nothing to type.</p>
      <button class="pay" id="qr-paid" type="button">Simulate scan &amp; pay</button></div>`
  return `<section class="method"><h2>Pay with</h2>
    <div class="tabs" role="tablist"><button role="tab" data-tab="card" aria-selected="${tab === "card"}">Card</button><button role="tab" data-tab="qr" aria-selected="${tab === "qr"}">${esc(o.qrName || "QR")}</button></div>
    ${tab === "card" ? card : qr}
    <button class="cancel" id="cancel" type="button">Cancel and return to the chat</button></section>`
}

function render() {
  app.innerHTML = `<div class="panel">${head(order)}<div class="grid">${summary(order)}${payForm(order)}</div></div>`
  app.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => { tab = b.dataset.tab; render() })
  app.querySelector("#card")?.addEventListener("submit", (e) => { e.preventDefault(); pay(e.submitter) })
  app.querySelector("#qr-paid")?.addEventListener("click", (e) => pay(e.currentTarget))
  app.querySelector("#cancel").onclick = () => {
    window.close() // works when the chat opened this tab; otherwise the browser ignores it and we offer a way back
    setTimeout(() => screen("✕", "Payment cancelled", `Nothing was charged. Order <b>${esc(order.orderId)}</b> is still waiting for payment.`, `<button class="ghost" id="back">Back to checkout</button> <a class="ghost" href="/">Return to the chat</a>`), 150)
  }
}

function screen(icon, title, text, extra = "", cls = "") {
  app.innerHTML = `<div class="panel center ${cls}">${order ? head(order) : ""}<div class="badge">${icon}</div><h1>${title}</h1><p>${text}</p>${extra}</div>`
  app.querySelector("#back")?.addEventListener("click", render)
}

async function pay(btn) {
  app.querySelectorAll("button, input").forEach((el) => el.disabled = true)
  btn.innerHTML = `<span class="spin"></span> Processing…`
  const [res] = await Promise.all([fetch("/api/pay-link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId: order.orderId, method: tab === "qr" ? "ips_qr" : "link" }) }).catch(() => undefined), wait(1500)])
  const body = await res?.json().catch(() => ({}))
  if (res?.ok) return screen("✓", "Payment sent", `<b>${esc(body.amount || order.due)}</b> · reference <b>${esc(order.orderId)}</b><br>You can close this tab and return to the chat.`, "", "ok")
  if (res?.status === 409 && body?.error === "already paid") return paid()
  screen("!", "Payment didn't go through", `${esc(body?.error || "Couldn't reach the shop.")} Nothing was charged.`, `<button class="ghost" id="back">Try again</button>`, "bad")
}

const paid = () => screen("✓", "Already paid", `Order <b>${esc(order.orderId)}</b> is paid in full. Nothing more to do, you can close this tab.`, "", "ok")

async function load() {
  const res = orderId ? await fetch(`/api/order/${encodeURIComponent(orderId)}`).catch(() => undefined) : undefined
  if (!res?.ok) return screen("?", "Order not found", orderId ? `We couldn't find order <b>${esc(orderId)}</b>. Check the link in the chat, or ask the shop for a new one.` : "This link has no order number. Use the Pay button in the chat.", "", "bad")
  order = await res.json()
  document.title = `Pay ${order.orderId} · ${order.shop.name} · test mode`
  if (order.paid) return paid()
  if (order.status === "refund_held") return screen("↩", "Order closed", `A refund was requested for <b>${esc(order.orderId)}</b>, so it can't be paid here.`, "", "bad")
  render()
}
load()
