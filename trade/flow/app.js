import { FlowChart } from "./flowchart.js";
import { Feed, get } from "./feed.js";
import { DARK } from "./lib/chart.js";
import { buildLadder, withTraded } from "./lib/ladder.js";
import { drawLadder } from "./lib/ladder-chart.js";
import { formatVolume } from "./lib/view.js";
import { Options, FundOptions } from "./options.js";
import { MARKETS, usOpen } from "./markets.js";
import { ruleRecord } from "../signals/score.js";
import { prepare as prepareZones, simulateZones } from "./zonerule.js";
import { plan, SPECS } from "./plan.js";
import { api } from "./store.js";
import { zones, listOf, todayBig, dayOf } from "./zones.js";
import { toTimeframe, hourly, labelsFor, liveState } from "./core.js";
import { prepareBubbles, simulate, BIG } from "./bubblerule.js";
import { Tools } from "./tools.js";
import { ema, vwap, bollinger, rsi } from "./indicators.js";
import { decimalsOf } from "./lib/footprint.js";

const TFS = { "1m": 60000, "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000 };
const VIEWS = ["Candles", "Order flow"], IND = { ema20: ["EMA 20", "#56B4F0"], ema50: ["EMA 50", "#F0A83A"], ema200: ["EMA 200", "#F472B6"], vwap: ["VWAP (day)", "#EAECEF"], bb: ["Bollinger bands", "#929AA5"], rsi: ["RSI (lower pane)", "#A78BFA"] };
const theme = { ...DARK, background: "#0C0D1A", grid: "rgba(190,184,255,.07)", text: "#EAECEF", muted: "#A3A6C2", up: "#0ECB81", down: "#F6465D",
  ask: "#5FE3AE", bid: "#FF8E9C", imbalanceBuy: "#0ECB81", imbalanceSell: "#F6465D", poc: "#F0A83A", accent: "#A78BFA", accentFill: "#7C3AED", crosshair: "rgba(234,236,239,.4)", font: "11px Plex, sans-serif" };
const $ = (id) => document.getElementById(id);
const S = { market: "BTC", tf: "1m", heat: true, labels: true, bubbles: true, zones: true, trades: true, view: "Candles", ind: { ema20: true, ema50: true }, row: {}, dom: {}, big: {}, rule: "zone", rtf: "1h" };
try { Object.assign(S, JSON.parse(localStorage.flow || "{}")); } catch {}
if (!MARKETS[S.market]) S.market = "BTC"; if (!TFS[S.tf]) S.tf = "1m"; if (!VIEWS.includes(S.view)) S.view = "Candles";
const RTF = { "30m": 1800000, "1h": 3600000, "2h": 7200000, "4h": 14400000 }, RULES = { zone: "Zones", bubble: "Big bubble" }; if (!RULES[S.rule]) S.rule = "zone"; if (!RTF[S.rtf]) S.rtf = "1h";
const save = () => (localStorage.flow = JSON.stringify(S));

await document.fonts.load("11px Plex");
const chart = new FlowChart($("chart"), { rowSize: 1, theme, absorption: { minVolume: Infinity }, onHover: hover });
let options = { levels: null, status: "connecting", series: () => [] };
const feeds = {};
let shown = 0, feed, cfg, reset, rule = null, hovered = null;

function segment(id, items, value, pick) {
  $(id).replaceChildren(...items.map((x) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = x; b.setAttribute("aria-pressed", String(x === value));
    b.onclick = () => { pick(x); save(); controls(); }; return b;
  }));
}
function controls() {
  const m = MARKETS[S.market];
  $("mname").textContent = m.name;
  $("market").replaceChildren(...[...new Set(Object.values(MARKETS).map((x) => x.group))].map((g) => {
    const d = document.createElement("div"), h = document.createElement("h2"); d.setAttribute("role", "group"); d.setAttribute("aria-label", g); h.textContent = g; d.append(h);
    for (const [k, x] of Object.entries(MARKETS)) if (x.group === g) { const b = document.createElement("button"); b.type = "button"; b.textContent = x.name; b.dataset.m = k; b.setAttribute("aria-pressed", String(k === S.market)); b.onclick = () => { $("mm").open = false; if (k === S.market) return; S.market = k; start(); save(); controls(); $("mname").focus(); }; d.append(b); }
    return d;
  }));
  segment("tf", Object.keys(TFS), S.tf, (x) => { S.tf = x; reset = true; });
  segment("row", m.rows, S.row[S.market] ?? m.row, (x) => { S.row[S.market] = x; reset = true; });
  segment("domrow", m.dom, S.dom[S.market] ?? m.domRow, (x) => (S.dom[S.market] = x));
  segment("big", ["Auto", ...m.big], S.big[S.market] ?? "Auto", (x) => (S.big[S.market] = x));
  $("bigu").textContent = `Bubbles from (${m.unit})`; $("bigc").hidden = !S.bubbles; $("bubbles").setAttribute("aria-pressed", String(S.bubbles));
  for (const k of ["zones", "heat", "labels", "trades"]) $(k).setAttribute("aria-pressed", String(!!S[k]));
  segment("view", VIEWS, S.view, (x) => { S.view = x; reset = true; chart.zoomTo(x === "Candles" ? 10 : 118); });
  const flow = S.view === "Order flow"; for (const k of ["heat", "labels", "rowc", "numc", "lbl"]) $(k).hidden = !flow;
  $("inds").replaceChildren(...Object.entries(IND).map(([k, [name, color]]) => { const b = document.createElement("button"), i = document.createElement("i"); b.type = "button"; b.className = "tog"; i.style.background = color; b.append(i, name); b.setAttribute("aria-pressed", String(!!S.ind[k])); b.onclick = () => { S.ind[k] = !S.ind[k]; save(); controls(); }; return b; }));
}
$("trades").onclick = () => { S.trades = !S.trades; save(); controls(); };
$("zones").onclick = () => { S.zones = !S.zones; save(); controls(); };
$("heat").onclick = () => { S.heat = !S.heat; save(); controls(); };
$("bubbles").onclick = () => { S.bubbles = !S.bubbles; save(); controls(); };
$("labels").onclick = () => { S.labels = !S.labels; save(); controls(); };
$("detail").onclick = () => chart.zoomTo(118);
$("overview").onclick = () => chart.zoomTo(9);

