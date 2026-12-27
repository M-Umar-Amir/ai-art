// The new versions (client email, 12 Dec 2026): epical.art/trade/experiment. Each version has its own paper account and only
// writes xv:* keys. The main bots (Tradepedia desk V1, Chart reader 5 V1 "ta", Chart reader A+ V1 "ta41", Scalper V1 "sc",
// Dollar V1 "usd") are untouched and are shown on epical.art/trade.
//   c5v2  Chart reader 5 V2: V1's entries, profit booked as the lab picked (half at the 2nd Fibonacci level, rest on Wilder's
//         volatility exit, stop to break-even after the take)
//   c5v3  Chart reader 5 V3 "manual driven": V1's entries with the rules the user sets on the page (risk, exit, markets, charts)
//   apv2  Chart reader A+ V2: A+'s entries, Wilder's volatility exit (as Chart reader 5 V1)
//   apv3  Chart reader A+ V3: A+'s entries, Wilder + half at the 2nd Fibonacci level, break-even after
//   sc2   REMOVED 14 Dec (user: "remove both scalper bots"; V.sc2.removed): its open trades closed at the last price seen
//         on the first run after (meta.removed.sc2); its xv:sc2:* records are kept, nothing trades or shows it any more.
//         Scalper V2 was: the Elliott rule on 15-minute candles with the 1-hour and 4-hour trends agreeing and RSI divergence or the
//         golden zone; half at the 1st Fibonacci level, rest Wilder (15-minute chart), break-even after. No spread (as Scalper V1).
//   usd2  Dollar V2: the dollar lean at each closed 4-hour candle, 2% risk, Wilder + half at the 1st Fibonacci level
//   usd3  Dollar V3: the same on 1-hour candles (user amendment, 12 Dec). REMOVED 16 Dec (user: "remove dollar bot v3"; V.usd3.removed):
//         open trades closed once at the last price seen (meta.removed.usd3); xv:usd3:* records kept, nothing trades or shows it.
//   Double risk (user 14 Dec): the half-half profit bots (c5v2, apv3) risk twice their V1 (sc2 was doubled, then put back to
//         0.5% the same day with its half moved to the 2nd Fibonacci level: at the 1st a win paid half of what a loss cost) so the lot is big enough to
//         split in half (Dollar V2/V3 were already at 2%, double Dollar V1's 1%).
//   usd4  Dollar V4, SHOWN AS "Dollar V2" since 17 Dec (was "Dollar V3" since 16 Dec) (user: "rename dollar bot v4 to dollar bot v3"; key stays usd4, same account) (user 12 Dec: "max 20 dollar loss on 1000"): V1's own dollar rule on 1-hour candles, trailing stop + break-even,
//         each trade sized so its stop loses at most $20 (whatever the balance); since 13 Dec (user: "v4 + 20 trades a day") also the
//         daily target of 20 trades like the others (extras at 0.25% risk)
//   tp2   Tradepedia V2: the new profile (Gold, Silver, BTC, Oil, US30, US100, US500, EURUSD, GBPUSD, USDJPY; all timeframes;
//         strength 7-10)
//   tp3   Tradepedia V3: the 5 best market + strategy + timeframe combinations of the last 5 trading days, picked again each day
//   tp4   Tradepedia V4: every market, timeframes M5 to H1
// The Tradepedia versions use the desk's rulebook (Activated only, target 1 at least 2x the stop, 2% risk) and close on
// Tradepedia's record, like the desk.
//   ewp   Chart reader EWP Udemy: $1,000, since 17 Dec Sir Mudassir's EW Masterclass only (ewpcore.js: wave 3 on H1/H4 of the 41
//         markets, base-channel break entry; no other bot's rule, no KG); its own module (ewp.js), replayed once from 14 Dec 09:00 UTC (seedEwp) and live from then on. Lab: trading-automation/ml-lab/scripts/versions_lab.js, tradepedia_versions.js.
const { K, db } = require('./store');
const { INSTRUMENTS, pnl, round } = require('./instruments');
const { RULES } = require('./risk');
const deskRules = require('./rules');
const registry = require('./registry');
const experiment = require('./experiment');
const own = require('./ownsignals');
const hispread = require('./hispread');
const session = require('./session');   // 18 Dec: market sessions
const brake = require('./brake');   // 17 Dec (user): A+ V2 losing-streak brake   // 17 Dec (user): high-spread markets
const xmlive = require('./xmlive');
const xmspread = require('./xmspread');
const chartread = require('./chartread');
const dollar = require('./dollar');
const learn = require('./learn');
const tradepedia = require('./tradepedia');
const universe = require('./universe41');
const quota = require('./quota');
const ask = require('./ask');
const ewp = require('./ewp');
const williams = require('./williams');   // 26 Dec: the two Williams bots (wlb, wlm)
const evening = require('./evening');
const news = require('./news');
const family = require('./family');
const inverse = require('./inverse');
const pullback = require('./pullback');
const DRIFT = require('./drift');   // 17 Dec: live vs lab   // 17 Dec: the Superbot's large-candle pullback (Fibonacci version)

