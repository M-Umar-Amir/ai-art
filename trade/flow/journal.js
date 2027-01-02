import { api } from "./store.js"; import { EVIDENCE } from "./evidence.js"; import { ruleRecord, PICKS } from "../signals/score.js"; import { replay, needs, zoneNeeds, settle, value, MARKETS, TF, KINDS, DEFAULTS } from "./bot.js"; import { dayProfiles, dayOf, todayBig, closed as shut, BACK } from "./zones.js"; import { prepare, entryAt } from "./zonerule.js"; import { prepareBubbles, bubbleEntry } from "./bubblerule.js";
const $ = (id) => document.getElementById(id), el = (t, s, c) => { const e = document.createElement(t); if (s != null) e.textContent = s; if (c) e.className = c; return e; };
const money = (n) => (n < 0 ? "−$" : "+$") + Math.abs(n).toFixed(2), day = (t) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const KIND = { control: "Control", defense: "Defense", exhaustion: "Exhaustion", shift: "Shift" };
// Ready mixes. "Tested pick" is the only one that also held in the month kept aside (December 2026).
const PRESETS = { "Tested pick": ["Zones rule on gold, silver and US oil: about 7 trades a week in our test, +$3.04 on average for each $10 risked.", { zones: PICKS, bubbles: [], kinds: [] }], "More trades": ["The tested pick plus big bubbles on gold and silver. More trades, but the added part has far fewer test trades behind it.", { zones: PICKS, bubbles: ["Gold", "Silver"], kinds: [] }] };
let S, draft, who = "All", many = 20;
// ---- data: our one small record once, everything else from Binance's public candles in this browser ----
let rec = null, bars = {}, days = {}, last = {}, busy = false;
const klines = async (market, interval, startTime, limit) => { const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?${new URLSearchParams({ symbol: MARKETS[market].symbol, interval, startTime, limit })}`).catch(() => null); if (!r?.ok) throw new Error(`Binance prices did not load${r ? ` (${r.status})` : ""}`); return r.json(); };
const candle = (x) => ({ openTime: x[0], closeTime: x[6] + 1, open: +x[1], high: +x[2], low: +x[3], close: +x[4], volume: +x[5], delta: 2 * x[9] - x[5] });
async function refill() { // first time everything since the bot started, after that only the newest candles
  if (!rec.events.length) return;
  for (const { market, tf } of needs(rec.events).list) {
    const k = market + "|" + tf, l = (bars[k] ??= []); let from = l.length ? l.at(-1).openTime : rec.events[0].t - 150 * TF[tf];
    for (;;) { const got = await klines(market, tf, from, 1000); for (const x of got) { const c = candle(x); if (l.length && l.at(-1).openTime === c.openTime) l[l.length - 1] = c; else l.push(c); } if (got.length < 1000) break; from = got.at(-1)[0] + TF[tf]; }
  }
  const z = zoneNeeds(rec.events), now = Date.now(); // the zone rules need yesterday's zones and the days before
  for (const m in z) if (days[m]?.upto !== dayOf(MARKETS[m].symbol, now) - 1) days[m] = await dayProfiles(MARKETS[m].symbol, dayOf(MARKETS[m].symbol, z[m]) - BACK, now);
  for (const m in zoneNeeds(rec.events, ["bubbles"])) days[m].today = await todayBig(MARKETS[m].symbol, days[m].list, now); // the bubble rule also reads today's minutes
}
async function own() { // the user's own open trades: did price touch the stop or the target?
  for (const t of rec.trades.filter((x) => !x.closed)) {
    const now = Date.now(), hit = await settle(t, (iv, from, n) => klines(t.market, iv, from, n), now);
    if (hit) rec = await api("flow-save", { act: "done", id: t.id, ...hit, result: +value(t, hit.exit, hit.closed).toFixed(2) });
    else last[t.market] = +(await klines(t.market, "1m", now - 120000, 5)).at(-1)[4];
  }
}
function build(error) {
  const now = Date.now(), b = replay(rec.events, bars, now, Object.fromEntries(Object.entries(days).map(([m, d]) => [m, { ...d, big: d.big.concat(d.today ?? []) }])));
  S = { ...b, error, at: now, started: rec.events.length > 0, evidence: EVIDENCE, kinds: KINDS, tfs: Object.keys(TF), markets: Object.keys(MARKETS), trades: [...b.trades, ...rec.trades.map((t) => (t.closed ? t : { ...t, open: value(t, last[t.market] ?? t.entry, now) }))] };
}
async function post(path, body) {
  if (path === "settings") rec = await api("flow-save", { act: "settings", set: { ...S.set, ...body }, ...("on" in body ? {} : { keep: true }) });
  else if (path === "close") { const t = S.trades.find((x) => x.id === body.id), now = Date.now(), price = +(await klines(t.market, "1m", now - 120000, 5)).at(-1)[4];
    rec = await api("flow-save", t.by === "bot" ? { act: "closebot", id: t.id, price } : { act: "done", id: t.id, why: "closed by hand", exit: price, closed: now, result: +value(t, price, now).toFixed(2) }); }
  else rec = await api("flow-save", { act: "result", ...body });
  await load();
}
const say = (s) => ($("msg").textContent = s);
const act = (path, body, done) => post(path, body).then(() => done && say(done)).catch((e) => say(e.message + "."));
const row = (cells, tag = "td") => { const r = el("tr"); cells.forEach((c) => { const n = c && typeof c === "object" && !(c instanceof Node), d = el(tag, n ? c.n : c instanceof Node ? null : c, n ? "n" : ""); if (c instanceof Node) d.append(c); r.append(d); }); return r; };

function form() {
  const pick = (id, items, on, tap) => $(id).replaceChildren(...items.map((x) => { const b = el("button", x); b.type = "button"; b.setAttribute("aria-pressed", String(on(x))); b.onclick = () => { tap(x); form(); }; return b; }));
  pick("tf", S.tfs, (x) => draft.tf === x, (x) => (draft.tf = x));
  const box = (id, items, key, name, side) => $(id).replaceChildren(...items.map((x) => { const l = el("label", null, "c"), i = el("input"); i.type = "checkbox"; i.checked = draft[key].includes(x); i.onchange = () => { draft[key] = items.filter((y) => (y === x ? i.checked : draft[key].includes(y))); form(); }; l.append(i, el("span", name(x)), el("span", side(x), "dim")); return l; }));
  box("kd", S.kinds, "kinds", (x) => KIND[x], (k) => (draft.markets.length ? draft.markets : ["BTC", "Gold"]).map((m) => { const e = S.evidence[`${m}:${draft.tf}:${k}`]; return e === undefined ? "" : `${m} ${money(e * 10)}`; }).filter(Boolean).join(" · "));
  const tested = (rule) => S.markets.filter((m) => ruleRecord(rule, m)), made = (rule) => (m) => { const q = ruleRecord(rule, m); return `${money(q.avg * 10)} · ${q.n} trades`; };
  box("bb", tested("bubble"), "bubbles", (x) => MARKETS[x].name, made("bubble"));
  const same = (p) => ["zones", "bubbles", "kinds"].every((k) => [...draft[k]].sort().join() === [...p[k]].sort().join()), on = Object.keys(PRESETS).find((k) => same(PRESETS[k][1]));
  pick("ps", [...Object.keys(PRESETS), "Your own mix"], (x) => x === (on ?? "Your own mix"), (x) => PRESETS[x] && Object.assign(draft, structuredClone(PRESETS[x][1]))); $("pd").textContent = on ? PRESETS[on][0] : "Any rule on any market below. Each line shows what it made in our test.";
  box("mk", S.markets.filter((m) => m === "BTC" || m === "Gold"), "markets", (x) => (x === "BTC" ? "Bitcoin" : x), () => "");
  box("zn", tested("zone"), "zones", (x) => MARKETS[x].name, made("zone"));
}
$("f").onsubmit = (e) => { e.preventDefault(); act("settings", { ...draft, ...Object.fromEntries(["wallet", "risk", "dayLimit", "maxFall"].map((k) => [k, +$(k).value])) }, "Settings saved."); };
$("go").onclick = () => act("settings", { on: !S.set.on });

const weekOf = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return +d; };
const group = (list, key) => { const m = new Map(); for (const t of list) { const k = key(t); (m.get(k) ?? m.set(k, []).get(k)).push(t); } return m; };
const line = (name, l) => [name, { n: l.length }, { n: Math.round((100 * l.filter((t) => t.result > 0).length) / l.length) + "%" }, { n: money(l.reduce((s, t) => s + t.result, 0)) }, { n: money(l.reduce((s, t) => s + t.r, 0) / l.length) }];

// ---- the three trade lists ----
const RULE = { zones: "Zones rule", bubbles: "Bubble at a zone" }, tone = (n) => (n > 0 ? "up" : n < 0 ? "dn" : ""), clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const px = (m, v) => v.toLocaleString("en-US", { minimumFractionDigits: MARKETS[m].dec, maximumFractionDigits: MARKETS[m].dec });
const put = (p, ...k) => { p.append(...k.filter(Boolean)); return p; }, chip = (d) => el("span", d > 0 ? "▲ Buy" : "▼ Sell", "side"), timesRisk = (r) => `${r < 0 ? "−" : "+"}${Math.abs(r).toFixed(1)}× the risk`;
const from = (t) => (t.by === "bot" ? [RULE[t.rule] ?? "Label", t.reason].filter((x, i, a) => a.indexOf(x) === i).join(" · ") : "My trade · " + t.reason), left = (ms) => { const m = Math.max(1, Math.ceil(ms / 6e4)); return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`; };
const title = (t, text) => put(el("div"), put(el("div", null, "nm"), el("span", MARKETS[t.market].name), chip(t.dir)), el("span", text, "sub"));
const facts = (list) => put(el("dl"), ...list.map(([a, b, c]) => put(el("div"), el("dt", a), el("dd", b, c))));
function openCard(t, now) {
  const p = t.by === "bot" ? S.price[t.market] : last[t.market], atStop = value(t, t.stop, now), b = el("button", "Close now", "s"); b.type = "button"; b.onclick = () => act("close", { id: t.id });
  return put(el("article", null, "card"), put(el("div", null, "top"), title(t, from(t)), put(el("div", null, "res"), el("b", money(t.open), tone(t.open)), el("span", timesRisk(t.open / t.risk), "sub"))),
    facts([["Entry", px(t.market, t.entry)], ["Price now", p == null ? "Loading" : px(t.market, p)], ["Stop", px(t.market, t.stop)], ["If the stop is hit", money(atStop), tone(atStop)], ...(t.target ? [["Target", px(t.market, t.target)]] : []), ["Size", `${t.lots} lots`], ["Opened", day(t.opened)], ...(t.until ? [["Closes by", day(t.until)]] : [])]), put(el("div", null, "act"), b));
}
/** What the bot would open when the running hour closes, if it closes like this. Same rule code as the bot, with the price now as the entry. */
function soon(now) {
  const { set } = S, out = [], wait = [], H = TF["1h"], open = S.trades.filter((t) => t.by === "bot" && !t.closed);
  for (const rule of ["zones", "bubbles"]) for (const m of set[rule] ?? []) {
    const sym = MARKETS[m].symbol, b = bars[m + "|1h"], c = b?.at(-1), d = days[m]; if (!c || !d || open.some((t) => t.market === m && t.rule === rule)) continue;
    const end = c.openTime + H; if (shut(sym, now) || shut(sym, end) || now >= end + 6e4) { wait.push({ m, rule, shut: shut(sym, now) }); continue; }
    const B = [...b.map((x) => ({ ...x })), { openTime: end, closeTime: end + H, open: c.close, high: c.close, low: c.close, close: c.close, volume: 0, delta: 0 }], x = rule === "zones" ? prepare(sym, B, d, end) : prepareBubbles(sym, B, H, d.list, d.big.concat(d.today ?? []), d.upto, end), n = x.at.get(end), s = n && (rule === "zones" ? entryAt(x, n) : bubbleEntry(x, n));
    if (s) out.push({ market: m, rule, dir: s.dir, text: s.text, price: c.close, stop: c.close - s.dir * s.dist, end }); else wait.push({ m, rule });
  }
  return { out, wait };
}
function pending(now) {
  const { set } = S, box = $("pl"), paused = -S.today >= (S.equity - S.today) * set.dayLimit / 100, none = (t) => box.replaceChildren(el("p", t, "note")), count = (n) => { $("pn").textContent = n; $("pn").className = "cnt" + (n ? " live" : ""); }; count(0); $("pt").textContent = "";
  if (who === "Mine") return none("Your own trades are saved when you enter them, so none of them wait."); if (!set.on) return none("The bot is off. It opens nothing new."); if (paused) return none("Today's loss limit is reached. The bot opens nothing new until tomorrow."); if (S.error) return none("Prices are not updating, so the next trades are not known.");
  const { out, wait } = soon(now), next = (Math.floor(now / 36e5) + 1) * 36e5; count(out.length); $("pt").textContent = `Next check ${clock(next)}, in ${left(next - now)}`;
  const names = (rule) => wait.filter((w) => w.rule === rule && !w.shut).map((w) => MARKETS[w.m].name).join(", "), rest = [...new Set(wait.filter((w) => w.shut).map((w) => MARKETS[w.m].name))].join(", ");
  const watch = [names("zones") && `Zones rule: ${names("zones")}`, names("bubbles") && `Bubble at a zone: ${names("bubbles")}`, set.kinds.length && `Labels on ${set.tf} candles: ${set.markets.map((m) => MARKETS[m].name).join(", ")}`].filter(Boolean);
  box.replaceChildren(...out.map((s) => put(el("article", null, "card"), put(el("div", null, "top"), title(s, `${RULE[s.rule]} · ${s.text}`), put(el("div", null, "res"), el("b", clock(s.end)), el("span", "opens then", "sub"))), facts([["Price now", px(s.market, s.price)], ["Stop, about", px(s.market, s.stop)]]), el("p", "Only if the hour closes like this. It can still disappear.", "sub"))),
    ...[watch.length && el("p", `${out.length ? "Also watching" : "Nothing is about to open. Watching"}. ${watch.join(". ")}.`, "note"), rest && el("p", `Market closed now: ${rest}.`, "note")].filter(Boolean));
}
function lists() {
  const now = Date.now(), mine = (t) => who === "All" || (who === "Bot") === (t.by === "bot"), L = S.trades.filter(mine), open = L.filter((t) => !t.closed).sort((a, b) => b.opened - a.opened), done = L.filter((t) => t.closed).sort((a, b) => b.closed - a.closed), sum = (l, k) => l.reduce((s, t) => s + t[k], 0);
  $("who").replaceChildren(...["All", "Bot", "Mine"].map((n) => { const b = el("button", n); b.type = "button"; b.setAttribute("aria-pressed", String(n === who)); b.onclick = () => { who = n; many = 20; lists(); }; return b; }));
  $("on").textContent = open.length; $("on").className = "cnt" + (open.length ? " live" : ""); $("os").replaceChildren(...(open.length ? ["Result now ", el("b", money(sum(open, "open")), tone(sum(open, "open")))] : []));
  $("ol").replaceChildren(...(open.length ? open.map((t) => openCard(t, now)) : [el("p", "No open trades.", "note")]));
  pending(now);
  const won = done.filter((t) => t.result > 0).length; $("cn").textContent = done.length; $("cs").replaceChildren(...(done.length ? [`${won} won, ${done.length - won} not · `, el("b", money(sum(done, "result")), tone(sum(done, "result")))] : []));
  const ul = el("ul", null, "cls"); for (const t of done.slice(0, many)) {
    const b = t.by === "me" && el("button", "Correct result", "s"); if (b) { b.type = "button"; b.onclick = () => fix(t); }
    ul.append(put(el("li"), title(t, from(t)), put(el("div"), el("span", t.exit == null ? px(t.market, t.entry) : `${px(t.market, t.entry)} → ${px(t.market, t.exit)}`), el("span", "Entry → exit", "sub")), put(el("div"), el("span", t.why[0].toUpperCase() + t.why.slice(1) + (t.fixed ? ", MT5 result" : "")), el("span", day(t.closed), "sub")), put(el("div", null, "res"), el("b", money(t.result), tone(t.result)), el("span", timesRisk(t.r), "sub")), b));
  }
  const more = done.length > many && el("button", `Show ${Math.min(20, done.length - many)} more`); if (more) { more.type = "button"; more.onclick = () => { many += 20; lists(); }; }
  $("cl").replaceChildren(...(done.length ? [ul, more].filter(Boolean) : [el("p", "No closed trades yet.", "note")]));
}

