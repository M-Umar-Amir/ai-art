// Binance USD-M futures: public data, straight to the browser, no key.
import { buildFootprint } from "./lib/footprint.js";
import { Book, Orders, joinCandles } from "./core.js";
const REST = "https://fapi.binance.com/fapi/v1/", WS = "wss://fstream.binance.com/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Own request budget, shared by all markets: Binance allows 2,400 weight a minute. Trade history may use 600 of our 1,400, so a newly opened market never waits for it.
const spent = []; let blockedUntil = 0;
export async function get(path, params, weight = 20, cap = 1400) {
  for (;;) {
    const now = Date.now();
    while (spent.length && spent[0].t < now - 60000) spent.shift();
    if (now >= blockedUntil && spent.reduce((s, x) => s + x.w, 0) + weight <= cap) break;
    await sleep(500);
  }
  spent.push({ t: Date.now(), w: weight });
  const r = await fetch(REST + path + "?" + new URLSearchParams(params));
  if (r.status === 429 || r.status === 418) blockedUntil = Date.now() + (r.status === 418 ? 300000 : 60000);
  if (!r.ok) throw new Error("Binance " + r.status);
  return r.json();
}
const trade = (x) => ({ id: x.a, time: x.T, price: +x.p, qty: +x.q, isBuyerMaker: x.m });

const plain = (x, ms) => {
  const buy = +x[9], volume = +x[5], delta = 2 * buy - volume;
  return { openTime: x[0], closeTime: x[0] + ms, open: +x[1], high: +x[2], low: +x[3], close: +x[4], levels: [], poc: NaN, volume, buyVolume: buy, sellVolume: volume - buy, delta, minDelta: Math.min(0, delta), maxDelta: Math.max(0, delta), trades: x[8] };
};

export class Feed {
  /** `turn`: resolves when this market may load its trade history (the open market goes first). */
  constructor(cfg, turn = Promise.resolve()) {
    Object.assign(this, { cfg, turn, heat: [], base: [], bars: [], book: new Book(), dead: false, sockets: {}, pending: [], lastId: null, firstId: null, filling: false, hours: [], old: {}, gaps: 0, prepended: 0, orders: new Orders(cfg.big[0]) });
    this.status = { trades: "connecting", book: "connecting", history: "waiting" };
    this.loadBars(); this.loadHours(); // candles at once: a quiet market can take a while to send its first trade
    this.open("trades", `market/ws/${cfg.symbol.toLowerCase()}@aggTrade`, 90000, (m) => this.onTrade(m));
    this.open("book", `public/ws/${cfg.symbol.toLowerCase()}@depth@500ms`, 10000, (m) => this.onBook(m), () => { this.book.reset(); this.syncBook(); });
  }
  close() { this.dead = true; for (const s of Object.values(this.sockets)) { clearInterval(s.dog); s.ws.close(); } }

  open(name, path, quiet, onMsg, onOpen, tries = 0) {
    if (this.dead) return;
    const ws = new WebSocket(WS + path), s = (this.sockets[name] = { ws, seen: Date.now() });
    let done = false;
    const again = () => {
      if (done) return; done = true; clearInterval(s.dog); try { ws.close(); } catch {}
      if (this.dead) return;
      this.status[name] = "reconnecting"; if (name === "book") this.book.reset();
      setTimeout(() => this.open(name, path, quiet, onMsg, onOpen, tries + 1), Math.min(15000, 1000 * 2 ** tries));
    };
    // A slow DNS server can hold a connection back for many seconds, so allow more time before it opens.
    s.dog = setInterval(() => Date.now() - s.seen > (ws.readyState === 0 ? 45000 : quiet) && again(), 2000);
    ws.onopen = () => { s.seen = Date.now(); if (name === "trades") this.status.trades = "live"; onOpen?.(); };
    ws.onmessage = (e) => { if (done || this.dead) return; s.seen = Date.now(); tries = 0; onMsg(JSON.parse(e.data)); };
    ws.onclose = ws.onerror = again;
  }

  onBook(m) { if (!this.book.update(m)) this.syncBook(); }
  async syncBook() {
    if (this.syncing) return; this.syncing = true; this.status.book = "syncing"; this.book.ready = false;
    for (let n = 0; !this.dead; n++) {
      await sleep(Math.min(10000, 400 * 2 ** n));
      try { if (this.book.snapshot(await get("depth", { symbol: this.cfg.symbol, limit: 1000 }))) { this.status.book = "live"; break; } this.book.ready = false; } catch {}
    }
    this.syncing = false;
  }