const HOUR = 3600000, M5 = 300000, M15 = 900000, DAY = 86400000;
const P2 = ['GOLD', 'SILVER', 'BTCUSD', 'US30Cash', 'US100Cash', 'US500Cash', 'EURUSD', 'GBPUSD', 'USDJPY'];
// XM's spread for a market of the 41 (user 14 Dec: "ensure XM spread is included" on every bot): the median XM quote, or its share
// of the price; a buy fills one spread higher, a sell closes one spread higher (walkX).
const scSpread = (mk, price, dg) => { const a = own.ALL[mk] || {}; return a.spread != null ? a.spread : round((a.bp || 0) / 1e4 * price, dg); };
const TF_M5_H1 = ['M5', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1'];
const OIL = ['OILCash', 'BRENTCash', 'OIL', 'BRENT'];   // user 14 Dec: Tradepedia V2 no longer trades oil (its losses came from oil sells)
// the Dollar versions wait for a smaller dollar move than V1 (user 14 Dec: their own rule had not fired since 12 Dec; gold and
// silver had a clear link but the dollar moved under 0.1%). The link stays at 0.2: Nasdaq, oil and Bitcoin had none (0.07-0.1).
const USD_RULE = { minMovePct: 0.05 };
const C5 = Object.keys(own.MARKETS);
// the Superbot's chart parts (17 Dec): Chart reader 5's markets are its C part, the other A+ markets its A part
const SB_RISK_CAP = 6.28;   // % of the balance, all open Superbot trades together (17 Dec; user: "change 8% to 6.28%")
const sbPartOf = (mk) => (C5.includes(mk) ? 'C' : 'A');
// 23 Dec: the Superbot's A+ part opens nothing new (ml-lab out/audit/eve, realistic XM costs: PF 0.91 / 0.83 / 0.94 in the three
// periods; without it the wallet did better in both halves and fell less). Its open trades run to their own exits.
const SB_A_ON = false;
const side1 = (s) => (s === 'BUY' ? 'buy' : 'sell');
const EXIT_NAMES = {
  vol: "Wilder's volatility exit", trailbe: 'trailing stop + break-even', fibA: 'half at the 1st Fibonacci level, rest Wilder, break-even after',
  fibB: 'a third at the 1st and 2nd Fibonacci levels, rest Wilder, break-even after', fibC: 'half at the 2nd Fibonacci level, rest Wilder, break-even after', fibCs: 'half at the 2nd Fibonacci level, rest Wilder, break-even after, step lock from +2R', vols: "Wilder's volatility exit, step lock from +2R", trailbes: 'trailing stop + break-even once +1R, step lock from +2R',
  volbe: "Wilder's volatility exit, break-even once +1R", volbes: "Wilder's volatility exit, break-even once +1R, step lock from +2R", fibCbes: 'half at the 2nd Fibonacci level, rest Wilder, break-even after or once +1R, step lock from +2R', fibCbe: 'half at the 2nd Fibonacci level, rest Wilder, break-even after or once +1R',
  tp1: 'all at 1R', half05: 'half at 0.5R, rest trails, break-even after', half1: 'half at 1R, rest trails, break-even after',
};
// what the lab found (per $10 at risk after XM's spread; picked on 17 Jul 2024 - 31 May 2026, unseen 3 Jun - 4 Dec 2026, this week 7-11 Dec)
const TESTS = {
  c5v2: { pick: 2.47, pickN: 361, unseen: 4.19, se: 1.59, unseenN: 122, week: -132, weekN: 5, v1: { pick: 3.89, unseen: 3.98, week: -132 } },
  apv2: { pick: 1.00, pickN: 927, unseen: 1.35, se: 1.30, unseenN: 278, week: -194, weekN: 11, v1: { pick: 0.86, unseen: 2.16, week: -186 } },
  apv3: { pick: 0.58, pickN: 938, unseen: 1.54, se: 1.02, unseenN: 281, week: -194, weekN: 11, v1: { pick: 0.86, unseen: 2.16, week: -186 } },
  sc2: { nospread: true, pick: 0.31, pickN: 7247, unseen: 0.54, se: 0.41, unseenN: 2455, recent: 0.84, perDay: 15.4, week: -935, weekN: 120, withSpread: { pick: -0.24, unseen: 0.02 } },
  usd2: { pick: -0.01, pickN: 429, unseen: 0.32, se: 1.00, unseenN: 169, week: -92, weekN: 11, v1: { pick: 0.47, unseen: 0.67, week: -71 } },
  usd4: { lab: true, from: '14 Oct', to: '11 Dec', end: 1311, trades: 512, won: 51, days20: '23 of 27', own: 1228, ownTrades: 26, ownWon: 58, week: 0, weekN: 0 },
  usd3: { pick: 0.26, pickN: 1289, unseen: -0.43, se: 0.57, unseenN: 528, week: -105, weekN: 19, v1: { pick: 0.47, unseen: 0.67, week: -71 } },
  sb: { sb: true, dyDx: 1.10, dyDxWithout: 1.04, fall: 22, unseenPF: 1.11, earlierPF: 1.31, perMonth: 17 },   // 21 Dec audit, XM fills (ml-lab out/audit, pb_xm_3x.json; was 1.51 / 1.10 / 21 / 1.42 / 1.38 / 125)
  w500: { w500: true, dollar: true, daily: true, unseen: 67, unseenN: 65, unseenWon: 89, unseenDrop: 2, twoY: 305, twoYDrop: 7, worstMonth: -4.5, worstMonthName: 'Aug 2025' },   // ml-lab w500_daytarget.js (15 Dec, daily 4, 2% risk, 3.25% day target)
  tp2: { week: -935, weekN: 92, won: 23, v1: { week: -864, weekN: 146, won: 27 } },
  tp3: { week: -74, weekN: 7, won: 29, note: 'picked on Mon-Wed, tested on Thu-Fri; on the days it was picked on: +$390' },
  tp4: { week: -698, weekN: 137, won: 29, v1: { week: -864, weekN: 146, won: 27 } },
};
const V = {
  c5v2: { removed: '2026-12-17', kind: 'chart', brief: "Chart reader 5's entries; half the profit taken at the 2nd Fibonacci level, the rest rides Wilder's exit; step lock from +2R (since 17 Dec); double risk (2%)", name: 'Chart reader 5 · V2', short: '5 V2', start: 5000, risk: 2, markets: C5, tfs: ['H1', 'H4'], exit: 'fibCs',
    about: "Chart reader 5's entries (gold, silver, Nasdaq, oil, Bitcoin on 1-hour and 4-hour charts). Profit booking: half at the 2nd Fibonacci level, the rest on Wilder's volatility exit, the stop to break-even after the take; since 17 Dec from +2R the stop also follows 1R behind the best whole R (step lock). 2% a trade (since 17 Dec all bots risk 2%), so the lot can be split in half." },
  c5v3: { removed: '2026-12-17', kind: 'chart', brief: "Chart reader 5's entries with your own risk, exit, markets and charts", name: 'Chart reader 5 · V3 (your rules)', short: '5 V3', start: 5000, risk: 2, markets: C5, tfs: ['H1', 'H4'], exit: 'vol', manual: true,
    about: "Chart reader 5's entries with the rules you set below: risk per trade, exit, markets and charts. It starts as V1." },
  apv2: { kind: 'chart', oneExtra: true, brief: "Chart reader A+'s entries with Wilder's volatility exit instead of the trailing stop; break-even once +1R (since 16 Dec); step lock from +2R: the stop 1R behind the best whole R (since 16 Dec)", name: 'Chart reader A+ · V2', short: 'A+ V2', start: 2000, risk: 2, markets: 'aplus', tfs: ['H1', 'H4'], exit: 'volbes',
    about: "Chart reader A+'s entries (the A+ markets, currencies not traded) with Wilder's volatility exit, as Chart reader 5 V1. Since 16 Dec new trades also move the stop to break-even once +1R (2-year test: +$9,860 instead of +$5,977, worst dip 28% instead of 41%). Since 24 Dec its extra trades are one per market and direction at 0.25% risk (before: every signal)." },
  apv3: { removed: '2026-12-17', kind: 'chart', brief: "Chart reader A+'s entries; Wilder's exit plus half the profit at the 2nd Fibonacci level; break-even once +1R (since 16 Dec); step lock from +2R (since 16 Dec); double risk (2%)", name: 'Chart reader A+ · V3', short: 'A+ V3', start: 5000, risk: 2, markets: 'aplus', tfs: ['H1', 'H4'], exit: 'fibCbes',
    about: "Chart reader A+'s entries with Wilder's volatility exit plus profit taking: half at the 2nd Fibonacci level, the stop to break-even after. 2% a trade (since 17 Dec all bots risk 2%), so the lot can be split in half. Since 16 Dec new trades also move the stop to break-even once +1R (2-year test: +$6,636 instead of +$6,031, worst dip 23% instead of 34%)." },
  // w500 (user 14 Dec: "$500 wallet test - model suited for this is chart reader 5 v2 - relevant markets are oil btc and nasdaq"):
  // Chart reader 5 V2's rule on $500, Oil + Bitcoin + Nasdaq only, own rule only (no extra trades, no phone questions), shown on
  // top of the Bots tab. Gold fits about once in six months on $500 and silver never (0.01 lot too big), so they are left out.
  // Lab (ml-lab scripts/w500.js): unseen Jun-11 Dec 2026 +39% (75 trades, 44% won, drop 23%); two years +79% (drop 32%).
  // 15 Dec (user: "from this chart choose everything except gbpusd d1, then update current $500 wallet bot with this"): the $500
  // wallet now runs Dollar V1's rule on 7 market + chart combinations, each with the profit taking that tested best for it
  // (ml-lab scripts/dollar_research.js -> out/dollar_research.log; picked before 1 Jun 2026, judged on 1 Jun-15 Dec 2026).
  // At 0.01 lot a half cannot be split: then the whole trade is closed at the take (wholeIfTiny).
  w500: { removed: '2026-12-17', kind: 'usd', brief: "Dollar V1's rule on 4 markets' daily candles with $500, 2% risk; closes everything once the day is up 3.25%", name: '$500 wallet test', short: '$500 test', start: 500, risk: 2, maxRisk: 2.4, dayTarget: 3.25, noExtras: true, wholeIfTiny: true,   // maxRisk: the 0.01 lot may risk up to 2.4% (lab)
    combos: [
      { mk: 'USDCAD', tf: 1440, exit: 'tp1' }, { mk: 'AUDUSD', tf: 1440, exit: 'half05' }, { mk: 'DJI', tf: 1440, exit: 'half1' },
      { mk: 'EURUSD', tf: 1440, exit: 'half05' },
      // 15 Dec (user): 2% risk, and every open trade closes once the day is up 3.25% ("keep it between 3 to 3.5 percent")
      // 15 Dec (user: "yes" to daily only at 1%): S&P 500 H4, EURUSD H1, GBPUSD H1 removed; they made the 57% drop (lab w500_drawdown.js)
    ],
    about: "Dollar V1's rule on daily candles: when a market has moved with (or against) the US dollar over the last 30 and 7 days and the dollar moved at least 0.1% in 24 hours, it trades the way the dollar points, with the stop 1.5 average daily candles away and 2% risk (on $500 most trades are the smallest lot, 0.01). Four markets, each with the profit taking that tested best: USDCAD (all at 1R), AUDUSD and EURUSD (half at 0.5R, rest trails), Dow Jones (half at 1R, rest trails). After a half is taken the stop goes to break-even; the rest trails 1.5 average candles behind the best close from +1R. A trade lasts at most 10 days. At 0.01 lot a half cannot be split, so the whole trade closes at that level. It judges each market once a day, just after midnight UTC. Day target: once the account (closed and open trades) is up 3.25% since midnight UTC, it closes every open trade and locks in the day. The 1-hour and 4-hour charts were removed on 15 Dec: they caused a 57% drop in the test. Its own trades only: no extra trades, no phone questions." },
  // sb Superbot (user 17 Dec: "deploy this bot with trades since 14 dec 2pm ... replace $500 with this superbot"; $2,000, real XM
  // lots, a trade the 0.01 lot cannot fit is skipped): ONE wallet with three parts (p.sbPart) -
  //   C  Chart reader 5 V1's rule on its 5 markets, 1.5% risk, Wilder + step lock ('vols'); never blocked by the other parts
  //   A  Chart reader A+ V1's rule on the other A+ markets, 0.5% risk, trailing stop + break-even + step lock ('trailbes'); the
  //      losing-streak brake (half risk after 3 A-part losses in a row); skips a market + direction the wallet already holds
  //   P  the large-candle pullback, Fibonacci version (pullback.js): 3x+ candles (21 Dec audit; was 1.618x+ with 1% / 0.25% / 0.1%
  //      tiers), limit at the 50% retracement (61.8% until 21 Dec) filled as XM fills it, 0.5% risk, Chart reader 5's exit, no 10 pm close; skips a market + direction already held
  // News: C closes trades in profit before big news (as Chart reader 5), A opens nothing within an hour of it (as A+), P checks
  // the candle (pullback.js). 10 pm: C and A close at +1R or more, else break-even (evening.SOFT); P keeps its trades.
  // Lab: ml-lab superbot_pb.js / fib_tier_stats.js: profit per dip 1.51 vs 1.10 without P; PDF Pullback-Bot-Fibonacci-2026-12-17.
  // Replayed once from 14 Dec 09:00 UTC (scratchpad replay.js + sb writer), live from then on (meta.sb_seeded).
  // 22 Dec (user: "50:15:15:20 live"): risk per trade C 1.25% / A 0.375% / P 0.375% (was 1.5 / 0.5 / 0.5); the last 20 is the 4th bot, 0.5%,
  // which runs inside the MT5 EA from XM's own prices (SuperbotMirror.mq5 2.00, ids sbd-...) and is shown in the MT5 section only.
  sb: { kind: 'chart', sb: true, brief: 'Chart reader 5 V1 + the Fibonacci large-candle pullback in one $2,000 wallet', name: 'Superbot', short: 'Superbot', start: 2000, risk: 1.25, markets: 'sb', tfs: ['H1', 'H4'], exit: 'vols', noExtras: true,
    parts: { C: { risk: 1.25, exit: 'vols', name: 'Chart reader 5' }, A: { risk: 0.375, exit: 'trailbes', name: 'Chart reader A+' }, P: { exit: 'vols', name: 'Fibonacci pullback' } },
    about: "One $2,000 wallet (its Chart reader A+ part has opened nothing new since 23 Dec: it lost money in the 2-year test after XM's costs). Chart reader 5 V1's Elliott rule on gold, silver, Nasdaq, oil and Bitcoin (1-hour and 4-hour) at 1.25% risk with Wilder's exit and the step lock; Chart reader A+ V1's rule on the other A+ markets at 0.375% risk with the trailing stop, break-even and step lock (half risk after 3 losses in a row), skipping a market and direction the wallet already holds; and the large-candle pullback: an hourly candle at least 3x the normal move, strong and with the daily trend, bought or sold with a limit order at its 50% retracement (12 hours; 61.8% until 21 Dec) that fills as XM fills it (a buy when XM's ask reaches the level, a sell on the bid; a stop touched in the fill hour counts), the stop at the candle's start, Chart reader 5's exit, at 0.375% risk (since 21 Dec: the smaller 1.618x and 2.5x candles lost money once fills were made realistic). Real XM lot sizes: a trade the 0.01 lot cannot fit is skipped." },
  // ewp: Sir Mudassir only since 17 Dec (ewpcore.js). Was (user 16 Dec: "under $500 wallet bot add one bot, expanded card style, 1000 dollar bot, mixture of A+ 5 dollar, 41 markets all
  // timeframes from M15 to D1, include udemy teachings, name it chart reader ewp udemy, simulate it since 14 Dec 2pm")
  // 21 Dec (user: "let superbot take near-miss trades, how do I test it on MT5 if it doesn't take trades"): a hidden paper
  // account that takes ONLY the Superbot's near misses (setups its rules passed on), at the smallest lot, up to the daily
  // target of 20 a day. Never counted in the Superbot's record; sbmirror.js sends its open trades to the MT5 EA as part 'N'.
  sbn: { kind: 'chart', hidden: true, extrasOnly: true, name: 'Superbot near misses (MT5 test)', short: 'SB near miss', start: 1000, risk: 0.25, markets: 'sb', tfs: ['H1', 'H4'], exit: 'vols', noExtras: false,
    brief: "The Superbot's near misses only, smallest lot, for testing the MT5 copy; not part of the Superbot's record" },
  ewp: { kind: 'ewp', brief: ewp.BRIEF, name: 'Chart reader EWP Udemy', short: 'EWP Udemy', start: ewp.START, risk: ewp.RISK, noExtras: true, exit: 'ewp',
    about: "Sir Mudassir's EW Masterclass only (since 17 Dec; before that it mixed in Chart reader 5 / A+, the Dollar check and KG's levels). It counts the waves of the 1-hour and 4-hour charts of the 41 markets and checks Elliott's three hard rules (wave 2 never past the start of wave 1, wave 4 never into wave 1, wave 3 never the shortest). It trades only wave 3: with waves 1 and 2 in place it waits for the break of wave 1's end and of the base channel (a line from the start of wave 1 to the end of wave 2, drawn again through the end of wave 1: the course's sign that wave 3 has started), for up to 12 candles; cancelled if the stop is reached first (the count was wrong). The stop sits beyond the end of wave 2; once wave 3 is over it moves to wave 1's end (wave 4 cannot overlap wave 1), then under each finished wave 4. 1% risk (2% until 23 Dec); no opening 21:00-23:00 UTC (wide spreads) or within an hour of big news for the market's currency; XM's spread at most 10% of the stop. One trade or order per market. In the 2-year test, wave-5 trades and the daily chart lost money, so they are off. Its own trades only. Trades since 14 Dec 2pm PKT (09:00 UTC) were replayed with the new rules on the candles of that time." },
  // 26 Dec (user: "dollar bot out, two Williams bots in", then "both ok" to 1B and the midpoint bot on paper): williams.js, Nasdaq only.
  // Own tested exits: no 10 pm close, no extras, no phone questions, not on MT5.
  wlb: { kind: 'wl', brief: "Nasdaq in New York hours: trades the break of half of yesterday's range from the open when daily Williams %R agrees; stop and target the same distance", name: 'Williams breakout', short: 'Williams', start: williams.START, risk: williams.RISK, noExtras: true, exit: 'wl',
    about: "Nasdaq 100 only, at most one trade a day, in New York hours (9:30 to 16:00). It buys when the price rises half of yesterday's range above today's open and sells when it falls that far below it, only if daily Williams %R (14 days) is on the same side of -50. Stop half of yesterday's range away, target the same distance, otherwise it closes at New York's close. 1% risk (at least XM's smallest lot, 0.1). In the lab, 2020 to 2026 after costs: 59% won, profit factor 1.35, about $3 a week or $14 a month on $2,000, largest fall 11%." },
  wlm: { kind: 'wl', brief: "Nasdaq in New York hours: trades the second 15-minute test of yesterday's middle, out on the EMA 9/21 cross; it lost in the lab, kept to watch", name: 'Midpoint test', short: 'Midpoint', start: williams.START, risk: williams.RISK, noExtras: true, exit: 'wl',
    about: "Nasdaq 100 only, at most one trade a day, in New York hours (9:30 to 16:00). When a second 15-minute candle touches the middle of yesterday's range and closes back on the side it came from, it enters at the next candle. Stop half of yesterday's range away; out when the 15-minute EMA 9 crosses EMA 21 against it, otherwise at New York's close. 1% risk (at least XM's smallest lot, 0.1). In the lab, 2020 to 2026 after costs, it lost: 41% won, profit factor 0.92, about $0.50 lost a month on $2,000. Paper only, to watch." },
  sc2: { kind: 'm15', brief: "15-minute Elliott wave pullbacks when the 1-hour and 4-hour trends agree; half off at the 2nd Fibonacci level", name: 'Scalper · V2', short: 'Scalper V2', removed: '2026-12-14', start: 5000, risk: 0.5, exit: 'fibC',
    about: 'The Elliott wave rule on 15-minute candles of the 41 markets: the 1-hour and 4-hour trends agree, a wave 2 or 4 pullback with RSI divergence or in the golden zone. Half at the 2nd Fibonacci level (since 14 Dec; it was the 1st, where a win paid half of what a loss cost), the rest on Wilder\'s exit, break-even after. 0.5% risk, like Scalper V1 (back from 1% on 14 Dec after it lost 10 of 12). Pays XM\'s spread (since 14 Dec; before that it paid none).' },
  usd2: { removed: '2026-12-17', kind: 'usd', brief: "Follows the US dollar's move on 4-hour candles of gold, silver, Nasdaq, oil, Bitcoin; double risk: 2% (up to 11% when the 0.01 lot needs it), Wilder + Fibonacci exit", name: 'Dollar · V2', short: 'Dollar V2', start: 1000, risk: 2, maxRisk: 11, tf: 240, exit: 'fibA',
    about: "The dollar's lean (its 24-hour move of 0.05% or more since 14 Dec, and its link with each market) at each closed 4-hour candle of gold, silver, Nasdaq, oil and Bitcoin. 2% risk (since 17 Dec all bots risk 2%), stop 1.5 average candles; half at the 1st Fibonacci level, the rest on Wilder's exit." },
  usd3: { kind: 'usd', removed: '2026-12-16', brief: "Follows the US dollar's move on 1-hour candles; double risk (2%), Wilder + Fibonacci exit", name: 'Dollar · V3', short: 'Dollar V3', start: 1000, risk: 2, tf: 60, exit: 'fibA',
    about: "The same as V2 on 1-hour candles: 2% risk (since 17 Dec all bots risk 2%), Wilder's exit with half at the 1st Fibonacci level." },
  usd4: { removed: '2026-12-17', kind: 'usd', brief: "Dollar V1's own rule on 1-hour candles; each of its own trades loses at most $20; plus extra trades up to 20 a day", name: 'Dollar · V2 ($20 max loss)', short: 'Dollar V2', start: 1000, risk: 2, maxUsd: 20, noExtras: false, tf: 60, exit: 'trailbe',
    about: "Dollar V1's own rule with a smaller move: the dollar's 24-hour move (0.05% or more since 14 Dec; V1 waits for 0.1%) and its clear link with gold, silver, Nasdaq, oil or Bitcoin, at each closed 1-hour candle. Stop 1.5 average candles, trailing stop + break-even. Each trade is sized so its stop loses at most $20 (lot rounded down; if even the smallest lot would lose more, it skips the trade). Like the other versions it aims for 20 trades a day: when its own rule is behind, it adds extra trades at 0.25% risk (about $2.50 each), Monday-Friday until 20:30 UTC." },
  tp2: { kind: 'tp', removed: true, brief: "Tradepedia's new profile: 9 markets (oil dropped 14 Dec), strength 7-10, the desk's rulebook", name: 'Tradepedia · V2', short: 'Tradepedia V2', start: 1000, risk: 2,
    about: 'The new profile: Gold, Silver, BTC, US30, US100, US500, EURUSD, GBPUSD, USDJPY (oil dropped on 14 Dec: its oil sells lost); every timeframe; strength 7-10. The desk\'s rulebook (target 1 at least 2x the stop, 2% risk); closes on Tradepedia\'s record.' },
  tp3: { kind: 'tp', removed: true, brief: "Only Tradepedia's 5 best market + strategy + timeframe combinations of the last 5 trading days", name: 'Tradepedia · V3 (top 5)', short: 'Tradepedia V3', start: 1000, risk: 2,
    about: 'Only the 5 best market + strategy + timeframe combinations of the last 5 trading days (after XM\'s spread, at least 3 finished signals each), picked again every day. The desk\'s rulebook; closes on Tradepedia\'s record.' },
  tp4: { kind: 'tp', removed: true, brief: "PAUSED 14 Dec (down to $183): every Tradepedia market, timeframes M5 to H1 only, the desk's rulebook", name: 'Tradepedia · V4 (M5-H1)', short: 'Tradepedia V4', start: 1000, risk: 2, paused: '2026-12-14',
    about: 'PAUSED on 14 Dec: $1,000 had fallen to $183 (2 of 20 won that morning). It takes no new trades, extras included; open trades still close on Tradepedia\'s record. Rule: every market, timeframes M5 to H1 only, the desk\'s rulebook.' },
  // inverse accounts (17 Dec, inverse.js): the opposite of each bot's rejected setups, 2% risk, the parent's exit
  i_ta: { removed: '2026-12-18', kind: 'inv', parent: 'ta', name: 'Chart reader 5 · V1 inverse', short: '5 V1 inv', start: 5000, risk: 2, exit: 'vols', noExtras: true },
  i_c5v2: { removed: '2026-12-17', kind: 'inv', parent: 'c5v2', name: 'Chart reader 5 · V2 inverse', short: '5 V2 inv', start: 5000, risk: 2, exit: 'fibCs', noExtras: true },
  i_c5v3: { removed: '2026-12-17', kind: 'inv', parent: 'c5v3', name: 'Chart reader 5 · V3 inverse', short: '5 V3 inv', start: 5000, risk: 2, exit: 'vol', noExtras: true },
  i_ta41: { removed: '2026-12-18', kind: 'inv', parent: 'ta41', name: 'Chart reader A+ · V1 inverse', short: 'A+ V1 inv', start: 5000, risk: 2, exit: 'trailbes', noExtras: true },
  i_apv2: { removed: '2026-12-18', kind: 'inv', parent: 'apv2', name: 'Chart reader A+ · V2 inverse', short: 'A+ V2 inv', start: 5000, risk: 2, exit: 'volbes', noExtras: true },
  i_apv3: { removed: '2026-12-17', kind: 'inv', parent: 'apv3', name: 'Chart reader A+ · V3 inverse', short: 'A+ V3 inv', start: 5000, risk: 2, exit: 'fibCbes', noExtras: true },
  i_usd: { removed: '2026-12-18', kind: 'inv', parent: 'usd', name: 'Dollar · V1 inverse', short: 'Dollar V1 inv', start: 1000, risk: 2, exit: 'trailbe', noExtras: true },
  i_usd2: { removed: '2026-12-17', kind: 'inv', parent: 'usd2', name: 'Dollar · V2 inverse', short: 'Dollar V2 inv', start: 1000, risk: 2, maxRisk: 11, exit: 'fibA', noExtras: true },
  i_usd4: { removed: '2026-12-17', kind: 'inv', parent: 'usd4', name: 'Dollar · V2 inverse ($20 max loss)', short: 'Dollar V2 inv', start: 1000, risk: 2, maxUsd: 20, exit: 'trailbe', noExtras: true },
};
const PARENT_NAMES = { ta: 'Chart reader 5 V1', ta41: 'Chart reader A+ V1', usd: 'Dollar V1' };
for (const [b, v] of Object.entries(V)) if (v.kind === 'inv') {
  const pn = (V[v.parent] && V[v.parent].name) || PARENT_NAMES[v.parent];
  v.brief = `The opposite of ${pn}'s rejected setups: is "wrong" really wrong?`;
  v.about = `Since 17 Dec: every setup ${pn}'s own chart rule rejects (${/usd/.test(v.parent) ? "the dollar's lean too weak" : 'no clean wave 2/4, the candle against it, the stop or target out of range, the daily/4-hour trend disagreeing, no RSI divergence or Fibonacci zone'}) opens here the other way: a rejected buy becomes a sell and the reverse. Same stop distance mirrored (the setup's own, else 1.5 average candles), ${pn}'s exit, 2% risk${v.maxUsd ? `, at most $${v.maxUsd} lost a trade` : ''}. Safety skips (news, wide spread, an open trade, the linked-markets limit) are not inverted. One trade per market and chart at a time.`;
}
const BOTS = Object.keys(V).filter((b) => !V[b].removed);
const REMOVED_V = Object.keys(V).filter((b) => V[b].removed);   // 14 Dec: Scalper V2; 17 Dec (user: "remove under 1.1 except $500 and ewp", profit factor since 14 Dec): Chart reader 5 V2 1.01, V3 1.06, Dollar V2 0.33 + their inverse accounts; Dollar V3 renamed Dollar V2; later 17 Dec (user: "then drop dollar v2 and a+ v3"): Dollar V2 (usd4) and A+ V3 + their inverse accounts; 18 Dec (user OK, Vercel Hobby Active CPU at 75%): the 4 remaining inverse accounts
// the main bots on epical.art/trade (user, 12 Dec: "for every bot write its one line brief explanation in brackets")
const MAIN_BRIEF = {
  desk: "Follows Tradepedia's Activated signals with the rulebook: target 1 at least 2x the stop, 2% risk",
  ta: 'Its own Elliott wave trades on gold, silver, Nasdaq, oil and Bitcoin (1-hour and 4-hour); Wilder\'s volatility exit; step lock from +2R (since 16 Dec)',
  ta41: 'The same Elliott rule on the A+ markets (currencies not traded); trailing stop with a break-even lock; step lock from +2R (since 16 Dec)',
  usd: "Trades gold, silver, Nasdaq, oil and Bitcoin when the US dollar's move points the same way; trailing stop",
};
const MAX_OPEN_RISK = 20, KEEP_CLOSED = 500, KEEP_LOG = 200, LOOKBACK_MS = 6 * HOUR;
const X = {
  quota: 'xv:quota',   // hash bot -> { day, own, extra }: the daily target of 20 trades (quota.js; user 12 Dec: "minimum 20 trades a day")
  ewpPend: 'xv:ewp:pend', ewpSeen: 'xv:ewp:seen', eve: 'xv:eve', sbPend: 'xv:sb:pend',   // sbPend: the Superbot's waiting pullback orders (17 Dec)   // eve: the UTC day of the last evening close (evening.js)
  meta: 'xv:meta', lock: 'xv:lock', seen: 'xv:seen', done: 'xv:done', snap: 'xv:snap', pick: 'xv:tp3:pick', settings: 'xv:c5v3:settings',
  bal: (b) => `xv:${b}:balance`, pos: (b) => `xv:${b}:pos`, closed: (b) => `xv:${b}:closed`, log: (b) => `xv:${b}:log`, day: (b) => `xv:${b}:day`,
};
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const isoOf = (ms) => new Date(ms).toISOString();
// maxRisk (user, 12 Dec: "Dollar bot v2, increase size limit"): the most one trade may risk when even the smallest lot is above
// the usual band (risk x 1.2). Only lets the 0.01 lot through on wide stops; normal trades keep their size.
const rulesFor = (riskPct, maxRisk) => { const r = { ...deskRules.riskRules(RULES, { riskPct, maxOpenRisk: MAX_OPEN_RISK }), maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
  if (maxRisk > r.maxPct) r.maxPct = maxRisk; return r; };

// maxUsd (Dollar V4, user 12 Dec: "max 20 dollar loss on 1000"): the stop may lose at most `usd` dollars whatever the balance;
// the lot is rounded down and must lose at least 80% of it, else the trade is skipped
const capUsd = (r, usd, balance) => { if (!usd) return r; const pc = (usd / Math.max(1, balance)) * 100;
  return { ...r, targetPct: pc, maxPct: pc, minPct: pc * 0.8, nearest: false }; };

// ---- the user's rules for Chart reader 5 V3 ----
const MANUAL_DEFAULT = { risk: 2, exit: 'vol', markets: C5, tfs: ['H1', 'H4'] };   // 2% since 17 Dec (user: "for all bots do 2% risk")
// views (user 13 Dec: "add a consider buy/sell option in it"): per market { side, until (ISO or null), set_at, price }. While
// one is on, Chart reader 5 V3 takes no trade the other way on that market (its own, extra or asked); like the desk's kill switch.
const VIEW_HOURS = [4, 24, 168, 0];
function cleanViews(v, nowMs = Date.now()) {
  const out = {};
  for (const [mk, x] of Object.entries(v && typeof v === 'object' ? v : {})) {
    if (!C5.includes(mk) || !x || !['BUY', 'SELL'].includes(x.side)) continue;
    if (x.until && Date.parse(x.until) <= nowMs) continue;
    out[mk] = { side: x.side, until: x.until || null, set_at: x.set_at || null, price: Number.isFinite(Number(x.price)) ? Number(x.price) : null };
  }
  return out;
}
const againstView = (st, mk, side, nowMs) => { const v = cleanViews(st && st.views, nowMs)[mk]; return !!(v && side && v.side !== side); };
const viewWord = (v) => (v.side === 'BUY' ? 'you said consider buying' : 'you said consider selling');
const cleanRisk = (v, dflt) => { const r = Number(v); return Number.isFinite(r) ? Math.min(3, Math.max(0.25, Math.round(r * 4) / 4)) : dflt; };
const cleanTfs = (v, dflt) => (Array.isArray(v) ? v : dflt).filter((t) => own.TFS[t]);
// per (user 13 Dec: "chart reader v3 - market specific risk selection, exit plan and options"): each market its own
// { on, risk, exit, tfs }. The top-level risk / exit / tfs are the defaults a market starts from; markets = the ones on.
function cleanSettings(s) {
  const o = { ...MANUAL_DEFAULT, ...(s || {}) };
  const risk = cleanRisk(o.risk, 1), exit = EXIT_NAMES[o.exit] ? o.exit : 'vol', tfs = cleanTfs(o.tfs, ['H1', 'H4']);
  const on0 = (Array.isArray(o.markets) ? o.markets : C5).filter((m) => C5.includes(m));
  const per = {};
  for (const mk of C5) {
    const x = (o.per && typeof o.per === 'object' && o.per[mk]) || {};
    const t = cleanTfs(x.tfs, tfs);
    per[mk] = { on: x.on == null ? on0.includes(mk) : !!x.on, risk: cleanRisk(x.risk, risk), exit: EXIT_NAMES[x.exit] ? x.exit : exit, tfs: t.length ? t : tfs };
  }
  const markets = C5.filter((mk) => per[mk].on);
  return { views: cleanViews(o.views), risk, exit, markets, tfs: [...new Set(markets.flatMap((mk) => per[mk].tfs))].sort(), per };
}
async function setSettings(body) {
  const old = await db().get(X.settings);
  // a change to one market (the page saves each market as it is changed) keeps the others as they were
  let per;
  if (body.per && typeof body.per === 'object') {
    per = { ...cleanSettings(old).per };
    for (const [mk, x] of Object.entries(body.per)) if (per[mk] && x && typeof x === 'object') per[mk] = { ...per[mk], ...x };
  }
  const s = cleanSettings({ ...(per ? old || {} : {}), ...body, per, views: (old && old.views) || {} });
  if (!s.markets.length) return { error: 'pick at least one market' };
  if (!s.tfs.length) return { error: 'pick at least one chart (1-hour or 4-hour)' };
  await db().set(X.settings, { ...s, at: new Date().toISOString() });
  return { ok: true, settings: s };
}

// ---- Fibonacci profit levels ----
// Elliott setups: wave 1 projected from the pullback's low (entering wave 3: 1.0, 1.618, 2.618 x wave 1; entering wave 5:
// 0.618, 1.0, 1.618 x wave 1), only levels beyond the entry price.
function fibElliott(w, J, price) {
  const side = J.side === 'BUY' ? 1 : -1, zz = chartread.zigzag(w, 1.5 * J.atr);
  const P = zz.pivots.map((p) => p.p * side), n = P.length - 1, pv = J.close * side;
  if (n < (J.wave === 4 ? 3 : 1)) return [];
  const low = Math.min(zz.open ? zz.open.p * side : pv, pv);
  const L1 = J.wave === 4 ? P[n - 2] - P[n - 3] : P[n] - P[n - 1];
  const ks = J.wave === 4 ? [0.618, 1.0, 1.618] : [1.0, 1.618, 2.618];
  return ks.map((k) => (low + k * L1) * side).filter((v) => side * (v - price) > 0);
}
// Any other trade: the last finished swing the trade's way, projected from the latest opposite turn (or the price) at 1.0, 1.618.
function fibSwing(w, side, atr, price) {
  const zz = chartread.zigzag(w, 1.5 * atr), P = zz.pivots.map((p) => ({ v: p.p * side, top: (p.type === 'H') === (side > 0) }));
  const pv = w[w.length - 1][4] * side;
  let leg = null;
  for (let i = P.length - 1; i >= 1; i--) if (P[i].top && !P[i - 1].top) { leg = P[i].v - P[i - 1].v; break; }
  const lastLow = [...P].reverse().find((p) => !p.top);
  const baseV = Math.min(lastLow ? lastLow.v : pv, pv);
  if (!(leg > 0)) return [];
  return [1.0, 1.618].map((k) => (baseV + k * leg) * side).filter((v) => side * (v - price) > 0);
}
// the take-profit plan: [[price, share of the first volume]] + runner + break-even
function planOf(exit, F) {
  const t = (arr) => arr.filter((x) => x[0] != null && Number.isFinite(x[0]));
  if (exit === 'fibA') return { runner: 'vol', be: 'first', takes: t([[F[0], 0.5]]) };
  if (exit === 'fibB') return { runner: 'vol', be: 'first', takes: t([[F[0], 1 / 3], [F[1], 1 / 3]]) };
  if (exit === 'fibC') return { runner: 'vol', be: 'first', takes: t([[F[1], 0.5]]) };
  // 17 Dec (user: "add to all 3", ml-lab stop_lab.js + stop_overlay.js): Chart reader 5 V2 + the step lock from +2R
  if (exit === 'fibCs') return { runner: 'vol', be: 'first', takes: t([[F[1], 0.5]]), step: true };
  // 16 Dec (user: yes to break-even at +1R where the 2-year test gained: A+ V2 and A+ V3 only; ml-lab versions_lab_be.js / versions_2y_be.js)
  if (exit === 'volbe') return { runner: 'vol', be: '1R', takes: [] };
  if (exit === 'fibCbe') return { runner: 'vol', be: 'both', takes: t([[F[1], 0.5]]) };
  if (exit === 'trailbe') return { runner: 'trail', be: '1R', takes: [] };
  // 16 Dec (user: OK to the step lock from +2R, ml-lab versions_2y_gb.js): A+ V2 / A+ V3 + the stop 1R behind the best whole R from +2R
  if (exit === 'volbes') return { runner: 'vol', be: '1R', takes: [], step: true };
  if (exit === 'fibCbes') return { runner: 'vol', be: 'both', takes: t([[F[1], 0.5]]), step: true };
  // R-based (15 Dec, $500 wallet): F = [entry + side x 0.5R, entry + side x 1R]
  if (exit === 'tp1') return { runner: 'none', be: null, takes: t([[F[1], 1]]) };
  if (exit === 'half05') return { runner: 'ctrail', be: 'first', takes: t([[F[0], 0.5]]) };
  if (exit === 'half1') return { runner: 'ctrail', be: 'first', takes: t([[F[1], 0.5]]) };
  if (exit === 'ctrailbe') return { runner: 'ctrail', be: null, takes: [] };
  // 17 Dec, inverse accounts of the V1 bots: Chart reader 5 V1 = Wilder + step lock, A+ V1 = trail + break-even + step lock
  if (exit === 'vols') return { runner: 'vol', be: null, takes: [], step: true };
  if (exit === 'trailbes') return { runner: 'trail', be: '1R', takes: [], step: true };
  return { runner: 'vol', be: null, takes: [] };
}

const TF_NAME = { 15: 'M15', 60: 'H1', 240: 'H4', 1440: 'D1' };
// Dollar V1's rule at time T for a market's hourly bars (the $500 wallet, lab dollar_research.js leanAt): its link with the
// dollar index over 30 and 7 days from hourly closes before T, and the dollar's 24-hour move; null without prices.
function linkAt(hourly, dx, T) {
  if (!hourly || !dx || dx.length < 50) return null;
  const hT = Math.floor(T / HOUR) * HOUR, cut = (a) => a.filter((q) => q[0] >= hT - 31 * DAY && q[0] < hT).map((q) => [q[0], q[4]]);
  const a = cut(hourly), u = cut(dx);
  const c30 = dollar.corr(dollar.pairedReturns(a, u, hT - 30 * DAY, hT)), c7 = dollar.corr(dollar.pairedReturns(a, u, hT - 7 * DAY, hT));
  const usd24 = dollar.changePct(u, hT, DAY);
  return { ...dollar.lean({ r30: c30.r, r7: c7.r, beta: c30.beta }, usd24), usd24: round(usd24, 2), r30: c30.r == null ? null : round(c30.r, 2) };
}

// ---- the exit of an open trade ----
// Replays the trade from its open on the bars (hourly, then 5-minute where there are some): the stop first, then the takes
// (each once), then the runner: Wilder's volatility exit at the closes of the trade's chart (best close -/+ 3 x ATR(7)), or the
// 1.5-ATR trail from +1R at hourly closes. 48 candles of the chart at most. Returns { events: [{ kind: 'take', k, price, at }],
// exit: { price, reason, at } | null, sl, vstop } with prices before the spread (a sell pays it in book()).
function walkX(p, bars, chart, nowMs) {
  const x = p.x, side = p.direction === 'BUY' ? 1 : -1, sd = Math.abs(p.entry - x.sl0), sp = p.spread || 0;
  const beAt = side > 0 ? p.entry : p.entry - sp;   // not rounded: a touch of the exact level counts (lab parity)
  let stop = x.sl0, best = p.entry, bestC = p.entry, vstop = null, last = null, firstTake = false;
  // a stop you set by hand (Chart reader 5 V3, 13 Dec: x.slMan { px, at }): from the first bar after the change your stop
  // replaces the bot's, and the bot stops moving it (no trail, no break-even); profit taking and Wilder's exit still work
  const man = x.slMan && (x.slMan.none || Number.isFinite(x.slMan.px)) ? x.slMan : null;   // none: you removed the stop
  let manOn = false;
  const events = [];
  for (const [t, h, l, c, len] of bars) {
    if (t < (x.walkFrom || Date.parse(p.opened_at))) continue;   // walkFrom: the Superbot's pullback fills inside a closed bar
    if (t + len > x.deadline) break;
    if (x.hs && !manOn) stop = hispread.floor(x.hs, t, stop, side);   // 17 Dec: high-spread protection
    if (man && !manOn && t >= man.at) { stop = man.none ? null : man.px; manOn = true; }
    if (stop != null && (side > 0 ? l <= stop : h >= stop)) {
      const why = manOn ? 'your-stop' : stop === x.sl0 ? 'stop-loss' : Math.abs(stop - beAt) < 1e-12 ? 'break-even' : 'trailing-stop';
      return { events, exit: { price: stop, reason: why, at: Math.min(t + len, nowMs) }, sl: stop, vstop };
    }
    (x.takes || []).forEach((tk, k) => {
      if (tk.hit != null) { if (!firstTake) firstTake = true; return; }
      if (side > 0 ? h >= tk.px : l <= tk.px) { tk.hit = t + len; events.push({ kind: 'take', k, price: tk.px, at: Math.min(t + len, nowMs) }); firstTake = true; }
    });
    if ((x.be === 'first' || x.be === 'both') && firstTake && !manOn) stop = side > 0 ? Math.max(stop, beAt) : Math.min(stop, beAt);
    last = c; best = side > 0 ? Math.max(best, h) : Math.min(best, l);
    const up1R = side * (best - p.entry) >= sd;
    if (x.step && !manOn && side * (best - p.entry) >= 2 * sd) { const lk = Number((p.entry + side * (Math.floor(side * (best - p.entry) / sd) - 1) * sd).toPrecision(8)); stop = side > 0 ? Math.max(stop, lk) : Math.min(stop, lk); }   // step lock (16 Dec)
    if ((x.be === '1R' || x.be === 'both') && up1R && !manOn) stop = side > 0 ? Math.max(stop, beAt) : Math.min(stop, beAt);
    if (x.runner === 'trail' && !manOn && (t + len - (x.off || 0)) % HOUR === 0 && up1R) {
      const ts = Number((best - side * 1.5 * x.atr).toPrecision(8));
      stop = side > 0 ? Math.max(stop, ts) : Math.min(stop, ts);
    }
    if (x.runner === 'ctrail' && !manOn && chart) {   // 15 Dec ($500 wallet): from +1R on a close of its chart, break-even, then 1.5 ATR behind the best close
      const q = chart.idx.get(t + len);
      if (q != null) {
        const C = chart.cs[q][4];
        bestC = side > 0 ? Math.max(bestC, C) : Math.min(bestC, C);
        if (side * (bestC - p.entry) >= sd) {
          const ts = Number((bestC - side * 1.5 * x.atr).toPrecision(8));
          stop = side > 0 ? Math.max(stop, beAt, ts) : Math.min(stop, beAt, ts);
        }
      }
    }
    if (x.runner === 'vol' && chart) {
      const q = chart.idx.get(t + len);
      if (q != null && chart.a[q] != null) {
        const C = chart.cs[q][4];
        bestC = side > 0 ? Math.max(bestC, C) : Math.min(bestC, C);
        if (vstop != null && side * (C - vstop) < 0) return { events, exit: { price: C, reason: 'volatility-stop', at: Math.min(t + len, nowMs) }, sl: stop, vstop };
        const v = Number((bestC - side * 3 * chart.a[q]).toPrecision(8));
        vstop = vstop == null ? v : side > 0 ? Math.max(vstop, v) : Math.min(vstop, v);
      }
    }
  }
  if (x.deadline <= nowMs) return { events, exit: { price: last != null ? last : p.entry, reason: 'time-limit', at: x.deadline }, sl: stop, vstop };
  return { events, exit: null, sl: man && !manOn ? (man.none ? null : man.px) : stop, vstop };
}
// The chart of the trade for Wilder's exit: candles of its timeframe built from the bars, ATR(7), indexed by closing time
// (only when the bar that ends the candle exists).
function chartOf(base, tfMin, off = 0) {
  const tfms = tfMin * 60000, cs = own.resample(base, tfMin, off), step = base.length > 1 ? base[1][0] - base[0][0] : HOUR;
  const ends = new Set(base.map((b) => b[0] + Math.min(step, HOUR)));
  return { tfms, cs, a: own.atrWilder(cs, 7), idx: new Map(cs.map((c, i) => [c[0] + tfms, i]).filter(([e]) => ends.has(e))) };
}
// bars for the walk: hourly before the 5-minute bars start, then 5-minute ([t, h, l, c, len])
function barsOf(hourly, five, from) {
  const fineFrom = five && five.length ? five[0][0] : Infinity;
  return [...(hourly || []).filter((b) => b[0] >= from && b[0] + HOUR <= fineFrom).map((b) => [b[0], b[2], b[3], b[4], HOUR]),
    ...(five || []).filter((b) => b[0] >= from).map((b) => [b[0], b[2], b[3], b[4], M5])];
}

// ---- money ----
function lotSplit(sym, v0, share, have) {
  const inst = INSTRUMENTS[sym] || {}, step = inst.step || 0.01, min = inst.min || step;
  let v = Math.floor((v0 * share + 1e-9) / step) * step;
  v = Number(v.toFixed(6));
  if (v < min) return 0;
  if (have - v < min - 1e-9) return Number(have.toFixed(6));       // what would be left is too small: close it all
  return v;
}
// exact: level is already the price the trade closes at (XM's bid for a buy, XM's ask for a sell), no spread added
function book(p, volume, level, reason, at, acct, exact = false) {
  const inst = INSTRUMENTS[p.symbol] || {};
  const price = !exact && p.direction === 'SELL' && p.spread ? Number((level + p.spread).toFixed(inst.digits ?? 5)) : Number(Number(level).toFixed(inst.digits ?? 5));
  let profit = 0;
  try { profit = round(pnl(p.symbol, p.direction, volume, p.entry, price), 2); } catch (e) { return null; }
  acct.balance = round(acct.balance + profit, 2);
  const riskPart = p.risk0 > 0 ? p.risk0 * volume / p.vol0 : null;
  return { profit, rec: { ...p, volume, exit: price, pnl: profit, reason, r: riskPart ? round(profit / riskPart, 2) : null, closed_at: isoOf(at), balance_after: acct.balance, part: volume < p.vol0 - 1e-9 } };
}

// ---- prices (one memo per run, shared with experiment.run when the poll passes the same fetchChart) ----
function memoChart(fc) {
  const m = new Map();
  return (sym, iv, range) => { const k = `${sym}|${iv}|${range}`; if (!m.has(k)) m.set(k, fc(sym, iv, range).catch((e) => { m.delete(k); throw e; })); return m.get(k); };
}

async function loadAccounts() {
  await Promise.all(BOTS.map((b) => db().set(X.bal(b), V[b].start, { nx: true })));
  const vals = await Promise.all(BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b))]));
  const out = {};
  BOTS.forEach((b, i) => { const h = vals[2 * i + 1]; out[b] = { balance: Number(vals[2 * i]), positions: h ? Object.values(h).map(parse) : [] }; });
  await registry.ready(BOTS.flatMap((b) => out[b].positions.map((p) => p.symbol)));
  return out;
}

