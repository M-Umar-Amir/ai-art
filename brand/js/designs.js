// Each brand's own design system (user 19 Dec 2026: "the templates are still static and not dynamic").
// A brand gets 6 layouts of its own: where the photo, the colour panel, the words, the logo and thin brand lines sit,
// in a square, a wide and a tall version. The AI writes them from the brand's guidelines pages (style.js readStyle);
// without AI they are composed here from the brand's Look & feel rules, so two brands never share a set.
// Hard rules from the guidelines (no words on photos, no patterns, no colour X) are enforced here, not just written down.
// posts.js drawDesign draws them. Boxes are [x, y, w, h] as fractions of the canvas.

export const ROLES = ['primary', 'secondary', 'accent', 'ink', 'paper'];
export const KINDS = [['photo', 'Photo-led'], ['split', 'Photo and panel'], ['card', 'Photo card'], ['type', 'Bold type'], ['statement', 'Statement'], ['announce', 'Announcement']];
const SHAPES = ['rect', 'rounded', 'circle', 'arch'];
const POS = ['tl', 'tr', 'tc', 'bl', 'br', 'bc'];
const EDGES = ['top', 'bottom', 'left', 'right'];
const VARIANTS = ['square', 'wide', 'tall'];

// ---------- checking a design (from the AI or saved) ----------
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
function box(b, minW = 0.05, minH = 0.05) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => Number.isFinite(+v))) return null;
  let [x, y, w, h] = b.map(Number);
  if (w > 1.5 || h > 1.5 || x > 1.5) { x /= 100; y /= 100; w /= 100; h /= 100; }   // percentages
  x = num(x, 0, 0.95, 0); y = num(y, 0, 0.95, 0);
  w = num(w, minW, 1 - x, minW); h = num(h, minH, 1 - y, minH);
  return w >= minW && h >= minH ? [x, y, w, h].map((v) => Math.round(v * 1000) / 1000) : null;
}
const role = (r, d) => (ROLES.includes(r) ? r : d);
const overlap = (a, b) => {
  if (!a || !b) return 0;
  const w = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return (w * h) / (a[2] * a[3]);
};
const inside = (a, b) => overlap(a, b) > 0.97;

