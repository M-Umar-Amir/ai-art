// node --test api/_lib/learn.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('./instruments');
const tp = require('./tradepedia');
const L = require('./learn');
const paper = require('./paper');
const S = require('./settings');

test('server time converts to UTC as Tradepedia’s app does (GMT+2, GMT+3 from the last Sunday of March to the last Sunday of October)', () => {
  assert.equal(new Date(tp.serverToUtc('2026.12.05 09:49:00')).toISOString(), '2026-12-05T07:49:00.000Z');
  assert.equal(new Date(tp.serverToUtc('2026.07.01 12:00:00')).toISOString(), '2026-07-01T09:00:00.000Z');
  assert.equal(new Date(tp.serverToUtc('2026.03.29 12:00:00')).toISOString(), '2026-03-29T09:00:00.000Z'); // summer time from 29 Mar 2026
  assert.equal(new Date(tp.serverToUtc('2026.03.28 12:00:00')).toISOString(), '2026-03-28T10:00:00.000Z');
  assert.equal(new Date(tp.serverToUtc('2026.10.25 12:00:00')).toISOString(), '2026-10-25T10:00:00.000Z'); // back on 25 Oct
  assert.equal(tp.serverToUtc(null), null);
});

test('buy or sell comes from the levels, as Tradepedia’s app: a Bull Trap (dir UD) is a sell', () => {
  const trap = { name: 'Bull Trap', dir: 'UD', signalDir: 'bearish', en: 3.72355, s2: 3.84545, t1: 3.65915, uid: 'X', symbol: 'UNIUSD', timeframe: 'M12', score: 8 };
  assert.equal(tp.dirOf(trap), 'SELL');
  assert.equal(tp.toSignal(trap).direction, 'SELL');
  assert.equal(L.dirOf({ dir: 'DU', signalDir: 'bullish', en: 10, s2: 9 }), 'BUY');
  assert.equal(L.dirOf({ dir: 'UU', signalDir: 'bearish' }), 'SELL');   // no levels: the stated side
});

