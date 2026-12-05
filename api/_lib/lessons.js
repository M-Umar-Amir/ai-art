// The user's own MT5 history (FundedNext $50k account, 5 Feb – 25 Mar 2026), typed in
// from their four history screenshots (171 closed trades; D:/ai-art/trading-automation/
// data/fundednext_history.csv). Served only to the approver (api/trade?op=insights).
// Each lesson names the desk rule that now enforces it.
module.exports = {
  source: 'Your FundedNext MT5 history, 5 Feb – 25 Mar 2026 (171 trades)',
  summary: { trades: 171, net: -925.39, win_rate: 0.766, avg_win: 35.51, avg_loss: -139.42, profit_factor: 0.83,
    max_drawdown: -2081.76, net_without_5_worst: 2533.2 },
  lessons: [
    { title: 'Big losses, small wins', tone: 'bad',
      text: 'You won 77% of trades and still lost $925. The average win was $36 and the average loss $139: one loss erased four wins. The 5 worst trades were 62% of all losses; without them the account was up $2,533.',
      rule: 'Every trade risks a fixed 1–2% of the balance, so one loss can never be bigger than a few wins.' },
    { title: 'No stop-loss was the real problem', tone: 'bad',
      text: '118 trades had no stop and lost $1,414 together, including −$1,534 (0.05 lot gold, held 25 h) and −$966 (0.1 lot, held 23 h). The 53 trades with a stop made +$489.',
      rule: 'The desk refuses any signal without a stop-loss and places the stop with the order.' },
    { title: 'Holding losers overnight', tone: 'bad',
      text: 'Trades closed within 4 hours made +$1,820. Trades held more than a day lost −$1,839 (46% won).',
      rule: 'Stops are fixed when the trade opens and are never moved further away.' },
    { title: 'Selling against the trend', tone: 'bad',
      text: 'Gold buys made +$134 (81% won) while gold sells lost −$876; oil buys +$170, oil sells −$353. In March you kept buying while gold fell from 5,400 to 4,200.',
      rule: 'The model counts whether Tradepedia’s trend indicators agree with the direction, and the rule finder shows whether buys or sells are working.' },
    { title: 'Lot size crept up', tone: 'bad',
      text: '0.01–0.02 lot trades made +$223; 0.03–0.05 lot lost −$453; 0.1 lot and above lost −$696 (one trade was 0.5 lot).',
      rule: 'The lot size is calculated from the stop distance, never chosen by feel.' },
    { title: 'What worked', tone: 'good',
      text: 'Buying with the trend, quick exits and the New York session: trades opened 13:00–19:00 server time made +$648 (84% won), and 30 min – 4 h holds made +$1,304.',
      rule: 'The rule finder ranks sessions and timeframes from Tradepedia’s record, so the desk can lean on what works.' },
  ],
  groups: [
    { k: 'Gold buys', n: 125, net: 133.91, win: 0.81 }, { k: 'Gold sells', n: 36, net: -875.74, win: 0.64 },
    { k: 'Oil buys', n: 6, net: 169.62, win: 0.83 }, { k: 'Oil sells', n: 4, net: -353.18, win: 0.5 },
    { k: 'No stop-loss', n: 118, net: -1414.22, win: 0.8 }, { k: 'With stop-loss', n: 53, net: 488.83, win: 0.7 },
    { k: 'Held < 4 h', n: 118, net: 1820.28, win: 0.82 }, { k: 'Held > 1 day', n: 13, net: -1839.42, win: 0.46 },
  ],
};
