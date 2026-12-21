// Step 0 · Intake: read the website or PDF, write one brand brief, list the questions for the client.
import { $, html, raw, ICON, toast, pickFile, blobImage, canvasBlob, fetchRemoteImage, debounce } from './util.js';
import { putAsset, assetURL, assetImage, deleteAsset, getSettings } from './store.js';
import { BRIEF_FIELDS, CONTACT_FIELDS, SOCIAL_FIELDS, gapQuestions } from './model.js';
import { readWebsite, readPDF, rulesFromSite, rulesFromPDF, sourceText, resolveFont, renderPage, choosePdfPages } from './readers.js';
import { cleanLogo, assignRoles, paletteOf, normHex, contrast, dropBrandCache, fontsOf, DEVICES, deviceFor, looksLikePhoto, dist, brandContext } from './kit.js';
import { drawPost } from './posts.js';
import { FONTS, fontMeta, ensureFont, stack, catOf } from './fonts.js';
import { aiText, usingAI, toolName } from './providers.js';
import { stockDialog, pickPictures, cropDialog } from './pickers.js';
import { STYLE_FIELDS, ARRANGEMENTS, styleOf, readStyle, setRule } from './style.js';
import { vetPhotos, canSee } from './photocheck.js';

let pdfDoc = null; // the open PDF (kept in memory for cropping; not saved)