test('price at a moment comes from the candle it falls in', () => {
  const c = [[0, 10, 12, 9, 11], [300000, 11, 13, 10, 12], [600000, 12, 14, 11, 13]];
  assert.equal(tp.priceAt(c, 60000, 300), 10);      // 1 min into a 5-min candle: its open
  assert.equal(tp.priceAt(c, 240000, 300), 11);     // 4 min in: its close
  assert.equal(tp.priceAt(c, 700000, 300), 12);     // the last candle
  assert.equal(tp.priceAt(c, -5, 300), null);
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

test('outcome: an early exit closes at its date and price; it starts at the activation date', () => {
  // closed early at 104 with the stop 10 below a 100 entry: +0.4R for every target not reached yet
  let o = L.outcome(raw({ reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 104, currentStatus: 'Closed', signalInceptionDate: '2026-12-01T06:00:00Z' }));
  assert.equal(o.r.t1, 0.4); assert.equal(o.at.t1, Date.parse('2026-12-01T09:00:00Z'));
  assert.equal(o.act, Date.parse('2026-12-01T08:00:00Z'));   // activation (10:00 server), not inception (06:00 UTC)
  // T1 first, then the early exit: T1 counts, T2 ends at the exit price
  o = L.outcome(raw({ reachedT1Date: '2026.12.01 10:30:00', reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 112, currentStatus: 'Closed' }));
  assert.equal(o.r.t1, 1.5); assert.equal(o.r.t2, 1.2);
  // a sell closed early above its entry loses
  o = L.outcome(raw({ en: 100, s2: 110, t1: 85, t2: 70, t3: 40, reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 103, currentStatus: 'Closed' }));
  assert.equal(o.r.t1, -0.3);
  // the stop before the exit wins
  o = L.outcome(raw({ reachedStopDate: '2026.12.01 10:30:00', reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 104, currentStatus: 'Closed' }));
  assert.equal(o.r.t1, -1);
});

test('paper trades settle on Tradepedia reached dates, including an early exit', () => {
  const p = { opened_at: '2026-12-01T08:00:00Z', sl: 90, tp: 115, target: 't1' };
  assert.deepEqual(L.outcome && paper.reachedExit(p, raw({ reachedT1Date: '2026.12.01 12:00:00' })),
    { price: 115, reason: 'take-profit', at: Date.parse('2026-12-01T10:00:00Z') });
  assert.equal(paper.reachedExit(p, raw({ reachedStopDate: '2026.12.01 09:00:00' })), null);   // before it opened
  assert.equal(paper.reachedExit({ ...p, sl: 91 }, raw({ reachedStopDate: '2026.12.01 12:00:00' })), null); // other stop
  assert.deepEqual(paper.reachedExit(p, raw({ reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 104.5, reachedStopDate: '2026.12.01 13:00:00' })),
    { price: 104.5, reason: 'closed by Tradepedia', at: Date.parse('2026-12-01T09:00:00Z') });
  // no stored exit price: read it from the candles at that time
  const t = Date.parse('2026-12-01T09:00:00Z');
  assert.equal(paper.reachedExit(p, raw({ reachedEarlyExitDate: '2026.12.01 11:01:00' }), { candles: [[t, 103, 105, 102, 104]], tfSec: 300 }).price, 103);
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
      act: tp.serverToUtc(date), raw: raw({ score, trendQuality: al > 0 ? 9 : 4, iEMA55Dir: al, iMACDDir: al, activationDate: date, timeframe: i % 3 ? 'H1' : 'M15',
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
  // the model reads six inputs (L.MODEL_INPUTS): here the edge sits in Tradepedia's score and trend quality
  const good = L.predict(model, L.modelFeatures({ ...rows[0], raw: raw({ score: 10, trendQuality: 9 }) }));
  const bad = L.predict(model, L.modelFeatures({ ...rows[0], raw: raw({ score: 5, trendQuality: 4 }) }));
  assert.ok(good > bad + 0.2, `${good} vs ${bad}`);
});

test('model inputs: XM’s spread against the stop, and what the target pays after it', () => {
  const f = L.modelFeatures({ raw: raw({ en: 100, s2: 90, t1: 120, timeframe: 'M5', score: 8, trendQuality: 6 }) }, 't1', 5);
  assert.ok(Math.abs(f.spread_vs_stop - Math.log(0.5)) < 1e-9);          // spread 5 on a 10-point stop
  assert.ok(Math.abs(f.target_after_spread - 1) < 1e-9);                 // (2 x 10 - 5) / (10 + 5)
  assert.ok(Math.abs(f.tf_minutes - Math.log(5)) < 1e-9);
  assert.equal(f.score, 0.8); assert.equal(f.trendQuality, 0.6);
  assert.deepEqual(Object.keys(f).sort(), [...L.MODEL_INPUTS].sort());
});

test('model refuses to go live on noise', () => {
  const rows = synth(600).map((r, i) => ({ ...r, raw: { ...r.raw, score: 7, trendQuality: 7, iEMA55Dir: 0, iMACDDir: 0 } }));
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
  assert.equal(s.maxOpenRisk, 20); assert.equal(s.autoBy, 'rulebook', 'rulebook by default (client, 6 Dec)');
  assert.equal(S.clean({ maxOpenRisk: 50 }).maxOpenRisk, 20); assert.equal(S.clean({ maxOpenRisk: 5, autoBy: 'model' }).autoBy, 'model');
});

const RB = require('./rulebook');
test('rulebook: one finished signal is one step of 0.01 × the error', () => {
  const row = { u: 'a', s: 'BTCUSD', cls: 'crypto', d: 'BUY', raw: raw({ reachedT1Date: '2026.12.01 12:00:00', currentStatus: 'Target 1' }) };
  const b = RB.build([row], { target: 't1', now: Date.parse('2026-12-10T00:00:00Z') });
  assert.equal(b.lr, 0.01); assert.equal(b.steps, 1);
  assert.equal(b.bias, 0.015);                                   // 0.01 × (1.5 − 0)
  const keys = RB.rulesOf(row, Date.parse('2026-12-01T08:00:00Z'));
  for (const k of keys) assert.equal(b.weights[k], 0.015);
  assert.ok(keys.includes('sideclass:BUY|crypto') && keys.includes('tf:H1') && keys.includes('symbol:BTCUSD'));
  assert.equal(RB.label('sideclass:SELL|metal'), 'Sell · Metals');
  assert.equal(RB.label('trend:disagree'), 'Indicators disagree');
});

test('rulebook learns which rules win, and its record uses guesses made at activation', () => {
  const rows = synth(900);
  const b = RB.build(rows, { target: 't1', now: Math.max(...rows.map((x) => x.act)) + 3600000 });
  assert.equal(b.steps, 900);
  // aligned indicators really win more often in the synthetic data
  const agree = b.weights['trend:mixed'] ?? 0, against = b.weights['trend:disagree'] ?? 0;
  assert.ok(b.weights['score:10'] > b.weights['score:le7'], `score10 ${b.weights['score:10']} vs ${b.weights['score:le7']}`);
  assert.ok(agree > against || b.weights['sidetrend:BUY|mixed'] > (b.weights['sidetrend:BUY|disagree'] ?? 0), 'trend rules');
  assert.equal(b.track.total, 900);
  assert.ok(b.curve.length > 10 && b.boosts.length && b.penalties.length);
  assert.ok(b.boosts[0].series.length === b.snaps_t.length);
  const s = RB.score(b, rows[0], rows[0].act);
  assert.ok(typeof s.ev === 'number' && s.reasons.length <= 3);
});

test('combined open risk is capped at the limit from Settings (20% by default)', () => {
  const R = require('./risk');
  const spec = { name: 'EURUSD', tick_size: 0.00001, tick_value_loss: 1, slippage_ticks: 0, commission_per_lot: 0, volume_step: 0.01, volume_min: 0.01, volume_max: 50 };
  const ctx = (openRisk) => ({ signal: { symbol: 'EURUSD', direction: 'BUY', entry: 1.1, sl: 1.099, tp: 1.102, issuedAt: new Date(), parseConfident: true },
    spec, mappingConfident: true, quote: { bid: 1.1, ask: 1.1, time: new Date() }, equity: 1000, freeMargin: 1000, marginPerLot: 100,
    openRisk, dailyLoss: 0, isDuplicate: false, connected: true, now: new Date(), killSwitch: false });
  const rules = { ...R.RULES, maxOpenRiskPct: 20 };
  assert.equal(R.evaluate(ctx(150), { approved: true, rules }).action, 'EXECUTE');      // 15% open + 1%
  const d = R.evaluate(ctx(195), { approved: true, rules });                              // 19.5% open + 1%
  assert.equal(d.action, 'REJECT'); assert.match(d.rejects[0], /limit 20%/);
  // a Tradepedia fill at its entry is sized at the entry, whatever the price is now
  const c = { ...ctx(0), quote: { bid: 1.1008, ask: 1.1008, time: new Date() }, fillAt: 1.1 };
  const e = R.evaluate(c, { approved: true, rules });
  assert.equal(e.entryUsed, 1.1); assert.equal(e.reviews.length, 0);
});

test('a signal Tradepedia already finished is not traded after the fact', () => {
  const E = require('./engine');
  assert.equal(E.tpState(raw({}), 't1').ended, false);
  const s = E.tpState(raw({ reachedEarlyExitDate: '2026.12.01 11:00:00', xp: 99, currentStatus: 'Closed' }), 't1');
  assert.equal(s.ended, true); assert.equal(s.how, 'closed the signal early'); assert.equal(s.at, Date.parse('2026-12-01T09:00:00Z'));
  assert.equal(E.tpState(raw({ reachedStopDate: '2026.12.01 11:00:00', currentStatus: 'Stop' }), 't1').how, 'hit the stop');
  assert.equal(E.tpState(raw({ reachedT1Date: '2026.12.01 11:00:00', currentStatus: 'Target 1' }), 't2').ended, false);  // still running for T2
  const item = { source: 'tradepedia', signal: { entry: 100 }, tp_raw: raw({}) };
  assert.deepEqual(E.activationFill(item), { at: Date.parse('2026-12-01T08:00:00Z'), price: 100 });
});

test('fresh signals wait 6 hours unless Tradepedia ended them (no quick-winner bias)', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const fresh = { raw: raw({ activationDate: '2026.12.05 13:30:00', reachedT1Date: '2026.12.05 13:40:00', currentStatus: 'Target 1' }) };   // 11:30 UTC
  const ended = { raw: raw({ activationDate: '2026.12.05 13:30:00', reachedStopDate: '2026.12.05 13:45:00', currentStatus: 'Stop' }) };
  const old = { raw: raw({ activationDate: '2026.12.05 03:00:00', reachedT1Date: '2026.12.05 04:00:00', currentStatus: 'Target 1' }) };
  const got = L.samplesFor([fresh, ended, old], 't1', { now });
  assert.equal(got.length, 2);
  assert.deepEqual(got.map((x) => x.y).sort(), [0, 1]);
});

test('a buy fills one XM spread above Tradepedia’s entry (its levels are bid prices); a sell fills at the entry', () => {
  const E = require('./engine');
  I.register('SPRDUSD', { cls: 'crypto', digits: 3, spread: 0.24, contract: 1, tick: 0.001 });
  const item = (direction) => ({ source: 'tradepedia', broker_symbol: 'SPRDUSD', signal: { symbol: 'SPRDUSD', entry: 13.08, direction }, tp_raw: raw({ en: 13.08 }) });
  assert.equal(E.activationFill(item('BUY')).price, 13.32);
  assert.equal(E.activationFill(item('SELL')).price, 13.08);
});