// ---- Tradepedia V3: the top 5 combinations of the last 5 trading days, once a day ----
async function topPick(nowMs) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const old = await db().get(X.pick);
  if (old && old.day === day) return old;
  const flat = (await db().hgetall(K.mlRows)) || {};
  const rows = Object.values(flat).map(parse).filter((r) => r && r.raw);
  let spreadOf = () => 0;
  try { spreadOf = await learn.costs(rows); } catch (e) { /* gross */ }
  // the last 5 weekdays before today
  const days = [];
  for (let d = Date.parse(day) - DAY; days.length < 5; d -= DAY) { const wd = new Date(d).getUTCDay(); if (wd !== 0 && wd !== 6) days.push(d); }
  const from = Math.min(...days), to = Date.parse(day);
  const g = {};
  for (const row of rows) {
    const raw = row.raw, o = learn.outcome(raw);
    if (!o || !o.final || o.r.t1 == null || !(o.act >= from && o.act < to)) continue;
    const en = Number(raw.en), s2 = Number(raw.s2), t1 = Number(raw.t1), risk = Math.abs(en - s2);
    if (!(risk > 0) || Math.abs(t1 - en) / risk < 2) continue;                    // the rulebook's 1:2
    const k = `${raw.symbol}|${raw.fullStrategy || ''}|${raw.timeframe}`;
    (g[k] = g[k] || []).push(learn.netR(o.r.t1, risk, spreadOf(row) || 0));
  }
  const list = Object.entries(g).filter(([, v]) => v.length >= 3).map(([k, v]) => { const [symbol, strategy, tf] = k.split('|'); return { symbol, strategy, tf, n: v.length, r: round(v.reduce((a, b) => a + b, 0), 2) }; })
    .sort((a, b) => b.r - a.r).slice(0, 5).filter((x) => x.r > 0);
  const pick = { day, from: isoOf(from), to: isoOf(to), list };
  await db().set(X.pick, pick);
  return pick;
}

