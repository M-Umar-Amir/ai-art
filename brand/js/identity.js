// Step 1 · Logo & stationery: logo pack (or six concepts), print-ready stationery, email signature, social kit.
import { $, html, raw, esc, ICON, toast, download, canvasBlob, newCanvas, textBlob, slug, today } from './util.js';
import { assetBlob } from './store.js';
import { brandContext, logoOn, contain, cover, text, fit, font, device, rgba, mix, tint, onColor, contrast, conceptModel, drawModel, modelSVG, CONCEPTS, conceptsFor, conceptFonts, dropBrandCache, palOf, toSize, recolor, cmyk, trim } from './kit.js';
import { renderPreview, printPDF, zipBlob, pngOf, loadScript } from './exporter.js';

const PT = 0.3528; // 1 point in millimetres
const siteOf = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');

export async function render(view, ctx) {
  const tab = ctx.tab || 'logo';
  if (tab === 'stationery') return stationeryTab(view, ctx);
  if (tab === 'social') return socialTab(view, ctx);
  return logoTab(view, ctx);
}

// =====================================================================================================
// Logo pack
// =====================================================================================================
async function logoTab(view, ctx) {
  const p = ctx.p, b = p.brief, L = b.logo || {};
  if (L.kind !== 'image' && L.kind !== 'concept') return conceptsView(view, ctx);
  view.innerHTML = '<p class="muted"><span class="spin"></span> Preparing the logo pack…</p>';
  const B = await brandContext(p);
  const P = B.P;
  const variants = [
    ['color', 'Full colour', P.paper, B.logo.color], ['white', 'White', P.primary, B.logo.white],
    ['black', 'Black', tint(P.ink, 0.92), B.logo.black], ['mono', 'Single colour', P.paper, B.logo.mono],
    ...(B.logo.dark ? [['dark', 'Full colour on dark', P.ink, B.logo.dark]] : []),
  ];
  view.innerHTML = String(html`
    <div class="stack-lg">
      ${L.kind === 'concept' ? html`<div class="notice warn"><span><b>Concept logo.</b> A designer redraws the chosen concept as a clean vector before it goes to print (roadmap rule). <button class="btn sm" type="button" data-act="reconcept" style="margin-left:8px">Choose another concept</button></span></div>` : ''}
      <section class="card">
        <div class="card-h"><div><h2 class="h2">The logo in every version</h2><p>Transparent PNGs for screens and vector SVGs for print and large sizes.</p></div>
          <button class="btn primary" type="button" data-act="pack">${raw(ICON.down)} Download the logo pack</button></div>
        <div class="grid" style="--min:220px">${variants.map(([k, label, bg]) => html`
          <div class="tile"><div class="thumb plain" style="background:${bg};min-height:160px" data-v="${k}"></div>
            <div class="tile-h"><b>${label}</b><span class="row"><button class="btn sm" type="button" data-act="png" data-v="${k}">PNG</button><button class="btn sm" type="button" data-act="svg" data-v="${k}">SVG</button></span></div></div>`)}</div>
        <p class="small muted" style="margin-top:16px">${L.kind === 'concept' ? 'SVGs are exact vectors of the concept.' : L.vector ? 'The full-colour SVG is the client\'s own vector file; the other versions are recoloured from it.' : 'No vector file from the client yet: SVGs are traced automatically from the picture. Check them at large size before print, or ask the client for the vector file.'}</p>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Icon and favicons</h2><p>For app icons, social profiles and the browser tab.</p></div>
          <button class="btn" type="button" data-act="favicons">${raw(ICON.down)} Download icons</button></div>
        <div class="row" style="gap:24px;align-items:flex-end" id="icons"></div>
      </section>
      <section class="card">
        <h2 class="h2">Logo rules</h2>
        <ul class="small" style="margin:8px 0 0;padding-left:20px;line-height:1.7">
          <li>Keep clear space around the logo equal to a quarter of its height.</li>
          <li>Minimum size: 25 mm wide in print, 120 pixels on screen.</li>
          <li>Use the white version on the brand colour and on photos; the full-colour version on light backgrounds.</li>
          <li>Never stretch, rotate, recolour or add effects to the logo.</li>
        </ul>
      </section>
    </div>`);
  variants.forEach(([k, , , cv]) => { const t = view.querySelector(`.thumb[data-v="${k}"]`); const c = toSize(cv, Math.min(cv.width, 520), Math.min(cv.width, 520) / cv.width * cv.height); c.style.maxHeight = '120px'; c.style.width = 'auto'; t.append(c); });
  const icons = $('#icons');
  [[B.logo.icon.color, 96, 'App icon'], [B.logo.icon.color, 48, ''], [B.logo.icon.color, 32, 'Favicon'], [B.logo.icon.color, 16, '']].forEach(([cv, s, label]) => {
    const w = document.createElement('div'); w.className = 'stack'; w.style.gap = '6px'; w.style.alignItems = 'center';
    const c = toSize(cv, s * 2, s * 2); c.style.width = `${s}px`; c.style.height = `${s}px`; c.style.borderRadius = s > 40 ? '18%' : '3px';
    w.append(c); const l = document.createElement('span'); l.className = 'tiny muted'; l.textContent = label || `${s} px`; w.append(l); icons.append(w);
  });
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const a = btn.dataset.act, v = btn.dataset.v;
    try {
      if (a === 'reconcept') { b.logo = { kind: 'none' }; dropBrandCache(); ctx.touch(); ctx.touch('brief'); ctx.rerender(); return; }
      if (a === 'png') download(await pngOf(variantCanvas(B, v)), `${slug(B.name)}-logo-${v}.png`);
      if (a === 'svg') { busy(btn, true); download(textBlob(await variantSVG(B, v), 'image/svg+xml'), `${slug(B.name)}-logo-${v}.svg`); busy(btn, false, 'SVG'); }
      if (a === 'favicons') { const fs = await iconFiles(B); download(await zipBlob(fs), `${slug(B.name)}-icons.zip`); }
      if (a === 'pack') { busy(btn, true, 'Building the pack…'); download(await zipBlob(await logoPackFiles(B)), `${slug(B.name)}-logo-pack.zip`); busy(btn, false, `${ICON.down} Download the logo pack`); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}
function busy(btn, on, label) {
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin"></span> ${label || 'Working…'}`; }
  else { btn.disabled = false; btn.innerHTML = label || btn.dataset.label || btn.innerHTML; }
}
const variantCanvas = (B, v) => ({ color: B.logo.color, white: B.logo.white, black: B.logo.black, mono: B.logo.mono, dark: B.logo.dark }[v] || B.logo.color);

// SVG of a logo version: exact for concepts; the client's vector or an automatic trace for pictures.
const traced = new Map();
async function variantSVG(B, v) {
  const L = B.brief.logo;
  if (B.logo.model) return modelSVG(B.logo.model, v, B.P);
  const fill = { white: '#FFFFFF', black: B.P.ink, mono: B.P.primary }[v];
  let svg = null;
  if (L.vector) {
    const blob = await assetBlob(L.vector);
    if (blob) svg = await blob.text();
  }
  // one-colour versions trace the one-colour picture, so details inside a badge stay see-through (19 Dec)
  if (!svg) svg = await traceSVG(fill ? B.logo.white : v === 'dark' && B.logo.dark ? B.logo.dark : B.logo.color, `${L.asset}:${fill ? 'mask' : v === 'dark' ? 'dark' : 'color'}`, B);
  if (!fill) return svg;
  // one-colour versions: every filled shape in the one colour, see-through parts stay see-through
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  doc.querySelectorAll('style').forEach((s) => s.remove());
  doc.querySelectorAll('*').forEach((el) => {
    if (el.hasAttribute('fill') && el.getAttribute('fill') !== 'none') el.setAttribute('fill', fill);
    if (el.hasAttribute('stroke') && el.getAttribute('stroke') !== 'none') el.setAttribute('stroke', fill);
    const st = el.getAttribute('style');
    if (st) el.setAttribute('style', st.replace(/fill\s*:\s*(?!none)[^;]+/g, `fill:${fill}`).replace(/stroke\s*:\s*(?!none)[^;]+/g, `stroke:${fill}`));
  });
  const root = doc.documentElement;
  if (!root.hasAttribute('fill')) root.setAttribute('fill', fill);
  return new XMLSerializer().serializeToString(doc);
}
async function traceSVG(canvas, key, B) {
  if (traced.has(key)) return traced.get(key);
  await loadScript('/brand/vendor/imagetracer.js');
  const s = Math.min(1, 1000 / Math.max(canvas.width, canvas.height));
  const c = toSize(canvas, canvas.width * s, canvas.height * s);
  const id = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const colors = Math.max(2, Math.min(8, (await import('./kit.js')).paletteOf(canvas, 8).filter((x) => x.share > 0.01).length + 1));
  const svg = window.ImageTracer.imagedataToSVG(id, { numberofcolors: colors, colorsampling: 2, ltres: 0.5, qtres: 0.5, pathomit: 10, rightangleenhance: true, blurradius: 0, strokewidth: 0, roundcoords: 1, viewbox: true, desc: false, scale: 1 / s });
  // drop the fully see-through layer the tracer adds
  const out = svg.replace(/<path[^>]*opacity="0"[^>]*\/>/g, '');
  traced.set(key, out);
  return out;
}
// .ico with 16, 32 and 48 px PNG images inside
async function makeIco(src) {
  const sizes = [16, 32, 48];
  const pngs = await Promise.all(sizes.map(async (s) => new Uint8Array(await (await canvasBlob(toSize(src, s, s))).arrayBuffer())));
  const head = 6 + 16 * sizes.length;
  const total = head + pngs.reduce((a, b) => a + b.length, 0);
  const buf = new Uint8Array(total), dv = new DataView(buf.buffer);
  dv.setUint16(0, 0, true); dv.setUint16(2, 1, true); dv.setUint16(4, sizes.length, true);
  let off = head;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    buf[e] = s; buf[e + 1] = s; buf[e + 2] = 0; buf[e + 3] = 0;
    dv.setUint16(e + 4, 1, true); dv.setUint16(e + 6, 32, true); dv.setUint32(e + 8, pngs[i].length, true); dv.setUint32(e + 12, off, true);
    buf.set(pngs[i], off); off += pngs[i].length;
  });
  return new Blob([buf], { type: 'image/x-icon' });
}
async function iconFiles(B) {
  const ic = B.logo.icon.color;
  const sq = (s) => { const c = newCanvas(s, s); contain(c.getContext('2d'), ic, 0, 0, s, s); return c; };
  // app icons need a solid square: the mark on paper with room around it (phones fill see-through parts black)
  const app = (s) => { if (!B.logo.icon.mark) return sq(s); const c = newCanvas(s, s), x = c.getContext('2d'); x.fillStyle = B.P.paper; x.fillRect(0, 0, s, s); contain(x, ic, s * 0.14, s * 0.14, s * 0.72, s * 0.72); return c; };
  return [
    { name: 'favicon.ico', data: await makeIco(sq(256)) },
    ...await Promise.all([[16, 'favicon-16.png', sq], [32, 'favicon-32.png', sq], [180, 'apple-touch-icon.png', app], [192, 'icon-192.png', app], [512, 'icon-512.png', app], [1024, 'icon-1024.png', app]]
      .map(async ([s, n, f]) => ({ name: n, data: await pngOf(f(s)) }))),
    { name: 'icon-white.png', data: await pngOf(B.logo.icon.white) },
  ];
}
export async function logoPackFiles(B) {
  const n = slug(B.name), files = [];
  for (const v of ['color', 'white', 'black', 'mono', ...(B.logo.dark ? ['dark'] : [])]) {
    files.push({ name: `logo/${v}/${n}-logo-${v}.png`, data: await pngOf(variantCanvas(B, v)) });
    try { files.push({ name: `logo/${v}/${n}-logo-${v}.svg`, data: await variantSVG(B, v) }); } catch (e) { console.error(e); }
  }
  (await iconFiles(B)).forEach((f) => files.push({ name: `logo/icon/${f.name}`, data: f.data }));
  const P = B.P;
  files.push({ name: 'logo/README.txt', data: [`${B.name}: logo pack`, `Made ${today()} by Epical Studio.`, '',
    'color: full-colour logo for light backgrounds', ...(B.logo.dark ? ['dark: full-colour logo for dark backgrounds and photos (the logo as the brand draws it)'] : []), 'white: for the brand colour, dark backgrounds and photos', 'black: one-colour print, stamps and forms', 'mono: one-colour logo in the primary brand colour', 'icon: square mark for app icons, social profiles and favicons', '',
    `Colours: primary ${P.primary} (CMYK approx. ${cmyk(P.primary).join('/')}), secondary ${P.secondary}, accent ${P.accent}, ink ${P.ink}.`,
    'CMYK values are approximate conversions: confirm them on a printed proof.',
    B.brief.logo.kind === 'concept' ? 'This is a concept logo: a designer redraws it as a clean vector before print.' : (B.brief.logo.vector ? 'The full-colour SVG is the client\'s own vector file.' : 'SVG files were traced automatically from a picture: check them before large-format print.'),
    'Clear space: a quarter of the logo height on every side. Minimum size: 25 mm wide in print, 120 px on screen.'].join('\n') });
  return files;
}

