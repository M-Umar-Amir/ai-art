// The shared layout engine: one function draws a post, a story, a banner or a video frame at any size.
// Pictures come from the client, free stock or an optional AI image; the logo and every word are drawn here.
import { assetImage } from './store.js';
import { text, fit, cover, contain, rr, device, logoOn, mix, rgba, onColor, contrast, tint } from './kit.js';
import { aiText, NoAI, noteFallback } from './providers.js';
import { styleOf, radiusOf, marginOf, weightOf, trackOf, caseOf, styleBrief, ARRANGEMENTS } from './style.js';

// the arrangements (style.js); which ones a brand uses comes from its Look & feel rules
export const LAYOUTS = ARRANGEMENTS;
export const THEMES = [['brand', 'Brand colour'], ['light', 'Light'], ['dark', 'Dark']];
const LEGACY_PHOTO = ['photo', 'split', 'product', 'frame', 'band', 'inset'];
// does this layout show a photo? (pass B for the brand's own designs)
export const needsPhoto = (layout, B) => { const S = B && SOf(B); const d = S && S.designs && S.designs.find((x) => x.id === layout); return d ? !!d.square.photo : LEGACY_PHOTO.includes(layout); };

// The picture for a post: an AI background (spec.bg), a chosen photo (spec.photo = asset id) or the n-th brand photo.
export async function postPhoto(B, spec, n = 0) {
  if (spec.bg) { const im = await assetImage(spec.bg); if (im) return im; }
  if (spec.photo) { const p = B.photos.find((x) => x._asset === spec.photo); if (p) return p; const im = await assetImage(spec.photo); if (im) return im; }
  return B.photos.length ? B.photos[n % B.photos.length] : null;
}

const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
// anim: { time, dur } for video frames; without it everything is fully shown.
// how the words come in: style 0 rises, 1 drops in, 2 a slower fade with a longer stagger (19 Dec: varied per scene)
function reveal(anim, i) {
  if (!anim) return { a: 1, dy: 0 };
  const st = anim.style || 0, stag = st === 2 ? 0.26 : 0.16, len = st === 2 ? 0.8 : 0.55;
  const k = ease((anim.time - 0.2 - i * stag) / len);
  return { a: k, dy: (1 - k) * (st === 1 ? -0.035 : st === 2 ? 0.012 : 0.035) };
}
function withAlpha(ctx, a, dy, H, fn) { if (a <= 0) return { h: 0 }; ctx.save(); ctx.globalAlpha *= a; ctx.translate(0, dy * H); const r = fn(); ctx.restore(); return r || { h: 0 }; }

function colorsFor(B, theme) {
  const P = B.P;
  if (theme === 'light') return { bg: P.paper, fg: P.ink, sub: P.muted, acc: P.primary, onAcc: P.onPrimary, dev: [mix(P.paper, P.primary, 0.12), mix(P.paper, P.accent, 0.3)] };
  if (theme === 'dark') return { bg: P.ink, fg: '#FFFFFF', sub: mix('#FFFFFF', P.ink, 0.3), acc: contrast(P.accent, P.ink) >= 3 ? P.accent : tint(P.primary, 0.4), onAcc: onColor(contrast(P.accent, P.ink) >= 3 ? P.accent : tint(P.primary, 0.4), P.ink), dev: [mix(P.ink, '#FFFFFF', 0.08), mix(P.ink, P.primary, 0.4)] };
  const fg = P.onPrimary;
  const acc = contrast(P.accent, P.primary) >= 2.2 ? P.accent : fg;
  return { bg: P.primary, fg, sub: mix(fg, P.primary, 0.22), acc, onAcc: onColor(acc, P.ink), dev: [mix(P.primary, fg, 0.12), mix(P.primary, P.accent, 0.5)] };
}
const SOf = (B) => B.S || styleOf(B.brief);
// the brand's pattern, at the strength its rules ask for
function motif(ctx, B, x, y, w, h, C, alpha = 1, seed = 1) {
  const S = SOf(B);
  if (S.motif === 'none' || B.device === 'none') return;
  device(ctx, B.device, x, y, w, h, C.dev, alpha * (S.motifAmount === 'bold' ? 1 : 0.55), seed);
}
// a photo in the brand's shape and colour treatment. shape: full | framed | rounded | circle | arch (or the rules' own)
export function photoIn(ctx, B, photo, x, y, w, h, o = {}) {
  if (!photo) return;
  const S = SOf(B), shape = o.shape || 'full', P = B.P, k = Math.min(w, h);
  ctx.save();
  ctx.beginPath();
  if (shape === 'circle') { const d = Math.min(w, h); ctx.arc(x + w / 2, y + h / 2, d / 2, 0, Math.PI * 2); }
  else if (shape === 'arch') { ctx.moveTo(x, y + h); ctx.lineTo(x, y + w / 2); ctx.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0); ctx.lineTo(x + w, y + h); ctx.closePath(); }
  else if (shape === 'rounded') ctx.roundRect(x, y, w, h, o.radius != null ? o.radius : Math.max(radiusOf(S, k * 0.25), k * 0.03));
  else ctx.rect(x, y, w, h);
  ctx.clip();
  if (S.photoTreat === 'mono' || S.photoTreat === 'duotone') ctx.filter = 'grayscale(1) contrast(1.08)';
  const an = o.anim;
  if (an) {
    // the camera on the photo (19 Dec): 0 towards the subject, 1 back out from it, 2 a pan across, 3 a slow rise
    const t = Math.min(1, Math.max(0, an.time / Math.max(1, an.dur))), f = (photo.focus && typeof photo.focus === 'object' ? photo.focus : null) || { x: 0.5, y: 0.5 }, mv = (an.move || 0) % 4;
    const c01 = (v) => Math.min(1, Math.max(0, v));
    const z = mv === 0 ? 1.03 + 0.11 * t : mv === 1 ? 1.15 - 0.11 * t : 1.14;
    const fx = mv === 2 ? c01(f.x - 0.3 + 0.6 * t) : c01(f.x), fy = mv === 3 ? c01(f.y + 0.25 - 0.5 * t) : c01(f.y);
    cover(ctx, photo, x, y, w, h, z, fx, fy);
  } else cover(ctx, photo, x, y, w, h, o.zoom || 1);
  ctx.filter = 'none';
  if (S.photoTreat === 'duotone') { ctx.globalCompositeOperation = 'color'; ctx.fillStyle = P.primary; ctx.fillRect(x, y, w, h); ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = rgba(P.primary, 0.18); ctx.fillRect(x, y, w, h); }
  if (S.photoTreat === 'tinted') { ctx.fillStyle = rgba(P.primary, 0.22); ctx.fillRect(x, y, w, h); }
  ctx.restore();
}
const shapeFor = (S, fallback) => (S.photoShape === 'full' ? fallback : S.photoShape);