function cleanVariant(v, d, rules) {
  if (!v || typeof v !== 'object') return null;
  const out = {};
  out.photo = v.photo ? box(v.photo.box || v.photo, 0.15, 0.15) : null;
  out.panel = v.panel ? box(v.panel.box || v.panel, 0.15, 0.1) : null;
  out.text = box(v.text && (v.text.box || v.text), 0.25, 0.12);
  if (!out.text) return null;
  if (d.kind && ['photo', 'split', 'card'].includes(d.kind) && !out.photo) return null;
  // words never sit straight on a photo when the guidelines say so: only on a panel that covers them
  if (out.photo && !rules.textOnPhoto && overlap(out.text, out.photo) > 0.04 && !(out.panel && inside(out.text, out.panel))) return null;
  return out;
}
export function validDesign(raw, rules = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const d = {
    id: String(raw.id || '').replace(/[^\w-]/g, '').slice(0, 12),
    name: String(raw.name || '').slice(0, 48),
    kind: KINDS.some((k) => k[0] === raw.kind) ? raw.kind : 'type',
    use: String(raw.use || '').slice(0, 80),
    bg: role(raw.bg, 'paper'),
    panelFill: role(raw.panelFill || (raw.panel && raw.panel.fill), 'primary'),
    panelRadius: num(raw.panelRadius, 0, 0.25, 0.04),
    photoShape: SHAPES.includes(raw.photoShape) ? raw.photoShape : 'rect',
    photoRadius: num(raw.photoRadius, 0, 0.25, 0.04),
    align: raw.align === 'center' ? 'center' : 'left',
    valign: ['top', 'center', 'bottom'].includes(raw.valign) ? raw.valign : 'center',
    accent: role(raw.accent, 'secondary'),
    logo: POS.includes(raw.logo) ? raw.logo : 'tl',
    logoSize: num(raw.logoSize, 0.14, 0.42, 0.26),
    lines: (Array.isArray(raw.lines) ? raw.lines : []).filter((l) => l && EDGES.includes(l.edge)).slice(0, 4).map((l) => ({ edge: l.edge, color: role(l.color, 'secondary'), weight: num(l.weight, 0.002, 0.03, 0.008) })),
    motif: !!raw.motif && rules.patterns !== false,
    quote: !!raw.quote,
    scrim: !!raw.scrim && rules.textOnPhoto !== false,
  };
  if (rules.avoid && rules.avoid.includes(d.bg)) return null;
  if (rules.avoid && rules.avoid.includes(d.panelFill)) d.panelFill = 'ink';
  if (rules.avoid && rules.avoid.includes(d.accent)) d.accent = 'primary';
  d.lines = d.lines.filter((l) => !(rules.avoid || []).includes(l.color));
  for (const k of VARIANTS) {
    const v = cleanVariant(raw[k], d, rules);
    if (!v) return null;
    d[k] = v;
  }
  if (!d.panel && d.kind === 'photo' && !d.scrim) {
    // a photo-led design with words on the photo needs a panel or (where allowed) a soft shade
    for (const k of VARIANTS) if (d[k].photo && overlap(d[k].text, d[k].photo) > 0.04 && !d[k].panel) { if (rules.textOnPhoto === false) return null; d.scrim = true; }
  }
  return d;
}
export function validDesigns(list, rules = {}) {
  if (!Array.isArray(list)) return null;
  const out = [];
  list.forEach((raw, i) => { const d = validDesign(raw, rules); if (d) { d.id = d.id || `d${i + 1}`; if (out.some((x) => x.id === d.id)) d.id = `d${i + 1}`; d.name = d.name || (KINDS.find((k) => k[0] === d.kind) || [0, 'Layout'])[1]; out.push(d); } });
  // a usable set: at least 4, with at least one design that needs no photo
  return out.length >= 4 && out.some((d) => !d.square.photo) ? out.slice(0, 8) : null;
}

