import { FlowChart } from "./flowchart.js";
import { Feed } from "./feed.js";
import { DARK } from "./lib/chart.js";
import { buildLadder, withTraded } from "./lib/ladder.js";
import { drawLadder } from "./lib/ladder-chart.js";
import { formatVolume } from "./lib/view.js";
import { Options } from "./options.js";
import { plan, SPECS } from "./plan.js";
import { api } from "./store.js";
import { zones, listOf } from "./zones.js";
import { toTimeframe, hourly, labelsFor, liveState } from "./core.js";

const MARKETS = {
  BTC: { symbol: "BTCUSDT", name: "Bitcoin", unit: "BTC", base: 5, rows: [5, 10, 25, 50], row: 10, dec: 1, half: 96, dom: [1, 5, 10], domRow: 5, big: [5, 10, 25, 50], bigUnit: 10 },
  Gold: { symbol: "XAUUSDT", name: "Gold", unit: "oz", base: 0.5, rows: [0.5, 1, 2, 5], row: 0.5, dec: 2, half: 72, dom: [0.1, 0.5, 1], domRow: 0.5, big: [10, 25, 50, 100], bigUnit: 25 },
};
const TFS = { "1m": 60000, "5m": 300000, "15m": 900000, "1h": 3600000 };
const theme = { ...DARK, background: "#0B0E11", grid: "rgba(234,236,239,.07)", text: "#EAECEF", muted: "#929AA5", up: "#0ECB81", down: "#F6465D",
  ask: "#5FE3AE", bid: "#FF8E9C", imbalanceBuy: "#0ECB81", imbalanceSell: "#F6465D", poc: "#F0A83A", accent: "#A78BFA", accentFill: "#7C3AED", crosshair: "rgba(234,236,239,.4)", font: "11px Plex, sans-serif" };
const $ = (id) => document.getElementById(id);
const S = { market: "BTC", tf: "1m", heat: true, labels: true, bubbles: true, zones: true, row: {}, dom: {}, big: {} };
try { Object.assign(S, JSON.parse(localStorage.flow || "{}")); } catch {}
if (!MARKETS[S.market]) S.market = "BTC"; if (!TFS[S.tf]) S.tf = "1m";
const save = () => (localStorage.flow = JSON.stringify(S));

await document.fonts.load("11px Plex");
const chart = new FlowChart($("chart"), { rowSize: 1, theme, absorption: { minVolume: Infinity }, onHover: hover });
let options = { levels: null, status: "connecting", series: () => [] };
const feeds = {};
let feed, cfg, reset;

function segment(id, items, value, pick) {
  $(id).replaceChildren(...items.map((x) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = x; b.setAttribute("aria-pressed", String(x === value));
    b.onclick = () => { pick(x); save(); controls(); }; return b;
  }));
}
function controls() {
  const m = MARKETS[S.market];
  segment("market", Object.keys(MARKETS), S.market, (x) => { if (x !== S.market) { S.market = x; start(); } });
  segment("tf", Object.keys(TFS), S.tf, (x) => { S.tf = x; reset = true; });
  segment("row", m.rows, S.row[S.market] ?? m.row, (x) => { S.row[S.market] = x; reset = true; });
  segment("domrow", m.dom, S.dom[S.market] ?? m.domRow, (x) => (S.dom[S.market] = x));
  segment("big", ["Auto", ...m.big], S.big[S.market] ?? "Auto", (x) => (S.big[S.market] = x));
  $("bigu").textContent = `Bubbles from (${m.unit})`; $("bigc").hidden = !S.bubbles; $("bubbles").setAttribute("aria-pressed", String(S.bubbles));
  $("zones").setAttribute("aria-pressed", String(S.zones)); $("heat").setAttribute("aria-pressed", String(S.heat)); $("labels").setAttribute("aria-pressed", String(S.labels));
}
$("zones").onclick = () => { S.zones = !S.zones; save(); controls(); };
$("heat").onclick = () => { S.heat = !S.heat; save(); controls(); };
$("bubbles").onclick = () => { S.bubbles = !S.bubbles; save(); controls(); };
$("labels").onclick = () => { S.labels = !S.labels; save(); controls(); };
$("detail").onclick = () => chart.zoomTo(118);
$("overview").onclick = () => chart.zoomTo(9);