export async function render(view, ctx) {
  const p = ctx.p, b = p.brief;
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card" aria-labelledby="inH">
        <div class="card-h"><div><h2 class="h2" id="inH">Bring it in</h2><p>Paste the client's website link or add their PDF. Logo files and product photos can be added too.</p></div></div>
        <div class="two">
          <form id="siteForm" class="stack">
            <label class="field"><span>Website link</span><input type="url" id="siteUrl" value="${p.source.url || p.source.pendingUrl || b.contact.website || ''}" placeholder="https://client-website.com" inputmode="url"></label>
            <div><button class="btn primary" type="submit" id="siteBtn">Read the website</button></div>
          </form>
          <div class="stack">
            <span class="label">Brand PDF</span>
            <button type="button" class="drop" id="pdfDrop">${raw(ICON.upload)}<span id="pdfLabel">${p.source.pdf ? `Read: ${p.source.pdf}. Add another PDF` : 'Choose a PDF or drop it here'}</span></button>
          </div>
        </div>
        <div class="log" id="log" aria-live="polite" style="margin-top:16px"></div>
        <div id="pdfPages"></div>
      </section>

      <section class="card" aria-labelledby="brH">
        <div class="card-h"><div><h2 class="h2" id="brH">The brand brief</h2><p>One source for name, tone, audience and products. Every later step reads it. Each fact shows where it came from.</p></div>
          <button class="btn" type="button" data-act="draft">${raw(ICON.spark)} ${usingAI() ? 'Draft with AI' : 'Fill gaps by rules'}</button></div>
        <p class="muted small" style="margin:-4px 0 16px">Writing tool: ${toolName('text')}. <a href="#/settings">Change</a></p>
        <div class="fields" id="fields"></div>
      </section>

      <section class="card" aria-labelledby="ctH">
        <div class="card-h"><div><h2 class="h2" id="ctH">Contacts and social accounts</h2><p>These go on the stationery and the social kit.</p></div></div>
        <div class="fields" id="contacts"></div>
      </section>

      <section class="card" aria-labelledby="lgH"><div id="logoBox"></div></section>
      <section class="card" aria-labelledby="coH"><div id="colorBox"></div></section>
      <section class="card" aria-labelledby="foH"><div id="fontBox"></div></section>
      <section class="card" aria-labelledby="lfH" data-hue="design"><div id="lookBox"></div></section>
      <section class="card" aria-labelledby="phH"><div id="photoBox"></div></section>
      <section class="card" aria-labelledby="qH"><div id="qBox"></div></section>
    </div>`);

  const log = (msg, kind = '') => { const el = document.createElement('div'); el.className = kind; el.textContent = msg; $('#log').append(el); $('#log').scrollTop = 1e6; };
  const refresh = () => { drawPdfPages(ctx); drawFields(ctx); drawContacts(ctx); drawLogo(ctx); drawColors(ctx); drawFonts(ctx); drawLook(ctx); drawPhotos(ctx); drawQuestions(ctx); };
  refresh();

  // ---- sources ----
  $('#siteForm').onsubmit = async (e) => {
    e.preventDefault();
    let url = $('#siteUrl').value.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    await runSite(ctx, url, log, refresh);
  };
  const drop = $('#pdfDrop');
  const takePdf = async (f) => { if (!f) return; if (!/pdf$/i.test(f.type || f.name)) { toast('That is not a PDF', 'bad'); return; } await runPdf(ctx, f, log, refresh); };
  drop.onclick = async () => takePdf(await pickFile('application/pdf'));
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); takePdf(e.dataTransfer.files[0]); };

  // ---- everything else ----
  view.addEventListener('click', (e) => act(e, ctx, log, refresh));
  view.addEventListener('input', (e) => edit(e, ctx));
  view.addEventListener('change', (e) => change(e, ctx, refresh));

  // a job started from the home page
  const pendingFile = ctx.takePendingFile();
  const pendingUrl = p.source.pendingUrl;
  if (pendingUrl || pendingFile) {
    delete p.source.pendingUrl; delete p.source.pendingPdf;
    if (pendingUrl) await runSite(ctx, pendingUrl, log, refresh);
    if (pendingFile) await runPdf(ctx, pendingFile, log, refresh);
  }
}

// ---------- reading ----------
async function runSite(ctx, url, log, refresh) {
  const p = ctx.p, btn = $('#siteBtn');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Reading…';
  try {
    const site = await readWebsite(url, log);
    p.source.url = site.url;
    p.extract = p.extract || {};
    p.extract.site = { ...site, text: site.text.slice(0, 20000) };
    rulesFromSite(p.brief, site);
    if (p.brief.name && (!p.name || p.name === 'New brand')) p.name = p.brief.name;
    await afterRead(ctx, log);
    log('The brief is filled in from the website. Check it below.', 'ok');
  } catch (e) {
    log(e.message, 'bad');
    toast(`${e.message}. You can still type the brief or add a PDF.`, 'bad');
  } finally {
    btn.disabled = false; btn.textContent = 'Read the website';
    ctx.touch(); ctx.refreshSide(); refresh();
  }
}
async function runPdf(ctx, file, log, refresh) {
  const p = ctx.p;
  $('#pdfLabel').innerHTML = '<span class="spin"></span> Reading the PDF…';
  try {
    const pdf = await readPDF(file, log);
    pdfDoc = pdf._doc;
    delete pdf._doc;
    p.source.pdf = file.name;
    p.extract = p.extract || {};
    const photos = pdf._photos || [];
    delete pdf._photos;
    p.extract.pdf = pdf;
    rulesFromPDF(p.brief, pdf);
    // the brand's own photographs, taken out of the PDF's photo pages (only when the brief has none yet)
    if (photos.length && !p.brief.photos.length) {
      for (const ph of photos) p.brief.photos.push({ asset: await putAsset(p.id, await canvasBlob(ph.canvas, 'image/jpeg', 0.9), { kind: 'photo', name: `pdf-page-${ph.page}.jpg` }), from: `PDF page ${ph.page}`, credit: '', use: true });
      p.brief.sources.photos = 'brand PDF';
      log(`${photos.length} photos taken from the PDF (untick any that should not be used)`, 'ok');
      try { await vetPhotos(p.brief, { log }); } catch (e) { log(`The AI photo check did not run: ${e.message}`, 'warn'); }
    }
    if (p.brief.name && (!p.name || p.name === 'New brand')) p.name = p.brief.name;
    await afterRead(ctx, log);
    log('The brief is filled in from the PDF. To take the logo or a photo from a page, use "Crop from the PDF".', 'ok');
  } catch (e) {
    console.error(e);
    log(`The PDF could not be read: ${e.message}`, 'bad');
    toast('The PDF could not be read', 'bad');
  } finally {
    $('#pdfLabel').textContent = p.source.pdf ? `Read: ${p.source.pdf}. Add another PDF` : 'Choose a PDF or drop it here';
    ctx.touch(); ctx.refreshSide(); refresh();
  }
}
// The PDF pages the studio chose (brand pages for the AI, colours and fonts; photo pages for photographs). The team can change them.
function drawPdfPages(ctx) {
  const box = $('#pdfPages'), ex = ctx.p.extract && ctx.p.extract.pdf;
  if (!box) return;
  if (!ex || !Array.isArray(ex.picked) || !ex.picked.length) { box.innerHTML = ''; return; }
  const th = new Map((ex.thumbs || []).map((t) => [t.page, t.url]));
  const tile = (pk) => html`<figure style="margin:0;width:120px"><img alt="Page ${pk.page}" src="${th.get(pk.page) || ''}" style="width:120px;border-radius:6px;border:1px solid var(--line);display:block"><figcaption class="small muted" style="margin-top:4px"><b>Page ${pk.page}</b><br>${pk.why}</figcaption></figure>`;
  const brand = ex.picked.filter((x) => x.kind === 'brand'), photo = ex.picked.filter((x) => x.kind === 'photo');
  box.innerHTML = String(html`<div class="stack" style="margin-top:16px">
    <div class="row" style="justify-content:space-between"><span class="label">Pages used from the PDF (${brand.length} of ${ex.pages})</span><button class="btn sm" type="button" data-act="pdf-pages">Change pages</button></div>
    <div class="row" style="gap:12px;flex-wrap:wrap;align-items:flex-start">${brand.map(tile)}</div>
    ${photo.length ? html`<span class="label">Photo pages</span><div class="row" style="gap:12px;flex-wrap:wrap;align-items:flex-start">${photo.map(tile)}</div>` : ''}
  </div>`);
}
// After any source: logo, colours, fonts, photos, questions (each only where the team has not set it).
async function afterRead(ctx, log) {
  const p = ctx.p, b = p.brief, site = p.extract && p.extract.site;
  if ((!b.logo || b.logo.kind === 'none') && site && site.logos.length) {
    for (const cand of site.logos.filter((l) => !l.icon).concat(site.logos.filter((l) => l.icon)).slice(0, 4)) {
      try { await setLogo(ctx, cand.svg ? new Blob([cand.svg], { type: 'image/svg+xml' }) : await fetchRemoteImage(cand.url), `website (${cand.why})`, cand.url || ''); log('Logo found on the website', 'ok'); break; } catch (e) { /* try the next one */ }
    }
  }
  await pickColors(ctx, false);
  await pickFonts(ctx, false);
  if (!b.photos.length && site && site.images.length) {
    let n = 0;
    const logoUrls = new Set(site.logos.map((l) => l.url).filter(Boolean));
    for (const u of site.images.filter((x) => !logoUrls.has(x) && !/logo|icon|sprite|badge|payment|flag/i.test(x)).slice(0, 12)) {
      if (n >= 6) break;
      try {
        const blob = await fetchRemoteImage(u);
        const im = await blobImage(blob);
        if (im.naturalWidth < 400 || im.naturalHeight < 300 || !looksLikePhoto(im)) continue;
        b.photos.push({ asset: await putAsset(p.id, blob, { kind: 'photo', name: u.split('/').pop().split('?')[0] }), from: 'website', credit: '', use: true });
        n++;
      } catch (e) { /* skip */ }
    }
    if (n) { log(`${n} photos taken from the website (untick any that should not be used)`, 'ok'); b.sources.photos = 'website'; try { await vetPhotos(b, { log }); } catch (e) { /* checked later by hand */ } }
  }
  if (!b.device) b.device = deviceFor(b);
  if (site && site.look) { b.look = site.look; try { await readStyleQuiet(p, false); } catch (e) { /* the rules stay a guess */ } }
  dropBrandCache();
}
// the website's own habits only (no AI); the full reading runs with "Draft with AI" or "Read the rules"
async function readStyleQuiet(p) {
  const { fromLook } = await import('./style.js');
  b_setLook(p.brief, fromLook(p.brief.look));
}
function b_setLook(b, rules) {
  b.style = b.style || {}; b.styleSrc = b.styleSrc || {};
  for (const [k, v] of Object.entries(rules)) if (b.styleSrc[k] !== 'typed by team') { b.style[k] = v; b.styleSrc[k] = 'website styles'; }
}

async function rasterSVG(text, target = 1600) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error('Not an SVG file');
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  let w = parseFloat(svg.getAttribute('width')) || (vb.length === 4 ? vb[2] : 300);
  let h = parseFloat(svg.getAttribute('height')) || (vb.length === 4 ? vb[3] : 150);
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const k = target / Math.max(w, h);
  svg.setAttribute('width', String(Math.round(w * k))); svg.setAttribute('height', String(Math.round(h * k)));
  return blobImage(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
}
async function setLogo(ctx, blob, from, sourceUrl = '', opts = {}) {
  const p = ctx.p, b = p.brief;
  let img, vector = null;
  const head = blob.type === 'image/svg+xml' ? '<svg' : await blob.slice(0, 400).text().catch(() => '');
  if (blob.type === 'image/svg+xml' || /<svg[\s>]/i.test(head)) {
    const t = await blob.text();
    vector = await putAsset(p.id, new Blob([t], { type: 'image/svg+xml' }), { kind: 'logo-vector', name: 'logo.svg' });
    img = await rasterSVG(t);
  } else img = await blobImage(blob);
  if ((img.naturalWidth || img.width) < 24) throw new Error('This picture is too small to be a logo');
  const original = await putAsset(p.id, blob, { kind: 'logo-original', name: 'logo-original' });
  const { canvas, removed } = cleanLogo(img, { holes: !!opts.holes });
  const asset = await putAsset(p.id, await canvasBlob(canvas), { kind: 'logo', name: 'logo.png' });
  const old = b.logo || {};
  [old.asset, old.original].forEach((id) => { if (id) deleteAsset(id); });
  if (old.vector && old.vector !== vector) deleteAsset(old.vector);
  b.logo = { kind: 'image', asset, original, vector, from, sourceUrl, removed, holes: !!opts.holes };
  b.sources.logo = from;
  dropBrandCache();
}

// ---------- colours and fonts ----------
async function pickColors(ctx, force) {
  const b = ctx.p.brief, ex = ctx.p.extract || {};
  if (!force && b.colors.length && b.sources.colors === 'typed by team') return;
  const cands = [];
  if (b.logo && b.logo.kind === 'image') {
    const im = await assetImage(b.logo.asset);
    if (im) paletteOf(im, 5).forEach((c) => cands.push({ hex: c.hex, weight: 40 * c.share + 4, from: 'logo' }));
  }
  if (ex.site) ex.site.colors.forEach((c) => cands.push(c));
  if (ex.pdf) ex.pdf.colors.forEach((c) => cands.push(c));
  if (!cands.length) return;
  const roles = assignRoles(cands);
  if (roles.length) { b.colors = roles; b.sources.colors = [...new Set(roles.map((r) => r.from).filter(Boolean))].join(', ') || 'automatic'; }
  dropBrandCache();
}
async function pickFonts(ctx, force) {
  const b = ctx.p.brief, ex = ctx.p.extract || {};
  if (!force && b.fonts.heading && b.sources.fonts === 'typed by team') return;
  const found = [...((ex.site && ex.site.fonts) || []), ...((ex.pdf && ex.pdf.fonts) || [])];
  const resolved = [];
  for (const f of found.slice(0, 8)) {
    const r = await resolveFont(f.name);
    if (r && !resolved.some((x) => x.family === r.family)) resolved.push({ ...r, h: f.h || 0, w: f.w || 1, where: f.where });
  }
  b.fonts.detected = resolved.map((r) => ({ from: r.from, family: r.family, exact: r.exact, where: r.where }));
  if (resolved.length) {
    const heading = [...resolved].sort((a, c) => c.h - a.h || c.w - a.w)[0];
    const body = resolved.find((r) => r !== heading) || heading;
    b.fonts.heading = heading.family; b.fonts.body = body.family;
    b.sources.fonts = resolved.every((r) => r.exact) ? 'website or PDF' : 'nearest free fonts to the brand\'s own';
  } else if (!b.fonts.heading) {
    const d = fontsOf(b);
    b.fonts.heading = d.heading; b.fonts.body = d.body;
    b.sources.fonts = 'a suggestion for the industry';
  }
  dropBrandCache();
}

// ---------- AI draft ----------
async function draft(ctx, refresh) {
  const p = ctx.p, b = p.brief;
  if (!usingAI()) {
    if (p.extract && p.extract.site) rulesFromSite(b, p.extract.site);
    if (p.extract && p.extract.pdf) rulesFromPDF(b, p.extract.pdf);
    b.questions = gapQuestions(b);
    ctx.touch(); refresh();
    toast('Filled what the source says. Tone and audience need the team or the AI writer.');
    return;
  }
  const src = sourceText(p.extract);
  const known = { name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, about: b.about, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, competitors: b.competitors, location: b.location };
  if (!src && !b.name) { toast('Read a website or PDF first, or type the brand name and a few facts', 'bad'); return; }
  const btn = $('[data-act="draft"]');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Drafting…';
  try {
    const ask = (source) => aiText({
      json: true, task: 'Brand brief',
      system: 'You are a senior brand strategist at a creative studio. You write brand briefs from source material. Use only facts found in the source or the current brief; never invent awards, numbers, years, locations or claims. Write in plain, confident English.',
      prompt: `SOURCE MATERIAL:\n${source || '(none: use the current brief)'}\n\nCURRENT BRIEF (keep its facts, fill the gaps, improve the wording):\n${JSON.stringify(known)}\n\nReturn JSON with these keys:\n- name: the brand name\n- tagline: max 8 words; keep the source's own tagline if it has one\n- industry: 2 to 4 words\n- summary: one sentence, max 25 words\n- about: two short paragraphs\n- audience: one or two sentences on who the customers are\n- tone: 3 to 5 single words\n- values: 3 to 5 single words\n- offers: up to 6 short names of products or services\n- competitors: names only if the source mentions them, else []\n- location: city and country if the source says, else ""\n- claims: up to 5 objects {"text": a factual claim the brand makes, "quote": the exact words from the source that support it}\n- questions: up to 5 short questions to ask the client about what the source does not say`,
    });
    // a long website can be too much for the free writer: try again with the first part of it
    const j = await ask(src).catch((e) => {
      if (!e.tooLong || src.length <= 6000) throw e;
      toast('The source is long for the free writer: drafting from its first part');
      return ask(src.slice(0, 6000));
    });
    const typed = (k) => b.sources[k] === 'typed by team';
    ['tagline', 'industry', 'summary', 'about', 'audience', 'location'].forEach((k) => { if (!typed(k) && j[k] && typeof j[k] === 'string') { b[k] = j[k].trim(); b.sources[k] = 'AI draft (check)'; } });
    ['tone', 'values', 'offers', 'competitors'].forEach((k) => { if (!typed(k) && Array.isArray(j[k]) && j[k].length) { b[k] = j[k].map((x) => String(x).trim()).filter(Boolean).slice(0, 8); b.sources[k] = 'AI draft (check)'; } });
    if (!b.name && j.name) { b.name = String(j.name).trim(); b.sources.name = 'AI draft (check)'; }
    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const hay = norm(src);
    b.claims = (Array.isArray(j.claims) ? j.claims : []).slice(0, 6).map((c) => ({ text: String(c.text || ''), quote: String(c.quote || ''), ok: !!c.quote && hay.includes(norm(c.quote).slice(0, 80)), checked: false })).filter((c) => c.text);
    const aiQ = (Array.isArray(j.questions) ? j.questions : []).map(String);
    b.questions = [...new Set([...gapQuestions(b), ...aiQ])].slice(0, 8);
    if (!b.device) b.device = deviceFor(b);
    try { await lookFromGuidelines(ctx); } catch (e) { toast(`Look & feel rules: ${e.message}`, 'bad'); }
    if (b.sources.fonts === 'a suggestion for the industry') { const d = fontsOf({ ...b, fonts: {} }); b.fonts.heading = d.heading; b.fonts.body = d.body; }
    dropBrandCache();
    ctx.touch(); ctx.refreshSide(); refresh();
    toast('Draft ready: fields marked "AI draft" need a check', 'good');
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    btn.disabled = false; btn.innerHTML = `${ICON.spark} Draft with AI`;
  }
}