// ---------- composing a set from the rules (no AI) ----------
function rng(seedStr) {
  let h = 2166136261;
  for (const ch of String(seedStr || 'brand')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}
// S: the Look & feel rules (style.js styleOf); rules: { textOnPhoto, patterns, avoid }
export function composeDesigns(S, rules = {}, seed = '') {
  const r = rng(seed), pick = (a) => a[Math.floor(r() * a.length)], jit = (v, k = 0.06) => Math.round((v + (r() - 0.5) * k) * 1000) / 1000;
  const m = { tight: 0.06, normal: 0.08, generous: 0.1 }[S.margins] || 0.08;
  const surf = S.surface === 'dark' ? 'ink' : S.surface === 'brand' ? 'primary' : 'paper';
  const alt = surf === 'paper' ? 'primary' : 'paper';
  const shape = S.photoShape === 'circle' || S.photoShape === 'arch' ? S.photoShape : S.photoShape === 'rounded' || S.corners === 'round' || S.corners === 'pill' ? 'rounded' : 'rect';
  const rad = { square: 0, soft: 0.02, round: 0.05, pill: 0.1 }[S.corners] ?? 0.03;
  const logo = S.logoPos || 'tl', logoTop = logo[0] === 't';
  const lines = S.accent === 'bar' || S.accent === 'underline' ? [{ edge: pick(['top', 'bottom']), color: 'secondary', weight: 0.008 }] : [];
  const motif = S.motif !== 'none' && rules.patterns !== false;
  const panelOK = S.overlay === 'panel' || rules.textOnPhoto === false;
  const side = r() < 0.5 ? 'left' : 'right';
  const ps = jit(0.52, 0.12);   // how much of the canvas the photo takes
  const lt = logoTop ? m * 2.2 : 0, lb = logoTop ? 0 : m * 2.2;   // room for the logo
  const base = { align: S.align === 'center' ? 'center' : 'left', accent: 'secondary', logo, logoSize: 0.26, lines, photoShape: 'rect', photoRadius: rad, panelRadius: rad, motif: false };
  const D = [];
  // 1. photo beside the words (split), the side chosen per brand
  {
    const pxW = side === 'left' ? [0, 0, ps, 1] : [1 - ps, 0, ps, 1], txW = side === 'left' ? [ps + m, m + lt, 1 - ps - m * 2, 1 - m * 2 - lt - lb] : [m, m + lt, 1 - ps - m * 2, 1 - m * 2 - lt - lb];
    D.push({ ...base, id: 'd1', kind: 'split', name: `Photo ${side === 'left' ? 'left' : 'right'}, words beside`, bg: surf, valign: 'center',
      logo: side === 'left' ? (logoTop ? 'tr' : 'br') : (logoTop ? 'tl' : 'bl'),
      square: { photo: [0, 0, 1, jit(0.54, 0.08)], text: [m, 0.54 + m * 0.6, 1 - m * 2, 1 - 0.54 - m * 1.6 - lb] },
      wide: { photo: pxW, text: txW },
      tall: { photo: [0, 0, 1, 0.52], text: [m, 0.52 + m * 0.6, 1 - m * 2, 1 - 0.52 - m * 1.6 - lb] } });
  }
  // 2. the photo as a card on the brand colour, words below or beside (the photo takes what the words leave)
  {
    const tq = 0.27, phS = Math.max(0.3, 1 - (m + lt) - m * 0.6 - tq - m - lb), tt = 0.3, phT = Math.max(0.3, 1 - (m + lt) - m * 0.5 - tt - m - lb);
    D.push({ ...base, id: 'd2', kind: 'card', name: shape === 'circle' ? 'Photo in a circle' : 'Photo card on colour', logo: side === 'left' ? (logoTop ? 'tr' : 'br') : (logoTop ? 'tl' : 'bl'), bg: surf === 'paper' ? 'primary' : surf === 'ink' ? 'primary' : 'ink', photoShape: shape === 'rect' ? 'rounded' : shape, valign: 'top', motif,
      square: { photo: [m, m + lt, 1 - m * 2, phS], text: [m, m + lt + phS + m * 0.6, 1 - m * 2, tq] },
      wide: { photo: [side === 'left' ? m : 0.52, m, 0.48 - m, 1 - m * 2], text: [side === 'left' ? 0.52 + m * 0.4 : m, m + lt, 0.44 - m, 1 - m * 2 - lt - lb] },
      tall: { photo: [m, m + lt, 1 - m * 2, phT], text: [m, m + lt + phT + m * 0.5, 1 - m * 2, tt] } });
  }
  // 3. full photo with the words on a panel (or a soft shade where the rules allow words on photos)
  {
    const pnl = panelOK || !S.overlay || S.overlay === 'band';
    const ty = logoTop ? 0.56 : m;
    D.push({ ...base, id: 'd3', kind: 'photo', name: pnl ? 'Full photo, words on a panel' : 'Full photo, soft shade', bg: 'ink', panelFill: surf === 'paper' ? 'ink' : surf, scrim: !pnl,
      square: { photo: [0, 0, 1, 1], panel: pnl ? [m, ty, 1 - m * 2.6, 0.44 - m] : null, text: pnl ? [m * 1.6, ty + m * 0.6, 1 - m * 3.8, 0.44 - m * 2.2] : [m, ty, 1 - m * 2, 0.44 - m] },
      wide: { photo: [0, 0, 1, 1], panel: pnl ? [m, m, 0.46, 1 - m * 2] : null, text: pnl ? [m * 1.7, m * 1.7 + lt * 0.6, 0.46 - m * 1.4, 1 - m * 3.4 - lt * 0.6] : [m, 0.4, 0.55, 0.6 - m] },
      tall: { photo: [0, 0, 1, 1], panel: pnl ? [m, logoTop ? 0.6 : m, 1 - m * 2, 0.4 - m] : null, text: pnl ? [m * 1.6, (logoTop ? 0.6 : m) + m * 0.6, 1 - m * 3.2, 0.4 - m * 2.2] : [m, logoTop ? 0.6 : m, 1 - m * 2, 0.4 - m] } });
  }
  // 4. bold type on the brand colour
  D.push({ ...base, id: 'd4', kind: 'type', name: 'Bold type on colour', bg: surf === 'primary' ? 'ink' : 'primary', motif, valign: logoTop ? 'bottom' : 'top', lines: lines.length ? lines : [{ edge: 'bottom', color: 'secondary', weight: 0.01 }],
    square: { text: [m, m + lt + 0.06, 1 - m * 2, 1 - m * 2 - lt - lb - 0.06] }, wide: { text: [m, m + lt, 0.7, 1 - m * 2 - lt - lb] }, tall: { text: [m, 0.3, 1 - m * 2, 0.7 - m - lb] } });
  // 5. a statement (a value or belief), quote mark, light surface
  D.push({ ...base, id: 'd5', kind: 'statement', name: 'Statement', bg: surf === 'paper' ? 'ink' : 'paper', quote: true, valign: 'center', accent: 'primary',
    square: { text: [m, m + 0.16, 1 - m * 2, 1 - m * 2 - 0.16 - (logoTop ? 0 : m * 2)] }, wide: { text: [m, m + 0.16, 0.74, 1 - m * 2 - 0.16] }, tall: { text: [m, 0.26, 1 - m * 2, 0.6] } });
  // 6. photo above a colour band (or a framed photo), words in the band
  {
    const bh = jit(0.4, 0.08);
    D.push({ ...base, id: 'd6', kind: 'split', name: 'Photo over a colour band', bg: surf === 'paper' ? 'primary' : surf, valign: 'center', logo: logoTop ? 'tr' : 'br', photoShape: S.photoShape === 'framed' ? 'rounded' : 'rect',
      square: { photo: S.photoShape === 'framed' ? [m * 0.6, m * 0.6, 1 - m * 1.2, 1 - bh - m * 0.6] : [0, 0, 1, 1 - bh], text: [m, 1 - bh + m * 0.6, 0.72, bh - m * 1.4] },
      wide: { photo: [0, 0, 1, 1 - bh - 0.04], text: [m, 1 - bh - 0.04 + m * 0.5, 0.62, bh + 0.04 - m] },
      tall: { photo: [0, 0, 1, 0.6], text: [m, 0.6 + m * 0.6, 1 - m * 2, 0.4 - m * 1.6 - lb] } });
  }
  return validDesigns(D, rules) || D;
}

// What the AI is asked for (style.js readStyle): the schema in words.
export const DESIGN_SCHEMA = `"designs": 6 layouts in this brand's own look, as its designer would build its social posts and ads, based on the guideline pages. Each:
 {"id": "d1".."d6", "name": short name, "kind": one of ${KINDS.map((k) => k[0]).join(' | ')}, "use": what message it suits,
  "bg": background colour role, "panelFill": panel colour role, "panelRadius": 0-0.2 (fraction of the panel's short side),
  "photoShape": rect | rounded | circle | arch, "photoRadius": 0-0.2, "align": left | center, "valign": top | center | bottom,
  "accent": colour role for tags and buttons, "logo": tl | tr | tc | bl | br | bc, "logoSize": 0.15-0.4 (fraction of width),
  "lines": [thin brand lines along edges, e.g. {"edge": "top", "color": "secondary", "weight": 0.006}] or [],
  "motif": true only if the guidelines use a graphic pattern, "quote": true for a quote mark, "scrim": true for a dark shade under words on a photo (only if words on photos are allowed),
  "square": {"photo": [x,y,w,h] or null, "panel": [x,y,w,h] or null, "text": [x,y,w,h]}, "wide": {...the same for 16:9}, "tall": {...the same for 9:16}}
 Boxes are fractions of the canvas (0-1). Colour roles: ${ROLES.join(', ')}. Leave room for the logo where it sits. At least 2 of the 6 without a photo.
 Make the set varied and faithful: copy the guidelines' real arrangements (panels, cards, lines, where the logo goes), not generic templates.
"constraints": {"textOnPhoto": true if the guidelines allow words straight on photos, else false, "patterns": true if graphic patterns or blocks are allowed, else false, "avoid": colour roles the guidelines say not to use for this brand}`;
