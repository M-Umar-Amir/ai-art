// Position size for one trade. Pure numbers so it can be tested.
export const SPECS = { BTC: { lot: 1, min: 0.01, step: 0.01, spread: 40 }, Gold: { lot: 100, min: 0.01, step: 0.01, spread: 0.35 }, Silver: { lot: 5000, min: 0.01, step: 0.01, spread: 0.035 } };
export function plan({ market, wallet, riskPct, stop, reward = 2 }) {
  const s = SPECS[market]; if (!(wallet > 0 && riskPct > 0 && stop > 0 && reward > 0)) return { error: "Fill in every box with a number above zero." };
  const budget = (wallet * riskPct) / 100, perLot = (stop + s.spread) * s.lot, lots = Math.floor(budget / perLot / s.step + 1e-9) * s.step;
  const least = s.min * perLot, share = s.spread / stop;
  if (lots < s.min) return { skip: true, budget, least, share };
  return { lots: +lots.toFixed(2), budget, loss: lots * perLot, gain: lots * (stop * reward - s.spread) * s.lot, cost: lots * s.spread * s.lot, share, need: (stop + s.spread) / (stop * (1 + reward)) };
}