// ---- one run ----
async function run(opts = {}) {
  const now = opts.now || new Date(), nowMs = now.getTime();
  if (!(await db().set(X.lock, 1, { nx: true, ex: 280 }))) return { skipped: 'another run is in progress' };
  const fc = opts.fetchChart || memoChart(require('./market').fetchChart);
  try {
    let meta = (await db().get(X.meta)) || { started_at: isoOf(nowMs), bots_started: {} };
    const fresh = BOTS.filter((b) => !(meta.bots_started || {})[b]);
    if (fresh.length) { meta = { ...meta, bots_started: { ...(meta.bots_started || {}), ...Object.fromEntries(fresh.map((b) => [b, isoOf(nowMs)])) } }; await db().set(X.meta, meta); }
    // removed versions (14 Dec: Scalper V2): their open trades close once, at the last price the previous run saw
    for (const b of REMOVED_V.filter((x) => !(meta.removed || {})[x])) {
      const pm = ((await db().get(X.snap)) || {}).marks || {}, h = (await db().hgetall(X.pos(b))) || {};
      const ps = Object.values(h).map(parse);
      try { await registry.ready(ps.map((p) => p.symbol)); } catch (e) { /* priced as they can be */ }
      let bal = Number((await db().get(X.bal(b))) ?? V[b].start), n = 0;
      for (const p of ps) {
        const inst = INSTRUMENTS[p.symbol] || {}, mark = pm[p.id] ?? p.entry;
        const price = p.direction === 'SELL' ? round(mark + (p.spread != null ? p.spread : inst.spread || 0), inst.digits ?? 5) : mark;
        let profit = 0;
        try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, price), 2); } catch (e) { profit = 0; }
        if (!(await db().hdel(X.pos(b), p.id))) continue;
        await db().incrbyfloat(X.bal(b), profit);
        bal = round(bal + profit, 2); n++;
        await db().lpush(X.closed(b), { ...p, exit: price, pnl: profit, reason: 'bot removed', r: p.risk0 > 0 ? round(profit / p.risk0, 2) : null, closed_at: isoOf(nowMs), balance_after: bal });
      }
      meta = { ...meta, removed: { ...(meta.removed || {}), [b]: { at: isoOf(nowMs), closed: n, balance: bal } } };
      await db().set(X.meta, meta);
    }
    // the Superbot trades once its replay from 14 Dec is written (meta.sb_seeded), or inside that replay (opts.sbReplay)
    const SB_ON = BOTS.includes('sb') && !!((meta.sb_seeded || {}).sb || opts.sbReplay);
    const accts = await loadAccounts();
    const newsEv = await require('./assistant').calendar(nowMs).catch(() => []);   // ForexFactory high impact (news.js, 17 Dec)
    const manual = cleanSettings(await db().get(X.settings));
    const seen = (await db().hgetall(X.seen)) || {}, seenW = {};
    const writes = { closes: [], opens: [], moves: [], logs: Object.fromEntries(BOTS.map((b) => [b, []])) };
    const marks = {};
    // the daily target (quota.js): today's trades per version, and this run's near misses for the extra trades
    const qh = (await db().hgetall(X.quota)) || {};
    const Q = Object.fromEntries(BOTS.map((b) => [b, quota.fresh(qh[b] ? parse(qh[b]) : null, nowMs)]));
    const cands = Object.fromEntries(BOTS.map((b) => [b, []]));
    const RX = { ...rulesFor(quota.EXTRA_RISK.riskPct), minPct: quota.EXTRA_RISK.minPct, maxPct: quota.EXTRA_RISK.maxPct };
    const RMIN = { ...rulesFor(0.25), targetPct: 0, minPct: 0, maxPct: 2, nearest: true };   // sbn: always the smallest lot (skipped if that risks over 2%)
    const riskOf = (b, mk) => (b === 'c5v3' ? ((mk && manual.per[mk]) || manual).risk : b === 'sb' ? V.sb.parts[sbPartOf(mk)].risk : V[b].risk);
    const exitFor = (b, mk) => (b === 'c5v3' ? ((mk && manual.per[mk]) || manual).exit : b === 'sb' ? V.sb.parts[sbPartOf(mk)].exit : V[b].exit);
    const apOf = (b, mk) => V[b].markets === 'aplus' || ((b === 'sb' || b === 'sbn') && sbPartOf(mk) === 'A');   // the A+ rule's market (currencies not traded)

    // prices: hourly (6 months) of the A+ markets + the 5, 5-minute of markets with an open trade
    const openChart = BOTS.filter((b) => V[b].kind === 'chart' || V[b].kind === 'usd' || V[b].kind === 'inv').flatMap((b) => accts[b].positions.map((p) => p.x.mk));
    const comboMkts = BOTS.flatMap((b) => (V[b].combos ? [...V[b].combos.map((c) => c.mk), 'DXY'] : []));
    const chartMkts = { ...own.V2, ...own.MARKETS, ...Object.fromEntries([...openChart, ...comboMkts].map((mk) => [mk, own.ALL[mk]]).filter(([, m]) => m)) };
    let px = {};
    try { px = await own.load({ fetchChart: fc, nowMs, markets: chartMkts, fine: [...new Set(openChart)] }); } catch (e) { px = {}; }
    // XM's live spread (user 15 Dec): new trades open with it, sells close with it, the page shows open profit with it
    const openSyms = BOTS.flatMap((b) => accts[b].positions.map((p) => p.symbol));
    const LS = await xmspread.load([...openSyms, ...Object.values(chartMkts).map((m) => m && m.symbol)], { nowMs, fetchPrices: opts.fetchPrices });
    for (const b of BOTS) xmspread.refreshSells(accts[b].positions, LS);
    const liveSp = (sym, fallback) => (LS[sym] != null ? LS[sym] : fallback);
    // the scalper's 15-minute world: 5-minute bars (5 days) and hourly (1 month) of the 41
    let five = {}, hour1 = {};
    const SC_ON = BOTS.some((b) => V[b].kind === 'm15');   // 14 Dec: Scalper V2 removed -> no 41-market 5-minute reads
    const scMkts = SC_ON ? Object.keys(own.ALL) : [];
    await Promise.all(Array.from({ length: 8 }, async (_, w) => {
      for (let i = w; i < scMkts.length; i += 8) {
        const mk = scMkts[i], m = own.ALL[mk];
        try { const r = await fc(m.yahoo, '5m', '5d'); five[mk] = { k: r.candles.filter((b) => b.t % M5 === 0 && b.t + M5 <= nowMs && b.h >= b.l).map((b) => [b.t, b.o, b.h, b.l, b.c]), price: r.price }; } catch (e) { five[mk] = null; }
        try { const r = await fc(m.yahoo, '60m', '1mo'); hour1[mk] = r.candles.filter((b) => b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]); } catch (e) { hour1[mk] = null; }
      }
    }));
    let usdSnap = null;
    try { usdSnap = await (opts.dollarLoad || dollar.load)(); } catch (e) { usdSnap = null; }

    // 1. open trades: takes and exits
    const det = await (async () => {
      const uids = BOTS.filter((b) => V[b].kind === 'tp').flatMap((b) => accts[b].positions.map((p) => p.uid));
      return uids.length ? experiment.details(uids, { fetchDetail: opts.fetchDetail }) : new Map();
    })();
    for (const b of BOTS) {
      const acct = accts[b];
      for (const p of [...acct.positions]) {
        if (V[b].kind === 'ewp' || V[b].kind === 'wl') continue;   // walked by ewp.step / williams.step below
        if (V[b].kind === 'tp') {
          const d = det.get(p.uid);
          if (!d) continue;
          const lastC = (d.candles || [])[d.candles.length - 1];
          if (lastC) marks[p.id] = lastC[4];
          const ex = experiment.exitOf(p, d, nowMs);
          if (ex) { const r = closeAll(b, acct, p, ex.price, ex.reason, ex.at, true); if (r) writes.closes.push(r); }
          continue;
        }
        let d, chart, bars;
        if (V[b].kind === 'm15') {
          const f = five[p.x.mk]; if (!f) continue;
          marks[p.id] = f.price ?? f.k[f.k.length - 1][4];
          bars = f.k.map((q) => [q[0], q[2], q[3], q[4], M5]);
          chart = chartOf(f.k, 15);
        } else {
          d = px[p.x.mk]; if (!d) continue;
          if (d.price != null) marks[p.id] = d.price;
          bars = barsOf(d.hourly, d.five, Date.parse(p.opened_at));
          chart = chartOf(d.hourly, p.x.tf, d.off || 0);
        }
        const w = walkX(p, bars, chart, nowMs);
        for (const e of w.events) {
          const tk = p.x.takes[e.k];
          if (tk.done) continue;
          tk.done = true;
          const v = lotSplit(p.symbol, p.vol0, tk.share, p.volume) || (V[b].wholeIfTiny ? p.volume : 0);
          if (!v) { tk.skipped = 'too small to split at this lot size'; writes.moves.push({ b, p }); continue; }
          const r = book(p, v, tk.px, tk.label ? `profit taken at ${tk.label}` : `profit taken at Fibonacci level ${e.k + 1}`, e.at, acct);
          if (!r) continue;
          p.volume = Number((p.volume - v).toFixed(6));
          writes.closes.push({ b, id: `${p.id}~t${e.k + 1}`, part: true, ...r });
          if (p.volume <= 1e-9) { acct.positions.splice(acct.positions.indexOf(p), 1); writes.closes.push({ b, id: p.id, gone: true }); break; }
          writes.moves.push({ b, p });
        }
        if (!acct.positions.includes(p)) continue;
        if (w.exit) { const r = closeAll(b, acct, p, w.exit.price, w.exit.reason, w.exit.at, false); if (r) writes.closes.push(r); continue; }
        if (w.sl !== p.sl || (w.vstop ?? null) !== (p.x.vstop ?? null)) { p.sl = w.sl; p.x.vstop = w.vstop ?? null; writes.moves.push({ b, p }); }
      }
    }
    function closeAll(b, acct, p, level, reason, at, tpPrice) {
      const k = acct.positions.indexOf(p);
      if (k < 0) return null;
      acct.positions.splice(k, 1);
      // Tradepedia's exitOf already added a sell's spread
      const r = tpPrice ? bookAt(p, p.volume, level, reason, at, acct) : book(p, p.volume, level, reason, at, acct);
      delete marks[p.id];
      return r ? { b, id: p.id, ...r } : null;
    }
    function bookAt(p, volume, price, reason, at, acct) {
      let profit = 0;
      try { profit = round(pnl(p.symbol, p.direction, volume, p.entry, price), 2); } catch (e) { return null; }
      acct.balance = round(acct.balance + profit, 2);
      return { profit, rec: { ...p, exit: price, pnl: profit, reason, r: p.risk0 > 0 ? round(profit / p.risk0, 2) : null, closed_at: isoOf(at), balance_after: acct.balance } };
    }

    // 2. chart readers V2/V3 + A+ V2/V3: the newest closed 1-hour / 4-hour candle of each market, judged once (15-45 min after it closed)
    const open = (b, p, logEntry) => {
      // market sessions (18 Dec, session.js): each market opens trades only in its allowed hours (not EWP)
      const sw = session.blockWhy((p.x || {}).mk, Date.parse(p.opened_at) || nowMs, b);
      if (sw) { writes.logs[b].push({ ...logEntry, act: 'passed', why: sw }); return false; }
      // ForexFactory (17 Dec): the A+ versions open nothing within an hour of big news for the market
      const nw = (news.NO_ENTRY.includes(b) || (b === 'sb' && p.sbPart === 'A')) && news.blockWhy((p.x || {}).mk, newsEv, nowMs, own.ALL);
      if (nw) { writes.logs[b].push({ ...logEntry, act: 'passed', why: nw }); return false; }
      // the Superbot's safety net (17 Dec, ml-lab superbot4.js RISKCAP=6.28): the open trades' risk at entry may total 6.28% of
      // the balance at most; lab 2 years: skipped 20 CR5 + 35 pullback trades, profit per dip 1.51 -> 1.50, worst fall -21% -> -19%
      if (b === 'sb' && !p.extra) { const tot = accts.sb.positions.reduce((a, q) => a + (q.risk0 || 0), 0) + (p.risk0 || 0);
        if (tot > SB_RISK_CAP / 100 * accts.sb.balance) { writes.logs[b].push({ ...logEntry, act: 'blocked', why: `the open trades would risk ${(tot / accts.sb.balance * 100).toFixed(1)}% of the wallet together (${SB_RISK_CAP}% at most)` }); return false; } }
      const fw = family.blockWhy(b, accts[b].positions, (p.x || {}).mk, p.direction);   // linked markets (17 Dec): Dollar V2/V3
      if (fw) { writes.logs[b].push({ ...logEntry, act: 'passed', why: fw }); return false; }
      if (!p.extra && quota.dayOf(Date.parse(p.opened_at)) === Q[b].day) Q[b].own++; accts[b].positions.push(p); marks[p.id] = p.entry; writes.opens.push({ b, p }); writes.logs[b].push({ ...logEntry, act: 'took', risk_usd: p.risk_amount, stop: p.sl, entry: p.entry }); };
    const pass = (b, e, why) => writes.logs[b].push({ ...e, act: 'passed', why });
    // inverse accounts (17 Dec, inverse.js): the opposite of a rejected setup; c = { mk, tf, tfName, t, price, side, stop, atr, why, w?, off?, kind? }
    const invOpen = async (parent, c) => {
      const ib = inverse.PARENT[parent], m = own.ALL[c.mk];
      if (!ib || !V[ib] || !accts[ib] || !m) return null;
      const iv = inverse.of(c.side, c.price, c.stop, c.atr), acct = accts[ib];
      if (!iv || acct.positions.some((p) => p.x && p.x.mk === c.mk && p.x.tf === c.tf)) return null;
      const id = `${ib}-${c.mk}-${c.tfName}-${c.t}`;
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: c.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * c.price, dg));
      if (spread > 0.25 * iv.sd) return null;   // a safety skip: XM's spread too wide for the stop
      if (hispread.entryWhy(spread, c.atr)) return null;   // 17 Dec: high-spread market
      if (session.blockWhy(c.mk, nowMs, ib)) return null;   // 18 Dec: market sessions
      const size = experiment.sizeCore(acct, marks, { sym, label: m.name, direction: iv.side, en: c.price, sl: iv.stop, tp: null, spread, sellSpreadInRisk: false,
        rules: capUsd(rulesFor(V[ib].risk, V[ib].maxRisk), V[ib].maxUsd, acct.balance) }, now);
      if (!size.ok) return null;
      const ex = parent === 'c5v3' ? exitFor('c5v3', c.mk) : V[ib].exit, s1 = iv.side === 'BUY' ? 1 : -1;
      const F = c.w ? fibSwing(c.w, s1, c.atr, c.price) : [], pl = planOf(ex, F);
      const pn = (V[parent] && V[parent].name) || PARENT_NAMES[parent];
      const p = { id, symbol: sym, market: m.name, direction: iv.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(iv.stop, dg), tp: null,
        target: EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: c.tfName, spread, inverse: true,
        x: { mk: c.mk, yahoo: m.yahoo, tf: c.tf, off: c.off || 0, candle: isoOf(c.t), exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(iv.stop, dg),
          atr: Number(c.atr.toPrecision(8)), takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })),
          deadline: nowMs + (c.kind === 'usd' ? 48 : own.HOLD) * c.tf * 60000, fib: F.map((v) => round(v, dg)) },
        why: `the opposite of ${pn}'s rejected ${c.side.toLowerCase()} (${c.why || 'its rule said no'})` };
      acct.positions.push(p); marks[p.id] = c.price; writes.opens.push({ b: ib, p });
      writes.logs[ib].push({ id, at: isoOf(c.t), sym: m.symbol, market: m.name, side: iv.side, tf: c.tfName, act: 'took', risk_usd: p.risk_amount, stop: p.sl, entry: p.entry, why: p.why });
      return p;
    };
    // the V1 bots' rejected setups (experiment.js runs just before, inverse.QUEUE)
    try {
      const q = ((await db().lrange(inverse.QUEUE, 0, -1)) || []).map(parse);
      if (q.length) await db().del(inverse.QUEUE);
      for (const c of q) { const d = px[c.mk]; await invOpen(c.parent, { ...c, price: d && d.price > 0 ? d.price : c.price }); }
    } catch (err) { console.error('[versions] inverse queue', err.message); }
    const sizeIt = (b, sym, label, side, en, sl, spread, mk) => experiment.sizeCore(accts[b], marks, { sym, label, direction: side, en, sl, tp: null, spread, sellSpreadInRisk: false, rules: rulesOf(b, mk) }, now);
    // maxUsd (Dollar V4): the stop may lose at most this many dollars, whatever the balance (16-20 dollars, lot rounded down)
    const BRK = await brake.load(db, 'xv:brake', (b) => X.closed(b), [...brake.BOTS, ...(SB_ON ? ['sb'] : [])].filter((b) => BOTS.includes(b) && !V[b].removed));   // 17 Dec: losing streaks (Superbot: its A part only)
    const braked = (b, mk) => BRK[b] != null && brake.on(BRK[b]) && (b !== 'sb' || sbPartOf(mk) === 'A');
    const rulesOf = (b, mk) => capUsd(rulesFor(riskOf(b, mk) * (braked(b, mk) ? brake.FACTOR : 1), V[b].maxRisk), V[b].maxUsd, accts[b].balance);
    const chartBots = BOTS.filter((b) => V[b].kind === 'chart');
    for (const mk of Object.keys(chartMkts)) {
      const d = px[mk], m = own.ALL[mk];
      if (!d || !m) continue;
      for (const [tfName, tf] of Object.entries(own.TFS)) {
        const cand = own.latestCandle(d.hourly, tf, nowMs, d.off || 0);
        if (!cand || !xmlive.ready(cand, d, nowMs, own.SETTLE_MS)) continue;
        const want = chartBots.filter((b) => {
          if (b === 'sb' && !SB_ON) return false;
          const mkts = b === 'c5v3' ? manual.markets : V[b].markets === 'aplus' || V[b].markets === 'sb' ? Object.keys(own.V2) : V[b].markets;
          const tfs = b === 'c5v3' ? (manual.per[mk] || manual).tfs : V[b].tfs;
          return mkts.includes(mk) && tfs.includes(tfName) && Number(seen[`${b}:${mk}:${tfName}`] || 0) < cand.t;
        });
        if (!want.length) continue;
        want.forEach((b) => { seenW[`${b}:${mk}:${tfName}`] = cand.t; });
        if (nowMs - cand.t > own.FRESH_MS || cand.none) continue;
        const jd0 = own.judge(cand.window), jd = jd0.take ? own.topDown(jd0, cand.window, d.hourly, cand.t, d.off || 0) : jd0;
        for (const b of want) {
          const id = `${b}-${mk}-${tfName}-${cand.t}`;
          const e = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: jd.side || null, tf: tfName, ...(b === 'sb' ? { sbPart: sbPartOf(mk) } : {}) };
          const nearC = () => { if (apOf(b, mk) && own.skip41(m.group)) return;
            const n = own.near(jd, cand.window, d.hourly, cand.t, d.off || 0, d.price); if (n) cands[b].push({ kind: 'chart', ...n, b, mk, m, tfName, tf, t: cand.t, d, w: cand.window, e }); };
          if (V[b].extrasOnly) { if (!jd.take && !accts[b].positions.some((p) => p.x.mk === mk)) nearC(); continue; }   // sbn: near misses only (the Superbot takes its own setups)
          if (!jd.take && jd.side && !(apOf(b, mk) && own.skip41(m.group)))   // inverse accounts (17 Dec)
            await invOpen(b, { mk, tf, tfName, t: cand.t, price: d.price, side: jd.side, stop: jd.stop ?? null, atr: jd.atr || chartread.atr(cand.window), why: jd.why, w: cand.window, off: d.off || 0 });
          let why = jd.take ? null : jd.why;
          if (!why && apOf(b, mk)) why = own.skip41(m.group);
          if (!why && b === 'c5v3' && againstView(manual, mk, jd.side, nowMs)) { pass(b, e, `${viewWord(cleanViews(manual.views, nowMs)[mk])} on ${m.name}`); continue; }
          if (!why && accts[b].positions.some((p) => p.x.mk === mk && p.x.tf === tf && !p.extra && !p.tv && (b !== 'sb' || p.sbPart === sbPartOf(mk)))) why = `a trade on the ${m.name} ${tfName} chart is still open`;
          if (!why && b === 'sb' && !SB_A_ON && sbPartOf(mk) === 'A') why = "the Superbot's Chart reader A+ part is off since 23 Dec (it lost money in the 2-year test after XM's costs)";
          if (!why && b === 'sb' && sbPartOf(mk) === 'A' && accts.sb.positions.some((p) => p.x.mk === mk && p.direction === jd.side)) why = `the Superbot already holds a ${side1(jd.side)} on ${m.name}`;
          if (!why) why = own.recheck(jd, d.price);
          if (why) { pass(b, e, why); nearC(); continue; }
          let sym = m.symbol;
          try { const r = await registry.ensure(m.symbol, { ref: d.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeIt says so */ }
          const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
          const spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * d.price, dg));
          why = own.spreadCheck(jd, d.price, spread);
          if (why) { pass(b, e, why); nearC(); continue; }
          const size = sizeIt(b, sym, m.name, jd.side, d.price, jd.stop, spread, mk);
          if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); nearC(); continue; }
          const ex = exitFor(b, mk), F = fibElliott(cand.window, jd, d.price), pl = planOf(ex, F);
          const p = { id, symbol: sym, market: m.name, direction: jd.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(jd.stop, dg), tp: null,
            target: EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: tfName, spread,
            x: { mk, yahoo: m.yahoo, tf, off: d.off || 0, candle: isoOf(cand.t), exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(jd.stop, dg), atr: Number(jd.atr.toPrecision(8)),
              takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + own.HOLD * tf * 60000, fib: F.map((v) => round(v, dg)) },
            ta: jd.info, why: jd.why, ...(jd.levels ? { levels: jd.levels } : {}), ...(b === 'sb' ? { sbPart: sbPartOf(mk) } : {}) };
          open(b, p, { ...e, why: jd.why, ...(b === 'sb' ? { sbPart: sbPartOf(mk) } : {}) });
        }
      }
    }

    // 2b. Chart reader EWP Udemy (16 Dec): its own module, the same code as its replay; waits until the replay is written
    let EPX = null; const epxOf = async () => EPX || (EPX = await ewp.load(fc, nowMs));   // 17 Dec: EWP and the Superbot's pullback share it
    for (const b of BOTS.filter((x) => V[x].kind === 'ewp' && (meta.ewp_seeded || {})[x])) {
      try {
        const S = { pend: (await db().get(X.ewpPend)) || {}, seen: (await db().hgetall(X.ewpSeen)) || {} }, seen0 = { ...S.seen };
        const epx = await epxOf();
        const events = newsEv;
        const r = await ewp.step(accts[b], S, { px: epx, nowMs, events, linkAt, rules: rulesFor(V[b].risk), spreadFor: liveSp });
        for (const c of r.closes) writes.closes.push({ b, ...c });
        for (const p of r.opens) writes.opens.push({ b, p });
        for (const p of r.moves) if (accts[b].positions.includes(p)) writes.moves.push({ b, p });
        writes.logs[b].push(...r.logs);
        Object.assign(marks, r.marks);
        await db().set(X.ewpPend, S.pend);
        const ch = Object.fromEntries(Object.entries(S.seen).filter(([k, v]) => Number(seen0[k]) !== Number(v)));
        if (Object.keys(ch).length) await db().hset(X.ewpSeen, ch);
      } catch (err) { console.error('[versions] ewp', err.message); }
    }

    // 2b2. the Williams bots (26 Dec, williams.js): the same code as the lab check, replayed on the 5-minute candles at every check
    const WL = BOTS.filter((b) => V[b].kind === 'wl');
    if (WL.length) {
      try {
        const bars = await williams.load(fc, nowMs);
        await registry.ensure(williams.SYM, { ref: bars.length ? bars[bars.length - 1][4] : undefined });
        const sp = liveSp(williams.SYM, undefined);
        for (const b of WL) {
          try {
            const r = williams.step(b, accts[b], { bars, nowMs, seen: String(seen[`${b}:day`] || ''), noted: String(seen[`${b}:noted`] || ''), since: Date.parse((meta.bots_started || {})[b]), ...(sp != null ? { spread: sp } : {}) });
            for (const c of r.closes) writes.closes.push({ b, ...c });
            for (const p of r.opens) { writes.opens.push({ b, p }); if (quota.dayOf(Date.parse(p.opened_at)) === Q[b].day) Q[b].own++; }
            writes.logs[b].push(...r.logs); Object.assign(marks, r.marks);
            if (r.seen) seenW[`${b}:day`] = r.seen;
            if (r.noted) seenW[`${b}:noted`] = r.noted;
          } catch (err) { console.error('[versions] williams', b, err.message); }
        }
      } catch (err) { console.error('[versions] williams prices', err.message); }
    }

    // 2c. the Superbot's large-candle pullback (17 Dec, pullback.js): each of the 41 markets' newest closed hourly candle, judged
    // once 15-45 minutes after it closed; a large one becomes a waiting limit order at its 50% retracement (61.8% until 21 Dec) (xv:sb:pend) that
    // fills on one of the next 12 hourly candles, or is cancelled. Real XM lots: a trade the 0.01 lot cannot fit is skipped.
    if (SB_ON) {
      try {
        const b = 'sb', acct = accts.sb, pend = (await db().get(X.sbPend)) || {}, pend0 = JSON.stringify(pend);
        const epx = await epxOf();   // the 41 markets' hourly candles (one load per run, shared with EWP)
        for (const mk of Object.keys(own.ALL)) {
          const d = epx[mk], m = own.ALL[mk];
          if (!d || !m) continue;
          const k = pullback.clean(d.hourly);
          // a) this market's waiting orders
          for (const [id, o] of Object.entries(pend).filter(([, v]) => v.mk === mk).sort((x, y) => x[1].t - y[1].t)) {
            const e = { id, at: isoOf(o.t + HOUR), sym: m.symbol, market: m.name, side: o.side, tf: 'H1', sbPart: 'P' };
            // 21 Dec audit: orders from the retired 1.618x / 2.5x tiers are cancelled
            if (!(o.big >= pullback.MULT)) { delete pend[id]; pass(b, e, `order cancelled: since 21 Dec the Superbot trades only ${pullback.MULT}x+ candles (this was ${o.big}x)`); continue; }
            // 21 Dec audit: fills as XM fills a limit, with XM's live spread (pullback.fillOf)
            const dgF = (INSTRUMENTS[m.symbol] || {}).digits ?? 5, spF = liveSp(m.symbol, m.spread != null ? m.spread : round(m.bp / 1e4 * o.limit, dgF));
            const f = pullback.fillOf(o, k, nowMs, spF);
            if (!f) continue;
            delete pend[id];
            if (f.expired) { pass(b, e, 'the price did not come back to the limit level within 12 hours: order cancelled'); continue; }
            const ft = f.fill.t, price = f.fill.price, sd = o.s * (price - o.stop);
            if (acct.positions.some((q) => q.x && q.x.mk === mk && q.direction === o.side)) { pass(b, e, `the order filled, but the Superbot already holds a ${side1(o.side)} on ${m.name}`); continue; }
            if (!(sd > 0.2 * o.atr)) { pass(b, e, 'the order filled too close to the stop (under 0.2 of a normal candle)'); continue; }
            let sym = m.symbol;
            try { const r = await registry.ensure(m.symbol, { ref: price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
            const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * price, dg));
            const size = experiment.sizeCore(acct, marks, { sym, label: m.name, direction: o.side, en: price, sl: o.stop, tp: null, spread, sellSpreadInRisk: false, rules: rulesFor(o.risk) }, now);
            if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: `${size.why} (${o.risk}% risk on a ${o.big}x candle)` }); continue; }
            for (const [id2, o2] of Object.entries(pend)) if (o2.mk === mk) delete pend[id2];   // one pullback trade per market (lab)
            const p = { id: `sb-P-${mk}-${o.t}`, symbol: sym, market: m.name, direction: o.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(o.stop, dg), tp: null,
              target: EXIT_NAMES.vols, risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(ft), tf: 'H1', spread, sbPart: 'P',
              x: { mk, yahoo: m.yahoo, tf: 60, off: d.off || 0, candle: isoOf(o.t + HOUR), exit: 'vols', runner: 'vol', be: null, step: true, sl0: round(o.stop, dg), atr: Number(o.atr.toPrecision(8)),
                takes: [], deadline: ft + HOUR + pullback.HOLD_H * HOUR, walkFrom: ft + HOUR, fib: [],
                pb: { big: o.big, risk: o.risk, limit: round(o.limit, dg), hi: round(o.h, dg), lo: round(o.l, dg), open: round(o.o, dg) } },
              why: `${o.why}; filled at ${round(price, dg)} (${o.risk}% risk)` };
            if (open(b, p, { ...e, why: p.why }) === false) continue;
            if (d.price != null) marks[p.id] = d.price;
            // the bar it filled in reached the stop after the fill (21 Dec: a touch, the sell's stop on XM's ask): out at the stop at that bar's end
            if (f.fill.stopped) { const r = closeAll(b, acct, p, o.stop, 'stop-loss', Math.min(ft + HOUR, nowMs), false); if (r) writes.closes.push(r); }
          }
          // b) the newest closed hourly candle
          const i = k.length - 1, bar = k[i];
          if (!bar) continue;
          const close = bar[0] + HOUR, sk = `sb:pb:${mk}`;
          if (nowMs - close < own.SETTLE_MS || nowMs - close > own.FRESH_MS || Number(seen[sk] || 0) >= bar[0]) continue;
          seenW[sk] = bar[0];
          const dg0 = (INSTRUMENTS[m.symbol] || {}).digits ?? 5, spread0 = liveSp(m.symbol, m.spread != null ? m.spread : round(m.bp / 1e4 * bar[4], dg0));
          const J = pullback.judge(k, i, { events: newsEv, curs: news.cursOf(mk, own.ALL), spread: spread0 });
          const e = { id: `sb-pb-${mk}-${bar[0]}`, at: isoOf(close), sym: m.symbol, market: m.name, side: J.setup ? J.setup.side : null, tf: 'H1', sbPart: 'P' };
          if (!J.setup) { if (J.why && /news|spread/.test(J.why)) pass(b, e, J.why); continue; }   // weak or against-trend candles stay quiet (the log keeps 200)
          if (acct.positions.some((q) => q.sbPart === 'P' && q.x && q.x.mk === mk)) { pass(b, e, `${J.setup.why}, but a pullback trade on ${m.name} is still open`); continue; }
          pend[e.id] = { mk, ...J.setup };
          writes.logs[b].push({ ...e, act: 'waiting', why: `${J.setup.why} at ${round(J.setup.limit, dg0)}, stop ${round(J.setup.stop, dg0)}, ${J.setup.risk}% risk; valid 12 hours`, entry: round(J.setup.limit, dg0), stop: round(J.setup.stop, dg0) });
        }
        if (JSON.stringify(pend) !== pend0) await db().set(X.sbPend, pend);
      } catch (err) { console.error('[versions] superbot pullback', err.message); }
    }

    // 3. dollar V2 (4-hour) and V3 (1-hour)
    const USD = { GOLD: 'gold', SILVER: 'silver', NASDAQ: 'nasdaq', OIL: 'oil', BTC: 'btc' };
    for (const b of BOTS.filter((x) => V[x].kind === 'usd' && !V[x].combos)) {
      const tf = V[b].tf, tfName = tf === 240 ? 'H4' : 'H1';
      for (const [mk, key] of Object.entries(USD)) {
        const d = px[mk], m = own.MARKETS[mk];
        if (!d || !m) continue;
        const cand = own.latestCandle(d.hourly, tf, nowMs, d.off || 0);
        if (!cand || !xmlive.ready(cand, d, nowMs, own.SETTLE_MS) || Number(seen[`${b}:${mk}`] || 0) >= cand.t) continue;
        seenW[`${b}:${mk}`] = cand.t;
        if (nowMs - cand.t > own.FRESH_MS || cand.none) continue;
        const L = usdSnap ? dollar.leanAt(usdSnap, key, cand.t, USD_RULE) : null;
        const e = { id: `${b}-${mk}-${tfName}-${cand.t}`, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: L && L.side, tf: tfName,
          ...(L ? { usd: { side: L.side, points: L.points, usd24: L.usd24, r30: L.r30 } } : {}) };
        if (!L) { writes.logs[b].push({ ...e, act: 'no-score', why: 'the dollar prices could not be read' }); continue; }
        const atr = chartread.atr(cand.window);
        const lean = L.points ? (L.points > 0 ? 'BUY' : 'SELL') : null;
        const nearU = (why) => { if (lean && atr > 0) cands[b].push({ kind: 'usd', b, mk, m, tf, tfName, t: cand.t, d, w: cand.window, e, side: lean, atr, score: Math.abs(L.points),
          closeUsd: ask.closeUsd(L),
          why: `extra trade (near miss): the dollar's move points ${lean === 'BUY' ? 'up' : 'down'} for ${m.name} (${L.points > 0 ? '+' : ''}${L.points}%), but ${why}` }); };
        if (!L.side) { pass(b, e, L.why); nearU(L.why || 'the rule did not take it');
          if (lean && atr > 0) await invOpen(b, { mk, tf, tfName, t: cand.t, price: d.price, side: lean, stop: null, atr, why: L.why || "the dollar's lean was too weak", w: cand.window, off: d.off || 0, kind: 'usd' });   // inverse (17 Dec)
          continue; }
        if (accts[b].positions.some((p) => p.x.mk === mk && !p.extra)) { pass(b, e, `a trade on ${m.name} is still open`); nearU(`a trade on ${m.name} is still open`); continue; }
        if (!(atr > 0)) { pass(b, e, 'the candles have no range'); continue; }
        const s = L.side === 'BUY' ? 1 : -1, stop = d.price - s * 1.5 * atr, dg = (INSTRUMENTS[m.symbol] || {}).digits ?? 5;
        { const hw = hispread.entryWhy(liveSp(m.symbol, m.spread), atr); if (hw) { pass(b, e, hw); continue; } }   // 17 Dec: high-spread market
        const size = sizeIt(b, m.symbol, m.name, L.side, d.price, stop, liveSp(m.symbol, m.spread));
        if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); nearU(size.why); continue; }
        const F = fibSwing(cand.window, s, atr, d.price), pl = planOf(V[b].exit, F);
        const why = `the dollar's 24-hour move (${L.usd24 > 0 ? '+' : ''}${L.usd24}%) points ${L.side === 'BUY' ? 'up' : 'down'} for ${m.name} (link ${L.r30})`;
        const p = { id: e.id, symbol: m.symbol, market: m.name, direction: L.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
          target: EXIT_NAMES[V[b].exit], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: tfName, spread: liveSp(m.symbol, m.spread),
          x: { mk, yahoo: m.yahoo, tf, off: d.off || 0, candle: isoOf(cand.t), exit: V[b].exit, runner: pl.runner, be: pl.be, sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
            takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + 48 * tf * 60000, fib: F.map((v) => round(v, dg)) }, why };
        open(b, p, { ...e, why });
      }
    }

    // 3b. the $500 wallet (15 Dec): Dollar V1's rule on its tested market + chart combinations (ml-lab dollar_research.js):
    // the newest closed candle of each, judged once 15-45 minutes after it closed. Link with the dollar index (DX-Y.NYB)
    // over 30 and 7 days from hourly closes, the dollar's 24-hour move >= 0.1%; stop 1.5 x ATR14 of that chart.
    for (const b of BOTS.filter((x) => V[x].combos)) {
      const dx = px.DXY && px.DXY.hourly;
      for (const c of V[b].combos) {
        const d = px[c.mk], m = own.ALL[c.mk], tf = c.tf, tfName = TF_NAME[tf], sk = `${b}:${c.mk}:${tfName}`;
        if (!d || !m || !d.hourly || !d.hourly.length) continue;
        // daily candles: UTC days; a day with under 6 hourly bars (Sunday evening's open) is no candle, and a day counts as
        // closed when it is over (Friday's has no bar at 23:00), like Yahoo's daily bars in the lab
        let cs = own.resample(d.hourly, tf, d.off || 0);
        if (tf >= 1440) { const n = {}; for (const q of d.hourly) { const k = Math.floor(q[0] / DAY) * DAY; n[k] = (n[k] || 0) + 1; } cs = cs.filter((q) => n[q[0]] >= 6); }
        const ends = new Set(d.hourly.map((q) => q[0] + HOUR));
        let j = cs.length - 1;
        while (j >= 0 && cs[j][0] + tf * 60000 > nowMs) j--;
        if (j < 15) continue;
        const t = cs[j][0] + tf * 60000;
        if ((tf < 1440 && !ends.has(t)) || nowMs - t < own.SETTLE_MS || Number(seen[sk] || 0) >= t) continue;
        seenW[sk] = t;
        if (nowMs - t > own.FRESH_MS) continue;
        const atr = chartread.atr(cs.slice(j - 14, j + 1), 14), L = linkAt(d.hourly, dx, t);
        const e = { id: `${b}-${c.mk}-${tfName}-${t}`, at: isoOf(t), sym: m.symbol, market: m.name, side: L && L.side, tf: tfName,
          ...(L ? { usd: { side: L.side, points: L.points, usd24: L.usd24, r30: L.r30 } } : {}) };
        if (!L) { writes.logs[b].push({ ...e, act: 'no-score', why: 'the dollar prices could not be read' }); continue; }
        if (!L.side) { pass(b, e, L.why); continue; }
        if (accts[b].positions.some((p) => p.x.mk === c.mk && p.x.tf === tf)) { pass(b, e, `a trade on the ${m.name} ${tfName} chart is still open`); continue; }
        if (!(atr > 0)) { pass(b, e, 'the candles have no range'); continue; }
        let sym = m.symbol;
        try { const r = await registry.ensure(m.symbol, { ref: d.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeIt says so */ }
        const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * d.price, dg));
        const s = L.side === 'BUY' ? 1 : -1, sd = 1.5 * atr, stop = d.price - s * sd;
        { const hw = hispread.entryWhy(spread, atr); if (hw) { pass(b, e, hw); continue; } }   // 17 Dec: high-spread market
        const size = sizeIt(b, sym, m.name, L.side, d.price, stop, spread, c.mk);
        if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); continue; }
        const ex = c.exit === 'trailbe' ? 'ctrailbe' : c.exit, pl = planOf(ex, [d.price + s * 0.5 * sd, d.price + s * sd]);
        const lbl = { tp1: '1R', half05: '0.5R', half1: '1R' }[c.exit];
        const why = `the dollar's 24-hour move (${L.usd24 > 0 ? '+' : ''}${L.usd24}%) points ${L.side === 'BUY' ? 'up' : 'down'} for ${m.name} (link ${L.r30}); ${tfName} chart, ${EXIT_NAMES[c.exit]}`;
        const p = { id: e.id, symbol: sym, market: m.name, direction: L.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
          target: EXIT_NAMES[c.exit], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: tfName, spread,
          x: { mk: c.mk, yahoo: m.yahoo, tf, off: d.off || 0, candle: isoOf(t), exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
            takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4), label: lbl })), deadline: nowMs + (tf >= 1440 ? 10 * DAY : 48 * HOUR) }, why };
        open(b, p, { ...e, why });
      }
    }

    // 3c. day target (15 Dec, $500 wallet): once equity (balance + open trades at today's prices) is up dayTarget% since the
    // first check after 00:00 UTC, every open trade closes at today's price. One Redis key per bot (xv:<bot>:day), written
    // only on a new day or when the target is hit.
    for (const b of BOTS.filter((x) => V[x].dayTarget)) {
      const acct = accts[b], today = Math.floor(nowMs / DAY);
      const fl = (p) => { const mk = marks[p.id]; if (mk == null) return null; try { return pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mk : mk + (p.spread || 0)); } catch (e) { return null; } };
      const fls = acct.positions.map(fl);
      if (fls.some((v) => v == null)) continue;   // a price is missing: no judgement this run
      const eq = acct.balance + fls.reduce((a, v) => a + v, 0);
      let rec = await db().get(X.day(b));
      if (!rec || rec.day !== today) { rec = { day: today, start: round(eq, 2), at: isoOf(nowMs) }; await db().set(X.day(b), rec, { ex: 3 * DAY / 1000 }); }
      if (rec.hit || !acct.positions.length) continue;
      const up = (eq - rec.start) / rec.start * 100;
      if (up < V[b].dayTarget) continue;
      const n = acct.positions.length;
      for (const p of [...acct.positions]) { const r = closeAll(b, acct, p, marks[p.id], 'day-target', nowMs, false); if (r) writes.closes.push(r); }
      rec = { ...rec, hit: isoOf(nowMs), up: round(up, 2) };
      await db().set(X.day(b), rec, { ex: 3 * DAY / 1000 });
      writes.logs[b].push({ id: `${b}-day-${today}`, at: isoOf(nowMs), act: 'day-target', market: 'All trades',
        why: `day target reached: the account is up ${round(up, 2)}% since midnight UTC (target ${V[b].dayTarget}%), so ${n} open trade${n === 1 ? '' : 's'} closed` });
    }

    // 3d. evening close (user 17 Dec, all bots): at the first check from 17:00 UTC (10 pm PKT) the trades in profit close at the
    // current price; losing trades keep their stops. Once a day (xv:eve).
    const eveDay = evening.dayDue(nowMs);
    if (eveDay != null && Number(await db().get(X.eve)) !== eveDay) {
      for (const b of BOTS.filter((x) => !V[x].removed && accts[x] && V[x].kind !== 'wl')) {   // the Williams bots keep their lab-tested exits (26 Dec)
        const acct = accts[b];
        const fl = (p) => { const mk = marks[p.id]; if (mk == null) return null; try { return pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mk : mk + (p.spread || 0)); } catch (e) { return null; } };
        const g = evening.greens(acct.positions.filter((p) => !(b === 'sb' && p.sbPart === 'P')), fl);   // the Superbot's pullback part has no 10 pm close
        let sum = 0, nClose = 0, nBe = 0;
        for (const p of g) {
          if ((evening.SOFT.includes(b) || b === 'sb') && !(p.x && p.x.slMan) && evening.softPlan(fl(p), p.risk_amount) === 'be') {   // 17 Dec: under +1R -> break-even
            const s = p.direction === 'BUY' ? 1 : -1, be = evening.beLevel(p);
            if (s * (be - p.sl) > 1e-12) { const from = p.sl; p.sl = Number(be.toPrecision(10)); p.x = { ...(p.x || {}), hs: hispread.addFloor((p.x || {}).hs, p.sl, s, isoOf(nowMs), { eve: true }) };
              if (!writes.moves.some((o) => o.p === p)) writes.moves.push({ b, p }); nBe++;
              writes.logs[b].push({ id: `${p.id}-evebe-${eveDay}`, at: isoOf(nowMs), act: 'moved', market: p.market, why: `${evening.BE_REASON}: stop ${from} -> ${p.sl}` }); }
            continue;
          }
          const r = closeAll(b, acct, p, marks[p.id], evening.REASON, nowMs, false); if (r) { writes.closes.push(r); sum += r.profit; nClose++; }
        }
        if (nClose) writes.logs[b].push({ id: `${b}-eve-${eveDay}`, at: isoOf(nowMs), act: 'evening', market: 'Trades in profit',
          why: `evening close at 10 pm PKT: ${nClose} trade${nClose === 1 ? '' : 's'} in profit closed (${sum >= 0 ? '+' : '-'}$${Math.abs(round(sum, 2)).toFixed(2)})${nBe ? `; ${nBe} under +1R moved to break-even` : ''}; losing trades keep their stops` });
      }
      await db().set(X.eve, eveDay, { ex: 3 * 86400 });
    }

    // 3e. ForexFactory (17 Dec, news.js): the trades in profit of the CLOSE bots close shortly before a high-impact release for
    // their market's currency; losing trades keep their stops.
    for (const b of [...news.CLOSE, 'sb'].filter((x) => V[x] && !V[x].removed && accts[x])) {
      const acct = accts[b];
      for (const p of [...acct.positions]) {
        if (b === 'sb' && p.sbPart !== 'C') continue;   // the Superbot: Chart reader 5's part only
        const e = news.soon((p.x || {}).mk, newsEv, nowMs, own.ALL), mk = marks[p.id];
        if (!e || mk == null) continue;
        let f = null; try { f = pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mk : mk + (p.spread || 0)); } catch (err) { f = null; }
        if (!(f > 0)) continue;
        const r = closeAll(b, acct, p, mk, news.REASON, nowMs, false);
        if (r) { writes.closes.push(r); writes.logs[b].push({ id: `${p.id}-news`, at: isoOf(nowMs), market: p.market, side: p.direction, act: 'news',
          why: `closed in profit (${r.profit >= 0 ? '+' : '-'}$${Math.abs(r.profit).toFixed(2)}) before ${news.label(e)} at ${new Date(e.t).toISOString().slice(11, 16)} UTC (ForexFactory, high impact)` }); }
      }
    }

    // 3f. high-spread markets (user 17 Dec, hispread.js): a trade open where XM's live spread is over 25% of a normal candle
    // keeps its stop; once clearly in profit its stop goes to break-even + the spread, then trails 1 candle behind the price.
    {
      const gone = new Set(writes.closes.filter((c) => !c.part).map((c) => c.id));
      for (const b of BOTS.filter((x) => !V[x].removed && accts[x] && V[x].kind !== 'wl')) {
        for (const p of accts[b].positions) {
          if (gone.has(p.id) || (p.x && p.x.slMan)) continue;
          const sl = hispread.guard(p, marks[p.id], LS[p.symbol]);
          if (sl == null) continue;
          const from = p.sl;
          p.sl = sl; p.x = { ...(p.x || {}), hs: { at: isoOf(nowMs), sl, from: (((p.x || p.own || {}).hs || {}).from ?? from), spread: LS[p.symbol] } };
          if (!writes.moves.some((o) => o.p === p)) writes.moves.push({ b, p });
          writes.logs[b].push({ id: `${p.id}-hs-${nowMs}`, at: isoOf(nowMs), act: 'moved', market: p.market,
            why: `high spread (XM ${LS[p.symbol]}): stop tightened from ${from} to ${sl} to protect the profit` });
        }
      }
    }

    // 4. scalper V2: 15-minute candles closed 10-40 minutes ago, entered at the next 5-minute open (no spread), then replayed
    let scChecked = 0;
    for (const mk of (SC_ON ? scMkts : [])) {
      const f = five[mk], h = hour1[mk], m = own.ALL[mk];
      if (!f || !h || !m || f.k.length < 200) continue;
      const cs = own.resample(f.k, 15, 0), ends = new Set(f.k.map((q) => q[0] + M5));
      const last = Number(seen[`sc2:${mk}`] || 0);
      for (let j = own.WIN - 1; j < cs.length; j++) {
        const close = cs[j][0] + M15;
        if (close <= last || close > nowMs - 10 * 60000 || !ends.has(close)) continue;
        seenW[`sc2:${mk}`] = close;
        if (close < nowMs - 40 * 60000) continue;
        scChecked++;
        const w = cs.slice(j - own.WIN + 1, j + 1), J = own.judge(w);
        if (!J.take) continue;
        const side = J.side === 'BUY' ? 1 : -1;
        const t1 = own.trendAt(h, HOUR, 0, close), t4 = own.trendAt(h, 4 * HOUR, 0, close);
        const e = { id: `sc2-${mk}-${close}`, at: isoOf(close), sym: m.symbol, market: m.name, side: J.side, tf: 'M15' };
        const zz = chartread.zigzag(w, 1.5 * J.atr);
        const agree = (t1 && t1.s * side >= 1 ? 1 : 0) + (t4 && t4.s * side >= 1 ? 1 : 0), trig = chartread.divergenceOf(w, zz, side, J.atr).s === 1 || chartread.fibZoneOf(J.wave, J.info.fib).s === 1;
        const nearS = (why) => cands.sc2.push({ kind: 'sc2', b: 'sc2', mk, m, f, close, w, J, e, side: J.side, t: close, score: 10 + agree + (trig ? 1 : 0), why: `extra trade (near miss): the 15-minute Elliott setup, but ${why}` });
        if (agree < 2) { const why = `the 1-hour and 4-hour trends do not agree (1-hour ${t1 ? t1.word : '?'}, 4-hour ${t4 ? t4.word : '?'})`; pass('sc2', e, why); nearS(why); continue; }
        if (!trig) { pass('sc2', e, 'no RSI divergence and the pullback is outside the golden zone'); nearS('no RSI divergence and the pullback is outside the golden zone'); continue; }
        if (accts.sc2.positions.some((p) => p.x.mk === mk && !p.extra)) { pass('sc2', e, `a trade on ${m.name} is still open`); continue; }
        const nb = f.k.find((q) => q[0] >= close);
        if (!nb) continue;
        const en = nb[1];
        if (side * (en - J.stop) <= 0) { pass('sc2', e, 'the price opened beyond the stop'); continue; }
        let sym = m.symbol;
        try { const r = await registry.ensure(m.symbol, { ref: en }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeIt says so */ }
        const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
        const spread = scSpread(mk, en, dg);                 // XM's spread (user 14 Dec: every bot pays it; Scalper V2 paid none before)
        const size = sizeIt('sc2', sym, m.name, J.side, en, J.stop, spread);
        if (!size.ok) { writes.logs.sc2.push({ ...e, act: 'blocked', why: size.why }); continue; }
        const F = fibElliott(w, J, en), pl = planOf(V.sc2.exit, F);
        const p = { id: e.id, symbol: sym, market: m.name, direction: J.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(J.stop, dg), tp: null,
          target: EXIT_NAMES[V.sc2.exit], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nb[0]), tf: 'M15', spread,
          x: { mk, yahoo: m.yahoo, tf: 15, candle: isoOf(close), exit: V.sc2.exit, runner: pl.runner, be: pl.be, sl0: round(J.stop, dg), atr: Number(J.atr.toPrecision(8)),
            takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nb[0] + 48 * M15, fib: F.map((v) => round(v, dg)) },
          ta: J.info, why: `1-hour and 4-hour ${side > 0 ? 'up' : 'down'}trends, ${J.why}` };
        open('sc2', p, { ...e, why: p.why });
      }
    }

    // 5. Tradepedia V2-V4: the desk's new Activated cards
    const tpBots = BOTS.filter((b) => V[b].kind === 'tp' && !V[b].paused);   // a paused version opens nothing (14 Dec: tp4)
    const { cards, skip } = await experiment.newCards(Date.parse(meta.started_at), nowMs, { done: X.done, lookbackMs: LOOKBACK_MS });
    let pick = null;
    if (cards.length && tpBots.length) {   // 25 Dec: topPick reads all of ml:rows; not without a bot that uses it
      try { pick = await topPick(nowMs); } catch (e) { pick = null; }
      try { await registry.ready(cards.map((it) => it.broker_symbol).filter(Boolean)); } catch (e) { /* sized without */ }
    }
    for (const it of cards.sort((a, b) => a._act - b._act)) {
      const raw = it.tp_raw, sym = it.broker_symbol, en = Number(raw.en), sl = Number(raw.s2), t1 = Number(raw.t1);
      const rr = Math.abs(t1 - en) / Math.abs(en - sl), score = Number(raw.score) || 0, tf = String(raw.timeframe || ''), strat = raw.fullStrategy || '';
      for (const b of tpBots) {
        const e = { id: it.id, at: isoOf(it._act), sym: sym || raw.symbol, side: it.signal.direction, tf, score, strategy: strat };
        let why = null;
        // a signal outside the version's filter is a near miss for its extra trades (strongest first)
        const nearT = (w) => { if (sym && rr > 0) cands[b].push({ kind: 'tp', b, it, e, sym, en, sl, t1, rr, tf, strat, score: score + (rr >= 2 ? 5 : 0), t: it._act, side: it.signal.direction, why: `extra trade (near miss): strength ${score}, ${strat || 'Tradepedia'} ${tf}, but ${w}` }); };
        if (b === 'tp2' && (OIL.includes(raw.symbol) || OIL.includes(sym))) continue;   // no oil, not even as an extra trade
        if (b === 'tp2' && !(P2.includes(raw.symbol) || P2.includes(sym))) { nearT('not one of its 10 markets'); continue; }            // not its market: not logged
        if (b === 'tp2' && !(score >= 7 && score <= 10)) why = `strength ${score} (it takes 7-10)`;
        if (b === 'tp3') {
          if (!pick || !pick.list.some((x) => x.symbol === raw.symbol && x.strategy === strat && x.tf === tf)) { nearT("not in today's top 5"); continue; }   // not in today's top 5: not logged
        }
        if (b === 'tp4' && !TF_M5_H1.includes(tf)) { nearT(`timeframe ${tf} (it takes M5 to H1)`); continue; }
        if (!why && !(rr >= 2)) why = `target 1 is ${rr.toFixed(1)}x the stop (the rulebook needs 2x)`;
        if (!why && !sym) why = 'the desk has no XM market for it';
        if (why) { pass(b, e, why); nearT(why); continue; }
        const size = experiment.sizeCore(accts[b], marks, { sym, label: it.signal.symbol, direction: it.signal.direction, en, sl, tp: t1, rules: rulesFor(V[b].risk) }, now);
        if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); nearT(size.why); continue; }
        const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
        const p = { id: `${b}-${it.id}`, symbol: sym, direction: it.signal.direction, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl, tp: t1, target: 't1',
          risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(it._act), uid: raw.uid, tf, score, strategy: strat };
        open(b, p, { ...e, why: `strength ${score}, ${strat || 'Tradepedia'} ${tf}, target 1 = ${rr.toFixed(1)}x the stop` });
      }
    }

    // 5b. the daily target (quota.js, user 12 Dec: "minimum 20 trades a day"): a version behind schedule takes the best near
    // misses of this run as EXTRA trades at 0.25% risk, with its own exit. Its own rule still comes first.
    const extraTaken = {};
    for (const b of BOTS) {
      let want = V[b].noExtras ? 0 : quota.need(Q[b].own + Q[b].extra, nowMs), shown = 0;
      for (const c of quota.rank(cands[b])) {
        if (want <= 0) break;
        if (V[b].extrasOnly && quota.heldWhy(accts[b].positions, c.mk)) continue;   // sbn (24 Dec): one trade per market, not H1 and H4 both
        if (V[b].oneExtra && quota.heldWhy(accts[b].positions, c.mk, c.side)) continue;   // A+ V2 (24 Dec): one trade per market and direction
        if (b === 'c5v3' && againstView(manual, c.mk, c.side, nowMs)) continue;
        if (news.NO_ENTRY.includes(b) && news.blockWhy(c.mk, newsEv, nowMs, own.ALL)) continue;   // ForexFactory (17 Dec)
        if (family.blockWhy(b, accts[b].positions, c.mk, c.side)) continue;   // linked markets (17 Dec)
        if (session.blockWhy(c.mk, nowMs, b)) continue;   // market sessions (18 Dec)
        const r = await extraTrade(c, b === 'sbn' ? RMIN : RX);
        const entry = { ...c.e, id: `${c.e.id}-x`, side: c.side, extra: true, score: c.score };
        if (!r.p) { if (shown++ < 3) writes.logs[b].push({ ...entry, act: 'extra-blocked', why: r.why }); continue; }
        accts[b].positions.push(r.p); marks[r.p.id] = r.p.entry; writes.opens.push({ b, p: r.p });
        writes.logs[b].push({ ...entry, act: 'took-extra', risk_usd: r.p.risk_amount, why: c.why, stop: r.p.sl, entry: r.p.entry });
        Q[b].extra++; want--; extraTaken[b] = (extraTaken[b] || 0) + 1;
      }
    }
    async function extraTrade(c, rx = RX) {
      const b = c.b, acct = accts[b], id = `${c.e.id}-x`;
      if (acct.positions.some((p) => p.id === id || p.id === `${b}-${id}`)) return { why: 'already open' };
      const s = c.side === 'BUY' ? 1 : -1;
      if (c.kind === 'tp') {
        const size = experiment.sizeCore(acct, marks, { sym: c.sym, label: c.it.signal.symbol, direction: c.side, en: c.en, sl: c.sl, tp: c.t1, rules: rx }, now);
        if (!size.ok) return { why: size.why };
        const dg = (INSTRUMENTS[c.sym] || {}).digits ?? 5;
        return { p: { id: `${b}-${id}`, symbol: c.sym, direction: c.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: c.sl, tp: c.t1, target: 't1',
          risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(c.it._act), uid: c.it.tp_raw.uid, tf: c.tf, score: c.score, strategy: c.strat, extra: true, why: c.why } };
      }
      let sym = c.m.symbol, en, stop, spread, tf, tfName, F, ex, deadline, openedAt = nowMs, candle, atr, off = 0;
      if (c.kind === 'sc2') {
        const nb = c.f.k.find((q) => q[0] >= c.close);
        if (!nb) return { why: 'no next candle yet' };
        en = nb[1]; stop = c.J.stop; spread = scSpread(c.mk, en, (INSTRUMENTS[sym] || {}).digits ?? 5); tf = 15; tfName = 'M15'; ex = V.sc2.exit; F = fibElliott(c.w, c.J, en); deadline = nb[0] + 48 * M15; openedAt = nb[0]; candle = c.close; atr = c.J.atr;
        if (s * (en - stop) <= 0) return { why: 'the price opened beyond the stop' };
      } else {
        try { const r = await registry.ensure(c.m.symbol, { ref: c.d.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
        const dg0 = (INSTRUMENTS[sym] || {}).digits ?? 5;
        en = c.d.price; tf = c.tf; tfName = c.tfName; candle = c.t; atr = c.atr; off = c.d.off || 0;
        stop = c.kind === 'usd' ? en - s * 1.5 * c.atr : c.stop;
        spread = liveSp(sym, c.m.spread != null ? c.m.spread : round(c.m.bp / 1e4 * en, dg0));   // 23 Dec: XM's live spread, not the listed one
        const sd = Math.abs(en - stop);
        { const w = quota.spreadWhy(spread, sd); if (w) return { why: w }; }
        { const hw = hispread.entryWhy(liveSp(sym, spread), atr); if (hw) return { why: hw }; }
        ex = c.kind === 'usd' ? V[b].exit : exitFor(b, c.mk); F = fibSwing(c.w, s, c.atr, en); deadline = nowMs + (c.kind === 'usd' ? 48 : own.HOLD) * tf * 60000;
      }
      const size = experiment.sizeCore(acct, marks, { sym, label: c.m.name, direction: c.side, en, sl: stop, tp: null, spread, sellSpreadInRisk: false, rules: rx }, now);
      if (!size.ok) return { why: size.why };
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, pl = planOf(ex, F);
      return { p: { id, symbol: sym, market: c.m.name, direction: c.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
        target: EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(openedAt), tf: tfName, spread, extra: true,
        x: { mk: c.mk, yahoo: c.m.yahoo, tf, off, candle: isoOf(candle), exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
          takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline, fib: F.map((v) => round(v, dg)) }, why: c.why } };
    }

    // 5c. close calls (user 13 Dec: "if they are not confident then give me a mobile notification"): the best near miss that
    // just missed the rule is asked on the phone instead of skipped; yes = the bot's normal risk (ask.js). Not the scalper.
    const asked = {}, asks = new Map();
    if (!opts.noAsk) for (const b of BOTS) {
      if (!['chart', 'usd'].includes(V[b].kind) || V[b].noExtras || V[b].hidden) continue;   // sbn (21 Dec): never asks   // own-rule-only bots ask nothing (14 Dec: $500 test)
      const c = quota.rank(cands[b]).find((x) => ask.closeCall(x, V[b].kind) && !accts[b].positions.some((p) => p.id === `${x.e.id}-x` || p.id === `${x.e.id}-a`)
        && !(b === 'c5v3' && againstView(manual, x.mk, x.side, nowMs)) && !family.blockWhy(b, accts[b].positions, x.mk, x.side));
      if (!c) continue;
      try {
        if (!(await ask.allowed(b, c.m.name, c.side, nowMs))) continue;
        const r = await extraTrade(c, rulesOf(b, c.mk));
        if (!r.p) continue;
        const { extra, ...p0 } = r.p; void extra;
        const p = { ...p0, id: `${c.e.id}-a`, asked: true, why: (c.why || '').replace(/^extra trade \(near miss[^)]*\): /, '') };
        // versions with the same entries (A+ V2 / V3, CR5 V2 / V3) ask ONE question about the same setup
        const g = `${c.m.name}|${c.side}|${c.t}|${c.tfName || ''}`;
        if (!asks.has(g)) asks.set(g, { c, items: [] });
        asks.get(g).items.push({ b, p });
      } catch (err) { console.error('[versions] ask', b, err.message); }
    }
    for (const { c, items } of asks.values()) {
      try {
        const first = items[0].p, names = items.length > 1 ? items.map((x) => V[x.b].short) : [V[items[0].b].name];
        const q = await ask.create({ engine: 'xv', setup: `${c.m.name}|${c.side}|${c.t}|${c.tfName || ''}`, bot: items[0].b, bots: items.map((x) => x.b), botName: names.join(' + '), market: c.m.name, side: c.side,
          entry: first.entry, stop: first.sl, why: first.why,
          ...(items.length > 1 ? { ps: items.map((x) => ({ name: V[x.b].name, p: x.p, keys: { pos: X.pos(x.b), log: X.log(x.b), lock: X.lock } })) }
            : { p: first, keys: { pos: X.pos(items[0].b), log: X.log(items[0].b), lock: X.lock } }) }, nowMs, opts.askSend ? { send: opts.askSend } : {});
        for (const { b, p } of items) {
          writes.logs[b].push({ ...c.e, id: p.id, side: c.side, act: 'asked', why: `close call, asked you on your phone (${q.sent && q.sent.sent ? 'sent' : 'no phone has alerts on'}): ${p.why}` });
          asked[b] = q.id;
        }
      } catch (err) { console.error('[versions] ask', err.message); }
    }

    // 6. save
    let closed = 0;
    for (const c of writes.closes) {
      if (c.gone) { await db().hdel(X.pos(c.b), c.id); continue; }
      if (!c.part && !(await db().hdel(X.pos(c.b), c.id)) && !writes.opens.some((o) => o.p.id === c.id)) continue;
      await db().incrbyfloat(X.bal(c.b), c.profit);
      await db().lpush(X.closed(c.b), c.rec);
      closed++;
    }
    { const upd = {}; for (const b of Object.keys(BRK)) upd[b] = brake.step(BRK[b], writes.closes.filter((c) => c.b === b && c.rec && (b !== 'sb' || c.rec.sbPart === 'A')).map((c) => c.rec)); try { await brake.save(db, 'xv:brake', upd); } catch (err) { console.error('[versions] brake', err.message); } }
    const closedIds = new Set(writes.closes.filter((c) => !c.part).map((c) => c.id));
    for (const b of BOTS) {
      const keep = [...writes.opens.filter((o) => o.b === b).map((o) => o.p), ...writes.moves.filter((o) => o.b === b).map((o) => o.p)]
        .filter((p) => !closedIds.has(p.id) && accts[b].positions.includes(p));
      if (keep.length) await db().hset(X.pos(b), Object.fromEntries(keep.map((p) => [p.id, p])));
      if (writes.closes.some((c) => c.b === b)) await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
      if (writes.logs[b].length) { await db().lpush(X.log(b), ...writes.logs[b]); await db().ltrim(X.log(b), 0, KEEP_LOG - 1); }
    }
    const judged = [...cards.map((c) => c.id), ...skip];
    if (judged.length) await db().zadd(X.done, ...judged.map((id) => ({ score: nowMs, member: id })));
    await db().zremrangebyscore(X.done, 0, nowMs - 3 * DAY);
    if (Object.keys(seenW).length) await db().hset(X.seen, seenW);
    await db().hset(X.quota, Q);
    const summary = { at: isoOf(nowMs), opened: writes.opens.length, closed, signals: cards.length, sc_checked: scChecked, extra: extraTaken, asked, quota: Object.fromEntries(BOTS.map((b) => [b, Q[b].own + Q[b].extra])), prices: Object.values(px).filter(Boolean).length };
    await db().set(X.snap, { ...summary, marks, spreads: Object.fromEntries(Object.entries(LS).filter(([k]) => BOTS.some((b) => accts[b].positions.some((p) => p.symbol === k)))) });
    return summary;
  } finally {
    await db().del(X.lock);
  }
}

