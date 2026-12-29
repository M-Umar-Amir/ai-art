// Coin options from Deribit (free, public) and US fund options through our own server once a day (etfoptions.js): where the big open contracts sit, and which way option takers are leaning.
const YEAR = 31536e6, cdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), p = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return x >= 0 ? 1 - p : p; };
const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
/** "BTC-29JAN27-90000-C" -> { expiry, strike, call }; options expire at 08:00 UTC. */
export function parseName(name) {
  const m = /^(?:BTC|ETH)-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-([CP])$/.exec(name);
  return m ? { expiry: Date.UTC(2000 + +m[3], MON[m[2]], +m[1], 8), strike: +m[4], call: m[5] === "C" } : null;
}
const d1 = (F, K, v, T) => (Math.log(F / K) + (v * v * T) / 2) / (v * Math.sqrt(T));
export const delta = (F, K, v, T, call) => cdf(d1(F, K, v, T)) - (call ? 0 : 1);
export const gamma = (F, K, v, T) => Math.exp(-(d1(F, K, v, T) ** 2) / 2) / Math.sqrt(2 * Math.PI) / (F * v * Math.sqrt(T));

/** Walls and the calm/wild switch level, from contracts expiring within 45 days. */
export function walls(rows, now) {
  const list = []; let spot = 0;
  for (const r of rows) {
    const p = parseName(r.instrument_name); if (!p) continue;
    spot = r.estimated_delivery_price || spot;
    const T = (p.expiry - now) / YEAR, v = (r.mark_iv || 0) / 100;
    if (T > 0 && T <= 45 / 365 && v > 0 && r.open_interest > 0) list.push({ ...p, T, v, oi: r.open_interest, F: r.underlying_price });
  }
  return wallsOf(list, spot);
}
/** list: [{ expiry, strike, call, v: volatility, T: years left, oi: open contracts, F: price }] */
export function wallsOf(list, spot) {
  if (!list.length || !spot) return null;
  const strikes = new Map();
  for (const x of list) {
    const g = gamma(x.F, x.strike, x.v, x.T) * x.oi * x.F * x.F * 0.01, s = strikes.get(x.strike) ?? { strike: x.strike, call: 0, put: 0, callOi: 0, putOi: 0 };
    if (x.call) { s.call += g; s.callOi += x.oi; } else { s.put += g; s.putOi += x.oi; }
    strikes.set(x.strike, s);
  }
  const all = [...strikes.values()], top = (a, k) => a.reduce((b, x) => (x[k] > (b?.[k] ?? 0) ? x : b), null);
  // Usual assumption, not a fact: market makers are long the calls and short the puts.
  const net = (S) => list.reduce((s, x) => s + (x.call ? 1 : -1) * gamma((x.F * S) / spot, x.strike, x.v, x.T) * x.oi * S * S * 0.01, 0);
  let flip = null, prev = null;
  for (let i = -100; i <= 100; i++) { const S = spot * (1 + i / 500), n = net(S); if (prev && Math.sign(n) !== Math.sign(prev.n)) { const z = prev.S + ((S - prev.S) * prev.n) / (prev.n - n); if (flip === null || Math.abs(z - spot) < Math.abs(flip - spot)) flip = z; } prev = { S, n }; }
  // Expected move by the next expiry at least 12 hours away, from the volatility nearest the price.
  const next = Math.min(...list.filter((x) => x.T > 0.5 / 365).map((x) => x.expiry)), atm = list.filter((x) => x.expiry === next).sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0];
  return { spot, callWall: top(all.filter((s) => s.strike >= spot), "call"), putWall: top(all.filter((s) => s.strike <= spot), "put"), net: net(spot), flip, next, move: atm ? spot * atm.v * Math.sqrt(atm.T) : null, used: list.length };
}

/** One option trade as BTC of price exposure bought (+) or sold (-) by the side that crossed the spread. */
export function pressure(t) {
  const p = parseName(t.instrument_name); if (!p) return 0;
  const T = Math.max((p.expiry - t.timestamp) / YEAR, 1 / 8760 / 60), v = Math.max(0.01, (t.iv || 0) / 100);
  return (t.direction === "buy" ? 1 : -1) * delta(t.index_price, p.strike, v, T, p.call) * t.amount;
}

