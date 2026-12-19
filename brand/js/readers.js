// Reading what the client sent: a website (through /api/brand) or a PDF (pdf.js, in this browser).
// Each fact keeps where it came from, so the reviewer can check it.
import { newCanvas, api } from './util.js';
import { paletteOf, cssColor, looksLikePhoto } from './kit.js';
import { fontMeta, isGeneric } from './fonts.js';

const SOCIAL = [
  ['instagram', /instagram\.com\/(?!p\/|reel\/|explore)/i], ['facebook', /facebook\.com\/(?!sharer|share|dialog)/i], ['linkedin', /linkedin\.com\/(company|in|school)\//i],
  ['youtube', /youtube\.com\/(@|c\/|channel\/|user\/)|youtu\.be\//i], ['tiktok', /tiktok\.com\/@/i], ['x', /(twitter|x)\.com\/(?!intent|share|home)\w+/i],
];
const NOT_OFFERS = /^(home|about|about us|contact|contact us|blog|news|login|log in|sign in|sign up|register|cart|shop|faq|faqs|careers|search|menu|privacy|terms|more|gallery|team|our team|testimonials|reviews|portfolio|book now|get started|learn more|read more|see all|view all|\d+)$/i;

async function getPage(url) {
  const r = await api(`/api/brand?op=page&url=${encodeURIComponent(url)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The website could not be read (${r.status})`);
  return j;
}
async function getCSS(url) {
  const r = await api(`/api/brand?op=css&url=${encodeURIComponent(url)}`);
  return r.ok ? r.text() : '';
}
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// a real phone number: 9 to 15 digits, not a run of single digits (code samples), brackets balanced
const isPhone = (s) => { const d = String(s).replace(/\D/g, ''); return d.length >= 9 && d.length <= 15 && !/(\b\d\b[\s.-]*){5,}/.test(s) && (String(s).split('(').length === String(s).split(')').length); };
const JUNK = /cookie|javascript|enable js|your browser|fallback|interactive scripts|subscribe|newsletter|©|copyright|all rights reserved|privacy policy|terms of (use|service)|sign up for/i;

// Commercial fonts often seen on websites -> the closest free Google font.
const FONT_STANDINS = {
  helvetica: 'Inter', 'helvetica neue': 'Inter', arial: 'Inter', 'sf pro': 'Inter', 'sf pro display': 'Inter', 'sf pro text': 'Inter', futura: 'Jost', 'futura pt': 'Jost',
  gotham: 'Montserrat', 'proxima nova': 'Montserrat', avenir: 'Nunito Sans', 'avenir next': 'Nunito Sans', garamond: 'EB Garamond', didot: 'Playfair Display', bodoni: 'Playfair Display',
  circular: 'DM Sans', 'circular std': 'DM Sans', gilroy: 'Plus Jakarta Sans', 'brandon grotesque': 'Josefin Sans', 'gill sans': 'Lato', 'trade gothic': 'Archivo', 'graphik': 'Inter',
  'neue haas grotesk': 'Inter', 'aktiv grotesk': 'Inter', 'museo sans': 'Nunito Sans', 'freight': 'Lora', 'canela': 'Fraunces', 'times new roman': 'Libre Baskerville', georgia: 'Lora',
};
export async function resolveFont(name) {
  const n = clean(name).replace(/['"]/g, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  if (!n || isGeneric(n)) return null;
  const m = await fontMeta(n);
  if (m) return { family: m.family, from: n, exact: true };
  const base = n.toLowerCase().replace(/[-_ ]?(regular|bold|light|medium|semibold|black|book|roman|italic|std|pro|mt|\d+)$/g, '').trim();
  const alt = FONT_STANDINS[base] || FONT_STANDINS[n.toLowerCase()];
  if (alt) return { family: alt, from: n, exact: false };
  const m2 = base !== n.toLowerCase() ? await fontMeta(base) : null;
  return m2 ? { family: m2.family, from: n, exact: true } : null;
}

// ---------- websites ----------
export async function readWebsite(url, log = () => {}) {
  log(`Reading ${url}`);
  const page = await getPage(url);
  const base = page.url;
  const doc = new DOMParser().parseFromString(page.text, 'text/html');
  const abs = (u) => { try { const x = new URL(u, base); return /^https?:$/.test(x.protocol) ? x.toString() : null; } catch (e) { return null; } };
  const meta = (sel) => clean(doc.querySelector(sel) && doc.querySelector(sel).getAttribute('content'));
  const out = {
    url: base, origin: new URL(base).origin, title: clean(doc.title),
    description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    siteName: meta('meta[property="og:site_name"]') || meta('meta[name="application-name"]'),
    ogImage: abs(meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]')),
    themeColor: cssColor(meta('meta[name="theme-color"]')),
    ld: {}, socials: {}, emails: [], phones: [], address: '', logos: [], images: [], headings: [], paragraphs: [], nav: [],
    fonts: [], colors: [], pages: [base],
  };
  log(`Found "${out.title || base}"`, 'ok');

  // structured data (JSON-LD): the most reliable source of name, logo and contacts
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(walk); return; }
        const t = [].concat(o['@type'] || []).join(' ');
        if (/Organization|LocalBusiness|Corporation|Store|Restaurant|Brand|MedicalBusiness|ProfessionalService|Hotel|School/i.test(t)) {
          const L = out.ld;
          L.name = L.name || clean(o.name); L.description = L.description || clean(o.description); L.slogan = L.slogan || clean(o.slogan);
          const logo = typeof o.logo === 'string' ? o.logo : o.logo && (o.logo.url || o.logo.contentUrl);
          if (logo && abs(logo)) out.logos.push({ url: abs(logo), score: 9, why: 'structured data' });
          if (o.telephone) out.phones.push(clean(o.telephone));
          if (o.email) out.emails.push(clean(String(o.email).replace(/^mailto:/i, '')));
          const a = o.address;
          if (a && !out.address) out.address = typeof a === 'string' ? clean(a) : clean([a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry && (a.addressCountry.name || a.addressCountry)].filter(Boolean).join(', '));
          [].concat(o.sameAs || []).forEach((u) => socialOf(String(u), out.socials));
        }
        Object.values(o).forEach((v) => { if (v && typeof v === 'object') walk(v); });
      };
      walk(JSON.parse(s.textContent));
    } catch (e) { /* bad JSON-LD is common */ }
  });

  // links: socials, email, phone
  doc.querySelectorAll('a[href]').forEach((a) => {
    const h = a.getAttribute('href') || '';
    if (/^mailto:/i.test(h)) out.emails.push(clean(decodeURIComponent(h.slice(7).split('?')[0])));
    else if (/^tel:/i.test(h)) out.phones.push(clean(decodeURIComponent(h.slice(4))));
    else if (/wa\.me\/|api\.whatsapp\.com/i.test(h)) out.whatsapp = out.whatsapp || h;
    else socialOf(abs(h) || '', out.socials);
  });

  // logo candidates
  const brandWords = clean(out.ld.name || out.siteName || out.title.split(/[|–—:-]/)[0]).toLowerCase();
  doc.querySelectorAll('img').forEach((im) => {
    const src = im.getAttribute('src') || im.getAttribute('data-src') || im.getAttribute('data-lazy-src') || '';
    const u = abs(src);
    if (!u || /^data:/.test(src)) return;
    const hay = `${src} ${im.getAttribute('alt') || ''} ${im.className || ''} ${im.id || ''} ${im.parentElement ? `${im.parentElement.className || ''} ${im.parentElement.id || ''}` : ''}`.toLowerCase();
    let score = 0;
    if (/logo/.test(hay)) score += 5;
    if (im.closest('header, nav, [class*="header"], [id*="header"], [class*="navbar"]')) score += 3;
    const link = im.closest('a[href]');
    if (link && /^(\/|\.\/|#)?$|^\/(index|home)/i.test(link.getAttribute('href') || '') || (link && abs(link.getAttribute('href')) === out.origin + '/')) score += 2;
    if (brandWords && (im.getAttribute('alt') || '').toLowerCase().includes(brandWords.slice(0, 12))) score += 2;
    if (/\.svg(\?|$)/i.test(u)) score += 1;
    if (/icon|sprite|flag|avatar|payment|visa|mastercard|badge|award|partner|client/.test(hay)) score -= 3;
    if (score >= 4) out.logos.push({ url: u, score, why: 'logo on the page' });
  });
  // inline SVG logos
  doc.querySelectorAll('svg').forEach((svg) => {
    const hay = `${svg.getAttribute('class') || ''} ${svg.id || ''} ${svg.getAttribute('aria-label') || ''} ${svg.parentElement ? svg.parentElement.className || '' : ''}`.toLowerCase();
    const inHeader = svg.closest('header, nav, [class*="header"], [class*="logo"]');
    if (!/logo/.test(hay) && !(inHeader && svg.closest('a[href]') && /logo|brand|home/.test(`${svg.closest('a').className || ''} ${svg.closest('a').getAttribute('aria-label') || ''}`.toLowerCase()))) return;
    const s2 = svg.cloneNode(true);
    s2.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const vb = (s2.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    if (!s2.getAttribute('width') && vb.length === 4) { s2.setAttribute('width', String(vb[2])); s2.setAttribute('height', String(vb[3])); }
    const str = new XMLSerializer().serializeToString(s2);
    if (str.length < 120000 && !/<use\b[^>]*href="(?!#)/i.test(str)) out.logos.push({ svg: str, score: 8, why: 'logo drawn on the page (vector)' });
  });
  const icons = [...doc.querySelectorAll('link[rel~="apple-touch-icon"], link[rel~="icon"]')]
    .map((l) => ({ url: abs(l.getAttribute('href')), size: parseInt((l.getAttribute('sizes') || '0').split('x')[0], 10) || (/apple/.test(l.getAttribute('rel')) ? 180 : 32) }))
    .filter((x) => x.url).sort((a, b) => b.size - a.size);
  if (icons[0]) out.logos.push({ url: icons[0].url, score: icons[0].size >= 150 ? 3 : 1, why: 'site icon', icon: true });
  if (out.ogImage) out.logos.push({ url: out.ogImage, score: 0.5, why: 'social share picture' });
  const seen = new Set();
  out.logos = out.logos.filter((l) => { const k = l.url || l.svg.slice(0, 200); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => b.score - a.score).slice(0, 8);

  // photos: big content pictures
  doc.querySelectorAll('img, source[srcset]').forEach((im) => {
    let src = im.getAttribute('src') || im.getAttribute('data-src') || '';
    const set = im.getAttribute('srcset') || im.getAttribute('data-srcset');
    if (set) {
      const best = set.split(',').map((x) => x.trim().split(/\s+/)).map(([u, w]) => ({ u, w: parseInt(w, 10) || 0 })).sort((a, b) => b.w - a.w)[0];
      if (best && best.u) src = best.u;
    }
    const u = abs(src);
    if (!u || /\.svg(\?|$)|logo|icon|sprite|pixel|spacer|avatar|gravatar|badge|flag|payment/i.test(u)) return;
    const w = parseInt(im.getAttribute('width') || '0', 10);
    if (w && w < 240) return;
    if (!out.images.includes(u)) out.images.push(u);
  });
  if (out.ogImage && !out.images.includes(out.ogImage)) out.images.unshift(out.ogImage);
  out.images = out.images.slice(0, 30);

  // text
  const body = doc.body ? doc.body.cloneNode(true) : doc.createElement('body');
  body.querySelectorAll('script, style, noscript, svg, iframe, template, form').forEach((n) => n.remove());
  out.headings = [...body.querySelectorAll('h1, h2, h3')].map((h) => ({ tag: h.tagName.toLowerCase(), text: clean(h.textContent) })).filter((h) => h.text && h.text.length < 140).slice(0, 40);
  out.paragraphs = [...body.querySelectorAll('p, li')].map((p) => clean(p.textContent)).filter((t) => t.length > 50 && !JUNK.test(t)).slice(0, 60);
  out.nav = [...doc.querySelectorAll('nav a, header a')].map((a) => clean(a.textContent)).filter((t) => t && t.length < 40);
  const addr = doc.querySelector('address');
  if (addr && !out.address) out.address = clean(addr.textContent).slice(0, 160);
  const allText = clean(body.textContent);
  (allText.match(/[\w.+-]+@[\w-]+\.[\w.-]+\w/g) || []).slice(0, 5).forEach((e) => out.emails.push(e));
  (allText.match(/(?:\+|00)\d[\d\s().-]{7,16}\d/g) || []).slice(0, 4).forEach((p) => out.phones.push(clean(p)));
  out.text = allText.slice(0, 20000);

  // styles: fonts and colours
  const sheets = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].map((l) => abs(l.getAttribute('href'))).filter(Boolean);
  const google = sheets.filter((u) => /fonts\.googleapis\.com/.test(u));
  google.forEach((u) => { for (const m of u.matchAll(/family=([^&:]+)/g)) out.fonts.push({ name: decodeURIComponent(m[1]).replace(/\+/g, ' '), w: 6, where: 'Google Fonts link' }); });
  let css = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n');
  const own = sheets.filter((u) => !/fonts\.googleapis|cdnjs|jsdelivr|unpkg|bootstrapcdn|fontawesome/.test(u)).slice(0, 4);
  if (own.length) log(`Reading ${own.length} stylesheet${own.length > 1 ? 's' : ''} for fonts and colours`);
  const parts = await Promise.all(own.map((u) => getCSS(u).catch(() => '')));
  css += '\n' + parts.join('\n');
  doc.querySelectorAll('[style]').forEach((el) => { css += `\n.inline{${el.getAttribute('style')}}`; });
  styleFacts(css.slice(0, 1500000), out);
  if (out.themeColor) out.colors.push({ hex: out.themeColor, weight: 8, from: 'website theme colour' });

  // one or two more pages: about and contact
  const links = [...doc.querySelectorAll('a[href]')].map((a) => ({ t: clean(a.textContent).toLowerCase(), u: abs(a.getAttribute('href')) }))
    .filter((l) => l.u && l.u.startsWith(out.origin) && !/#/.test(l.u.replace(out.origin, '')));
  const pick = (re) => links.find((l) => re.test(l.t) || re.test(l.u.replace(out.origin, '')));
  for (const l of [pick(/about|our[- ]story|who[- ]we[- ]are|company/), pick(/contact/)].filter(Boolean)) {
    if (out.pages.includes(l.u)) continue;
    try {
      log(`Reading ${l.u.replace(out.origin, '') || '/'}`);
      const p = await getPage(l.u);
      const d2 = new DOMParser().parseFromString(p.text, 'text/html');
      d2.querySelectorAll('script, style, noscript, svg, nav, header, footer').forEach((n) => n.remove());
      const paras = [...d2.querySelectorAll('p, li')].map((x) => clean(x.textContent)).filter((t) => t.length > 50 && !JUNK.test(t)).slice(0, 25);
      if (/about|story|who|company/.test(l.t + l.u)) out.aboutParas = paras;
      const tx = clean(d2.body ? d2.body.textContent : '');
      (tx.match(/[\w.+-]+@[\w-]+\.[\w.-]+\w/g) || []).slice(0, 3).forEach((e) => out.emails.push(e));
      (tx.match(/(?:\+|00)\d[\d\s().-]{7,16}\d/g) || []).slice(0, 3).forEach((ph) => out.phones.push(clean(ph)));
      d2.querySelectorAll('a[href^="mailto:"]').forEach((a) => out.emails.push(clean(a.getAttribute('href').slice(7).split('?')[0])));
      d2.querySelectorAll('a[href^="tel:"]').forEach((a) => out.phones.push(clean(a.getAttribute('href').slice(4))));
      const ad = d2.querySelector('address');
      if (ad && !out.address) out.address = clean(ad.textContent).slice(0, 160);
      out.text += '\n' + tx.slice(0, 8000);
      out.pages.push(p.url);
    } catch (e) { log(`Skipped ${l.u}: ${e.message}`, 'bad'); }
  }
  out.emails = [...new Set(out.emails.map((e) => e.toLowerCase()).filter((e) => !/\.(png|jpe?g|webp|gif|svg)$|example\.|sentry|wixpress|domain\.com/.test(e)))].slice(0, 4);
  out.phones = [...new Set(out.phones.filter(isPhone))].slice(0, 3);
  log(`Found ${out.logos.length} logo candidates, ${out.images.length} pictures, ${out.colors.length} colours`, 'ok');
  return out;
}
function socialOf(u, socials) {
  for (const [k, re] of SOCIAL) if (re.test(u) && !socials[k]) { socials[k] = u.split('?')[0]; return; }
}
// Font families and colours from CSS, weighted by where they are used.
function styleFacts(css, out) {
  const fontCount = new Map(), colorCount = new Map();
  const addFont = (name, w, heading) => {
    const n = clean(name).replace(/^['"]|['"]$/g, '');
    if (!n || isGeneric(n) || /icon|awesome|glyph|dashicons|eicons|swiper|slick/i.test(n)) return;
    const f = fontCount.get(n) || { name: n, w: 0, h: 0 };
    f.w += w; if (heading) f.h += w;
    fontCount.set(n, f);
  };
  const vars = {};
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}{]+)/g)) vars[m[1]] = m[2].trim();
  const val = (v) => { const m = /var\((--[\w-]+)/.exec(v); return m && vars[m[1]] ? vars[m[1]] : v; };
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].toLowerCase(), body = m[2];
    if (/@font-face/.test(sel)) continue;
    const heading = /\bh[1-3]\b|heading|title|display|hero/.test(sel);
    const strong = /btn|button|cta|primary|accent|brand|header|nav|hero|banner|highlight|link|a:hover|\ba\b/.test(sel);
    for (const f of body.matchAll(/font-family\s*:\s*([^;}]+)/gi)) addFont(val(f[1]).split(',')[0], 1, heading);
    for (const c of body.matchAll(/(?:^|;|\s)(background(?:-color)?|color|border(?:-color)?|fill|stroke)\s*:\s*([^;}]+)/gi)) {
      const prop = c[1].toLowerCase();
      for (const raw of String(val(c[2])).match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi) || []) {
        const hex = cssColor(raw.length === 9 && raw.startsWith('#') ? raw.slice(0, 7) : raw);
        if (!hex) continue;
        const w = (strong ? 3 : 1) * (/background/.test(prop) ? 1.5 : 1);
        colorCount.set(hex, (colorCount.get(hex) || 0) + w);
      }
    }
  }
  for (const [k, v] of Object.entries(vars)) {
    if (!/primary|brand|accent|secondary|main|theme|highlight/i.test(k)) continue;
    const hex = cssColor(v);
    if (hex) colorCount.set(hex, (colorCount.get(hex) || 0) + 12);
  }
  for (const m of css.matchAll(/@font-face\s*\{[^}]*font-family\s*:\s*([^;}]+)/gi)) addFont(m[1], 2, false);
  out.look = lookFacts(css, val);
  out.fonts.push(...[...fontCount.values()].sort((a, b) => b.w - a.w).slice(0, 6).map((f) => ({ name: f.name, w: f.w, h: f.h, where: 'website styles' })));
  out.colors.push(...[...colorCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([hex, w]) => ({ hex, weight: w, from: 'website styles' })));
}

