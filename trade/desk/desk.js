import { RULES, money, pct, state, sums, byRule, curve, signals, sure } from "./view.js"; import * as board from "../signals/panel.js"; import { explain } from "./trade.js";
const $ = (id) => document.getElementById(id), el = (t, s, c) => { const e = document.createElement(t); if (s != null) e.textContent = s; if (c) e.className = c; return e; }, add = (p, ...k) => { p.append(...k.filter(Boolean)); return p; };
const TABS = ["flow", "bot", "signals", "settings"], when = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), tone = (n) => (n > 0 ? "up" : n < 0 ? "dn" : "");
const q0 = new URLSearchParams(location.search); let alert = { s: q0.get("s"), all: q0.get("all") }; // from a tap on a phone alert
let key, R = null, loaded = false, tab = "bot", timer, show = "all", fail = "";
const h = new URLSearchParams(location.hash.slice(1)).get("k"); if (h) { localStorage.setItem("tradeKey", h); history.replaceState(null, "", location.pathname + location.search); }
key = localStorage.getItem("tradeKey");
async function call(op, body) {
  const r = await fetch("/api/trade?op=" + op, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + key, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { lock("That key was not accepted."); throw new Error("locked"); } const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error(j.error || "The website did not answer"); return j;
}
function lock(msg = "") { board.close(); localStorage.removeItem("tradeKey"); key = null; clearTimeout(timer); $("app").hidden = true; $("login").hidden = false; $("lm").textContent = msg; }
$("lf").onsubmit = (e) => { e.preventDefault(); key = $("key").value.trim(); localStorage.setItem("tradeKey", key); $("key").value = ""; start(); };
$("out").onclick = () => lock();
// ---- one small read a minute, only while the Bot or Signals panel is on screen ----
async function load() { clearTimeout(timer); if (!key || document.hidden || tab === "flow" || tab === "signals") return; try { R = (await call("one")).report; loaded = true; fail = ""; } catch (e) { if (e.message === "locked") return; fail = "Could not load: " + e.message; } draw(); timer = setTimeout(load, 60000); }
document.addEventListener("visibilitychange", load);
function open(t, quiet) {
  tab = TABS.includes(t) ? t : "bot"; for (const x of TABS) { $("p-" + x).hidden = x !== tab; $("t-" + x).setAttribute("aria-selected", x === tab); $("t-" + x).tabIndex = x === tab ? 0 : -1; }
  $("ff").src || (tab === "flow" && ($("ff").src = "/trade/flow/")); if (!quiet) history.replaceState(null, "", "?tab=" + tab); if (tab === "settings") phones(); if (tab === "signals" && alert) { alert.s ? board.focus(alert.s) : alert.all && board.showAll(); alert = null; } tab === "signals" ? board.open($("p-signals")) : board.close(); load();
}
$("tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) open(b.dataset.tab); };
$("tabs").onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; open(TABS[(TABS.indexOf(tab) + d + 4) % 4]); $("t-" + tab).focus(); };
// ---- panels ----
function table(heads, rows, empty) { if (!rows.length) return el("p", empty, "dim"); const t = el("table"), tr = add(el("tr"), ...heads.map((x) => { const c = el("th", x.n ?? x, x.n ? "n" : ""); c.scope = "col"; return c; })); add(t, add(el("thead"), tr), add(el("tbody"), ...rows.map((r) => add(el("tr"), ...r.map((c) => (c instanceof Node ? add(el("td"), c) : c && c.s !== undefined ? el("td", c.s, c.c) : el("td", c))))))); return add(el("div", null, "scroll"), t); }
const name = (k) => RULES[k === "openS" ? "open" : k]?.[0] ?? "Other"; const card = (title, ...k) => add(el("section", null, "card"), title && el("h2", title), ...k), N = (s, c = "") => ({ s, c: "n " + c });
function chart(pts) {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), W = 1000, H = 200, lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), pad = Math.max(1, (hi - lo) * 0.1), t0 = pts[0].t, t1 = pts.at(-1).t, x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * W, y = (v) => H - ((v - lo + pad) / (hi - lo + 2 * pad)) * H;
  s.setAttribute("viewBox", `0 0 ${W} ${H}`); s.setAttribute("preserveAspectRatio", "none"); s.setAttribute("class", "chart"); s.setAttribute("role", "img"); s.setAttribute("aria-label", `Balance from $${pts[0].v.toFixed(2)} to $${pts.at(-1).v.toFixed(2)}`);
  const p = document.createElementNS(NS, "path"); p.setAttribute("d", pts.map((q, i) => (i ? `H${x(q.t).toFixed(1)}V${y(q.v).toFixed(1)}` : `M${x(q.t).toFixed(1)} ${y(q.v).toFixed(1)}`)).join("")); for (const [k, v] of Object.entries({ fill: "none", stroke: "#A78BFA", "stroke-width": 2, "vector-effect": "non-scaling-stroke" })) p.setAttribute(k, v); s.append(p); return s;
}
function limit(name, used, max) { const u = el("u"), share = max > 0 ? Math.min(100, (100 * used) / max) : 0; u.style.width = share + "%"; u.className = share >= 100 ? "full" : share >= 70 ? "hot" : ""; return add(el("div"), add(el("p"), el("span", name), el("span", `${used.toFixed(2)}% of ${max}%`)), add(el("i"), u)); }
function bot() {
  const now = Date.now(), s = state(R, now), head = add(el("section", null, "hero"), add(el("div", null, "head"), el("h1", s.title, { on: "up", late: "warn", off: "warn" }[s.kind]), R && el("span", `${R.real ? "Real money" : "Demo"} account ${R.acct.login}`, R.real ? "warn" : "dim")), el("p", s.text, "dim")); if (!R) return [head];
  const m = sums(R, now), num = (label, v, c) => add(el("div"), el("span", label, "dim"), el("b", v, c)), L = R.limits, down = (v) => Math.max(0, -v);
  return [head, add(el("section", null, "card nums"), num("Wallet", "$" + R.acct.equity.toFixed(2)), num("Today", pct(R.now.day), tone(R.now.day)), num("Closed this week", `${money(m.week)} (${pct(m.weekPct)})`, tone(m.week)), num("Closed this month", `${money(m.month)} (${pct(m.monthPct)})`, tone(m.month))),
    add(el("div", null, "two"), card("Loss limits", add(el("div", null, "lim"), limit("Lost today", down(R.now.day), L.dayStop), limit("Lost this week", down(R.now.week), L.weekStop), limit("Down from the best", down(R.now.fall), L.maxFall), limit("At risk right now", R.now.risk, L.openRisk)), el("p", "At a limit the bot stops by itself.", "dim")),
      card("Balance", R.deals.length ? chart(curve(R)) : el("p", "The line starts after the first closed trade.", "dim"))),
    card("Open trades and orders", table(["Market", "Side", { n: "Result now" }, { n: "Stop" }, { n: "Price" }, { n: "Lots" }, { n: "Confidence" }, "Rule"], [...R.pos.map((p) => [more(p.symbol, { ...p, kind: "open" }), p.side === "BUY" ? "Buy" : "Sell", N(money(p.pl), tone(p.pl)), N(p.sl ?? "Missing", p.sl ? "" : "dn"), N(p.open), N(p.lots), N(sure(p.conf)), name(p.rule)]), ...R.ord.map((o) => [more(o.symbol, { ...o, open: o.limit, kind: "wait" }), o.side === "BUY" ? "Buy" : "Sell", N("Waiting"), N(o.sl ?? "Missing"), N(o.limit), N(o.lots), N(sure(o.conf)), name(o.rule)])], "None right now.")),
    card("Each rule, last 120 days", table(["Rule", { n: "Result" }, { n: "Won" }, { n: "Trades" }, { n: "Risk per trade" }, "Market"], byRule(R).map((x) => [RULES[x.k][0], N(x.n ? money(x.net) : "–", tone(x.net)), N(x.won == null ? "–" : Math.round(x.won) + "%"), N(x.n), N(x.risk ? x.risk + "%" : "Off"), RULES[x.k][1]]))), ...did()];
}
const more = (text, x) => { const b = el("button", text, "link"); b.type = "button"; b.setAttribute("aria-label", text + ", see details"); b.onclick = () => explain(x); return b; };
function did() { // what the bot saw and did, one list
  const all = signals(R), names = { all: "All", open: "Open", done: "Closed", skip: "Skipped" }, seg = add(el("div", null, "seg"), ...Object.entries(names).map(([k, v]) => { const b = el("button", `${v} ${k === "all" ? all.length : all.filter((x) => x.kind === k).length}`); b.type = "button"; b.setAttribute("aria-pressed", k === show); b.onclick = () => { show = k; draw(); }; return b; }));
  seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Which bot activity"); const rows = all.filter((x) => show === "all" || x.kind === show).slice(0, 200);
  return [card("Bot activity", seg, table(["Time", "Market", { n: "Result" }, "What happened", "Side", { n: "Price" }, { n: "Confidence" }, "Rule"], rows.map((x) => [when(x.at), more(x.mk, x.src), N(x.pl == null ? "–" : money(x.pl), tone(x.pl)), { s: x.text, c: "wide" }, { BUY: "Buy", SELL: "Sell" }[x.side] ?? "–", N(x.price ?? "–"), N(sure(x.conf)), name(x.rule)]), "Nothing here yet."))];
}
function config() {
  const d = $("cfg"), row = (a, b) => add(el("div"), el("dt", a), el("dd", b)); if (!R) return d.replaceChildren(row("Bot", "No report yet")); const L = R.limits;
  d.replaceChildren(...Object.entries(RULES).map(([k, [n, m]]) => row(`${n} (${m})`, R.rules[k] ? `On, ${R.rules[k]}% risk` : "Off")), row("Stop for the day after losing", L.dayStop + "%"), row("Close everything after losing in one day", L.dayClose + "%"), row("Stop for the week after losing", L.weekStop + "%"), row("Switch off after falling from the best", L.maxFall + "%"), row("Most at risk at once", L.openRisk + "%"));
}
function draw() { const f = document.activeElement?.closest?.(".seg") && [...document.activeElement.parentNode.children].indexOf(document.activeElement), note = fail && el("p", fail, "warn"); if (tab === "bot") { $("p-bot").replaceChildren(...[note, ...(loaded || fail ? bot() : [el("p", "Loading", "dim")])].filter(Boolean)); if (f >= 0 && f !== false) $("p-bot").querySelectorAll(".seg button")[f]?.focus(); } if (tab === "settings") config(); }
// ---- phone alerts (same service worker and server list as before) ----
const say = (s) => ($("pm").textContent = s), b64 = (s) => Uint8Array.from(atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const iphone = /iPhone|iPad/.test(navigator.userAgent), label = () => `${iphone ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "Computer"} · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
async function phones() { try { const j = await call("ask-list"); $("phones").textContent = (j.level && ($("sigLevel").value = j.level)), j.phones.length ? "Alerts are on for: " + j.phones.map((p) => p.label).join(", ") : "No phone has alerts on yet."; const reg = "serviceWorker" in navigator && (await navigator.serviceWorker.getRegistration("/trade/")), sub = reg && (await reg.pushManager?.getSubscription()); $("pushOn").disabled = !!sub && j.phones.length > 0; $("pushOn").textContent = $("pushOn").disabled ? "On for this phone" : "Turn on for this phone"; } catch (e) { if (e.message !== "locked") $("phones").textContent = "Could not load: " + e.message; } }
$("pushOn").onclick = async () => {
  if (iphone && !matchMedia("(display-mode: standalone)").matches) return say("On iPhone: tap Share, then Add to Home Screen. Open Trade Desk from there and turn alerts on."); if (!("serviceWorker" in navigator) || !("PushManager" in window)) return say("This browser cannot get alerts. Use Chrome on Android.");
  try { const { key: k } = await call("push-key"); if (!k) return say("Alerts are not set up on the server."); if ((await Notification.requestPermission()) !== "granted") return say("Notifications are blocked for this site. Allow them in the browser settings."); say("Turning on");
    const reg = await navigator.serviceWorker.register("/trade/sw.js", { scope: "/trade/" }), w = reg.installing || reg.waiting; if (!reg.active) await new Promise((ok, no) => { const t = setTimeout(() => no(new Error("reload the page and try again")), 20000); w.addEventListener("statechange", () => { if (w.state === "activated") { clearTimeout(t); ok(); } }); });
    await call("push-sub", { sub: (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(k) })).toJSON(), label: label() }); say("Alerts are on for this phone."); phones(); } catch (e) { if (e.message !== "locked") say("Could not turn on: " + e.message); }
};
$("sigLevel").onchange = async (e) => { try { await call("sig-level", { level: e.target.value }); say("Saved."); } catch (x) { if (x.message !== "locked") say("Not saved: " + x.message); } };
$("pushTest").onclick = async () => { try { const j = await call("one-test", {}); say(j.sent ? `Test sent to ${j.sent} phone${j.sent > 1 ? "s" : ""}.` : "No phone has alerts on yet."); } catch (e) { if (e.message !== "locked") say("Not sent: " + e.message); } };
function start() { if (!key) return lock(); $("login").hidden = true; $("app").hidden = false; open(new URLSearchParams(location.search).get("tab") ?? "bot", true); }
start();
