// node --test api/_lib/learn.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('./instruments');
const tp = require('./tradepedia');
const L = require('./learn');
const paper = require('./paper');
const S = require('./settings');

test('XM server time converts to UTC (GMT+2 winter, GMT+3 US summer time)', () => {
  assert.equal(new Date(tp.serverToUtc('2026.12.05 09:49:00')).toISOString(), '2026-12-05T07:49:00.000Z');
  assert.equal(new Date(tp.serverToUtc('2026.07.01 12:00:00')).toISOString(), '2026-07-01T09:00:00.000Z');
  assert.equal(new Date(tp.serverToUtc('2026.03.08 12:00:00')).toISOString(), '2026-03-08T09:00:00.000Z'); // DST from 8 Mar 2026
  assert.equal(new Date(tp.serverToUtc('2026.03.07 12:00:00')).toISOString(), '2026-03-07T10:00:00.000Z');
  assert.equal(tp.serverToUtc(null), null);
});

test('active profile = the ones with notifications on (Top Signals uses autoProfileStatus)', () => {
  const list = [
    { profile_id: '1', profile_name: 'Top Signals', profile_user_id: '0', profile_default: '1', profile_notification: '0' },
    { profile_id: '1675', profile_name: 'MAYA | TALAL |', profile_user_id: '9', profile_default: '0', profile_notification: '1' },
    { profile_id: '1674', profile_name: 'MAYA | XM |', profile_user_id: '9', profile_default: '0', profile_notification: '0' }];
  assert.deepEqual(tp.activeProfiles(list, '0').map((p) => p.profile_id), ['1675']);
  assert.deepEqual(tp.activeProfiles(list, '1').map((p) => p.profile_id), ['1', '1675']);   // default first
  const off = list.map((p) => ({ ...p, profile_notification: '0' }));
  assert.deepEqual(tp.activeProfiles(off, '0').map((p) => p.profile_id), ['1']);            // nothing on: the default
});

test('dynamic specs from the Tradepedia catalogue', () => {
  const sol = I.buildSpec('SOLUSD', { category: '2.Cryptocurrencies/CFD', digits: 2 }, 57);
  assert.equal(sol.cls, 'crypto'); assert.equal(sol.quote, 'USD'); assert.equal(sol.contract, 10); assert.equal(sol.tick, 0.01);
  const shib = I.buildSpec('SHIBUSD', { category: '2.Cryptocurrencies/CFD', digits: 7 }, 0.0029476);
  assert.equal(shib.contract, 1000000);   // about $2,950 a lot
  const etheur = I.buildSpec('ETHEUR', { category: '2.Cryptocurrencies/CFD', digits: 2 }, 1284);
  assert.equal(etheur.quote, 'EUR'); assert.equal(etheur.base, 'ETH');
  const eurgbp = I.buildSpec('EURGBP', { category: '1.Forex/Majors', digits: 5 }, null);
  assert.equal(eurgbp.cls, 'fx'); assert.equal(eurgbp.contract, 100000); assert.equal(eurgbp.quote, 'GBP');
  const idx = I.buildSpec('Altcoins_INDX', { category: '3.Indices/Thematic Indices', digits: 2 }, 850);
  assert.equal(idx.cls, 'index'); assert.equal(idx.quote, 'USD');
  assert.equal(I.buildSpec('GER40Cash', { category: '3.Indices/CashIndices', digits: 2 }, 24000).quote, 'EUR');
  assert.equal(I.buildSpec('SOLUSD', { category: '2.Cryptocurrencies/CFD', digits: 2 }, null), null); // needs a price
});

test('crosses convert to USD with the quote currency rate', () => {
  I.register('EURGBP', I.buildSpec('EURGBP', { category: '1.Forex/Majors', digits: 5 }, null));
  delete I.RATES.GBP;
  assert.throws(() => I.pnl('EURGBP', 'BUY', 1, 0.85, 0.851), /GBP/);
  I.setRate('GBP', 1.25);
  assert.ok(Math.abs(I.pnl('EURGBP', 'BUY', 1, 0.85, 0.851) - 125) < 1e-6);   // 100 GBP -> 125 USD
  assert.ok(Math.abs(I.tickValue('EURGBP', 0.85) - 1.25) < 1e-9);
  // USD-base pairs still divide by price
  assert.ok(Math.abs(I.pnl('USDJPY', 'BUY', 1, 150, 151) - 100000 / 151) < 1e-6);
});

const raw = (o) => ({ uid: 'U', symbol: 'BTCUSD', timeframe: 'H1', signalDir: 'Bullish', dir: 'UU', score: 9, trendQuality: 7,
  en: 100, s2: 90, s1: 95, t1: 115, t2: 130, t3: 160, activationDate: '2026.12.01 10:00:00', currentStatus: 'Activated', ...o });