function draw() {
  const { set } = S, bot = S.trades.filter((t) => t.by === "bot"), open = bot.filter((t) => !t.closed), wk = weekOf(Date.now());
  const stale = !!S.error;
  $("bs").textContent = stale ? `Prices are not updating${S.error ? ": " + S.error : ""}` : !set.on ? "Off" : open.length ? `In ${open.length} trade${open.length > 1 ? "s" : ""}` : "Watching " + [set.kinds.length && `${set.markets.join(" and ")} for ${set.kinds.map((k) => KIND[k]).join(", ")} on ${set.tf} candles`, set.zones?.length && `${set.zones.join(" and ")} at yesterday's zones on 1h candles`, set.bubbles?.length && `${set.bubbles.join(", ")} for a big bubble at a zone (1h)`].filter(Boolean).join(", and ");
  $("go").disabled = false; $("go").textContent = set.on ? "Stop bot" : "Start bot"; $("go").className = set.on ? "" : "main";
  const week = bot.filter((t) => t.closed >= wk).reduce((s, t) => s + t.result, 0), limit = (S.equity - S.today) * set.dayLimit / 100, used = Math.max(0, -S.today);
  $("stats").replaceChildren(...[["Practice wallet", "$" + S.equity.toFixed(2)], ["Closed this week", money(week)], ["Today", money(S.today), used / limit, `Limit −$${limit.toFixed(2)}`], ["Fall from best", "$" + Math.max(0, S.peak - S.equity).toFixed(2), (S.peak - S.equity) / (S.peak * set.maxFall / 100), `Limit $${(S.peak * set.maxFall / 100).toFixed(2)}`]].map(([a, b, m, note]) => { const d = el("div"); d.append(el("h3", a), el("b", b)); if (note) { const r = el("div", null, "meter"), i = el("i"); i.style.width = Math.min(100, Math.max(0, m * 100)) + "%"; r.append(i); d.append(el("span", note, "dim"), r); } return d; }));
  const done = bot.filter((t) => t.closed).sort((a, b) => a.closed - b.closed), pts = [set.wallet]; for (const t of done) pts.push(pts.at(-1) + t.result);
  const svg = $("eq"), W = svg.clientWidth || 600, lo = Math.min(...pts), hi = Math.max(...pts), y = (v) => 8 + ((hi - v) / (hi - lo || 1)) * 104, x = (i) => 4 + (i / Math.max(1, pts.length - 1)) * (W - 12);
  svg.toggleAttribute("hidden", !done.length); svg.setAttribute("viewBox", `0 0 ${W} 120`); svg.replaceChildren(); const ns = (t, a) => { const e = document.createElementNS("http://www.w3.org/2000/svg", t); for (const k in a) e.setAttribute(k, a[k]); svg.append(e); return e; };
  ns("line", { x1: 0, x2: W, y1: y(set.wallet), y2: y(set.wallet), stroke: "#474D57" }); ns("polyline", { points: pts.map((v, i) => `${x(i)},${y(v)}`).join(" "), fill: "none", stroke: "#A78BFA", "stroke-width": 2, "stroke-linejoin": "round" }); ns("circle", { cx: x(pts.length - 1), cy: y(pts.at(-1)), r: 4, fill: "#A78BFA" });
  $("eqd").textContent = done.length ? `${done.length} closed. Lowest $${lo.toFixed(2)}, highest $${hi.toFixed(2)}, start $${set.wallet}.` : "Starts with the first closed trade.";

  lists();

  const own = S.trades.filter((t) => t.by === "me" && t.closed), src = own.length ? own : done, head = (a) => row([a, { n: "Trades" }, { n: "Won" }, { n: "Result" }, { n: "Average per $1 risked" }], "th");
  const weeks = [...group(src, (t) => weekOf(t.closed))].sort((a, b) => b[0] - a[0]).slice(0, 8);
  $("wk").replaceChildren(...(src.length ? [head("Week from"), ...weeks.map(([w, l]) => row(line(new Date(w).toLocaleDateString("en-GB", { day: "numeric", month: "short" }), l)))] : []));
  const parts = [...group(src, (t) => t.reason), ...group(src, (t) => (t.dir > 0 ? "All buys" : "All sells")), ...group(src, (t) => "All " + t.market)];
  $("gr").replaceChildren(...(src.length ? [head("Group"), ...parts.map(([k, l]) => row(line(k, l)))] : []));
  const big = [...group(src, (t) => t.reason)].filter(([, l]) => l.length >= 10).map(([k, l]) => [k, l.reduce((s, t) => s + t.r, 0) / l.length]).sort((a, b) => a[1] - b[1]);
  $("tip").textContent = !src.length ? "Fills in after your first closed trade." : (own.length ? "Your own trades. " : "Bot trades, until you close your first own trade. ") + (src.length < 50 ? `${src.length} of 50 trades: too few to trust the numbers yet.` : big.length > 1 ? `Best reason: ${big.at(-1)[0]}. Weakest: ${big[0][0]}.` : "");
  $("ev").replaceChildren(...(S.events.length ? S.events.map((e) => { const l = el("li"); l.append(el("span", day(e.t)), e.text); return l; }) : [el("li", "Nothing yet")]));
}
function fix(t) { $("amt").value = t.result; $("fix").showModal(); $("fix").onclose = () => { if ($("fix").returnValue === "yes" && $("amt").value !== "") act("result", { id: t.id, dollars: +$("amt").value }); $("fix").returnValue = ""; }; }
async function load() {
  if (busy) return; busy = true; let error = null;
  try { rec ??= await api("flow"); try { await refill(); await own(); } catch (e) { error = e.message; } const first = !S; build(error); if (first) { draft = structuredClone(S.set); draft.zones ??= []; draft.bubbles ??= []; delete draft.on; for (const k of ["wallet", "risk", "dayLimit", "maxFall"]) $(k).value = S.set[k]; form(); } draw(); }
  catch (e) { $("bs").textContent = e.message + "."; $("go").disabled = true; }
  finally { busy = false; }
}
const shown = () => { for (let w = window; ; w = w.parent) { if (w.document.hidden || (w.frameElement && w.frameElement.offsetParent === null && getComputedStyle(w.frameElement).position !== "fixed") || w.frameElement?.hidden) return false; if (w === w.parent) return true; } };
$("back").onclick = (e) => { if (window.parent !== window) { e.preventDefault(); parent.postMessage("chart", location.origin); } };
addEventListener("message", (e) => { if (e.origin === location.origin && e.data === "reload") { rec = null; load(); } });
load(); setInterval(() => shown() && load(), 30000); // our own server is asked once per visit; the rest is Binance