// ---------- concepts (no logo yet) ----------
async function conceptsView(view, ctx) {
  const p = ctx.p, b = p.brief;
  const fonts = conceptFonts(b);
  p.identity.conceptFont = p.identity.conceptFont || 0;
  const fontName = fonts[p.identity.conceptFont % fonts.length];
  const order = conceptsFor(b);
  view.innerHTML = String(html`
    <div class="stack-lg">
      <div class="notice"><span><b>This brand has no logo yet.</b> Here are six concepts in the brand's colours. The client picks one; a designer then redraws it as a clean vector before print. Already have a logo? <a href="#/p/${p.id}/brief">Add it in the brief</a>.</span></div>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Six concepts</h2><p>Typeface: ${fontName}. Colours from the brief.</p></div>
          <button class="btn" type="button" data-act="more">${raw(ICON.refresh)} Try another typeface</button></div>
        <div class="grid" style="--min:260px" id="concepts">${order.map((c, i) => html`<div class="tile"><div class="thumb plain" style="min-height:170px;background:#fff" data-style="${c.style}"><span class="spin"></span></div>
          <div class="tile-h"><b>${c.name}</b>${i === 0 ? html`<small>Best fit for the Look &amp; feel rules</small>` : ''}<button class="btn sm primary" type="button" data-act="pick" data-style="${c.style}">Choose</button></div></div>`)}</div>
      </section>
    </div>`);
  const P = palOf(b);
  for (const c of order) {
    try {
      const m = await conceptModel({ style: c.style, font: fontName }, b);
      const cv = drawModel(m, 'color', P, 900);
      cv.style.maxWidth = '100%'; cv.style.maxHeight = '110px'; cv.style.width = 'auto';
      const t = view.querySelector(`.thumb[data-style="${c.style}"]`); t.innerHTML = ''; t.append(cv);
    } catch (e) { const t = view.querySelector(`.thumb[data-style="${c.style}"]`); t.innerHTML = `<span class="muted small">${esc(e.message)}</span>`; }
  }
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'more') { p.identity.conceptFont++; ctx.save(); conceptsView(view, ctx); }
    if (btn.dataset.act === 'pick') {
      const spec = { style: +btn.dataset.style, font: fontName };
      const m = await conceptModel(spec, b);
      const thumb = drawModel(m, 'color', P, 240).toDataURL('image/png');
      b.logo = { kind: 'concept', spec, thumb, from: 'concept chosen in step 1' };
      b.sources.logo = 'concept chosen in step 1';
      if (!b.fonts.heading) b.fonts.heading = fontName;
      dropBrandCache(); ctx.touch(); ctx.touch('brief'); ctx.refreshSide();
      toast('Concept chosen: the logo pack is ready', 'good');
      logoTab(view, ctx);
    }
  };
}

