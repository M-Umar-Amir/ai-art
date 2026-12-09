// The shared layout engine: one function draws a post, a story, a banner or a video frame at any size.
// Pictures come from the client, free stock or an optional AI image; the logo and every word are drawn here.
import { assetImage } from './store.js';
import { text, fit, cover, contain, rr, device, logoOn, mix, rgba, onColor, contrast, tint } from './kit.js';
import { aiText, NoAI, noteFallback } from './providers.js';

export const LAYOUTS = [
  ['photo', 'Photo with headline'], ['split', 'Photo and panel'], ['type', 'Bold type'], ['statement', 'Statement'],
  ['product', 'Product spotlight'], ['frame', 'Framed photo'], ['announce', 'Announcement'],
];
export const THEMES = [['brand', 'Brand colour'], ['light', 'Light'], ['dark', 'Dark']];
export const needsPhoto = (layout) => ['photo', 'split', 'product', 'frame'].includes(layout);

// The picture for a post: an AI background (spec.bg), a chosen photo (spec.photo = asset id) or the n-th brand photo.
export async function postPhoto(B, spec, n = 0) {
  if (spec.bg) { const im = await assetImage(spec.bg); if (im) return im; }
  if (spec.photo) { const p = B.photos.find((x) => x._asset === spec.photo); if (p) return p; const im = await assetImage(spec.photo); if (im) return im; }
  return B.photos.length ? B.photos[n % B.photos.length] : null;
}

const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
// anim: { time, dur } for video frames; without it everything is fully shown.
function reveal(anim, i) {
  if (!anim) return { a: 1, dy: 0 };
  const k = ease((anim.time - 0.2 - i * 0.16) / 0.55);
  return { a: k, dy: (1 - k) * 0.035 };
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

// Headline, sub-line and call to action stacked inside a box. Returns the height used.
function copyBlock(ctx, B, spec, x, y, w, h, C, o = {}) {
  if (o.valign && o.valign !== 'top') {
    // measure first (drawn invisibly), then place the block at the bottom or centre of its box
    ctx.save(); ctx.globalAlpha = 0;
    const used = copyBlock(ctx, B, spec, x, y, w, h, C, { ...o, valign: 'top', anim: null });
    ctx.restore();
    const free = Math.max(0, h - used);
    return copyBlock(ctx, B, spec, x, y + (o.valign === 'center' ? free / 2 : free), w, h - free, C, { ...o, valign: 'top' }) + free;
  }
  const F = B.F, u = o.u, align = o.align || 'left', ax = align === 'center' ? x + w / 2 : x;
  const anim = o.anim, H = o.H;
  let cy = y;
  const hasSub = !!spec.sub && !o.noSub, hasCta = !!spec.cta && !o.noCta;
  if (spec.tag && !o.noTag) {
    const r = reveal(anim, 0);
    withAlpha(ctx, r.a, r.dy, H, () => {
      const s = u * 2.3;
      ctx.font = `700 ${s}px ${F.b}`;
      ctx.letterSpacing = '0.12em';
      const tw = ctx.measureText(spec.tag.toUpperCase()).width + s * 1.6;
      const tx = align === 'center' ? ax - tw / 2 : x;
      ctx.fillStyle = C.acc; rr(ctx, tx, cy, tw, s * 2, s); ctx.fill();
      ctx.letterSpacing = '0px';
      text(ctx, spec.tag.toUpperCase(), tx + tw / 2, cy + s * 0.52, { fam: F.b, size: s, weight: 700, color: C.onAcc, align: 'center', tracking: 0.12 });
    });
    cy += u * 2.3 * 2 + u * 2.5;
  }
  const headH = h - (cy - y) - (hasSub ? u * 12 : 0) - (hasCta ? u * 10 : 0);
  const size = fit(ctx, spec.headline || '', { fam: F.h, weight: 700, max: o.max || u * 11, min: u * 3.2, maxW: w, maxH: Math.max(u * 6, headH), lh: 1.08, maxLines: o.maxLines || 4 });
  const r1 = reveal(anim, 1);
  const hh = withAlpha(ctx, r1.a, r1.dy, H, () => text(ctx, spec.headline || '', ax, cy, { fam: F.h, size, weight: 700, color: C.fg, maxW: w, lh: 1.08, align, maxLines: o.maxLines || 4 }));
  cy += (hh.h || size) + u * 2.4;
  if (hasSub) {
    const ss = Math.min(size * 0.48, u * 4.4);
    const r2 = reveal(anim, 2);
    const sh = withAlpha(ctx, r2.a, r2.dy, H, () => text(ctx, spec.sub, ax, cy, { fam: F.b, size: Math.max(ss, u * 3.2), weight: 400, color: C.sub, maxW: w, lh: 1.35, align, maxLines: 3 }));
    cy += (sh.h || ss) + u * 3.2;
  }
  if (hasCta) {
    const r3 = reveal(anim, 3);
    withAlpha(ctx, r3.a, r3.dy, H, () => {
      const s = u * 3.5;
      ctx.font = `700 ${s}px ${F.b}`;
      const tw = Math.min(w, ctx.measureText(spec.cta).width + s * 2.6);
      const tx = align === 'center' ? ax - tw / 2 : x;
      ctx.fillStyle = C.acc; rr(ctx, tx, cy, tw, s * 2.5, s * 1.25); ctx.fill();
      text(ctx, spec.cta, tx + tw / 2, cy + s * 0.78, { fam: F.b, size: s, weight: 700, color: C.onAcc, align: 'center', maxW: tw - s, maxLines: 1 });
    });
    cy += u * 3.5 * 2.5;
  }
  return cy - y;
}
function logoAt(ctx, B, bg, x, y, w, h, ax = 0, ay = 0, anim, H, prefer) {
  const r = reveal(anim, 4);
  return withAlpha(ctx, anim ? Math.max(r.a, Math.min(1, anim.time / 0.4)) : 1, 0, H, () => contain(ctx, logoOn(B, bg, prefer), x, y, w, h, ax, ay));
}
function scrim(ctx, x, y, w, h, color, from = 0, to = 0.82) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, rgba(color, from)); g.addColorStop(0.45, rgba(color, (from + to) * 0.45)); g.addColorStop(1, rgba(color, to));
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
}
const zoomOf = (anim) => (anim ? 1.02 + 0.07 * Math.min(1, anim.time / Math.max(1, anim.dur)) : 1);

