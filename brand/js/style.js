// The brand's "Look & feel" rules (user 13 Dec 2026: "instead of pre-defined template make them dynamic according to
// brief/website/pdf guidelines"). One set of rules per brand, stored in brief.style, read from the brand's own guidelines:
// the website's styles (corner rounding, capitals, spacing), a brand PDF (its words and, on pay as you go, its pages as
// pictures) and the brief. Every post, story, banner, video frame, brand-book page, slide, website and logo concept is
// drawn from these rules instead of from a fixed template. Each rule says where it came from; the team can change any.
// Without AI the rules are a first guess from the website's styles and the kind of business.
import { aiText, usingAI, NoAI } from './providers.js';
import { personality } from './kit.js';
import { validDesigns, composeDesigns, DESIGN_SCHEMA } from './designs.js';

// Every rule, its choices (value, label) and what it means. The editor in the brief step is built from this list.
export const STYLE_FIELDS = [
  { k: 'corners', label: 'Corners', opts: [['square', 'Square'], ['soft', 'Slightly rounded'], ['round', 'Rounded'], ['pill', 'Fully round']] },
  { k: 'headCase', label: 'Headline letters', opts: [['asis', 'As written'], ['upper', 'ALL CAPITALS'], ['title', 'Title Case'], ['lower', 'all lower case']] },
  { k: 'headWeight', label: 'Headline weight', opts: [['regular', 'Regular'], ['medium', 'Medium'], ['bold', 'Bold'], ['black', 'Extra bold']] },
  { k: 'tracking', label: 'Letter spacing', opts: [['tight', 'Tight'], ['normal', 'Normal'], ['wide', 'Wide']] },
  { k: 'align', label: 'Text alignment', opts: [['left', 'Left'], ['center', 'Centred']] },
  { k: 'logoPos', label: 'Logo position', opts: [['tl', 'Top left'], ['tr', 'Top right'], ['tc', 'Top centre'], ['bl', 'Bottom left'], ['br', 'Bottom right'], ['bc', 'Bottom centre']] },
  { k: 'margins', label: 'Space around the edges', opts: [['tight', 'Tight'], ['normal', 'Normal'], ['generous', 'Generous']] },
  { k: 'photoShape', label: 'Photo shape', opts: [['full', 'Edge to edge'], ['framed', 'Framed'], ['rounded', 'Rounded card'], ['circle', 'Circle'], ['arch', 'Arch']] },
  { k: 'photoTreat', label: 'Photo colour', opts: [['natural', 'Natural'], ['tinted', 'Brand tint'], ['duotone', 'Duotone'], ['mono', 'Black and white']] },
  { k: 'overlay', label: 'Words on photos', opts: [['gradient', 'Soft shade'], ['panel', 'Colour panel'], ['band', 'Colour band'], ['none', 'Straight on the photo']] },
  { k: 'surface', label: 'Main background', opts: [['brand', 'Brand colour'], ['light', 'Light'], ['dark', 'Dark'], ['mixed', 'A mix']] },
  { k: 'motif', label: 'Graphic pattern', opts: [['none', 'None'], ['arcs', 'Arcs'], ['dots', 'Dots'], ['bands', 'Stripes'], ['blocks', 'Blocks'], ['waves', 'Waves'], ['rings', 'Rings'], ['lines', 'Fine lines'], ['grid', 'Grid'], ['diagonal', 'Diagonal cut'], ['corners', 'Corner marks']] },
  { k: 'motifAmount', label: 'Pattern strength', opts: [['subtle', 'Subtle'], ['bold', 'Bold']] },
  { k: 'accent', label: 'Accent mark', opts: [['none', 'None'], ['bar', 'Short bar above'], ['underline', 'Line under the headline'], ['tag', 'Small label']] },
  { k: 'button', label: 'Buttons', opts: [['pill', 'Round pill'], ['rounded', 'Rounded box'], ['square', 'Square box'], ['underline', 'Underlined words'], ['arrow', 'Words with an arrow']] },
  { k: 'density', label: 'Words per design', opts: [['minimal', 'Headline only'], ['balanced', 'Headline and a line'], ['rich', 'Headline, line and button']] },
];
// arrangements a design can use (posts.js draws them); the rules can rule some out
export const ARRANGEMENTS = [
  ['photo', 'Photo with headline'], ['split', 'Photo and panel'], ['band', 'Photo over a colour band'], ['inset', 'Photo card on colour'],
  ['type', 'Bold type'], ['statement', 'Statement'], ['product', 'Product spotlight'], ['frame', 'Framed photo'], ['announce', 'Announcement'],
];
const KEYS = STYLE_FIELDS.map((f) => f.k);
const valid = (k, v) => { const f = STYLE_FIELDS.find((x) => x.k === k); return !!f && f.opts.some(([o]) => o === v); };

