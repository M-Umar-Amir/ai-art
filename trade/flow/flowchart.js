// The library chart plus: order book heatmap behind the cells, bubbles for big orders, labels, live price, local time.
import { FootprintChart } from "./lib/chart.js";
import { fitPrice, visibleRange, xOf, yOf, clamp } from "./lib/view.js";
import { rowKey } from "./lib/footprint.js";
import { drawTools } from "./tools.js";

// One hue, dark to light: more resting size = lighter.
const STOPS = [[24, 26, 32], [59, 32, 120], [124, 58, 237], [237, 233, 254]];
const RAMP = Array.from({ length: 256 }, (_, i) => {
  const x = (i / 255) * 3, k = Math.min(2, Math.floor(x)), f = x - k;
  return STOPS[k].map((v, j) => v + (STOPS[k + 1][j] - v) * f);
});

export class FlowChart extends FootprintChart {
  extra = { heat: [], heatRow: 1, showHeat: true, labels: [], showLabels: true, orders: [], showOrders: true, orderMin: 0, orderUnit: 1, zones: [], simple: true, lines: [], rsi: null, trades: [], marks: [], drawings: [], price: null, tf: 60000 };
  off = document.createElement("canvas");

  update(candles, row, { decimals, reset = false }) {
    const n = this.candles.length, old = this.candles[0]?.openTime, atEnd = this.view.offset + this.plotWidth() / this.view.candleWidth >= n - 0.5;
    this.opts.priceDecimals = decimals;
    this.setData(candles, row, true);
    if (reset) this.autoFit = true;
    if (reset || (atEnd && candles.length !== n)) return this.toEnd();
    // Older candles were added or dropped on the left: keep the same candles on screen.
    const shift = candles[0].openTime <= old ? candles.findIndex((c) => c.openTime >= old) : 0;
    if (shift > 0) this.view = { ...this.view, offset: this.view.offset + shift };
  }
  zoomTo(w) { this.view = { ...this.view, candleWidth: w }; this.autoFit = true; this.toEnd(); }
  toEnd() { this.view = { ...this.view, offset: this.candles.length - this.plotWidth() / this.view.candleWidth + 0.25 }; this.request(); }