export class Options {
  constructor(coin = "BTC") { this.coin = coin; this.unit = coin; this.levels = null; this.trades = new Map(); this.status = "connecting"; this.connect(0); }
  close() { this.dead = true; this.stop?.(); }
  connect(tries) {
    if (this.dead) return;
    const ws = new WebSocket("wss://www.deribit.com/ws/api/v2"), wait = new Map(); let id = 0, seen = Date.now(), over = false, timers = [];
    const ask = (method, params) => new Promise((ok, no) => { const n = ++id; wait.set(n, [ok, no]); ws.send(JSON.stringify({ jsonrpc: "2.0", id: n, method: "public/" + method, params })); });
    const end = () => { if (over) return; over = true; timers.forEach(clearInterval); for (const [, no] of wait.values()) no(new Error("closed")); try { ws.close(); } catch {} this.status = "reconnecting"; setTimeout(() => this.connect(tries + 1), Math.min(30000, 1000 * 2 ** tries)); };
    this.stop = end;
    timers.push(setInterval(() => Date.now() - seen > (ws.readyState === 0 ? 45000 : 60000) && end(), 5000));
    ws.onclose = ws.onerror = end;
    ws.onmessage = (e) => {
      seen = Date.now(); const m = JSON.parse(e.data);
      if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w?.[1](new Error(m.error.message)) : w?.[0](m.result); }
      else if (m.method === "subscription") this.add(m.params.data);
    };
    const book = async () => { try { this.levels = walls(await ask("get_book_summary_by_currency", { currency: this.coin, kind: "option" }), Date.now()) ?? this.levels; this.at = Date.now(); this.status = "live"; } catch {} };
    ws.onopen = async () => {
      tries = 0; seen = Date.now(); timers.push(setInterval(book, 300000), setInterval(() => ask("test", {}).catch(() => {}), 20000)); book();
      try {
        await ask("subscribe", { channels: [`trades.option.${this.coin}.100ms`] });
        let to = Date.now(); const from = to - 12 * 36e5; // last 12 hours, 1,000 trades a page
        for (let i = 0; i < 12 && to > from; i++) { const r = await ask("get_last_trades_by_currency_and_time", { currency: this.coin, kind: "option", start_timestamp: from, end_timestamp: to, count: 1000, sorting: "desc" }); this.add(r.trades); this.from = r.has_more ? r.trades.at(-1)?.timestamp : from; if (!r.has_more || !r.trades.length) break; to = r.trades.at(-1).timestamp; }
      } catch {}
    };
  }
  add(list) { for (const t of list) this.trades.set(t.trade_id, { t: t.timestamp, p: pressure(t) }); const cut = Date.now() - 24 * 36e5; if (this.trades.size > 40000) for (const [k, x] of this.trades) if (x.t < cut) this.trades.delete(k); this.line = null; }
  /** Running total in 5-minute steps over the last `hours`. */
  series(hours = 12) {
    const step = 3e5, end = Math.floor(Date.now() / step), n = (hours * 36e5) / step, b = new Array(n).fill(0);
    for (const x of this.trades.values()) { const i = n - 1 - (end - Math.floor(x.t / step)); if (i >= 0 && i < n) b[i] += x.p; }
    let s = 0; return b.map((x, i) => ({ t: (end - n + 1 + i) * step, v: (s += x) })).filter((x) => x.t >= (this.from ?? Infinity) - step);
  }
}

/** Fund options in the prices of the futures chart. d: our server's record; x: futures price / fund price at the same minute. */
export function fundWalls(d, x, now) {
  const vols = d.ex.map((e) => e[1]).filter(Boolean).sort((a, b) => a - b), mid = vols[vols.length >> 1], spot = d.px * x, list = []; let calls = 0, puts = 0;
  for (const [expiry, vol, rows] of d.ex) {
    const T = (expiry - now) / YEAR; if (T <= 0) continue; const v = Math.min(mid * 2, Math.max(mid / 2, vol || mid)); // last prices can be old: keep each expiry near the middle one
    for (const [K, c, p] of rows) { calls += c; puts += p; for (const [oi, call] of [[c, true], [p, false]]) if (oi > 0) list.push({ expiry, strike: K * x, call, T, v, oi, F: spot }); }
  }
  const w = wallsOf(list, spot); return w && { ...w, ratio: calls ? puts / calls : null };
}
/** Same face as Options, without the pressure line: Yahoo does not say who bought and who sold. */
export class FundOptions {
  /** priceAt: futures price at a time, or null when the chart shows the fund itself. */
  constructor(fund, ask, priceAt) { Object.assign(this, { fund, levels: null, status: "loading" }); this.load(ask, priceAt); this.timer = setInterval(() => this.load(ask, priceAt), 36e5); }
  close() { this.dead = true; clearInterval(this.timer); }
  series() { return []; }
  async load(ask, priceAt) {
    const key = "flow-opt-" + this.fund; let d = null; try { d = JSON.parse(localStorage[key]); } catch {}
    try {
      if (!d || Date.now() - d.got > 12 * 36e5) { d = await ask(this.fund); try { localStorage[key] = JSON.stringify(d); } catch {} }
      const p = priceAt ? await priceAt(d.at) : d.px; if (this.dead || !(p > 0)) return; this.levels = fundWalls(d, p / d.px, Date.now()); this.at = d.at; this.status = "live";
    } catch (e) { this.status = e.message || "not available"; }
  }
}
