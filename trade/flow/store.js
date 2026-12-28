// The only part that talks to our own server: one small record with the bot settings and the user's own trades.
const API = "/api/trade-exp";
export async function api(op, body) {
  const r = await fetch(`${API}?op=${op}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${localStorage.getItem("tradeKey") || ""}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  if (!r) throw new Error("No connection. Try again");
  if (r.status === 401) throw new Error("Unlock the Trade Desk with your key first");
  const j = await r.json().catch(() => null); if (!r.ok) throw new Error(j?.error ?? "That did not work. Try again"); return j;
}