function start() {
  // The market on screen and the two before it stay connected: going back is instant and they keep their heatmap. Others start when opened.
  cfg = MARKETS[S.market]; reset = true; openOptions(); feed = feeds[S.market] ?? new Feed(cfg); delete feeds[S.market]; feeds[S.market] = feed;
  for (const k of Object.keys(feeds).slice(0, -3)) { feeds[k].close(); delete feeds[k]; }
  for (const k in feeds) feeds[k].idle = k !== S.market;
  chart.view = { ...chart.view, candleWidth: chart.view.candleWidth === 80 ? (S.view === "Candles" ? 10 : 118) : chart.view.candleWidth }; tools.open(S.market); rule = null;
  window.__flow = { options, feed, feeds, chart };
  $("opth").textContent = cfg.etf ? `${cfg.etf} options, open contracts` : `${S.market} options (Deribit)`; $("pressbox").hidden = !!cfg.etf; $("press").getContext("2d").clearRect(0, 0, 1e4, 1e4); $("pressd").textContent = ""; shown = 0;
  $("opt").hidden = !cfg.etf && cfg.group !== "Crypto"; ruleBox();
}
/** Options of the market on screen: a live connection for coins, one small record a day for the rest. */
function openOptions() {
  const want = cfg.etf ?? S.market; if (options.want === want) return; options.close?.(); if (!cfg.etf && cfg.group !== "Crypto") return void (options = { want, levels: null, status: "none", series: () => [] });
  options = cfg.etf ? new FundOptions(cfg.etf, (s) => api("flow-opt&s=" + s), cfg.symbol === cfg.etf + "USDT" ? null : ((k) => async (t) => +(await get("klines", { symbol: k, interval: "1m", startTime: Math.floor(t / 6e4) * 6e4 - 6e4, limit: 1 }, 1))[0]?.[4])(cfg.symbol)) : new Options(S.market); options.want = want;
}

