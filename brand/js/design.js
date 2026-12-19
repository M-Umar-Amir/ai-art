// Step 2 · Brand design: the brand book (PDF), the template set and a one-page website concept.
import { $, html, raw, esc, ICON, toast, download, textBlob, slug, today, newCanvas, canvasBlob, blobToDataURL } from './util.js';
import { brandContext, logoOn, contain, cover, text, fit, device, mix, tint, rgba, onColor, contrast, cmyk, hexToRgb, rr, toSize } from './kit.js';
import { pagesPDF, printPDF, renderPreview, zipBlob, pngOf, jpgOf } from './exporter.js';
import { aiText, NoAI, usingAI, toolName, noteFallback } from './providers.js';
import { drawPost, LAYOUTS, postPhoto, needsPhoto, photoIn, layoutList, designFor } from './posts.js';
import { styleOf, caseOf, weightOf, trackOf, radiusOf, styleBrief, STYLE_FIELDS, ARRANGEMENTS } from './style.js';
import { stationeryItems } from './identity.js';

const PT = 0.3528;
const siteOf = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');

export async function render(view, ctx) {
  if (ctx.tab === 'templates') return templatesTab(view, ctx);
  if (ctx.tab === 'web') return webTab(view, ctx);
  return bookTab(view, ctx);
}
function busy(btn, on, label) {
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin"></span> ${label || 'Working…'}`; }
  else { btn.disabled = false; btn.innerHTML = btn.dataset.label || label || btn.innerHTML; }
}

// =====================================================================================================
// Brand book words: voice, do and don't, photo direction (AI when set, otherwise from the brief)
// =====================================================================================================
async function bookWords(B, force = false) {
  const p = B.project;
  if (p.design.tone && !force) return p.design.tone;
  const b = B.brief;
  let out = null;
  try {
    const j = await aiText({
      json: true, purpose: 'main', task: 'Brand book words',
      system: 'You are a senior brand strategist writing a brand guidelines book. Use only facts from the brief; never invent history, awards, numbers or claims. Plain, confident English.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, about: b.about, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location })}\nReturn JSON: {"story": 2 short paragraphs on who the brand is and why it exists, "promise": one sentence, "voice": [3 to 4 objects {"word": a tone word, "means": one sentence on how to write that way}], "dos": [4 short writing rules], "donts": [4 short things to avoid], "samples": [3 example lines in the brand voice, no prices or made-up facts], "photo": [4 short rules for the photography style]}`,
    });
    if (j && j.story) out = { ...j, by: 'ai' };
  } catch (e) { if (!e.noAI) noteFallback(e); }
  if (!out) {
    const tone = (b.tone && b.tone.length ? b.tone : ['clear', 'warm', 'confident']).slice(0, 4);
    out = {
      by: 'rules',
      story: [b.about || b.summary || `${b.name} is a ${b.industry || 'business'}${b.location ? ` in ${b.location}` : ''}.`, b.audience ? `We serve ${b.audience.replace(/^[A-Z]/, (c) => c.toLowerCase())}` : ''].filter(Boolean).join('\n\n'),
      promise: b.tagline || b.summary || '',
      voice: tone.map((w) => ({ word: w[0].toUpperCase() + w.slice(1), means: `Every line should feel ${w.toLowerCase()}.` })),
      dos: ['Lead with what the customer gets', 'Use short sentences and everyday words', 'Name the product or service plainly', 'End with one clear next step'],
      donts: ['Make claims we cannot show', 'Use jargon or long words', 'Shout with capitals or many exclamation marks', 'Invent prices, offers or numbers'],
      samples: [b.tagline, b.summary, (b.offers || [])[0] ? `${b.offers[0]}, from ${b.name}.` : ''].filter(Boolean),
      photo: ['Real people, places and products: never staged stock clichés', 'Natural light and true colours', 'One clear subject per picture', 'Leave calm space for the headline'],
    };
  }
  p.design.tone = out;
  return out;
}

