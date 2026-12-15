// node --test api/_lib/assistant.test.js — the Trading Assistant on epical.art/trade/experiment (in-memory Redis, offline
// Yahoo prices and AI writer; the real sizing, chart reading and exit rules).
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hget: async (k, f) => { const h = mem.get(k); return h && f in h ? clone(h[f]) : null; },
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  ltrim: async (k, a, b) => { mem.set(k, (mem.get(k) || []).slice(a, b + 1)); return 'OK'; },
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const asst = require('./assistant');
const NO_NEWS = async () => ({ ok: false, status: 503 });
asst.io.quote = async () => null;     // no XM price unless a test gives one
asst.io.fetch = NO_NEWS;               // no news calendar unless a test gives one

const HOUR = 3600000, U = (h, m = 0) => Date.UTC(2026, 11, 9, h, m);
// a gold uptrend for 10 days, then a 1-hour wave 1 up and a wave 2 pullback ending at 10:00
function goldHours() {
  const out = []; let p = 3500, t = U(10) - 260 * HOUR;
  const seg = (n, move) => { for (let k = 0; k < n; k++) { const o = p, c = p + move / n, w = Math.abs(move / n) * 0.3 + 0.4; out.push([t, o, Math.max(o, c) + w, Math.min(o, c) - w, c]); p = c; t += HOUR; } };
  for (let k = 0; k < 60; k++) seg(4, k % 2 ? -6 : 10);
  seg(12, 80); seg(8, -52);
  return out;
}
const toRows = (a) => a.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
// Yahoo offline: hourly bars for 60m, five-minute bars for 5m and 15m requests
function yahoo(feed) {
  return async (sym, iv) => {
    if (sym !== 'GC=F') throw new Error('no prices');
    const rows = iv === '60m' ? feed.hourly : feed.five;
    return { price: feed.price, candles: toRows(rows) };
  };
}

test('a setup: the market by its alias, the checks, and the chart reader\'s second opinion', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  const bad = await asst.addSetup({ market: 'XAUUSD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last, sl: last + 5 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  assert.match(bad.error, /stop must be below/);
  assert.match((await asst.addSetup({ market: 'Tesla Motors', direction: 'BUY', sl: 1 }, { nowMs: U(10, 20) })).error, /markets the chart readers know/);
  const { setup: s } = await asst.addSetup({ market: 'XAUUSD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last - 4, sl: last - 30, tp1: last + 60,
    invalidation: last - 26, confirmation: last + 20, wave: '2', fib: '0.618 = 3,703', notes: 'wave 2 into the golden zone', media: 'https://www.tradingview.com/x/AbCdEf12/ ftp://no' },
  { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  assert.equal(s.mk, 'GOLD');
  assert.equal(s.status, 'watching');
  assert.deepEqual(s.media, ['https://www.tradingview.com/x/AbCdEf12/']);
  assert.equal(s.opinion.reading.verdict, 'agrees', JSON.stringify(s.opinion.reading));
  const txt = s.opinion.checks.map((c) => c.text).join(' ');
  assert.match(txt, /beyond your invalidation/);
  assert.match(txt, /Take profit pays 2\.\d+ times/);
  assert.match(txt, /chart reader agrees/);
  assert.match(txt, /about \$50 if the stop is hit/);
  // a stop inside the count is flagged
  const { setup: s2 } = await asst.addSetup({ market: 'gold', direction: 'BUY', tf: 'H1', entry_type: 'market', sl: last - 10, invalidation: last - 26 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  assert.ok(s2.opinion.checks.some((c) => c.ok === false && /inside your count/.test(c.text)));
});

test('it alerts when the count is invalidated, and on the confirmation; nothing is traded', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [], price: last };
  const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last - 10, sl: last - 30, invalidation: last - 26, confirmation: last + 15 },
    { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  feed.five = [[U(10, 25), last, last + 16, last - 1, last + 14]];
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 35) });
  let st = await asst.state({ nowMs: U(10, 35) });
  assert.match(st.alerts[0].text, /Confirmation: Gold took/);
  feed.five.push([U(10, 40), last, last, last - 27, last - 25]);
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 50) });
  st = await asst.state({ nowMs: U(10, 50) });
  assert.equal(st.setups.find((x) => x.id === s.id).status, 'invalidated');
  assert.match(st.alerts[0].text, /^EWP invalidated: Gold reached/);
  assert.equal(st.account.open.length, 0);
  assert.equal(st.record.invalidated, 1);
  // the MT5 EA gets each alert once
  const lines = await asst.eaAlerts(U(10, 51));
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^ALERT\|[a-z0-9]+\|EWP invalidated/);
  assert.deepEqual(await asst.eaAlerts(U(10, 52)), []);
});

