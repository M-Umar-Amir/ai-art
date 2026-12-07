// Brand fonts: any Google font, loaded from Fontsource (free, open licences). The same file feeds the
// browser (for drawing) and opentype.js (to turn words into vector outlines for SVG logos).
const CDN = 'https://cdn.jsdelivr.net/fontsource/fonts';
const META = 'https://api.fontsource.org/v1/fonts';

// A short list to choose from; any other Google font name typed in also works.
export const FONTS = [
  ['Inter', 'sans'], ['Manrope', 'sans'], ['Plus Jakarta Sans', 'sans'], ['DM Sans', 'sans'], ['Poppins', 'sans'],
  ['Montserrat', 'sans'], ['Outfit', 'sans'], ['Sora', 'sans'], ['Space Grotesk', 'sans'], ['Work Sans', 'sans'],
  ['Archivo', 'sans'], ['Raleway', 'sans'], ['Nunito Sans', 'sans'], ['Lato', 'sans'], ['Open Sans', 'sans'],
  ['Josefin Sans', 'sans'], ['Syne', 'sans'], ['Oswald', 'display'], ['Bebas Neue', 'display'], ['Abril Fatface', 'display'],
  ['Playfair Display', 'serif'], ['DM Serif Display', 'serif'], ['Cormorant Garamond', 'serif'], ['Fraunces', 'serif'],
  ['Lora', 'serif'], ['Libre Baskerville', 'serif'], ['EB Garamond', 'serif'],
].map(([family, cat]) => ({ family, cat }));

// Pairings by personality, used when the brand has no fonts of its own yet.
export const PAIRS = {
  luxury: ['Cormorant Garamond', 'Manrope'], editorial: ['Playfair Display', 'Inter'], modern: ['Space Grotesk', 'Inter'],
  friendly: ['Poppins', 'Nunito Sans'], bold: ['Bebas Neue', 'Work Sans'], classic: ['Libre Baskerville', 'Lato'],
  clean: ['Manrope', 'Inter'], warm: ['Fraunces', 'DM Sans'],
};

export const fontId = (family) => String(family || '').trim().toLowerCase().replace(/['"]/g, '').replace(/\s+/g, '-');
const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+|-apple-system|blinkmacsystemfont|segoe ui|roboto|helvetica( neue)?|arial|times( new roman)?|georgia|inherit|initial|var\(.*|emoji|apple color emoji|segoe ui emoji|noto color emoji)$/i;
export const isGeneric = (f) => GENERIC.test(String(f || '').trim());

const metaCache = new Map();
// { family, weights, category } for a Google font, or null when Fontsource does not have it.
export function fontMeta(family) {
  const id = fontId(family);
  if (!id) return Promise.resolve(null);
  if (!metaCache.has(id)) {
    metaCache.set(id, fetch(`${META}/${id}`).then((r) => (r.ok ? r.json() : null)).then((m) => (m && m.id ? {
      family: m.family, id: m.id, weights: m.weights || [400], styles: m.styles || ['normal'], category: m.category || 'sans-serif',
    } : null)).catch(() => null));
  }
  return metaCache.get(id);
}
const nearest = (ws, w) => ws.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a), ws[0] || 400);

const bufCache = new Map();
async function fontBuffer(family, weight, style = 'normal') {
  const m = await fontMeta(family);
  if (!m) return null;
  const w = nearest(m.weights, weight);
  const key = `${m.id}-${w}-${style}`;
  if (!bufCache.has(key)) {
    bufCache.set(key, fetch(`${CDN}/${m.id}@latest/latin-${w}-${style}.woff`)
      .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? { buf: b, weight: w, family: m.family, category: m.category } : null)).catch(() => null));
  }
  return bufCache.get(key);
}

const loaded = new Set();
// Make a font usable for drawing. Resolves false (and the system font is used) when it cannot load.
export async function ensureFont(family, weight = 400, style = 'normal') {
  if (!family) return false;
  const want = `${fontId(family)}-${weight}-${style}`;
  if (loaded.has(want)) return true;
  const f = await fontBuffer(family, weight, style);
  if (!f) return false;
  try {
    // registered under the requested weight, so drawing code can always ask for 400/600/700
    const ff = new FontFace(f.family, f.buf.slice(0), { weight: String(weight), style });
    await ff.load();
    document.fonts.add(ff);
    loaded.add(want);
    return true;
  } catch (e) { return false; }
}
export async function ensureFonts(list) { await Promise.all(list.map(([f, w, s]) => ensureFont(f, w, s))); }

export function stack(family, cat = 'sans') {
  const generic = /serif/.test(cat) && !/sans/.test(cat) ? 'Georgia, serif' : /display/.test(cat) ? 'Impact, sans-serif' : 'system-ui, -apple-system, "Segoe UI", sans-serif';
  return family ? `"${family}", ${generic}` : generic;
}
export function catOf(family) {
  const f = FONTS.find((x) => x.family.toLowerCase() === String(family || '').toLowerCase());
  return f ? f.cat : 'sans';
}

// ---------- vector outlines (opentype.js) ----------
let otMod = null;
const otCache = new Map();
export async function otFont(family, weight = 400) {
  const key = `${fontId(family)}-${weight}`;
  if (!otCache.has(key)) {
    otCache.set(key, (async () => {
      const f = await fontBuffer(family, weight);
      if (!f) return null;
      otMod = otMod || await import('/brand/vendor/opentype.mjs');
      try { return otMod.parse(f.buf.slice(0)); } catch (e) { return null; }
    })());
  }
  return otCache.get(key);
}
// Lay out a line of text with kerning and extra tracking (in em). Returns { width, d (SVG path), ascent, descent, cap }.
export function outline(font, text, x, y, size, tracking = 0) {
  const scale = size / font.unitsPerEm;
  const glyphs = font.stringToGlyphs(String(text));
  let cx = 0; const ds = [];
  glyphs.forEach((g, i) => {
    ds.push(g.getPath(x + cx, y, size).toPathData(2));
    cx += g.advanceWidth * scale + (i < glyphs.length - 1 ? tracking * size : 0);
    if (i < glyphs.length - 1) cx += font.getKerningValue(g, glyphs[i + 1]) * scale;
  });
  const os2 = font.tables.os2 || {};
  return {
    width: cx, d: ds.join(' '),
    ascent: font.ascender * scale, descent: -font.descender * scale,
    cap: (os2.sCapHeight || font.ascender * 0.7) * scale, xh: (os2.sxHeight || font.ascender * 0.5) * scale,
  };
}
