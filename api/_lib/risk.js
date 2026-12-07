// Rule book + position sizing + decision table.
// A line-for-line port of trading/risk.py and trading/decision.py in
// D:/ai-art/trading-automation (tests there and in tests/trade-risk.test.js).
const RULES = {
  minPct: 1.0, maxPct: 2.0, targetPct: 1.0,     // per-trade risk band; the desk narrows it to 0.8-1.2% of a 1% risk (rules.riskRules)
  maxOpenRiskPct: 20.0,                         // combined risk of all open trades (user's limit, 5 Dec 2026; Settings can lower it)
  maxDailyLossPct: null,                        // no daily loss limit: paper/demo testing (user, 5 Dec 2026); a number turns it back on
  autoTrading: false,                           // testing phase: every trade needs approval
  maxEntryDeviationOfSl: 0.2,
  signalMaxAgeMinutes: 60,                      // hourly signals stay valid for one hour
  approvalWindowMinutes: 55,
  maxQuoteAgeSeconds: 1200,                     // Yahoo gold/indices are ~10-15 min delayed
  marginBufferPct: 20,
};

const EPS = 1e-9;
const decimals = (step) => { const t = step.toFixed(10).replace(/0+$/, ''); return t.includes('.') ? t.split('.')[1].length : 0; };
const floorToStep = (x, step) => Number((Math.floor(x / step + EPS) * step).toFixed(decimals(step)));
const ceilToStep = (x, step) => Number((Math.ceil(x / step - EPS) * step).toFixed(decimals(step)));

function sizePosition({ equity, entry, stopLoss, spec, rules = RULES }) {
  const fail = (reason, extra = {}) => ({ ok: false, volume: 0, riskAmount: 0, riskPct: 0, reason, ...extra });
  if (!(equity > 0)) return fail('account equity is not positive');
  if (!(spec.tick_size > 0) || !(spec.tick_value_loss > 0)) return fail(`${spec.name}: tick size/value unavailable`);
  const distance = Math.abs(entry - stopLoss);
  if (!(distance > 0)) return fail('stop-loss equals entry');

  const slTicks = Math.ceil(distance / spec.tick_size - 1e-6);
  const riskPerLot = (slTicks + spec.slippage_ticks) * spec.tick_value_loss + spec.commission_per_lot;
  const step = spec.volume_step;
  const lowest = Math.max(ceilToStep((equity * rules.minPct / 100) / riskPerLot, step), spec.volume_min);
  const highest = Math.min(floorToStep((equity * rules.maxPct / 100) / riskPerLot, step), spec.volume_max);

  if (highest + EPS < lowest) {
    const minLotPct = spec.volume_min * riskPerLot / equity * 100;
    const maxLotPct = spec.volume_max * riskPerLot / equity * 100;
    let reason;
    if (minLotPct > rules.maxPct) {
      reason = `risk above ${rules.maxPct}%: even the minimum ${spec.volume_min} lot risks ${minLotPct.toFixed(2)}% (stop-loss too wide)`;
    } else if (maxLotPct < rules.minPct) {
      reason = `risk below ${rules.minPct}%: even the maximum ${spec.volume_max} lot risks only ${maxLotPct.toFixed(2)}%`;
    } else {
      reason = `no ${step}-lot step lands between ${rules.minPct}% and ${rules.maxPct}% risk`;
    }
    return fail(reason, { riskPerLot, slTicks });
  }
  // rules.nearest (the desk's rule: the stop-loss loses 1% of equity): the lot step nearest to the
  // risk per trade, either side of it. Otherwise the step at or under it, raised to the band's floor.
  const exact = (equity * rules.targetPct / 100) / riskPerLot;
  const target = rules.nearest ? Number((Math.round(exact / step) * step).toFixed(decimals(step))) : floorToStep(exact, step);
  const volume = Math.min(Math.max(target, lowest), highest);
  const riskAmount = volume * riskPerLot;
  const riskPct = riskAmount / equity * 100;
  if (!(riskPct >= rules.minPct - EPS && riskPct <= rules.maxPct + EPS)) {
    return fail(`rounded risk ${riskPct.toFixed(2)}% falls outside the band`, { volume, riskAmount, riskPct });
  }
  return { ok: true, volume, riskAmount, riskPct, riskPerLot, slTicks, reason: '' };
}

