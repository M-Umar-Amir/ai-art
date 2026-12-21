// The drawing kit every step shares: brand colours, the logo in every version, fonts, text layout,
// photo framing and the brand's graphic device. All output is drawn by us (canvas or SVG), so the real
// logo and the exact words are always placed, never generated (roadmap rule 3).
import { newCanvas, clamp, initials } from './util.js';
import { assetImage } from './store.js';
import { ensureFonts, otFont, outline, stack, catOf, PAIRS } from './fonts.js';
import { styleOf } from './style.js';

// ---------- colour ----------
export function normHex(h) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim());
  if (!m) return null;
  let x = m[1];
  if (x.length === 3) x = x.split('').map((c) => c + c).join('');
  return '#' + x.toUpperCase();
}
export function hexToRgb(h) {
  const n = normHex(h);
  if (!n) return [0, 0, 0];
  const v = parseInt(n.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export const rgbToHex = (r, g, b) => '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
export function cssColor(s) {
  // any CSS colour -> #RRGGBB (via the browser), or null
  if (!s) return null;
  const hx = normHex(s);
  if (hx) return hx;
  const c = newCanvas(1, 1).getContext('2d');
  c.fillStyle = '#010203';
  c.fillStyle = s;
  const v = c.fillStyle;
  if (v === '#010203' && !/#010203/i.test(s)) return null;
  if (v.startsWith('#')) return normHex(v);
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(v);
  if (!m || (m[4] !== undefined && +m[4] < 0.5)) return null;
  return rgbToHex(+m[1], +m[2], +m[3]);
}
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export function lum(hex) { const [r, g, b] = hexToRgb(hex); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); }
export function contrast(a, b) { const A = lum(a), B = lum(b); return (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05); }
export function mix(a, b, t) { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t); }
export const tint = (h, t) => mix(h, '#FFFFFF', t);
export const shade = (h, t) => mix(h, '#000000', t);
export function rgba(hex, a) { const [r, g, b] = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; }
export function oklab(hex) {
  const [r, g, b] = hexToRgb(hex).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function dist(a, b) { const A = oklab(a), B = oklab(b); return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) * 100; }
export function chroma(hex) { const [, a, b] = oklab(hex); return Math.hypot(a, b); }
// A plain RGB -> CMYK conversion, for reference only: print colours are confirmed on a printed proof.
export function cmyk(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return [0, 0, 0, 100];
  return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k].map((v) => Math.round(v * 100));
}
export const onColor = (bg, ink = '#1B1D22') => (contrast(bg, '#FFFFFF') >= contrast(bg, ink) ? '#FFFFFF' : ink);

// The main colours of a picture: [{ hex, share }], biggest first (transparent pixels ignored).
export function paletteOf(src, k = 8) {
  const w = Math.min(160, src.width), h = Math.max(1, Math.round((src.height / src.width) * w));
  const c = newCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, buckets = new Map();
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 160) continue;
    const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    const b = buckets.get(key) || { r: 0, g: 0, b: 0, n: 0 };
    b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2]; b.n++;
    buckets.set(key, b); n++;
  }
  const out = [];
  [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 80).forEach((b) => {
    const hex = rgbToHex(b.r / b.n, b.g / b.n, b.b / b.n);
    const near = out.find((o) => dist(o.hex, hex) < 9);
    if (near) near.n += b.n; else out.push({ hex, n: b.n });
  });
  return out.sort((a, b) => b.n - a.n).slice(0, k).map((o) => ({ hex: o.hex, share: n ? o.n / n : 0 }));
}

// Pick roles from candidate colours [{ hex, weight, from }]: primary, secondary, accent, ink, paper.
export function assignRoles(cands) {
  const uniq = [];
  cands.filter((c) => normHex(c.hex)).forEach((c) => {
    const hex = normHex(c.hex), u = uniq.find((x) => dist(x.hex, hex) < 7);
    if (u) u.weight += c.weight || 1; else uniq.push({ hex, weight: c.weight || 1, from: c.from || '' });
  });
  uniq.sort((a, b) => b.weight - a.weight);
  const colourful = uniq.filter((c) => chroma(c.hex) > 0.045 && lum(c.hex) > 0.012 && lum(c.hex) < 0.9);
  const darks = uniq.filter((c) => lum(c.hex) < 0.05 && chroma(c.hex) < 0.06);
  const lights = uniq.filter((c) => lum(c.hex) > 0.82 && chroma(c.hex) < 0.05);
  const out = [];
  const add = (c, role) => { if (c && !out.some((o) => o.hex === c.hex)) out.push({ hex: c.hex, role, from: c.from }); };
  // the lead colour usually carries white text: very light colours (yellows, pastels) are better as secondary or accent
  const usable = (c) => c.weight * (lum(c.hex) > 0.6 ? 0.4 : lum(c.hex) > 0.45 ? 0.75 : 1);
  const primary = [...colourful].sort((a, b) => usable(b) - usable(a))[0] || uniq.find((c) => lum(c.hex) > 0.03 && lum(c.hex) < 0.6) || null;
  add(primary, 'primary');
  const secondary = colourful.find((c) => !primary || dist(c.hex, primary.hex) > 16);
  add(secondary, 'secondary');
  const accent = colourful.filter((c) => c !== secondary).sort((a, b) => chroma(b.hex) - chroma(a.hex))
    .find((c) => (!primary || dist(c.hex, primary.hex) > 16) && (!secondary || dist(c.hex, secondary.hex) > 16));
  add(accent, 'accent');
  add(darks[0], 'ink');
  add(lights[0], 'paper');
  return out;
}