// ---- by hand, from the page (user 13 Dec: "option to close a specific/all trades", "consider buy/sell") ----
// The run holds xv:lock for a minute or two; a page action waits for it (up to ~15 s), then takes it itself.
async function withLock(fn, { tries = 6, waitMs = 2500 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await db().set(X.lock, 1, { nx: true, ex: 60 })) {
      try { return await fn(); } finally { await db().del(X.lock); }
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return { error: 'The bot is checking the markets right now. Try again in a minute.' };
}
const HOOKS = {};   // tests: HOOKS.xmFeed = async (sym) => ({ bid, ask })
// XM's live bid and ask right now (Tradepedia's data/current), put on the bots' price scale (Yahoo's: entries, stops and
// marks are on it) with the same XM-minus-Yahoo gap xmlive uses. User 15 Dec: "$3 profit shown, a loss booked" - the page's
// open profit came from XM's price but Close / Take profit booked Yahoo's ~10-minute-late futures price. null = no XM price.
async function xmQuote(p, fetchChart, nowMs = Date.now()) {
  const mk = p.x && p.x.mk, sym = mk && xmlive.SYMBOLS[mk], y = p.x && p.x.yahoo;
  if (!sym || !y || (p.x.off || 0) !== 0) return null;
  const feed = HOOKS.xmFeed || (tradepedia.configured && tradepedia.configured() ? tradepedia.currentPrice : null);
  if (!feed) return null;                                            // tests and local runs: Yahoo as before
  try {
    const q = await feed(sym);
    if (!q || !(q.bid > 0) || !(q.ask >= q.bid)) return null;
    const r = await fetchChart(y, '60m', '5d');
    const hourly = ((r && r.candles) || []).filter((b) => b.t % HOUR === 0 && b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
    const samples = ((await xmlive.read([mk]))[mk] || []).concat([[nowMs, (q.bid + q.ask) / 2]]);
    const gap = xmlive.gapOf(hourly, samples, nowMs);
    if (gap == null) return null;
    return { bid: q.bid - gap, ask: q.ask - gap, spread: q.ask - q.bid, gap, xm: { bid: q.bid, ask: q.ask } };
  } catch (e) { return null; }
}
// the price a trade would close at now: { price, exact, src, quote }. exact = XM's own bid (buy) / ask (sell), spread
// included; otherwise Yahoo's last price, and book() adds the spread to a sell as before.
async function closePrice(p, fetchChart, nowMs = Date.now()) {
  const q = await xmQuote(p, fetchChart, nowMs);
  if (q) return { price: p.direction === 'BUY' ? q.bid : q.ask, exact: true, src: 'XM', quote: q };
  return { price: await livePrice(p, fetchChart), exact: false, src: 'Yahoo' };
}
async function livePrice(p, fetchChart) {
  const y = p.x && p.x.yahoo;
  if (!y) throw new Error('this trade closes with its Tradepedia signal');
  const q = await xmQuote(p, fetchChart);
  if (q) return (q.bid + q.ask) / 2;
  const r = await fetchChart(y, '60m', '1d');
  if (!(r && r.price > 0)) throw new Error('no price right now');
  return r.price;
}
// What closing (share 1) or taking half (0.5) of an open trade would book right now, for the page's confirm box.
async function quoteClose(b, id, { fetchChart = require('./market').fetchChart, share = 1, nowMs = Date.now() } = {}) {
  if (!MANUAL_BOTS.includes(b)) return { error: 'only Chart reader 5 V3 can be changed by hand' };
  const p = await readPos(b, String(id || ''));
  if (!p) return { error: 'That trade is no longer open.' };
  await registry.ready([p.symbol]);
  const v = share >= 1 ? p.volume : lotSplit(p.symbol, p.volume, 0.5, p.volume);
  if (!v) return { error: `${p.volume} lots is the smallest size: it cannot be split. Take all instead.` };
  let c;
  try { c = await closePrice(p, fetchChart, nowMs); } catch (e) { return { error: e.message }; }
  const r = book(p, v, c.price, 'quote', nowMs, { balance: 0 }, c.exact);
  if (!r) return { error: 'could not price it' };
  let spreadUsd = null;
  const sp = c.exact ? c.quote.spread : p.spread || 0;
  try { spreadUsd = round(Math.abs(pnl(p.symbol, 'BUY', v, p.entry, p.entry + sp)), 2); } catch (e) { /* shown without */ }
  return { ok: true, id: p.id, volume: v, price: r.rec.exit, pnl: r.profit, src: c.src, spread: sp, spreadUsd, xm: c.exact ? c.quote.xm : null };
}
// Close one trade (id), every trade (all), or every trade the other way on a market (market + notSide). Returns what closed.
async function closeManual(b, { id = null, all = false, market = null, notSide = null } = {}, { fetchChart = require('./market').fetchChart, nowMs = Date.now() } = {}) {
  if (!V[b]) return { error: 'unknown bot' };
  return withLock(async () => {
    const h = (await db().hgetall(X.pos(b))) || {};
    const list = Object.values(h).map(parse).filter((p) => (all ? true : id ? p.id === id : market ? p.x && p.x.mk === market && p.direction !== notSide : false));
    if (!list.length) return id ? { error: 'That trade is no longer open.' } : { ok: true, closed: [] };
    await registry.ready(list.map((p) => p.symbol));
    const bal = await db().get(X.bal(b));
    const acct = { balance: bal == null ? V[b].start : Number(bal) };
    const closed = [], failed = [];
    for (const p of list) {
      let c;
      try { c = await closePrice(p, fetchChart, nowMs); } catch (e) { failed.push({ id: p.id, market: p.market, why: e.message }); continue; }
      const r = book(p, p.volume, c.price, 'closed by you', nowMs, acct, c.exact);
      if (r) r.rec.src = c.src;
      if (!r) { failed.push({ id: p.id, market: p.market, why: 'could not price it' }); continue; }
      if (!(await db().hdel(X.pos(b), p.id))) { acct.balance = round(acct.balance - r.profit, 2); continue; }
      await db().incrbyfloat(X.bal(b), r.profit);
      await db().lpush(X.closed(b), { ...r.rec, part: false });
      closed.push({ id: p.id, market: p.market, direction: p.direction, exit: r.rec.exit, pnl: r.profit });
    }
    if (closed.length) {
      await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
      await db().lpush(X.log(b), ...closed.map((c) => ({ id: c.id, at: isoOf(nowMs), market: c.market, side: c.direction, act: 'closed', why: `closed by you at ${c.exit}: ${c.pnl >= 0 ? '+' : '-'}$${Math.abs(c.pnl).toFixed(2)}` })));
      await db().ltrim(X.log(b), 0, KEEP_LOG - 1);
    }
    return { ok: true, closed, failed, balance: acct.balance };
  });
}
// Set or clear a view for Chart reader 5 V3: { market, side: 'BUY'|'SELL'|null, hours: 4|24|168|0, closeOther }
async function setView(body, deps = {}) {
  const mk = String(body.market || ''), side = body.side == null ? null : String(body.side).toUpperCase(), nowMs = deps.nowMs || Date.now();
  if (!C5.includes(mk)) return { error: 'pick one of its markets' };
  if (side && !['BUY', 'SELL'].includes(side)) return { error: 'buying or selling?' };
  const hours = Number(body.hours ?? 24);
  if (side && !VIEW_HOURS.includes(hours)) return { error: 'pick 4 hours, 1 day, 1 week or until you clear it' };
  const old = (await db().get(X.settings)) || {};
  const views = cleanViews(old.views, nowMs);
  if (!side) delete views[mk];
  else {
    let price = null;
    try { price = (await (deps.fetchChart || require('./market').fetchChart)(own.ALL[mk].yahoo, '60m', '1d')).price; } catch (e) { /* the record goes without */ }
    views[mk] = { side, until: hours ? isoOf(nowMs + hours * HOUR) : null, set_at: isoOf(nowMs), price };
  }
  await db().set(X.settings, { ...cleanSettings({ ...old, views }), views, at: old.at || null, view_at: isoOf(nowMs) });
  let closed = null;
  if (side && body.closeOther) closed = await closeManual('c5v3', { market: mk, notSide: side }, deps);
  return { ok: true, views, closed };
}

// ---- Chart reader 5 V3 by hand, part 2 (user 13 Dec: "options for its trade to be manual like activate / close / take-profit /
// stop-loss"; chose: Activate = open a setup it skipped, Take profit = close half now) ----
const MANUAL_BOTS = ['c5v3'];
const ACTIVATE_MS = DAY;   // a skipped setup can be opened by hand for one day after its candle closed
async function readPos(b, id) { const v = await db().hget(X.pos(b), id); return v ? parse(v) : null; }
async function logIt(b, e) { await db().lpush(X.log(b), e); await db().ltrim(X.log(b), 0, KEEP_LOG - 1); }

// Move the stop of one open trade to a price you pick. It must sit on the losing side of today's price (a stop the price has
// already passed would close the trade at once: use Close for that). From then on the bot no longer trails it.
async function moveStop(b, id, price, { fetchChart = require('./market').fetchChart, nowMs = Date.now() } = {}) {
  if (!MANUAL_BOTS.includes(b)) return { error: 'only Chart reader 5 V3 can be changed by hand' };
  const px = Number(price);
  if (!(px > 0)) return { error: 'type the new stop price' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    let now;
    try { now = await livePrice(p, fetchChart); } catch (e) { return { error: e.message }; }
    const s = p.direction === 'BUY' ? 1 : -1, dg = (INSTRUMENTS[p.symbol] || {}).digits ?? 5;
    if (s * (now - px) <= 0) return { error: `a ${p.direction === 'BUY' ? 'buy' : 'sell'}'s stop must be ${p.direction === 'BUY' ? 'below' : 'above'} today's price (${round(now, dg)}). To get out now, use Close.` };
    const before = p.sl, v = round(px, dg);
    p.sl = v; p.x = { ...p.x, slMan: { px: v, at: nowMs, from: before } };
    await db().hset(X.pos(b), { [p.id]: p });
    let risk = null;
    try { risk = round(Math.abs(pnl(p.symbol, p.direction, p.volume, p.entry, v + (s < 0 ? p.spread || 0 : 0))), 2); } catch (e) { /* shown without */ }
    const locked = s * (v - p.entry) >= 0;
    await logIt(b, { id: p.id, at: isoOf(nowMs), market: p.market, side: p.direction, tf: p.tf, act: 'stop-moved', stop: v,
      why: `stop moved by you from ${before} to ${v}${risk != null ? (locked ? ` (locks in about $${risk.toFixed(2)})` : ` (about $${risk.toFixed(2)} at risk)`) : ''}` });
    return { ok: true, id: p.id, sl: v, from: before, risk, locked };
  });
}

// Remove the stop-loss (user 13 Dec): the trade runs with no stop; only Wilder's exit, the time limit or you can end it.
// Move stop sets one again. Its open risk counts what it risked at the start.
// 27 Dec: also the A+ V2 trades from the user's own chart lines (p.plan). fromStart: the user never wanted a stop on that line,
// so it does not count from the entry on, also when the price has already been past it (the log says so).
async function removeStop(b, id, { nowMs = Date.now(), fromStart = false } = {}) {
  if (!MANUAL_BOTS.includes(b) && b !== 'apv2') return { error: 'only Chart reader 5 V3 and your own lines can be changed by hand' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    if (b === 'apv2' && !p.plan) return { error: 'only trades from your own chart lines can be changed by hand here' };
    if (p.sl == null) return { ok: true, id: p.id, already: true };
    const before = p.sl, start = !!(fromStart && p.plan);
    p.sl = null; p.x = { ...p.x, slMan: { none: true, px: null, at: start ? Date.parse(p.opened_at) : nowMs, from: before, ...(start ? { set_at: nowMs } : {}) } };
    await db().hset(X.pos(b), { [p.id]: p });
    await logIt(b, { id: p.id, at: isoOf(nowMs), market: p.market, side: p.direction, tf: p.tf, act: 'stop-removed', why: `stop-loss removed by you (was ${before})${start ? ', counted from the entry on, also if the price was already past it' : ''}: no stop now` });
    return { ok: true, id: p.id, from: before };
  });
}
// A name on a trade from the user's own chart line (27 Dec, "setup by umar"); it stays on the closed trade too.
async function labelTrade(b, id, text) {
  const label = String(text || '').replace(/[<>]/g, '').trim().slice(0, 40);
  if (!label) return { error: 'type the label' };
  if (b !== 'apv2') return { error: 'only trades from your own chart lines can be labelled' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    if (!p.tv) return { error: 'only trades from your own chart lines can be labelled' };
    p.label = label; await db().hset(X.pos(b), { [p.id]: p });
    return { ok: true, id: p.id, label };
  });
}
// Take an open trade from the user's own chart line off the record (27 Dec: "i didnt mean to take it only alert, remove it from website
// completely and dont count it in trades"): nothing is booked, the balance does not change, its log lines go and the line becomes
// a phone-only one. A copy stays for 30 days. A closed trade is already in the balance: not possible here.
async function removeTrade(b, id, { nowMs = Date.now() } = {}) {
  if (b !== 'apv2') return { error: 'only trades from your own chart lines can be removed' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    if (!p.tv || !p.plan) return { error: 'only trades from your own chart lines can be removed' };
    if (p.vol0 != null && p.volume !== p.vol0) return { error: 'part of this trade is already booked' };
    const lines = ((await db().lrange(X.log(b), 0, KEEP_LOG - 1)) || []).filter((e) => parse(e).id === p.id);
    await db().set(`xv:${b}:removed:${p.id}`, { at: isoOf(nowMs), position: p, log: lines }, { ex: 30 * DAY / 1000 });
    if (!(await db().hdel(X.pos(b), p.id))) return { error: 'That trade is no longer open.' };
    let logs = 0;
    for (const e of lines) logs += await db().lrem(X.log(b), 0, e);
    const plan = parse(await db().hget('tv:plans', p.plan));
    if (plan) await db().hset('tv:plans', { [p.plan]: { ...plan, kind: 'note', used: { ...(plan.used || { at: p.opened_at }), result: 'alert only' } } });
    return { ok: true, id: p.id, logs };
  });
}
// Remove profit taking (user 13 Dec): its Fibonacci take levels and any fixed target go; Wilder's exit still ends it on a turn.
async function removeTakes(b, id, { nowMs = Date.now() } = {}) {
  if (!MANUAL_BOTS.includes(b)) return { error: 'only Chart reader 5 V3 can be changed by hand' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    const left = (p.x && p.x.takes ? p.x.takes.filter((t) => !t.done) : []);
    if (!left.length && p.tp == null) return { ok: true, id: p.id, already: true };
    p.x = { ...p.x, takes: (p.x.takes || []).filter((t) => t.done), takesOff: { at: nowMs, levels: left.map((t) => t.px), tp: p.tp } };
    p.tp = null; p.target = "no profit taking (removed by you); Wilder's exit";
    await db().hset(X.pos(b), { [p.id]: p });
    await logIt(b, { id: p.id, at: isoOf(nowMs), market: p.market, side: p.direction, tf: p.tf, act: 'takes-removed', why: `profit taking removed by you (${left.map((t) => t.px).join(', ') || 'target'})` });
    return { ok: true, id: p.id, removed: left.length };
  });
}
// Reset a version's paper account (user 13 Dec: "reset wallet to original and close this trade/trades"): open trades removed
// without booking them, balance back to the start, closed list emptied. A copy goes to xv:<bot>:archive:<time> (30 days).
async function resetBot(b, { nowMs = Date.now() } = {}) {
  if (!V[b]) return { error: 'unknown bot' };
  return withLock(async () => {
    const [pos, closed, bal, log] = await Promise.all([db().hgetall(X.pos(b)), db().lrange(X.closed(b), 0, KEEP_CLOSED - 1), db().get(X.bal(b)), db().lrange(X.log(b), 0, KEEP_LOG - 1)]);
    const arch = `xv:${b}:archive:${isoOf(nowMs)}`;
    await db().set(arch, { at: isoOf(nowMs), balance: bal, positions: pos || {}, closed: closed || [], log: log || [] }, { ex: 30 * DAY / 1000 });
    for (const k of [X.pos(b), X.closed(b)]) await db().del(k);
    await db().set(X.bal(b), V[b].start);
    const meta = (await db().get(X.meta)) || {};
    await db().set(X.meta, { ...meta, bots_started: { ...(meta.bots_started || {}), [b]: isoOf(nowMs) } });
    await logIt(b, { id: `${b}-reset-${nowMs}`, at: isoOf(nowMs), act: 'reset', why: `account reset by you to $${V[b].start} (${Object.keys(pos || {}).length} open trade(s) removed, not booked; copy kept 30 days)` });
    return { ok: true, balance: V[b].start, removed: Object.keys(pos || {}).length, archive: arch };
  });
}