test('a red flag when an hourly candle closes back through the confirmation; a closed trade\'s setup is not watched again', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly: hourly.slice(), five: [], price: last };
  const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last - 10, sl: last - 30, invalidation: last - 26, confirmation: last + 15 },
    { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  feed.five = [[U(10, 25), last, last + 16, last - 1, last + 14]];
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 35) });
  assert.match((await asst.state()).alerts[0].text, /^Confirmation/);
  feed.hourly.push([U(10), last, last + 16, last - 2, last + 10]);           // the 10:00 candle closes back below
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(11, 5) });
  let st = await asst.state();
  assert.match(st.alerts[0].text, /^Red flag: Gold closed back below/);
  assert.ok(st.setups.find((x) => x.id === s.id).red_flag);
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(11, 20) });
  assert.equal((await asst.state()).alerts.filter((a) => a.kind === 'redflag').length, 1, 'once');

  // a trade stopped out past the invalidation stays "closed" (the waiting-setups pass does not re-mark it)
  mem.clear();
  feed.five = []; feed.price = last;
  const { setup: s2 } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'market', sl: last - 20, invalidation: last - 18 }, { fetchChart: yahoo(feed), nowMs: U(11, 30) });
  feed.five = [[U(11, 25), last, last + 1, last - 1, last]];
  assert.ok(!(await asst.act({ id: s2.id, act: 'trade' }, { fetchChart: yahoo(feed), nowMs: U(11, 31) })).error);
  feed.five.push([U(11, 35), last, last, last - 22, last - 21]);
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(11, 45) });
  st = await asst.state();
  assert.equal(st.setups[0].status, 'closed');
  assert.equal(st.setups[0].result.reason, 'stop-loss');
  assert.equal(st.alerts.filter((a) => a.kind === 'invalidated').length, 0);
});

test('entry reached: it asks first; "Trade it" opens a 1% paper trade; break-even at +1R; the take profit closes it and the record learns', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [], price: last };
  const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last - 5, sl: last - 25, tp1: last + 40, trail: 'breakeven', wave: '2' },
    { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  feed.five = [[U(10, 25), last, last + 1, last - 6, last - 5]];
  feed.price = last - 5;
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 35) });
  let st = await asst.state({ nowMs: U(10, 35) });
  assert.equal(st.setups[0].status, 'ready');
  assert.match(st.alerts[0].text, /Entry reached: Gold buy/);
  assert.equal(st.account.open.length, 0, 'waits for the OK');
  const t = await asst.act({ id: s.id, act: 'trade' }, { fetchChart: yahoo(feed), nowMs: U(10, 36) });
  assert.ok(!t.error, t.error);
  const p = t.position;
  assert.equal(p.entry, Math.round((last - 5 + 0.35) * 100) / 100, 'a buy fills one XM spread above the price');
  assert.ok(p.risk_amount >= 40 && p.risk_amount <= 60, `1% of $5,000 within the lot steps (±20%), got ${p.risk_amount}`);
  // +1R (20) reached: the stop goes to the entry
  feed.five.push([U(10, 40), last - 5, last + 18, last - 5, last + 17]);
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 50) });
  st = await asst.state({ nowMs: U(10, 50) });
  assert.equal(st.account.open[0].sl, p.entry);
  assert.match(st.alerts[0].text, /stop moved to .* \(break-even\)/);
  // the take profit
  feed.five.push([U(10, 55), last + 17, last + 41, last + 16, last + 40]);
  await asst.check({ fetchChart: yahoo(feed), nowMs: U(11, 5) });
  st = await asst.state({ nowMs: U(11, 5) });
  assert.equal(st.account.open.length, 0);
  const c = st.account.closed[0];
  assert.equal(c.reason, 'take-profit');
  assert.ok(c.pnl > 0 && c.r > 1.5);
  assert.equal(st.setups[0].status, 'closed');
  assert.equal(st.record.n, 1);
  assert.ok(st.record.groups.some((g) => g.by === 'wave' && g.key === 'wave 2' && g.n === 1));
  assert.equal(st.account.balance, Math.round((5000 + c.pnl) * 100) / 100);
});