// The site's visual habits (13 Dec 2026, "templates follow the brand's guidelines"): corner rounding of buttons and cards,
// capitals and letter spacing on headings and buttons, heading weight and alignment. Counted, then summed up in words
// that style.js turns into rules.
function lookFacts(css, val) {
  const radii = { btn: [], card: [] }, L = { upperHead: 0, heads: 0, upperBtn: 0, btns: 0, track: [], weight: [], center: 0, left: 0 };
  const px = (v) => { const m = /(-?[\d.]+)(px|rem|em|%)?/.exec(String(v || '')); if (!m) return null; const n = +m[1]; return m[2] === 'rem' || m[2] === 'em' ? n * 16 : m[2] === '%' ? (n >= 50 ? 999 : n) : n; };
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].toLowerCase(), body = m[2];
    if (/@|:hover|:focus|::|input|select|textarea|scrollbar|swiper|slick|modal|tooltip|dropdown|cookie/.test(sel)) continue;
    const isBtn = /\bbtn|button|\.cta|wp-block-button__link/.test(sel), isCard = /card|tile|panel|box|thumb|image|img|figure/.test(sel);
    const isHead = /(^|[\s,>])h[1-3]\b|heading|title|display|hero/.test(sel);
    const r = /border-radius\s*:\s*([^;}]+)/i.exec(body);
    if (r) { const v = px(val(r[1]).split(/\s+/)[0]); if (v != null) { if (isBtn) radii.btn.push(v); else if (isCard) radii.card.push(v); } }
    const tt = /text-transform\s*:\s*([^;}]+)/i.exec(body), up = tt && /uppercase/i.test(tt[1]);
    if (isHead) { L.heads++; if (up) L.upperHead++; const ls = /letter-spacing\s*:\s*([^;}]+)/i.exec(body); if (ls) { const v = /(-?[\d.]+)(em|px)/.exec(ls[1]); if (v) L.track.push(v[2] === 'em' ? +v[1] : +v[1] / 32); }
      const fw = /font-weight\s*:\s*(\d{3}|bold|normal)/i.exec(body); if (fw) L.weight.push(fw[1] === 'bold' ? 700 : fw[1] === 'normal' ? 400 : +fw[1]);
      const ta = /text-align\s*:\s*(center|left|start)/i.exec(body); if (ta) L[ta[1] === 'center' ? 'center' : 'left']++; }
    if (isBtn) { L.btns++; if (up) L.upperBtn++; }
  }
  const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  return { btnRadius: med(radii.btn), cardRadius: med(radii.card), upperHeads: L.heads ? L.upperHead / L.heads : 0, upperButtons: L.btns ? L.upperBtn / L.btns : 0,
    headTracking: med(L.track), headWeight: med(L.weight), centered: L.center + L.left ? L.center / (L.center + L.left) : null };
}

