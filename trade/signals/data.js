// Candles for the Signals tab, straight from Binance's public data into this browser. Nothing goes through our own server.
import { get } from "../flow/feed.js"; import { MARKETS } from "../flow/markets.js"; import { dayProfiles, dayOf, todayBig, minutes, BACK } from "../flow/zones.js"; import { STYLES, OFFER } from "./engine.js"; import { PICKS } from "./score.js";
const KEEP = (ms) => (ms < 36e5 ? 2 : 1000); // the 200-candle average needs a long run-up to match the test; 5-minute candles only give the latest price
const LOAD = { scalp: STYLES.scalp, ...OFFER };
// Requests a minute for this tab. Binance allows 2,400 and the chart may use 1,400, so less when the chart is open as well.
const cap = () => (document.getElementById("ff")?.src ? 800 : 1200);
const candle = (x) => ({ openTime: x[0], open: +x[1], high: +x[2], low: +x[3], close: +x[4], volume: +x[5], delta: 2 * x[9] - x[5] });
export const ORDER = [...PICKS, ...Object.keys(MARKETS).filter((m) => !PICKS.includes(m))];
export class Source {
  constructor(changed) { this.changed = changed; this.m = Object.fromEntries(ORDER.map((k) => [k, { bars: {}, at: {}, days: null, error: null }])); this.busy = false; this.order = ORDER; }
  async bars(k, style) {
    const s = this.m[k], S = STYLES[style], old = s.bars[style], now = Date.now(), miss = old ? Math.ceil((now - old.at(-1).openTime) / S.ms) + 1 : Infinity, n = Math.min(KEEP(S.ms), Math.max(2, miss));
    const got = (await get("klines", { symbol: MARKETS[k].symbol, interval: S.tf, limit: n }, n < 100 ? 1 : n < 500 ? 2 : n <= 1000 ? 5 : 10, cap())).map(candle); if (!got.length) return;
    s.bars[style] = old && got[0].openTime <= old.at(-1).openTime ? old.filter((c) => c.openTime < got[0].openTime).concat(got).slice(-KEEP(S.ms)) : got; s.at[style] = now;
  }
  async days(k) {
    const s = this.m[k], y = MARKETS[k].symbol, now = Date.now(); if (!s.fixed || s.fixed.upto !== dayOf(y, now) - 1) s.fixed = await dayProfiles(y, dayOf(y, now) - BACK, now, (q, a, b) => minutes(q, a, b, cap()));
    s.days = { ...s.fixed, big: s.fixed.big.concat(await todayBig(y, s.fixed.list, now)) }; s.dayAt = now;
  }
  /** One round: only what is out of date. Short candles every minute for the price, the rest when a candle has closed. */
  async round() {
    if (this.busy) return; this.busy = true; const late = (at, ms) => !at || Math.floor((Date.now() - 2000) / ms) > Math.floor((at - 2000) / ms);
    try {
      const fix = async (k) => { const s = this.m[k]; if (!s.dayAt || late(s.dayAt, 3e5)) try { await this.days(k); s.dayError = null; this.changed(k); } catch (e) { s.dayError = e.message; } };
      const top = this.order[0]; if (top !== ORDER[0] && !this.m[top].dayAt) try { await Promise.all(Object.keys(LOAD).map((y) => this.bars(top, y))); this.changed(top); await fix(top); } catch (e) { this.m[top].error = e.message; }
      if (!this.m[PICKS[0]].dayAt) await Promise.all(PICKS.map(async (k) => { try { await Promise.all([this.bars(k, "day"), this.bars(k, "scalp")]); await fix(k); } catch (e) { this.m[k].error = e.message; } })); // the picks are on top of the page: first visit loads them first
      for (let i = 0; i < ORDER.length; i += 4) await Promise.all(ORDER.slice(i, i + 4).map(async (k) => {
        const s = this.m[k]; let moved = false; try { for (const [style, S] of Object.entries(LOAD)) if (late(s.at[style], style === "scalp" ? 6e4 : S.ms)) { await this.bars(k, style); moved = true; } s.error = null; } catch (e) { s.error = e.message; } if (moved) this.changed(k);
      }));
      for (const k of ORDER) await fix(k);
    } finally { this.busy = false; }
  }
  /** Load this market before the others: the user came for it. */
  first(k) { if (this.m[k]) this.order = [k, ...ORDER.filter((q) => q !== k)]; }
  get ready() { return ORDER.filter((k) => this.m[k].bars.position).length; }
  get zoned() { return ORDER.filter((k) => this.m[k].days).length; }
}