test('a sell with a distance trail; the exit pays the spread; a trade cannot open past its stop', () => {
  const p = { direction: 'SELL', entry: 100, sl: 105, tp: null, spread: 0.4, opened_at: new Date(U(10)).toISOString(), trail: { kind: 'distance', value: 3, sl0: 105 } };
  const five = [[U(10, 5), 100, 100.2, 94, 94.5], [U(10, 10), 94.5, 97.5, 94.4, 97]];
  assert.deepEqual(asst.walk(p, { hourly: [], five: five.slice(0, 1) }, U(10, 10)), { sl: 97 }, '+1R (5) reached at 94: the stop follows 3 above the best price');
  assert.deepEqual(asst.walk(p, { hourly: [], five }, U(10, 15)).exit, { price: 97.4, reason: 'trailing-stop', at: U(10, 15) });
});

test('the chart readers\' new setups become alerts the client can copy; chat answers with their context and reads a snapshot', async () => {
  mem.clear();
  await redis.set(asst.A.seen, U(10));
  const pos = { id: 'own-GOLD-H1-1', market: 'Gold', direction: 'BUY', entry: 3700, sl: 3680, tf: 'H1', opened_at: new Date(U(10, 20)).toISOString(),
    own: { mk: 'GOLD', tf: 60, wave: 2 }, levels: { invalid: 3681, confirm: 3720, target: 3760 } };
  await redis.hset('exp:ta:pos', { [pos.id]: pos });
  await redis.hset('exp:ta41:pos', { ['o41-GOLD-H1-1']: { ...pos, id: 'o41-GOLD-H1-1' } });
  await asst.check({ fetchChart: async () => { throw new Error('offline'); }, nowMs: U(10, 30) });
  let st = await asst.state({ nowMs: U(10, 30) });
  const reader = st.alerts.filter((a) => a.kind === 'reader');
  assert.equal(reader.length, 1, 'version 1 and 2 taking the same setup is one alert');
  assert.deepEqual([reader[0].data.market, reader[0].data.invalidation, reader[0].data.confirmation, reader[0].data.tp1], ['GOLD', 3681, 3720, 3760]);
  await asst.check({ fetchChart: async () => { throw new Error('offline'); }, nowMs: U(10, 45) });
  assert.equal((await asst.state()).alerts.filter((a) => a.kind === 'reader').length, 1, 'not again');

  await asst.setRules({ add: 'Only buy gold after a 0.618 pullback' });
  let sent = null;
  const fetchImpl = async (url, o) => { sent = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Looks fine.' } }] }) }; };
  const r = await asst.chat({ message: 'What about this one? https://www.tradingview.com/x/AbCdEf12/' }, { fetchImpl, fetchChart: async () => { throw new Error('offline'); }, nowMs: U(10, 50) });
  assert.equal(r.reply.text, 'Looks fine.');
  assert.match(sent.messages[0].content, /Only buy gold after a 0\.618 pullback/);
  assert.match(sent.messages[0].content, /invalidation level/);
  // the free AI writer cannot see pictures (10 Dec): the words go, and the note says so
  assert.equal(typeof sent.messages[sent.messages.length - 1].content, 'string');
  assert.match(r.reply.note, /cannot see pictures/);
  // with a model that reads pictures: the snapshot goes as a picture; if it fails, it answers from the words and says so
  process.env.ASSISTANT_VISION_MODEL = 'vision-test';
  try {
    let n = 0, firstModel = null;
    const flaky = async (url, o) => { n++; const b = JSON.parse(o.body); if (n === 1) firstModel = b.model;
      if (Array.isArray(b.messages[b.messages.length - 1].content)) { assert.deepEqual(b.messages[b.messages.length - 1].content[1], { type: 'image_url', image_url: { url: 'https://s3.tradingview.com/snapshots/a/AbCdEf12.png' } }); return { ok: false, status: 400 }; }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'From your words.' } }] }) }; };
    const r2 = await asst.chat({ message: 'and this https://www.tradingview.com/x/AbCdEf12/' }, { fetchImpl: flaky, fetchChart: async () => { throw new Error('offline'); }, nowMs: U(11) });
    assert.equal(n, 2);
    assert.equal(firstModel, 'vision-test');
    assert.match(r2.reply.note, /could not open the picture/);
  } finally { delete process.env.ASSISTANT_VISION_MODEL; }
  st = await asst.state();
  assert.deepEqual(st.chat.map((m) => m.role), ['you', 'assistant', 'you', 'assistant']);
});