// A first guess by the kind of business, used for any rule the guidelines do not settle.
const BY_PERSONALITY = {
  luxury: { corners: 'square', headCase: 'upper', headWeight: 'medium', tracking: 'wide', align: 'center', logoPos: 'tc', margins: 'generous', photoShape: 'framed', photoTreat: 'natural', overlay: 'gradient', surface: 'dark', motif: 'rings', motifAmount: 'subtle', accent: 'none', button: 'underline', density: 'minimal' },
  modern: { corners: 'soft', headCase: 'asis', headWeight: 'bold', tracking: 'tight', align: 'left', logoPos: 'tl', margins: 'normal', photoShape: 'rounded', photoTreat: 'natural', overlay: 'panel', surface: 'light', motif: 'blocks', motifAmount: 'subtle', accent: 'bar', button: 'rounded', density: 'balanced' },
  friendly: { corners: 'round', headCase: 'asis', headWeight: 'black', tracking: 'normal', align: 'center', logoPos: 'tc', margins: 'normal', photoShape: 'circle', photoTreat: 'natural', overlay: 'band', surface: 'brand', motif: 'dots', motifAmount: 'bold', accent: 'tag', button: 'pill', density: 'rich' },
  classic: { corners: 'square', headCase: 'title', headWeight: 'bold', tracking: 'normal', align: 'left', logoPos: 'tl', margins: 'generous', photoShape: 'framed', photoTreat: 'natural', overlay: 'band', surface: 'light', motif: 'bands', motifAmount: 'subtle', accent: 'bar', button: 'square', density: 'balanced' },
  bold: { corners: 'square', headCase: 'upper', headWeight: 'black', tracking: 'tight', align: 'left', logoPos: 'tl', margins: 'tight', photoShape: 'full', photoTreat: 'natural', overlay: 'gradient', surface: 'dark', motif: 'diagonal', motifAmount: 'bold', accent: 'bar', button: 'square', density: 'rich' },
  clean: { corners: 'round', headCase: 'asis', headWeight: 'medium', tracking: 'normal', align: 'left', logoPos: 'tl', margins: 'generous', photoShape: 'rounded', photoTreat: 'natural', overlay: 'panel', surface: 'light', motif: 'arcs', motifAmount: 'subtle', accent: 'none', button: 'pill', density: 'balanced' },
  editorial: { corners: 'square', headCase: 'asis', headWeight: 'bold', tracking: 'tight', align: 'left', logoPos: 'tl', margins: 'normal', photoShape: 'full', photoTreat: 'mono', overlay: 'gradient', surface: 'light', motif: 'lines', motifAmount: 'subtle', accent: 'underline', button: 'underline', density: 'balanced' },
  warm: { corners: 'soft', headCase: 'asis', headWeight: 'bold', tracking: 'normal', align: 'left', logoPos: 'tl', margins: 'normal', photoShape: 'rounded', photoTreat: 'natural', overlay: 'gradient', surface: 'brand', motif: 'waves', motifAmount: 'subtle', accent: 'bar', button: 'rounded', density: 'balanced' },
};

// What the website's own styles say (readers.js lookFacts), as rules.
export function fromLook(look) {
  if (!look) return {};
  const r = {};
  const rad = look.btnRadius ?? look.cardRadius;
  if (rad != null) r.corners = rad >= 40 ? 'pill' : rad >= 10 ? 'round' : rad >= 3 ? 'soft' : 'square';
  if (look.btnRadius != null) r.button = look.btnRadius >= 40 ? 'pill' : look.btnRadius >= 3 ? 'rounded' : 'square';
  if (look.upperHeads >= 0.5) r.headCase = 'upper';
  if (look.headTracking != null) r.tracking = look.headTracking >= 0.05 ? 'wide' : look.headTracking <= -0.01 ? 'tight' : 'normal';
  if (look.headWeight != null) r.headWeight = look.headWeight >= 800 ? 'black' : look.headWeight >= 650 ? 'bold' : look.headWeight >= 500 ? 'medium' : 'regular';
  if (look.centered != null) r.align = look.centered >= 0.6 ? 'center' : 'left';
  return r;
}

