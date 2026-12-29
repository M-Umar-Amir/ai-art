// Drawing tools and price alerts, as on TradingView. Drawings are kept in this browser, per market, by time and price,
// so they stay in place on every candle length. Nothing is sent to our server.
import { clamp } from "./lib/view.js";
export const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], ONE = ["line", "alert"];
const COLOR = { trend: "#EAECEF", line: "#EAECEF", box: "#A78BFA", fib: "#F0A83A", alert: "#F0A83A", measure: "#A78BFA" };
const price = (chart, p) => p.toLocaleString("en-US", { minimumFractionDigits: chart.decimals, maximumFractionDigits: chart.decimals });

export function drawTools(chart, W, H) {
  const { ctx } = chart, th = chart.opts.theme; if (!chart.candles.length) return;
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip(); ctx.font = "600 11px Plex, sans-serif"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
  const chip = (s, x, y, bg, fg = th.background) => { const w = ctx.measureText(s).width + 12; x = clamp(x, 0, W - w); y = clamp(y, 10, H - 10); ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x, y - 9, w, 18, 4); ctx.fill(); ctx.fillStyle = fg; ctx.fillText(s, x + 6, y + 0.5); };
  for (const d of chart.extra.drawings) {
    const c = COLOR[d.type], ax = chart.xAt(d.a.t), ay = chart.priceY(d.a.p), bx = d.b ? chart.xAt(d.b.t) : 0, by = d.b ? chart.priceY(d.b.p) : 0, on = d.id === chart.extra.picked, l = Math.min(ax, bx), r = Math.max(ax, bx);
    ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = on ? 2.5 : 1.5; ctx.setLineDash(d.type === "alert" ? [6, 4] : []);
    if (ONE.includes(d.type)) { ctx.strokeStyle = d.done ? th.muted : c; ctx.beginPath(); ctx.moveTo(0, ay); ctx.lineTo(W, ay); ctx.stroke(); ctx.setLineDash([]); chip(d.type === "alert" ? `${d.done ? "Alert reached" : "Alert"} ${price(chart, d.a.p)}` : price(chart, d.a.p), 4, ay, d.done ? th.muted : c); }
    else if (d.type === "trend") { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
    else if (d.type === "box") { ctx.globalAlpha = 0.16; ctx.fillRect(l, Math.min(ay, by), r - l, Math.abs(by - ay)); ctx.globalAlpha = 1; ctx.strokeRect(l, Math.min(ay, by), r - l, Math.abs(by - ay)); }
    else if (d.type === "fib") { ctx.setLineDash([3, 3]); ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]); for (const f of FIB) { const p = d.b.p + (d.a.p - d.b.p) * f, y = chart.priceY(p); ctx.beginPath(); ctx.moveTo(l, y); ctx.lineTo(Math.max(r, l + 120), y); ctx.stroke(); ctx.fillText(`${(f * 100).toFixed(1).replace(".0", "")}%  ${price(chart, p)}`, l + 4, y - 8); } }
    else if (d.type === "measure") { ctx.globalAlpha = 0.16; ctx.fillStyle = d.b.p >= d.a.p ? th.up : th.down; ctx.fillRect(l, Math.min(ay, by), r - l, Math.abs(by - ay)); ctx.globalAlpha = 1; const x = d.b.p - d.a.p, m = Math.abs(d.b.t - d.a.t) / 6e4; chip(`${x >= 0 ? "+" : "−"}${price(chart, Math.abs(x))}  (${x >= 0 ? "+" : "−"}${Math.abs((x / d.a.p) * 100).toFixed(2)}%)  ${m < 60 ? Math.round(m) + " min" : m < 2880 ? (m / 60).toFixed(1) + " hours" : (m / 1440).toFixed(1) + " days"}`, l, by + (x >= 0 ? -14 : 14), th.text); }
    ctx.setLineDash([]);
    if (on) for (const [x, y] of ONE.includes(d.type) ? [[W / 2, ay]] : [[ax, ay], [bx, by]]) { ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fillStyle = th.background; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.stroke(); }
  }
  ctx.restore(); ctx.lineWidth = 1; ctx.font = th.font;
}
const seg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, k = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1); return Math.hypot(px - ax - k * dx, py - ay - k * dy); };
/** Which part of a drawing is under the pointer: "a", "b" (ends), "all" or null. */
function hit(chart, d, x, y, R) {
  const ay = chart.priceY(d.a.p); if (ONE.includes(d.type)) return Math.abs(y - ay) <= R ? "all" : null;
  const ax = chart.xAt(d.a.t), bx = chart.xAt(d.b.t), by = chart.priceY(d.b.p);
  if (Math.hypot(x - ax, y - ay) <= R + 4) return "a"; if (Math.hypot(x - bx, y - by) <= R + 4) return "b";
  if (d.type === "trend") return seg(x, y, ax, ay, bx, by) <= R ? "all" : null;
  const l = Math.min(ax, bx), r = d.type === "fib" ? Math.max(ax, bx, l + 120) : Math.max(ax, bx), t = Math.min(ay, by), b = Math.max(ay, by);
  if (d.type === "fib") return x >= l - R && x <= r + R && FIB.some((f) => Math.abs(y - (by + (ay - by) * f)) <= R) ? "all" : null;
  return [[l, t, r, t], [l, b, r, b], [l, t, l, b], [r, t, r, b]].some((s) => seg(x, y, ...s) <= R) ? "all" : null;
}
/** Pointer handling. Listens on the box around the canvas, before the chart's own drag and zoom. */
export class Tools {
  constructor(box, chart, changed) {
    Object.assign(this, { chart, changed, tool: "move", key: null, list: [], undo: [], act: null });
    const at = (e) => { const r = chart.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }, inside = (p) => p.x < chart.plotWidth() && p.y < chart.panes().plotH;
    box.addEventListener("pointerdown", (e) => {
      if (e.target !== chart.canvas || !chart.candles.length || e.button > 0) return; const p = at(e); if (!inside(p)) return; const q = this.point(p), R = e.pointerType === "touch" ? 14 : 6;
      this.list = this.list.filter((d) => d.type !== "measure");
      if (this.tool !== "move") {
        this.remember(); const d = { id: Date.now(), type: this.tool, a: q, ...(ONE.includes(this.tool) ? {} : { b: { ...q } }) }; if (d.type === "alert") d.side = q.p >= (chart.extra.price ?? q.p) ? 1 : -1;
        this.list.push(d); chart.extra.picked = d.id; this.act = { d, part: ONE.includes(d.type) ? "all" : "b", from: q, start: structuredClone(d), made: true };
      } else {
        let f = null; for (const d of [...this.list].reverse()) { const part = hit(chart, d, p.x, p.y, R); if (part) { f = { d, part }; break; } }
        chart.extra.picked = f?.d.id ?? null; this.sync(); if (!f) return; // nothing here: the chart itself moves
        this.act = { ...f, from: q, start: structuredClone(f.d) };
      }
      e.stopPropagation(); chart.canvas.setPointerCapture?.(e.pointerId); this.sync();
    }, true);
    box.addEventListener("pointermove", (e) => {
      const a = this.act; if (!a) return; e.stopPropagation(); const q = this.point(at(e)), dp = q.p - a.from.p, dt = q.t - a.from.t; if (!a.moved && !a.made) this.remember(a); a.moved = true;
      if (a.part === "all") { a.d.a = { t: a.start.a.t + dt, p: a.start.a.p + dp }; if (a.d.b) a.d.b = { t: a.start.b.t + dt, p: a.start.b.p + dp }; } else a.d[a.part] = q;
      this.sync();
    }, true);
    const up = (e) => { const a = this.act; if (!a) return; e.stopPropagation(); this.act = null; const { d } = a;
      if (a.made && d.b && Math.hypot(chart.xAt(d.b.t) - chart.xAt(d.a.t), chart.priceY(d.b.p) - chart.priceY(d.a.p)) < 6) { this.list = this.list.filter((x) => x !== d); this.undo.pop(); this.sync("Press and drag to draw it."); return; }
      if (d.type === "alert" && (a.made || a.moved)) { d.side = d.a.p >= (chart.extra.price ?? d.a.p) ? 1 : -1; d.done = false; }
      if (a.made) this.pick("move"); this.save(); this.sync(); };
    box.addEventListener("pointerup", up, true); box.addEventListener("pointercancel", up, true);
  }
  point(p) { return { t: Math.round(this.chart.timeAt(p.x)), p: this.chart.yPrice(p.y) }; }
  pick(t) { this.tool = t; this.sync(); }
  open(key) { this.key = "flow-draw-" + key; this.undo = []; this.act = null; this.chart.extra.picked = null; try { this.list = JSON.parse(localStorage[this.key]) || []; } catch { this.list = []; } this.sync(); }
  save() { try { localStorage[this.key] = JSON.stringify(this.list.filter((d) => d.type !== "measure").slice(-100)); } catch {} }
  remember(a) { this.undo.push(structuredClone(this.list.filter((d) => d.type !== "measure").map((d) => (d === a?.d ? a.start : d)))); if (this.undo.length > 30) this.undo.shift(); }
  back() { if (!this.undo.length) return; this.list = this.undo.pop(); this.chart.extra.picked = null; this.save(); this.sync(); }
  remove() { const id = this.chart.extra.picked; if (!this.list.some((d) => d.id === id)) return; this.remember(); this.list = this.list.filter((d) => d.id !== id); this.chart.extra.picked = null; this.save(); this.sync(); }
  sync(say) { this.chart.extra.drawings = this.list; this.chart.request(); this.changed(say); }
  /** Alerts the price has just reached. */
  check(p) { const hit = this.list.filter((d) => d.type === "alert" && !d.done && !(this.act?.d === d) && d.side * (p - d.a.p) >= 0); if (hit.length) { for (const d of hit) d.done = true; this.save(); this.sync(); } return hit; }
}
