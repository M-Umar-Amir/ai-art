// Trade Desk: the server's risk-check and autopilot messages in everyday words.
// Shared by /trade and /trade/signals. money(r) turns a result in R (1R = what the trade risks)
// into signed dollars for the page's own account figures.
(function () {
  const RULES = [
    [/^kill switch engaged$/, () => 'trading is stopped (Stop all trading is on)'],
    [/^market data unavailable$|^no live quote$/, () => 'no live price for this market'],
    [/^quote is (\d+) min old \(market closed\)$/, (m) => `the last price is ${m[1]} min old (market closed)`],
    [/^account equity unavailable$/, () => "couldn't read the account balance"],
    [/^daily loss limit reached \(([\d.]+)%\)$/, (m) => `daily loss limit reached (down ${m[1]}% today)`],
    [/^duplicate signal$/, () => 'same trade as one already open'],
    [/^missing stop-loss$/, () => 'no stop-loss given'],
    [/^signal older than (\d+) minutes$/, (m) => `signal arrived more than ${m[1]} minutes late`],
    [/^instrument "(.+)" not in the registry$/, (m) => `${m[1]} is not a market the desk knows`],
    [/^instrument mapping uncertain \((.+) -> (.+)\)$/, (m) => `not sure ${m[1]} is the same market as ${m[2]}`],
    [/^signal interpretation uncertain$/, () => 'not sure the signal was read correctly'],
    [/^price is (\d+)% of the SL distance away from the signal entry$/, (m) => `the price has already moved ${m[1]}% of the way from the entry towards the stop-loss`],
    [/^combined open risk would be ([\d.]+)% \(limit ([\d.]+)%\)$/, (m) => `with this trade, all open trades together could lose ${m[1]}% (your limit is ${m[2]}%)`],
    [/^a stop-out would take today's loss to ([\d.]+)% \(limit ([\d.]+)%\)$/, (m) => `if it hit its stop-loss, today's loss would reach ${m[1]}% (limit ${m[2]}%)`],
    [/^margin requirement unknown$/, () => "couldn't check how much margin it needs"],
    [/^insufficient margin: need ([\d.]+) incl\. buffer, free ([\d.]+)$/, (m) => `not enough free margin (needs $${m[1]}, has $${m[2]})`],
    // The rulebook (6 Dec 2026): target 1 at least 1:2 against the stop-loss; the stop-loss losing 1%
    // of equity, give or take 20% for trade sizes that come in steps.
    [/^risk-to-reward 1:([\d.]+) at target 1 is below 1:([\d.]+)$/, (m) => `Target 1 pays only 1:${m[1]} against the stop-loss; the rule is at least 1:${m[2]}`],
    [/^rulebook: risk-to-reward 1:([\d.]+) at target 1$/, (m) => `Target 1 pays 1:${m[1]} against the stop-loss`],
    [/^risk above ([\d.]+)%: even the minimum ([\d.]+) lot risks ([\d.]+)% \(stop-loss too wide\)$/, (m) => `stop-loss too far away: even the smallest size (${m[2]} lot) would lose ${m[3]}% of equity at the stop-loss; ${ruleCap(m[1])}`],
    [/^risk below ([\d.]+)%: even the maximum ([\d.]+) lot risks only ([\d.]+)%$/, (m) => `even the biggest size (${m[2]} lot) would lose only ${m[3]}% at the stop-loss, under ${m[1]}%`],
    [/^no ([\d.]+)-lot step lands between ([\d.]+)% and ([\d.]+)% risk$/, (m) => `sizes come in ${m[1]}-lot steps and none makes the stop-loss lose between ${m[2]}% and ${m[3]}% of equity`],
    [/^model: (\d+)% chance of the target, expected ([+-]?[\d.]+)R$/, (m, money) => `the model gave it a ${m[1]}% chance to win, about ${money(Number(m[2]))} a trade on average: under the Autopilot minimums used before 6 Dec`],
    [/^rulebook: expected ([+-]?[\d.]+)R$/, (m, money) => `the rulebook expected about ${money(Number(m[1]))} a trade: under the Autopilot minimum used before 6 Dec`],
    [/^model: (\d+)% chance of the target, expected ([+-]?[\d.]+)R before the spread and ([+-]?[\d.]+)R after it$/, (m, money) => `the model gave it a ${m[1]}% chance to win, but after XM's spread it comes to about ${money(Number(m[3]))} a trade on average (${money(Number(m[2]))} before it): under the Autopilot minimums used before 6 Dec`],
    [/^rulebook: expected ([+-]?[\d.]+)R before the spread and ([+-]?[\d.]+)R after it$/, (m, money) => `after XM's spread the rulebook expected about ${money(Number(m[2]))} a trade (${money(Number(m[1]))} before it): under the Autopilot minimum used before 6 Dec`],
  ];
  // The 1% rule allows up to 1.2%; signals from before 6 Dec were checked against the old 2% cap.
  function ruleCap(cap) {
    const base = cap / 1.2, nice = Math.abs(base * 2 - Math.round(base * 2)) < 0.01;
    return nice ? `the ${+base.toFixed(2)}% rule allows up to ${cap}%` : `the limit then was ${cap}%`;
  }
  // Without account figures, a result in R reads as a multiple of the risk.
  const timesRisk = (r) => `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(2).replace(/\.?0+$/, '')}× the risk`;
  function plain(msg, money = timesRisk) {
    const s = String(msg ?? '');
    for (const [re, f] of RULES) { const m = s.match(re); if (m) return f(m, money); }
    return s;
  }
  const plainList = (list, money) => [...new Set((list || []).map((x) => plain(x, money)))];
  window.TradeWords = { plain, plainList, timesRisk };
})();