// Headline, sub-line and call to action stacked inside a box, in the brand's type rules. Returns the height used.
function copyBlock(ctx, B, spec, x, y, w, h, C, o = {}) {
  if (o.valign && o.valign !== 'top') {
    // measure first (drawn invisibly), then place the block at the bottom or centre of its box
    ctx.save(); ctx.globalAlpha = 0;
    const used = copyBlock(ctx, B, spec, x, y, w, h, C, { ...o, valign: 'top', anim: null });
    ctx.restore();
    const free = Math.max(0, h - used);
    return copyBlock(ctx, B, spec, x, y + (o.valign === 'center' ? free / 2 : free), w, h - free, C, { ...o, valign: 'top' }) + free;
  }
  const S = SOf(B), F = B.F, u = o.u, align = o.align || S.align || 'left', ax = align === 'center' ? x + w / 2 : x;
  const anim = o.anim, H = o.H, hw = weightOf(S), tr = trackOf(S);
  let cy = y;
  const dens = o.density || S.density;
  const hasSub = !!spec.sub && !o.noSub && dens !== 'minimal', hasCta = !!spec.cta && !o.noCta && (dens === 'rich' || o.keepCta);
  const tag = spec.tag || (S.accent === 'tag' && o.autoTag ? o.autoTag : '');
  if (tag && !o.noTag) {
    const r = reveal(anim, 0);
    withAlpha(ctx, r.a, r.dy, H, () => {
      const s = u * 2.3;
      ctx.font = `700 ${s}px ${F.b}`;
      ctx.letterSpacing = '0.12em';
      const tw = ctx.measureText(tag.toUpperCase()).width + s * 1.6;
      const tx = align === 'center' ? ax - tw / 2 : x;
      ctx.fillStyle = C.acc; rr(ctx, tx, cy, tw, s * 2, radiusOf(S, s * 2)); ctx.fill();
      ctx.letterSpacing = '0px';
      text(ctx, tag.toUpperCase(), tx + tw / 2, cy + s * 0.52, { fam: F.b, size: s, weight: 700, color: C.onAcc, align: 'center', tracking: 0.12 });
    });
    cy += u * 2.3 * 2 + u * 2.5;
  } else if (S.accent === 'bar' && !o.noTag) {
    const r = reveal(anim, 0);
    withAlpha(ctx, r.a, r.dy, H, () => { ctx.fillStyle = C.acc; ctx.fillRect(align === 'center' ? ax - u * 5 : x, cy, u * 10, Math.max(2, u * 0.9)); });
    cy += u * 3.4;
  }
  const head = caseOf(S, spec.headline || '');
  const headH = h - (cy - y) - (hasSub ? u * 12 : 0) - (hasCta ? u * 10 : 0) - (S.accent === 'underline' ? u * 3 : 0);
  const size = fit(ctx, head, { fam: F.h, weight: hw, max: o.max || u * 11, min: u * 3.2, maxW: w, maxH: Math.max(u * 6, headH), lh: 1.08, maxLines: o.maxLines || 4, tracking: tr });
  const r1 = reveal(anim, 1);
  const hh = withAlpha(ctx, r1.a, r1.dy, H, () => text(ctx, head, ax, cy, { fam: F.h, size, weight: hw, color: C.fg, maxW: w, lh: 1.08, align, maxLines: o.maxLines || 4, tracking: tr }));
  cy += (hh.h || size) + u * 2.4;
  if (S.accent === 'underline') {
    withAlpha(ctx, r1.a, 0, H, () => { ctx.fillStyle = C.acc; ctx.fillRect(align === 'center' ? ax - u * 7 : x, cy - u * 0.6, u * 14, Math.max(2, u * 0.7)); });
    cy += u * 2.4;
  }
  if (hasSub) {
    const ss = Math.min(size * 0.48, u * 4.4);
    const r2 = reveal(anim, 2);
    const sh = withAlpha(ctx, r2.a, r2.dy, H, () => text(ctx, spec.sub, ax, cy, { fam: F.b, size: Math.max(ss, u * 3.2), weight: 400, color: C.sub, maxW: w, lh: 1.35, align, maxLines: 3 }));
    cy += (sh.h || ss) + u * 3.2;
  }
  if (hasCta) {
    const r3 = reveal(anim, 3);
    withAlpha(ctx, r3.a, r3.dy, H, () => { cy += 0; ctaAt(ctx, B, spec.cta, align === 'center' ? ax : x, cy, w, u * 3.5, C, align); });
    cy += u * 3.5 * 2.5;
  }
  return cy - y;
}
// the call to action in the brand's button style; x is the left edge (or the centre when align is center)
function ctaAt(ctx, B, label, x, y, maxW, s, C, align = 'left') {
  const S = SOf(B), F = B.F;
  const t = S.headCase === 'upper' ? String(label).toUpperCase() : label;
  ctx.font = `700 ${s}px ${F.b}`;
  const arrow = S.button === 'arrow' ? '  →' : '';
  const plain = S.button === 'underline' || S.button === 'arrow';
  const tw = Math.min(maxW, ctx.measureText(t + arrow).width + (plain ? 0 : s * 2.6));
  const tx = align === 'center' ? x - tw / 2 : x, h = s * 2.5;
  if (plain) {
    text(ctx, t + arrow, tx + tw / 2, y + s * 0.78, { fam: F.b, size: s, weight: 700, color: C.acc === C.bg ? C.fg : C.acc, align: 'center', maxW: tw, maxLines: 1 });
    if (S.button === 'underline') { ctx.fillStyle = C.acc === C.bg ? C.fg : C.acc; ctx.fillRect(tx, y + s * 2.05, tw, Math.max(2, s * 0.12)); }
    return;
  }
  const rad = { pill: h / 2, rounded: h * 0.22, square: 0 }[S.button] ?? h / 2;
  ctx.fillStyle = C.acc; rr(ctx, tx, y, tw, h, rad); ctx.fill();
  text(ctx, t, tx + tw / 2, y + s * 0.78, { fam: F.b, size: s, weight: 700, color: C.onAcc, align: 'center', maxW: tw - s, maxLines: 1 });
}
function logoAt(ctx, B, bg, x, y, w, h, ax = 0, ay = 0, anim, H, prefer) {
  const r = reveal(anim, 4);
  return withAlpha(ctx, anim ? Math.max(r.a, Math.min(1, anim.time / 0.4)) : 1, 0, H, () => contain(ctx, logoOn(B, bg, prefer), x, y, w, h, ax, ay));
}
// the logo where the brand's rules put it: tl tr tc bl br bc. Returns 'top' or 'bottom' so the words go the other way.
function logoRule(ctx, B, bg, W, H, m, lw, lh, anim) {
  const pos = SOf(B).logoPos || 'tl';
  const top = pos[0] === 't', ax = pos[1] === 'l' ? 0 : pos[1] === 'r' ? 1 : 0.5;
  const x = ax === 0 ? m : ax === 1 ? W - m - lw : (W - lw) / 2;
  logoAt(ctx, B, bg, x, top ? m : H - m - lh, lw, lh, ax, top ? 0 : 1, anim, H);
  return top ? 'top' : 'bottom';
}
function scrim(ctx, x, y, w, h, color, from = 0, to = 0.82) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, rgba(color, from)); g.addColorStop(0.45, rgba(color, (from + to) * 0.45)); g.addColorStop(1, rgba(color, to));
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
}
const zoomOf = (anim) => (anim ? 1.02 + 0.07 * Math.min(1, anim.time / Math.max(1, anim.dur)) : 1);