// Take profit now (user 13 Dec: "take profit option half/full"): close half (share 0.5, the rest keeps running on its plan) or
// all (share 1) of one open trade at today's price.
async function takeHalf(b, id, opts = {}) { return takeProfit(b, id, { ...opts, share: 0.5 }); }
async function takeProfit(b, id, { fetchChart = require('./market').fetchChart, nowMs = Date.now(), share = 0.5 } = {}) {
  const full = share >= 1;
  if (!MANUAL_BOTS.includes(b)) return { error: 'only Chart reader 5 V3 can be changed by hand' };
  return withLock(async () => {
    const p = await readPos(b, String(id || ''));
    if (!p) return { error: 'That trade is no longer open.' };
    await registry.ready([p.symbol]);
    const v = full ? p.volume : lotSplit(p.symbol, p.volume, 0.5, p.volume);
    if (!v) return { error: `${p.volume} lots is the smallest size: it cannot be split. Take all instead.` };
    let c;
    try { c = await closePrice(p, fetchChart, nowMs); } catch (e) { return { error: e.message }; }
    const bal = await db().get(X.bal(b)), acct = { balance: bal == null ? V[b].start : Number(bal) };
    const all = v >= p.volume - 1e-9;
    const r = book(p, v, c.price, full ? 'profit taken by you' : all ? 'closed by you' : 'half taken by you', nowMs, acct, c.exact);
    if (!r) return { error: 'could not price it' };
    r.rec.src = c.src;
    if (all) { if (!(await db().hdel(X.pos(b), p.id))) return { error: 'That trade is no longer open.' }; }
    else { p.volume = Number((p.volume - v).toFixed(6)); await db().hset(X.pos(b), { [p.id]: p }); }
    await db().incrbyfloat(X.bal(b), r.profit);
    await db().lpush(X.closed(b), { ...r.rec, part: !all });
    await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
    await logIt(b, { id: p.id, at: isoOf(nowMs), market: p.market, side: p.direction, tf: p.tf, act: full ? 'profit-taken' : all ? 'closed' : 'half-taken',
      why: `${full ? `profit taken on all ${v} lots` : all ? 'closed' : `half (${v} lots) taken`} by you at ${r.rec.exit}: ${r.profit >= 0 ? '+' : '-'}$${Math.abs(r.profit).toFixed(2)}` });
    return { ok: true, id: p.id, volume: v, left: all ? 0 : p.volume, exit: r.rec.exit, pnl: r.profit, all };
  });
}