// ---------- PDFs ----------
let pdfjs = null;
async function pdfLib() {
  if (!pdfjs) {
    // pdf.js needs this in browsers before early 2024 (the legacy build covers the newer gaps)
    if (!Promise.withResolvers) Promise.withResolvers = function () { let resolve, reject; const promise = new this((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
    pdfjs = await import('/brand/vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/brand/vendor/pdf.worker.min.mjs';
  }
  return pdfjs;
}
export async function openPDF(data) {
  const lib = await pdfLib();
  return lib.getDocument({ data, isEvalSupported: false, disableFontFace: false }).promise;
}
export async function renderPage(doc, n, width = 1600) {
  const page = await doc.getPage(n);
  const v1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: width / v1.width });
  const c = newCanvas(vp.width, vp.height);
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c }).promise;
  return { canvas: c, page };
}
// A PDF is read dynamically (user 19 Dec 2026: "the pdf should be read dynamically so only important pages are taken"):
// 1. the words of EVERY page (fast), repeated pages dropped; 2. each page scored for what it says about the brand
// (logo, colours, type, rules, voice, look) or against it (contents, tables of rates, thank-you, legal);
// 3. the best candidates looked at as pictures: flat designed colour vs photographs;
// 4. up to 10 brand pages feed the AI, the colours and the fonts; up to 8 photo pages give the brand's own photos.
// The team can change the chosen pages in the brief step (choosePdfPages).
const WORDS = [
  [/\blogo(type|mark)?s?\b|wordmark|brand ?mark|clear ?space|exclusion zone|minimum size/i, 6, 'logo rules'],
  [/colou?rs?\b|palette|pantone|\bcmyk\b|\brgb\s*[(:\d]|\bhex\b|#[0-9a-f]{6}\b/i, 6, 'colours'],
  [/typograph|typeface|\bfonts?\b|font family|headline font|body copy/i, 5, 'typography'],
  [/guidelines?|brand ?book|do'?s and don'?ts|\bdon'?t\b|misuse|usage|always use|never use/i, 4, 'brand rules'],
  [/tone of voice|personality|brand values|belief|mission|vision|essence|positioning|tagline|manifesto|promise/i, 4, 'voice and belief'],
  [/photograph|imagery|art direction|visual (system|universe|identity|language)|look and feel|layout|grid|key visual/i, 4, 'look and imagery'],
  [/\bidea\b|insight|concept|campaign|big idea|proposition/i, 2, 'campaign idea'],
];
const LOW = /table of contents|\bcontents\b|agenda|thank you|thanks|questions\?|appendix|disclaimer|confidential|copyright|all rights reserved|terms and conditions/i;
const PAGE_CAP = 900;   // pages read for words; a longer PDF is sampled evenly

function pageLines(raw) {
  const lines = [];
  let cur = null, pendingSpace = false;
  for (const it of raw) {
    if (!it.s.trim()) { pendingSpace = true; if (it.eol) cur = null; continue; }
    if (cur && Math.abs(cur.y - it.y) < it.size * 0.5 && it.x >= cur.end - it.size) {
      // a space where the PDF has one, or where there is a clear gap (letter-spaced headings come one letter at a time)
      const space = pendingSpace || it.x - cur.end > it.size * 0.45;
      cur.s += space && !/\s$/.test(cur.s) && !/^\s/.test(it.s) ? ` ${it.s}` : it.s;
      cur.size = Math.max(cur.size, it.size); cur.end = it.x + it.w;
    } else { cur = { s: it.s, y: it.y, size: it.size, end: it.x + it.w }; lines.push(cur); }
    pendingSpace = false;
    if (it.eol) cur = null;
  }
  lines.sort((a, b) => b.y - a.y);
  return lines;
}
// the words' score: what the page says about the brand
function wordScore(t) {
  let s = 0; const why = [];
  for (const [re, w, label] of WORDS) { const m = t.match(new RegExp(re.source, 'gi')); if (m) { s += Math.min(3, m.length) * w / 2 + w / 2; why.push(label); } }
  if (LOW.test(t) && t.length < 400) s -= 6;
  const digits = (t.match(/\d/g) || []).length;
  if (t.length > 80 && digits / t.length > 0.18) s -= 5;           // rate cards, budgets, tables
  if (t.length > 2500) s -= 2;                                        // dense small print
  if (t.length > 60 && t.length < 1600) s += 1.5;                     // a designed page with a real message
  return { s, why };
}
// a picture of the page, measured: share of flat designed colour, share of photograph, the flat colours
function looks(canvas) {
  const w = canvas.width, h = canvas.height, d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let flat = 0, busy = 0, n = 0;
  const flatCols = new Map();
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) {
    const i = (y * w + x) * 4;
    let diff = 0;
    for (const o of [-4, 4, -w * 4, w * 4]) diff = Math.max(diff, Math.abs(d[i] - d[i + o]) + Math.abs(d[i + 1] - d[i + o + 1]) + Math.abs(d[i + 2] - d[i + o + 2]));
    n++;
    if (diff < 9) {
      flat++;
      const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
      const b = flatCols.get(key) || { r: 0, g: 0, b: 0, n: 0 }; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2]; b.n++; flatCols.set(key, b);
    } else if (diff > 24) busy++;
  }
  const cols = [...flatCols.values()].sort((a, b) => b.n - a.n).slice(0, 6).filter((b) => b.n / n > 0.015)
    .map((b) => ({ hex: '#' + [b.r, b.g, b.b].map((v) => Math.round(v / b.n).toString(16).padStart(2, '0')).join('').toUpperCase(), share: b.n / n }));
  return { flat: flat / n, busy: busy / n, cols };
}
const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; };
// a tiny picture fingerprint, so the same photo twice is kept once
function ahash(c) {
  const t = newCanvas(8, 8), x = t.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0, 8, 8);
  const d = x.getImageData(0, 0, 8, 8).data, g = [];
  for (let i = 0; i < d.length; i += 4) g.push(d[i] + d[i + 1] + d[i + 2]);
  const avg = g.reduce((a, b) => a + b, 0) / g.length;
  return g.map((v) => (v > avg ? 1 : 0)).join('');
}
const hamming = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };

// the photographs placed in a page (not the page itself): big, photographic, not seen before
async function pagePhotos(doc, n, seen, lib) {
  const page = await doc.getPage(n);
  const ops = await page.getOperatorList();
  const out = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== lib.OPS.paintImageXObject) continue;
    const id = ops.argsArray[i][0];
    const img = await new Promise((ok) => { const t = setTimeout(() => ok(null), 3000); try { page.objs.get(id, (o) => { clearTimeout(t); ok(o); }); } catch (e) { clearTimeout(t); ok(null); } });
    if (!img || img.width < 500 || img.height < 350 || img.width / img.height > 3 || img.height / img.width > 3) continue;
    const c = newCanvas(img.width, img.height), x = c.getContext('2d');
    try {
      if (img.bitmap) x.drawImage(img.bitmap, 0, 0);
      else if (img.data) {
        const id2 = x.createImageData(img.width, img.height), src = img.data, dst = id2.data, px = img.width * img.height;
        if (src.length === px * 4) dst.set(src);
        else if (src.length === px * 3) for (let p = 0, q = 0; p < px; p++, q += 3) { dst[p * 4] = src[q]; dst[p * 4 + 1] = src[q + 1]; dst[p * 4 + 2] = src[q + 2]; dst[p * 4 + 3] = 255; }
        else continue;
        x.putImageData(id2, 0, 0);
      } else continue;
    } catch (e) { continue; }
    const lk = looks(scaled(c, 160));
    if (lk.flat > 0.35 || lk.busy < 0.08 || !looksLikePhoto(c)) continue; // a graphic, an ad with words, a flat texture: not a photo
    const fp = ahash(c);
    if (seen.some((s) => hamming(s, fp) <= 6)) continue;
    seen.push(fp);
    out.push(c);
    if (out.length >= 3) break;
  }
  return out;
}
const scaled = (c, w) => { const t = newCanvas(w, Math.max(1, Math.round((c.height / c.width) * w))); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t; };