test('outcome: target before stop, stop first, closed, still running', () => {
  let o = L.outcome(raw({ reachedT1Date: '2026.12.01 12:00:00', reachedStopDate: '2026.12.01 15:00:00', currentStatus: 'Stop' }));
  assert.equal(o.r.t1, 1.5); assert.equal(o.r.t2, -1); assert.equal(o.r.t3, -1); assert.equal(o.final, true);
  o = L.outcome(raw({ reachedStopDate: '2026.12.01 11:00:00', currentStatus: 'Stop' }));
  assert.equal(o.r.t1, -1);
  o = L.outcome(raw({ reachedT1Date: '2026.12.01 12:00:00', reachedT2Date: '2026.12.01 13:00:00', currentStatus: 'Target 2' }));
  assert.equal(o.r.t1, 1.5); assert.equal(o.r.t2, 3); assert.equal(o.r.t3, null); assert.equal(o.final, false);
  o = L.outcome(raw({ currentStatus: 'Closed' }));
  assert.equal(o.r.t1, 0); assert.equal(o.final, true);
  assert.equal(L.outcome(raw({ s2: 100 })), null);
});

test('paper trades settle on Tradepedia reached dates', () => {
  const p = { opened_at: '2026-12-01T08:30:00Z', sl: 90, tp: 115, target: 't1' };
  assert.deepEqual(L.outcome && paper.reachedExit(p, raw({ reachedT1Date: '2026.12.01 12:00:00' })),
    { price: 115, reason: 'take-profit', at: Date.parse('2026-12-01T10:00:00Z') });
  assert.equal(paper.reachedExit(p, raw({ reachedStopDate: '2026.12.01 09:00:00' })), null);   // before we opened
  assert.equal(paper.reachedExit({ ...p, sl: 91 }, raw({ reachedStopDate: '2026.12.01 12:00:00' })), null); // other stop
});

// Synthetic data where a high score and aligned indicators really do win more often.
function synth(n, seed = 7) {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const score = 5 + Math.floor(rnd() * 6), al = rnd() < 0.5 ? 1 : -1;
    const p = 0.2 + 0.05 * (score - 5) + (al > 0 ? 0.15 : 0);
    const win = rnd() < p;
    const day = 1 + Math.floor(i / 40), hour = 10 + (i % 10);
    const date = `2026.11.${String(Math.min(28, day)).padStart(2, '0')} ${String(hour).padStart(2, '0')}:00:00`;
    rows.push({ u: `u${i}`, s: i % 2 ? 'BTCUSD' : 'GOLD', cls: i % 2 ? 'crypto' : 'metal', d: 'BUY',
      act: tp.serverToUtc(date), raw: raw({ score, iEMA55Dir: al, iMACDDir: al, activationDate: date, timeframe: i % 3 ? 'H1' : 'M15',
        reachedT1Date: win ? date.replace(/ (\d\d)/, (m, h) => ` ${String(Number(h) + 2).padStart(2, '0')}`) : null,
        reachedStopDate: win ? null : date.replace(/ (\d\d)/, (m, h) => ` ${String(Number(h) + 1).padStart(2, '0')}`),
        currentStatus: win ? 'Target 1' : 'Stop' }) });
  }
  return rows;
}

test('model learns a real edge and passes the walk-forward check', () => {
  const rows = synth(900);
  const { meta, model } = L.trainModel(rows, 't1');
  assert.ok(model, meta.why);
  assert.ok(meta.metrics.auc > 0.6, `auc ${meta.metrics.auc}`);
  assert.equal(meta.ready, true, meta.why);
  const good = L.predict(model, L.features({ ...rows[0], raw: raw({ score: 10, iEMA55Dir: 1, iMACDDir: 1 }) }));
  const bad = L.predict(model, L.features({ ...rows[0], raw: raw({ score: 5, iEMA55Dir: -1, iMACDDir: -1 }) }));
  assert.ok(good > bad + 0.2, `${good} vs ${bad}`);
});

test('model refuses to go live on noise', () => {
  const rows = synth(600).map((r, i) => ({ ...r, raw: { ...r.raw, score: 7, iEMA55Dir: 0, iMACDDir: 0 } }));
  const { meta } = L.trainModel(rows, 't1');
  assert.equal(meta.ready, false);
});

test('AUC', () => {
  assert.equal(L.auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1]), 0.75);
  assert.equal(L.auc([0.5, 0.5], [0, 1]), 0.5);
});

test('rule finder and hindsight', () => {
  const rows = synth(400);
  const r = L.bestRules(rows, { minN: 15 });
  assert.ok(r.best.length > 0);
  assert.ok(r.best[0].avg > r.baseline.find((b) => b.target === r.best[0].target).avg);
  const now = Math.max(...rows.map((x) => x.act)) + 3600000;
  const h = L.hindsight(rows, { days: 30, maxOpen: 2, now });
  assert.ok(h.n > 0 && h.balance > 1000);
  // never more than 2 open at once
  const iv = h.trades.map((t) => [Date.parse(t.at), Date.parse(t.at) + t.hours * 3600000]);
  for (const [a] of iv) assert.ok(iv.filter(([s, e]) => s <= a && e > a).length <= 2);
});

test('settings are clamped to the rule book', () => {
  const s = S.clean({ riskPct: 5, minProb: 2, target: 'tx', autopilot: 1, goal: { amount: 2000, by: 'soon' } });
  assert.equal(s.riskPct, 2); assert.equal(s.minProb, 0.9); assert.equal(s.target, 't1'); assert.equal(s.autopilot, true);
  assert.equal(s.goal.by, '2027-01-01');
});