test('XM\'s prices: Yahoo\'s futures move onto XM\'s; a stop on the wrong side of the price or a typo is refused; the chart readers\' levels come in XM\'s prices', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4], xm = Math.round((last - 26) * 100) / 100;
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  asst.io.quote = async (sym) => (sym === 'GOLD' ? { mid: last - 26 } : null);
  try {
    // 9 Dec: a sell now with its stop typed below the price (3186.855 for 3816.855)
    const wrong = await asst.addSetup({ market: 'GOLD', direction: 'SELL', tf: 'H1', entry_type: 'market', sl: xm - 60 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
    assert.match(wrong.error, /For a sell now the stop must be above the price: Gold is at [\d.]+ on XM/);
    const typo = await asst.addSetup({ market: 'GOLD', direction: 'SELL', tf: 'H1', entry_type: 'limit', entry: Math.round(xm * 0.8), sl: Math.round(xm * 0.8) + 30 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
    assert.match(typo.error, /The entry \(\d+\) is 20% away from the price: Gold is at [\d.]+ on XM\. Is it a typo\?/);
    const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'SELL', tf: 'H1', entry_type: 'market', sl: xm + 40, invalidation: xm + 36 }, { fetchChart: yahoo(feed), nowMs: U(10, 21) });
    assert.equal(s.opinion.price, xm);
    assert.equal(s.opinion.xm, true);
    assert.equal(s.opinion.gap, -26);
    // Yahoo reaches the invalidation in futures terms, XM does not: nothing yet
    feed.five.push([U(10, 25), last, last + 30, last - 1, last + 20]);
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 35) });
    let st = await asst.state();
    assert.equal(st.setups[0].status, 'watching', 'on XM the high was only ' + (xm + 30));
    feed.five.push([U(10, 40), last + 20, last + 37, last + 19, last + 30]);
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 50) });
    st = await asst.state();
    assert.equal(st.setups[0].status, 'invalidated');
    // a chart reader's setup (Yahoo's prices) is passed on in XM's
    await redis.set(asst.A.seen, U(10, 50));
    await redis.hset('exp:ta:pos', { 'own-GOLD-H1-2': { id: 'own-GOLD-H1-2', market: 'Gold', direction: 'BUY', entry: 3700, sl: 3680, tf: 'H1', opened_at: new Date(U(10, 55)).toISOString(),
      own: { mk: 'GOLD', tf: 60, wave: 2 }, levels: { invalid: 3681, confirm: 3720, target: 3760 } } });
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(11, 5) });
    const r = (await asst.state()).alerts.find((a) => a.kind === 'reader');
    assert.deepEqual([r.data.entry, r.data.sl, r.data.invalidation, r.data.confirmation, r.data.tp1], [3674, 3654, 3655, 3694, 3734]);
    assert.match(r.text, /at 3674, stop 3654, invalidation 3655, confirmation 3694 \(XM prices\)$/);
  } finally { asst.io.quote = async () => null; }
});