// The Look & feel rules from the guidelines (style.js). Fonts the guidelines name replace guessed ones.
async function lookFromGuidelines(ctx) {
  const p = ctx.p, b = p.brief;
  const r = await readStyle(p);
  const guessed = !b.sources.fonts || /suggestion/.test(b.sources.fonts);
  for (const k of ['heading', 'body']) {
    const name = r.fonts && r.fonts[k];
    if (!name || !guessed) continue;
    const f = await resolveFont(name).catch(() => null);
    if (f) { b.fonts[k] = f.family; b.sources.fonts = `the brand guidelines (${name}${f.exact ? '' : `, nearest free font ${f.family}`})`; }
  }
  // colour roles as the guidelines use them, but only colours really measured in the PDF or logo (snapped to the measured value)
  if (r.colors && b.sources.colors !== 'typed by team') {
    const ex = p.extract || {}, seen = [];
    ((ex.pdf && ex.pdf.cands) || []).forEach((c) => (c.cols || []).forEach((k) => seen.push({ hex: k.hex, from: `PDF page ${c.page}` })));
    ((ex.pdf && ex.pdf.colors) || []).concat((ex.site && ex.site.colors) || []).forEach((c) => seen.push({ hex: c.hex, from: c.from }));
    b.colors.filter((c) => /logo/.test(c.from || '')).forEach((c) => seen.push({ hex: c.hex, from: 'logo' }));
    const next = b.colors.map((c) => ({ ...c }));
    let changed = 0;
    for (const role of ['primary', 'secondary', 'accent', 'ink', 'paper']) {
      const want = normHex(r.colors[role] || '');
      if (!want) continue;
      const near = seen.map((x) => ({ ...x, d: dist(x.hex, want) })).sort((a, c) => a.d - c.d)[0];
      if (!near || near.d > 12) continue;
      const i = next.findIndex((c) => c.role === role);
      const entry = { hex: normHex(near.hex), role, from: `${near.from} (role from the guidelines)` };
      if (i >= 0) { if (dist(next[i].hex, entry.hex) > 3) { next[i] = entry; changed++; } } else { next.push(entry); changed++; }
    }
    if (changed) { b.colors = next; b.sources.colors = 'the brand guidelines and the PDF pages'; }
  }
  dropBrandCache();
  return r;
}
function drawLook(ctx) {
  const b = ctx.p.brief, S = styleOf(b), src = b.styleSrc || {};
  setTimeout(() => drawDesignTiles(ctx), 0);
  const tag = (k) => { const s = src[k]; return s ? html`<span class="src${/AI/.test(s) ? ' ai' : ''}">${s === 'typed by team' ? 'set by the team' : `from ${s}`}</span>` : html`<span class="src">a first guess for the industry</span>`; };
  $('#lookBox').innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="lfH">Look &amp; feel rules</h2><p>Every post, story, banner, video, brand-book page, slide and the website is drawn from these rules, not from a fixed template. They are read from the brand's own guidelines (website styles and PDF pages); change any of them.${b.style && b.style.why ? ` ${b.style.why}` : ''}</p></div>
      <button class="btn sm" type="button" data-act="look-read"${usingAI() ? '' : raw(' title="Needs an AI writer: uses the website styles only"')}>${raw(ICON.spark)} Read the rules from the guidelines</button></div>
    <div class="fields">${STYLE_FIELDS.map((f) => html`<div class="field"><label class="label" for="st_${f.k}">${f.label}</label>
      <select id="st_${f.k}" data-style="${f.k}">${f.opts.map(([v, l]) => html`<option value="${v}"${S[f.k] === v ? raw(' selected') : ''}>${l}</option>`)}</select>${tag(f.k)}</div>`)}</div>
    <div class="field wide" style="margin-top:16px"><span class="label">This brand's layouts (${S.designs.length}) <span class="src${S.designsBy === 'guidelines' ? ' ai' : ''}">${S.designsBy === 'guidelines' ? 'designed by AI from the guideline pages: check them' : 'composed from these rules; "Read the rules" designs them from the guidelines'}</span></span>
      <div class="row" id="lookDesigns" style="gap:12px;flex-wrap:wrap;align-items:flex-start">${S.designs.map((d) => html`<figure style="margin:0;width:132px"><canvas data-design="${d.id}" width="264" height="264" style="width:132px;height:132px;border-radius:6px;border:1px solid var(--line);display:block"></canvas><figcaption class="small muted" style="margin-top:4px">${d.name}</figcaption></figure>`)}</div></div>
    <div class="two" style="margin-top:16px">
      <label class="field"><span class="label">Mood words</span><input type="text" data-mood="1" value="${S.mood.join(', ')}" placeholder="for example calm, trusted, modern"></label>
      <label class="field"><span class="label">Brand rules, one per line</span><textarea rows="4" data-rules="1" placeholder="Logo always on white or brand blue&#10;Never stretch the logo">${S.rules.map((r) => r.text).join('\n')}</textarea>
        ${S.rules.length ? html`<small>${[...new Set(S.rules.map((r) => r.src).filter(Boolean))].map((x) => `from ${x}`).join(' · ')}</small>` : ''}</label>
    </div>`);
}

// small previews of the brand's own layouts, with sample words and the brand's first photo
async function drawDesignTiles(ctx) {
  const box = $('#lookDesigns');
  if (!box) return;
  const B = await brandContext(ctx.p);
  const head = B.brief.tagline || B.name, sub = B.brief.summary || '';
  box.querySelectorAll('canvas[data-design]').forEach((c, i) => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    try { drawPost(g, B, { layout: c.dataset.design, headline: head, sub, cta: 'Find out more', tag: '' }, c.width, c.height, { photo: B.photos.length ? B.photos[i % B.photos.length] : null }); } catch (e) { console.warn(e); }
  });
}

// ---------- drawing the sections ----------
const srcTag = (b, k) => {
  const s = b.sources[k];
  if (!s) return '';
  return /^AI/.test(s) ? html`<span class="src ai">AI draft: check against the source</span>` : html`<span class="src">${s === 'typed by team' ? 'typed by the team' : `from ${s}`}</span>`;
};
function drawFields(ctx) {
  const b = ctx.p.brief;
  $('#fields').innerHTML = String(html`${BRIEF_FIELDS.map((f) => {
    const v = f.list ? (b[f.k] || []).join(', ') : b[f.k] || '';
    const id = `f_${f.k}`;
    return html`<div class="field ${f.area ? 'wide' : ''}"><label for="${id}" class="label">${f.label}${f.need && !String(v).trim() ? html` <span class="pill warn" style="margin-left:6px">needed</span>` : ''}</label>
      ${f.area ? html`<textarea id="${id}" data-k="${f.k}" rows="3">${v}</textarea>` : html`<input id="${id}" type="text" data-k="${f.k}" value="${v}"${f.list ? raw(' data-list="1"') : ''}>`}
      ${f.hint ? html`<small>${f.hint}</small>` : ''}${srcTag(b, f.k)}</div>`;
  })}`);
}
function drawContacts(ctx) {
  const b = ctx.p.brief;
  $('#contacts').innerHTML = String(html`
    ${CONTACT_FIELDS.map(([k, label, type]) => html`<div class="field ${k === 'address' ? 'wide' : ''}"><label class="label" for="c_${k}">${label}</label><input id="c_${k}" type="${type}" data-c="${k}" value="${b.contact[k] || ''}">${srcTag(b, `contact.${k}`)}</div>`)}
    ${SOCIAL_FIELDS.map(([k, label]) => html`<div class="field"><label class="label" for="s_${k}">${label}</label><input id="s_${k}" type="url" data-s="${k}" value="${b.socials[k] || ''}" placeholder="Link">${srcTag(b, `socials.${k}`)}</div>`)}`);
}
async function drawLogo(ctx) {
  const p = ctx.p, b = p.brief, L = b.logo || {};
  const box = $('#logoBox');
  const site = p.extract && p.extract.site;
  const url = L.kind === 'image' ? await assetURL(L.asset) : '';
  box.innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="lgH">Logo</h2><p>Existing logos are cleaned up, never redrawn by AI. No logo yet? The commercial's end card uses the brand name as a wordmark.</p></div></div>
    <div class="two">
      <div class="stack">
        ${url ? html`<div class="thumb" style="min-height:180px"><img src="${url}" alt="Current logo" style="max-height:200px"></div>
          <p class="small muted">${L.from ? `From ${L.from}. ` : ''}${L.removed ? 'Background removed automatically. ' : ''}${L.vector ? 'A vector (SVG) version is kept. ' : 'Picture only: ask the client for a vector file.'}</p>`
    : L.kind === 'concept' ? html`<div class="notice good"><span>A logo concept was chosen in step 1.</span></div>`
      : html`<div class="empty">No logo yet</div>`}
      </div>
      <div class="stack">
        <div class="row">
          <button class="btn" type="button" data-act="logo-upload">${raw(ICON.upload)} Upload logo file</button>
          ${site && site.logos.length ? html`<button class="btn" type="button" data-act="logo-site">Choose from the website</button>` : ''}
          ${p.extract && p.extract.pdf ? html`<button class="btn" type="button" data-act="logo-pdf">Crop from the PDF</button>` : ''}
        </div>
        ${L.kind === 'image' ? html`<label class="check"><input type="checkbox" data-act-change="holes"${L.holes ? raw(' checked') : ''}><span>Also clear the background inside letters (for logos on a flat background)</span></label>` : ''}
        ${L.kind !== 'none' ? html`<div><button class="btn ghost sm" type="button" data-act="logo-none">This brand has no logo yet</button></div>` : ''}
        <p class="small muted">PNG, JPG, WebP or SVG. A vector file (SVG) prints sharpest.</p>
      </div>
    </div>`);
}
function drawColors(ctx) {
  const b = ctx.p.brief, ex = ctx.p.extract || {};
  const cands = [...((ex.site && ex.site.colors) || []), ...((ex.pdf && ex.pdf.colors) || [])].map((c) => c.hex).filter((h, i, a) => a.indexOf(h) === i && !b.colors.some((x) => x.hex === h)).slice(0, 16);
  const roles = [['primary', 'Primary'], ['secondary', 'Secondary'], ['accent', 'Accent'], ['ink', 'Text (ink)'], ['paper', 'Background (paper)'], ['extra', 'Extra']];
  $('#colorBox').innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="coH">Colours</h2><p>${b.sources.colors ? `From ${b.sources.colors}.` : 'Add the brand colours.'} The primary colour leads; text must stay readable on it.</p></div>
      <div class="row"><button class="btn sm" type="button" data-act="color-auto">${raw(ICON.refresh)} Pick again automatically</button><button class="btn sm" type="button" data-act="color-add">${raw(ICON.plus)} Add colour</button></div></div>
    <div class="swatches">${b.colors.map((c, i) => html`
      <div class="swatch"><input type="color" value="${normHex(c.hex) || '#000000'}" data-ci="${i}" aria-label="Colour ${i + 1}">
        <div class="stack" style="gap:4px"><input type="text" value="${c.hex}" data-chex="${i}" aria-label="Hex code" style="min-height:36px;width:110px;font-family:var(--mono);font-size:13px;padding:4px 8px">
        <select data-crole="${i}" aria-label="Role">${roles.map(([v, l]) => html`<option value="${v}"${c.role === v ? raw(' selected') : ''}>${l}</option>`)}</select></div>
        <button class="icon-btn" type="button" data-act="color-del" data-i="${i}" aria-label="Remove colour ${c.hex}">${raw(ICON.trash)}</button></div>`)}</div>
    ${(() => { const pr = b.colors.find((c) => c.role === 'primary'); if (!pr) return ''; const cw = contrast(pr.hex, '#FFFFFF'), ci = contrast(pr.hex, '#1B1D22'); return html`<p class="small muted" style="margin-top:12px">Primary ${pr.hex}: white text contrast ${cw.toFixed(1)}:1, dark text ${ci.toFixed(1)}:1 (4.5:1 or more is readable for body text).</p>`; })()}
    ${cands.length ? html`<p class="label" style="margin-top:16px">Other colours found</p><div class="row" style="margin-top:8px">${cands.map((h) => html`<button type="button" class="btn sm" data-act="color-take" data-hex="${h}" style="gap:8px"><span style="width:16px;height:16px;border-radius:4px;background:${h};border:1px solid var(--sep)"></span><code>${h}</code></button>`)}</div>` : ''}`);
}
function drawFonts(ctx) {
  const b = ctx.p.brief;
  const det = b.fonts.detected || [];
  const list = html`<datalist id="fontList">${FONTS.map((f) => html`<option value="${f.family}">`)}</datalist>`;
  $('#fontBox').innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="foH">Fonts</h2><p>${b.sources.fonts ? `From ${b.sources.fonts}. ` : ''}Any Google font name works (free, open licences).</p></div>
      <button class="btn sm" type="button" data-act="font-auto">${raw(ICON.refresh)} Detect again</button></div>
    ${list}
    <div class="two">
      ${[['heading', 'Headings'], ['body', 'Body text']].map(([k, label]) => html`<div class="stack">
        <label class="field"><span>${label}</span><input type="text" list="fontList" data-font="${k}" value="${b.fonts[k] || ''}"></label>
        <div class="thumb plain" style="justify-content:start;place-items:start;padding:16px"><p id="spec_${k}" style="font-family:${stack(b.fonts[k], catOf(b.fonts[k]))};font-size:${k === 'heading' ? 32 : 18}px;font-weight:${k === 'heading' ? 700 : 400};line-height:1.25">${k === 'heading' ? (b.name || 'Brand name') : 'The quick brown fox jumps over the lazy dog. 0123456789'}</p></div></div>`)}
    </div>
    ${det.length ? html`<p class="small muted" style="margin-top:12px">Detected: ${det.map((d) => `${d.from}${d.exact ? '' : ` (not free; nearest free font: ${d.family})`}`).join(', ')}.</p>` : ''}
`);
  ['heading', 'body'].forEach((k) => { if (b.fonts[k]) ensureFont(b.fonts[k], k === 'heading' ? 700 : 400).then(() => { const el = $(`#spec_${k}`); if (el) el.style.fontFamily = stack(b.fonts[k], catOf(b.fonts[k])); }); });
}
async function drawPhotos(ctx) {
  const p = ctx.p, b = p.brief, site = p.extract && p.extract.site;
  const urls = await Promise.all(b.photos.map((ph) => assetURL(ph.asset)));
  $('#photoBox').innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="phH">Photos</h2><p>Real photos of products, people and places. Product shots only look right from real photos. Click a photo to include or leave it out.</p></div>
      <div class="row">
        <button class="btn sm" type="button" data-act="photo-upload">${raw(ICON.upload)} Upload</button>
        ${site && site.images.length ? html`<button class="btn sm" type="button" data-act="photo-site">From the website</button>` : ''}
        ${p.extract && p.extract.pdf ? html`<button class="btn sm" type="button" data-act="photo-pdf">Crop from the PDF</button>` : ''}
        <button class="btn sm" type="button" data-act="photo-stock">${raw(ICON.search)} Free stock photos</button>
        ${b.photos.length && canSee() ? html`<button class="btn sm" type="button" data-act="photo-vet" title="One AI look at every photo (about $0.03): leaves out ads and pictures with words, and marks each subject so crops keep it in frame">Check photos with AI</button>` : ''}
      </div></div>
    ${b.photos.length ? html`<div class="photo-grid">${b.photos.map((ph, i) => html`<button type="button" class="photo" data-act="photo-toggle" data-i="${i}" aria-pressed="${ph.use !== false}" title="${[ph.about, ph.left || ph.credit || ph.from].filter(Boolean).join(' · ')}"><img alt="Photo ${i + 1}${ph.credit ? `: ${ph.credit}` : ''}" src="${urls[i]}"><span class="badge">${raw(ICON.check)}</span></button>`)}</div>
      <div class="row" style="margin-top:12px"><span class="muted small">${b.photos.filter((x) => x.use !== false).length} of ${b.photos.length} in use</span>${b.photos.some((x) => x.use === false) ? html`<button class="btn ghost sm" type="button" data-act="photo-clean">Remove the ones left out</button>` : ''}</div>`
    : html`<div class="empty">No photos yet</div>`}`);
}
function drawQuestions(ctx) {
  const b = ctx.p.brief;
  const qs = b.questions && b.questions.length ? b.questions : gapQuestions(b);
  const claims = b.claims || [];
  $('#qBox').innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2" id="qH">Questions for the client</h2><p>What the source does not say. Answers go straight into the brief above.</p></div>
      ${qs.length ? html`<button class="btn sm" type="button" data-act="copy-q">${raw(ICON.copy)} Copy as an email</button>` : ''}</div>
    ${qs.length ? html`<ol class="stack" style="margin:0;padding-left:20px;gap:8px">${qs.map((q) => html`<li>${q}</li>`)}</ol>` : html`<p class="muted">Nothing missing.</p>`}
    ${claims.length ? html`<div class="divider" style="margin:24px 0 16px"></div><h3 class="h3">Claims to check</h3><p class="muted small" style="margin:4px 0 12px">Claims the AI found. Ones the source does not clearly support are flagged.</p>
      <ul class="list">${claims.map((c, i) => html`<li><label class="check"><input type="checkbox" data-claim="${i}"${c.checked ? raw(' checked') : ''}><span>${c.text} ${c.ok ? html`<span class="pill approved">in the source</span>` : html`<span class="pill warn">not found in the source</span>`}${c.quote ? html`<br><span class="src">"${c.quote.slice(0, 160)}"</span>` : ''}</span></label></li>`)}</ul>` : ''}`);
}