  onTrade(m) {
    this.pending.push(trade(m));
    if (this.lastId === null) { this.firstId = m.a; this.lastId = m.a - 1; this.loadBars(); this.loadHours(); this.history(); }
  }
  add(list) { this.orders.add(list); if (list.length) this.base = joinCandles(this.base, buildFootprint(list, { timeframe: 60000, rowSize: this.cfg.base }), this.cfg.base); }
  /** Move received trades into candles; missing ids are fetched first so no volume is lost. */
  flush() {
    if (this.filling || !this.pending.length) return;
    const p = this.pending.filter((t) => t.id > this.lastId);
    if (!p.length) { this.pending = []; return; }
    let n = 0;
    while (n < p.length && p[n].id === this.lastId + 1 + n) n++;
    this.add(p.slice(0, n)); this.lastId += n; this.pending = p.slice(n);
    if (this.pending.length) this.fill(this.pending[0].id);
  }
  async fill(until) {
    this.filling = true; this.gaps++;
    try {
      while (this.lastId + 1 < until && !this.dead) {
        const list = (await get("aggTrades", { symbol: this.cfg.symbol, fromId: this.lastId + 1, limit: 1000 })).map(trade).filter((t) => t.id > this.lastId && t.id < until);
        if (!list.length) throw new Error("gap");
        this.add(list); this.lastId = list[list.length - 1].id;
      }
    } catch { await sleep(3000); }
    this.filling = false;
  }
  /** Finished one-hour candles (about 3 weeks) for the 1h chart: the minute candles only reach back 16 hours. */
  async loadHours() {
    for (let n = 0; n < 5 && !this.dead; n++) {
      try { const k = await get("klines", { symbol: this.cfg.symbol, interval: "1h", limit: 499 }, 2), now = Date.now(); this.hours = k.filter((x) => x[6] < now && +x[5] > 0).map((x) => plain(x, 36e5)); return; } catch { await sleep(3000); }
    }
  }
  /** Finished candles of a longer chart, loaded the first time that chart is opened. */
  async loadOld(name, ms) {
    if (this.old[name]) return; this.old[name] = [];
    try { const k = await get("klines", { symbol: this.cfg.symbol, interval: name, limit: 1000 }, 5), now = Date.now(); this.old[name] = k.filter((x) => x[6] < now && +x[5] > 0).map((x) => plain(x, ms)); } catch { setTimeout(() => delete this.old[name], 5000); }
  }
  /** Plain one-minute candles with delta (no price rows) for the time before the trade history. */
  async loadBars() {
    for (let n = 0; n < 5 && !this.dead; n++) {
      try {
        const k = await get("klines", { symbol: this.cfg.symbol, interval: "1m", limit: 1000 }, 5), now = Date.now();
        this.bars = k.filter((x) => x[6] < now && +x[5] > 0).map((x) => plain(x, 60000));
        return;
      } catch { await sleep(3000); }
    }
  }
  /** Whole list: plain candles first, then candles built from trades. The first trade-built one is partial. */
  candles() {
    const b = this.base; if (!b.length) return this.bars; if (!this.bars.length) return b;
    const has = b.length > 1 && this.bars.some((x) => x.openTime === b[0].openTime);
    return this.bars.filter((x) => x.openTime < b[0].openTime || (has && x.openTime === b[0].openTime)).concat(has ? b.slice(1) : b);
  }
  trim() { if (this.base.length > 1440) { this.base = this.base.slice(-1200); this.bars = []; this.old = {}; this.loadHours(); this.orders.trim(this.base[0].openTime); } }
  async history() {
    await Promise.race([this.turn, new Promise((r) => (this.now = r))]);
    const STEP = 4, MAX = 100;
    for (let calls = 0; calls < MAX && !this.dead; ) {
      if (this.idle) { this.status.history = "waiting"; await sleep(1000); continue; } // another market is on screen: it goes first
      this.status.history = `loading ${Math.round((calls / MAX) * 100)}%`;
      const hi = this.firstId, lo = Math.max(1, hi - STEP * 1000);
      try {
        const parts = await Promise.all(Array.from({ length: STEP }, (_, i) => get("aggTrades", { symbol: this.cfg.symbol, fromId: lo + i * 1000, limit: 1000 }, 20, 600)));
        const list = parts.flat().map(trade).filter((t) => t.id < hi);
        if (list.length !== hi - lo) throw new Error("history has holes");
        if (this.dead) return;
        const old = this.base.length;
        this.base = joinCandles(buildFootprint(list, { timeframe: 60000, rowSize: this.cfg.base }), this.base, this.cfg.base);
        this.orders.prepend(new Orders(this.cfg.big[0]).add(list));
        this.prepended += this.base.length - old; this.firstId = lo; calls += STEP; this.fails = 0;
        if (Date.now() - list[0].time > 6 * 3600e3) break;
      } catch { if ((this.fails = (this.fails || 0) + 1) > 4) { this.status.history = "stopped early"; return; } await sleep(3000); }
    }
    this.status.history = "loaded";
  }
}