// The one drawing function. spec: { layout, theme, headline, sub, cta, tag }; o: { photo, anim }.
// The layout is an arrangement (photo, split, band, inset, type, statement, product, frame, announce); everything else,
// corners, type, logo place, margins, photo shape and colour, the words-on-photo treatment, pattern and buttons, comes
// from the brand's Look & feel rules (style.js), so two brands never share a template.
export function drawPost(ctx, B, spec, W, H, o = {}) {
  const P = B.P, photo = o.photo || null, anim = o.anim, S = SOf(B);
  const ar = W / H, min = Math.min(W, H);
  if (ar > 2.6 || ar < 0.42) return drawBanner(ctx, B, spec, W, H, o);
  const des = designFor(S, spec.layout, !!photo);
  if (des) return drawDesign(ctx, B, des, spec, W, H, o);
  const u = min / 100, m = min * marginOf(S);
  const layout = needsPhoto(spec.layout) && !photo ? 'type' : spec.layout || 'type';
  const C = colorsFor(B, spec.theme || S.themes[0]);
  const tall = ar < 0.8, wide = ar > 1.25;
  const lh = Math.max(u * 6, min * 0.075);
  const co = { u, anim, H };
  ctx.save();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  switch (layout) {
    case 'photo': {
      photoIn(ctx, B, photo, 0, 0, W, H, { zoom: zoomOf(anim) });
      const Cw = { ...C, fg: '#FFFFFF', sub: 'rgba(255,255,255,0.88)', acc: colorsFor(B, 'brand').acc === P.onPrimary ? P.primary : P.accent };
      Cw.onAcc = onColor(Cw.acc, P.ink);
      const logoTop = (S.logoPos || 'tl')[0] === 't';
      const boxH = H * (tall ? 0.36 : 0.44), bw = W * (wide ? 0.62 : 1) - m * (wide ? 1 : 2);
      const by = logoTop ? H - m - boxH : m;
      if (S.overlay === 'panel') {
        const pad = u * 4, pc = colorsFor(B, S.themes[0] === 'light' ? 'light' : S.themes[0] === 'dark' ? 'dark' : 'brand');
        ctx.save(); ctx.globalAlpha = 0; const used = copyBlock(ctx, B, spec, m + pad, by, bw - pad * 2, boxH, pc, { ...co, max: u * (tall ? 8.5 : 9) }); ctx.restore();
        const py = logoTop ? H - m - used - pad * 2 : m;
        ctx.fillStyle = rgba(pc.bg, 0.94); rr(ctx, m, py, bw, used + pad * 2, radiusOf(S, u * 8)); ctx.fill();
        copyBlock(ctx, B, spec, m + pad, py + pad, bw - pad * 2, used, pc, { ...co, max: u * (tall ? 8.5 : 9) });
      } else if (S.overlay === 'band') {
        const bh = H * (tall ? 0.34 : 0.4), byy = logoTop ? H - bh : 0;
        ctx.fillStyle = C.bg; ctx.fillRect(0, byy, W, bh);
        motif(ctx, B, W * 0.6, byy, W * 0.4, bh, C, 0.7);
        copyBlock(ctx, B, spec, m, byy + m * 0.8, W * (wide ? 0.6 : 1) - m * 2, bh - m * 1.6, C, { ...co, max: u * (tall ? 8 : 8.5), valign: 'center' });
      } else {
        scrim(ctx, 0, logoTop ? H * (tall ? 0.38 : 0.28) : 0, W, H * (tall ? 0.62 : 0.72), P.ink, logoTop ? 0 : (S.overlay === 'none' ? 0.45 : 0.86), logoTop ? (S.overlay === 'none' ? 0.45 : 0.86) : 0);
        scrim(ctx, 0, logoTop ? 0 : H * 0.78, W, H * 0.22, P.ink, logoTop ? 0.42 : 0, logoTop ? 0 : 0.42);
        copyBlock(ctx, B, spec, m, by, bw, boxH, Cw, { ...co, max: u * (tall ? 9 : 10), valign: logoTop ? 'bottom' : 'top' });
      }
      logoRule(ctx, B, S.overlay === 'band' && !logoTop ? C.bg : P.ink, W, H, m, W * 0.34, lh, anim);
      break;
    }
    case 'band': {   // photo above (or below) a solid band of brand colour with the words
      const bh = H * (tall ? 0.38 : wide ? 0.42 : 0.4), up = (S.logoPos || 'tl')[0] === 'b';
      photoIn(ctx, B, photo, 0, up ? bh : 0, W, H - bh, { zoom: zoomOf(anim) });
      const by = up ? 0 : H - bh;
      ctx.fillStyle = C.bg; ctx.fillRect(0, by, W, bh);
      motif(ctx, B, W * 0.62, by, W * 0.38, bh, C, 0.8);
      const lgH = lh * 0.8;
      copyBlock(ctx, B, spec, m, by + m * 0.8, W * (wide ? 0.58 : 1) - m * 2, bh - m * 1.6 - (up ? 0 : lgH), C, { ...co, max: u * (tall ? 7.5 : 8), valign: 'center', maxLines: 3 });
      logoRule(ctx, B, up ? C.bg : C.bg, W, H, m, W * 0.3, lgH, anim);
      break;
    }
    case 'inset': {   // the photo as a card on the brand colour, the words beside or below it
      motif(ctx, B, 0, 0, W, H, C, 0.6, 2);
      const shape = shapeFor(S, 'rounded');
      const pw = wide ? W * 0.44 : W - m * 2, ph = wide ? H - m * 2 : H * (tall ? 0.5 : 0.48);
      const px = wide ? W - m - pw : m, py = wide ? m : m + lh * 1.5;
      photoIn(ctx, B, photo, px, py, pw, ph, { shape, zoom: zoomOf(anim) });
      const lgTop = (S.logoPos || 'tl')[0] === 't';
      logoRule(ctx, B, C.bg, wide ? W - pw - m : W, H, m, (wide ? W - pw - m * 2 : W) * 0.4, lh * 0.8, anim);
      if (wide) copyBlock(ctx, B, spec, m, m + (lgTop ? lh * 1.5 : 0), W - pw - m * 3, H - m * 2 - lh * 1.6, C, { ...co, max: u * 8.5, valign: 'center' });
      else copyBlock(ctx, B, spec, m, py + ph + u * 4, W - m * 2, H - (py + ph + u * 4) - m - (lgTop ? 0 : lh * 1.5), C, { ...co, max: u * 7.5, valign: 'top', maxLines: 3, noCta: !lgTop && !tall });
      break;
    }
    case 'split': {
      const side = wide;
      const pw = side ? W * 0.5 : W, ph = side ? H : H * (tall ? 0.52 : 0.5);
      const fr = S.photoShape === 'full' ? 'full' : 'full';
      photoIn(ctx, B, photo, side ? W - pw : 0, 0, pw, ph, { shape: fr, zoom: zoomOf(anim) });
      const px = 0, py = side ? 0 : ph, pw2 = side ? W - pw : W, ph2 = side ? H : H - ph;
      ctx.fillStyle = C.bg; ctx.fillRect(px, py, pw2, ph2);
      motif(ctx, B, px + pw2 * 0.55, py + ph2 * 0.55, pw2 * 0.45, ph2 * 0.45, C, 0.9);
      const lgH = lh * 0.85;
      logoAt(ctx, B, C.bg, S.align === 'center' ? px + (pw2 - pw2 * 0.4) / 2 : px + m, py + ph2 - m - lgH, pw2 * 0.4, lgH, S.align === 'center' ? 0.5 : 0, 1, anim, H);
      copyBlock(ctx, B, spec, px + m, py + m, pw2 - m * 2, ph2 - m * 2.6 - lgH, C, { ...co, max: u * (side ? 8 : 8.5), noSub: !side && ph2 < H * 0.45 && !tall });
      break;
    }
    case 'statement': {
      const q = u * 26;
      motif(ctx, B, W * 0.55, H * 0.55, W * 0.45, H * 0.45, C, 0.5, 3);
      ctx.save(); ctx.globalAlpha = 0.9 * (anim ? reveal(anim, 0).a : 1);
      text(ctx, '“', S.align === 'center' ? W / 2 : m - u, m * 0.4, { fam: B.F.h, size: q, weight: 700, color: C.acc, align: S.align === 'center' ? 'center' : 'left' });
      ctx.restore();
      copyBlock(ctx, B, { ...spec, tag: '', cta: '' }, m, m + q * 0.62, W - m * 2, H - m * 2 - q * 0.62 - lh * 1.6, C, { ...co, max: u * 8.5, maxLines: 6, noTag: true });
      logoAt(ctx, B, C.bg, S.align === 'center' ? (W - W * 0.3) / 2 : m, H - m - lh * 0.8, W * 0.3, lh * 0.8, S.align === 'center' ? 0.5 : 0, 1, anim, H);
      break;
    }
    case 'product': {
      motif(ctx, B, 0, 0, W, H, C, 0.55);
      const d = tall ? W * 0.74 : wide ? H * 0.74 : min * 0.56;
      const lTop = (S.logoPos || 'tl')[0] === 't' && !(wide && (S.logoPos || 'tl')[1] === 'l');
      const cx = wide ? W * 0.72 : W / 2, cy = wide ? H / 2 : Math.max(tall ? H * 0.34 : H * 0.36, (lTop ? m + lh * 1.3 : m * 0.6) + d / 2 + u * 2);
      const shape = S.photoShape === 'full' || S.photoShape === 'framed' ? 'circle' : S.photoShape;
      ctx.fillStyle = mix(C.bg, '#FFFFFF', 0.2);
      photoIn(ctx, B, photo, cx - d / 2, cy - d / 2, d, d, { shape, zoom: zoomOf(anim) });
      if (shape === 'circle') { ctx.lineWidth = u * 1.2; ctx.strokeStyle = C.acc; ctx.beginPath(); ctx.arc(cx, cy, d / 2 + u * 1.6, 0, Math.PI * 2); ctx.stroke(); }
      logoRule(ctx, B, C.bg, wide ? W * 0.5 : W, H, m, W * 0.3, lh * 0.85, anim);
      if (wide) copyBlock(ctx, B, spec, m, m + lh * 1.6, W * 0.46 - m, H - m * 2 - lh * 1.6, C, { ...co, max: u * 9, valign: 'center' });
      else { const lb = (S.logoPos || 'tl')[0] === 'b'; copyBlock(ctx, B, spec, m, cy + d / 2 + u * 6, W - m * 2, H - (cy + d / 2 + u * 6) - m - (lb ? lh * 1.5 : 0), C, { ...co, align: 'center', max: u * 8, noSub: !tall, noCta: lb && !tall }); }
      break;
    }
    case 'frame': {
      const f = u * (S.margins === 'generous' ? 6 : S.margins === 'tight' ? 3 : 4.5);
      const bandH = tall ? H * 0.34 : H * 0.3;
      photoIn(ctx, B, photo, f, f, W - f * 2, H - f * 2 - bandH, { shape: S.photoShape === 'rounded' || S.photoShape === 'arch' ? S.photoShape : 'full', zoom: zoomOf(anim) });
      motif(ctx, B, 0, H - bandH - f, W, bandH + f, C, 0.5);
      logoAt(ctx, B, C.bg, W - f - W * 0.26, H - f - lh * 0.75, W * 0.26, lh * 0.75, 1, 1, anim, H);
      copyBlock(ctx, B, spec, f * 1.6, H - bandH - f + u * 3, W * (wide ? 0.62 : 0.66), bandH - u * 3, C, { ...co, max: u * 6.5, maxLines: 2, noSub: true, noTag: true, align: 'left' });
      break;
    }
    case 'announce': {
      motif(ctx, B, 0, 0, W, H, C, 0.8);
      const s = { ...spec, tag: spec.tag || (S.accent === 'none' ? '' : 'New') };
      const boxW = W - m * 2.4, boxH = H * (tall ? 0.5 : 0.62);
      copyBlock(ctx, B, s, m * 1.2, (H - boxH) / 2, boxW, boxH, C, { ...co, align: 'center', max: u * 10.5, valign: 'center', keepCta: true });
      logoAt(ctx, B, C.bg, W / 2 - W * 0.18, (S.logoPos || 'bc')[0] === 't' ? m : H - m - lh * 0.8, W * 0.36, lh * 0.8, 0.5, (S.logoPos || 'bc')[0] === 't' ? 0 : 1, anim, H);
      break;
    }
    default: { // type
      motif(ctx, B, W * 0.45, 0, W * 0.55, H * 0.55, C, 1);
      const top = logoRule(ctx, B, C.bg, W, H, m, W * 0.36, lh, anim) === 'top';
      const boxH = H * (tall ? 0.48 : 0.58);
      copyBlock(ctx, B, spec, m, top ? H - m - boxH : m, W - m * 2, boxH, C, { ...co, max: u * 12, valign: top ? 'bottom' : 'top' });
    }
  }
  if (S.motif === 'corners') motif(ctx, B, 0, 0, W, H, C, 1);
  ctx.restore();
}