// The palette every drawing uses, with sensible stand-ins for missing roles.
export function palOf(brief) {
  const cs = (brief && brief.colors) || [];
  const role = (r) => { const c = cs.find((x) => x.role === r && normHex(x.hex)); return c ? normHex(c.hex) : null; };
  const ink = role('ink') || '#1B1D22';
  const paper = role('paper') || '#FFFFFF';
  const primary = role('primary') || (cs[0] && normHex(cs[0].hex)) || '#7A6230';
  const secondary = role('secondary') || mix(primary, ink, 0.45);
  const accent = role('accent') || (chroma(secondary) > 0.05 ? secondary : tint(primary, 0.45));
  return {
    primary, secondary, accent, ink, paper,
    onPrimary: onColor(primary, ink), onSecondary: onColor(secondary, ink), onAccent: onColor(accent, ink),
    muted: mix(ink, paper, 0.42), line: mix(ink, paper, 0.84), soft: tint(primary, 0.9), wash: mix(paper, primary, 0.06),
  };
}

// ---------- logo clean-up ----------
// Removes a flat background (connected to the edges; letter holes too when asked), trims and returns a canvas.
export function cleanLogo(img, { holes = false, tolerance = 10 } = {}) {
  let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const s = Math.min(1, 1800 / Math.max(w, h)) * (Math.max(w, h) < 500 ? 2 : 1);
  w = Math.round(w * s); h = Math.round(h * s);
  const c = newCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  const id = x.getImageData(0, 0, w, h), d = id.data;
  const border = [];
  for (let i = 0; i < w; i++) border.push(i, (h - 1) * w + i);
  for (let j = 0; j < h; j++) border.push(j * w, j * w + w - 1);
  const clear = border.filter((p) => d[p * 4 + 3] < 24).length / border.length;
  let removed = false;
  if (clear < 0.6) {
    // most common edge colour
    const tally = new Map();
    border.forEach((p) => { const k = ((d[p * 4] >> 4) << 8) | ((d[p * 4 + 1] >> 4) << 4) | (d[p * 4 + 2] >> 4); tally.set(k, (tally.get(k) || 0) + 1); });
    const [topKey, topN] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topN / border.length > 0.55) {
      let r = 0, g = 0, b = 0, n = 0;
      border.forEach((p) => { const k = ((d[p * 4] >> 4) << 8) | ((d[p * 4 + 1] >> 4) << 4) | (d[p * 4 + 2] >> 4); if (k === topKey) { r += d[p * 4]; g += d[p * 4 + 1]; b += d[p * 4 + 2]; n++; } });
      r /= n; g /= n; b /= n;
      const far = (p) => Math.hypot(d[p * 4] - r, d[p * 4 + 1] - g, d[p * 4 + 2] - b) / 4.41; // 0..100
      const seen = new Uint8Array(w * h), stack = [];
      const visit = (p) => { if (!seen[p] && far(p) < tolerance * 1.9) { seen[p] = 1; stack.push(p); } };
      if (holes) { for (let p = 0; p < w * h; p++) if (far(p) < tolerance * 1.9) seen[p] = 1; } else {
        border.forEach(visit);
        while (stack.length) {
          const p = stack.pop(), px = p % w;
          if (px > 0) visit(p - 1); if (px < w - 1) visit(p + 1);
          if (p >= w) visit(p - w); if (p < w * (h - 1)) visit(p + w);
        }
        // 19 Dec (client: "black marks"): the background left inside letters (a, b, o...). On a dark background every
        // enclosed patch of it goes; on a light one only small patches (letter holes), so a white panel in a badge stays.
        const dark = (r + g + b) / 3 < 90, small = w * h * 0.015;
        const inner = new Uint8Array(w * h);
        for (let p0 = 0; p0 < w * h; p0++) {
          if (seen[p0] || inner[p0] || far(p0) >= tolerance * 1.9) continue;
          const comp = [p0]; inner[p0] = 1;
          for (let k = 0; k < comp.length; k++) {
            const p = comp[k], px = p % w;
            for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < w * (h - 1) ? p + w : -1]) {
              if (q >= 0 && !seen[q] && !inner[q] && far(q) < tolerance * 1.9) { inner[q] = 1; comp.push(q); }
            }
          }
          if (dark || comp.length < small) comp.forEach((p) => { seen[p] = 1; });
        }
      }
      for (let p = 0; p < w * h; p++) {
        if (!seen[p]) continue;
        const f = far(p);
        const a = f < tolerance ? 0 : clamp((f - tolerance) / (tolerance * 0.9), 0, 1);
        d[p * 4 + 3] = Math.round(d[p * 4 + 3] * a);
        if (a > 0 && a < 1) { // un-blend the old background from soft edges
          for (let k = 0; k < 3; k++) d[p * 4 + k] = clamp((d[p * 4 + k] - [r, g, b][k] * (1 - a)) / a, 0, 255);
        }
      }
      removed = true;
      x.putImageData(id, 0, 0);
    }
  }
  return { canvas: trim(c, 0.03), removed };
}
// Crop to the visible pixels, with a little padding.
export function trim(c, pad = 0.02) {
  const x = c.getContext('2d', { willReadFrequently: true }), { width: w, height: h } = c;
  const d = x.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) if (d[(y * w + i) * 4 + 3] > 10) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return c;
  const p = Math.round(Math.max(x1 - x0, y1 - y0) * pad);
  x0 = Math.max(0, x0 - p); y0 = Math.max(0, y0 - p); x1 = Math.min(w - 1, x1 + p); y1 = Math.min(h - 1, y1 + p);
  const o = newCanvas(x1 - x0 + 1, y1 - y0 + 1);
  o.getContext('2d').drawImage(c, -x0, -y0);
  return o;
}
// The logo's parts (19 Dec, client: logo pack "black marks", icon not the real mark):
//  - light-on-dark logos (white lettering made for a dark background) get a version for light backgrounds: the white
//    lettering turns ink, coloured parts (and white details inside them, like calligraphy in a badge) stay;
//  - a one-colour mask with the white details inside coloured shapes knocked out (so a badge keeps its drawing);
//  - the mark: a roughly square symbol beside the lettering, for icons and profile pictures.
export function logoParts(src, ink = '#071B31') {
  const w = src.width, h = src.height, N = w * h;
  const x = src.getContext('2d', { willReadFrequently: true });
  const d = x.getImageData(0, 0, w, h).data;
  const op = (p) => d[p * 4 + 3] > 40;
  const neutral = new Uint8Array(N);
  for (let p = 0; p < N; p++) {
    if (!op(p)) continue;
    const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) < 42 && (r + g + b) / 3 > 90) neutral[p] = 1;
  }
  // near the outside: within 3 px of a see-through pixel (so a thin outline around white letters still counts as outside)
  const R = 3, nc0 = new Uint8Array(N), nearClear = new Uint8Array(N);
  for (let y = 0; y < h; y++) { let last = -99; for (let i = 0; i < w; i++) { if (!op(y * w + i)) last = i; if (i - last <= R) nc0[y * w + i] = 1; }
    last = 1e9; for (let i = w - 1; i >= 0; i--) { if (!op(y * w + i)) last = i; if (last - i <= R) nc0[y * w + i] = 1; } }
  for (let i = 0; i < w; i++) { let last = -99; for (let y = 0; y < h; y++) { if (nc0[y * w + i]) last = y; if (y - last <= R) nearClear[y * w + i] = 1; }
    last = 1e9; for (let y = h - 1; y >= 0; y--) { if (nc0[y * w + i]) last = y; if (last - y <= R) nearClear[y * w + i] = 1; } }
  const comp = new Int32Array(N).fill(-1), outer = [];
  let opN = 0, lightOuter = 0;
  for (let p = 0; p < N; p++) if (op(p)) opN++;
  for (let p0 = 0, id = 0; p0 < N; p0++) {
    if (!neutral[p0] || comp[p0] >= 0) continue;
    const list = [p0]; comp[p0] = id;
    let clear = 0, coloured = 0, lumSum = 0;
    for (let k = 0; k < list.length; k++) {
      const p = list[k], px = p % w;
      lumSum += d[p * 4] + d[p * 4 + 1] + d[p * 4 + 2];
      for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < N - w ? p + w : -1]) {
        if (q < 0) { clear++; continue; }
        if (neutral[q]) { if (comp[q] < 0) { comp[q] = id; list.push(q); } }
        else if (op(q) && !nearClear[q]) coloured++; else clear++;
      }
    }
    const isOuter = clear / Math.max(1, clear + coloured) > 0.35;
    outer[id] = isOuter;
    if (isOuter && lumSum / list.length / 3 > 170) lightOuter += list.length;
    id++;
  }
  // the mark: connected opaque shapes (on a small copy, joined across 2 px gaps), a near-square one that is big
  const S = Math.min(1, 320 / Math.max(w, h)), sw = Math.max(1, Math.round(w * S)), sh = Math.max(1, Math.round(h * S));
  const sm = newCanvas(sw, sh), sx = sm.getContext('2d', { willReadFrequently: true });
  sx.drawImage(src, 0, 0, sw, sh);
  const sd = sx.getImageData(0, 0, sw, sh).data, on = new Uint8Array(sw * sh);
  for (let p = 0; p < sw * sh; p++) if (sd[p * 4 + 3] > 60) on[p] = 1;
  const lab = new Int32Array(sw * sh).fill(-1), boxes = [];
  for (let p0 = 0; p0 < sw * sh; p0++) {
    if (!on[p0] || lab[p0] >= 0) continue;
    const list = [p0], id = boxes.length; lab[p0] = id;
    let x0 = sw, y0 = sh, x1 = 0, y1 = 0;
    for (let k = 0; k < list.length; k++) {
      const p = list[k], px = p % sw, py = (p - px) / sw;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const qx = px + dx, qy = py + dy; if (qx < 0 || qy < 0 || qx >= sw || qy >= sh) continue;
        const q = qy * sw + qx; if (on[q] && lab[q] < 0) { lab[q] = id; list.push(q); }
      }
    }
    boxes.push({ x0, y0, x1, y1, n: list.length });
  }
  let mark = null;
  if (w / h > 1.5 && boxes.length > 1) {
    const cand = boxes.map((b) => ({ ...b, bw: b.x1 - b.x0 + 1, bh: b.y1 - b.y0 + 1 }))
      .filter((b) => b.bw / b.bh > 0.72 && b.bw / b.bh < 1.4 && b.bw * b.bh > sw * sh * 0.08 && b.n / (b.bw * b.bh) > 0.4 && b.bh > sh * 0.55)
      .sort((a, b) => b.n - a.n)[0];
    if (cand) mark = { x: cand.x0 / S, y: cand.y0 / S, w: cand.bw / S, h: cand.bh / S };
  }
  const darkLogo = opN > 0 && lightOuter / opN > 0.25;
  const color = newCanvas(w, h), mask = newCanvas(w, h);
  const cx = color.getContext('2d'), mx = mask.getContext('2d');
  const cd = new ImageData(new Uint8ClampedArray(d), w, h), md = new ImageData(new Uint8ClampedArray(d), w, h);
  const [ir, ig, ib] = hexToRgb(ink);
  // the mark is kept exactly as drawn (its rim can join its inner drawing to the outside); in one-colour versions every
  // light detail inside it is a hole
  const inMark = (p) => { if (!mark) return false; const px = p % w, py = (p - px) / w; return px >= mark.x && px <= mark.x + mark.w && py >= mark.y && py <= mark.y + mark.h; };
  for (let p = 0; p < N; p++) {
    const c = comp[p], mk = inMark(p);
    if (c >= 0 && (!outer[c] || mk)) md.data[p * 4 + 3] = mk && outer[c] && nearClear[p] ? md.data[p * 4 + 3] : 0;
    if (mk) continue;   // white detail inside a coloured shape: a hole in one-colour versions
    if (darkLogo && c >= 0 && outer[c]) { cd.data[p * 4] = ir; cd.data[p * 4 + 1] = ig; cd.data[p * 4 + 2] = ib; }
  }
  if (darkLogo) { // the soft dark edge around white letters: ink too, so no grey halo on paper
    for (let p = 0; p < N; p++) {
      if (!op(p) || neutral[p] || inMark(p)) continue;
      const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) < 42) { cd.data[p * 4] = ir; cd.data[p * 4 + 1] = ig; cd.data[p * 4 + 2] = ib; }
    }
  }
  cx.putImageData(cd, 0, 0); mx.putImageData(md, 0, 0);
  return { darkLogo, color, mask, mark };
}
// a square crop of a canvas region, with padding
export function squareOf(src, r, pad = 0.06) {
  const side = Math.max(r.w, r.h) * (1 + pad * 2), c = newCanvas(Math.round(side), Math.round(side));
  c.getContext('2d').drawImage(src, r.x, r.y, r.w, r.h, (side - r.w) / 2, (side - r.h) / 2, r.w, r.h);
  return c;
}
// Same shape, one colour (white, black or the brand colour versions).
export function recolor(src, hex) {
  const c = newCanvas(src.width, src.height), x = c.getContext('2d');
  x.drawImage(src, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = hex;
  x.fillRect(0, 0, c.width, c.height);
  return c;
}
// A real photo, not a logo, icon or flat graphic: no single colour covers much of it, and it is not a strip.
export function looksLikePhoto(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  if (!w || !h || w / h > 3 || h / w > 3) return false;
  const c = newCanvas(48, 48), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0, 48, 48);
  let d;
  try { d = x.getImageData(0, 0, 48, 48).data; } catch (e) { return true; }
  const bins = new Map(); let n = 0, clear = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) { clear++; continue; }
    const k = (d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4);
    bins.set(k, (bins.get(k) || 0) + 1); n++;
  }
  if (clear > d.length / 4 * 0.1 || !n) return false; // see-through parts: a logo or icon
  const top = Math.max(...bins.values()) / n;
  return top < 0.3 && bins.size > 40;
}
export function toSize(src, w, h) { const c = newCanvas(w, h); c.getContext('2d').drawImage(src, 0, 0, w, h); return c; }