function tick() {
  if (!feed) return;
  for (const f of Object.values(feeds)) { f.flush(); f.trim(); }
  const tf = TFS[S.tf], row = S.row[S.market] ?? cfg.row, all = feed.candles(), simple = S.view === "Candles";
  if (tf > 60000 && tf !== 36e5) feed.loadOld(S.tf, tf);
  const cs = tf === 60000 ? toTimeframe(all, tf, cfg.base, row) : hourly(tf === 36e5 ? feed.hours : feed.old[S.tf] ?? [], all, cfg.base, row, tf);
  const q = feed.book.best();
  const z = zones(cfg.symbol);
  const labels = simple ? [] : labelsFor(cs.slice(0, -1)); // the last candle is still open
  readRule(z, all);
  Object.assign(chart.extra, { heat: feed.heat, heatRow: cfg.base, simple, showHeat: S.heat && !simple, showLabels: S.labels, labels, ...indicators(cs), trades: S.trades && rule ? rule.trades : [], marks: S.bubbles && rule ? rule.marks : [], showOrders: S.bubbles, orders: feed.orders.all(), orderMin: cfg.big.includes(S.big[S.market]) ? S.big[S.market] : null, orderUnit: cfg.bigUnit, tf, price: cs.at(-1)?.close ?? null, levels: levels(), zones: S.zones && z ? listOf(z) : [] });
  if (cs.length) {
    chart.update(cs, row, { decimals: cfg.dec, reset });
    reset = false;
  }
  const last = cs.at(-1);
  $("price").textContent = last ? last.close.toLocaleString("en-US", { minimumFractionDigits: cfg.dec, maximumFractionDigits: cfg.dec }) : "–";
  $("spread").textContent = cfg.mt5?.x > 1 && last ? `${cfg.mt5.name.replace("Cash", "")} ≈ ${Math.round(last.close * cfg.mt5.x).toLocaleString("en-US")}` : q ? `Spread ${(q.ask - q.bid).toFixed(cfg.dec)}` : "";
  $("name").textContent = `${cfg.symbol} · ${cfg.group.startsWith("US") && !usOpen(Date.now()) ? "US market closed" : "Binance futures"}`;
  const st = feed.status, ok = st.trades === "live" && st.book === "live";
  $("status").className = ok ? "ok" : ""; $("status").lastChild.textContent = ok ? (st.history === "loaded" ? "Live" : `Live · ${st.history.replace("loading", "history")}`) : `Trades ${st.trades} · book ${st.book}`;
  legend(cs, tf);
  if (last) for (const d of tools.check(last.close)) ring(d);
  const live = liveState(cs);
  $("now").textContent = live ? live.text : "Loading history";
  $("nowd").textContent = live ? `This candle: delta ${last.delta >= 0 ? "+" : "−"}${formatVolume(Math.abs(last.delta))} ${cfg.unit}, ${Math.abs(live.ratio).toFixed(1)}× the usual size` : "Needs 21 candles";
  $("recent").replaceChildren(...labels.slice(-3).reverse().map((l) => {
    const li = document.createElement("li"), a = document.createElement("span"), b = document.createElement("span"), i = document.createElement("i");
    i.className = l.dir > 0 ? "up" : "dn"; i.textContent = l.dir > 0 ? "▲" : "▼";
    a.append(i, l.text); b.textContent = `${when(l.time)} · ${l.close.toFixed(cfg.dec)}`; li.append(a, b); return li;
  }));
  $("none").hidden = labels.length > 0;
  setupPanel(z); zonePanel(z, last?.close);
  dom(cs.at(-1), q);
  optionsPanel();
}
/** Yesterday's zones from high to low, with the current price in its place between them. */
function zonePanel(z, price) {
  $("zd").textContent = !z || !price ? "" : `${price > z.vah ? "Price is above that day's value area." : price < z.val ? "Price is below that day's value area." : "Price is inside that day's value area."}`;
  $("zh").textContent = z ? `Zones from ${new Date(z.from * 864e5).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}` : "Zones from the previous day";
  const f = (n) => n.toLocaleString("en-US", { minimumFractionDigits: cfg.dec, maximumFractionDigits: cfg.dec });
  const rows = z ? listOf(z).map((l) => [l.name, l.price, false]) : []; if (z && price) rows.push(["Price now", price, true]);
  rows.sort((a, b) => b[1] - a[1]);
  $("zl").replaceChildren(...(z ? rows : [["Loading candles", null]]).map(([a, p, now]) => { const d = document.createElement("div"), t = document.createElement("dt"), v = document.createElement("dd"); t.textContent = a; v.textContent = p === null ? "" : f(p); if (now) d.className = "now"; else if (p && price) { const s = document.createElement("span"); s.className = "dim"; s.textContent = ` ${p >= price ? "+" : "−"}${(Math.abs(p / price - 1) * 100).toFixed(2)}%`; v.append(s); } d.append(t, v); return d; }));
}
const usd = (n) => { const d = n >= 2000 ? 0 : Math.min(2, cfg.dec); return "$" + n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); };
function levels() {
  const w = options.levels; if (!w) return [];
  return [w.callWall && { name: "Call wall", price: w.callWall.strike }, w.putWall && { name: "Put wall", price: w.putWall.strike }].filter(Boolean);
}
function optionsPanel() {
  if (Date.now() - shown < 2000) return; shown = Date.now();
  const w = options.levels, rows = w ? [["Call wall (possible ceiling)", w.callWall ? usd(w.callWall.strike) : "none"], ["Put wall (possible floor)", w.putWall ? usd(w.putWall.strike) : "none"],
    ["Calmer above, wilder below", w.flip ? usd(w.flip) : "not found"], [`Usual range to ${new Date(w.next).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, w.move ? `± ${usd(w.move)}` : "–"], ...(w.ratio ? [["Open puts for each call", w.ratio.toFixed(2)]] : [])] : [["Status", options.status]];
  $("lv").replaceChildren(...rows.map(([a, b]) => { const d = document.createElement("div"), t = document.createElement("dt"), v = document.createElement("dd"); t.textContent = a; v.textContent = b; d.append(t, v); return d; }));
  $("optn").textContent = !w ? "" : cfg.etf ? `From ${new Date(options.at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "America/New_York" })}, updated once a day, turned into ${cfg.etf === cfg.symbol.replace("USDT", "") ? "this" : "the futures"} price. Places to look, not tested as a signal.` : "Places to look, not a signal."; if (cfg.etf) return;
  const s = options.series(), c = $("press"), k = Math.min(2, devicePixelRatio || 1), W = c.clientWidth, H = c.clientHeight, x = c.getContext("2d");
  c.width = W * k; c.height = H * k; x.scale(k, k);
  if (s.length < 2) { $("pressd").textContent = "Loading option trades"; return; }
  const lo = Math.min(0, ...s.map((p) => p.v)), hi = Math.max(0, ...s.map((p) => p.v)), y = (v) => 4 + ((hi - v) / (hi - lo || 1)) * (H - 8), X = (i) => (i / (s.length - 1)) * (W - 8);
  x.strokeStyle = theme.grid.replace(".07", ".25"); x.beginPath(); x.moveTo(0, y(0)); x.lineTo(W, y(0)); x.stroke();
  x.strokeStyle = theme.accent; x.lineWidth = 2; x.lineJoin = "round"; x.beginPath(); s.forEach((p, i) => (i ? x.lineTo(X(i), y(p.v)) : x.moveTo(X(i), y(p.v)))); x.stroke();
  const v = s.at(-1).v; x.fillStyle = theme.accent; x.beginPath(); x.arc(X(s.length - 1), y(v), 4, 0, 7); x.fill();
  $("pressd").textContent = `Since ${clock(s[0].t)}: option buyers lean ${v >= 0 ? "up" : "down"}, ${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(0)} ${options.unit}`;
}
/** 1.5 x the average one-hour range: far enough away that normal noise does not hit it. */
function usualStop() { const h = toTimeframe(feed.candles(), 36e5, cfg.base, cfg.base).slice(1, -1).slice(-20); return h.length < 5 ? null : (1.5 * h.reduce((s, c) => s + c.high - c.low, 0)) / h.length; }
function planOut() {
  S.plan = { wallet: +$("pw").value, risk: +$("pr").value, reward: +$("pg").value }; save();
  const stop = +$("ps").value, r = plan({ market: S.market, wallet: S.plan.wallet, riskPct: S.plan.risk, stop, reward: S.plan.reward }), m = (n) => "$" + n.toFixed(2), L = [];
  if (r.error) L.push(["b", "Not ready"], ["p", r.error]);
  else if (r.share > 0.1) L.push(["b", "Skip: the stop is too tight"], ["p", `The spread alone is ${Math.round(r.share * 100)}% of it. Use at least $${(SPECS[S.market].spread * 10).toFixed(cfg.stopDec)}.`]);
  else if (r.skip) L.push(["b", "Skip this trade"], ["p", `The smallest size (${SPECS[S.market].min} lot) would lose ${m(r.least)}, more than your limit of ${m(r.budget)}.`]);
  else {
    L.push(["b", `${r.lots.toFixed(2)} lot of ${cfg.name}`], ["p", `If the stop is hit you lose about ${m(r.loss)}. If the target is hit you gain about ${m(r.gain)}. The spread costs ${m(r.cost)}, already counted.`],
      ["p", `In MT5${cfg.mt5 ? ` (${cfg.mt5.name})` : ""}: stop ${(stop * (cfg.mt5?.x ?? 1)).toFixed(cfg.dec)} from your entry price, target ${(stop * S.plan.reward * (cfg.mt5?.x ?? 1)).toFixed(cfg.dec)} on the other side.`], ["p", `You need to win more than ${Math.ceil(r.need * 100)} of 100 trades like this to make money.`]);
  }
  $("keep").disabled = !!r.error || !!r.skip || r.share > 0.1;
  $("out").replaceChildren(...L.map(([t, s]) => { const e = document.createElement(t); e.textContent = s; return e; }));
}
let side = 0;
for (const b of document.querySelectorAll("#side button")) b.onclick = () => { side = +b.dataset.d; for (const x of document.querySelectorAll("#side button")) x.setAttribute("aria-pressed", String(x === b)); };
$("keep").onclick = async () => {
  const say = (s) => ($("kept").textContent = s), stop = +$("ps").value, entry = chart.extra.price, p = plan({ market: S.market, wallet: S.plan.wallet, riskPct: S.plan.risk, stop, reward: S.plan.reward });
  if (!side) return say("Choose Buy or Sell."); if (!$("why").value) return say("Choose a reason."); if (!entry || !p.lots) return say("No price yet. Try again in a few seconds.");
  $("keep").disabled = true;
  try { await api("flow-save", { act: "trade", market: S.market, dir: side, reason: $("why").value, entry, stop: entry - side * stop, target: entry + side * stop * S.plan.reward, lots: p.lots, risk: p.loss }); say("Saved at the current price. The journal checks its stop and target when you open it."); $("jf").contentWindow?.postMessage("reload", location.origin); }
  catch (e) { say(e.message + "."); }
  $("keep").disabled = false;
};
$("open").onclick = () => {
  $("kept").textContent = "";
  const p = S.plan ?? { wallet: 1000, risk: 1, reward: 2 }, u = usualStop();
  $("pt").textContent = `Plan a ${cfg.name} trade`; $("pw").value = p.wallet; $("pr").value = p.risk; $("pg").value = p.reward; $("ps").value = u ? u.toFixed(cfg.stopDec) : "";
  $("hint").textContent = `Stop filled in from recent one-hour candles. Sizes are for an XM standard account (1 lot = ${cfg.lotText}), spread $${SPECS[S.market].spread}.${cfg.mt5?.x > 1 ? ` MT5 shows the index: this price × about ${cfg.mt5.x}.` : ""} Check both in MT5.`;
  planOut(); $("plan").showModal();
};
for (const id of ["pw", "pr", "ps", "pg"]) $(id).oninput = planOut;
const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), when = (t) => (TFS[S.tf] >= 9e5 ? new Date(t).toLocaleDateString("en-GB", { weekday: "short" }) + " " : "") + clock(t);

const dc = $("dom");
function dom(candle, q) {
  const r = dc.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1), w = Math.round(r.width), h = Math.round(r.height);
  if (dc.width !== w * k || dc.height !== h * k) { dc.width = w * k; dc.height = h * k; }
  const x = dc.getContext("2d"); x.setTransform(k, 0, 0, k, 0, 0); x.fillStyle = "#15162A"; x.fillRect(0, 0, w, h);
  if (!q) return;
  const row = S.dom[S.market] ?? cfg.domRow, depth = Math.max(5, Math.floor((h / 18 - 1) / 2)), span = row * (depth + 2);
  const lad = buildLadder(feed.book.near(q.mid - span, q.mid + span), { rowSize: row, depth });
  drawLadder(x, lad, { x: 0, y: 0, w, h }, { ...theme, background: "#15162A" }, decimalsOf(row));
  const b = Math.round((lad.imbalance + 1) * 50);
  $("bal").style.width = b + "%"; $("balt").textContent = `Buy orders ${b}% · sell orders ${100 - b}%`;
}

function hover(info) {
  const t = $("tip"); if (!info || tools.act) { t.hidden = true; hovered = null; return; }
  if (S.view === "Candles" && !chart.orderAt(info.x, info.y)) { hovered = info.candle; t.hidden = true; return; } hovered = info.candle;
  const c = info.candle, l = chart.extra.labels.find((x) => x.time === c.openTime), f = (n) => n.toFixed(cfg.dec);
  const lines = [[`${when(c.openTime)}${l && S.labels ? " · " + l.text : ""}`], ["Open / close", `${f(c.open)} / ${f(c.close)}`], ["High / low", `${f(c.high)} / ${f(c.low)}`],
    ["Volume", `${formatVolume(c.volume)} ${cfg.unit}`], ["Delta", `${c.delta > 0 ? "+" : ""}${formatVolume(c.delta)}`]];
  if (info.level) lines.push([`At ${info.level.price}`, `${formatVolume(info.level.bid)} sold, ${formatVolume(info.level.ask)} bought`]);
  const o = chart.orderAt(info.x, info.y);
  if (o) lines.unshift([`Big market ${o.dir > 0 ? "buy" : "sell"}: ${formatVolume(o.qty)} ${cfg.unit}`], ["Average price", f(o.price)], ["Time", new Date(o.time).toLocaleTimeString("en-GB")]);
  t.replaceChildren(...lines.map((r) => { const d = document.createElement("div"); for (const s of r) { const e = document.createElement(r.length > 1 ? "span" : "b"); e.textContent = s; d.append(e); } return d; }));
  t.hidden = false; const W = $("chart").clientWidth;
  t.style.left = (info.x + 16 + t.offsetWidth > W ? info.x - t.offsetWidth - 16 : info.x + 16) + "px"; t.style.top = Math.min(info.y + 16, $("chart").clientHeight - t.offsetHeight - 8) + "px";
}

$("jl").onclick = (e) => { e.preventDefault(); const f = $("jf"); if (!f.getAttribute("src")) f.src = $("jl").href; f.hidden = false; };
addEventListener("message", (e) => { if (e.origin === location.origin && e.data === "chart") { $("jf").hidden = true; $("jl").focus(); } });

// Nobody looking for a minute (other tab, phone locked): drop every live connection. Coming back starts again.
let away = 0;
const seen = () => !document.hidden && !(window.frameElement && window.frameElement.offsetParent === null);
function pause() { for (const k in feeds) { feeds[k].close(); delete feeds[k]; } options.close?.(); options = { levels: null, status: "connecting", series: () => [] }; feed = null; }
setInterval(() => { if (seen()) { away = 0; if (!feed) start(); } else if (feed && ++away >= 30) pause(); }, 2000);
document.addEventListener("visibilitychange", () => { if (seen() && !feed) start(); });

// ---- the order-flow rule on this chart: the user picks the rule and its candle length, each choice shows its own test result ----
const pushes = {}, H = 36e5;
const say10 = (r) => (r ? `${r.avg < 0 ? "−" : "+"}$${Math.abs(r.avg * 10).toFixed(2)}` : "No test");
function ruleBox() {
  rule = null; const pick = (id, items, now, label, tap) => $(id).replaceChildren(...items.map((k) => { const b = document.createElement("button"), t = document.createElement("span"); b.type = "button"; t.textContent = label(k)[0]; b.append(t); if (label(k)[1]) { const q = document.createElement("small"), v = ruleRecord(S.rule, S.market, k); q.textContent = label(k)[1]; q.className = v ? (v.avg < 0 ? "dn" : "up") : ""; b.append(q); } b.setAttribute("aria-pressed", String(k === now)); b.onclick = () => { tap(k); save(); ruleBox(); }; return b; }));
  pick("rk", Object.keys(RULES), S.rule, (k) => [RULES[k]], (k) => (S.rule = k)); pick("rt", Object.keys(RTF), S.rtf, (k) => [k, say10(ruleRecord(S.rule, S.market, k))], (k) => (S.rtf = k));
  const r = ruleRecord(S.rule, S.market, S.rtf), best = S.rule === "zone" && S.rtf === "1h" && ["Gold", "Silver", "Oil"].includes(S.market);
  $("sn").textContent = !r ? "Not tested on this market. Use it for learning only." : `${best ? "Our tested pick. " : ""}${r.n} trades in the test, won ${r.won}%, ${say10(r)} on average for each $10 risked, after costs. ${r.avg <= 0 ? "It lost money here: do not follow it." : best ? "Nine months of data on all three markets, so still not proof." : "Not one of our picks: the result may be luck."}`;
}
function readRule(z, minutes) {
  const now = Date.now(), k = cfg.symbol, R = RTF[S.rtf], p = (pushes[k] ??= { at: 0, day: 0, big: [] }); if (S.rtf !== "1h") feed.loadOld(S.rtf, R); const old = S.rtf === "1h" ? feed.hours : feed.old[S.rtf] ?? []; if (!z || !old.length || !minutes.length) return;
  if (p.day !== z.day) Object.assign(p, { day: z.day, big: [], at: 0 });
  if (now - p.at > 25000) { p.at = now; todayBig(k, z.days, now).then((b) => { if (p.day === z.day) p.big = b; }).catch(() => (p.at = now - 20000)); }
  if (rule && now - rule.at < 2000) return;
  const bars = hourly(old, minutes, cfg.base, cfg.base, R), last = bars.at(-1), big = z.big.concat(p.big), spread = SPECS[S.market].spread, zone = S.rule === "zone";
  const run = (at) => (zone ? prepareZones(k, bars.map((c) => ({ ...c, closeTime: c.openTime + R })), { list: z.days, upto: z.day - 1 }, at) : prepareBubbles(k, bars, R, z.days, big, z.day - 1, at)), x = run(now), i = x.b.length - 1;
  rule = { at: now, zone, tf: R, trades: zone ? simulateZones(x, now, spread, R) : simulate(x, now, spread), marks: [...big.filter((m) => Math.abs(m[1]) >= BIG).reduce((o, m) => { const h = Math.floor(m[0] / H); if (!o.has(h) || Math.abs(m[1]) > o.get(h).size) o.set(h, { t: m[0] + 30000, price: (m[2] + m[3]) / 2, size: Math.abs(m[1]), dir: Math.sign(m[1]) }); return o; }, new Map()).values()], ar: x.ar[i] ?? 0, next: run(last.openTime + R).sig.get(i) ?? null, last };
}
function setupPanel(z) {
  if (!z || !rule) { $("sh").textContent = "Loading"; $("sh").className = ""; $("sr").replaceChildren(); return; }
  const f = (n) => n.toLocaleString("en-US", { minimumFractionDigits: cfg.dec, maximumFractionDigits: cfg.dec }), p = rule.last.close, near = listOf(z).sort((a, b) => Math.abs(a.price - p) - Math.abs(b.price - p))[0], e = 0.1 * rule.ar, c = rule.last, left = Math.max(1, Math.ceil((c.openTime + rule.tf - Date.now()) / 6e4));
  const at = listOf(z).find((l) => c.low <= l.price + e && c.high >= l.price - e), m = rule.marks.at(-1), here = m && m.t >= c.openTime ? m : null, t = rule.trades.at(-1), open = t && !t.closed ? t : null, n = rule.next, big = (q) => `${q.dir > 0 ? "Buy" : "Sell"} bubble, ${q.size.toFixed(0)}× a usual minute, ${new Date(q.t).toLocaleString("en-GB", { ...(Date.now() - q.t > 72e6 ? { weekday: "short" } : {}), hour: "2-digit", minute: "2-digit" })}`;
  $("sh").textContent = open ? `${open.dir > 0 ? "Buy" : "Sell"} running` : n ? `${n.d > 0 ? "Buy" : "Sell"} if the candle closes here` : at ? (rule.zone ? "At a zone, waiting for order flow" : "At a zone, waiting for a bubble") : "No setup"; $("sh").className = open || n ? ((open?.dir ?? n.d) > 0 ? "up" : "dn") : "";
  const rows = [["1. At a zone?", at ? `Yes: ${at.name.toLowerCase()}, ${f(at.price)}` : `No. Nearest: ${near.name.toLowerCase()}, ${(Math.abs(near.price / p - 1) * 100).toFixed(2)}% ${near.price > p ? "above" : "below"}`]];
  if (rule.zone) rows.push(["2. Order flow agrees?", n ? "So far yes" : "Not yet"]); else rows.push(["2. Big bubble in this candle?", here ? big(here) : m ? `No. Last: ${big(m)}` : "No"]);
  rows.push(["3. Candle closes that way?", n ? `So far yes, ${left} min left` : `Closes in ${left} min`]);
  if (open) rows.push(["Entry", f(open.entry)], ["Stop now", f(open.stop)], ["Result so far", `${(open.dir * (p - open.entry)) / open.first < 0 ? "−" : "+"}${Math.abs((p - open.entry) / open.first).toFixed(1)}× the risk`]);
  $("sr").replaceChildren(...rows.map(([a, b]) => { const d = document.createElement("div"), q = document.createElement("dt"), v = document.createElement("dd"); q.textContent = a; v.textContent = b; d.append(q, v); return d; }));
}
function indicators(cs) {
  const I = S.ind, L = []; if (cs.length < 2) return { lines: L, rsi: null }; const add = (k, v, o) => L.push({ key: k, color: IND[k][1], v, ...o });
  for (const [k, n] of [["ema20", 20], ["ema50", 50], ["ema200", 200]]) if (I[k]) add(k, ema(cs, n));
  if (I.vwap && TFS[S.tf] <= H) { const w = vwap(cs, (t) => dayOf(cfg.symbol, t)); add("vwap", w.v, { cut: w.cut, dash: [6, 3] }); }
  if (I.bb) { const b = bollinger(cs); add("bb", b.up, { width: 1 }); add("bb", b.dn, { width: 1 }); }
  return { lines: L, rsi: I.rsi ? rsi(cs) : null };
}
function legend(cs, tf) {
  const c = hovered ? cs.find((x) => x.openTime === hovered.openTime) ?? cs.at(-1) : cs.at(-1); if (!c) return; const i = cs.indexOf(c), f = (n) => n.toFixed(cfg.dec), up = c.close >= c.open, left = Math.max(0, cs.at(-1).openTime + tf - Date.now()) / 1000, two = (n) => String(Math.floor(n)).padStart(2, "0");
  const span = (s, col) => { const e = document.createElement("span"); e.textContent = s; if (col) e.style.color = col; return e; }, a = document.createElement("div"), b = document.createElement("div"), chg = (c.close / c.open - 1) * 100;
  a.append(span(`${cfg.name} · ${S.tf}`), span(`O ${f(c.open)}  H ${f(c.high)}  L ${f(c.low)}  C ${f(c.close)}  ${chg >= 0 ? "+" : "−"}${Math.abs(chg).toFixed(2)}%`, up ? theme.up : theme.down), span(`Delta ${c.delta >= 0 ? "+" : "−"}${formatVolume(Math.abs(c.delta))}`, c.delta >= 0 ? theme.up : theme.down), span(`Closes in ${left >= 3600 ? Math.floor(left / 3600) + ":" : ""}${two((left % 3600) / 60)}:${two(left % 60)}`, theme.muted));
  const seen = new Set(); for (const l of chart.extra.lines) if (!seen.has(l.key) && l.v[i] != null) { seen.add(l.key); b.append(span(`${IND[l.key][0]} ${f(l.v[i])}`, l.color)); }
  $("leg").replaceChildren(a, b);
}

// ---- drawing tools, alerts, picture, full screen ----
let toastAt; const toast = (s) => { $("toast").textContent = s; $("toast").hidden = false; clearTimeout(toastAt); toastAt = setTimeout(() => ($("toast").hidden = true), 6000); };
const tools = new Tools(document.querySelector(".plot"), chart, (say) => { for (const b of document.querySelectorAll("#tools [data-t]")) b.setAttribute("aria-pressed", String(b.dataset.t === tools?.tool)); if (tools) { $("del").disabled = !tools.list.some((d) => d.id === chart.extra.picked); $("undo").disabled = !tools.undo.length; $("chart").style.cursor = tools.tool === "move" ? "crosshair" : "cell"; } if (say) toast(say); });
for (const b of document.querySelectorAll("#tools [data-t]")) b.onclick = () => { tools.pick(tools.tool === b.dataset.t ? "move" : b.dataset.t); if (b.dataset.t === "alert" && "Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {}); };
$("del").onclick = () => tools.remove(); $("undo").onclick = () => tools.back();
$("snap").onclick = () => $("chart").toBlob((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = `${cfg.name}-${S.tf}-${new Date().toISOString().slice(0, 16).replace(":", "")}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); });
$("full").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => toast("Full screen is not available here."));
addEventListener("keydown", (e) => { if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || $("plan").open || !$("jf").hidden) return; if (e.key === "Escape") tools.pick("move"); else if (e.key === "Delete" || e.key === "Backspace") tools.remove(); else if (e.key === "z" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); tools.back(); } });
addEventListener("pointerdown", (e) => { for (const d of document.querySelectorAll("details.menu[open]")) if (!d.contains(e.target)) d.open = false; });
let sound;
function ring(d) {
  const s = `${cfg.name} reached ${d.a.p.toFixed(cfg.dec)}`; toast(s);
  try { sound ??= new AudioContext(); for (const k of [0, 0.25]) { const o = sound.createOscillator(), g = sound.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.2, sound.currentTime + k); g.gain.exponentialRampToValueAtTime(0.001, sound.currentTime + k + 0.2); o.connect(g).connect(sound.destination); o.start(sound.currentTime + k); o.stop(sound.currentTime + k + 0.2); } } catch {}
  try { if (Notification.permission === "granted") new Notification(s); } catch {}
}

controls(); start();
setInterval(() => seen() && tick(), 300);
setInterval(() => { for (const f of Object.values(feeds)) { const s = f.book.sample(Date.now(), f.cfg.base, f.cfg.half); if (s) { f.heat.push(s); if (f.heat.length > 14400) f.heat.splice(0, 600); } } }, 1000);