// ctx: { signal:{symbol,direction,entry,sl,tp,issuedAt,expiresAt,parseConfident}, spec|null,
//        mappingConfident, quote:{bid,ask,time}|null, equity, freeMargin, marginPerLot|null,
//        openRisk, dailyLoss, isDuplicate, connected, now, killSwitch, fillAt? }
function evaluate(ctx, { approved = false, rules = RULES } = {}) {
  const sig = ctx.signal;
  const d = { action: 'EXECUTE', sizing: null, entryUsed: null, suspends: [], rejects: [], reviews: [] };
  const now = ctx.now.getTime();

  if (ctx.killSwitch) d.suspends.push('kill switch engaged');
  if (!ctx.connected) d.suspends.push('market data unavailable');
  if (!ctx.quote) {
    if (ctx.spec) d.suspends.push('no live quote');
  } else if (ctx.quote.time) {
    const age = (now - ctx.quote.time.getTime()) / 1000;
    if (age > rules.maxQuoteAgeSeconds) d.suspends.push(`quote is ${Math.round(age / 60)} min old (market closed)`);
  }
  if (!(ctx.equity > 0)) d.suspends.push('account equity unavailable');
  else {
    const dailyPct = ctx.dailyLoss / ctx.equity * 100;
    if (rules.maxDailyLossPct != null && dailyPct >= rules.maxDailyLossPct) d.suspends.push(`daily loss limit reached (${dailyPct.toFixed(2)}%)`);
  }

  if (ctx.isDuplicate) d.rejects.push('duplicate signal');
  if (sig.sl == null) d.rejects.push('missing stop-loss');
  if (sig.expiresAt && now > sig.expiresAt.getTime()) d.rejects.push('signal expired');
  else if ((now - sig.issuedAt.getTime()) / 60000 > rules.signalMaxAgeMinutes) {
    d.rejects.push(`signal older than ${rules.signalMaxAgeMinutes} minutes`);
  }
  if (!ctx.spec) d.rejects.push(`instrument ${JSON.stringify(sig.symbol)} not in the registry`);
  else if (!ctx.mappingConfident) d.reviews.push(`instrument mapping uncertain (${sig.symbol} -> ${ctx.spec.name})`);
  if (sig.parseConfident === false) d.reviews.push('signal interpretation uncertain');
  if (sig.tp == null) d.reviews.push('no take-profit given');

  if (sig.sl != null && ctx.quote && ctx.spec && ctx.equity > 0) priceAndSize(ctx, rules, d);

  if (d.suspends.length) d.action = 'SUSPEND';
  else if (d.rejects.length) d.action = 'REJECT';
  else if (!approved && (d.reviews.length || !rules.autoTrading)) {
    if (!rules.autoTrading) d.reviews.push('automatic execution is switched off (testing phase)');
    d.action = 'NEEDS_APPROVAL';
  }
  return d;
}

function priceAndSize(ctx, rules, d) {
  const sig = ctx.signal, q = ctx.quote, side = sig.direction === 'BUY' ? 1 : -1;
  const { sl, tp } = sig;
  // ctx.fillAt: a Tradepedia signal fills at its entry price as of its activation date.
  const fill = ctx.fillAt != null ? ctx.fillAt : side > 0 ? q.ask : q.bid;
  const mark = side > 0 ? q.bid : q.ask;
  const ref = sig.entry != null ? sig.entry : fill;

  if (side * (ref - sl) <= 0) { d.rejects.push('stop-loss is on the wrong side of the entry'); return; }
  if (tp != null && side * (tp - ref) <= 0) { d.rejects.push('take-profit is on the wrong side of the entry'); return; }
  if (side * (mark - sl) <= 0) { d.rejects.push('price is already through the stop-loss'); return; }
  if (tp != null && side * (tp - mark) <= 0) { d.rejects.push('price has already reached the take-profit'); return; }
  if (sig.entry != null) {
    // ctx.driftAt: where the market is on the entry's own chart (the spread is a cost, not a move).
    const deviation = Math.abs((ctx.driftAt != null ? ctx.driftAt : fill) - sig.entry) / Math.abs(sig.entry - sl);
    if (deviation > rules.maxEntryDeviationOfSl) {
      d.reviews.push(`price is ${Math.round(deviation * 100)}% of the SL distance away from the signal entry`);
    }
  }
  d.entryUsed = Math.abs(ref - sl) >= Math.abs(fill - sl) ? ref : fill;   // never understate risk
  // A sell's stop is reached on the bid chart but closes at the ask, one spread past the level (how the
  // paper accounts book it), so the spread is part of a sell's risk, as the fill already is for a buy
  // (7 Dec 2026: sells lost up to 2x the planned risk on wide-spread coins). On MT5 this only makes a
  // sell a little smaller. ctx.sellStopPaysSpread === false keeps the old sizing (the chart reader).
  const sellSpread = side < 0 && ctx.sellStopPaysSpread !== false && q.ask > q.bid ? q.ask - q.bid : 0;
  d.stopUsed = sl + sellSpread;
  const s = sizePosition({ equity: ctx.equity, entry: d.entryUsed, stopLoss: d.stopUsed, spec: ctx.spec, rules });
  d.sizing = s;
  if (!s.ok) { d.rejects.push(s.reason); return; }

  const openPct = (ctx.openRisk + s.riskAmount) / ctx.equity * 100;
  if (openPct > rules.maxOpenRiskPct) {
    d.rejects.push(`combined open risk would be ${openPct.toFixed(2)}% (limit ${rules.maxOpenRiskPct}%)`);
  }
  const worstDayPct = (ctx.dailyLoss + s.riskAmount) / ctx.equity * 100;
  if (rules.maxDailyLossPct != null && worstDayPct > rules.maxDailyLossPct) {
    d.rejects.push(`a stop-out would take today's loss to ${worstDayPct.toFixed(2)}% (limit ${rules.maxDailyLossPct}%)`);
  }
  if (ctx.marginPerLot == null) d.reviews.push('margin requirement unknown');
  else {
    const needed = ctx.marginPerLot * s.volume * (1 + rules.marginBufferPct / 100);
    if (needed > ctx.freeMargin) {
      d.rejects.push(`insufficient margin: need ${needed.toFixed(2)} incl. buffer, free ${ctx.freeMargin.toFixed(2)}`);
    }
  }
}

module.exports = { RULES, sizePosition, evaluate, floorToStep, ceilToStep };
