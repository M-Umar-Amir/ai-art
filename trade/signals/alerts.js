// Phone alerts for every signal (1 Jan 2027). Pure: which candles are due, which signals are new, and the words. Used by api/_lib/sigalert.mjs.
import { scan, ticket, STYLES, OFFER, MARKETS } from "./scan.js";
import { level } from "./score.js";
export const LEVELS = { all: 0, medium: 6, high: 8, off: Infinity };
export const SINGLE = 8; // at most this many alerts of their own in one check; the others share a list, so none is left out
const LINES = 10;
/** The last candle close of this style, in ms. */
export const lastClose = (style, now) => Math.floor(now / STYLES[style].ms) * STYLES[style].ms;
/** Styles of this market with a candle that closed since the last check. */
export const due = (marks, market, now) => Object.keys(OFFER).filter((y) => (marks[`${market}:${y}`] ?? 0) < lastClose(y, now));
/** Signals of finished candles after the mark. Older than one candle: too late to act on, so no alert. */
export function fresh(market, bars, days, marks, now) {
  return scan(market, bars, days, now).filter((s) => { const m = marks[`${market}:${s.style}`]; return m !== undefined && s.t > m && s.t > now - STYLES[s.style].ms - 6e4; });
}
const num = (v, dec) => v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
export const link = (s) => "/trade?tab=signals&s=" + encodeURIComponent(s.id);
const word = (s) => (s.d > 0 ? "Buy" : "Sell"), name = (s) => MARKETS[s.market].name, NOTE = { shut: "Market closed now. ", run: "Price has already moved. ", done: "Already finished. ", now: "" };
export function single(s) {
  const t = ticket({ ...s, price: s.entry }, 2000, 1);
  return { title: `${name(s)} · ${word(s)} · ${s.conf.toFixed(1)} ${level(s.conf).toLowerCase()} confidence`, tag: s.id, data: { url: link(s) }, ttl: Math.min(4 * 36e5, Math.max(9e5, STYLES[s.style].ms)),
    body: `${NOTE[s.state]}Entry ${num(t.entry, t.dec)}, stop ${num(t.stop, t.dec)}, target ${num(t.target, t.dec)}. ${s.name}, ${STYLES[s.style].name.toLowerCase()} (${STYLES[s.style].tf})` };
}
/** Every signal at or above the chosen level, best first: the first ones alone, the rest as lists. */
export function messages(list, min, now) {
  const L = list.filter((s) => s.conf >= min).sort((a, b) => b.conf - a.conf || a.id.localeCompare(b.id)), n = L.length <= SINGLE + 1 ? L.length : SINGLE, out = L.slice(0, n).map(single);
  for (let i = n; i < L.length; i += LINES) { const g = L.slice(i, i + LINES); out.push({ title: `${g.length} more signals`, tag: `more-${now}-${i}`, ttl: 9e5, data: { url: "/trade?tab=signals&all=1" }, body: g.map((s) => `${name(s)} ${word(s).toLowerCase()} ${s.conf.toFixed(1)} (${STYLES[s.style].tf})`).join("\n") }); }
  return out;
}