// ---------- logo concepts (for brands with no logo yet) ----------
export const CONCEPTS = [
  { style: 1, name: 'Wordmark' }, { style: 2, name: 'Spaced capitals' }, { style: 3, name: 'Circle monogram' },
  { style: 4, name: 'Stacked badge' }, { style: 5, name: 'Accent dot' }, { style: 6, name: 'Split block' },
];
function txt(font, text, x, y, size, tracking, fill) {
  const o = outline(font, text, x, y, size, tracking);
  return { t: 'path', d: o.d, fill, o, box: pathBox(font, text, x, y, size, tracking) };
}
function pathBox(font, text, x, y, size, tracking) {
  const scale = size / font.unitsPerEm, glyphs = font.stringToGlyphs(String(text));
  let cx = 0, x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  glyphs.forEach((g, i) => {
    const b = g.getPath(x + cx, y, size).getBoundingBox();
    if (b.x2 > b.x1) { x1 = Math.min(x1, b.x1); y1 = Math.min(y1, b.y1); x2 = Math.max(x2, b.x2); y2 = Math.max(y2, b.y2); }
    cx += g.advanceWidth * scale + (i < glyphs.length - 1 ? tracking * size + font.getKerningValue(g, glyphs[i + 1]) * scale : 0);
  });
  if (!Number.isFinite(x1)) return { x1: x, y1: y - size * 0.7, x2: x + 1, y2: y };
  return { x1, y1, x2, y2 };
}
// move a text item so its visible box is centred on (cx, cy)
function centreOn(font, text, size, tracking, fill, cx, cy) {
  const b = pathBox(font, text, 0, 0, size, tracking);
  return txt(font, text, cx - (b.x1 + b.x2) / 2, cy - (b.y1 + b.y2) / 2, size, tracking, fill);
}
export async function conceptModel(spec, brief) {
  const hf = spec.font || (brief.fonts && brief.fonts.heading) || 'Manrope';
  const bf = (brief.fonts && brief.fonts.body) || 'Inter';
  const [H, Hm, B] = await Promise.all([otFont(hf, 700), otFont(hf, 600), otFont(bf, 500)]);
  if (!H) throw new Error(`The font "${hf}" could not be loaded`);
  const name = String(brief.name || 'Brand').trim();
  const ini = initials(name);
  const sub = String(brief.industry || '').trim().slice(0, 32);
  const items = [];
  const long = name.length > 16 ? 16 / name.length : 1;
  switch (spec.style) {
    case 2: {
      const t = txt(Hm || H, name.toUpperCase(), 0, 0, 80 * long, 0.2, 'primary'); items.push(t);
      const w = t.box.x2 - t.box.x1;
      items.push({ t: 'rect', x: t.box.x1, y: 26, w, h: 4, fill: 'accent' });
      if (sub && B) { const s = centreOn(B, sub.toUpperCase(), 22, 0.32, 'ink', t.box.x1 + w / 2, 60); items.push(s); }
      break;
    }
    case 3: {
      items.push({ t: 'circle', cx: 70, cy: -36, r: 70, fill: 'primary' });
      items.push(centreOn(H, ini, ini.length > 1 ? 60 : 78, -0.02, 'knock', 70, -36));
      items.push(txt(H, name, 175, -36 + 26 * long, 74 * long, -0.01, 'ink'));
      break;
    }
    case 4: {
      const t = txt(H, name, 0, 0, 62 * long, -0.01, 'ink');
      const w = t.box.x2 - t.box.x1, cx = t.box.x1 + w / 2;
      items.push({ t: 'rrect', x: cx - 75, y: -250, w: 150, h: 150, r: 30, fill: 'primary' });
      items.push(centreOn(H, ini.slice(0, ini.length > 1 ? 2 : 1), ini.length > 1 ? 72 : 96, -0.02, 'knock', cx, -175));
      items.push(t);
      break;
    }
    case 5: {
      const t = txt(H, name.toLowerCase(), 0, 0, 100 * long, -0.03, 'primary'); items.push(t);
      items.push({ t: 'circle', cx: t.box.x2 + 18 * long, cy: -10 * long, r: 11 * long, fill: 'accent' });
      break;
    }
    case 6: {
      items.push({ t: 'rect', x: 0, y: -130, w: 108, h: 150, fill: 'primary' });
      items.push({ t: 'rect', x: 114, y: -130, w: 22, h: 150, fill: 'accent' });
      items.push(centreOn(H, ini[0], 104, 0, 'knock', 54, -55));
      items.push(txt(H, name, 165, -48, 64 * long, -0.01, 'ink'));
      if (sub && B) items.push(txt(B, sub, 167, 0, 26, 0.02, 'ink'));
      break;
    }
    default: items.push(txt(H, name, 0, 0, 100 * long, -0.015, 'primary'));
  }
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  items.forEach((it) => {
    const b = it.t === 'path' ? it.box : it.t === 'circle' ? { x1: it.cx - it.r, y1: it.cy - it.r, x2: it.cx + it.r, y2: it.cy + it.r } : { x1: it.x, y1: it.y, x2: it.x + it.w, y2: it.y + it.h };
    x1 = Math.min(x1, b.x1); y1 = Math.min(y1, b.y1); x2 = Math.max(x2, b.x2); y2 = Math.max(y2, b.y2);
  });
  const pad = (y2 - y1) * 0.06;
  return { spec: { ...spec, font: hf }, items, box: { x: x1 - pad, y: y1 - pad, w: x2 - x1 + 2 * pad, h: y2 - y1 + 2 * pad } };
}
// fill for each colour key in each version of the logo; 'knock' = cut out (or white in the colour version)
function fillFor(key, mode, P) {
  if (mode === 'color') return key === 'knock' ? P.onPrimary : key === 'ink' ? P.ink : key === 'accent' ? P.accent : P.primary;
  return mode === 'white' ? '#FFFFFF' : mode === 'black' ? P.ink : P.primary;
}
export function drawModel(model, mode, P, width = 1600) {
  const k = width / model.box.w;
  const c = newCanvas(width, model.box.h * k), x = c.getContext('2d');
  x.setTransform(k, 0, 0, k, -model.box.x * k, -model.box.y * k);
  const shape = (it) => {
    if (it.t === 'path') { x.fill(new Path2D(it.d)); return; }
    x.beginPath();
    if (it.t === 'circle') x.arc(it.cx, it.cy, it.r, 0, Math.PI * 2);
    else if (it.t === 'rrect') x.roundRect(it.x, it.y, it.w, it.h, it.r);
    else x.rect(it.x, it.y, it.w, it.h);
    x.fill();
  };
  model.items.forEach((it) => {
    if (it.fill === 'knock' && mode !== 'color') { x.globalCompositeOperation = 'destination-out'; x.fillStyle = '#000'; shape(it); x.globalCompositeOperation = 'source-over'; return; }
    x.fillStyle = fillFor(it.fill, mode, P);
    shape(it);
  });
  return c;
}
export function modelSVG(model, mode, P) {
  const { x, y, w, h } = model.box;
  const el = (it, fill) => it.t === 'path' ? `<path d="${it.d}" fill="${fill}"/>`
    : it.t === 'circle' ? `<circle cx="${it.cx}" cy="${it.cy}" r="${it.r}" fill="${fill}"/>`
      : `<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"${it.r ? ` rx="${it.r}"` : ''} fill="${fill}"/>`;
  const knocks = model.items.filter((it) => it.fill === 'knock');
  let body;
  if (mode === 'color' || !knocks.length) body = model.items.map((it) => el(it, fillFor(it.fill, mode, P))).join('');
  else {
    body = `<defs><mask id="k" maskUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff"/>${knocks.map((it) => el(it, '#000')).join('')}</mask></defs>`
      + `<g mask="url(#k)">${model.items.filter((it) => it.fill !== 'knock').map((it) => el(it, fillFor(it.fill, mode, P))).join('')}</g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}" width="${Math.round(w)}" height="${Math.round(h)}">${body}</svg>`;
}
// A square icon: the brand's initials on its colour.
export async function monogram(brief, P, shape = 'rrect', size = 1024) {
  const hf = (brief.fonts && brief.fonts.heading) || 'Manrope';
  const H = await otFont(hf, 700);
  const ini = initials(brief.name);
  const items = [shape === 'circle' ? { t: 'circle', cx: 50, cy: 50, r: 50, fill: 'primary' } : { t: 'rrect', x: 0, y: 0, w: 100, h: 100, r: 22, fill: 'primary' }];
  if (H) items.push(centreOn(H, ini, ini.length > 1 ? 44 : 58, -0.02, 'knock', 50, 50));
  const model = { items, box: { x: 0, y: 0, w: 100, h: 100 } };
  if (!H) { // no font: draw with the system font
    const c = drawModel(model, 'color', P, size), x = c.getContext('2d');
    x.fillStyle = P.onPrimary; x.font = `700 ${size * 0.42}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(ini, size / 2, size / 2 + size * 0.02);
    return { model: null, color: c, white: recolor(c, '#FFFFFF') };
  }
  return { model, color: drawModel(model, 'color', P, size), white: drawModel(model, 'white', P, size) };
}

// ---------- the brand, ready to draw ----------
let cache = { key: '', B: null };
export function personality(brief) {
  const t = `${brief.industry || ''} ${(brief.tone || []).join(' ')} ${brief.summary || ''}`.toLowerCase();
  if (/luxur|jewel|fashion|couture|premium|perfume|elegan/.test(t)) return 'luxury';
  if (/tech|software|ai\b|app|digital|data|saas|fintech/.test(t)) return 'modern';
  if (/kid|play|food|cafe|bakery|fun|friendly|pet/.test(t)) return 'friendly';
  if (/law|legal|account|finance|bank|insur|consult/.test(t)) return 'classic';
  if (/sport|fitness|gym|bold|energy|street/.test(t)) return 'bold';
  if (/clinic|health|care|wellness|spa|beauty|medical/.test(t)) return 'clean';
  if (/magazine|media|publish|editor|studio|art/.test(t)) return 'editorial';
  return 'warm';
}
export function fontsOf(brief) {
  const p = PAIRS[personality(brief)] || PAIRS.clean;
  return { heading: (brief.fonts && brief.fonts.heading) || p[0], body: (brief.fonts && brief.fonts.body) || p[1] };
}
export async function brandContext(project) {
  const brief = project.brief || {};
  const key = JSON.stringify([brief.name, brief.industry, brief.colors, brief.fonts, brief.logo, brief.photos, brief.tagline, brief.style, brief.look, brief.device]);
  if (cache.key === key && cache.B) { cache.B.brief = brief; cache.B.project = project; return cache.B; }
  const P = palOf(brief);
  const fonts = fontsOf(brief);
  await ensureFonts([[fonts.heading, 700], [fonts.heading, 600], [fonts.heading, 400], [fonts.body, 400], [fonts.body, 600], [fonts.body, 700]]);
  const F = { h: stack(fonts.heading, catOf(fonts.heading)), b: stack(fonts.body, catOf(fonts.body)), hName: fonts.heading, bName: fonts.body };
  const logo = await buildLogo(brief, P);
  const photos = [];
  for (const p of brief.photos || []) {
    if (p.use === false) continue;
    const im = await assetImage(p.asset);
    if (im) photos.push(Object.assign(im, { _credit: p.credit || '', _asset: p.asset, _about: p.about || '', focus: p.focus || focusOf(im) }));
  }
  // the brand's Look & feel rules (style.js); a pattern chosen in the rules wins over the older identity-step choice
  const S = styleOf(brief);
  const device = brief.style && brief.style.motif ? S.motif : brief.device || S.motif || deviceFor(brief);
  const B = { project, brief, P, F, logo, photos, name: brief.name || 'Your brand', S, device };
  cache = { key, B };
  return B;
}
export function dropBrandCache() { cache = { key: '', B: null }; }
async function buildLogo(brief, P) {
  const L = brief.logo || {};
  let color = null, model = null, kind = 'none';
  if (L.kind === 'image' && L.asset) {
    // 19 Dec: logos cut out before the letter-hole fix are cut out again from the original picture
    const orig = L.original && !L.vector && L.removed ? await assetImage(L.original) : null;
    const im = orig ? null : await assetImage(L.asset);
    if (orig) { color = cleanLogo(orig, { holes: !!L.holes }).canvas; kind = 'image'; }
    else if (im) { color = newCanvas(im.naturalWidth, im.naturalHeight); color.getContext('2d').drawImage(im, 0, 0); kind = 'image'; }
  }
  if (!color && L.kind === 'concept' && L.spec) {
    try { model = await conceptModel(L.spec, brief); color = drawModel(model, 'color', P); kind = 'concept'; } catch (e) { model = null; }
  }
  if (!color) {
    try { model = await conceptModel({ style: 1 }, brief); color = drawModel(model, 'color', P); kind = 'placeholder'; } catch (e) {
      color = newCanvas(1200, 300); const x = color.getContext('2d');
      x.fillStyle = P.primary; x.font = '700 200px system-ui, sans-serif'; x.textBaseline = 'middle'; x.fillText(brief.name || 'Brand', 10, 150);
      color = trim(color); kind = 'placeholder';
    }
  }
  let dark = null, mask = color, markBox = null;
  if (!model) {
    const parts = logoParts(color, P.ink);
    if (parts.darkLogo) dark = color;   // white lettering as drawn: for dark backgrounds and photos
    color = parts.color; mask = parts.mask; markBox = parts.mark;
  }
  const main = paletteOf(color, 3)[0];
  const white = model ? drawModel(model, 'white', P) : recolor(mask, '#FFFFFF');
  const black = model ? drawModel(model, 'black', P) : recolor(mask, P.ink);
  const mono = model ? drawModel(model, 'mono', P) : recolor(mask, P.primary);
  let icon = null;
  if (L.icon) { const im = await assetImage(L.icon); if (im) { icon = { color: toSize(im, im.naturalWidth, im.naturalHeight) }; icon.white = recolor(icon.color, '#FFFFFF'); } }
  const aspect = color.width / color.height;
  if (!icon && kind === 'image' && aspect > 0.78 && aspect < 1.28) icon = { color, white };
  if (!icon && markBox) icon = { color: squareOf(color, markBox), white: squareOf(white, markBox), mark: true };
  if (!icon) icon = await monogram(brief, P, L.kind === 'concept' && L.spec && L.spec.style === 3 ? 'circle' : 'rrect');
  return { kind, model, color, dark, white, black, mono, icon, main: main ? main.hex : P.primary, aspect };
}
// the logo version that reads on a background colour
export function logoOn(B, bg, prefer = 'color') {
  const L = B.logo;
  if (prefer === 'color' && L.dark && contrast('#FFFFFF', bg) >= 3) return L.dark;   // a white-lettering logo, as drawn
  if (prefer === 'color' && contrast(L.main, bg) >= 2.4) return L.color;
  if (prefer === 'mono' && contrast(B.P.primary, bg) >= 2.4) return L.mono;
  return contrast('#FFFFFF', bg) >= contrast(B.P.ink, bg) ? L.white : L.black;
}

// ---------- drawing ----------
export function font(ctx, fam, size, weight = 400, style = 'normal') { ctx.font = `${style} ${weight} ${size}px ${fam}`; }
export function track(ctx, em) { if ('letterSpacing' in ctx) ctx.letterSpacing = `${em}em`; }
export function wrap(ctx, text, maxW) {
  const out = [];
  String(text || '').split(/\n/).forEach((para) => {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    words.forEach((w) => {
      const t = line ? `${line} ${w}` : w;
      if (ctx.measureText(t).width <= maxW || !line) {
        if (!line && ctx.measureText(w).width > maxW) { // one very long word: break it
          let part = '';
          for (const ch of w) { if (ctx.measureText(part + ch).width > maxW && part) { out.push(part); part = ch; } else part += ch; }
          line = part;
        } else line = t;
      } else { out.push(line); line = w; }
    });
    out.push(line);
  });
  return out.filter((l, i, a) => l || (i > 0 && i < a.length - 1));
}
// Text in a box. Returns { h, lines }. o: { fam, size, weight, color, maxW, lh, align, maxLines, tracking, style }
export function text(ctx, str, x, y, o) {
  const size = o.size, lh = (o.lh || 1.25) * size;
  font(ctx, o.fam, size, o.weight || 400, o.style || 'normal');
  track(ctx, o.tracking || 0);
  let lines = o.maxW ? wrap(ctx, str, o.maxW) : String(str || '').split('\n');
  if (o.maxLines && lines.length > o.maxLines) {
    lines = lines.slice(0, o.maxLines);
    let last = lines[lines.length - 1];
    while (last && o.maxW && ctx.measureText(last + '…').width > o.maxW) last = last.slice(0, -1);
    lines[lines.length - 1] = last.replace(/[\s,.;:]+$/, '') + '…';
  }
  ctx.fillStyle = o.color || '#000';
  ctx.textAlign = o.align || 'left';
  ctx.textBaseline = 'alphabetic';
  const asc = size * 0.8;
  lines.forEach((l, i) => ctx.fillText(l, x, y + asc + i * lh));
  track(ctx, 0);
  return { h: lines.length ? (lines.length - 1) * lh + size * 1.05 : 0, lines };
}
// the biggest size (between min and max) at which the text fits the box
export function fit(ctx, str, o) {
  let size = o.max;
  const lhK = o.lh || 1.2;
  while (size > o.min) {
    font(ctx, o.fam, size, o.weight || 400, o.style || 'normal');
    track(ctx, o.tracking || 0);
    const lines = wrap(ctx, str, o.maxW);
    // 19 Dec (client: "Independenc / e"): a size at which a word has to be split is too big
    const tooWide = lines.some((l) => ctx.measureText(l).width > o.maxW + 0.5) || String(str || '').split(/\s+/).some((wd) => ctx.measureText(wd).width > o.maxW + 0.5);
    if (!tooWide && lines.length <= (o.maxLines || 99) && (lines.length - 1) * lhK * size + size <= o.maxH) break;
    size *= 0.94;
  }
  track(ctx, 0);
  return Math.max(o.min, size);
}
// Fill a box with a picture. The crop keeps the picture's subject in frame (19 Dec, client: "photos not cropped right"):
// img.focus (from the AI photo check, or focusOf) is placed as near the box centre as the picture allows.
export function cover(ctx, img, x, y, w, h, zoom = 1, fx, fy) {
  if (!img) return;
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.max(w / iw, h / ih) * zoom, dw = iw * s, dh = ih * s;
  // img.focus must be our {x, y}: on a plain <img> it is the element's built-in focus() method (21 Dec fix: key frames drew black)
  const f = fx == null && fy == null ? ((img.focus && typeof img.focus === 'object' ? img.focus : null) || (img instanceof HTMLImageElement || img instanceof HTMLCanvasElement ? focusOf(img) : null)) : null;
  const ox = fx != null ? (w - dw) * fx : f ? clamp(w / 2 - f.x * dw, w - dw, 0) : (w - dw) / 2;
  const oy = fy != null ? (h - dh) * fy : f ? clamp(h / 2 - f.y * dh, h - dh, 0) : (h - dh) / 2;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.drawImage(img, x + ox, y + oy, dw, dh);
  ctx.restore();
}
// Where a picture's subject probably is, without AI: the centre of its detail (edges and colour), pulled a little to the
// middle. Cached per picture.
const focusCache = new WeakMap();
export function focusOf(img) {
  if (!img) return { x: 0.5, y: 0.5 };
  if (focusCache.has(img)) return focusCache.get(img);
  let out = { x: 0.5, y: 0.5 };
  try {
    const n = 48, c = newCanvas(n, n), x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(img, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data, e = new Float32Array(n * n);
    const L = (i) => d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
      const p = j * n + i, gx = L(p + 1) - L(p - 1), gy = L(p + n) - L(p - n);
      const sat = Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]) - Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
      e[p] = Math.hypot(gx, gy) + sat * 0.35;
    }
    const sorted = Array.from(e).sort((a, b) => b - a), cut = sorted[Math.floor(n * n * 0.18)] || 0;
    let sx = 0, sy = 0, sw = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const v = e[j * n + i]; if (v > cut) { sx += (i + 0.5) * v; sy += (j + 0.5) * v; sw += v; } }
    if (sw > 0) out = { x: 0.5 + (sx / sw / n - 0.5) * 0.85, y: 0.5 + (sy / sw / n - 0.5) * 0.85 };
  } catch (err) { /* a picture from another site without permission: centre */ }
  focusCache.set(img, out);
  return out;
}
export function contain(ctx, img, x, y, w, h, ax = 0.5, ay = 0.5) {
  if (!img) return { x, y, w: 0, h: 0 };
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.min(w / iw, h / ih), dw = iw * s, dh = ih * s;
  const r = { x: x + (w - dw) * ax, y: y + (h - dh) * ay, w: dw, h: dh };
  ctx.drawImage(img, r.x, r.y, r.w, r.h);
  return r;
}
export function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

// The brand's graphic device: one shape language used across every item.
export const DEVICES = ['arcs', 'dots', 'bands', 'blocks', 'waves', 'rings', 'lines', 'grid', 'diagonal', 'corners'];
export function deviceFor(brief) {
  const p = personality(brief);
  return { luxury: 'rings', modern: 'blocks', friendly: 'dots', classic: 'bands', bold: 'bands', clean: 'arcs', editorial: 'blocks', warm: 'waves' }[p] || 'arcs';
}
// Draws the device inside (x, y, w, h), clipped. colors: [main, second]
export function device(ctx, kind, x, y, w, h, colors, alpha = 1, seed = 1) {
  if (kind === 'none' || !(w > 0 && h > 0)) return;
  const [c1, c2] = colors;
  const m = Math.min(w, h), M = Math.max(w, h);
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.globalAlpha = alpha;
  switch (kind) {
    case 'dots': {
      const g = m / 9, r = g * 0.22;
      for (let i = 0; i * g < w + g; i++) for (let j = 0; j * g < h + g; j++) {
        if ((i * 7 + j * 3 + seed) % 5 === 0) continue;
        ctx.fillStyle = (i + j + seed) % 4 === 0 ? c2 : c1;
        ctx.beginPath(); ctx.arc(x + i * g + g / 2, y + j * g + g / 2, r, 0, Math.PI * 2); ctx.fill();
      }
      break;
    }
    case 'bands': {
      ctx.translate(x + w / 2, y + h / 2); ctx.rotate(-Math.PI / 5);
      const b = m / 7;
      for (let i = -12; i < 12; i++) { ctx.fillStyle = i % 3 === 0 ? c2 : c1; if (i % 2 === 0) ctx.fillRect(i * b * 1.6, -M, b, M * 2); }
      break;
    }
    case 'blocks': {
      const s = m / 3;
      [[0, 0, 1], [1, 0, 2], [0, 1, 2], [2, 1, 1], [1, 2, 1], [3, 0, 1], [2, 2, 2]].forEach(([i, j, k], n) => {
        ctx.fillStyle = (n + seed) % 3 === 0 ? c2 : c1;
        ctx.fillRect(x + w - (i + 1) * s, y + j * s, s * (k === 2 ? 1 : 0.92), s * 0.92);
      });
      break;
    }
    case 'waves': {
      ctx.lineWidth = m / 22; ctx.lineCap = 'round';
      for (let k = 0; k < 7; k++) {
        ctx.strokeStyle = k % 3 === 2 ? c2 : c1;
        ctx.beginPath();
        for (let i = 0; i <= 40; i++) { const px = x - m * 0.1 + (w + m * 0.2) * (i / 40); const py = y + h * (0.25 + k * 0.11) + Math.sin(i / 40 * Math.PI * 2 + k * 0.6 + seed) * m * 0.06; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }
        ctx.stroke();
      }
      break;
    }
    case 'rings': {
      ctx.lineWidth = m / 60;
      for (let k = 1; k < 9; k++) { ctx.strokeStyle = k % 3 === 0 ? c2 : c1; ctx.beginPath(); ctx.arc(x + w * 0.92, y + h * 0.15, k * m * 0.13, 0, Math.PI * 2); ctx.stroke(); }
      break;
    }
    case 'lines': {
      ctx.lineWidth = Math.max(1, m / 140);
      for (let k = 0; k < 26; k++) { ctx.strokeStyle = k % 5 === 0 ? c2 : c1; const yy = y + (k + 0.5) * (h / 26); ctx.beginPath(); ctx.moveTo(x + w * (k % 3 === 0 ? 0.2 : 0), yy); ctx.lineTo(x + w, yy); ctx.stroke(); }
      break;
    }
    case 'grid': {
      const g = m / 6; ctx.lineWidth = Math.max(1, m / 220); ctx.strokeStyle = c1;
      for (let gx = x; gx <= x + w + 1; gx += g) { ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); ctx.stroke(); }
      for (let gy = y; gy <= y + h + 1; gy += g) { ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); ctx.stroke(); }
      ctx.fillStyle = c2; ctx.fillRect(x + g * (1 + seed % 3), y + g, g, g);
      break;
    }
    case 'diagonal': {
      ctx.fillStyle = c1; ctx.beginPath(); ctx.moveTo(x + w * 0.35, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h * 0.75); ctx.closePath(); ctx.fill();
      ctx.fillStyle = c2; ctx.beginPath(); ctx.moveTo(x + w * 0.72, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h * 0.3); ctx.closePath(); ctx.fill();
      break;
    }
    case 'corners': {
      const L = m * 0.22, t = Math.max(2, m / 70), pd = m * 0.08; ctx.fillStyle = c2;
      [[x + pd, y + pd, 1, 1], [x + w - pd, y + pd, -1, 1], [x + pd, y + h - pd, 1, -1], [x + w - pd, y + h - pd, -1, -1]].forEach(([cx, cy, sx, sy]) => {
        ctx.fillRect(sx > 0 ? cx : cx - L, sy > 0 ? cy : cy - t, L, t); ctx.fillRect(sx > 0 ? cx : cx - t, sy > 0 ? cy : cy - L, t, L);
      });
      break;
    }
    default: { // arcs
      const cx = x + w, cy = y + h;
      for (let k = 6; k >= 1; k--) { ctx.fillStyle = k % 2 ? c1 : c2; ctx.beginPath(); ctx.arc(cx, cy, k * m * 0.17, Math.PI, Math.PI * 1.5); ctx.lineTo(cx, cy); ctx.fill(); }
    }
  }
  ctx.restore();
}

// Fonts loaded for SVG logos: a list of choices for "try other fonts".
export function conceptFonts(brief) {
  const p = personality(brief);
  // a heading font the guidelines name comes first
  const own = brief.fonts && brief.fonts.heading && /guidelines|PDF|website/i.test((brief.sources && brief.sources.fonts) || '') ? [brief.fonts.heading] : [];
  const order = [...own, PAIRS[p][0], ...Object.values(PAIRS).map((x) => x[0])];
  return [...new Set(order)];
}
// The six concepts, in the order the brand's Look & feel rules suggest (best fit first).
export function conceptsFor(brief) {
  const S = styleOf(brief), score = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  if (S.headCase === 'upper') { score[2] += 3; score[4] += 1; }
  if (S.tracking === 'wide') score[2] += 2;
  if (S.corners === 'round' || S.corners === 'pill') { score[3] += 2; score[5] += 1; }
  if (S.corners === 'square') { score[6] += 2; score[4] += 1; }
  if (S.density === 'minimal') { score[1] += 2; score[5] += 1; }
  if (S.headWeight === 'black') { score[6] += 1; score[4] += 1; }
  if (S.headWeight === 'light') score[1] += 1;
  if (S.accent === 'tag' || S.accent === 'bar') score[6] += 1;
  return [...CONCEPTS].sort((a, b) => score[b.style] - score[a.style]);
}