export async function readPDF(file, log = () => {}) {
  log(`Reading ${file.name}`);
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await openPDF(data.slice());
  const lib = await pdfLib();
  const total = doc.numPages;
  const out = { name: file.name, pages: total, text: [], thumbs: [], colors: [], fonts: [], big: [], emails: [], phones: [], urls: [], socials: {}, picked: [], cands: [] };
  try { const m = await doc.getMetadata(); out.title = clean(m && m.info && m.info.Title); } catch (e) { /* no metadata */ }
  // 1. the words of every page
  const list = total <= PAGE_CAP ? [...Array(total).keys()].map((i) => i + 1) : [...Array(PAGE_CAP).keys()].map((i) => 1 + Math.round((i * (total - 1)) / (PAGE_CAP - 1)));
  const pages = [], seenText = new Map();
  for (const i of list) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const raw = tc.items.filter((it) => it.str !== undefined).map((it) => ({ s: it.str, size: Math.hypot(it.transform[0], it.transform[1]) || 1, y: it.transform[5], x: it.transform[4], w: it.width || 0, eol: it.hasEOL }));
    const lines = pageLines(raw);
    const t = lines.map((l) => clean(l.s)).join('\n');
    const key = hash(t.replace(/\s+/g, ' ').toLowerCase());
    const dupOf = t.length > 12 && seenText.has(key) ? seenText.get(key) : 0;
    if (!dupOf && t.length > 12) seenText.set(key, i);
    const ws = wordScore(t);
    pages.push({ n: i, t, lines, dupOf, score: ws.s, why: ws.why, maxSize: Math.max(0, ...lines.map((l) => l.size)) });
    page.cleanup();
    if (i % 40 === 0) log(`Words read: page ${i} of ${total}`);
  }
  const uniq = pages.filter((p) => !p.dupOf);
  const dups = pages.length - uniq.length;
  log(`${total} pages${dups ? `, ${dups} repeated` : ''}: choosing the pages that matter`);
  // 2. which pages to look at as pictures: the best by their words, the opening pages, and an even spread
  const want = new Set();
  uniq.slice(0, 3).forEach((p) => want.add(p.n));
  [...uniq].sort((a, b) => b.score - a.score).slice(0, 36).forEach((p) => want.add(p.n));
  const spread = 24;
  for (let k = 0; k < spread; k++) want.add(uniq[Math.floor((k * uniq.length) / spread)].n);
  const fontNames = new Map();
  const cands = [];
  let done = 0;
  for (const n of [...want].sort((a, b) => a - b)) {
    const pg = pages.find((p) => p.n === n);
    try {
      const { canvas, page } = await renderPage(doc, n, 320);
      const lk = looks(canvas);
      for (const it of (await page.getTextContent()).items) {
        if (!it.fontName || fontNames.has(it.fontName)) continue;
        try { const f = page.commonObjs.get(it.fontName); fontNames.set(it.fontName, f && f.name ? f.name : ''); } catch (e) { fontNames.set(it.fontName, ''); }
      }
      const photoPage = lk.busy > 0.35 && pg.t.length < 700;
      // designed brand pages: flat colour, a real message; a photo page is kept for its photographs instead
      const visual = (lk.flat > 0.5 ? 2 : 0) + (lk.cols.length >= 2 ? 1 : 0) - (lk.flat < 0.15 && pg.t.length < 40 ? 2 : 0);
      const thumb = scaled(canvas, 240);
      cands.push({ n, score: pg.score + visual, why: pg.why, photo: photoPage, busy: lk.busy, flat: lk.flat, cols: lk.cols, thumb: thumb.toDataURL('image/jpeg', 0.78) });
      page.cleanup();
    } catch (e) { /* a page that will not draw is skipped */ }
    if (++done % 10 === 0) log(`Looked at ${done} of ${want.size} likely pages`);
  }
  // 3. the picks: brand pages (best first, at least two pages apart when possible) and photo pages
  const brand = [];
  const wordsOf = (n) => new Set(((pages.find((p) => p.n === n) || {}).t || '').toLowerCase().match(/[a-z]{3,}/g) || []);
  const same = (a, b) => { const A = wordsOf(a), B = wordsOf(b); if (A.size < 8 || B.size < 8) return false; let k = 0; A.forEach((w) => { if (B.has(w)) k++; }); return k / Math.min(A.size, B.size) > 0.8; };
  for (const c of [...cands].filter((c) => !c.photo).sort((a, b) => b.score - a.score)) {
    if (brand.length >= 10) break;
    if (brand.some((b) => same(b.n, c.n))) continue;
    if (c.score < 1 && brand.length >= 4) break;
    if (brand.some((b) => Math.abs(b.n - c.n) < 2) && brand.length < 6 && cands.length > 20) continue;
    brand.push(c);
  }
  if (brand.length < 3) cands.filter((c) => !brand.includes(c)).slice(0, 3 - brand.length).forEach((c) => brand.push(c));
  brand.sort((a, b) => a.n - b.n);
  const photos = [...cands].filter((c) => c.photo).sort((a, b) => b.busy - a.busy).slice(0, 8).sort((a, b) => a.n - b.n);
  out.picked = [...brand.map((c) => ({ page: c.n, kind: 'brand', why: c.why.length ? c.why.slice(0, 3).join(', ') : c.flat > 0.5 ? 'designed brand page' : 'key page' })),
    ...photos.map((c) => ({ page: c.n, kind: 'photo', why: 'photography' }))];
  out.cands = cands.map((c) => ({ page: c.n, score: Math.round(c.score * 10) / 10, photo: c.photo, cols: c.cols }));
  out.thumbs = cands.map((c) => ({ page: c.n, url: c.thumb }));
  applyPicks(out, pages, cands);
  // 4. readable copies of the brand pages for the AI, and the photographs inside the photo pages
  out.views = [];
  for (const c of brand) {
    const { canvas, page } = await renderPage(doc, c.n, 900);
    out.views.push({ page: c.n, url: canvas.toDataURL('image/jpeg', 0.7) });
    page.cleanup();
  }
  out._photos = [];
  const seen = [];
  for (const c of photos) {
    try {
      for (const ph of await pagePhotos(doc, c.n, seen, lib)) { if (out._photos.length < 10) out._photos.push({ canvas: ph, page: c.n }); }
    } catch (e) { /* skip */ }
  }
  out.pageText = Object.fromEntries(pages.filter((p) => !p.dupOf).map((p) => [p.n, p.t.slice(0, 1500)]));
  const names = [...fontNames.values()].filter(Boolean).map((f) => f.replace(/^[A-Z]{6}\+/, '').replace(/[-,](Bold|Regular|Light|Medium|SemiBold|Semibold|Black|Book|Italic|BoldItalic|Roman|Heavy|Thin|ExtraBold|ExtraLight)+$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/MT$|PS$|Std$|Pro$/, '').trim());
  const counts = new Map();
  names.forEach((x) => counts.set(x, (counts.get(x) || 0) + 1));
  out.fonts = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, w]) => ({ name, w, where: 'fonts inside the PDF' }));
  log(`Using ${brand.length} brand page${brand.length === 1 ? '' : 's'} (${brand.map((c) => c.n).join(', ')})${photos.length ? ` and ${out._photos.length} photo${out._photos.length === 1 ? '' : 's'} from ${photos.length} photo pages` : ''}`, 'ok');
  out._doc = doc;
  return out;
}