// ---------- the brand's own designs (designs.js) ----------
// the brand's design for a layout key; old arrangement names (saved posts, video and spot scenes) map to the nearest kind
const LEGACY_KIND = { photo: 'photo', split: 'split', band: 'split', frame: 'split', inset: 'card', product: 'card', type: 'type', statement: 'statement', announce: 'announce' };
export function designFor(S, layout, hasPhoto = true) {
  const ds = S && S.designs;
  if (!ds || !ds.length) return null;
  let d = ds.find((x) => x.id === layout);
  if (!d && LEGACY_KIND[layout]) {
    const k = LEGACY_KIND[layout];
    d = ds.find((x) => x.kind === k) || (['photo', 'split', 'card'].includes(k) ? ds.find((x) => x.square.photo) : ds.find((x) => !x.square.photo));
  }
  d = d || ds[0];
  if (d.square.photo && !hasPhoto) {
    // no picture: the brand's nearest design without one (a statement stays a statement)
    d = ds.find((x) => !x.square.photo && x.kind === (d.kind === 'statement' ? 'statement' : 'type')) || ds.find((x) => !x.square.photo) || d;
  }
  return d;
}
// the layouts to offer in pickers: the brand's own designs, or the arrangements for an older project
export function layoutList(B) {
  const S = SOf(B);
  return S.designs && S.designs.length ? S.designs.map((d) => [d.id, d.name]) : LAYOUTS.filter(([k]) => S.layouts.includes(k));
}
const logoBgCache = new WeakMap();
const readable = (bg, P) => (contrast(bg, '#FFFFFF') >= contrast(bg, P.ink) ? '#FFFFFF' : P.ink);
function drawDesign(ctx, B, d, spec, W, H, o = {}) {
  const P = B.P, S = SOf(B), photo = o.photo || null, anim = o.anim, ar = W / H, min = Math.min(W, H), u = min / 100;
  const v = ar > 1.25 ? d.wide : ar < 0.8 ? d.tall : d.square;
  const R = (b) => b && [b[0] * W, b[1] * H, b[2] * W, b[3] * H];
  const col = (r) => P[r] || P.primary;
  const bg = col(d.bg);
  const m = min * marginOf(S);
  ctx.save();
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  if (d.motif && S.motif !== 'none' && B.device !== 'none') device(ctx, B.device, W * 0.5, H * 0.5, W * 0.5, H * 0.5, [mix(bg, readable(bg, P), 0.1), mix(bg, P.accent, 0.4)], S.motifAmount === 'bold' ? 0.9 : 0.5, 2);
  const pb = photo ? R(v.photo) : null, tb = R(v.text), nb = R(v.panel);
  if (pb) {
    photoIn(ctx, B, photo, pb[0], pb[1], pb[2], pb[3], { shape: d.photoShape === 'rect' ? 'full' : d.photoShape, radius: d.photoRadius * Math.min(pb[2], pb[3]), zoom: zoomOf(anim), anim });
    if (d.scrim && !nb) {
      const low = tb[1] + tb[3] / 2 > pb[1] + pb[3] / 2;
      scrim(ctx, pb[0], low ? tb[1] - tb[3] * 0.5 : pb[1], pb[2], low ? pb[1] + pb[3] - (tb[1] - tb[3] * 0.5) : tb[1] + tb[3] * 1.4 - pb[1], P.ink, low ? 0 : 0.85, low ? 0.85 : 0);
    }
  }
  if (nb) {
    const pr = reveal(anim, 0);
    withAlpha(ctx, anim ? Math.max(0.0001, pr.a) : 1, 0, H, () => { ctx.fillStyle = col(d.panelFill); rr(ctx, nb[0], nb[1], nb[2], nb[3], d.panelRadius * Math.min(nb[2], nb[3])); ctx.fill(); });
  }
  for (const l of d.lines) {
    const t = Math.max(2, l.weight * min);
    ctx.fillStyle = col(l.color);
    if (l.edge === 'top') ctx.fillRect(0, 0, W, t); else if (l.edge === 'bottom') ctx.fillRect(0, H - t, W, t);
    else if (l.edge === 'left') ctx.fillRect(0, 0, t, H); else ctx.fillRect(W - t, 0, t, H);
  }
  // what is under the words and the logo decides their colours
  const inBox = (b, x, y) => b && x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
  const underAt = (x, y) => (inBox(nb, x, y) ? col(d.panelFill) : inBox(pb, x, y) ? P.ink : bg);
  const under = underAt(tb[0] + tb[2] / 2, tb[1] + tb[3] / 2);
  const fg = readable(under, P);
  const acc = [col(d.accent), P.primary, P.secondary, P.accent].find((c) => contrast(c, under) >= 2.6) || fg;
  const C = { bg: under, fg, sub: mix(fg, under, 0.22), acc, onAcc: onColor(acc, P.ink), dev: [mix(under, fg, 0.1), mix(under, P.accent, 0.4)] };
  let [tx, ty, tw, th] = tb;
  if (d.quote) {
    const q = Math.min(u * 24, th * 0.5);
    ctx.save(); ctx.globalAlpha *= anim ? reveal(anim, 0).a : 1;
    text(ctx, '“', d.align === 'center' ? tx + tw / 2 : tx - u, ty - q * 0.1, { fam: B.F.h, size: q, weight: 700, color: C.acc, align: d.align === 'center' ? 'center' : 'left' });
    ctx.restore();
    ty += q * 0.62; th -= q * 0.62;
  }
  // the logo where this design puts it
  const lh = Math.max(u * 6, min * 0.075), lw = Math.min(W * d.logoSize, min * 0.42);
  const ax = d.logo[1] === 'l' ? 0 : d.logo[1] === 'r' ? 1 : 0.5, top = d.logo[0] === 't';
  let lx = ax === 0 ? m : ax === 1 ? W - m - lw : (W - lw) / 2, ly = top ? m : H - m - lh;
  if (nb && lx < nb[0] + nb[2] && lx + lw > nb[0] && ly < nb[1] + nb[3] && ly + lh > nb[1]) {
    // on a panel: keep the logo inside the panel's padding
    const pad = Math.min(nb[2], nb[3]) * 0.09;
    lx = Math.min(Math.max(lx, nb[0] + pad), nb[0] + nb[2] - pad - lw);
    ly = Math.min(Math.max(ly, nb[1] + pad), nb[1] + nb[3] - pad - lh);
  }
  // 19 Dec (client: composition): the words never run under the logo; the text box gives way above or below it
  if (lx < tx + tw && lx + lw > tx && ly < ty + th && ly + lh > ty) {
    const gap = u * 2.5;
    if (ly + lh / 2 < ty + th / 2) { const ny = ly + lh + gap; th -= ny - ty; ty = ny; } else th = ly - gap - ty;
    th = Math.max(th, u * 10);
  }
  copyBlock(ctx, B, d.quote ? { ...spec, tag: '', cta: '' } : spec, tx, ty, tw, th, C, { u, anim, H, align: d.align, valign: d.valign, max: u * (d.kind === 'type' ? 12 : 10), maxLines: d.kind === 'statement' ? 6 : 4, noTag: d.quote });
  const cx = lx + lw * (ax === 1 ? 0.8 : ax === 0 ? 0.2 : 0.5), cy = ly + lh / 2;
  let lbg = underAt(cx, cy);
  const lkey = `${d.id}|${W}|${H}`, lcache = photo && (logoBgCache.get(photo) || logoBgCache.set(photo, new Map()).get(photo));
  if (lcache && lcache.has(lkey)) lbg = lcache.get(lkey);
  else if (inBox(pb, cx, cy) && !inBox(nb, cx, cy)) {
    // on a photo: measure what is really behind the logo (once per photo and size), so a light sky gets the dark logo
    try {
      const t = ctx.getTransform(), sx = Math.max(0, Math.round(t.a * lx + t.e)), sy = Math.max(0, Math.round(t.d * ly + t.f));
      const d = ctx.getImageData(sx, sy, Math.max(1, Math.round(lw * t.a)), Math.max(1, Math.round(lh * t.d))).data;
      let r = 0, g = 0, bl = 0, n = 0, l2 = 0;
      for (let i = 0; i < d.length; i += 16) { r += d[i]; g += d[i + 1]; bl += d[i + 2]; const L = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; l2 += L * L; n++; }
      if (n) {
        lbg = '#' + [r, g, bl].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('');
        const mean = (r * 0.3 + g * 0.59 + bl * 0.11) / n;
        if (Math.sqrt(Math.max(0, l2 / n - mean * mean)) > 42) lbg = 'busy:' + lbg;   // light and dark both behind the logo
      }
    } catch (e) { /* keep the guess */ }
    if (lcache) lcache.set(lkey, lbg);
  }
  const busy = typeof lbg === 'string' && lbg.startsWith('busy:');
  if (busy) lbg = lbg.slice(5);
  if (inBox(pb, cx, cy) && !inBox(nb, cx, cy) && (busy || (contrast('#FFFFFF', lbg) < 4.5 && contrast(P.ink, lbg) < 4.5))) {
    // 19 Dec: a busy, mid-tone photo behind the logo: a soft shade from the corner so the white logo reads
    const rx = lx + lw * (ax === 1 ? 0.75 : ax === 0 ? 0.25 : 0.5), rad = Math.max(lw, lh * 3) * 0.95;
    const g = ctx.createRadialGradient(rx, cy, 0, rx, cy, rad);
    g.addColorStop(0, rgba(P.ink, 0.62)); g.addColorStop(0.55, rgba(P.ink, 0.35)); g.addColorStop(1, rgba(P.ink, 0));
    ctx.save(); ctx.beginPath(); ctx.rect(pb[0], pb[1], pb[2], pb[3]); ctx.clip(); ctx.fillStyle = g; ctx.fillRect(rx - rad, cy - rad, rad * 2, rad * 2); ctx.restore();
    lbg = P.ink;
  }
  logoAt(ctx, B, lbg, lx, ly, lw, lh, ax, top ? 0 : 1, anim, H);
  ctx.restore();
}

