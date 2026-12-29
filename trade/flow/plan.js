// Position size for one trade. Pure numbers so it can be tested.
import { MARKETS } from "./markets.js"; export const SPECS = MARKETS; // lot, min, step and spread of each market
export function plan({ market, wallet, riskPct, stop, reward = 2 }) {
  const s = SPECS[market]; if (!(wallet > 0 && riskPct > 0 && stop > 0 && reward > 0)) return { error: "Fill in every box with a number above zero." };
  const budget = (wallet * riskPct) / 100, perLot = (stop + s.spread) * s.lot, lots = Math.floor(budget / perLot / s.step + 1e-9) * s.step;
  const least = s.min * perLot, share = s.spread / stop;
  if (lots < s.min) return { skip: true, budget, least, share };
  return { lots: +lots.toFixed(2), budget, loss: lots * perLot, gain: lots * (stop * reward - s.spread) * s.lot, cost: lots * s.spread * s.lot, share, need: (stop + s.spread) / (stop * (1 + reward)) };
}