function start() {
  // Both markets stay connected: switching is instant and both keep their heatmap and label log.
  cfg = MARKETS[S.market]; reset = true; if (!options.close) options = new Options(); feed = feeds[S.market] ??= new Feed(cfg);
  const first = feed, turn = new Promise((r) => { const t = setInterval(() => (first.lastId - first.firstId > 24000 || ["loaded", "stopped early"].includes(first.status.history)) && (clearInterval(t), r()), 1000); });
  for (const k in MARKETS) feeds[k] ??= new Feed(MARKETS[k], turn);
  chart.view = { ...chart.view, candleWidth: chart.view.candleWidth === 80 ? 118 : chart.view.candleWidth };
  feed.now?.(); // opened by hand: load its history without waiting
  window.__flow = { options, feed, feeds, chart };
  $("opt").hidden = S.market !== "BTC"; $("read").hidden = S.market === "BTC";
  $("name").textContent = `${cfg.name} · Binance futures ${cfg.symbol}`;
}

function tick() {
  if (!feed) return;
  for (const f of Object.values(feeds)) { f.flush(); f.trim(); }
  const tf = TFS[S.tf], row = S.row[S.market] ?? cfg.row, all = feed.candles(), cs = tf === 36e5 ? hourly(feed.hours, all, cfg.base, row) : toTimeframe(all, tf, cfg.base, row);
  const q = feed.book.best();
  const z = zones(cfg.symbol);
  const labels = labelsFor(cs.slice(0, -1)); // the last candle is still open
  Object.assign(chart.extra, { heat: feed.heat, heatRow: cfg.base, showHeat: S.heat, showLabels: S.labels, labels, showOrders: S.bubbles, orders: feed.orders.all(), orderMin: cfg.big.includes(S.big[S.market]) ? S.big[S.market] : null, orderUnit: cfg.bigUnit, tf, price: cs.at(-1)?.close ?? null, levels: S.market === "BTC" ? levels() : [], zones: S.zones && z ? listOf(z) : [] });
  if (cs.length) {
    chart.update(cs, row, { decimals: cfg.dec, reset });
    reset = false;
  }
  const last = cs.at(-1);
  $("price").textContent = last ? last.close.toLocaleString("en-US", { minimumFractionDigits: cfg.dec, maximumFractionDigits: cfg.dec }) : "–";
  $("spread").textContent = q ? `Spread ${(q.ask - q.bid).toFixed(cfg.dec)}` : "";
  const st = feed.status, ok = st.trades === "live" && st.book === "live";
  $("status").className = ok ? "ok" : ""; $("status").lastChild.textContent = ok ? (st.history === "loaded" ? "Live" : `Live · ${st.history.replace("loading", "history")}`) : `Trades ${st.trades} · book ${st.book}`;
  const live = liveState(cs);
  $("now").textContent = live ? live.text : "Loading history";
  $("nowd").textContent = live ? `This candle: delta ${last.delta >= 0 ? "+" : "−"}${formatVolume(Math.abs(last.delta))} ${cfg.unit}, ${Math.abs(live.ratio).toFixed(1)}× the usual size` : "Needs 21 candles";
  $("recent").replaceChildren(...labels.slice(S.market === "BTC" ? -3 : -6).reverse().map((l) => {
    const li = document.createElement("li"), a = document.createElement("span"), b = document.createElement("span"), i = document.createElement("i");
    i.className = l.dir > 0 ? "up" : "dn"; i.textContent = l.dir > 0 ? "▲" : "▼";
    a.append(i, l.text); b.textContent = `${when(l.time)} · ${l.close.toFixed(cfg.dec)}`; li.append(a, b); return li;
  }));
  $("none").hidden = labels.length > 0;
  zonePanel(z, last?.close);
  dom(cs.at(-1), q);
  optionsPanel();
}
/** Yesterday's zones from high to low, with the current price in its place between them. */
function zonePanel(z, price) {
  $("zd").textContent = !z || !price ? "" : `${price > z.vah ? "Price is above that day's value area: buyers lead." : price < z.val ? "Price is below that day's value area: sellers lead." : "Price is inside that day's value area: wait for an edge."} ${{ 1: "5-day value: rising.", "-1": "5-day value: falling.", 0: "5-day value: mixed." }[z.dir] ?? ""}`;
  $("zh").textContent = z ? `Zones from ${new Date(z.from * 864e5).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}` : "Zones from the previous day";
  const f = (n) => n.toLocaleString("en-US", { minimumFractionDigits: cfg.dec, maximumFractionDigits: cfg.dec });
  const rows = z ? listOf(z).map((l) => [l.name, l.price, false]) : []; if (z && price) rows.push(["Price now", price, true]);
  rows.sort((a, b) => b[1] - a[1]);
  $("zl").replaceChildren(...(z ? rows : [["Loading candles", null]]).map(([a, p, now]) => { const d = document.createElement("div"), t = document.createElement("dt"), v = document.createElement("dd"); t.textContent = a; v.textContent = p === null ? "" : f(p); if (now) d.className = "now"; else if (p && price) { const s = document.createElement("span"); s.className = "dim"; s.textContent = ` ${p >= price ? "+" : "−"}${(Math.abs(p / price - 1) * 100).toFixed(2)}%`; v.append(s); } d.append(t, v); return d; }));
}
const usd = (n) => "$" + Math.round(n).toLocaleString("en-US");
function levels() {
  const w = options.levels; if (!w) return [];
  return [w.callWall && { name: "Call wall", price: w.callWall.strike }, w.putWall && { name: "Put wall", price: w.putWall.strike }].filter(Boolean);
}
let shown = 0;
function optionsPanel() {
  if (S.market !== "BTC" || Date.now() - shown < 2000) return; shown = Date.now();
  const w = options.levels, rows = w ? [["Call wall (possible ceiling)", w.callWall ? usd(w.callWall.strike) : "none"], ["Put wall (possible floor)", w.putWall ? usd(w.putWall.strike) : "none"],
    ["Calmer above, wilder below", w.flip ? usd(w.flip) : "not found"], [`Usual range to ${new Date(w.next).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, w.move ? `± ${usd(w.move)}` : "–"]] : [["Status", options.status]];
  $("lv").replaceChildren(...rows.map(([a, b]) => { const d = document.createElement("div"), t = document.createElement("dt"), v = document.createElement("dd"); t.textContent = a; v.textContent = b; d.append(t, v); return d; }));
  const s = options.series(), c = $("press"), k = Math.min(2, devicePixelRatio || 1), W = c.clientWidth, H = c.clientHeight, x = c.getContext("2d");
  c.width = W * k; c.height = H * k; x.scale(k, k);
  if (s.length < 2) { $("pressd").textContent = "Loading option trades"; return; }
  const lo = Math.min(0, ...s.map((p) => p.v)), hi = Math.max(0, ...s.map((p) => p.v)), y = (v) => 4 + ((hi - v) / (hi - lo || 1)) * (H - 8), X = (i) => (i / (s.length - 1)) * (W - 8);
  x.strokeStyle = theme.grid.replace(".07", ".25"); x.beginPath(); x.moveTo(0, y(0)); x.lineTo(W, y(0)); x.stroke();
  x.strokeStyle = theme.accent; x.lineWidth = 2; x.lineJoin = "round"; x.beginPath(); s.forEach((p, i) => (i ? x.lineTo(X(i), y(p.v)) : x.moveTo(X(i), y(p.v)))); x.stroke();
  const v = s.at(-1).v; x.fillStyle = theme.accent; x.beginPath(); x.arc(X(s.length - 1), y(v), 4, 0, 7); x.fill();
  $("pressd").textContent = `Since ${clock(s[0].t)}: option buyers lean ${v >= 0 ? "up" : "down"}, ${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(0)} BTC`;
}
/** 1.5 x the average one-hour range: far enough away that normal noise does not hit it. */
function usualStop() { const h = toTimeframe(feed.candles(), 36e5, cfg.base, cfg.base).slice(1, -1).slice(-20); return h.length < 5 ? null : (1.5 * h.reduce((s, c) => s + c.high - c.low, 0)) / h.length; }
function planOut() {
  S.plan = { wallet: +$("pw").value, risk: +$("pr").value, reward: +$("pg").value }; save();
  const stop = +$("ps").value, r = plan({ market: S.market, wallet: S.plan.wallet, riskPct: S.plan.risk, stop, reward: S.plan.reward }), m = (n) => "$" + n.toFixed(2), L = [];
  if (r.error) L.push(["b", "Not ready"], ["p", r.error]);
  else if (r.share > 0.1) L.push(["b", "Skip: the stop is too tight"], ["p", `The spread alone is ${Math.round(r.share * 100)}% of it. Use at least $${(SPECS[S.market].spread * 10).toFixed(S.market === "BTC" ? 0 : 1)}.`]);
  else if (r.skip) L.push(["b", "Skip this trade"], ["p", `The smallest size (0.01 lot) would lose ${m(r.least)}, more than your limit of ${m(r.budget)}.`]);
  else {
    L.push(["b", `${r.lots.toFixed(2)} lot of ${cfg.name}`], ["p", `If the stop is hit you lose about ${m(r.loss)}. If the target is hit you gain about ${m(r.gain)}. The spread costs ${m(r.cost)}, already counted.`],
      ["p", `In MT5: stop ${stop.toFixed(cfg.dec)} from your entry price, target ${(stop * S.plan.reward).toFixed(cfg.dec)} on the other side.`], ["p", `You need to win more than ${Math.ceil(r.need * 100)} of 100 trades like this to make money.`]);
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
  $("pt").textContent = `Plan a ${cfg.name} trade`; $("pw").value = p.wallet; $("pr").value = p.risk; $("pg").value = p.reward; $("ps").value = u ? u.toFixed(S.market === "BTC" ? 0 : 1) : "";
  $("hint").textContent = `Stop filled in from recent one-hour candles. Sizes are for an XM standard account (1 lot = ${S.market === "BTC" ? "1 BTC" : "100 oz"}), spread $${SPECS[S.market].spread}. Check both in MT5.`;
  planOut(); $("plan").showModal();
};
for (const id of ["pw", "pr", "ps", "pg"]) $(id).oninput = planOut;
const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), when = (t) => (S.tf === "1h" ? new Date(t).toLocaleDateString("en-GB", { weekday: "short" }) + " " : "") + clock(t);

const dc = $("dom");
function dom(candle, q) {
  const r = dc.getBoundingClientRect(), k = Math.min(2, devicePixelRatio || 1), w = Math.round(r.width), h = Math.round(r.height);
  if (dc.width !== w * k || dc.height !== h * k) { dc.width = w * k; dc.height = h * k; }
  const x = dc.getContext("2d"); x.setTransform(k, 0, 0, k, 0, 0); x.fillStyle = "#181A20"; x.fillRect(0, 0, w, h);
  if (!q) return;
  const row = S.dom[S.market] ?? cfg.domRow, depth = Math.max(5, Math.floor((h / 18 - 1) / 2)), span = row * (depth + 2);
  const lad = buildLadder(feed.book.near(q.mid - span, q.mid + span), { rowSize: row, depth });
  drawLadder(x, lad, { x: 0, y: 0, w, h }, { ...theme, background: "#181A20" }, row < 1 ? 1 : 0);
  const b = Math.round((lad.imbalance + 1) * 50);
  $("bal").style.width = b + "%"; $("balt").textContent = `Buy orders ${b}% · sell orders ${100 - b}%`;
}

function hover(info) {
  const t = $("tip"); if (!info) { t.hidden = true; return; }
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

controls(); start();
setInterval(() => seen() && tick(), 300);
setInterval(() => { for (const f of Object.values(feeds)) { const s = f.book.sample(Date.now(), f.cfg.base, f.cfg.half); if (s) { f.heat.push(s); if (f.heat.length > 14400) f.heat.splice(0, 600); } } }, 1000);