// The text, headings, contacts and colours, from the chosen pages first (called again when the team changes the pages).
export function applyPicks(out, pages, cands) {
  const byN = new Map(pages.map((p) => [p.n, p]));
  const brandN = out.picked.filter((p) => p.kind === 'brand').map((p) => p.page);
  const order = [...brandN, ...pages.filter((p) => !p.dupOf && !brandN.includes(p.n)).map((p) => p.n)];
  out.text = order.map((n) => (byN.get(n) || {}).t || '').filter(Boolean);
  out.big = [];
  for (const n of [pages[0] && pages[0].n, ...brandN].filter(Boolean)) {
    const p = byN.get(n); if (!p) continue;
    p.lines.filter((l) => clean(l.s).length > 1 && clean(l.s).length < 60).forEach((l) => out.big.push({ s: clean(l.s), size: l.size, page: n }));
  }
  out.big.sort((a, b) => b.size - a.size);
  const all = pages.filter((p) => !p.dupOf).map((p) => p.t).join('\n');
  out.emails = [...new Set(all.match(/[\w.+-]+@[\w-]+\.[\w.-]+\w/g) || [])].slice(0, 4);
  out.phones = [...new Set((all.match(/(?:\+|00)?\d[\d\s().-]{7,16}\d/g) || []).map(clean).filter(isPhone))].slice(0, 3);
  out.urls = [...new Set(all.match(/(?:https?:\/\/|www\.)[\w.-]+\.[a-z]{2,}[\w/.-]*/gi) || [])].slice(0, 6);
  out.socials = {};
  out.urls.forEach((u) => socialOf(u, out.socials));
  // colours: the flat designed colour of the brand pages (photographs do not count), weighted by how much of the page they cover
  out.colors = [];
  for (const n of brandN) {
    const c = cands.find((x) => x.n === n || x.page === n);
    (c && c.cols || []).forEach((k) => out.colors.push({ hex: k.hex, weight: k.share * 12, from: `PDF page ${n}` }));
  }
  out.fullText = brandN.map((n) => `[page ${n}]\n${(byN.get(n) || {}).t || ''}`).join('\n\n').slice(0, 14000) + '\n\n' + out.text.slice(brandN.length).join('\n').slice(0, 16000);
  return out;
}