// ---------- events ----------
const redrawQ = debounce((ctx) => { ctx.p.brief.questions = gapQuestions(ctx.p.brief); drawQuestions(ctx); }, 600);
function edit(e, ctx) {
  const b = ctx.p.brief, t = e.target;
  if (t.dataset.k) {
    const k = t.dataset.k;
    b[k] = t.dataset.list ? t.value.split(',').map((x) => x.trim()).filter(Boolean) : t.value;
    b.sources[k] = 'typed by team';
    if (k === 'name') { ctx.p.name = t.value || 'New brand'; dropBrandCache(); }
    ctx.touch(); redrawQ(ctx);
  } else if (t.dataset.c) { b.contact[t.dataset.c] = t.value; b.sources[`contact.${t.dataset.c}`] = 'typed by team'; ctx.touch(); redrawQ(ctx); }
  else if (t.dataset.s) { b.socials[t.dataset.s] = t.value; b.sources[`socials.${t.dataset.s}`] = 'typed by team'; ctx.touch(); }
  else if (t.dataset.chex != null) {
    const hx = normHex(t.value);
    if (hx) { b.colors[+t.dataset.chex].hex = hx; b.sources.colors = 'typed by team'; dropBrandCache(); ctx.touch(); const ci = t.closest('.swatch').querySelector('[data-ci]'); if (ci) ci.value = hx; }
  } else if (t.dataset.ci != null) {
    b.colors[+t.dataset.ci].hex = normHex(t.value); b.sources.colors = 'typed by team'; dropBrandCache(); ctx.touch();
    const hx = t.closest('.swatch').querySelector('[data-chex]'); if (hx) hx.value = normHex(t.value);
  }
}
async function change(e, ctx, refresh) {
  const b = ctx.p.brief, t = e.target;
  if (t.dataset.crole != null) { b.colors[+t.dataset.crole].role = t.value; b.sources.colors = 'typed by team'; dropBrandCache(); ctx.touch(); drawColors(ctx); }
  if (t.dataset.ci != null) drawColors(ctx);
  if (t.dataset.font) {
    const k = t.dataset.font, v = t.value.trim();
    if (!v) return;
    const m = await fontMeta(v);
    if (!m) { toast(`"${v}" is not a free Google font. Pick one from the list or type another name.`, 'bad'); t.value = b.fonts[k] || ''; return; }
    b.fonts[k] = m.family; b.sources.fonts = 'typed by team'; dropBrandCache(); ctx.touch(); drawFonts(ctx);
  }
  if (t.dataset.device) { b.device = t.value; dropBrandCache(); ctx.touch(); }
  if (t.dataset.style) { if (setRule(b, t.dataset.style, t.value)) { dropBrandCache(); ctx.touch(); drawLook(ctx); } }
  if (t.dataset.arr) {
    const cur = styleOf(b).layouts, k = t.dataset.arr;
    const next = t.checked ? [...new Set([...cur, k])] : cur.filter((x) => x !== k);
    if (next.length < 2) { toast('Keep at least two arrangements', 'bad'); t.checked = true; return; }
    b.style = b.style || {}; b.style.layouts = next; dropBrandCache(); ctx.touch();
  }
  if (t.dataset.mood) { b.style = b.style || {}; b.style.mood = t.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6); dropBrandCache(); ctx.touch(); }
  if (t.dataset.rules) { b.style = b.style || {}; b.style.rules = t.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 12).map((text) => ({ text, src: 'the team' })); dropBrandCache(); ctx.touch(); }
  if (t.dataset.claim != null) { b.claims[+t.dataset.claim].checked = t.checked; ctx.touch(); }
  if (t.dataset.actChange === 'holes') {
    const L = b.logo;
    const blob = await (await import('./store.js')).assetBlob(L.original);
    if (!blob) return;
    try { await setLogo(ctx, blob, L.from, L.sourceUrl, { holes: t.checked }); ctx.touch(); ctx.refreshSide(); drawLogo(ctx); } catch (err) { toast(err.message, 'bad'); }
  }
}
async function act(e, ctx, log, refresh) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const p = ctx.p, b = p.brief, a = btn.dataset.act;
  try {
    if (a === 'draft') await draft(ctx, refresh);
    if (a === 'look-read') {
      btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Reading the guidelines…';
      try { const r = await lookFromGuidelines(ctx); ctx.touch(); drawLook(ctx); drawFonts(ctx); toast(r.by === 'ai' ? `Look & feel read: ${r.set.length} rules from the guidelines` : 'Rules taken from the website styles (an AI writer reads the PDF too)', 'good'); }
      finally { btn.disabled = false; }
    }
    if (a === 'logo-upload') {
      const f = await pickFile('image/png,image/jpeg,image/webp,image/svg+xml,.svg');
      if (!f) return;
      await setLogo(ctx, f, 'logo file from the client');
      await pickColors(ctx, false);
      ctx.touch(); ctx.refreshSide(); drawLogo(ctx); drawColors(ctx);
      toast('Logo added', 'good');
    }
    if (a === 'logo-site') {
      const site = p.extract.site;
      const items = site.logos.map((l) => ({ src: l.svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(l.svg)}` : l.url, label: l.why }));
      const [i] = await pickPictures('Logos found on the website', items, { note: 'Pick the one that is the real logo.' });
      if (i == null) return;
      const l = site.logos[i];
      await setLogo(ctx, l.svg ? new Blob([l.svg], { type: 'image/svg+xml' }) : await fetchRemoteImage(l.url), `website (${l.why})`, l.url || '');
      await pickColors(ctx, false);
      ctx.touch(); ctx.refreshSide(); drawLogo(ctx); drawColors(ctx);
    }
    if (a === 'pdf-pages') {
      const ex = p.extract && p.extract.pdf;
      if (!ex || !ex.thumbs) return;
      const chosen = await pickPictures('Which pages show the brand best?', ex.thumbs.map((t) => ({ src: t.url, label: `Page ${t.page}` })), { multiple: true, note: 'Pick up to 10 pages: logo, colour, type and layout pages, and pages with the campaign idea. Pages left out are still read for facts, but the colours, fonts and Look & feel rules come from these.' });
      if (!chosen.length) return;
      const pages = chosen.slice(0, 10).map((i) => ex.thumbs[i].page).sort((x, y) => x - y);
      if (!pdfDoc) toast('The page pictures for the AI update after you add the PDF again; the words and colours update now');
      await choosePdfPages(pdfDoc, ex, pages, log);
      if (b.sources.colors !== 'typed by team') await pickColors(ctx, false);
      ctx.touch(); refresh();
      toast('Pages changed. Press "Read the rules" in Look & feel to read them again.', 'good');
    }
    if (a === 'logo-pdf' || a === 'photo-pdf') {
      if (!pdfDoc) { toast('Add the PDF again to crop from it (PDFs are not kept after a reload)', 'bad'); return; }
      const th = p.extract.pdf.thumbs;
      const [i] = await pickPictures('Which page?', th.map((t) => ({ src: t.url, label: `Page ${t.page}` })));
      if (i == null) return;
      const { canvas } = await renderPage(pdfDoc, th[i].page, 2000);
      const crop = await cropDialog(a === 'logo-pdf' ? 'Crop the logo' : 'Crop a photo', canvas);
      if (!crop) return;
      const blob = await canvasBlob(crop);
      if (a === 'logo-pdf') { await setLogo(ctx, blob, `PDF page ${th[i].page}`); await pickColors(ctx, false); drawLogo(ctx); drawColors(ctx); ctx.refreshSide(); }
      else { b.photos.push({ asset: await putAsset(p.id, await canvasBlob(crop, 'image/jpeg', 0.92), { kind: 'photo', name: `pdf-page-${th[i].page}.jpg` }), from: `PDF page ${th[i].page}`, credit: '', use: true }); dropBrandCache(); drawPhotos(ctx); }
      ctx.touch();
    }
    if (a === 'logo-none') {
      b.logo = { kind: 'none' }; b.sources.logo = 'typed by team'; dropBrandCache(); ctx.touch(); ctx.refreshSide(); drawLogo(ctx); redrawQ(ctx);
    }
    if (a === 'color-auto') { await pickColors(ctx, true); ctx.touch(); drawColors(ctx); }
    if (a === 'color-add') { b.colors.push({ hex: '#7A6230', role: 'extra' }); b.sources.colors = 'typed by team'; ctx.touch(); drawColors(ctx); }
    if (a === 'color-take') { b.colors.push({ hex: btn.dataset.hex, role: b.colors.some((c) => c.role === 'primary') ? 'extra' : 'primary' }); b.sources.colors = 'typed by team'; dropBrandCache(); ctx.touch(); drawColors(ctx); }
    if (a === 'color-del') { b.colors.splice(+btn.dataset.i, 1); b.sources.colors = 'typed by team'; dropBrandCache(); ctx.touch(); drawColors(ctx); }
    if (a === 'font-auto') { await pickFonts(ctx, true); ctx.touch(); drawFonts(ctx); }
    if (a === 'photo-upload') {
      const fs = await pickFile('image/*', true);
      for (const f of fs || []) b.photos.push({ asset: await putAsset(p.id, f, { kind: 'photo', name: f.name }), from: 'uploaded', credit: '', use: true });
      if (fs && fs.length) { dropBrandCache(); ctx.touch(); drawPhotos(ctx); redrawQ(ctx); }
    }
    if (a === 'photo-site') {
      const site = p.extract.site;
      const idx = await pickPictures('Pictures on the website', site.images.map((u) => ({ src: u })), { multiple: true });
      for (const i of idx) { try { const blob = await fetchRemoteImage(site.images[i]); b.photos.push({ asset: await putAsset(p.id, blob, { kind: 'photo' }), from: 'website', credit: '', use: true }); } catch (err) { toast(err.message, 'bad'); } }
      if (idx.length) { dropBrandCache(); ctx.touch(); drawPhotos(ctx); }
    }
    if (a === 'photo-stock') {
      const got = await stockDialog(`${b.industry || ''} ${(b.offers || [])[0] || ''}`.trim());
      for (const g of got || []) b.photos.push({ asset: await putAsset(p.id, g.blob, { kind: 'photo', credit: g.credit }), from: 'stock (Openverse)', credit: g.credit, use: true });
      if (got && got.length) { dropBrandCache(); ctx.touch(); drawPhotos(ctx); }
    }
    if (a === 'photo-toggle') { const ph = b.photos[+btn.dataset.i]; ph.use = ph.use === false; dropBrandCache(); ctx.touch(); btn.setAttribute('aria-pressed', String(ph.use)); drawPhotos(ctx); }
    if (a === 'photo-vet') {
      btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Checking…';
      try { const r = await vetPhotos(b, { force: true }); toast(r.checked ? `${r.checked} checked${r.dropped ? `, ${r.dropped} left out (ads or pictures with words)` : ', all usable'}` : (r.why || 'Nothing to check'), r.checked ? 'good' : undefined); }
      catch (err) { toast(`The check did not run: ${err.message}`, 'bad'); }
      ctx.touch(); drawPhotos(ctx); return;
    }
    if (a === 'photo-clean') { b.photos.filter((x) => x.use === false).forEach((x) => deleteAsset(x.asset)); b.photos = b.photos.filter((x) => x.use !== false); dropBrandCache(); ctx.touch(); drawPhotos(ctx); }
    if (a === 'copy-q') {
      const qs = b.questions && b.questions.length ? b.questions : gapQuestions(b);
      const who = getSettings().reviewer || 'The Epical Studio team';
      await navigator.clipboard.writeText(`Hello${b.name ? ` ${b.name} team` : ''},\n\nTo finish your brand brief, we need a few short answers:\n\n${qs.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n\nThank you,\n${who}`);
      toast('Copied: paste it into an email', 'good');
    }
  } catch (err) { console.error(err); toast(err.message || String(err), 'bad'); }
}

// For the "download everything" pack: the brief as text and JSON, plus the logo files.
export async function files(ctx) {
  const b = ctx.p.brief, out = [];
  const lines = [`BRAND BRIEF: ${b.name}`, '', ...BRIEF_FIELDS.map((f) => `${f.label}: ${Array.isArray(b[f.k]) ? b[f.k].join(', ') : b[f.k] || '—'}${b.sources[f.k] ? `   [from ${b.sources[f.k]}]` : ''}`),
    '', 'Contacts:', ...CONTACT_FIELDS.map(([k, l]) => `  ${l}: ${b.contact[k] || '—'}`), '', 'Social:', ...SOCIAL_FIELDS.map(([k, l]) => `  ${l}: ${b.socials[k] || '—'}`),
    '', `Colours: ${b.colors.map((c) => `${c.role} ${c.hex}`).join(', ')}`, `Fonts: headings ${b.fonts.heading || '—'}, body ${b.fonts.body || '—'}`,
    '', 'Questions for the client:', ...(b.questions || gapQuestions(b)).map((q, i) => `  ${i + 1}. ${q}`),
    '', 'Photo credits:', ...b.photos.filter((x) => x.credit).map((x) => `  ${x.credit}`)];
  out.push({ name: 'brand-brief.txt', data: lines.join('\n') });
  out.push({ name: 'brand-brief.json', data: JSON.stringify(b, null, 2) });
  return out;
}