// =====================================================================================================
// Stationery (millimetres; (0,0) is the trim corner; backgrounds run 3 mm past it for the bleed)
// =====================================================================================================
const fill = (ctx, color, w, h) => { ctx.fillStyle = color; ctx.fillRect(-3, -3, w + 6, h + 6); };
function people(B, ctx) {
  const pr = ctx.p.identity.person || {}, c = B.brief.contact || {};
  return { name: pr.name || B.name, role: pr.role || (pr.name ? '' : B.brief.tagline || B.brief.industry || ''), phone: pr.phone || c.phone || '', email: pr.email || c.email || '', web: siteOf(c.website), address: c.address || '' };
}
const devColors = (B, bg) => [mix(bg, onColor(bg, B.P.ink), 0.12), mix(bg, B.P.accent, 0.5)];

export function stationeryItems(B, ctx) {
  const P = B.P, st = ctx.p.identity.style || 'classic', who = people(B, ctx), F = B.F;
  const contactLines = [who.phone, who.email, who.web, who.address].filter(Boolean);
  const companyLines = [B.brief.contact.address, B.brief.contact.phone, B.brief.contact.email, siteOf(B.brief.contact.website)].filter(Boolean);
  const small = (c, s, x, y, o = {}) => text(c, s, x, y, { fam: F.b, size: (o.pt || 7.5) * PT, color: o.color || P.muted, maxW: o.maxW, align: o.align || 'left', lh: o.lh || 1.45, weight: o.weight || 400, maxLines: o.maxLines });
  const footer = (c, w, h, color = P.muted) => {
    c.fillStyle = P.line; c.fillRect(18, h - 18, w - 36, 0.25);
    small(c, [B.name, ...companyLines].join('  ·  '), w / 2, h - 15.5, { pt: 6.8, align: 'center', color, maxW: w - 36, maxLines: 2 });
  };
  const cardFront = (c, { w, h }) => {
    if (st === 'band') { fill(c, P.primary, w, h); device(c, B.device, w * 0.5, -3, w * 0.5 + 3, h + 6, devColors(B, P.primary), 1); contain(c, logoOn(B, P.primary), 12, 14, w * 0.6, h - 28, 0, 0.5); }
    else if (st === 'minimal') { fill(c, P.paper, w, h); contain(c, logoOn(B, P.paper), 7, 7, 36, 13, 0, 0); if (B.brief.tagline) small(c, B.brief.tagline, 7, h - 11, { pt: 7, maxW: w - 14, maxLines: 1 }); }
    else { fill(c, P.paper, w, h); contain(c, logoOn(B, P.paper), 12, 12, w - 24, h - 29); c.fillStyle = P.primary; c.fillRect(-3, h - 5, w + 6, 8); }
  };
  const cardBack = (c, { w, h }) => {
    const bg = st === 'minimal' ? P.paper : P.paper;
    fill(c, bg, w, h);
    let x = 7;
    if (st === 'band') { c.fillStyle = P.primary; c.fillRect(-3, -3, 25, h + 6); contain(c, B.logo.icon.white, 5, h / 2 - 6, 12, 12); x = 29; }
    else contain(c, B.logo.icon.color, w - 17, 7, 10, 10);
    const al = st === 'minimal' ? 'center' : 'left', ax = st === 'minimal' ? w / 2 : x;
    let y = st === 'minimal' ? 12 : 8;
    const n = text(c, who.name, ax, y, { fam: F.h, size: 10.5 * PT, weight: 700, color: P.ink, align: al, maxW: w - x - 20 }); y += n.h + 0.6;
    if (who.role) { y += small(c, who.role, ax, y, { pt: 7, align: al, maxW: w - x - 8, maxLines: 1 }).h; }
    c.fillStyle = P.accent; c.fillRect(st === 'minimal' ? w / 2 - 6 : x, y + 2, 12, 0.6); y += 5.5;
    contactLines.slice(0, 4).forEach((l) => { y += small(c, l, ax, y, { pt: 7, color: P.ink, align: al, maxW: w - x - 7, maxLines: 2 }).h + 0.4; });
  };
  const letterhead = (c, { w, h }) => {
    fill(c, P.paper, w, h);
    if (st === 'band') {
      c.fillStyle = P.primary; c.fillRect(-3, -3, w + 6, 39);
      device(c, B.device, w * 0.62, -3, w * 0.38 + 3, 39, devColors(B, P.primary), 1);
      contain(c, logoOn(B, P.primary), 18, 10, 62, 16, 0, 0.5);
      c.fillStyle = P.accent; c.fillRect(-3, h - 4, w + 6, 7);
      footer(c, w, h - 4);
    } else if (st === 'minimal') {
      contain(c, logoOn(B, P.paper), w / 2 - 35, 16, 70, 16, 0.5, 0);
      small(c, [B.name, ...companyLines].join('  ·  '), w / 2, h - 14, { pt: 6.8, align: 'center', maxW: w - 36, maxLines: 2 });
    } else {
      c.fillStyle = P.primary; c.fillRect(-3, -3, w + 6, 5.5);
      contain(c, logoOn(B, P.paper), 18, 15, 62, 18, 0, 0);
      let y = 16;
      companyLines.forEach((l) => { y += small(c, l, w - 18, y, { pt: 7.5, align: 'right', maxW: 70, maxLines: 2 }).h + 0.3; });
      footer(c, w, h);
    }
  };
  const slip = (c, { w, h }) => {
    fill(c, P.paper, w, h);
    if (st === 'band') { c.fillStyle = P.primary; c.fillRect(-3, -3, 66, h + 6); contain(c, logoOn(B, P.primary), 10, 14, 44, h - 28); text(c, 'With compliments', 76, 34, { fam: F.h, size: 20 * PT, weight: 400, color: P.ink }); let y = 50; companyLines.forEach((l) => { y += small(c, l, 76, y, { pt: 7.5, maxW: w - 94 }).h; }); return; }
    contain(c, logoOn(B, P.paper), 18, 14, 56, 16, 0, 0);
    text(c, 'With compliments', 18, 46, { fam: F.h, size: 20 * PT, weight: 400, color: P.ink });
    let y = 15;
    companyLines.forEach((l) => { y += small(c, l, w - 18, y, { pt: 7.5, align: 'right', maxW: 72, maxLines: 2 }).h + 0.3; });
    if (st !== 'minimal') { c.fillStyle = P.primary; c.fillRect(-3, h - 4, w + 6, 7); }
  };
  const envelope = (c, { w, h }) => {
    fill(c, P.paper, w, h);
    if (st === 'band') { c.fillStyle = P.primary; c.fillRect(-3, -3, 9, h + 6); }
    contain(c, logoOn(B, P.paper), st === 'band' ? 16 : 12, 10, 48, 14, 0, 0);
    let y = 28;
    [B.brief.contact.address, siteOf(B.brief.contact.website)].filter(Boolean).forEach((l) => { y += small(c, l, st === 'band' ? 16 : 12, y, { pt: 6.5, maxW: 80, maxLines: 2 }).h; });
    if (st === 'classic') { c.fillStyle = P.accent; c.fillRect(12, 25.5, 14, 0.5); }
  };
  const docSheet = (title, isQuote) => (c, { w, h }) => {
    fill(c, P.paper, w, h);
    if (st !== 'minimal') { c.fillStyle = P.primary; c.fillRect(-3, -3, w + 6, st === 'band' ? 8 : 4); }
    contain(c, logoOn(B, P.paper), 18, 16, 56, 16, 0, 0);
    text(c, title, w - 18, 15, { fam: F.h, size: 22 * PT, weight: 700, color: P.ink, align: 'right' });
    const meta = isQuote ? ['Quote no.', 'Date', 'Valid until'] : ['Invoice no.', 'Date', 'Due date'];
    meta.forEach((m, i) => { const y = 27 + i * 5.2; small(c, m, w - 62, y, { pt: 8, color: P.muted }); c.fillStyle = P.line; c.fillRect(w - 44, y + 3.6, 26, 0.25); });
    small(c, 'From', 18, 47, { pt: 7.5, color: P.primary, weight: 700 });
    text(c, B.name, 18, 52, { fam: F.h, size: 9 * PT, weight: 700, color: P.ink, maxW: 80 });
    let y = 57; companyLines.forEach((l) => { y += small(c, l, 18, y, { pt: 7.5, maxW: 80, maxLines: 2 }).h; });
    small(c, isQuote ? 'Prepared for' : 'Bill to', 112, 47, { pt: 7.5, color: P.primary, weight: 700 });
    for (let i = 0; i < 4; i++) { c.fillStyle = P.line; c.fillRect(112, 56 + i * 6, w - 130, 0.25); }
    const top = 88, cols = [[18, 'Description', 'left'], [w - 72, 'Qty', 'right'], [w - 46, 'Rate', 'right'], [w - 18, 'Amount', 'right']];
    c.fillStyle = P.primary; c.fillRect(18, top, w - 36, 8);
    cols.forEach(([x, l, al]) => small(c, l, al === 'left' ? x + 3 : x - 3, top + 2.2, { pt: 7.5, color: P.onPrimary, weight: 700, align: al }));
    for (let i = 1; i <= 8; i++) { c.fillStyle = P.line; c.fillRect(18, top + 8 + i * 9, w - 36, 0.25); }
    const ty = top + 8 + 9 * 8 + 6;
    ['Subtotal', 'Tax', 'Total'].forEach((l, i) => {
      const yy = ty + i * 7.5;
      if (l === 'Total') { c.fillStyle = P.soft; c.fillRect(w - 80, yy - 1.5, 62, 7.5); }
      text(c, l, w - 77, yy, { fam: l === 'Total' ? F.h : F.b, size: (l === 'Total' ? 9 : 8) * PT, weight: l === 'Total' ? 700 : 400, color: P.ink });
    });
    const ny = ty + 28;
    small(c, isQuote ? 'Terms' : 'Payment details', 18, ny, { pt: 7.5, color: P.primary, weight: 700 });
    for (let i = 0; i < 3; i++) { c.fillStyle = P.line; c.fillRect(18, ny + 9 + i * 6, 90, 0.25); }
    if (isQuote) {
      small(c, 'Accepted by (name, signature, date)', 112, ny, { pt: 7.5, color: P.primary, weight: 700 });
      c.fillStyle = P.line; c.fillRect(112, ny + 21, w - 130, 0.25);
    } else small(c, 'Thank you for your business.', 112, ny + 4, { pt: 8, color: P.ink });
    footer(c, w, h);
  };
  return [
    { key: 'card-front', name: 'Business card, front', w: 85, h: 55, draw: cardFront },
    { key: 'card-back', name: 'Business card, back', w: 85, h: 55, draw: cardBack },
    { key: 'letterhead', name: 'Letterhead (A4)', w: 210, h: 297, draw: letterhead },
    { key: 'slip', name: 'Compliment slip', w: 210, h: 99, draw: slip },
    { key: 'envelope', name: 'DL envelope', w: 220, h: 110, draw: envelope },
    { key: 'invoice', name: 'Invoice (A4)', w: 210, h: 297, draw: docSheet('INVOICE', false) },
    { key: 'quotation', name: 'Quotation (A4)', w: 210, h: 297, draw: docSheet('QUOTATION', true) },
  ];
}