// The team changes the chosen pages (brief step): rebuilds text, colours and the AI's page pictures.
export async function choosePdfPages(doc, ex, brandPages, log = () => {}) {
  const pages = Object.entries(ex.pageText || {}).map(([n, t]) => ({ n: +n, t, lines: t.split('\n').map((s) => ({ s, size: 1 })), dupOf: 0 }));
  ex.picked = [...brandPages.map((n) => ({ page: n, kind: 'brand', why: 'chosen by the team' })), ...ex.picked.filter((p) => p.kind === 'photo')];
  const keepBig = ex.big;
  applyPicks(ex, pages, ex.cands);
  if (!ex.big.length) ex.big = keepBig;
  if (doc) {
    ex.views = [];
    for (const n of brandPages) { const { canvas, page } = await renderPage(doc, n, 900); ex.views.push({ page: n, url: canvas.toDataURL('image/jpeg', 0.7) }); page.cleanup(); log(`Page ${n} ready`); }
  }
  return ex;
}

// ---------- the first brief, by rules (no AI): fills empty fields only ----------
const INDUSTRY = [
  ['Restaurant & café', /restaurant|cafe|café|coffee|dining|menu|cuisine|bistro|grill|eatery/],
  ['Bakery', /bakery|bakes|cakes|pastry|patisserie/], ['Health clinic', /clinic|doctor|medical|patients|dental|dentist|physio|therapy|hospital/],
  ['Beauty & wellness', /salon|spa|beauty|skincare|wellness|aesthetic|massage|cosmetic/], ['Fashion', /fashion|clothing|apparel|couture|wear|boutique|collection|lawn|pret/],
  ['Jewellery', /jewel|jewellery|jewelry|diamond|gold|bridal set/], ['Real estate', /real estate|property|properties|apartments|homes for sale|realty|developer/],
  ['Construction & engineering', /construction|engineering|contractor|builders|infrastructure|civil works/], ['Education', /school|academy|courses|students|learning|university|tuition|training/],
  ['Software & technology', /software|saas|platform|app\b|cloud|developers|ai\b|automation|it services|technology/], ['Legal services', /law firm|lawyers|legal|attorney|advocates|solicitors/],
  ['Finance', /finance|bank|investment|insurance|accounting|tax|loans|fintech/], ['Hospitality & travel', /hotel|resort|travel|tours|holiday|booking|stay/],
  ['Fitness & sport', /gym|fitness|workout|sport|training studio|yoga|pilates/], ['Marketing & creative', /agency|marketing|branding|creative|advertising|design studio|production/],
  ['Retail & e-commerce', /shop now|add to cart|store|retail|free delivery|order online/], ['Manufacturing', /manufactur|factory|industrial|export|textile|machinery/],
  ['Consulting', /consulting|consultancy|advisory|consultants/], ['Logistics', /logistics|shipping|freight|courier|delivery/],
];
export function guessIndustry(text) {
  const t = String(text || '').toLowerCase();
  let best = null, bestN = 0;
  for (const [name, re] of INDUSTRY) { const n = (t.match(new RegExp(re.source, 'g')) || []).length; if (n > bestN) { best = name; bestN = n; } }
  return bestN >= 2 ? best : '';
}
const firstSentence = (s, max = 170) => { const t = clean(s); const m = /^(.{30,}?[.!?])\s/.exec(t + ' '); const x = m ? m[1] : t; return x.length > max ? x.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : x; };