// The full rules for a brief: the saved rules, then the website's styles, then the guess for the kind of business.
export function styleOf(brief) {
  const b = brief || {}, saved = b.style || {};
  const base = BY_PERSONALITY[personality(b)] || BY_PERSONALITY.warm;
  const out = { ...base, ...fromLook(b.look), rules: [], mood: [], layouts: ARRANGEMENTS.map((a) => a[0]) };
  for (const k of KEYS) if (valid(k, saved[k])) out[k] = saved[k];
  if (Array.isArray(saved.rules)) out.rules = saved.rules.filter((x) => x && x.text);
  if (Array.isArray(saved.mood)) out.mood = saved.mood.slice(0, 6);
  if (Array.isArray(saved.layouts)) { const ok = saved.layouts.filter((l) => ARRANGEMENTS.some((a) => a[0] === l)); if (ok.length >= 2) out.layouts = ok; }
  // hard rules from the guidelines, enforced by the drawing code (designs.js)
  const c = saved.constraints || {};
  out.constraints = { textOnPhoto: c.textOnPhoto !== false && out.overlay !== 'panel', patterns: c.patterns !== false, avoid: Array.isArray(c.avoid) ? c.avoid.filter((x) => typeof x === 'string') : [] };
  if (c.textOnPhoto === false) out.overlay = out.overlay === 'none' || out.overlay === 'gradient' ? 'panel' : out.overlay;
  if (!out.constraints.patterns) out.motif = 'none';
  // the brand's own layouts: written by the AI from the guidelines, or composed from these rules (never a shared template)
  out.designs = validDesigns(saved.designs, out.constraints) || composeDesigns(out, out.constraints, `${b.name || ''}|${b.industry || ''}`);
  out.designsBy = validDesigns(saved.designs, out.constraints) ? 'guidelines' : 'rules';
  out.layouts = out.designs.map((d) => d.id);
  out.themes = out.surface === 'light' ? ['light', 'brand', 'dark'] : out.surface === 'dark' ? ['dark', 'brand', 'light'] : out.surface === 'brand' ? ['brand', 'light', 'dark'] : ['brand', 'light', 'dark'];
  return out;
}

// ---- helpers the drawing code uses ----
export const radiusOf = (S, size) => ({ square: 0, soft: size * 0.12, round: size * 0.3, pill: size * 0.5 }[S.corners] ?? size * 0.12);
export const marginOf = (S) => ({ tight: 0.055, normal: 0.075, generous: 0.1 }[S.margins] || 0.075);
export const weightOf = (S) => ({ regular: 400, medium: 600, bold: 700, black: 800 }[S.headWeight] || 700);
export const trackOf = (S) => ({ tight: -0.02, normal: 0, wide: 0.1 }[S.tracking] ?? 0);
export function caseOf(S, s) {
  const t = String(s || '');
  if (S.headCase === 'upper') return t.toUpperCase();
  if (S.headCase === 'lower') return t.toLowerCase();
  if (S.headCase === 'title') return t.replace(/\w\S*/g, (w, i) => (i && /^(a|an|and|the|of|for|to|in|on|at|by|or|with)$/i.test(w) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1)));
  return t;
}
// a short description of the rules for AI prompts (copy, layouts, slides, the website)
export function styleBrief(S) {
  const lab = (k) => { const f = STYLE_FIELDS.find((x) => x.k === k); const o = f && f.opts.find(([v]) => v === S[k]); return o ? o[1] : S[k]; };
  return [...STYLE_FIELDS.map((f) => `${f.label}: ${lab(f.k)}`), S.mood.length ? `Mood: ${S.mood.join(', ')}` : '', S.rules.length ? `Brand rules: ${S.rules.map((r) => r.text).join('; ')}` : ''].filter(Boolean).join('\n');
}