// The one drawing function. spec: { layout, theme, headline, sub, cta, tag }; o: { photo, anim }
export function drawPost(ctx, B, spec, W, H, o = {}) {
  const P = B.P, photo = o.photo || null, anim = o.anim;
  const ar = W / H, min = Math.min(W, H);
  if (ar > 2.6 || ar < 0.42) return drawBanner(ctx, B, spec, W, H, o);
  const u = min / 100, m = min * 0.075;
  const layout = needsPhoto(spec.layout) && !photo ? 'type' : spec.layout || 'type';
  const C = colorsFor(B, spec.theme || 'brand');
  const tall = ar < 0.8, wide = ar > 1.25;
  const lh = Math.max(u * 6, min * 0.075);
  ctx.save();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const co = { u, anim, H };
  switch (layout) {
    case 'photo': {
      cover(ctx, photo, 0, 0, W, H, zoomOf(anim));
      scrim(ctx, 0, H * (tall ? 0.38 : 0.28), W, H * (tall ? 0.62 : 0.72), P.ink, 0, 0.86);
      scrim(ctx, 0, 0, W, H * 0.22, P.ink, 0.42, 0);
      logoAt(ctx, B, P.ink, m, m, W * 0.34, lh, 0, 0, anim, H);
      const Cw = { ...C, fg: '#FFFFFF', sub: 'rgba(255,255,255,0.86)', acc: colorsFor(B, 'brand').acc === P.onPrimary ? P.primary : P.accent };
      Cw.onAcc = onColor(Cw.acc, P.ink);
      const boxH = H * (tall ? 0.36 : 0.44);
      copyBlock(ctx, B, spec, m, H - m - boxH, W * (wide ? 0.62 : 1) - m * (wide ? 1 : 2), boxH, Cw, { ...co, max: u * (tall ? 9 : 10), valign: 'bottom' });
      break;
    }
    case 'split': {
      const side = wide;
      const pw = side ? W * 0.5 : W, ph = side ? H : H * (tall ? 0.52 : 0.5);
      cover(ctx, photo, side ? W - pw : 0, 0, pw, ph, zoomOf(anim));
      const px = side ? 0 : 0, py = side ? 0 : ph, pw2 = side ? W - pw : W, ph2 = side ? H : H - ph;
      ctx.fillStyle = C.bg; ctx.fillRect(px, py, pw2, ph2);
      device(ctx, B.device, px + pw2 * 0.55, py + ph2 * 0.55, pw2 * 0.45, ph2 * 0.45, C.dev, 0.9);
      const lgH = lh * 0.85;
      logoAt(ctx, B, C.bg, px + m, py + ph2 - m - lgH, pw2 * 0.4, lgH, 0, 1, anim, H);
      copyBlock(ctx, B, spec, px + m, py + m, pw2 - m * 2, ph2 - m * 2.6 - lgH, C, { ...co, max: u * (side ? 8 : 8.5), noSub: !side && ph2 < H * 0.45 && !tall });
      break;
    }
    case 'statement': {
      ctx.fillStyle = spec.theme === 'brand' ? C.bg : C.bg; ctx.fillRect(0, 0, W, H);
      const q = u * 26;
      ctx.save(); ctx.globalAlpha = 0.9 * (anim ? reveal(anim, 0).a : 1);
      text(ctx, '“', m - u, m * 0.4, { fam: B.F.h, size: q, weight: 700, color: C.acc });
      ctx.restore();
      copyBlock(ctx, B, { ...spec, tag: '', cta: '' }, m, m + q * 0.62, W - m * 2, H - m * 2 - q * 0.62 - lh * 1.6, C, { ...co, max: u * 8.5, maxLines: 6 });
      logoAt(ctx, B, C.bg, m, H - m - lh * 0.8, W * 0.3, lh * 0.8, 0, 1, anim, H);
      break;
    }
    case 'product': {
      device(ctx, B.device, 0, 0, W, H, C.dev, 0.55);
      const d = tall ? W * 0.74 : wide ? H * 0.74 : min * 0.56;
      const cx = wide ? W * 0.72 : W / 2, cy = wide ? H / 2 : tall ? H * 0.34 : H * 0.36;
      ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, d / 2, 0, Math.PI * 2); ctx.closePath();
      ctx.fillStyle = mix(C.bg, '#FFFFFF', 0.2); ctx.fill(); ctx.clip();
      cover(ctx, photo, cx - d / 2, cy - d / 2, d, d, zoomOf(anim));
      ctx.restore();
      ctx.lineWidth = u * 1.2; ctx.strokeStyle = C.acc; ctx.beginPath(); ctx.arc(cx, cy, d / 2 + u * 1.6, 0, Math.PI * 2); ctx.stroke();
      logoAt(ctx, B, C.bg, m, m, W * 0.3, lh * 0.85, 0, 0, anim, H);
      if (wide) copyBlock(ctx, B, spec, m, m + lh * 1.6, W * 0.46 - m, H - m * 2 - lh * 1.6, C, { ...co, max: u * 9 });
      else copyBlock(ctx, B, spec, m, cy + d / 2 + u * 6, W - m * 2, H - (cy + d / 2 + u * 6) - m, C, { ...co, align: 'center', max: u * 8, noSub: !tall });
      break;
    }
    case 'frame': {
      const f = u * 4.5;
      const bandH = tall ? H * 0.34 : wide ? H * 0.3 : H * 0.3;
      cover(ctx, photo, f, f, W - f * 2, H - f * 2 - bandH, zoomOf(anim));
      device(ctx, B.device, 0, H - bandH - f, W, bandH + f, C.dev, 0.5);
      logoAt(ctx, B, C.bg, W - f - W * 0.26, H - f - lh * 0.75, W * 0.26, lh * 0.75, 1, 1, anim, H);
      copyBlock(ctx, B, spec, f * 1.6, H - bandH - f + u * 3, W * (wide ? 0.62 : 0.66), bandH - u * 3, C, { ...co, max: u * 6.5, maxLines: 2, noSub: true, noTag: true });
      break;
    }
    case 'announce': {
      device(ctx, B.device, 0, 0, W, H, C.dev, 0.8);
      ctx.fillStyle = rgba(C.bg, 0.0); ctx.fillRect(0, 0, W, H);
      const s = { ...spec, tag: spec.tag || 'New' };
      const boxW = W - m * 2.4, boxH = H * (tall ? 0.5 : 0.62);
      copyBlock(ctx, B, s, m * 1.2, (H - boxH) / 2, boxW, boxH, C, { ...co, align: 'center', max: u * 10.5, valign: 'center' });
      logoAt(ctx, B, C.bg, W / 2 - W * 0.18, H - m - lh * 0.8, W * 0.36, lh * 0.8, 0.5, 1, anim, H);
      break;
    }
    default: { // type
      device(ctx, B.device, W * 0.45, 0, W * 0.55, H * 0.55, C.dev, 1);
      logoAt(ctx, B, C.bg, m, m, W * 0.36, lh, 0, 0, anim, H);
      const boxH = H * (tall ? 0.48 : 0.58);
      copyBlock(ctx, B, spec, m, H - m - boxH, W - m * 2, boxH, C, { ...co, max: u * 12, valign: 'bottom' });
    }
  }
  ctx.restore();
}