// Wide and tall ad sizes (leaderboards, mobile banners, skyscrapers).
function drawBanner(ctx, B, spec, W, H, o) {
  const P = B.P, photo = o.photo, S = SOf(B), C = colorsFor(B, spec.theme === 'photo' ? 'brand' : spec.theme || S.themes[0]), F = B.F;
  const head = caseOf(S, spec.headline || ''), hw = weightOf(S), tr = trackOf(S);
  ctx.save();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  if (W / H > 2.6) {
    const pad = H * 0.16;
    let x = pad;
    if (photo && W / H < 9 && W >= 600) { const pw = H * 1.3; photoIn(ctx, B, photo, 0, 0, pw, H); x = pw + pad; }
    motif(ctx, B, W * 0.6, 0, W * 0.4, H, C, 0.6);
    const lw = Math.min(W * 0.16, H * 2.6);
    const lr = contain(ctx, logoOn(B, C.bg), x, pad, lw, H - pad * 2, 0, 0.5);
    x = lr.x + lr.w + pad * 1.4;
    let ctaW = 0;
    if (spec.cta) {
      const s = Math.max(9, Math.min(H * 0.2, W * 0.032, 18));
      ctx.font = `700 ${s}px ${F.b}`;
      ctaW = Math.min(W * 0.28, ctx.measureText(spec.cta).width + s * 2.2);
      ctaAt(ctx, B, spec.cta, W - pad - ctaW, (H - s * 2.5) / 2, ctaW, s, C);
    }
    const maxW = W - x - pad * 2 - ctaW;
    const size = fit(ctx, head, { fam: F.h, weight: hw, max: H * 0.38, min: 9, maxW, maxH: H - pad * 1.6, lh: 1.05, maxLines: 2, tracking: tr });
    const lines = Math.min(2, Math.ceil((ctx.measureText(head).width || 1) / maxW));
    text(ctx, head, x, (H - (lines * size * 1.05)) / 2, { fam: F.h, size, weight: hw, color: C.fg, maxW, lh: 1.05, maxLines: 2, tracking: tr });
  } else {
    const pad = W * 0.1;
    const lr = contain(ctx, logoOn(B, C.bg), pad, pad, W - pad * 2, W * 0.32, 0.5, 0);
    let y = lr.y + lr.h + pad;
    if (photo) { const ph = Math.min(H * 0.36, W * 1.1); photoIn(ctx, B, photo, 0, y, W, ph); y += ph + pad; }
    else { motif(ctx, B, 0, H * 0.55, W, H * 0.45, C, 0.7); y += pad; }
    copyBlock(ctx, B, spec, pad, y, W - pad * 2, H - y - pad, C, { u: W / 100 * 1.4, max: W * 0.16, align: 'center', maxLines: 5, valign: 'center', keepCta: true, density: 'rich' });
  }
  ctx.restore();
}