// =====================================================================================================
// The brand book: A4 landscape pages drawn in millimetres
// =====================================================================================================
function bookPages(B, W, ctx) {
  const P = B.P, F = B.F, b = B.brief, w = 297, h = 210, m = 18, S = B.S || styleOf(b);
  // headlines in the brand's own type rules (case, weight, spacing)
  const H1 = (c, s, x, y, o = {}) => text(c, caseOf(S, s), x, y, { fam: F.h, size: (o.pt || 28) * PT, weight: weightOf(S), color: o.color || P.ink, maxW: o.maxW || w - m * 2, lh: 1.1, align: o.align, maxLines: o.maxLines || 3, tracking: trackOf(S) });
  const coverBg = S.themes[0] === 'dark' ? P.ink : S.themes[0] === 'light' ? P.paper : P.primary;
  const coverFg = onColor(coverBg, P.ink);
  const body = (c, s, x, y, o = {}) => text(c, s, x, y, { fam: F.b, size: (o.pt || 10) * PT, weight: o.weight || 400, color: o.color || P.ink, maxW: o.maxW || 120, lh: o.lh || 1.5, align: o.align, maxLines: o.maxLines });
  const eyebrow = (c, s, x, y, color = P.primary) => text(c, s.toUpperCase(), x, y, { fam: F.b, size: 7.5 * PT, weight: 700, color, tracking: 0.14 });
  const frame = (c, n, title) => {
    c.fillStyle = P.paper; c.fillRect(0, 0, w, h);
    eyebrow(c, `${String(n).padStart(2, '0')}  ${title}`, m, m - 4);
    c.fillStyle = P.line; c.fillRect(m, h - 12, w - m * 2, 0.25);
    body(c, `${B.name} brand guidelines`, m, h - 9.5, { pt: 7, color: P.muted });
    body(c, String(n), w - m, h - 9.5, { pt: 7, color: P.muted, align: 'right' });
  };
  const sw = (c, x, y, s, color) => { c.fillStyle = color; rr(c, x, y, s, s, radiusOf(S, s) * 0.3); c.fill(); if (contrast(color, P.paper) < 1.3) { c.strokeStyle = P.line; c.lineWidth = 0.3; c.stroke(); } };
  const pages = [];
  // 1 cover
  pages.push((c) => {
    c.fillStyle = coverBg; c.fillRect(0, 0, w, h);
    if (S.motif !== 'none') device(c, B.device, w * 0.52, 0, w * 0.48, h, [mix(coverBg, coverFg, 0.12), mix(coverBg, P.accent, 0.5)], S.motifAmount === 'bold' ? 1 : 0.6);
    const ctr = S.align === 'center';
    contain(c, logoOn(B, coverBg), ctr ? w * 0.29 : m + 6, h * 0.3, w * 0.42, h * 0.28, ctr ? 0.5 : 0, 0.5);
    text(c, caseOf(S, 'Brand guidelines'), ctr ? w / 2 : m + 6, h * 0.66, { fam: F.h, size: 20 * PT, weight: 400, color: coverFg, align: ctr ? 'center' : 'left', tracking: trackOf(S) });
    text(c, `Version 1 · ${today()}`, ctr ? w / 2 : m + 6, h - m - 4, { fam: F.b, size: 8 * PT, color: mix(coverFg, coverBg, 0.3), align: ctr ? 'center' : 'left' });
  });
  // 2 story
  pages.push((c) => {
    frame(c, 2, 'Who we are');
    const t = W.tone;
    let y = m + 8;
    y += H1(c, t.promise || b.tagline || b.name, m, y, { maxW: 150, pt: 26 }).h + 8;
    body(c, t.story, m, y, { maxW: 140, pt: 10.5, maxLines: 18 });
    const x2 = 182, cw = w - x2 - m;
    let y2 = m + 8;
    eyebrow(c, 'Audience', x2, y2); y2 += 6;
    y2 += body(c, b.audience || 'To confirm with the client', x2, y2, { maxW: cw, maxLines: 6 }).h + 8;
    eyebrow(c, 'Values', x2, y2); y2 += 6;
    (b.values && b.values.length ? b.values : ['To confirm']).slice(0, 5).forEach((v) => { c.fillStyle = P.soft; rr(c, x2, y2, cw, 11, 2); c.fill(); text(c, v, x2 + 4, y2 + 2.6, { fam: F.h, size: 10 * PT, weight: 700, color: P.ink, maxW: cw - 8, maxLines: 1 }); y2 += 13.5; });
    if (b.offers && b.offers.length) { y2 += 4; eyebrow(c, 'What we offer', x2, y2); y2 += 6; body(c, b.offers.slice(0, 6).join(' · '), x2, y2, { maxW: cw, maxLines: 4 }); }
  });
  // 3 logo and clear space
  pages.push((c) => {
    frame(c, 3, 'The logo');
    H1(c, 'Our logo', m, m + 8, { pt: 26 });
    body(c, 'The logo is the most visible part of the brand. Use the supplied files only; never redraw or retype it.', m, m + 22, { maxW: 110 });
    const bx = 150, by = m + 6, bw = w - bx - m, bh = 120;
    c.fillStyle = P.wash; c.fillRect(bx, by, bw, bh);
    const lr = contain(c, B.logo.color, bx + bw * 0.2, by + bh * 0.28, bw * 0.6, bh * 0.44);
    const q = lr.h / 4;
    c.setLineDash([1.2, 1.2]); c.strokeStyle = P.primary; c.lineWidth = 0.3;
    c.strokeRect(lr.x - q, lr.y - q, lr.w + q * 2, lr.h + q * 2); c.setLineDash([]);
    body(c, 'x', lr.x - q / 2, lr.y - q / 2 - 2.2, { pt: 7, color: P.primary, align: 'center' });
    body(c, 'Clear space: a quarter of the logo height (x) on every side.', bx, by + bh + 5, { maxW: bw, pt: 8.5, color: P.muted });
    let y = m + 50;
    eyebrow(c, 'Minimum size', m, y); y += 6;
    y += body(c, 'Print: 25 mm wide. Screen: 120 pixels wide. Below this, use the icon.', m, y, { maxW: 110 }).h + 6;
    const ic = B.logo.icon.color;
    contain(c, ic, m, y, 22, 22, 0, 0); contain(c, ic, m + 28, y + 8, 14, 14, 0, 0); contain(c, ic, m + 48, y + 14, 8, 8, 0, 0);
    body(c, 'The icon, for small spaces and profile pictures', m, y + 27, { pt: 8, color: P.muted, maxW: 110 });
  });
  // 4 versions and misuse
  pages.push((c) => {
    frame(c, 4, 'Logo versions');
    H1(c, 'Versions and misuse', m, m + 8, { pt: 26 });
    const tiles = [[P.paper, B.logo.color, 'Full colour on light'], [P.primary, B.logo.white, 'White on brand colour'], [tint(P.ink, 0.92), B.logo.black, 'One colour, dark'], [P.ink, B.logo.white, 'White on dark']];
    const tw = (w - m * 2 - 9) / 4;
    tiles.forEach(([bg, lg, label], i) => { const x = m + i * (tw + 3); c.fillStyle = bg; rr(c, x, m + 24, tw, 52, 2); c.fill(); if (bg === P.paper) { c.strokeStyle = P.line; c.lineWidth = 0.3; c.stroke(); } contain(c, lg, x + 8, m + 36, tw - 16, 28); body(c, label, x, m + 80, { pt: 8, color: P.muted, maxW: tw }); });
    const y = m + 96;
    eyebrow(c, 'Never', m, y);
    const bad = [['Stretch it', (x, cx, X, Y, Wd, Ht) => { x.save(); x.translate(X, Y); x.scale(1.5, 0.7); x.drawImage(cx, 0, Ht * 0.3, Wd / 1.5, Ht * 0.6); x.restore(); }],
      ['Rotate it', (x, cx, X, Y, Wd, Ht) => { x.save(); x.translate(X + Wd / 2, Y + Ht / 2); x.rotate(-0.3); contain(x, cx, -Wd * 0.4, -Ht * 0.3, Wd * 0.8, Ht * 0.6); x.restore(); }],
      ['Change its colours', (x, cx, X, Y, Wd, Ht) => { x.save(); x.filter = 'hue-rotate(140deg)'; contain(x, cx, X + Wd * 0.1, Y + Ht * 0.2, Wd * 0.8, Ht * 0.6); x.restore(); }],
      ['Add effects', (x, cx, X, Y, Wd, Ht) => { x.save(); x.shadowColor = 'rgba(0,0,0,0.6)'; x.shadowBlur = 3; x.shadowOffsetX = 1.5; x.shadowOffsetY = 1.5; contain(x, cx, X + Wd * 0.1, Y + Ht * 0.2, Wd * 0.8, Ht * 0.6); x.restore(); }]];
    bad.forEach(([label, fn], i) => {
      const x = m + i * (tw + 3), yy = y + 6;
      c.fillStyle = P.wash; rr(c, x, yy, tw, 46, 2); c.fill();
      c.save(); c.beginPath(); c.rect(x, yy, tw, 46); c.clip(); fn(c, B.logo.color, x + 4, yy + 4, tw - 8, 38); c.restore();
      c.strokeStyle = '#C8102E'; c.lineWidth = 0.8; c.beginPath(); c.moveTo(x + tw - 10, yy + 4); c.lineTo(x + tw - 4, yy + 10); c.moveTo(x + tw - 4, yy + 4); c.lineTo(x + tw - 10, yy + 10); c.stroke();
      body(c, label, x, yy + 50, { pt: 8, color: P.muted, maxW: tw });
    });
  });
  // 5 colour
  pages.push((c) => {
    frame(c, 5, 'Colour');
    H1(c, 'Colour', m, m + 8, { pt: 26 });
    body(c, 'The primary colour leads. Neutrals carry most of the page; the accent marks one thing at a time.', m, m + 22, { maxW: 120 });
    const list = [['Primary', P.primary], ['Secondary', P.secondary], ['Accent', P.accent], ['Ink (text)', P.ink], ['Paper', P.paper]];
    const cw = (w - m * 2 - 4 * 4) / 5;
    list.forEach(([label, hex], i) => {
      const x = m + i * (cw + 4), y = m + 40;
      c.fillStyle = hex; c.fillRect(x, y, cw, 64); if (contrast(hex, P.paper) < 1.3) { c.strokeStyle = P.line; c.lineWidth = 0.3; c.strokeRect(x, y, cw, 64); }
      const fg = onColor(hex, P.ink);
      text(c, label, x + 4, y + 4, { fam: F.h, size: 10 * PT, weight: 700, color: fg });
      const [r, g, bb] = hexToRgb(hex), k = cmyk(hex);
      let yy = y + 69;
      [`HEX ${hex}`, `RGB ${r} ${g} ${bb}`, `CMYK ${k.join(' ')} (approx.)`, `White text ${contrast(hex, '#FFFFFF').toFixed(1)}:1`, `Dark text ${contrast(hex, P.ink).toFixed(1)}:1`].forEach((l) => { body(c, l, x, yy, { pt: 7.5, color: P.ink, maxW: cw }); yy += 4.4; });
    });
    body(c, 'CMYK values are approximate conversions: confirm them on a printed proof. 4.5:1 or more is readable for body text; 3:1 for large headlines.', m, h - 24, { pt: 7.5, color: P.muted, maxW: w - m * 2 });
  });
  // 6 type
  pages.push((c) => {
    frame(c, 6, 'Typography');
    H1(c, 'Typography', m, m + 8, { pt: 26 });
    const cx = m, cw = 120;
    eyebrow(c, `Headings · ${F.hName}`, cx, m + 28);
    text(c, 'Aa', cx, m + 34, { fam: F.h, size: 70 * PT, weight: 700, color: P.primary });
    text(c, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz 0123456789', cx, m + 64, { fam: F.h, size: 10 * PT, weight: 700, color: P.ink, lh: 1.4 });
    eyebrow(c, `Body · ${F.bName}`, cx, m + 84);
    text(c, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz 0123456789', cx, m + 90, { fam: F.b, size: 10 * PT, color: P.ink, lh: 1.4 });
    const x2 = 160;
    let y = m + 28;
    [['Headline', F.h, 28, 700], ['Subheading', F.h, 16, 700], ['Body text', F.b, 10.5, 400], ['Caption', F.b, 8, 400]].forEach(([label, fam, pt, wt]) => {
      eyebrow(c, `${label} · ${pt} pt`, x2, y, P.muted); y += 5;
      y += text(c, label === 'Body text' ? (b.summary || 'Body text is set in the body font, left aligned, never justified.') : label === 'Caption' ? 'Captions, labels and small print.' : (b.tagline || b.name), x2, y, { fam, size: pt * PT, weight: wt, color: P.ink, maxW: w - x2 - m, lh: 1.25, maxLines: 2 }).h + 7;
    });
    body(c, 'Both fonts are free, open-licence fonts from Google Fonts, safe for print, web and video.', cx, h - 26, { pt: 7.5, color: P.muted, maxW: cw });
  });
  // 7 graphic device
  pages.push((c) => {
    frame(c, 7, 'Graphic device');
    H1(c, 'Shape language', m, m + 8, { pt: 26 });
    body(c, S.motif === 'none' ? 'This brand keeps clean backgrounds: no pattern. Space, colour and type carry the look.' : `The ${B.device} pattern ties every piece together, ${S.motifAmount === 'bold' ? 'used boldly' : 'kept subtle'}. It sits behind content, never over the logo or the words.`, m, m + 22, { maxW: 120 });
    const bw = (w - m * 2 - 8) / 3;
    [[P.primary, [mix(P.primary, P.onPrimary, 0.14), mix(P.primary, P.accent, 0.5)]], [P.paper, [mix(P.paper, P.primary, 0.14), mix(P.paper, P.accent, 0.35)]], [P.ink, [mix(P.ink, '#FFFFFF', 0.1), mix(P.ink, P.primary, 0.45)]]].forEach(([bg, cols], i) => {
      const x = m + i * (bw + 4), y = m + 40;
      c.fillStyle = bg; rr(c, x, y, bw, 110, 3); c.fill();
      if (bg === P.paper) { c.strokeStyle = P.line; c.lineWidth = 0.3; c.stroke(); }
      if (S.motif !== 'none') { c.save(); rr(c, x, y, bw, 110, 3); c.clip(); device(c, B.device, x, y, bw, 110, cols, 1, i + 1); c.restore(); }
    });
  });
  // 8 photography
  pages.push((c) => {
    frame(c, 8, 'Photography');
    H1(c, 'Photography', m, m + 8, { pt: 26 });
    let y = m + 24;
    (W.tone.photo || []).slice(0, 5).forEach((r) => { c.fillStyle = P.primary; c.beginPath(); c.arc(m + 1.5, y + 2, 1, 0, 7); c.fill(); y += body(c, r, m + 6, y, { maxW: 95, maxLines: 3 }).h + 3.5; });
    const ph = B.photos.slice(0, 6), gx = 128, gw = w - gx - m, cols = 3, gap = 3, cw = (gw - gap * (cols - 1)) / cols, ch = (h - m - 30 - gap) / 2;
    if (!ph.length) { c.fillStyle = P.wash; c.fillRect(gx, m + 8, gw, ch * 2 + gap); body(c, 'Add real photos in the brief to show the style here.', gx + gw / 2, m + ch, { align: 'center', color: P.muted, maxW: gw - 20 }); }
    ph.forEach((im, i) => photoIn(c, B, im, gx + (i % cols) * (cw + gap), m + 8 + Math.floor(i / cols) * (ch + gap), cw, ch, { shape: S.photoShape === 'rounded' ? 'rounded' : 'full' }));
  });
  // 8b the design rules (style.js): the brand's Look & feel rules, its do's and don'ts, and three designs made from them
  pages.push((c) => {
    frame(c, 8, 'Design rules');
    H1(c, 'How our designs are built', m, m + 8, { pt: 24 });
    const lab = (k) => { const f = STYLE_FIELDS.find((x) => x.k === k); const o = f && f.opts.find(([v]) => v === S[k]); return o ? o[1] : ''; };
    let y = m + 24;
    const colW = 58;
    STYLE_FIELDS.forEach((f, i) => {
      const x = m + (i % 2) * (colW + 4), yy = y + Math.floor(i / 2) * 9.4;
      text(c, f.label.toUpperCase(), x, yy, { fam: F.b, size: 6 * PT, weight: 700, color: P.muted, tracking: 0.1, maxW: colW });
      text(c, lab(f.k), x, yy + 3, { fam: F.b, size: 8.5 * PT, weight: 600, color: P.ink, maxW: colW, maxLines: 1 });
    });
    y += Math.ceil(STYLE_FIELDS.length / 2) * 9.4 + 3;
    if (S.rules.length) { eyebrow(c, 'Always and never', m, y); y += 5; S.rules.slice(0, 6).forEach((r) => { y += body(c, `–  ${r.text}`, m, y, { pt: 8, maxW: colW * 2 + 4, maxLines: 2 }).h + 1.5; }); }
    const gx = m + colW * 2 + 14, gw = w - gx - m, tw = (gw - 6) / 3;
    S.layouts.slice(0, 3).forEach((k, i) => {
      const x = gx + i * (tw + 3), k10 = 10, sp = sampleSpec(B, k, i);
      c.save(); c.translate(x, m + 26); c.scale(1 / k10, 1 / k10);
      c.beginPath(); c.rect(0, 0, tw * k10, tw * 1.25 * k10); c.clip();
      drawPost(c, B, sp, tw * k10, tw * 1.25 * k10, { photo: B.photos[i % Math.max(1, B.photos.length)] || null });
      c.restore();
      body(c, (layoutList(B).find((a) => a[0] === k) || [k, k])[1], x, m + 28 + tw * 1.25, { pt: 7, color: P.muted, maxW: tw });
    });
    if (S.mood.length) body(c, `Mood: ${S.mood.join(', ')}`, gx, m + 36 + tw * 1.25, { pt: 8, maxW: gw });
  });
  // 9 voice
  pages.push((c) => {
    frame(c, 9, 'Tone of voice');
    H1(c, 'How we sound', m, m + 8, { pt: 26 });
    const v = (W.tone.voice || []).slice(0, 4), cw = (w - m * 2 - (v.length - 1) * 4) / Math.max(1, v.length);
    v.forEach((x, i) => { const xx = m + i * (cw + 4); c.fillStyle = P.soft; rr(c, xx, m + 26, cw, 34, 2); c.fill(); text(c, x.word, xx + 5, m + 30, { fam: F.h, size: 13 * PT, weight: 700, color: P.ink, maxW: cw - 10, maxLines: 1 }); body(c, x.means, xx + 5, m + 38, { pt: 8.5, maxW: cw - 10, maxLines: 4 }); });
    const col = (title, items, x, color) => { let y = m + 70; eyebrow(c, title, x, y, color); y += 6; (items || []).slice(0, 4).forEach((t) => { y += body(c, `${title === 'Do' ? '+' : '–'}  ${t}`, x, y, { maxW: 76, maxLines: 2 }).h + 2.5; }); };
    col('Do', W.tone.dos, m, '#1E7B4D'); col("Don't", W.tone.donts, m + 86, '#B42318');
    let y = m + 70; const x3 = m + 172;
    eyebrow(c, 'In our words', x3, y); y += 6;
    (W.tone.samples || []).slice(0, 3).forEach((s) => { y += text(c, `“${s}”`, x3, y, { fam: F.h, size: 10.5 * PT, weight: 400, style: 'italic', color: P.ink, maxW: w - x3 - m, lh: 1.35, maxLines: 3 }).h + 4; });
  });
  return pages;
}
async function applicationPage(B, ctx) {
  const P = B.P, w = 297, h = 210, m = 18;
  const items = stationeryItems(B, ctx);
  const card = await renderPreview(items[0], 700), card2 = await renderPreview(items[1], 700), lh = await renderPreview(items[2], 900);
  const post = newCanvas(1080, 1080), post2 = newCanvas(1080, 1920);
  drawPost(post.getContext('2d'), B, { layout: 'photo', theme: 'brand', headline: B.brief.tagline || B.name, sub: B.brief.summary || '', cta: 'Find out more' }, 1080, 1080, { photo: B.photos[0] });
  drawPost(post2.getContext('2d'), B, { layout: 'type', theme: 'brand', headline: (B.brief.offers || [])[0] || B.name, sub: B.brief.summary || '', cta: 'Learn more' }, 1080, 1920, {});
  return [(c) => {
    c.fillStyle = P.paper; c.fillRect(0, 0, w, h);
    text(c, '10  IN USE', m, m - 4, { fam: B.F.b, size: 7.5 * PT, weight: 700, color: P.primary, tracking: 0.14 });
    text(c, 'The brand in use', m, m + 8, { fam: B.F.h, size: 26 * PT, weight: 700, color: P.ink });
    c.fillStyle = P.wash; c.fillRect(m, m + 22, w - m * 2, h - m - 42);
    const sh = (fn) => { c.save(); c.shadowColor = 'rgba(0,0,0,0.18)'; c.shadowBlur = 4; c.shadowOffsetY = 1.2; fn(); c.restore(); };
    sh(() => c.drawImage(lh, m + 8, m + 28, 82, 116));
    sh(() => c.drawImage(card, m + 100, m + 34, 70, 70 * 55 / 85));
    sh(() => c.drawImage(card2, m + 108, m + 88, 70, 70 * 55 / 85));
    sh(() => c.drawImage(post, m + 190, m + 30, 68, 68));
    sh(() => c.drawImage(post2, m + 260, m + 30, 30, 53.3));
    c.fillStyle = P.line; c.fillRect(m, h - 12, w - m * 2, 0.25);
    text(c, `${B.name} brand guidelines`, m, h - 9.5, { fam: B.F.b, size: 7 * PT, color: P.muted });
  }, (c) => {
    c.fillStyle = P.primary; c.fillRect(0, 0, w, h);
    device(c, B.device, 0, h * 0.55, w, h * 0.45, [mix(P.primary, P.onPrimary, 0.12), mix(P.primary, P.accent, 0.5)], 1);
    contain(c, logoOn(B, P.primary), w / 2 - 60, h * 0.26, 120, 36);
    const cl = [B.brief.contact.website && siteOf(B.brief.contact.website), B.brief.contact.email, B.brief.contact.phone].filter(Boolean).join('  ·  ');
    text(c, cl || 'Questions about the brand? Ask the brand owner.', w / 2, h * 0.5, { fam: B.F.b, size: 9 * PT, color: P.onPrimary, align: 'center', maxW: w - 60 });
  }];
}
async function bookPDF(B, ctx) {
  const W = { tone: await bookWords(B) };
  const pages = [...bookPages(B, W, ctx), ...await applicationPage(B, ctx)];
  return pagesPDF(pages, { w: 297, h: 210, dpi: 150, title: `${B.name} brand guidelines` });
}
async function pagePreview(fn, px = 520) {
  const k = px / 297, c = newCanvas(px, 210 * k), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.setTransform(k, 0, 0, k, 0, 0);
  await fn(x, { w: 297, h: 210, k });
  return c;
}
async function bookTab(view, ctx) {
  const p = ctx.p;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Writing the brand book…</p>';
  const B = await brandContext(p);
  const W = { tone: await bookWords(B) };
  ctx.save();
  const pages = [...bookPages(B, W, ctx), ...await applicationPage(B, ctx)];
  const t = W.tone;
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Brand book</h2><p>${pages.length} pages, A4 landscape: story, logo rules, colour, type, shape language, photography, voice and the brand in use.</p></div>
          <div class="row"><button class="btn" type="button" data-act="rewrite">${raw(ICON.refresh)} ${usingAI() ? 'Rewrite the words' : 'Rebuild the words'}</button><button class="btn primary" type="button" data-act="pdf">${raw(ICON.down)} Download PDF</button></div></div>
        <p class="small muted" style="margin:-4px 0 16px">Words ${t.by === 'ai' ? `drafted by ${toolName('text')}: check them below` : 'built from the brief'}. Edit any of them; the pages update.</p>
        <div class="grid" style="--min:300px" id="pages">${pages.map((_, i) => html`<div class="thumb shadowed plain" data-pg="${i}" style="min-height:180px"><span class="spin"></span></div>`)}</div>
      </section>
      <section class="card">
        <h2 class="h2">The words in the book</h2>
        <div class="fields" style="margin-top:16px">
          <label class="field wide"><span>Brand promise</span><input type="text" data-w="promise" value="${t.promise || ''}"></label>
          <label class="field wide"><span>Story</span><textarea rows="5" data-w="story">${t.story || ''}</textarea></label>
          <label class="field"><span>Do (one per line)</span><textarea rows="4" data-wl="dos">${(t.dos || []).join('\n')}</textarea></label>
          <label class="field"><span>Don't (one per line)</span><textarea rows="4" data-wl="donts">${(t.donts || []).join('\n')}</textarea></label>
          <label class="field"><span>Sample lines (one per line)</span><textarea rows="4" data-wl="samples">${(t.samples || []).join('\n')}</textarea></label>
          <label class="field"><span>Photography rules (one per line)</span><textarea rows="4" data-wl="photo">${(t.photo || []).join('\n')}</textarea></label>
        </div>
      </section>
    </div>`);
  const draw = async () => { for (let i = 0; i < pages.length; i++) { const box = view.querySelector(`[data-pg="${i}"]`); const c = await pagePreview(pages[i]); c.style.width = '100%'; c.style.height = 'auto'; box.innerHTML = ''; box.append(c); } };
  draw();
  let tmr;
  view.oninput = (e) => {
    const el = e.target;
    if (el.dataset.w) t[el.dataset.w] = el.value;
    else if (el.dataset.wl) t[el.dataset.wl] = el.value.split('\n').map((x) => x.trim()).filter(Boolean);
    else return;
    t.by = 'team'; ctx.touch();
    clearTimeout(tmr); tmr = setTimeout(draw, 700);
  };
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'rewrite') { busy(btn, true, 'Writing…'); await bookWords(B, true); ctx.touch(); bookTab(view, ctx); }
      if (btn.dataset.act === 'pdf') { busy(btn, true, 'Building the PDF…'); download(await bookPDF(B, ctx), `${slug(B.name)}-brand-guidelines.pdf`); busy(btn, false); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}

// =====================================================================================================
// Templates: social layouts, presentation slides and a print flyer
// =====================================================================================================
function sampleSpec(B, layout, i) {
  const S = B.S || styleOf(B.brief);
  const d = designFor(S, layout);
  const key = d && d.id === layout ? ({ card: 'product', photo: 'photo', split: 'split', type: 'type', statement: 'statement', announce: 'announce' })[d.kind] : layout;
  const b = B.brief, offer = (b.offers || [])[i % Math.max(1, (b.offers || []).length)] || b.name;
  const map = {
    photo: { headline: b.tagline || b.name, sub: b.summary, cta: 'Find out more' },
    split: { headline: offer, sub: b.summary, cta: 'Learn more' },
    type: { headline: b.tagline || `This is ${b.name}`, sub: b.summary, cta: 'Find out more' },
    statement: { headline: (b.values || [])[0] ? `We believe in ${b.values[0].toLowerCase()}.` : b.tagline || b.name, sub: b.name },
    product: { headline: offer, sub: b.summary, cta: 'Shop now' },
    frame: { headline: b.location ? `Find us in ${b.location}` : offer, sub: '', cta: '' },
    announce: { headline: `Something new from ${b.name}`, sub: 'Headline and details go here', cta: 'See more', tag: 'New' },
    band: { headline: offer, sub: b.summary, cta: 'Find out more' },
    inset: { headline: b.tagline || offer, sub: b.summary, cta: 'Learn more' },
  };
  return { layout, theme: S.themes[i % 3 === 2 ? 1 : 0], ...(map[key] || map.type) };
}
const SLIDES = ['title', 'section', 'content', 'photo', 'closing'];
function drawSlide(c, B, kind, W, H, photo) {
  const P = B.P, F = B.F, b = B.brief, S = B.S || styleOf(b), m = W * ({ tight: 0.045, normal: 0.06, generous: 0.08 }[S.margins] || 0.06);
  // headings follow the brand's type rules; the lead background, logo place, pattern and photo shape follow its Look & feel
  const t = (s, x, y, o) => text(c, o.h ? caseOf(S, s) : s, x, y, { fam: o.h ? F.h : F.b, size: o.size, weight: o.w || (o.h ? weightOf(S) : 400), color: o.color || P.ink, maxW: o.maxW || W - m * 2, lh: o.lh || 1.2, maxLines: o.ml || 4, align: o.align, tracking: o.h ? trackOf(S) : 0 });
  const lead = S.themes[0] === 'dark' ? P.ink : S.themes[0] === 'light' ? P.paper : P.primary, onLead = onColor(lead, P.ink);
  const pat = (x, y, w2, h2, bg, a = 1) => { if (S.motif !== 'none') device(c, B.device, x, y, w2, h2, [mix(bg, onColor(bg, P.ink), 0.1), mix(bg, P.accent, 0.5)], a * (S.motifAmount === 'bold' ? 1 : 0.6)); };
  c.fillStyle = P.paper; c.fillRect(0, 0, W, H);
  const ctr = S.align === 'center';
  if (kind === 'title') {
    c.fillStyle = lead; c.fillRect(0, 0, W, H);
    pat(W * 0.55, 0, W * 0.45, H, lead);
    const lr = S.logoPos || 'tl';
    contain(c, logoOn(B, lead), lr[1] === 'r' ? W - m - W * 0.22 : ctr || lr[1] === 'c' ? (W - W * 0.22) / 2 : m, lr[0] === 'b' ? H - m - H * 0.1 : m, W * 0.22, H * 0.1, lr[1] === 'r' ? 1 : ctr || lr[1] === 'c' ? 0.5 : 0, 0);
    t('Presentation title', ctr ? W / 2 : m, H * 0.42, { h: 1, size: H * 0.09, color: onLead, maxW: ctr ? W * 0.7 : W * 0.5, align: ctr ? 'center' : 'left' });
    t('Subtitle, presenter and date', ctr ? W / 2 : m, H * 0.62, { size: H * 0.035, color: mix(onLead, lead, 0.2), maxW: ctr ? W * 0.7 : W * 0.5, align: ctr ? 'center' : 'left' });
  } else if (kind === 'section') {
    c.fillStyle = P.ink; c.fillRect(0, 0, W, H);
    pat(0, H * 0.6, W, H * 0.4, P.ink);
    t('01', m, H * 0.3, { h: 1, size: H * 0.06, color: P.accent });
    t('Section title', m, H * 0.4, { h: 1, size: H * 0.08, color: '#FFFFFF' });
  } else if (kind === 'content') {
    c.fillStyle = P.primary; c.fillRect(0, 0, W, H * 0.012);
    t('Slide headline in one line', m, m, { h: 1, size: H * 0.06 });
    ['First point: short and specific', 'Second point: one idea per line', 'Third point: what the audience should do'].forEach((s, i) => {
      const y = H * 0.32 + i * H * 0.13;
      c.fillStyle = P.primary; c.beginPath(); c.arc(m + H * 0.012, y + H * 0.022, H * 0.009, 0, 7); c.fill();
      t(s, m + H * 0.045, y, { size: H * 0.035, maxW: W * 0.5 });
    });
    c.fillStyle = P.soft; rr(c, W * 0.62, H * 0.28, W * 0.32, H * 0.5, radiusOf(S, H * 0.1)); c.fill();
    t('Chart, picture or key number', W * 0.78, H * 0.5, { size: H * 0.028, color: P.muted, align: 'center', maxW: W * 0.28 });
    contain(c, logoOn(B, P.paper), W - m - W * 0.12, H - m * 0.5 - H * 0.05, W * 0.12, H * 0.05, 1, 1);
  } else if (kind === 'photo') {
    if (photo) { if (S.photoShape === 'full' || S.photoShape === 'framed') photoIn(c, B, photo, 0, 0, W * 0.55, H); else photoIn(c, B, photo, m, m, W * 0.55 - m * 2, H - m * 2, { shape: S.photoShape }); }
    else { c.fillStyle = P.wash; c.fillRect(0, 0, W * 0.55, H); }
    t('A picture slide', W * 0.6, H * 0.32, { h: 1, size: H * 0.06, maxW: W * 0.34 });
    t('One short paragraph that explains the picture.', W * 0.6, H * 0.48, { size: H * 0.03, color: P.muted, maxW: W * 0.34 });
  } else {
    c.fillStyle = lead; c.fillRect(0, 0, W, H);
    pat(0, 0, W, H, lead, 0.6);
    contain(c, logoOn(B, lead), W * 0.3, H * 0.3, W * 0.4, H * 0.2);
    t([siteOf(b.contact.website), b.contact.email, b.contact.phone].filter(Boolean).join('   ·   ') || 'Contact details', W / 2, H * 0.62, { size: H * 0.03, color: onLead, align: 'center' });
  }
}
function flyerItem(B) {
  return { key: 'flyer-a5', name: 'Flyer A5', w: 148, h: 210, draw: async (c, { w, h }) => {
    const ph = B.photos[0];
    const k = 10; // draw the post engine in mm by scaling
    c.save(); c.scale(1 / k, 1 / k);
    c.fillStyle = B.P.primary; c.fillRect(-30, -30, (w + 6) * k, (h + 6) * k);
    drawPost(c, B, { layout: ph ? 'photo' : 'type', theme: B.S.themes[0], headline: B.brief.tagline || B.name, sub: B.brief.summary || 'Your message here', cta: siteOf(B.brief.contact.website) || 'Find out more' }, w * k, h * k, { photo: ph });
    c.restore();
  } };
}
async function templatesTab(view, ctx) {
  view.innerHTML = '<p class="muted"><span class="spin"></span> Drawing the templates…</p>';
  const B = await brandContext(ctx.p);
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Social templates</h2><p>${layoutList(B).length} layouts of this brand's own, ${B.S.designsBy === 'guidelines' ? 'designed from its guideline pages' : 'composed from its Look &amp; feel rules'} (step 0), not a shared template. Step 3 fills them with real posts; these show the system with sample words.</p></div>
          <button class="btn primary" type="button" data-act="pack">${raw(ICON.down)} Download the template pack</button></div>
        <div class="grid" style="--min:200px">${layoutList(B).map(([k, label]) => html`<div class="tile"><div class="thumb plain" data-lay="${k}" style="min-height:200px;padding:12px"></div><div class="tile-h"><b>${label}</b>${needsPhoto(k, B) && !B.photos.length ? html`<small>Needs a photo</small>` : ''}</div></div>`)}</div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Presentation slides</h2><p>16:9 slides for pitches and reports.</p></div></div>
        <div class="grid" style="--min:240px">${SLIDES.map((k) => html`<div class="tile"><div class="thumb shadowed plain" data-slide="${k}" style="min-height:140px"></div><div class="tile-h"><b>${k[0].toUpperCase() + k.slice(1)}</b></div></div>`)}</div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Print flyer</h2><p>A5 with 3 mm bleed and crop marks.</p></div><button class="btn" type="button" data-act="flyer">${raw(ICON.down)} Flyer PDF</button></div>
        <div class="thumb shadowed plain" id="flyer" style="max-width:280px;min-height:200px"></div>
      </section>
    </div>`);
  for (const [k, , i] of layoutList(B).map((l, i) => [l[0], l[1], i])) {
    const box = view.querySelector(`[data-lay="${k}"]`);
    const sq = newCanvas(540, 540), st = newCanvas(304, 540);
    const spec = sampleSpec(B, k, i);
    drawPost(sq.getContext('2d'), B, spec, 540, 540, { photo: await postPhoto(B, {}, i) });
    drawPost(st.getContext('2d'), B, spec, 304, 540, { photo: await postPhoto(B, {}, i) });
    [sq, st].forEach((c) => { c.style.height = '150px'; c.style.width = 'auto'; c.style.borderRadius = '6px'; });
    const wrap = document.createElement('div'); wrap.className = 'row'; wrap.style.gap = '8px'; wrap.style.justifyContent = 'center'; wrap.append(sq, st); box.append(wrap);
  }
  for (const k of SLIDES) {
    const c = newCanvas(640, 360);
    drawSlide(c.getContext('2d'), B, k, 640, 360, B.photos[1] || B.photos[0]);
    c.style.width = '100%'; c.style.height = 'auto';
    view.querySelector(`[data-slide="${k}"]`).append(c);
  }
  const fc = await renderPreview(flyerItem(B), 420); fc.style.width = '100%'; fc.style.height = 'auto'; $('#flyer').append(fc);
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'flyer') download(await printPDF([flyerItem(B)], { title: `${B.name} flyer` }), `${slug(B.name)}-flyer-a5-print.pdf`);
      if (btn.dataset.act === 'pack') { busy(btn, true, 'Building…'); download(await zipBlob(await templateFiles(B)), `${slug(B.name)}-templates.zip`); busy(btn, false); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}
async function templateFiles(B) {
  const n = slug(B.name), out = [];
  for (const [k, label, i] of layoutList(B).map((l, i) => [l[0], l[1], i])) {
    const spec = sampleSpec(B, k, i), photo = await postPhoto(B, {}, i);
    for (const [W, H, s] of [[1080, 1080, 'square'], [1080, 1350, 'portrait'], [1080, 1920, 'story'], [1920, 1080, 'landscape']]) {
      const c = newCanvas(W, H); drawPost(c.getContext('2d'), B, spec, W, H, { photo });
      out.push({ name: `templates/social/${n}-${String(i + 1).padStart(2, '0')}-${slug(label)}-${s}.png`, data: await pngOf(c) });
    }
  }
  const slides = SLIDES.map((k) => async (c, { w, h }) => { c.save(); c.scale(w / 1920, h / 1080); drawSlide(c, B, k, 1920, 1080, B.photos[1] || B.photos[0]); c.restore(); });
  out.push({ name: `templates/slides/${n}-slides.pdf`, data: await pagesPDF(slides, { w: 338.67, h: 190.5, dpi: 144, title: `${B.name} slides` }) });
  for (const k of SLIDES) { const c = newCanvas(1920, 1080); drawSlide(c.getContext('2d'), B, k, 1920, 1080, B.photos[1] || B.photos[0]); out.push({ name: `templates/slides/${n}-slide-${k}.png`, data: await pngOf(c) }); }
  out.push({ name: `templates/print/${n}-flyer-a5-print.pdf`, data: await printPDF([flyerItem(B)], { title: `${B.name} flyer` }) });
  return out;
}

// =====================================================================================================
// Website concept: one responsive, accessible page, downloadable as HTML
// =====================================================================================================
async function webCopy(B, force) {
  const p = B.project, b = B.brief;
  if (p.design.web && !force) return p.design.web;
  let out = null;
  try {
    const j = await aiText({
      json: true, purpose: 'volume', task: 'Website words',
      system: 'You are a senior web copywriter. Clear, specific, warm. Never invent prices, numbers, awards, years or testimonials; use only facts in the brief.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, about: b.about, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location })}\nLOOK AND FEEL (the words should suit it; minimal means short): ${styleBrief(B.S || styleOf(b))}\nReturn JSON for a one-page website: {"hero": {"headline": max 8 words, "sub": max 24 words, "cta": max 3 words}, "offers": [up to 6 {"name", "desc": max 18 words}], "about": {"title": max 6 words, "body": max 70 words}, "values": [up to 3 {"title", "desc": max 14 words}], "closing": {"headline": max 8 words, "cta": max 3 words}}`,
    });
    if (j && j.hero) out = { ...j, by: 'ai' };
  } catch (e) { if (!e.noAI) noteFallback(e); }
  if (!out) out = {
    by: 'rules',
    hero: { headline: b.tagline || b.name, sub: b.summary || '', cta: b.contact.phone ? 'Call us' : 'Get in touch' },
    offers: (b.offers || []).slice(0, 6).map((o) => ({ name: o, desc: '' })),
    about: { title: `About ${b.name}`, body: b.about || b.summary || '' },
    values: (b.values || []).slice(0, 3).map((v) => ({ title: v[0].toUpperCase() + v.slice(1), desc: '' })),
    closing: { headline: `Talk to ${b.name}`, cta: 'Get in touch' },
  };
  p.design.web = out;
  return out;
}
async function scaled(canvas, maxW, type = 'image/png', q) { const s = Math.min(1, maxW / canvas.width); return blobToDataURL(await canvasBlob(toSize(canvas, canvas.width * s, canvas.height * s), type, q)); }
async function photoURL(im, maxW = 1600) { if (!im) return ''; const c = newCanvas(im.naturalWidth || im.width, im.naturalHeight || im.height); c.getContext('2d').drawImage(im, 0, 0); return scaled(c, maxW, 'image/jpeg', 0.82); }
// The page's CSS follows the brand's Look & feel rules: corners, buttons, headline case, weight and spacing, alignment,
// the words-on-photo treatment, photo shape and colour, the accent mark and the main background.
function siteLook(B) {
  const S = B.S || styleOf(B.brief), P = B.P;
  const r = { square: 0, soft: 6, round: 16, pill: 28 }[S.corners] ?? 12;
  const btnR = { pill: '999px', rounded: '10px', square: '0' }[S.button] || '999px';
  const plainBtn = S.button === 'underline' || S.button === 'arrow';
  const dark = S.themes[0] === 'dark';
  const img = S.photoTreat === 'mono' || S.photoTreat === 'duotone' ? 'filter:grayscale(1) contrast(1.05);' : '';
  const shape = { circle: 'border-radius:50%;aspect-ratio:1/1;', arch: 'border-radius:999px 999px 0 0;aspect-ratio:3/4;', rounded: `border-radius:${Math.max(r, 12)}px;`, framed: `border-radius:0;outline:1px solid var(--line);outline-offset:10px;`, full: `border-radius:${r}px;` }[S.photoShape] || `border-radius:${r}px;`;
  const heroShade = { gradient: 'linear-gradient(180deg,rgba(0,0,0,.05) 30%,rgba(0,0,0,.72))', none: 'linear-gradient(180deg,rgba(0,0,0,.1),rgba(0,0,0,.38))', panel: 'none', band: 'none' }[S.overlay] || 'linear-gradient(180deg,rgba(0,0,0,.05) 30%,rgba(0,0,0,.72))';
  const ctr = S.align === 'center';
  return `
.card{border-radius:${r}px}.btn{border-radius:${btnR}}
${plainBtn ? `.btn{background:none!important;color:var(--link)!important;padding:0;border-bottom:2px solid currentColor;border-radius:0;min-height:40px}.hero .btn,.closing .btn{color:inherit!important}${S.button === 'arrow' ? '.btn::after{content:"\\2192";margin-left:10px}' : ''}` : ''}
h1,h2,h3{text-transform:${S.headCase === 'upper' ? 'uppercase' : S.headCase === 'lower' ? 'lowercase' : S.headCase === 'title' ? 'capitalize' : 'none'};font-weight:${weightOf(S)};letter-spacing:${trackOf(S)}em}
${ctr ? '.hero .wrap,section>.wrap>.eyebrow,section>.wrap>h2{text-align:center}.hero p{margin-left:auto;margin-right:auto}' : ''}
.hero::after{background:${heroShade}}
${S.overlay === 'panel' ? `.hero .wrap>*{position:relative}.hero .wrap{background:color-mix(in srgb,var(--primary) 92%,transparent);color:var(--on-primary);border-radius:${r}px;margin-bottom:48px;padding:48px;max-width:760px;margin-left:24px}` : ''}
${S.overlay === 'band' ? '.hero{grid-template-rows:1fr auto}.hero .wrap{background:var(--primary);color:var(--on-primary);max-width:none;padding:48px 24px}' : ''}
.about img,.hero-img{${img}}.about img{${shape}}
${S.photoTreat === 'tinted' || S.photoTreat === 'duotone' ? '.about{position:relative}.about img{mix-blend-mode:normal}.hero::before{content:"";position:absolute;inset:0;background:var(--primary);opacity:.22;z-index:0}' : ''}
${S.accent === 'bar' ? 'section h2::before{content:"";display:block;width:56px;height:4px;background:var(--accent);margin:0 0 20px}' + (ctr ? 'section h2::before{margin:0 auto 20px}' : '') : ''}
${S.accent === 'underline' ? 'section h2::after{content:"";display:block;width:80px;height:3px;background:var(--accent);margin:16px 0 0}' + (ctr ? 'section h2::after{margin:16px auto 0}' : '') : ''}
${dark ? 'body{background:var(--ink);color:#fff}header{background:color-mix(in srgb,var(--ink) 92%,transparent);border-color:rgba(255,255,255,.12)}nav a{color:#fff}.card{background:color-mix(in srgb,var(--ink) 85%,#fff)}.card p,.values p{color:rgba(255,255,255,.75)}.soft{background:color-mix(in srgb,var(--ink) 90%,#fff)}footer{border-color:rgba(255,255,255,.12)}' : ''}
${S.margins === 'generous' ? 'section{padding:128px 0}' : S.margins === 'tight' ? 'section{padding:64px 0}' : ''}`;
}
export async function siteHTML(B, copy) {
  const P = B.P, b = B.brief, F = B.F;
  const logo = await scaled(logoOn(B, P.paper), 640);
  const hero = await photoURL(B.photos[0]), about = await photoURL(B.photos[1] || B.photos[0], 1200);
  const fam = (n) => encodeURIComponent(n).replace(/%20/g, '+');
  const fonts = `https://fonts.googleapis.com/css2?family=${fam(F.hName)}:wght@400;700&family=${fam(F.bName)}:wght@400;600;700&display=swap`;
  const btnBg = contrast(P.primary, P.paper) >= 3 ? P.primary : P.ink, btnFg = onColor(btnBg, P.ink);
  const link = contrast(P.primary, P.paper) >= 4.5 ? P.primary : P.ink;
  const c = b.contact || {}, web = siteOf(c.website);
  const contactItems = [c.phone && `<a href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a>`, c.email && `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`, c.whatsapp && `<a href="https://wa.me/${esc(c.whatsapp.replace(/\D/g, ''))}">WhatsApp</a>`, c.address && `<span>${esc(c.address)}</span>`].filter(Boolean);
  const socials = Object.entries(b.socials || {}).filter(([, v]) => v).map(([k, v]) => `<a href="${esc(v)}">${esc({ x: 'X', tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook' }[k] || k)}</a>`);
  const cta = contactItems.length ? (c.phone ? `tel:${c.phone.replace(/[^\d+]/g, '')}` : c.email ? `mailto:${c.email}` : '#contact') : '#contact';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(b.name)}${b.tagline ? ` · ${esc(b.tagline)}` : ''}</title>
<meta name="description" content="${esc(b.summary || b.tagline || '')}">
<meta name="generator" content="Website concept, Epical Brand Studio">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${fonts}">
<style>
:root{--primary:${P.primary};--on-primary:${P.onPrimary};--accent:${P.accent};--ink:${P.ink};--paper:${P.paper};--muted:${P.muted};--line:${P.line};--soft:${P.soft};--wash:${P.wash};--btn:${btnBg};--on-btn:${btnFg};--link:${link};--h:${F.h};--b:${F.b}}
*{box-sizing:border-box}html{scroll-behavior:smooth}@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
body{margin:0;font-family:var(--b);font-size:17px;line-height:1.6;color:var(--ink);background:var(--paper)}
img{max-width:100%;display:block}a{color:var(--link)}
.wrap{max-width:1160px;margin:0 auto;padding:0 24px}
.skip{position:absolute;left:-999px}.skip:focus{left:16px;top:16px;background:var(--paper);padding:8px 16px;z-index:9}
header{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--paper) 92%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
header .wrap{display:flex;align-items:center;justify-content:space-between;min-height:72px;gap:16px}
header img{height:40px;width:auto}
nav{display:flex;gap:24px;flex-wrap:wrap}nav a{color:var(--ink);text-decoration:none;font-weight:600;font-size:15px}nav a:hover{color:var(--link)}
.btn{display:inline-flex;align-items:center;min-height:48px;padding:0 24px;border-radius:999px;background:var(--btn);color:var(--on-btn);font-weight:700;text-decoration:none}
.btn:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
h1,h2,h3{font-family:var(--h);line-height:1.12;margin:0 0 16px;letter-spacing:-0.01em}
h1{font-size:clamp(40px,6vw,72px)}h2{font-size:clamp(30px,4vw,44px)}h3{font-size:21px}
.hero{position:relative;min-height:min(86vh,760px);display:grid;align-items:end;color:#fff;background:var(--primary)}
.hero img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.05) 30%,rgba(0,0,0,.72))}
.hero .wrap{position:relative;z-index:1;padding-bottom:72px;padding-top:120px}
.hero p{font-size:20px;max-width:640px;margin:0 0 32px;color:rgba(255,255,255,.9)}
.hero.plain{color:var(--on-primary)}.hero.plain::after{display:none}.hero.plain p{color:var(--on-primary);opacity:.9}
.hero .btn{background:var(--paper);color:var(--ink)}
section{padding:96px 0}.eyebrow{text-transform:uppercase;letter-spacing:.14em;font-size:13px;font-weight:700;color:var(--link);margin:0 0 12px}
.grid{display:grid;gap:24px;grid-template-columns:repeat(auto-fill,minmax(260px,1fr))}
.card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:28px}
.card h3{margin-bottom:8px}.card p{margin:0;color:var(--muted)}
.soft{background:var(--wash)}
.about{display:grid;gap:48px;grid-template-columns:1fr 1fr;align-items:center}
.about img{border-radius:20px;aspect-ratio:4/3;object-fit:cover;width:100%}
.values{display:grid;gap:24px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.values div{border-top:3px solid var(--primary);padding-top:16px}.values p{margin:0;color:var(--muted)}
.closing{background:var(--primary);color:var(--on-primary);text-align:center}
.closing .btn{background:var(--paper);color:var(--ink)}
footer{padding:48px 0;border-top:1px solid var(--line);font-size:15px}
footer .wrap{display:flex;flex-wrap:wrap;gap:24px;justify-content:space-between;align-items:center}
footer .links{display:flex;flex-wrap:wrap;gap:16px}
${siteLook(B)}
@media (max-width:760px){nav{display:none}.about{grid-template-columns:1fr}section{padding:64px 0}.hero .wrap{margin-left:0}}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header><div class="wrap"><a href="#top" aria-label="${esc(b.name)} home"><img src="${logo}" alt="${esc(b.name)}"></a>
<nav aria-label="Main">${copy.offers && copy.offers.length ? '<a href="#offers">What we do</a>' : ''}<a href="#about">About</a><a href="#contact">Contact</a></nav>
<a class="btn" href="${esc(cta)}">${esc(copy.hero.cta || 'Get in touch')}</a></div></header>
<main id="main">
<section class="hero${hero ? '' : ' plain'}" id="top" style="padding:0">${hero ? `<img class="hero-img" src="${hero}" alt="" fetchpriority="high">` : ''}<div class="wrap">
<h1>${esc(copy.hero.headline)}</h1>${copy.hero.sub ? `<p>${esc(copy.hero.sub)}</p>` : ''}<a class="btn" href="${esc(cta)}">${esc(copy.hero.cta || 'Get in touch')}</a></div></section>
${copy.offers && copy.offers.length ? `<section id="offers"><div class="wrap"><p class="eyebrow">What we do</p><h2>${esc(b.industry ? `${b.name} offers` : 'Our services')}</h2><div class="grid" style="margin-top:32px">${copy.offers.map((o) => `<div class="card"><h3>${esc(o.name)}</h3>${o.desc ? `<p>${esc(o.desc)}</p>` : ''}</div>`).join('')}</div></div></section>` : ''}
<section id="about" class="soft"><div class="wrap about"><div><p class="eyebrow">About</p><h2>${esc(copy.about.title)}</h2><p>${esc(copy.about.body)}</p></div>${about ? `<img src="${about}" alt="${esc(b.name)}" loading="lazy">` : ''}</div></section>
${copy.values && copy.values.length ? `<section><div class="wrap"><p class="eyebrow">What we stand for</p><div class="values">${copy.values.map((v) => `<div><h3>${esc(v.title)}</h3>${v.desc ? `<p>${esc(v.desc)}</p>` : ''}</div>`).join('')}</div></div></section>` : ''}
<section class="closing" id="contact"><div class="wrap"><h2>${esc(copy.closing.headline)}</h2><p style="margin:0 auto 32px;max-width:560px">${contactItems.length ? contactItems.join(' &nbsp;·&nbsp; ').replace(/<a /g, '<a style="color:inherit" ') : 'Contact details to add'}</p><a class="btn" href="${esc(cta)}">${esc(copy.closing.cta || 'Get in touch')}</a></div></section>
</main>
<footer><div class="wrap"><img src="${logo}" alt="${esc(b.name)}" style="height:32px;width:auto"><div class="links">${socials.join('')}${web ? `<a href="https://${esc(web)}">${esc(web)}</a>` : ''}</div><span style="color:var(--muted)">&copy; ${new Date().getFullYear()} ${esc(b.name)}</span></div></footer>
</body></html>`;
}
async function webTab(view, ctx) {
  const p = ctx.p;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Building the website concept…</p>';
  const B = await brandContext(p);
  const copy = await webCopy(B);
  ctx.save();
  const page = await siteHTML(B, copy);
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Website concept</h2><p>One responsive page in the brand: hero, services, about, values and contact. A concept for the client to react to, not the finished site.</p></div>
          <div class="row"><div class="seg" role="group" aria-label="Preview width"><button type="button" data-w="100%" aria-pressed="true">Desktop</button><button type="button" data-w="390px" aria-pressed="false">Phone</button></div>
            <button class="btn" type="button" data-act="rewrite">${raw(ICON.refresh)} ${usingAI() ? 'Rewrite the words' : 'Rebuild'}</button>
            <button class="btn primary" type="button" data-act="html">${raw(ICON.down)} Download HTML</button></div></div>
        <p class="small muted" style="margin:-4px 0 16px">Words ${copy.by === 'ai' ? `drafted by ${toolName('text')}: check them` : copy.by === 'team' ? 'edited by the team' : 'taken from the brief'}.</p>
        <div style="display:flex;justify-content:center;background:var(--fill);border-radius:var(--r);padding:12px"><iframe class="site" id="site" title="Website concept preview" sandbox="allow-same-origin" style="width:100%;height:720px;border:0;border-radius:8px;background:#fff"></iframe></div>
      </section>
      <section class="card">
        <h2 class="h2">The words on the page</h2>
        <div class="fields" style="margin-top:16px">
          <label class="field"><span>Hero headline</span><input type="text" data-c="hero.headline" value="${copy.hero.headline || ''}"></label>
          <label class="field"><span>Button</span><input type="text" data-c="hero.cta" value="${copy.hero.cta || ''}"></label>
          <label class="field wide"><span>Hero line</span><input type="text" data-c="hero.sub" value="${copy.hero.sub || ''}"></label>
          <label class="field"><span>About title</span><input type="text" data-c="about.title" value="${copy.about.title || ''}"></label>
          <label class="field wide"><span>About text</span><textarea rows="4" data-c="about.body">${copy.about.body || ''}</textarea></label>
          <label class="field"><span>Closing headline</span><input type="text" data-c="closing.headline" value="${copy.closing.headline || ''}"></label>
        </div>
      </section>
    </div>`);
  const frame = $('#site');
  frame.srcdoc = page;
  let tmr;
  view.oninput = (e) => {
    const k = e.target.dataset.c;
    if (!k) return;
    const [a, bKey] = k.split('.');
    copy[a][bKey] = e.target.value; copy.by = 'team'; ctx.touch();
    clearTimeout(tmr); tmr = setTimeout(async () => { frame.srcdoc = await siteHTML(B, copy); }, 700);
  };
  view.onclick = async (e) => {
    const s = e.target.closest('[data-w]');
    if (s) { view.querySelectorAll('[data-w]').forEach((x) => x.setAttribute('aria-pressed', String(x === s))); frame.style.width = s.dataset.w; return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'rewrite') { busy(btn, true, 'Writing…'); await webCopy(B, true); ctx.touch(); webTab(view, ctx); }
      if (btn.dataset.act === 'html') download(textBlob(await siteHTML(B, copy), 'text/html'), `${slug(B.name)}-website-concept.html`);
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}

export async function files(ctx) {
  const B = await brandContext(ctx.p), n = slug(B.name);
  return [
    { name: `${n}-brand-guidelines.pdf`, data: await bookPDF(B, ctx) },
    ...await templateFiles(B),
    { name: `website/${n}-website-concept.html`, data: await siteHTML(B, await webCopy(B)) },
  ];
}
