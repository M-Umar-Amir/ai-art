// Turns the bot's last report (api/_lib/one.js) into what the Bot and Signals panels show. No page code here, so it can be tested.
export const RULES = { big: ["Big candle", "Bitcoin, Ethereum"], dip: ["Index dip", "6 stock indices"], open: ["Nasdaq open", "Nasdaq"], will: ["Williams breakout", "Nasdaq"], zone: ["Order-flow zones", "Gold, silver, oil"] };
/** Confidence of a trade as the bot sent it; older trades have none. */
export const sure = (v) => (v == null ? "–" : v.toFixed(1));
export const ruleKey = (r) => (r === "openS" ? "open" : r);
export const money = (n) => (n < 0 ? "−$" : "+$") + Math.abs(n).toFixed(2);
export const pct = (n) => (n < 0 ? "−" : "+") + Math.abs(n).toFixed(2) + "%";
const DAY = 864e5, dayStart = (t) => Math.floor(t / DAY) * DAY, weekStart = (t) => dayStart(t) - ((new Date(t).getUTCDay() + 6) % 7) * DAY, monthStart = (t) => Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), 1);
/** Late = no report for 20 minutes (it sends one at least every 15). */
export function state(r, now) {
  if (!r) return { kind: "none", title: "The bot has not reported yet", text: "Put EpicalOne on MetaTrader 5. The steps are in Settings." };
  const min = Math.round((now - Date.parse(r.at)) / 6e4), ago = min < 1 ? "just now" : min < 120 ? min + " min ago" : Math.round(min / 60) + " hours ago";
  if (min > 20) return { kind: "late", title: "No news from the bot", text: `Last report ${ago}. The bot does not need this website to trade, so check on the VPS that MT5 is open and Algo Trading is on. Every open trade has its stop loss at the broker.`, ago };
  if (r.acct.status !== "running") return { kind: "off", title: "Taking no new trades", text: r.acct.status[0].toUpperCase() + r.acct.status.slice(1) + ". Open trades keep their stops and exits.", ago };
  return { kind: "on", title: "Running", text: `Last report ${ago}.`, ago };
}
export function sums(r, now) {
  const w0 = weekStart(now), m0 = monthStart(now), made = (from) => r.deals.filter((d) => Date.parse(d.closed_at) >= from).reduce((s, d) => s + d.pl, 0), week = made(w0), month = made(m0), share = (x) => (100 * x) / Math.max(1, r.acct.balance - x);
  return { week, month, weekPct: share(week), monthPct: share(month) };
}
/** One line per rule: trades, won, result, profit factor. */
export function byRule(r) {
  return Object.keys(RULES).map((k) => { const x = r.deals.filter((d) => ruleKey(d.rule) === k).map((d) => d.pl), up = x.filter((v) => v > 0).reduce((a, b) => a + b, 0), dn = -x.filter((v) => v < 0).reduce((a, b) => a + b, 0);
    return { k, risk: r.rules[k] ?? 0, n: x.length, won: x.length ? (100 * x.filter((v) => v > 0).length) / x.length : null, net: up - dn, pf: dn > 0 ? up / dn : null }; });
}
/** Balance after each closed trade, worked back from today's balance (deposits are not in the report). */
export function curve(r) { let b = r.acct.balance; const out = [{ t: Date.parse(r.at), v: b }]; for (const d of r.deals) { out.push({ t: Date.parse(d.closed_at), v: b }); b -= d.pl; } if (r.deals.length) out.push({ t: Date.parse(r.deals.at(-1).closed_at) - 1, v: b }); return out.reverse(); }
/** Open, closed, waiting and skipped, newest first. */
export function signals(r) {
  const at = (x) => Date.parse(x) || 0;
  return [...r.pos.map((p) => ({ kind: "open", at: at(p.opened_at), mk: p.mk || p.symbol, rule: ruleKey(p.rule), conf: p.conf, side: p.side, price: p.open, sl: p.sl, pl: p.pl, text: "Open now", src: { ...p, kind: "open" } })), ...r.ord.map((o) => ({ kind: "open", at: at(o.placed_at), mk: o.mk || o.symbol, rule: ruleKey(o.rule), conf: o.conf, side: o.side, price: o.limit, sl: o.sl, pl: null, text: "Waiting for its price", src: { ...o, open: o.limit, kind: "wait" } })),
    ...r.deals.map((d) => ({ kind: "done", at: at(d.closed_at), mk: d.mk || d.symbol, rule: ruleKey(d.rule), conf: d.conf, side: d.side, price: d.open, exit: d.close, pl: d.pl, text: { sl: "Stop loss", tp: "Target", ea: "Closed on time by the bot", manual: "Closed by hand", stopout: "Closed by the broker: not enough margin" }[d.how] ?? "Closed", src: { ...d, kind: "done" } })),
    ...r.skips.map((s) => ({ kind: "skip", at: at(s.at), mk: s.mk, rule: ruleKey(s.rule), conf: s.conf, side: "", pl: null, text: "Skipped: " + s.why, src: { ...s, kind: "skip" } }))].sort((a, b) => b.at - a.at);
}