export const SIZES = {
  square: { W: 1080, H: 1080, label: 'Square 1:1' },
  portrait: { W: 1080, H: 1350, label: 'Portrait 4:5' },
  story: { W: 1080, H: 1920, label: 'Story and reel 9:16' },
  landscape: { W: 1200, H: 628, label: 'Link post 1.91:1' },
};

// Ideas for posts. AI when a writer is set, otherwise built from the brief. Never invents prices, discounts or reviews.
export async function postIdeas(B, n = 9, extra = '') {
  const b = B.brief, S = SOf(B);
  try {
    const j = await aiText({
      json: true, purpose: 'volume', task: `${n} social posts`,
      system: 'You are the senior copywriter at a creative studio. You write short, specific social copy in the brand\'s voice. Never invent prices, discounts, awards, numbers, statistics, testimonials or reviews. Use only facts from the brief.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location, website: b.contact && b.contact.website })}\n${extra}\nTHE BRAND'S LOOK AND FEEL RULES (follow them):\n${styleBrief(S)}\nWrite ${n} different social posts as JSON {"posts":[...]}. Each post: {"headline": max 7 words, "sub": max 16 words, "cta": max 3 words, "tag": one word or "", "layout": one of ${S.designs && S.designs.length ? S.designs.map((d) => `${d.id} (${d.name}${d.use ? `; suits ${d.use}` : `; ${d.kind}`}${d.square.photo ? '; with a photo' : '; words only'})`).join(', ') : S.layouts.join(', ')}, "theme": one of ${S.themes.join(', ')} (the first is the brand's main background: use it most), "caption": the post caption, max 45 words, with up to 3 hashtags}. Plan each design as the brand's designer would: pick the layout that suits the message; use every layout at least once and mix them; most posts should show a photo. A statement layout suits a value or belief, photo layouts suit offers and stories, an announcement suits news.`,
    });
    const posts = (j.posts || []).filter((x) => x && x.headline).slice(0, n).map((x) => clean(x, S));
    if (posts.length) return { posts, by: 'ai' };
  } catch (e) { if (!(e instanceof NoAI) && !e.noAI) noteFallback(e); }
  return { posts: rulesIdeas(B, n), by: 'rules' };
}
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().split(' ').slice(0, n).join(' ');
function clean(p, S) {
  const L = S ? S.layouts : LAYOUTS.map((l) => l[0]), T = S ? S.themes : ['brand', 'light', 'dark'];
  return { headline: clip(p.headline, 9), sub: clip(p.sub, 20), cta: clip(p.cta, 4), tag: clip(p.tag, 2), layout: L.includes(p.layout) ? p.layout : L.includes('type') ? 'type' : L[0], theme: T.includes(p.theme) ? p.theme : T[0], caption: String(p.caption || '').slice(0, 400) };
}
function rulesIdeas(B, n) {
  const S = SOf(B), b = B.brief, offers = (b.offers || []).filter(Boolean), values = (b.values || []).filter(Boolean);
  const web = String((b.contact && b.contact.website) || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
  const cta = web ? 'Visit us' : b.contact && b.contact.phone ? 'Call us' : 'Find out more';
  const out = [];
  const lay = S.layouts, th = S.themes;
  const pick = (want) => (lay.includes(want) ? want : lay[out.length % lay.length]);
  out.push({ headline: b.tagline || b.name, sub: b.summary || '', cta, tag: '', layout: pick('photo'), theme: th[0] });
  offers.forEach((o) => out.push({ headline: o, sub: b.summary ? clip(b.summary, 16) : `From ${b.name}`, cta, tag: '', layout: lay[out.length % lay.length], theme: th[out.length % 4 === 3 ? 1 : 0] }));
  values.forEach((v) => out.push({ headline: `${v[0].toUpperCase()}${v.slice(1)} comes first.`, sub: b.name, cta: '', tag: '', layout: pick('statement'), theme: th[out.length % 2] }));
  if (b.location) out.push({ headline: `Find us in ${b.location}`, sub: b.contact.address || '', cta, tag: '', layout: pick('frame'), theme: th[1] });
  out.push({ headline: `Meet ${b.name}`, sub: b.audience ? clip(b.audience, 16) : b.summary || '', cta, tag: 'Hello', layout: pick('announce'), theme: th[0] });
  while (out.length < n) out.push({ ...out[out.length % Math.max(1, out.length)], theme: th[out.length % 3] });
  return out.slice(0, n).map((p) => ({ ...clean(p, S), caption: [p.headline, p.sub].filter(Boolean).map((x) => x.replace(/[.!?\s]+$/, '')).join('. ') + '.' }));
}