// ---- reading the rules from the guidelines (AI) ----
// p.extract: { site: { look, ... }, pdf: { fullText, views } }. Returns the rules it set; the caller saves the project.
export async function readStyle(p) {
  const b = p.brief, ex = p.extract || {};
  b.look = (ex.site && ex.site.look) || b.look || null;
  b.styleSrc = b.styleSrc || {};
  const fromSite = fromLook(b.look);
  for (const [k, v] of Object.entries(fromSite)) if (!typedByTeam(b, k)) { set(b, k, v); b.styleSrc[k] = 'website styles'; }
  if (!usingAI()) return { by: 'rules', set: Object.keys(fromSite) };
  const pdfText = ex.pdf ? String(ex.pdf.fullText || '').slice(0, 14000) : '';
  // the pages the PDF reader chose (readers.js): the brand pages, not simply the first pages
  const views = ex.pdf && Array.isArray(ex.pdf.views) ? ex.pdf.views.map((v) => v.url).slice(0, 10) : [];
  const site = ex.site ? `WEBSITE ${ex.site.url}: headings ${(ex.site.headings || []).slice(0, 12).map((h) => h.text).join(' | ')}. Visual habits measured from its styles: ${JSON.stringify(b.look || {})}` : '';
  const choices = STYLE_FIELDS.map((f) => `- ${f.k}: one of ${f.opts.map((o) => o[0]).join(' | ')}  (${f.label})`).join('\n');
  let j;
  try {
    j = await aiText({
      json: true, task: 'Look and feel rules', images: views,
      system: 'You are the design director at a creative studio. You turn a brand\'s own guidelines into precise layout rules for its social posts, ads, videos, brand book and website. Follow what the guidelines show or say; where they are silent, choose what suits the brand and say so. Never invent rules the guidelines contradict.',
      prompt: `BRAND: ${JSON.stringify({ name: b.name, industry: b.industry, summary: b.summary, tone: b.tone, values: b.values, audience: b.audience, colors: b.colors, fonts: b.fonts })}\n${site}\n${pdfText ? `BRAND PDF (${ex.pdf && ex.pdf.pages ? `${ex.pdf.pages} pages; ` : ''}the text of its most important pages first; ${views.length ? `${views.length} of its brand pages are attached as pictures` : 'no pictures'}):\n${pdfText}` : 'No brand PDF.'}\n\nReturn JSON:\n{"rules": {${STYLE_FIELDS.map((f) => `"${f.k}": "..."`).join(', ')}},\n "source": {each rule key: "pdf" | "website" | "suggested"},\n "layouts": the arrangements that suit this brand, at least 4, from ${ARRANGEMENTS.map((a) => a[0]).join(', ')},\n "mood": 3 to 5 words for the look,\n "dos_donts": up to 8 short rules from the guidelines (for example "Logo always on white or brand blue", "Never stretch the logo", "Leave clear space the height of the logo mark"), each {"text": "...", "source": "pdf" | "website" | "suggested"},\n "fonts": {"heading": font family the guidelines name or "", "body": "" },\n "colors": {"primary": "#hex", "secondary": "#hex", "accent": "#hex", "ink": "#hex", "paper": "#hex"} as the guidelines use them (the brand's own colours, not a partner agency's or a photo's; "" where unsure),\n ${DESIGN_SCHEMA},\n "why": one sentence on the overall look}\nChoices:\n${choices}`,
    });
  } catch (e) { if (e instanceof NoAI || e.noAI) return { by: 'rules' }; throw e; }
  const src = j.source || {};
  const word = new Proxy({}, { get: (_, v) => (/pdf|guideline/i.test(v) ? 'brand PDF' : /web|site/i.test(v) ? 'website' : 'AI suggestion') });
  const setKeys = [];
  for (const k of KEYS) {
    const v = j.rules && j.rules[k];
    if (!valid(k, v) || typedByTeam(b, k)) continue;
    set(b, k, v); b.styleSrc[k] = word[String(src[k] || '')]; setKeys.push(k);
  }
  b.style = b.style || {};
  if (Array.isArray(j.layouts)) { const ok = j.layouts.filter((l) => ARRANGEMENTS.some((a) => a[0] === l)); if (ok.length >= 2) b.style.layouts = ok; }
  if (Array.isArray(j.mood)) b.style.mood = j.mood.map(String).slice(0, 5);
  if (Array.isArray(j.dos_donts)) b.style.rules = j.dos_donts.map((r) => (typeof r === 'string' ? { text: r, source: 'suggested' } : r)).filter((r) => r && r.text).slice(0, 8).map((r) => ({ text: String(r.text).slice(0, 140), src: word[String(r.source || '')] }));
  if (j.why) b.style.why = String(j.why).slice(0, 240);
  // hard rules and the brand's own layouts
  if (j.constraints && typeof j.constraints === 'object') b.style.constraints = { textOnPhoto: j.constraints.textOnPhoto !== false, patterns: j.constraints.patterns !== false, avoid: Array.isArray(j.constraints.avoid) ? j.constraints.avoid.map(String).slice(0, 4) : [] };
  const ok = validDesigns(j.designs, styleOf(b).constraints);
  if (ok && !typedByTeam(b, 'designs')) { b.style.designs = ok; b.styleSrc.designs = 'brand PDF'; setKeys.push('designs'); }
  else if (!typedByTeam(b, 'designs')) { delete b.style.designs; b.styleSrc.designs = 'composed from the rules'; }
  return { by: 'ai', set: setKeys, fonts: j.fonts || {}, colors: j.colors || null };
}
const typedByTeam = (b, k) => (b.styleSrc || {})[k] === 'typed by team';
function set(b, k, v) { b.style = b.style || {}; b.style[k] = v; }
export function setRule(b, k, v) { if (!valid(k, v)) return false; set(b, k, v); b.styleSrc = b.styleSrc || {}; b.styleSrc[k] = 'typed by team'; return true; }