// Wide and tall ad sizes (leaderboards, mobile banners, skyscrapers).
function drawBanner(ctx, B, spec, W, H, o) {
  const P = B.P, photo = o.photo, C = colorsFor(B, spec.theme === 'photo' ? 'brand' : spec.theme || 'brand'), F = B.F;
  ctx.save();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  if (W / H > 2.6) {
    const pad = H * 0.16;
    let x = pad;
    if (photo && W / H < 9 && W >= 600) { const pw = H * 1.3; cover(ctx, photo, 0, 0, pw, H); x = pw + pad; }
    device(ctx, B.device, W * 0.6, 0, W * 0.4, H, C.dev, 0.6);
    const lw = Math.min(W * 0.16, H * 2.6);
    const lr = contain(ctx, logoOn(B, C.bg), x, pad, lw, H - pad * 2, 0, 0.5);
    x = lr.x + lr.w + pad * 1.4;
    let ctaW = 0;
    if (spec.cta) {
      const s = Math.max(9, Math.min(H * 0.2, W * 0.032, 18));
      ctx.font = `700 ${s}px ${F.b}`;
      ctaW = Math.min(W * 0.28, ctx.measureText(spec.cta).width + s * 2.2);
      const ch = Math.min(H - pad * 2, s * 2.4);
      ctx.fillStyle = C.acc; rr(ctx, W - pad - ctaW, (H - ch) / 2, ctaW, ch, ch / 2); ctx.fill();
      text(ctx, spec.cta, W - pad - ctaW / 2, (H - s) / 2 - s * 0.04, { fam: F.b, size: s, weight: 700, color: C.onAcc, align: 'center', maxW: ctaW - s, maxLines: 1 });
    }
    const maxW = W - x - pad * 2 - ctaW;
    const size = fit(ctx, spec.headline || '', { fam: F.h, weight: 700, max: H * 0.38, min: 9, maxW, maxH: H - pad * 1.6, lh: 1.05, maxLines: 2 });
    const lines = Math.min(2, Math.ceil((ctx.measureText(spec.headline || '').width || 1) / maxW));
    text(ctx, spec.headline || '', x, (H - (lines * size * 1.05)) / 2, { fam: F.h, size, weight: 700, color: C.fg, maxW, lh: 1.05, maxLines: 2 });
  } else {
    const pad = W * 0.1;
    const lr = contain(ctx, logoOn(B, C.bg), pad, pad, W - pad * 2, W * 0.32, 0.5, 0);
    let y = lr.y + lr.h + pad;
    if (photo) { const ph = Math.min(H * 0.36, W * 1.1); cover(ctx, photo, 0, y, W, ph); y += ph + pad; }
    else { device(ctx, B.device, 0, H * 0.55, W, H * 0.45, C.dev, 0.7); y += pad; }
    copyBlock(ctx, B, spec, pad, y, W - pad * 2, H - y - pad, C, { u: W / 100 * 1.4, max: W * 0.16, align: 'center', maxLines: 5, valign: 'center' });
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
  const b = B.brief;
  try {
    const j = await aiText({
      json: true, purpose: 'volume', task: `${n} social posts`,
      system: 'You are the senior copywriter at a creative studio. You write short, specific social copy in the brand\'s voice. Never invent prices, discounts, awards, numbers, statistics, testimonials or reviews. Use only facts from the brief.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location, website: b.contact && b.contact.website })}\n${extra}\nWrite ${n} different social posts as JSON {"posts":[...]}. Each post: {"headline": max 7 words, "sub": max 16 words, "cta": max 3 words, "tag": one word or "", "layout": one of ${LAYOUTS.map((l) => l[0]).join(', ')}, "theme": one of brand, light, dark, "caption": the post caption, max 45 words, with up to 3 hashtags}. Mix the layouts; use "statement" for a value or belief, "product" and "split" for offers, "announce" for news.`,
    });
    const posts = (j.posts || []).filter((x) => x && x.headline).slice(0, n).map(clean);
    if (posts.length) return { posts, by: 'ai' };
  } catch (e) { if (!(e instanceof NoAI) && !e.noAI) noteFallback(e); }
  return { posts: rulesIdeas(B, n), by: 'rules' };
}
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().split(' ').slice(0, n).join(' ');
function clean(p) {
  const L = LAYOUTS.map((l) => l[0]);
  return { headline: clip(p.headline, 9), sub: clip(p.sub, 20), cta: clip(p.cta, 4), tag: clip(p.tag, 2), layout: L.includes(p.layout) ? p.layout : 'type', theme: ['brand', 'light', 'dark'].includes(p.theme) ? p.theme : 'brand', caption: String(p.caption || '').slice(0, 400) };
}
function rulesIdeas(B, n) {
  const b = B.brief, offers = (b.offers || []).filter(Boolean), values = (b.values || []).filter(Boolean);
  const web = String((b.contact && b.contact.website) || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
  const cta = web ? 'Visit us' : b.contact && b.contact.phone ? 'Call us' : 'Find out more';
  const out = [];
  const lay = ['photo', 'split', 'type', 'statement', 'product', 'frame', 'announce'];
  out.push({ headline: b.tagline || b.name, sub: b.summary || '', cta, tag: '', layout: 'photo', theme: 'brand' });
  offers.forEach((o) => out.push({ headline: o, sub: b.summary ? clip(b.summary, 16) : `From ${b.name}`, cta, tag: '', layout: lay[out.length % lay.length], theme: ['brand', 'light', 'dark'][out.length % 3] }));
  values.forEach((v) => out.push({ headline: `${v[0].toUpperCase()}${v.slice(1)} comes first.`, sub: b.name, cta: '', tag: '', layout: 'statement', theme: out.length % 2 ? 'light' : 'brand' }));
  if (b.location) out.push({ headline: `Find us in ${b.location}`, sub: b.contact.address || '', cta, tag: '', layout: 'frame', theme: 'light' });
  out.push({ headline: `Meet ${b.name}`, sub: b.audience ? clip(b.audience, 16) : b.summary || '', cta, tag: 'Hello', layout: 'announce', theme: 'brand' });
  while (out.length < n) out.push({ ...out[out.length % Math.max(1, out.length)], theme: ['light', 'dark', 'brand'][out.length % 3] });
  return out.slice(0, n).map((p) => ({ ...clean(p), caption: [p.headline, p.sub].filter(Boolean).map((x) => x.replace(/[.!?\s]+$/, '')).join('. ') + '.' }));
}
