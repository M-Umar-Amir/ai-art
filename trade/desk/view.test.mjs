import assert from "node:assert"; import { state, sums, byRule, curve, signals } from "./view.js";
const now = Date.UTC(2026, 11, 30, 12), t = (d) => new Date(now - d * 864e5).toISOString(), D = (d, pl, rule = "will") => ({ closed_at: t(d), pl, rule, mk: "NASDAQ", side: "BUY", how: "tp" });
const r = { at: t(0), acct: { balance: 2030, status: "running" }, rules: { big: 1, will: 0.5 }, deals: [D(1, 20), D(3, -10, "openS"), D(20, 15), D(40, 5, "big")], pos: [{ opened_at: t(0.1), mk: "BTC", rule: "big", pl: 1 }], ord: [], skips: [{ at: t(2), mk: "ETH", rule: "big", why: "weekend" }] };
assert.equal(state(null, now).kind, "none"); assert.equal(state(r, now).kind, "on"); assert.equal(state(r, now + 21 * 6e4).kind, "late"); assert.equal(state({ ...r, acct: { status: "day loss limit" } }, now).kind, "off");
const s = sums(r, now); assert.equal(s.week, 20); assert.equal(s.month, 25); assert.ok(Math.abs(s.weekPct - (100 * 20) / 2010) < 1e-9);
const b = Object.fromEntries(byRule(r).map((x) => [x.k, x])); assert.equal(b.open.n, 1); assert.equal(b.will.net, 35); assert.equal(b.big.risk, 1); assert.equal(b.dip.risk, 0);
const c = curve(r); assert.equal(c[0].v, 2000); assert.equal(c.at(-1).v, 2030); assert.ok(c.every((p, i) => !i || p.t >= c[i - 1].t));
const g = signals(r); assert.equal(g.length, 6); assert.equal(g[0].kind, "open"); assert.ok(g.every((x, i) => !i || x.at <= g[i - 1].at)); console.log("view.test.mjs ok");