test('big news: a warning on the setup, and one alert 40 minutes before for the markets with a live setup', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  const at = new Date(U(11)).toISOString();
  asst.io.fetch = async () => ({ ok: true, status: 200, json: async () => [{ title: 'Federal Funds Rate', country: 'USD', date: at, impact: 'High', forecast: '4.25%', previous: '4.00%' },
    { title: 'FOMC Statement', country: 'USD', date: at, impact: 'High' }, { title: 'Bank Holiday', country: 'JPY', date: at, impact: 'Holiday' }, { title: 'GDP m/m', country: 'GBP', date: at, impact: 'High' }] });
  try {
    const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'limit', entry: last - 10, sl: last - 30 }, { fetchChart: yahoo(feed), nowMs: U(10, 5) });
    assert.ok(s.opinion.checks.some((c) => c.ok === false && /^Big news: USD Federal Funds Rate, FOMC Statement at 11:00 UTC \(in 55 minutes\)\. Prices jump/.test(c.text)), JSON.stringify(s.opinion.checks));
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 10) });
    assert.equal((await asst.state()).alerts.filter((a) => a.kind === 'news').length, 0, '50 minutes before: not yet');
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 25) });
    await asst.check({ fetchChart: yahoo(feed), nowMs: U(10, 40) });
    const news = (await asst.state()).alerts.filter((a) => a.kind === 'news');
    assert.equal(news.length, 1, 'once');
    assert.equal(news[0].text, 'Big news: USD Federal Funds Rate, FOMC Statement at 11:00 UTC (in 35 minutes). You have a setup on Gold: prices can jump and hit stops in the spike.');
    assert.ok((await asst.eaAlerts(U(10, 41))).some((l) => /^ALERT\|[a-z0-9]+\|Big news: USD Federal Funds Rate/.test(l)), 'it reaches MT5');
  } finally { asst.io.fetch = NO_NEWS; }
});

test('chat: it keeps the market of the conversation and gets the swings with prices, the open trade\'s profit or loss, and the news', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  const at = new Date(U(13, 30)).toISOString();
  asst.io.fetch = async () => ({ ok: true, status: 200, json: async () => [{ title: 'CPI y/y', country: 'USD', date: at, impact: 'High' }, { title: 'Core CPI m/m', country: 'USD', date: at, impact: 'High' }] });
  try {
    const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'market', sl: last - 25 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
    assert.ok(s.opinion.checks.some((c) => c.ok === null && c.text === 'Big news in the next day: USD CPI y/y, Core CPI m/m at 13:30 UTC (in 3 hours).'), JSON.stringify(s.opinion.checks));
    assert.ok(!(await asst.act({ id: s.id, act: 'trade' }, { fetchChart: yahoo(feed), nowMs: U(10, 21) })).error);
    const sent = [];
    const fetchImpl = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
    await asst.chat({ message: 'Gold, after the rate decision, looks like a wave 1...' }, { fetchImpl, fetchChart: yahoo(feed), nowMs: U(10, 30) });
    const r = await asst.chat({ message: 'couldn\'t you access the chart ?' }, { fetchImpl, fetchChart: yahoo(feed), nowMs: U(10, 31) });
    const sys = sent[1].messages[0].content;
    assert.match(sys, /never say you cannot see or access the chart/);
    assert.match(sys, /Gold \(XM symbol GOLD\): price now [\d.]+, in Yahoo's prices/);
    assert.match(sys, /1-hour swings, oldest first: .*(high|low) [\d.]+ \(\d+ Dec \d\d:\d\d\)/);
    assert.match(sys, /If that swing is a wave 1 \(or A\) (up|down), the pullback is wave 2 \(or B\): wrong (below|above) [\d.]+, usual zone [\d.]+ to [\d.]+/);
    assert.match(sys, /4-hour chart: /);
    assert.match(sys, /Open paper trade: bought [\d.]+ lots at [\d.]+ on 9 Dec 10:21, stop [\d.]+; now [\d.]+: [+−]\$[\d.]+ \(-?[\d.]+R\), the stop is [\d.]+ away/);
    assert.match(sys, /Big news for it \(last 12 hours, next 24\): USD CPI y\/y, Core CPI m\/m at 13:30 UTC \(in 3 hours\)/);
    assert.deepEqual(r.reply.markets, ['GOLD'], 'from the earlier message');
    assert.equal(sent[1].messages.length, 4, 'the system message, the earlier exchange and the new message');
    // nothing named anywhere: the open trade's market
    mem.set(asst.A.chat, []);
    const r2 = await asst.chat({ message: 'how is it going?' }, { fetchImpl, fetchChart: yahoo(feed), nowMs: U(10, 40) });
    assert.deepEqual(r2.reply.markets, ['GOLD']);
  } finally { asst.io.fetch = NO_NEWS; }
});