  draw() {
    this.heatDone = false;
    const fit = this.autoFit;
    if (fit && this.d && this.candles.length) {
      const { from, to } = visibleRange(this.view, this.candles.length, this.plotWidth());
      const v = this.candles.slice(from, to + 1);
      if (v.length) {
        const f = fitPrice(v.map((c) => c.low), v.map((c) => c.high + this.opts.rowSize), 0.22);
        const gap = Math.max(0, 12 * this.opts.rowSize - (f.top - f.bottom)) / 2;
        this.view = { ...this.view, top: f.top + gap, bottom: f.bottom - gap }; this.autoFit = false;
      }
    }
    super.draw();
    this.autoFit = fit;
  }
  drawCandle(i, mode, rowPx, maxRow, plotH) {
    if (!this.heatDone) { this.heatDone = true; if (this.extra.showHeat) this.drawHeat(plotH); }
    super.drawCandle(i, this.extra.simple ? "candle" : mode, rowPx, maxRow, plotH);
  }
  /** Time and price of a point on the chart, and back. Works past the last candle too. */
  timeAt(x) { const p = this.view.offset + x / this.view.candleWidth, n = this.candles.length, i = clamp(Math.floor(p), 0, n - 1); return this.candles[i].openTime + (p - i) * this.extra.tf; }
  xAt(t) { const c = this.candles, n = c.length; let a = 0, z = n - 1; while (a < z) { const m = (a + z + 1) >> 1; c[m].openTime <= t ? (a = m) : (z = m - 1); } const f = (t - c[a].openTime) / this.extra.tf; return xOf(this.view, a) + (a === n - 1 || t < c[0].openTime ? f : Math.min(1, f)) * this.view.candleWidth; }
  priceY(p) { return yOf(this.view, p, this.panes().plotH); }
  yPrice(y) { return this.view.top - (y / this.panes().plotH) * (this.view.top - this.view.bottom); }
  drawHeat(plotH) {
    const { heat, heatRow, tf } = this.extra, v = this.view, W = Math.ceil(this.plotWidth() / 2);
    if (!heat.length) return;
    const k0 = rowKey(v.bottom, heatRow), rows = rowKey(v.top, heatRow) - k0 + 1;
    if (rows < 1 || rows > 2000) return;
    const cols = new Array(W).fill(null), vals = [];
    let j = 0;
    for (let x = 0; x < W; x++) {
      const pos = v.offset + (x * 2 + 1) / v.candleWidth, c = this.candles[Math.floor(pos)];
      if (!c) continue;
      const t = c.openTime + (pos - Math.floor(pos)) * tf;
      while (j + 1 < heat.length && heat[j + 1].t <= t) j++;
      const s = heat[j];
      if (s.t > t || t - s.t > 4000) continue;
      cols[x] = s;
      if (x % 8 === 0) for (let r = 0; r < rows; r++) { const n = s.v[k0 + r - s.k0]; if (n > 0) vals.push(n); }
    }
    if (!vals.length) for (const s of cols) if (s) { for (const n of s.v) if (n > 0) vals.push(n); break; }
    if (!vals.length) return;
    vals.sort((a, b) => a - b);
    const top = vals[Math.floor(vals.length * 0.98)] || 1;
    this.off.width = W; this.off.height = rows;
    const o = this.off.getContext("2d"), img = o.createImageData(W, rows);
    for (let x = 0; x < W; x++) {
      const s = cols[x]; if (!s) continue;
      for (let r = 0; r < rows; r++) {
        const n = s.v[k0 + r - s.k0]; if (!(n > 0)) continue;
        const q = clamp(n / top, 0, 1), c = RAMP[Math.round(q * 255)], p = ((rows - 1 - r) * W + x) * 4;
        img.data[p] = c[0]; img.data[p + 1] = c[1]; img.data[p + 2] = c[2]; img.data[p + 3] = 40 + q * 170;
      }
    }
    o.putImageData(img, 0, 0);
    const y0 = yOf(v, (k0 + rows) * heatRow, plotH), y1 = yOf(v, k0 * heatRow, plotH);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(this.off, 0, y0, W * 2, y1 - y0);
  }
  drawProfile(plotW, plotH) {
    super.drawProfile(plotW, plotH);
    this.drawLines(plotW, plotH);
    this.drawMarks(plotW, plotH);
    this.drawOrders(plotW, plotH);
    this.drawZones(plotW, plotH);
    this.drawTrades(plotW, plotH);
    drawTools(this, plotW, plotH);
    this.drawLevels(plotW, plotH);
    if (this.extra.showLabels) this.drawLabels(plotW, plotH);
  }
  /** Indicator lines: [{ color, width, dash, v: one value per candle }]. */
  drawLines(plotW, plotH) {
    const { ctx, view: v } = this, { from, to } = visibleRange(v, this.candles.length, plotW);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip(); ctx.lineJoin = "round";
    for (const l of this.extra.lines) {
      ctx.strokeStyle = l.color; ctx.lineWidth = l.width ?? 1.5; ctx.setLineDash(l.dash ?? []); ctx.beginPath(); let on = false;
      for (let i = Math.max(0, from - 1); i <= to; i++) { const p = l.v[i]; if (p == null) { on = false; continue; } const x = xOf(v, i) + v.candleWidth / 2, y = yOf(v, p, plotH); on && !l.cut?.[i] ? ctx.lineTo(x, y) : ctx.moveTo(x, y); on = true; }
      ctx.stroke();
    }
    ctx.restore(); ctx.lineWidth = 1;
  }
  /** Big one-sided minutes, the bubbles the bot reads (single orders are only known for the last hours): a ring. */
  drawMarks(plotW, plotH) {
    const { ctx } = this, th = this.opts.theme; ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip(); ctx.lineWidth = 2;
    for (const m of this.extra.marks) { const x = this.xAt(m.t); if (x < -40 || x > plotW + 40) continue; const y = yOf(this.view, m.price, plotH), r = clamp(3 * Math.sqrt(m.size), 6, 24); ctx.strokeStyle = m.dir > 0 ? th.up : th.down; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); }
    ctx.restore(); ctx.lineWidth = 1;
  }
  /** The rule's trades: entry arrow, the stop as a stepped line, exit with its result. */
  drawTrades(plotW, plotH) {
    const { ctx } = this, th = this.opts.theme; ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip(); ctx.font = "600 11px Plex, sans-serif"; ctx.textBaseline = "middle";
    for (const t of this.extra.trades) {
      const x0 = this.xAt(t.opened), x1 = t.closed ? this.xAt(t.closed) : plotW; if (x1 < 0 || x0 > plotW) continue;
      const Y = (p) => yOf(this.view, p, plotH), c = t.dir > 0 ? th.up : th.down, y0 = Y(t.entry);
      ctx.strokeStyle = th.poc; ctx.lineWidth = 2; ctx.setLineDash([3, 3]); ctx.beginPath(); t.path.forEach(([at, p], i) => { const x = this.xAt(at); if (i) ctx.lineTo(x, Y(t.path[i - 1][1])); else ctx.moveTo(x, Y(p)); ctx.lineTo(x, Y(p)); }); ctx.lineTo(x1, Y(t.path.at(-1)[1])); ctx.stroke(); ctx.setLineDash([]);
      const chip = (s, x, y, bg, fg) => { const w = ctx.measureText(s).width + 12; x = clamp(x, 0, plotW - w); ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x, y - 9, w, 18, 4); ctx.fill(); ctx.fillStyle = fg; ctx.textAlign = "left"; ctx.fillText(s, x + 6, y + 0.5); };
      const s = t.dir > 0 ? 1 : -1; ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 - 6, y0 + s * 10); ctx.lineTo(x0 + 6, y0 + s * 10); ctx.fill();
      chip(t.dir > 0 ? "Buy" : "Sell", x0 - 16, y0 + s * 20, c, th.background);
      if (t.closed) { const y = Y(t.exit); ctx.fillStyle = th.text; ctx.beginPath(); ctx.arc(x1, y, 4, 0, 7); ctx.fill(); chip(`Out ${t.r >= 0 ? "+" : "−"}${Math.abs(t.r).toFixed(1)}× risk`, x1 + 8, y, th.text, th.background); }
    }
    ctx.restore(); ctx.lineWidth = 1;
  }
  drawCvd(from, to, plotW, top, h, mode) {
    const r = this.extra.rsi; if (!r) return super.drawCvd(from, to, plotW, top, h, this.extra.simple ? "candle" : mode);
    const { ctx, view: v } = this, th = this.opts.theme, y = (p) => top + 4 + ((100 - p) / 100) * (h - 8);
    ctx.strokeStyle = th.grid; ctx.beginPath(); ctx.moveTo(0, top - 3.5); ctx.lineTo(this.width, top - 3.5); ctx.stroke();
    ctx.save(); ctx.beginPath(); ctx.rect(0, top, plotW, h); ctx.clip(); ctx.fillStyle = th.grid; ctx.fillRect(0, y(70), plotW, y(30) - y(70));
    ctx.strokeStyle = th.accent; ctx.lineWidth = 2; ctx.beginPath(); let on = false; for (let i = Math.max(0, from - 1); i <= to; i++) { if (r[i] == null) continue; const x = xOf(v, i) + v.candleWidth / 2; on ? ctx.lineTo(x, y(r[i])) : ctx.moveTo(x, y(r[i])); on = true; } ctx.stroke(); ctx.restore(); ctx.lineWidth = 1;
    ctx.fillStyle = th.muted; ctx.textAlign = "left"; ctx.fillText(`RSI 14: ${r.at(-1)?.toFixed(0) ?? "–"}`, plotW + 6, top + 8); for (const p of [70, 30]) ctx.fillText(p, plotW + this.profileW + 6, y(p));
  }
  /** One bubble per big market order, at its time and average price. Area follows size, up to a limit. */
  drawOrders(plotW, plotH) {
    const { ctx, view: v } = this, { orders, orderMin, orderUnit, tf } = this.extra, th = this.opts.theme;
    this.bubbles = [];
    if (!this.extra.showOrders || !this.candles.length) return;
    const { from, to } = visibleRange(v, this.candles.length, plotW), at = new Map();
    for (let i = from; i <= to; i++) at.set(this.candles[i].openTime, i);
    for (const o of orders) {
      if (o.time < this.candles[from]?.openTime) continue;
      if (o.qty < (orderMin ?? 0)) continue;
      const start = Math.floor(o.time / tf) * tf, i = at.get(start); if (i === undefined) continue;
      this.bubbles.push({ o, x: xOf(v, i) + ((o.time - start) / tf) * v.candleWidth, y: yOf(v, o.price, plotH), r: clamp(5 * Math.sqrt(o.qty / orderUnit), 3, 34) });
    }
    this.bubbles.sort((a, b) => b.o.qty - a.o.qty); // small ones end up on top
    if (orderMin === null) this.bubbles.length = Math.min(this.extra.simple ? (tf >= 9e5 ? 8 : 25) : 60, this.bubbles.length); // Auto: only the largest on screen
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
    ctx.textAlign = "center"; ctx.lineWidth = 1.5; ctx.font = "600 11px Plex, sans-serif";
    for (const { o, x, y, r } of this.bubbles) {
      ctx.fillStyle = ctx.strokeStyle = o.dir > 0 ? th.up : th.down;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.globalAlpha = 0.35; ctx.fill(); ctx.globalAlpha = 1; ctx.stroke();
    }
    ctx.fillStyle = th.text;
    for (const { o, x, y, r } of this.bubbles) if (r >= 13) ctx.fillText(Math.round(o.qty), x, y + 0.5);
    ctx.restore(); ctx.font = th.font; ctx.lineWidth = 1;
  }
  /** The bubble under the cursor, smallest first. */
  orderAt(x, y) {
    if (x > this.plotWidth()) return null;
    for (let i = (this.bubbles?.length ?? 0) - 1; i >= 0; i--) { const b = this.bubbles[i]; if (Math.hypot(b.x - x, b.y - y) <= Math.max(b.r, 6)) return b.o; }
    return null;
  }
  /** Yesterday's zones: dashed lines named on the right. The nearest one above and below the screen gets an arrow. */
  drawZones(plotW, plotH) {
    const { ctx } = this, all = (this.extra.zones ?? []).map((z) => ({ ...z, y: yOf(this.view, z.price, plotH) })).sort((a, b) => a.y - b.y); if (!all.length) return;
    const ZONE = "#56B4F0", H = 18, up = all.filter((z) => z.y < 0).at(-1), dn = all.find((z) => z.y > plotH), inside = all.filter((z) => z.y >= 0 && z.y <= plotH);
    const f = (n) => n.toLocaleString("en-US", { minimumFractionDigits: this.decimals, maximumFractionDigits: this.decimals });
    ctx.save(); ctx.strokeStyle = ZONE; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
    for (const z of inside) { ctx.beginPath(); ctx.moveTo(0, z.y); ctx.lineTo(plotW, z.y); ctx.stroke(); }
    ctx.setLineDash([]); ctx.font = "600 11px Plex, sans-serif"; ctx.textAlign = "left";
    const chips = [up && { s: `↑ ${up.name} ${f(up.price)}`, y: 0 }, ...inside.map((z) => ({ s: `${z.name} ${f(z.price)}`, y: z.y })), dn && { s: `↓ ${dn.name} ${f(dn.price)}`, y: plotH }].filter(Boolean);
    let y = H / 2 + 4; for (const c of chips) { c.y = Math.max(c.y, y); y = c.y + H + 2; }
    y = plotH - H / 2 - 4; for (const c of chips.reverse()) { c.y = Math.min(c.y, y); y = c.y - H - 2; }
    for (const c of chips) { const w = ctx.measureText(c.s).width + 12, x = plotW - w - 4; ctx.fillStyle = ZONE; ctx.fillRect(x, c.y - H / 2, w, H); ctx.fillStyle = this.opts.theme.background; ctx.fillText(c.s, x + 6, c.y + 0.5); }
    ctx.restore();
  }
  /** Option walls as named lines, only when they are inside the visible prices. */
  drawLevels(plotW, plotH) {
    const { ctx } = this, th = this.opts.theme;
    for (const l of this.extra.levels ?? []) {
      const y = yOf(this.view, l.price, plotH); if (!(y > 8 && y < plotH - 8)) continue;
      ctx.strokeStyle = th.text; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke(); ctx.lineWidth = 1;
      ctx.font = "600 11px Plex, sans-serif"; const s = `${l.name} ${l.price.toLocaleString("en-US", { maximumFractionDigits: 0 })}`, w = ctx.measureText(s).width + 12;
      ctx.fillStyle = th.text; ctx.fillRect(4, y - 9, w, 18); ctx.fillStyle = th.background; ctx.textAlign = "left"; ctx.fillText(s, 10, y + 0.5); ctx.font = th.font;
    }
  }
  drawLabels(plotW, plotH) {
    const { ctx, view: v } = this, th = this.opts.theme, byTime = new Map(this.extra.labels.map((l) => [l.time, l]));
    const { from, to } = visibleRange(v, this.candles.length, plotW);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, plotH); ctx.clip();
    for (let i = from; i <= to; i++) {
      const c = this.candles[i], l = byTime.get(c.openTime); if (!l) continue;
      const cx = xOf(v, i) + v.candleWidth / 2, up = l.dir > 0, color = up ? th.up : th.down;
      const y = up ? Math.min(plotH - 26, yOf(v, c.levels.length ? c.levels[0].price : c.low, plotH) + 8) : Math.max(26, yOf(v, c.high + this.opts.rowSize, plotH) - 8), s = up ? 1 : -1;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(cx, y - s * 5); ctx.lineTo(cx + 5, y + s * 3); ctx.lineTo(cx - 5, y + s * 3); ctx.fill();
      ctx.font = `600 11px Plex, sans-serif`;
      const w = ctx.measureText(l.text).width + 12;
      if (w > v.candleWidth + 4) continue;
      const by = up ? y + 3 : y - 21;
      ctx.fillStyle = th.background; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect(cx - w / 2, by, w, 18, 4); ctx.fill(); ctx.stroke();
      ctx.fillStyle = th.text; ctx.textAlign = "center"; ctx.fillText(l.text, cx, by + 9.5);
    }
    ctx.restore(); ctx.font = th.font; ctx.lineWidth = 1;
  }
  drawTimeAxis(from, to, plotW) {
    const { ctx, view: v } = this, every = Math.max(1, Math.ceil(84 / v.candleWidth));
    ctx.fillStyle = this.opts.theme.muted; ctx.textAlign = "center";
    for (let i = from; i <= to; i++) {
      const x = xOf(v, i) + v.candleWidth / 2;
      if (i % every || x < 20 || x > plotW - 20) continue;
      ctx.fillText(new Date(this.candles[i].openTime).toLocaleString("en-GB", { ...(this.extra.tf >= 9e5 ? { weekday: "short" } : {}), hour: "2-digit", minute: "2-digit" }).replace(",", ""), x, this.height - 11);
    }
  }
  drawCrosshair(plotW, plotH) {
    const p = this.extra.price, { ctx } = this, th = this.opts.theme;
    if (p) {
      const y = yOf(this.view, p, plotH);
      if (y > 0 && y < plotH) {
        const x = plotW + this.profileW;
        ctx.strokeStyle = th.accent; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = th.accentFill; ctx.fillRect(x, y - 9, this.axisW, 18);
        ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.fillText(p.toFixed(this.decimals), x + 6, y);
      }
    }
    super.drawCrosshair(plotW, plotH);
  }
}
