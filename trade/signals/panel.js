// The Signals tab: every strategy on every market and style, each with one Confidence number and a ready order ticket.
import { Source, ORDER } from "./data.js"; import { scan, pick, ticket, order, choose, STYLES, OFFER, STRATS, MARKETS, PICKS, HIGH, factor } from "./scan.js"; import { level } from "./score.js"; import { CONF_TEST } from "./evidence.js"; import { api } from "../flow/store.js"; import { chart, steps, signalSteps, tvLink } from "./details.js";
const el = (t, s, c) => { const e = document.createElement(t); if (s != null) e.textContent = s; if (c) e.className = c; return e; }, add = (p, ...k) => { p.append(...k.filter(Boolean)); return p; }, btn = (s, c, f) => { const b = el("button", s, c); b.type = "button"; b.onclick = f; return b; };
const ten = (r) => `${r < 0 ? "−" : "+"}$${Math.abs(r * 10).toFixed(2)}`, usd = (n) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`, tone = (n) => (n > 0 ? "up" : n < 0 ? "dn" : "");
const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / 6e4)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const FAMS = [...new Set(Object.values(STRATS).map((s) => s.fam))], GROUPS = [...new Set(Object.values(MARKETS).map((m) => m.group))];
const WHY = { zone: "Price reacted at one of yesterday's key prices and order flow agreed.", bubble: "One very large order hit one of yesterday's key prices and price closed that way.", flowbreak: "Price broke out of its 20-candle range with strong one-sided orders.", absorb: "Heavy orders pushed one way but price did not move: the other side took them all.", diverge: "Price made a new extreme but the orders behind it did not.", vwap: "Price crossed back over today's average price with strong orders.", wave3: "Waves 1 and 2 look finished and price broke the line for wave 3.", wave5: "Wave 4 looks finished and price turned back towards the wave 3 end.", dip: "A short sharp dip inside a longer trend.", squeeze: "Price left a very quiet period with a strong close.", big: "One candle far larger than usual, closed near its end.", channel: "Price closed beyond its last 55 candles.", revert: "Price was stretched far from its average and turned back.", sweep: "Price ran past an old high or low and closed back inside.", fib: "Pullback to the 50 to 61.8% area of the last swing, then a turn.", gap: "Price came back to a fast-move gap and held it.", trend: "Pullback to the 20-candle average inside a trend." };
const LIMIT = 40; let root, src, timer, more = LIMIT, live = {}, picks = {}, shown = null, want = null, dirty = new Set();
const saved = (() => { try { return JSON.parse(localStorage.signals) ?? {}; } catch { return {}; } })(), F = { style: "all", fam: "all", group: "all", state: "now", conf: HIGH, sort: "new", wallet: 2000, risk: 1, ...saved }, keep = () => (localStorage.signals = JSON.stringify(F));
if (F.style !== "all" && !OFFER[F.style]) F.style = "all"; // a saved choice from before 2 Jan 2027
const price = (m, v) => v.toLocaleString("en-US", { minimumFractionDigits: MARKETS[m].dec, maximumFractionDigits: MARKETS[m].dec });

function work() { for (const k of dirty) { const s = src.m[k]; try { live[k] = scan(k, s.bars, s.days, Date.now()); if (PICKS.includes(k)) picks[k] = pick(k, s.bars, s.days, Date.now()); } catch (e) { s.error = e.message; } } dirty.clear(); }
// ---- parts ----
function side(d) { return el("span", d > 0 ? "▲ Buy" : "▼ Sell", "side " + (d > 0 ? "buy" : "sell")); }
function ring(v) { const r = el("span", v.toFixed(1), "ring"); r.style.setProperty("--p", v * 10 + "%"); r.setAttribute("aria-label", `Confidence ${v.toFixed(1)} out of 10, ${level(v).toLowerCase()}`); if (v >= HIGH) r.classList.add("high"); return r; }
const sure = (v) => (v == null ? "Not known" : `${v.toFixed(1)} of 10, ${level(v).toLowerCase()}`);
function pickCard(k) {
  const p = picks[k], o = p?.open, c = add(el("article", null, "pick"), add(el("div", null, "head"), el("h3", MARKETS[k].name), o ? side(o.dir) : el("span", p ? "No trade now" : src.m[k].error || src.m[k].dayError ? "Prices did not load" : "Loading", "dim")));
  if (o) add(c, add(el("p", null, "big"), el("span", `${o.now < 0 ? "−" : "+"}${Math.abs(o.now).toFixed(1)}×`, tone(o.now)), el("small", "the risk so far")), rows([["Confidence", sure(o.conf)], ["Entry", price(k, o.entry)], ["Stop now", price(k, o.stop)], ["Opened", ago(o.opened)]]), btn(o.state === "now" ? "Order ticket" : "See details", o.state === "now" ? "main" : "alt", () => show({ kind: "pick", k })));
  else if (p) { const l = p.done[0]; add(c, el("p", "Checked at the close of every hour.", "dim"), rows([["Price", price(k, p.price)], ...(l ? [["Last trade", `${l.dir > 0 ? "Buy" : "Sell"}, ${l.r < 0 ? "−" : "+"}${Math.abs(l.r).toFixed(1)}× the risk`], ["It ended", ago(l.closed)]] : [])])); }
  if (p && p.best < HIGH) c.append(el("p", `Cannot reach high confidence yet: ${p.best.toFixed(1)} at most.`, "dim foot")); return c;
}
function rows(list) { return add(el("dl", null, "rows"), ...list.map(([a, b, c]) => add(el("div"), el("dt", a), el("dd", b, c)))); }
const STATE = { now: "Can enter now", run: "Already moving", shut: "Market closed", done: "Finished", all: "All" };
function select(label, key, items) { const l = el("label", label), s = el("select"); for (const [v, n] of items) { const o = el("option", n); o.value = v; s.append(o); } s.value = String(F[key]); s.onchange = () => { F[key] = key === "conf" ? +s.value : s.value; more = LIMIT; keep(); list(); }; return add(l, s); }
function line(s) {
  const b = btn(null, "sig", () => show({ kind: "sig", s })), m = add(el("span", null, "who"), el("b", MARKETS[s.market].name), el("small", `${s.name} · ${STYLES[s.style].name}`));
  const end = s.result ? [el("b", `${s.result.r < 0 ? "−" : "+"}${Math.abs(s.result.r).toFixed(1)}×`, tone(s.result.r)), el("small", s.result.why === "target" ? "Target hit" : s.result.why === "stop" ? "Stop hit" : "Time limit")] : [el("b", price(s.market, s.entry)), el("small", `${s.state === "now" ? "Entry" : "Entered"} · ${ago(s.t)}`)];
  return add(b, ring(s.conf), m, side(s.d), add(el("span", null, "val"), ...end));
}
function list() {
  const box = root.querySelector("#sl"); if (!box) return; const all = Object.values(live).flat(), L = choose(all, { ...F, min: F.conf }), hidden = Math.max(0, L.length - more), at = document.activeElement?.dataset?.id;
  const waiting = ORDER.filter((k) => src.m[k].error).length, ready = src.ready, all14 = ORDER.length;
  root.querySelector("#sc").textContent = `${L.length} signal${L.length === 1 ? "" : "s"}${ready < all14 ? ` · ${ready} of ${all14} markets loaded` : src.zoned < all14 ? ` · zone signals ready on ${src.zoned} of ${all14} markets` : ""}${waiting ? ` · ${waiting} not answering` : ""}`;
  box.replaceChildren(...(L.length ? L.slice(0, more).map((s) => { const b = line(s); b.dataset.id = s.id; return add(el("li"), b); }) : [el("li", ready < all14 ? "Loading prices" : "No signal passes these filters now. High confidence is rare: waiting is normal. To see more, choose “Any” under Confidence.", "dim empty")]));
  root.querySelector("#sm").replaceChildren(...(hidden ? [btn(`Show ${Math.min(hidden, LIMIT)} more`, "alt", () => { more += LIMIT; list(); })] : [])); if (at) box.querySelector(`[data-id="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
}
function cards() { root.querySelector("#sp")?.replaceChildren(...PICKS.map(pickCard)); }
// ---- order ticket ----
function show(x) { shown = x; const d = root.querySelector("dialog"); ticketView(); if (!d.open) d.showModal(); }
function current() { if (shown.kind === "sig") return live[shown.s.market]?.find((s) => s.id === shown.s.id) ?? shown.s; const o = picks[shown.k]?.open; return o && { market: shown.k, d: o.dir, entry: o.entry, stop: o.stop, dist: Math.abs(picks[shown.k].price - o.stop), first: o.first, price: picks[shown.k].price, rr: 0, t: o.opened, state: o.state, name: "Zones rule", fam: "Order flow", style: "day", conf: o.conf, pick: true, text: o.text, open: o.now }; }
function ticketView() {
  const s = current(), box = root.querySelector("#tk"); if (!s) return root.querySelector("dialog").close(); const can = s.state === "now";
  const calc = el("div", null, "calc"), msg = el("p", "", "dim"), num = (label, key, max) => { const l = el("label", label), i = el("input"); i.type = "number"; i.min = key === "risk" ? 0.1 : 50; i.max = max; i.step = "any"; i.inputMode = "decimal"; i.value = F[key]; i.oninput = () => { F[key] = +i.value; keep(); fill(); }; return add(l, i); };
  let T; const copy = btn("Copy order", "main", async () => { try { await navigator.clipboard.writeText(order(T)); msg.textContent = "Copied."; } catch { msg.textContent = order(T); } });
  const log = btn("Save to practice journal", "alt", async () => { log.disabled = true; try { await api("flow-save", { act: "trade", market: s.market, dir: s.d, reason: "Signal", entry: s.price, stop: s.price - s.d * s.dist, target: s.price + s.d * s.dist * (s.rr || 2), lots: T.lots, risk: +T.loss.toFixed(2) }); msg.textContent = "Saved. The journal watches its stop and target."; } catch (e) { msg.textContent = e.message + "."; } log.disabled = false; });
  const fill = () => {
    T = ticket({ ...s, price: can || s.pick ? s.price : s.entry }, F.wallet, F.risk); const ok = can && T.lots > 0 && T.share <= 0.16; copy.disabled = log.disabled = !ok;
    calc.replaceChildren(rows([["Lots", T.lots ? String(T.lots) : "Skip"], ...(T.lots ? [["If the stop is hit", usd(-T.loss), "dn"], ...(s.rr ? [["If the target is hit", "+" + usd(T.gain), "up"]] : []), ["Spread, included", usd(T.cost)]] : [])]), ...[T.skip ? el("p", `The smallest size would lose ${usd(T.least)}. Your limit is ${usd(T.budget)}. Skip this one, or use a larger wallet.`, "warn") : T.error ? el("p", T.error, "warn") : null].filter(Boolean));
    lv.replaceChildren(...[["Entry, about", T.entry], ["Stop", `${T.stop} (${T.away} away)`, "dn"], s.rr ? ["Target", `${T.target} (${T.goal} away)`, "up"] : ["Target", "None: follow the moving stop"]].map(([a, b, c]) => add(el("div"), el("dt", a), el("dd", String(b), c))));
  }; const lv = el("dl", null, "rows lv");
  const until = s.pick ? s.t + 48 * 36e5 : s.until, status = { now: "Can enter now", run: s.pick ? "Already running: do not chase it" : "Price has moved or the candle is over: do not chase it", shut: "The real market is closed now. When it opens, check the price again", done: "This signal is finished" }[s.state];
  T = ticket(s, F.wallet, F.risk); fill();
  const S = STYLES[s.style], x = factor(s.market), show = (v) => (v * x).toLocaleString("en-US", { minimumFractionDigits: T.dec, maximumFractionDigits: T.dec }), at = (t) => new Date(t).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), bars = src.m[s.market].bars[s.style];
  const pic = bars && chart({ bars, t: s.t, until: s.result?.t, dir: s.d, show, exit: s.result && { t: s.result.t, v: s.entry + s.d * s.dist * s.result.gross }, label: `${MARKETS[s.market].name} ${S.tf} chart around this signal`, lines: [{ name: "Entry", v: s.entry, c: "#A78BFA" }, { name: "Stop", v: s.stop, c: "#FF8496" }, { name: "Target", v: s.rr ? s.target : null, c: "#4BE3A8" }] });
  const steps1 = s.pick ? [["What the chart did", `${s.text}. ${WHY.zone}`], ["The plan", `${s.d > 0 ? "Buy" : "Sell"} at ${show(s.entry)}. The first stop was ${show(s.entry - s.d * s.first)}, now it is ${show(s.stop)}. It only moves closer. No fixed target.`], ["What happened after", `Still open. Price is ${Math.abs(s.open).toFixed(1)} times the risk ${s.open >= 0 ? "in profit" : "in loss"}.`]] : signalSteps(s, { why: WHY[s.strat], tf: { "5m": "5-minute", "15m": "15-minute", "1h": "1-hour", "4h": "4-hour", "1d": "daily" }[S.tf], show, when: at });
  box.replaceChildren(...[add(el("div", null, "head"), add(el("h2"), `${MARKETS[s.market].name} `, side(s.d)), btn("Close", "alt", () => root.querySelector("dialog").close())), el("p", status, can ? "up" : "warn"),
    add(el("div", null, "why"), s.conf == null ? null : ring(s.conf), add(el("p"), el("b", s.conf == null ? "Confidence not known" : `${level(s.conf)} confidence`), el("br"), `${s.name}, ${STYLES[s.style].name.toLowerCase()}`, el("br"), s.pick ? `${s.text}. ${WHY.zone}` : `${s.text ? s.text + ". " : ""}${WHY[s.strat]}`)),
    can ? add(el("div", null, "grid2"), num("Wallet ($)", "wallet", 1e7), num("Risk on this trade (%)", "risk", 5)) : null, el("h3", `In MetaTrader: ${T.symbol}`), lv, can ? calc : null,
    el("p", can ? "Your broker's price differs a little. Count the stop and target distance from the price you really get." : "Shown to learn from.", "dim"),
    s.state === "done" ? null : el("p", `Close it by hand at the latest ${new Date(until).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}: that is how it was tested.`, "dim"),
    add(el("section", null, "whybox"), el("h3", "See why"), pic, pic ? el("p", "The purple band is the signal candle. Prices are Binance futures in MetaTrader size, so your broker's differ a little.", "dim") : null, steps(steps1), tvLink(s.market, S.tf)),
    s.conf != null && s.conf < HIGH ? el("p", `Under ${HIGH}: trades like this made nothing or lost money in our test.`, "warn") : null,
    can ? add(el("div", null, "acts"), copy, log) : null, msg].filter(Boolean));
}
// ---- page ----
function confTable() {
  const t = el("table"), cell = (v) => add(el("td", null, "n"), el("span", ten(v[1]), tone(v[1]))), names = ["Under 4", "4 to 6", "6 to 8", "8 and up (high)"], head = ["Confidence", "All markets, to Aug 2026", "All markets, Sep to Dec", "Gold, silver, oil, to Aug", "Gold, silver, oil, Sep to Dec", "December, all markets"];
  add(t, add(el("thead"), add(el("tr"), ...head.map((x, i) => { const h = el("th", x, i ? "n" : ""); h.scope = "col"; return h; }))), add(el("tbody"), ...names.map((n, i) => add(el("tr"), el("td", n), ...CONF_TEST.bands[i].map(cell))))); return add(el("div", null, "scroll"), t);
}
function build() {
  const d = el("dialog"); d.setAttribute("aria-label", "Order ticket"); d.append(add(el("div"), )); d.firstChild.id = "tk"; d.firstChild.className = "tk"; d.onclick = (e) => e.target === d && d.close(); d.onclose = () => (shown = null);
  const sp = el("div", null, "picks"), ul = el("ul", null, "sigs"), sm = el("div", null, "more"), sc = el("p", "Loading prices", "dim"); sp.id = "sp"; ul.id = "sl"; sm.id = "sm"; sc.id = "sc"; sc.setAttribute("role", "status"); const sw = el("p", "", "card"); sw.id = "sw"; sw.hidden = true; sw.setAttribute("role", "status");
  const how = add(el("details", null, "card"), el("summary", "How Confidence works, and how good it is"), el("p", `Confidence is one number from 0 to 10. 60% is what this strategy made on this market in our test, after costs. 40% is a model that reads the signal itself: order flow, trend, volume and spread. ${HIGH} and up is high.`), el("p", "Average result for each $10 risked, after costs. Every signal was judged only with trades that had already closed:", "dim"), confTable(), el("p", "Higher confidence did better in both periods, mostly on gold, silver and oil. It is not a promise: December 2026 lost money even at high confidence. Use small risk and a demo account first.", "warn"));
  root.replaceChildren(add(el("div", null, "hero"), el("h1", "Signals"), el("p", "Every strategy on 14 markets, on 1-hour, 4-hour and daily candles. 5 and 15-minute signals are left out: in our test the spread cost more than they made. You place the order yourself.")),
    sw, add(el("section"), add(el("div", null, "head"), el("h2", "Tested picks"), el("span", "Order flow at yesterday's zones, one-hour candles", "dim")), sp, el("p", "The rule with the best test here. The stop moves, so follow it on this page. Nine months of data is not proof: start on a demo account.", "dim")),
    add(el("section"), add(el("div", null, "head"), el("h2", "All signals"), sc), add(el("div", null, "filters"), select("Style", "style", [["all", "All styles"], ...Object.entries(OFFER).map(([k, s]) => [k, `${s.name} (${s.tf})`])]), select("Strategy", "fam", [["all", "All strategies"], ...FAMS.map((f) => [f, f])]), select("Market", "group", [["all", "All markets"], ...GROUPS.map((g) => [g, g])]), select("Status", "state", Object.entries(STATE)), select("Confidence", "conf", [[HIGH, `High (${HIGH} and up)`], [6, "Medium and high (6 and up)"], [0, "Any"]]), select("Sort by", "sort", [["new", "Newest first"], ["conf", "Highest confidence"]])),
      add(el("div", null, "sighead"), ...["Confidence", "Signal", "Side", "Price"].map((x) => el("span", x))), ul, sm), how, d);
}
/** A tap on a phone alert: open that signal as soon as its market has loaded. */
function wanted() {
  if (!want || !root) return; const k = want.split("-")[0], y = want.split("-")[1], s = live[k]?.find((q) => q.id === want), note = root.querySelector("#sw"), m = src.m[k];
  if (s) { want = null; note.hidden = true; return show({ kind: "sig", s }); } note.hidden = false;
  const gone = STYLES[y] && !OFFER[y], ready = gone || m?.bars[y] && (m.days || STYLES[y]?.ms > 36e5); note.textContent = gone ? "5 and 15-minute signals are no longer shown: the spread cost more than they made." : !m || ready ? "That signal is finished and no longer in the list." : m.error || m.dayError ? "The prices for that signal did not load. Trying again." : "Loading the signal from your alert"; if (!m || ready) want = null;
}
export const focus = (id) => { want = id; src?.first(id.split("-")[0]); wanted(); };
/** From an alert with a list: show everything, also low confidence. */
export function showAll() { Object.assign(F, { style: "all", fam: "all", group: "all", state: "all", conf: 0, sort: "new" }); keep(); if (root) { root.querySelectorAll(".filters select").forEach((e, i) => (e.value = ["all", "all", "all", "all", "0", "new"][i])); list(); } }
function draw() { if (dirty.size) work(); cards(); list(); wanted(); if (shown && !root.querySelector("dialog").contains(document.activeElement?.closest?.("input"))) ticketView(); }
let wait; const changed = (k) => { dirty.add(k); wait ??= setTimeout(() => { wait = null; draw(); }, 250); };
/** Opens the panel; prices are only asked for while it is on screen. */
export function open(panel) { if (!root) { root = panel; src = new Source(changed); if (want) src.first(want.split("-")[0]); build(); } clearInterval(timer); const go = () => !document.hidden && src.round(); go(); timer = setInterval(go, 15000); draw(); }
export const close = () => clearInterval(timer);