// Email signature: plain table HTML that works in Gmail and Outlook (web-safe font, hosted logo).
export function signatureHTML(B, ctx, logoSrc) {
  const who = people(B, ctx), P = B.P;
  const ink = P.ink, accent = contrast(P.primary, '#FFFFFF') >= 3 ? P.primary : P.ink;
  const link = (href, label) => `<a href="${esc(href)}" style="color:${accent};text-decoration:none">${esc(label)}</a>`;
  return `<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;color:${ink};font-size:13px;line-height:1.45">
  <tr>
    <td style="padding:0 16px 0 0;vertical-align:middle;border-right:2px solid ${accent}"><img src="${esc(logoSrc)}" alt="${esc(B.name)}" width="120" style="display:block;width:120px;height:auto;border:0"></td>
    <td style="padding:0 0 0 16px;vertical-align:middle">
      <strong style="font-size:15px;color:${ink}">${esc(who.name)}</strong>${who.role ? `<br><span style="color:${P.muted}">${esc(who.role)}${who.name !== B.name ? ` · ${esc(B.name)}` : ''}</span>` : ''}
      ${who.phone ? `<br>${link(`tel:${who.phone.replace(/[^\d+]/g, '')}`, who.phone)}` : ''}${who.email ? `<br>${link(`mailto:${who.email}`, who.email)}` : ''}${who.web ? `<br>${link(`https://${who.web}`, who.web)}` : ''}
    </td>
  </tr>
</table>`;
}