test('charts: the candles in XM\'s prices with the swings; the chart under a chat answer from its CHART line, else the swing\'s wave levels, with the client\'s trade lines', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  asst.io.quote = async () => ({ mid: last - 26 });
  try {
    const c = await asst.chartData({ market: 'XAUUSD', tf: 'H1' }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
    assert.equal(c.mk, 'GOLD');
    assert.equal(c.xm, true);
    assert.equal(c.digits, 2);
    assert.equal(c.rows.length, 120);
    assert.equal(c.rows[c.rows.length - 1][4], Math.round((hourly[hourly.length - 1][4] - 26) * 100) / 100, 'XM\'s prices');
    assert.ok(c.pivots.length >= 2 && c.pivots.every((p) => ['H', 'L'].includes(p.type) && p.t > 0));
    assert.match((await asst.chartData({ market: 'Tesla Motors' })).error, /Unknown market/);
  } finally { asst.io.quote = async () => null; }
  mem.clear();   // Yahoo's own prices from here

  // the CHART line: read, taken out of the text, a misread level (far from the price) dropped
  const d = asst.chartLine('Wave 2 is still possible.\n\n**CHART: 4-hour | invalidation 3,713.7 | wave 2 zone 3767.6–3784.3 | target 3900 | typo 37.5**');
  assert.equal(d.text, 'Wave 2 is still possible.');
  assert.equal(d.tf, 'H4');
  assert.deepEqual(d.levels.map((l) => [l.label, l.price, l.kind]), [['invalidation', 3713.7, 'inval'], ['target', 3900, 'tp'], ['typo', 37.5, 'level']]);
  assert.deepEqual(d.zones, [{ label: 'wave 2 zone', lo: 3767.6, hi: 3784.3 }]);

  const { setup: s } = await asst.addSetup({ market: 'GOLD', direction: 'BUY', tf: 'H1', entry_type: 'market', sl: last - 25 }, { fetchChart: yahoo(feed), nowMs: U(10, 20) });
  await asst.act({ id: s.id, act: 'trade' }, { fetchChart: yahoo(feed), nowMs: U(10, 21) });
  const say = (content) => async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
  const lv = Math.round(last * 100) / 100;
  const r = await asst.chat({ message: 'gold?' }, { fetchImpl: say(`Above ${lv - 20} it holds.\nCHART: 1-hour | support ${lv - 20} | far off 10`), fetchChart: yahoo(feed), nowMs: U(10, 30) });
  assert.equal(r.reply.text, `Above ${lv - 20} it holds.`);
  assert.equal(r.reply.chart.mk, 'GOLD');
  assert.equal(r.reply.chart.from, 'answer');
  assert.deepEqual(r.reply.chart.levels.map((l) => l.label), ['support', 'your buy', 'your stop'], 'the far level is dropped; the open trade is drawn');
  const r2 = await asst.chat({ message: 'and now?' }, { fetchImpl: say('No change.'), fetchChart: yahoo(feed), nowMs: U(10, 40) });
  assert.equal(r2.reply.chart.from, 'swings');
  assert.deepEqual(r2.reply.chart.levels.slice(0, 2).map((l) => l.kind), ['inval', 'confirm']);
  assert.equal(r2.reply.chart.zones.length, 1);
  assert.ok(r2.reply.chart.zones[0].lo < r2.reply.chart.zones[0].hi);
});