// Activate: open a setup Chart reader 5 V3 skipped (passed or held back) in the last day, at today's price, at the market's
// risk and exit plan. The stop comes from today's chart: the wave count's stop when the setup is still there, otherwise 1.5
// average candles away (as the extra trades). Refused when the setup is older than a day or the market already has it open.
async function activate(b, logId, { fetchChart = require('./market').fetchChart, nowMs = Date.now() } = {}) {
  if (!MANUAL_BOTS.includes(b)) return { error: 'only Chart reader 5 V3 can be changed by hand' };
  return withLock(async () => {
    const log = ((await db().lrange(X.log(b), 0, KEEP_LOG - 1)) || []).map(parse);
    const e = log.find((x) => x.id === logId && ['passed', 'blocked'].includes(x.act) && x.side);
    if (!e) return { error: 'That setup was not found (only skipped setups with a direction can be opened).' };
    if (nowMs - Date.parse(e.at) > ACTIVATE_MS) return { error: 'That setup is over a day old: too late to open it.' };
    const mk = String(e.id).split('-')[1], m = own.MARKETS[mk] || own.ALL[mk], tf = own.TFS[e.tf];
    if (!m || !tf) return { error: 'unknown market or chart' };
    const id = `${e.id}-m`;
    const posH = (await db().hgetall(X.pos(b))) || {};
    const positions = Object.values(posH).map(parse);
    if (positions.some((p) => p.id === id || p.id === e.id || p.id === `${e.id}-a` || p.id === `${e.id}-x`)) return { error: 'This setup already has an open trade.' };
    const s = e.side === 'BUY' ? 1 : -1;
    let hourly, price;
    try {
      const h = await fetchChart(m.yahoo, '60m', '3mo');
      hourly = h.candles.filter((q) => q.t + HOUR <= nowMs && q.h >= q.l).map((q) => [q.t, q.o, q.h, q.l, q.c]);
      price = (await fetchChart(m.yahoo, '60m', '1d')).price;
    } catch (err) { return { error: `no prices right now (${err.message})` }; }
    if (!(price > 0)) return { error: 'no price right now' };
    const cand = own.latestCandle(hourly, tf, nowMs, 0);
    if (!cand || cand.none) return { error: 'not enough candles to set a stop' };
    const jd = own.judge(cand.window), atr = jd.atr || chartread.atr(cand.window);
    if (!(atr > 0)) return { error: 'the candles have no range' };
    const waveStop = jd.take && jd.side === e.side && jd.stop != null && s * (price - jd.stop) >= 0.3 * atr && s * (price - jd.stop) <= 5 * atr;
    const stop = waveStop ? jd.stop : price - s * 1.5 * atr;
    await registry.ready([m.symbol]);
    let sym = m.symbol;
    try { const r = await registry.ensure(m.symbol, { ref: price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
    const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = m.spread != null ? m.spread : round(m.bp / 1e4 * price, dg);
    const manual = cleanSettings(await db().get(X.settings)), per = manual.per[mk] || manual;
    const bal = await db().get(X.bal(b)), snap = (await db().get(X.snap)) || {};
    const acct = { balance: bal == null ? V[b].start : Number(bal), positions };
    const size = experiment.sizeCore(acct, snap.marks || {}, { sym, label: m.name, direction: e.side, en: price, sl: stop, tp: null, spread, sellSpreadInRisk: false,
      rules: rulesFor(per.risk, V[b].maxRisk) }, new Date(nowMs));
    if (!size.ok) return { error: `not opened: ${size.why}` };
    const F = jd.take && jd.side === e.side ? fibElliott(cand.window, jd, price) : fibSwing(cand.window, s, atr, price), pl = planOf(per.exit, F);
    const p = { id, symbol: sym, market: m.name, direction: e.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
      target: EXIT_NAMES[per.exit], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: e.tf, spread, activated: true,
      x: { mk, yahoo: m.yahoo, tf, off: 0, candle: e.at, exit: per.exit, runner: pl.runner, be: pl.be, sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
        takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + own.HOLD * tf * 60000, fib: F.map((v) => round(v, dg)) },
      ...(jd.info ? { ta: jd.info } : {}),
      why: `you activated a setup it skipped (${e.why || 'no reason noted'}); stop ${waveStop ? "at the wave count's stop" : '1.5 average candles away'}` };
    await db().hset(X.pos(b), { [p.id]: p });
    // logged under the setup's own candle time (13 Dec: logged at "now" it showed as a second setup on Signals, so the one
    // trade looked like two); opened_at keeps the real time
    await logIt(b, { id: p.id, at: e.at, opened_at: p.opened_at, sym: p.symbol, market: p.market, side: p.direction, tf: p.tf, act: 'took', risk_usd: p.risk_amount, stop: p.sl, entry: p.entry, why: p.why });
    return { ok: true, position: p };
  });
}

// ---- for the page ----
// ---- Chart reader EWP Udemy: its replay from 14 Dec 09:00 UTC to now, written once (op=ewp-seed); force: replace it ----
async function seedEwp({ fetchChart = require('./market').fetchChart, nowMs = Date.now(), force = false } = {}) {
  if (!(await db().set(X.lock, 1, { nx: true, ex: 280 }))) return { error: 'The bot is checking the markets right now. Try again in a minute.' };
  try {
    const meta = (await db().get(X.meta)) || { started_at: isoOf(nowMs), bots_started: {} };
    if ((meta.ewp_seeded || {}).ewp && !force) return { already: meta.ewp_seeded.ewp };
    const events = await require('./assistant').calendar(nowMs).catch(() => []);
    const R = await ewp.replay({ fc: memoChart(fetchChart), to: nowMs, events, linkAt, rules: rulesFor(ewp.RISK) });
    const b = 'ewp';
    await Promise.all([db().del(X.pos(b)), db().del(X.closed(b)), db().del(X.log(b)), db().del(X.ewpSeen)]);
    await db().set(X.bal(b), R.balance);
    if (R.positions.length) await db().hset(X.pos(b), Object.fromEntries(R.positions.map((p) => [p.id, p])));
    const cl = R.closed.slice(0, KEEP_CLOSED), lg = R.log.slice(0, KEEP_LOG);
    if (cl.length) await db().rpush(X.closed(b), ...cl);
    if (lg.length) await db().rpush(X.log(b), ...lg);
    await db().set(X.ewpPend, R.S.pend);
    if (Object.keys(R.S.seen).length) await db().hset(X.ewpSeen, R.S.seen);
    const snap = (await db().get(X.snap)) || {};
    await db().set(X.snap, { ...snap, marks: { ...(snap.marks || {}), ...R.marks } });
    const done = { at: isoOf(nowMs), from: ewp.START_AT, closed: R.closed.filter((c) => !c.part).length, open: R.positions.length, balance: R.balance };
    await db().set(X.meta, { ...meta, bots_started: { ...(meta.bots_started || {}), [b]: ewp.START_AT }, ewp_seeded: { ...(meta.ewp_seeded || {}), [b]: done } });
    return { ok: true, ...done };
  } finally {
    await db().del(X.lock);
  }
}

// 17 Dec: EWP trades opened before today carry no chart symbol; fill it from the market list so 'See why' can draw the chart
const withY = (p) => (p && p.x && !p.x.yahoo && p.x.mk && own.ALL[p.x.mk] ? { ...p, x: { ...p.x, yahoo: own.ALL[p.x.mk].yahoo } } : p);
async function state({ closedN = 200, logN = 80 } = {}) {
  const [meta, snap, pick, settings, ...rest] = await Promise.all([db().get(X.meta), db().get(X.snap), db().get(X.pick), db().get(X.settings),
    ...BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b)), db().lrange(X.closed(b), 0, closedN - 1), db().lrange(X.log(b), 0, logN - 1)])]);
  const marks = (snap && snap.marks) || {};
  const pos = BOTS.map((b, i) => { const h = rest[4 * i + 1]; return h ? Object.values(h).map(parse) : []; });
  await registry.ready(pos.flat().map((p) => p.symbol));
  const bots = {};
  BOTS.forEach((b, i) => {
    const balance = rest[4 * i] == null ? V[b].start : Number(rest[4 * i]);
    let floating = 0;
    const openList = pos[i].map((p) => {
      const mk = marks[p.id];
      let f = null;
      // a sell closes at XM's ask: the live spread of the last check (snap.spreads), else the one it opened with
      const sp = p.direction === 'SELL' && snap && snap.spreads && snap.spreads[p.symbol] != null ? snap.spreads[p.symbol] : p.spread || 0;
      if (mk != null) { try { f = round(pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mk : mk + sp), 2); } catch (e) { f = null; } }
      if (f != null) floating += f;
      return { ...withY(p), mark: mk ?? null, floating: f };
    }).sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at));
    const { kind, name, short, brief, start, risk, about, exit, tf, maxUsd = null, noExtras = false } = V[b];
    bots[b] = { kind, name, short, brief, start, maxUsd, noExtras, risk: b === 'c5v3' ? cleanSettings(settings).risk : risk, about, exit: b === 'c5v3' ? cleanSettings(settings).exit : exit, tf,
      balance, equity: round(balance + floating, 2), floating: round(floating, 2), open: openList,
      closed: (rest[4 * i + 2] || []).map(parse).map(withY), log: (rest[4 * i + 3] || []).map(parse), test: TESTS[b] || null,
      started_at: meta && meta.bots_started ? meta.bots_started[b] || null : null, ...(V[b].parts ? { parts: V[b].parts } : {}) };
  });
  // the Superbot's waiting pullback orders (17 Dec)
  const [sbPendRaw, mt5, mt5Ap] = BOTS.includes('sb') ? await Promise.all([db().get(X.sbPend), db().get('xv:sb:mt5'), db().get('xv:apv2:mt5')]) : [null, null, null];   // mt5: the mirror EA's own account (20 Dec, sbmirror.js)
  const sbPend = BOTS.includes('sb') ? Object.entries(sbPendRaw || {}).map(([id, o]) => ({ id, market: (own.ALL[o.mk] || {}).name || o.mk, mk: o.mk, side: o.side,
    limit: o.limit, stop: o.stop, big: o.big, risk: o.risk, candle_at: isoOf(o.t + HOUR), until: isoOf(o.until) })).sort((a, b) => Date.parse(b.candle_at) - Date.parse(a.candle_at)) : [];
  // live vs lab (17 Dec, drift.js): the Superbot's parts and the main Chart reader 5 V1 / A+ V1 bots (same lab rules)
  // (the main bots' lists are already in the page's other data: it applies drift.lab to them itself, no extra reads)
  const sbc = bots.sb ? bots.sb.closed : [];
  const drift = { from: isoOf(DRIFT.FROM), lab: DRIFT.LAB, sb: ['C', 'A', 'P'].map((k) => DRIFT.check(sbc.filter((c) => c.sbPart === k), k)) };
  return { meta, snap: snap ? { ...snap, marks: undefined } : null, bots, order: BOTS, exits: EXIT_NAMES, markets5: C5.map((k) => ({ key: k, name: own.MARKETS[k].name })),
    settings: cleanSettings(settings), settings_at: settings && settings.at, pick, profile: P2, main_brief: MAIN_BRIEF, sb_pend: sbPend, drift, mt5: mt5 || null, mt5_ap: mt5Ap || null };
}

module.exports = { seedEwp, HOOKS, xmQuote, closePrice, quoteClose, REMOVED_V, labelTrade, removeTrade, removeStop, removeTakes, resetBot, moveStop, takeHalf, takeProfit, activate, MANUAL_BOTS, closeManual, setView, cleanViews, againstView, VIEW_HOURS, withLock, V, BOTS, MAIN_BRIEF, X, TESTS, EXIT_NAMES, rulesFor, capUsd, cleanSettings, setSettings, fibElliott, fibSwing, planOf, walkX, chartOf, barsOf, lotSplit, memoChart, topPick, run, state };
