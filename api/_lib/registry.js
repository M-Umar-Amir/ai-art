// Loads and creates instrument specs at run time, so a Tradepedia profile switch
// (new symbols) works without a code change. See instruments.js for the spec rules.
const I = require('./instruments');
const { db } = require('./store');
const tradepedia = require('./tradepedia');
const market = require('./market');

const DYN = 'inst:dyn';
let loadedAt = 0;

async function hydrate(force = false) {
  if (!force && Date.now() - loadedAt < 30 * 60000) return;   // 107 KB a read: once per 30 min per instance (15 Dec; was 1 min)
  const h = (await db().hgetall(DYN)) || {};
  for (const [sym, spec] of Object.entries(h)) {
    if (!I.isStatic(sym)) I.register(sym, typeof spec === 'string' ? JSON.parse(spec) : spec);
  }
  loadedAt = Date.now();
}

// Make sure conversion rates exist for these symbols' quote currencies.
async function rates(symbols) {
  const need = new Set();
  for (const s of symbols) {
    const i = I.INSTRUMENTS[s];
    if (i && i.quote !== 'USD' && i.base !== 'USD' && !(I.RATES[i.quote] > 0)) need.add(i.quote);
  }
  await Promise.all([...need].map(async (cur) => { try { I.setRate(cur, await market.usdRate(cur)); } catch (e) { /* reported by pnl */ } }));
}

// Specs (and rates) for symbols that may be dynamic, e.g. open positions.
async function ready(symbols = []) {
  await hydrate();
  await rates(symbols.filter(Boolean));
}

// Resolve a provider symbol name to a registry symbol, creating a spec when needed.
// ref: a recent price (the signal entry); uid: a Tradepedia signal id for a live XM price.
async function ensure(name, { ref = null, uid = null } = {}) {
  let r = I.resolve(name);
  if (r.symbol) { await rates([r.symbol]); return { ...r, dynamic: !I.isStatic(r.symbol) }; }
  await hydrate();
  r = I.resolve(name);
  if (r.symbol) { await rates([r.symbol]); return { ...r, dynamic: true }; }

  let cat;
  try { cat = await tradepedia.catalogEntry(name); } catch (e) { return { symbol: null, confident: false, reason: `catalogue unavailable (${e.message})` }; }
  if (!cat) return { symbol: null, confident: false, reason: `"${name}" is not in Tradepedia's symbol list` };
  let price = ref;
  if (uid) { try { const d = await tradepedia.detail(uid); const last = d.candles[d.candles.length - 1]; if (last) price = last[4]; } catch (e) { /* use ref */ } }
  const spec = I.buildSpec(name, cat, price);
  if (!spec) return { symbol: null, confident: false, reason: `${name} (${cat.category}) cannot be modelled on the paper account` };
  const symbol = String(name);
  I.register(symbol, spec);
  await db().hset(DYN, { [symbol]: spec });
  await rates([symbol]);
  return { symbol, confident: true, dynamic: true, created: true };
}

module.exports = { hydrate, ready, ensure, rates };