async function stationeryTab(view, ctx) {
  const p = ctx.p;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Laying out the stationery…</p>';
  const B = await brandContext(p);
  const items = stationeryItems(B, ctx);
  const pr = p.identity.person;
  const styles = [['classic', 'Classic'], ['band', 'Bold band'], ['minimal', 'Minimal']];
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="row-between"><div><h2 class="h2">Layout</h2><p class="muted small">One style across every piece.</p></div>
          <div class="seg" role="group" aria-label="Stationery style">${styles.map(([k, l]) => html`<button type="button" data-style="${k}" aria-pressed="${(p.identity.style || 'classic') === k}">${l}</button>`)}</div></div>
        <div class="divider" style="margin:20px 0"></div>
        <p class="label">Business card holder</p>
        <div class="fields" style="margin-top:8px">
          ${[['name', 'Name'], ['role', 'Role'], ['phone', 'Phone'], ['email', 'Email']].map(([k, l]) => html`<label class="field"><span>${l}</span><input type="text" data-person="${k}" value="${pr[k] || ''}" placeholder="${k === 'name' ? B.name : k === 'phone' ? B.brief.contact.phone || '' : k === 'email' ? B.brief.contact.email || '' : ''}"></label>`)}
        </div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Print pieces</h2><p>Each PDF has 3 mm bleed, crop marks and 300 dpi pages.</p></div>
          <button class="btn primary" type="button" data-act="pack">${raw(ICON.down)} Download the print pack</button></div>
        <div class="grid" style="--min:260px">${items.map((it) => html`<div class="tile"><div class="thumb shadowed plain" data-item="${it.key}" style="min-height:200px"><span class="spin"></span></div>
          <div class="tile-h"><span><b>${it.name}</b><small>${it.w} × ${it.h} mm</small></span><span class="row"><button class="btn sm" type="button" data-act="pdf" data-item="${it.key}">PDF</button><button class="btn sm" type="button" data-act="png1" data-item="${it.key}">PNG</button></span></div></div>`)}</div>
        <div class="notice warn" style="margin-top:20px"><span><b>Before the first print run:</b> these PDFs are in RGB colour. Ask the printer to convert to CMYK (or send us their profile) and approve one printed proof. CMYK conversion plugs in here later.</span></div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Email signature</h2><p>Works in Gmail and Outlook. Email apps need the logo hosted online.</p></div>
          <div class="row"><button class="btn" type="button" data-act="sig-copy">${raw(ICON.copy)} Copy signature</button><button class="btn" type="button" data-act="sig-html">HTML file</button></div></div>
        <label class="field" style="max-width:560px"><span>Logo link used in the signature</span><input type="url" id="sigLogo" value="${p.identity.sigLogo || B.brief.logo.sourceUrl || ''}" placeholder="https://client-website.com/logo.png"><small>Upload the PNG logo to the client's website and paste its link here. Without it, the signature shows no logo in other people's inboxes.</small></label>
        <div class="thumb plain" style="justify-content:start;place-items:start;padding:24px;background:#fff;margin-top:16px" id="sigPrev"></div>
      </section>
    </div>`);
  // previews
  for (const it of items) {
    const box = view.querySelector(`.thumb[data-item="${it.key}"]`);
    try { const c = await renderPreview(it, it.w > 150 ? 520 : 440); c.style.maxHeight = '300px'; c.style.width = 'auto'; box.innerHTML = ''; box.append(c); } catch (e) { box.innerHTML = `<span class="small muted">${esc(e.message)}</span>`; }
  }
  const sig = async () => {
    const url = $('#sigLogo').value.trim();
    const preview = url || (await canvasBlob(B.logo.color).then((b) => URL.createObjectURL(b)));
    $('#sigPrev').innerHTML = signatureHTML(B, ctx, preview);
  };
  sig();
  view.oninput = (e) => {
    const k = e.target.dataset.person;
    if (k) { p.identity.person[k] = e.target.value; ctx.touch(); }
    if (e.target.id === 'sigLogo') { p.identity.sigLogo = e.target.value.trim(); ctx.save(); sig(); }
  };
  view.onchange = (e) => { if (e.target.dataset.person) stationeryTab(view, ctx); };
  view.onclick = async (e) => {
    const s = e.target.closest('[data-style]');
    if (s && s.closest('.seg')) { p.identity.style = s.dataset.style; ctx.touch(); stationeryTab(view, ctx); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const a = btn.dataset.act, it = items.find((x) => x.key === btn.dataset.item);
    try {
      if (a === 'pdf') { busy(btn, true, ''); download(await printPDF([it], { title: `${B.name} ${it.name}` }), `${slug(B.name)}-${it.key}-print.pdf`); busy(btn, false, 'PDF'); }
      if (a === 'png1') { const c = await renderPreview(it, Math.round(it.w / 25.4 * 300)); download(await pngOf(c), `${slug(B.name)}-${it.key}.png`); }
      if (a === 'sig-copy') {
        const h = signatureHTML(B, ctx, $('#sigLogo').value.trim() || 'https://YOUR-WEBSITE/logo.png');
        if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([h], { type: 'text/html' }), 'text/plain': new Blob([h], { type: 'text/plain' }) })]);
        else await navigator.clipboard.writeText(h);
        toast('Copied: paste it into Gmail or Outlook signature settings', 'good');
      }
      if (a === 'sig-html') download(textBlob(sigPage(B, ctx), 'text/html'), `${slug(B.name)}-email-signature.html`);
      if (a === 'pack') { busy(btn, true, 'Building the print pack…'); download(await zipBlob(await stationeryFiles(B, ctx)), `${slug(B.name)}-stationery.zip`); busy(btn, false, `${ICON.down} Download the print pack`); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}
function sigPage(B, ctx) {
  return `<!doctype html><meta charset="utf-8"><title>${esc(B.name)} email signature</title><body style="font-family:Arial,sans-serif;padding:32px">
<p style="color:#555;font-size:13px">Select everything below the line, copy, and paste it into Gmail (Settings, Signature) or Outlook (Signatures).</p><hr><br>
${signatureHTML(B, ctx, ctx.p.identity.sigLogo || B.brief.logo.sourceUrl || 'https://YOUR-WEBSITE/logo.png')}</body>`;
}
export async function stationeryFiles(B, ctx) {
  const n = slug(B.name), items = stationeryItems(B, ctx), out = [];
  out.push({ name: `stationery/${n}-business-card-print.pdf`, data: await printPDF(items.filter((i) => i.key.startsWith('card')), { title: `${B.name} business card` }) });
  for (const it of items.filter((i) => !i.key.startsWith('card'))) out.push({ name: `stationery/${n}-${it.key}-print.pdf`, data: await printPDF([it], { title: `${B.name} ${it.name}` }) });
  for (const it of items) out.push({ name: `stationery/previews/${n}-${it.key}.png`, data: await pngOf(await renderPreview(it, it.w > 150 ? 1240 : 1000)) });
  out.push({ name: `stationery/${n}-email-signature.html`, data: sigPage(B, ctx) });
  out.push({ name: 'stationery/PRINT-NOTES.txt', data: 'Print PDFs: trim size as named, 3 mm bleed on every side, crop marks, 300 dpi, RGB colour.\nAsk the printer to convert to CMYK with their profile, and approve one printed proof before the run.\nBusiness card PDF: page 1 front, page 2 back.' });
  return out;
}

// =====================================================================================================
// Social kit (pixels)
// =====================================================================================================
// 19 Dec (client: "too template driven"): the real mark on profile pictures; covers built from the brand's own photos
// (subject kept in frame) with the brand's colour and edge lines; highlights are photo crops in the brand's colours.
export function socialItems(B) {
  const P = B.P, F = B.F, S = B.S || {};
  const topics = [...(B.brief.offers || []).slice(0, 4), 'Contact'].slice(0, 5);
  while (topics.length < 4) topics.unshift(['About', 'Work', 'Reviews'][topics.length] || 'News');
  const photos = B.photos || [];
  // the brand's own strong canvas colour (navy for Faysal): the first design that sits on a colour, not on paper
  const d0 = (S.designs || []).find((d) => P[d.bg] && contrast(P[d.bg], '#FFFFFF') >= 3) || (S.designs || [])[0] || null;
  const base = d0 && P[d0.bg] && contrast(P[d0.bg], '#FFFFFF') >= 3 ? P[d0.bg] : contrast(P.primary, '#FFFFFF') >= 3 ? P.primary : P.ink;
  const lines = (d0 && d0.lines) || [];
  const edge = (c, W, H) => { for (const l of lines) { const t = Math.max(2, l.weight * Math.min(W, H)); c.fillStyle = P[l.color] || P.accent; if (l.edge === 'top') c.fillRect(0, 0, W, t); else if (l.edge === 'bottom') c.fillRect(0, H - t, W, t); else if (l.edge === 'left') c.fillRect(0, 0, t, H); else c.fillRect(W - t, 0, t, H); } };
  const profile = (bg) => (c, W, H) => {
    c.fillStyle = bg; c.fillRect(0, 0, W, H);
    const light = contrast('#FFFFFF', bg) < 3;
    const ic = light ? B.logo.icon.color : B.logo.icon.white;
    const useIcon = B.logo.icon.mark || B.logo.kind !== 'image' || B.logo.aspect < 1.6;
    if (useIcon) contain(c, ic, W * 0.2, H * 0.2, W * 0.6, H * 0.6);
    else contain(c, logoOn(B, bg), W * 0.14, H * 0.3, W * 0.72, H * 0.4);
  };
  const coverArt = (safe, i) => (c, W, H) => {
    const s = safe || { x: W * 0.08, y: H * 0.18, w: W * 0.5, h: H * 0.64 };
    const ph = photos.length ? photos[i % photos.length] : null;
    c.fillStyle = base; c.fillRect(0, 0, W, H);
    if (ph) {
      // the photo fills the side away from the words; the brand colour carries the words
      const px = s.x + s.w * 0.72;
      cover(c, ph, px, 0, W - px, H);
      const g = c.createLinearGradient(px - W * 0.02, 0, px + (W - px) * 0.45, 0);
      g.addColorStop(0, base); g.addColorStop(1, rgba(base, 0));
      c.fillStyle = g; c.fillRect(px - W * 0.02, 0, (W - px) * 0.5 + W * 0.02, H);
    } else device(c, B.device, W * 0.55, 0, W * 0.45, H, devColors(B, base), 1);
    edge(c, W, H);
    const lr = contain(c, logoOn(B, base), s.x, s.y, s.w * 0.62, s.h * (B.brief.tagline ? 0.42 : 0.7), 0, 0.5);
    if (B.brief.tagline) {
      const size = fit(c, B.brief.tagline, { fam: F.h, max: s.h * 0.2, min: 10, maxW: s.w * 0.68, maxH: s.h * 0.4, weight: 700 });
      text(c, B.brief.tagline, s.x, lr.y + lr.h + s.h * 0.1, { fam: F.h, size, weight: 700, color: onColor(base, P.ink), maxW: s.w * 0.68, maxLines: 2 });
    }
  };
  const highlight = (t, i) => (c, W, H) => {
    const cols = [base, P.primary, P.accent, P.ink].filter((x, k, a) => a.indexOf(x) === k);
    const bg = cols[i % cols.length];
    c.fillStyle = bg; c.fillRect(0, 0, W, H);
    const ph = photos.length ? photos[(i + 1) % photos.length] : null;
    const r = W * 0.36, cy = H / 2;
    if (ph) {
      c.save(); c.beginPath(); c.arc(W / 2, cy, r, 0, Math.PI * 2); c.clip();
      cover(c, ph, W / 2 - r, cy - r, r * 2, r * 2);
      c.fillStyle = rgba(bg, 0.35); c.fillRect(W / 2 - r, cy - r, r * 2, r * 2);
      c.restore();
      c.lineWidth = W * 0.012; c.strokeStyle = onColor(bg, P.ink); c.beginPath(); c.arc(W / 2, cy, r, 0, Math.PI * 2); c.stroke();
      const iw = r * 0.5; contain(c, B.logo.icon.white, W / 2 - iw / 2, cy + r - iw * 0.55, iw, iw * 0.5);
    } else {
      contain(c, contrast('#FFFFFF', bg) >= 3 ? B.logo.icon.white : B.logo.icon.color, W / 2 - r * 0.7, cy - r * 0.7, r * 1.4, r * 1.4);
    }
    const size = fit(c, String(t), { fam: F.h, max: W * 0.08, min: 20, maxW: W * 0.8, maxH: W * 0.2, weight: 700 });
    text(c, String(t), W / 2, cy + r + W * 0.08, { fam: F.h, size, weight: 700, color: onColor(bg, P.ink), maxW: W * 0.8, align: 'center', maxLines: 2 });
  };
  return [
    { key: 'profile-color', name: 'Profile picture (brand colour)', W: 1080, H: 1080, note: 'Instagram, Facebook, LinkedIn, YouTube, TikTok, WhatsApp', draw: profile(base) },
    { key: 'profile-white', name: 'Profile picture (white)', W: 1080, H: 1080, note: 'Same, on white', draw: profile(P.paper) },
    { key: 'facebook-cover', name: 'Facebook cover', W: 1640, H: 624, draw: coverArt({ x: 1640 * 0.06, y: 624 * 0.2, w: 1640 * 0.5, h: 624 * 0.6 }, 0) },
    { key: 'linkedin-cover', name: 'LinkedIn page cover', W: 1128, H: 191, draw: coverArt({ x: 1128 * 0.3, y: 191 * 0.14, w: 1128 * 0.36, h: 191 * 0.72 }, 1) },
    { key: 'youtube-banner', name: 'YouTube banner', W: 2560, H: 1440, note: 'Content kept inside the 1546 × 423 safe area', draw: coverArt({ x: 507, y: 509, w: 1000, h: 423 }, 2) },
    { key: 'x-header', name: 'X header', W: 1500, H: 500, draw: coverArt({ x: 1500 * 0.32, y: 500 * 0.18, w: 1500 * 0.36, h: 500 * 0.6 }, 3) },
    { key: 'whatsapp-profile', name: 'WhatsApp Business profile', W: 640, H: 640, draw: profile(base) },
    ...topics.map((t, i) => ({ key: `highlight-${i + 1}`, name: `Instagram highlight: ${t}`, W: 1080, H: 1920, draw: highlight(t, i) })),
  ];
}
export async function drawSocial(it, scale = 1) {
  const c = newCanvas(it.W * scale, it.H * scale), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.scale(scale, scale);
  await it.draw(x, it.W, it.H);
  return c;
}
async function socialTab(view, ctx) {
  view.innerHTML = '<p class="muted"><span class="spin"></span> Drawing the social kit…</p>';
  const B = await brandContext(ctx.p);
  const items = socialItems(B);
  view.innerHTML = String(html`
    <section class="card">
      <div class="card-h"><div><h2 class="h2">Social kit</h2><p>Profile pictures, covers at each platform's size, and Instagram highlight covers.</p></div>
        <button class="btn primary" type="button" data-act="pack">${raw(ICON.down)} Download the social kit</button></div>
      <div class="grid" style="--min:240px">${items.map((it) => html`<div class="tile"><div class="thumb plain" data-item="${it.key}" style="min-height:160px"><span class="spin"></span></div>
        <div class="tile-h"><span><b>${it.name}</b><small>${it.W} × ${it.H} px${it.note ? ` · ${it.note}` : ''}</small></span><button class="btn sm" type="button" data-act="png" data-item="${it.key}">PNG</button></div></div>`)}</div>
    </section>`);
  for (const it of items) {
    const box = view.querySelector(`.thumb[data-item="${it.key}"]`);
    const c = await drawSocial(it, Math.min(1, 480 / it.W, 300 / it.H));
    if (it.key.startsWith('profile') || it.key === 'whatsapp-profile') c.style.borderRadius = '50%';
    c.style.maxHeight = '200px'; c.style.width = 'auto';
    box.innerHTML = ''; box.append(c);
  }
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'png') { const it = items.find((x) => x.key === btn.dataset.item); download(await pngOf(await drawSocial(it)), `${slug(B.name)}-${it.key}.png`); }
      if (btn.dataset.act === 'pack') { busy(btn, true, 'Building…'); download(await zipBlob(await socialFiles(B)), `${slug(B.name)}-social-kit.zip`); busy(btn, false, `${ICON.down} Download the social kit`); }
    } catch (err) { toast(err.message, 'bad'); busy(btn, false); }
  };
}
export async function socialFiles(B) {
  const n = slug(B.name), out = [];
  for (const it of socialItems(B)) out.push({ name: `social-kit/${n}-${it.key}.png`, data: await pngOf(await drawSocial(it)) });
  return out;
}

export async function files(ctx) {
  const B = await brandContext(ctx.p);
  return [...await logoPackFiles(B), ...await stationeryFiles(B, ctx), ...await socialFiles(B)];
}