export function rulesFromSite(b, site) {
  const src = (k, s) => { b.sources[k] = s; };
  const set = (k, v, s) => { if (v && (!b[k] || (Array.isArray(b[k]) && !b[k].length))) { b[k] = v; src(k, s); } };
  const titleParts = site.title.split(/\s[|–—:-]\s/).map(clean).filter(Boolean);
  const name = site.ld.name || site.siteName || titleParts.sort((a, c) => a.length - c.length)[0] || '';
  set('name', name.slice(0, 60), 'website');
  const h1 = (site.headings.find((h) => h.tag === 'h1') || {}).text;
  set('tagline', site.ld.slogan || (h1 && h1.length < 80 && h1.toLowerCase() !== (b.name || '').toLowerCase() ? h1 : ''), site.ld.slogan ? 'website (structured data)' : 'website (main heading)');
  set('summary', firstSentence(site.ld.description || site.description), 'website (description)');
  const aboutParas = (site.aboutParas && site.aboutParas.length ? site.aboutParas : site.paragraphs).slice(0, 2);
  set('about', aboutParas.join('\n\n').slice(0, 900), site.aboutParas ? 'website (about page)' : 'website');
  set('industry', guessIndustry(`${site.title} ${site.description} ${site.text}`), 'website (by keywords)');
  const offers = [...new Set(site.headings.filter((h) => h.tag !== 'h1').map((h) => h.text).filter((t) => t.length > 2 && t.length < 40 && !NOT_OFFERS.test(t) && t.split(' ').length <= 5))].slice(0, 6);
  set('offers', offers, 'website (section headings)');
  const c = b.contact;
  if (!c.website) { c.website = site.origin; src('contact.website', 'website'); }
  if (!c.email && site.emails[0]) { c.email = site.emails[0]; src('contact.email', 'website'); }
  if (!c.phone && site.phones[0]) { c.phone = site.phones[0]; src('contact.phone', 'website'); }
  if (!c.address && site.address) { c.address = site.address; src('contact.address', 'website'); }
  if (!c.whatsapp && site.whatsapp) { const m = /(?:wa\.me\/|phone=)(\d+)/.exec(site.whatsapp); if (m) { c.whatsapp = `+${m[1]}`; src('contact.whatsapp', 'website'); } }
  Object.entries(site.socials).forEach(([k, v]) => { if (!b.socials[k]) { b.socials[k] = v; src(`socials.${k}`, 'website'); } });
}
export function rulesFromPDF(b, pdf) {
  const src = (k, s) => { b.sources[k] = s; };
  const set = (k, v, s) => { if (v && (!b[k] || (Array.isArray(b[k]) && !b[k].length))) { b[k] = v; src(k, s); } };
  // letter-spaced labels ("I N T E R N A L") are decoration, not sentences
  const spaced = (t) => { const w = t.split(' '); return w.length >= 5 && w.filter((x) => x.length === 1).length / w.length > 0.6; };
  const heads = pdf.big.filter((x) => /[a-z]/i.test(x.s) && x.s.split(' ').length <= 5 && !spaced(x.s));
  // a heading that shares words with the file name ("FAYSAL BANK X RG BLUE.pdf") beats the biggest campaign title
  const fileWords = new Set(String(pdf.name || '').toLowerCase().replace(/\.pdf$/, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3));
  const inFile = (t) => { const w = t.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 3); return w.length && w.filter((x) => fileWords.has(x)).length / w.length >= 0.5; };
  const big = heads.find((x) => inFile(x.s)) || heads[0];
  // the hidden file title is often left over from a template ("NUZZER PHARMA CC" on a Faysal deck): trust it only when the pages say it too
  const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const titleOk = pdf.title && pdf.title.length < 50 && !/untitled|microsoft|document|\.pdf/i.test(pdf.title) && squash(pdf.fullText).includes(squash(pdf.title));
  set('name', (titleOk ? pdf.title : big && big.s) || '', titleOk ? 'PDF title' : `PDF page ${big ? big.page : 1} (largest words)`);
  set('industry', guessIndustry(pdf.fullText), 'PDF (by keywords)');
  // rebuild paragraphs from wrapped lines: join when a line runs on (no full stop) or the next starts in lower case
  const lines = pdf.fullText.split(/\n/).map(clean).filter((t) => t && !spaced(t));
  const joined = [];
  let para = '';
  lines.forEach((l) => {
    if (para && ((para.length > 40 && /[\p{Ll},;]$/u.test(para)) || /^\p{Ll}/u.test(l))) para += ` ${l}`;
    else { if (para) joined.push(para); para = l; }
  });
  if (para) joined.push(para);
  const paras = joined.filter((t) => t.length > 80);
  set('summary', paras[0] ? firstSentence(paras[0]) : '', 'PDF');
  set('about', paras.slice(0, 2).join('\n\n').slice(0, 900), 'PDF');
  const c = b.contact;
  if (!c.email && pdf.emails[0]) { c.email = pdf.emails[0]; src('contact.email', 'PDF'); }
  if (!c.phone && pdf.phones[0]) { c.phone = pdf.phones[0]; src('contact.phone', 'PDF'); }
  const site = pdf.urls.find((u) => !/instagram|facebook|linkedin|youtube|tiktok|twitter|x\.com/i.test(u));
  if (!c.website && site) { c.website = /^http/.test(site) ? site : `https://${site}`; src('contact.website', 'PDF'); }
  Object.entries(pdf.socials).forEach(([k, v]) => { if (!b.socials[k]) { b.socials[k] = v; src(`socials.${k}`, 'PDF'); } });
}
// The text sent to the AI writer: what we read, trimmed.
export function sourceText(extract) {
  const parts = [];
  if (extract && extract.site) {
    const s = extract.site;
    parts.push(`WEBSITE ${s.url}\nTitle: ${s.title}\nDescription: ${s.description}\nHeadings: ${s.headings.map((h) => h.text).join(' | ')}\n${(s.aboutParas || []).join('\n')}\n${s.paragraphs.join('\n')}`);
  }
  if (extract && extract.pdf) parts.push(`PDF ${extract.pdf.name}\n${extract.pdf.fullText}`);
  return parts.join('\n\n').slice(0, 14000);
}