test('links: a TradingView snapshot gives its market (the chart is read for it); an idea its words; a saved layout is explained; no other page is fetched', async () => {
  mem.clear();
  const hourly = goldHours(), last = hourly[hourly.length - 1][4];
  const feed = { hourly, five: [[U(10), last, last + 1, last - 1, last]], price: last };
  const fetched = [];
  const page = (title, desc, img) => `<html><head><title>${title} — TradingView</title><meta property="og:title" content="${title}" />${desc ? `<meta property="og:description" content="${desc}" />` : ''}<meta property="og:image" content="${img}" /></head></html>`;
  asst.io.fetch = async (url) => {
    fetched.push(url);
    if (/\/x\/5f41Dj58/.test(url)) return { ok: true, url, text: async () => page('IC:XAUUSD Chart Image by someone', '', 'https://s3.tradingview.com/snapshots/5/5f41Dj58.png') };
    if (/\/chart\/XAUUSD\/16hRf9Rk-/.test(url)) return { ok: true, url, text: async () => page('GOLD - Countertrend correction before NFP for IC:XAUUSD by RLinda', 'Gold is consolidating in the 3550&ndash;3700 range &amp; the trend is down.', 'https://s3.tradingview.com/1/16hRf9Rk_big.png') };
    return { ok: false, status: 503 };
  };
  try {
    const snap = await asst.readLink('https://www.tradingview.com/x/5f41Dj58/');
    assert.deepEqual([snap.kind, snap.symbol, snap.mk, snap.image], ['snapshot', 'XAUUSD', 'GOLD', 'https://s3.tradingview.com/snapshots/5/5f41Dj58.png']);
    const idea = await asst.readLink('https://www.tradingview.com/chart/XAUUSD/16hRf9Rk-GOLD-Countertrend-correction-before-NFP/');
    assert.deepEqual([idea.kind, idea.mk, idea.image], ['idea', 'GOLD', 'https://s3.tradingview.com/1/16hRf9Rk_big.png']);
    assert.match(idea.words, /the trend is down/);
    assert.equal((await asst.readLink('https://www.tradingview.com/chart/AbCd1234/')).kind, 'layout');
    const n0 = fetched.length;
    assert.equal((await asst.readLink('https://192.168.0.1/admin')).kind, 'page');
    assert.equal((await asst.readLink('https://example.com/c.png')).image, 'https://example.com/c.png');
    assert.equal(fetched.length, n0, 'nothing but TradingView is fetched');

    let sys = null;
    const fetchImpl = async (url, o) => { sys = JSON.parse(o.body).messages[0].content; return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Read.' } }] }) }; };
    const r = await asst.chat({ message: 'what do you think of my count? https://www.tradingview.com/x/5f41Dj58/' }, { fetchImpl, fetchChart: yahoo(feed), nowMs: U(10, 30) });
    assert.deepEqual(r.reply.markets, ['GOLD'], 'the market of the snapshot');
    assert.match(sys, /Links in this message: a TradingView snapshot of XAUUSD \(Gold: its live chart is under "The charts now"\)/);
    assert.match(sys, /Gold \(XM symbol GOLD\): price now/);
    assert.match(r.reply.note, /cannot see pictures/);
    const r2 = await asst.chat({ message: 'https://www.tradingview.com/chart/AbCd1234/' }, { fetchImpl, fetchChart: yahoo(feed), nowMs: U(10, 31) });
    assert.match(r2.reply.note, /opens only for its owner: share a snapshot instead/);
  } finally { asst.io.fetch = NO_NEWS; }
});
