// The voice-over in ONE take (25 Dec 2026; user: "voice fix apply kardein"). On the Faysal spot the read the client called
// perfect was all the lines spoken in one go and cut at the pauses; line-by-line reads drift in tone. The studio now does
// the same: one recording of every line, then it is cut at the pauses here in the browser and each line lands on its moment.
const STEP = 0.01;   // seconds per loudness reading

// the quiet stretches of a recording: [{ from, to }] in seconds, plus where the speech starts and ends
export function pauses(ch, rate, least = 0.12) {
  const n = Math.max(1, Math.round(rate * STEP)), L = [];
  for (let i = 0; i + n <= ch.length; i += n) { let s = 0; for (let j = 0; j < n; j++) s += ch[i + j] * ch[i + j]; L.push(Math.sqrt(s / n)); }
  const loud = [...L].sort((a, b) => a - b)[Math.floor(L.length * 0.9)] || 0, th = Math.max(0.0015, loud * 0.07);
  let a = 0, b = L.length - 1;
  while (a < b && L[a] < th) a++;
  while (b > a && L[b] < th) b--;
  const out = [];
  for (let i = a, q = -1; i <= b; i++) {
    if (L[i] < th) { if (q < 0) q = i; } else if (q >= 0) { if ((i - q) * STEP >= least) out.push({ from: q * STEP, to: i * STEP }); q = -1; }
  }
  return { gaps: out, start: a * STEP, end: (b + 1) * STEP };
}

// which pauses are the breaks between the lines: long ones, near where each line should end by its length. Returns
// [{ from, to }] per line, or null when the recording does not split cleanly (the caller then reads line by line).
export function splitPoints(ch, rate, lines) {
  const { gaps, start, end } = pauses(ch, rate), k = lines.length - 1;
  if (k < 0 || end - start < 0.3) return null;
  if (!k) return [{ from: start, to: end }];
  if (gaps.length < k) return null;
  const w = lines.map((x) => String(x).replace(/\s+/g, ' ').trim().length + 4), W = w.reduce((a, b) => a + b, 0), len = end - start;
  const want = []; let run = 0;
  for (let i = 0; i < k; i++) { run += w[i]; want.push(start + (len * run) / W); }
  const score = (g, i) => Math.min(1.2, g.to - g.from) * 2 - (Math.abs((g.from + g.to) / 2 - want[i]) / len) * 6;
  const best = gaps.map(() => Array(k).fill(-Infinity)), prev = gaps.map(() => Array(k).fill(-1));
  gaps.forEach((g, j) => { best[j][0] = score(g, 0); });
  for (let i = 1; i < k; i++) {
    for (let j = i; j < gaps.length; j++) {
      for (let q = i - 1; q < j; q++) if (best[q][i - 1] + score(gaps[j], i) > best[j][i]) { best[j][i] = best[q][i - 1] + score(gaps[j], i); prev[j][i] = q; }
    }
  }
  let j = 0; gaps.forEach((g, q) => { if (best[q][k - 1] > best[j][k - 1]) j = q; });
  const cut = []; for (let i = k - 1; i >= 0; i--) { cut.unshift(gaps[j]); j = prev[j][i]; }
  const parts = lines.map((x, i) => ({ from: i ? cut[i - 1].to : start, to: i < k ? cut[i].from : end }));
  // a line far too short or long for its words means a wrong cut
  const pace = parts.map((p, i) => (p.to - p.from) / w[i]), avg = parts.reduce((a, p) => a + p.to - p.from, 0) / W;
  return pace.some((x) => x < avg * 0.35 || x > avg * 2.8) ? null : parts;
}

function wav(ch, rate) {
  const b = new DataView(new ArrayBuffer(44 + ch.length * 2)), s = (o, t) => { for (let i = 0; i < t.length; i++) b.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); b.setUint32(4, 36 + ch.length * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, ch.length * 2, true);
  for (let i = 0; i < ch.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ch[i])) * 32767, true);
  return new Blob([b.buffer], { type: 'audio/wav' });
}

// the recording -> one WAV per line (a breath of room either side, soft edges), or null
export async function cutTake(blob, lines) {
  const ac = new OfflineAudioContext(1, 48000, 48000), buf = await ac.decodeAudioData(await blob.arrayBuffer());
  const ch = buf.getChannelData(0), rate = buf.sampleRate, parts = splitPoints(ch, rate, lines);
  if (!parts) return null;
  return parts.map((p) => {
    const a = Math.max(0, Math.floor((p.from - 0.05) * rate)), b = Math.min(ch.length, Math.ceil((p.to + 0.1) * rate)), x = ch.slice(a, b), f = Math.min(x.length >> 1, Math.round(rate * 0.012));
    for (let i = 0; i < f; i++) { x[i] *= i / f; x[x.length - 1 - i] *= i / f; }
    return wav(x, rate);
  });
}
