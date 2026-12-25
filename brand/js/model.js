// The ladder and the shape of a brand job.
import { uid } from './util.js';

// 21 Dec 2026 (user): the studio makes commercials / DVCs only, at top quality. The ladder is the brief, then the
// commercial. The older steps (logo & stationery, brand design, images, video, campaign) are no longer shown or loaded;
// their code stays in git history.
export const STEPS = [
  { key: 'brief', n: 0, title: 'Brand brief', sub: 'Website or PDF in, one brief out', lead: 'Read the client\'s website or PDF into one brand brief: name, logo, colours, fonts, tone, audience, products. The commercial is built from it.', load: () => import('./intake.js') },
  { key: 'spot', n: 1, title: 'Commercial', sub: 'Idea, shots, film, sound, finish', lead: 'A filmed commercial: three ideas, a director\'s shot list, key frames, filmed with AI in one take (or shot by shot), voice-over and composed music, then the 16:9 master, a 9:16 cutdown and a 6-second bumper.', load: () => import('./spot.js') },
];
export const stepOf = (key) => STEPS.find((s) => s.key === key);
export const STATUS = { todo: 'Not started', review: 'In review', approved: 'Approved' };

export function emptyBrief(name = '') {
  return {
    name, tagline: '', industry: '', summary: '', about: '', audience: '',
    tone: [], values: [], offers: [], competitors: [], location: '',
    contact: { website: '', email: '', phone: '', address: '', whatsapp: '' },
    socials: { instagram: '', facebook: '', linkedin: '', youtube: '', tiktok: '', x: '' },
    colors: [], fonts: { heading: '', body: '', detected: [] },
    logo: { kind: 'none' }, photos: [], claims: [], questions: [],
    sources: {}, device: '',
  };
}

export function newProject(name = '') {
  const now = new Date().toISOString();
  return {
    id: uid('p_'), name: name || 'New brand', created: now, updated: now, version: 1,
    source: {}, extract: null, brief: emptyBrief(name),
    steps: Object.fromEntries(STEPS.map((s) => [s.key, { status: 'todo', notes: [] }])),
    identity: { style: 'classic', person: { name: '', role: '', phone: '', email: '' }, concepts: [] },
    design: { tone: null, photoStyle: null, templates: null, web: null },
    images: { posts: [], banner: { headline: '', sub: '', cta: '', photo: null } },
    video: { items: [], vo: '' },
    spot: { v: 2, length: 30, routes: null, route: null, bible: null, shots: null, end: null, music: null, cuts: {} },
    campaign: { plan: null },
  };
}

// Brief fields the team reviews, in order. 'list' fields are arrays of short words or names.
export const BRIEF_FIELDS = [
  { k: 'name', label: 'Brand name', need: true },
  { k: 'tagline', label: 'Tagline' },
  { k: 'industry', label: 'Industry', need: true },
  { k: 'summary', label: 'One-line description', need: true },
  { k: 'about', label: 'About the brand', area: true },
  { k: 'audience', label: 'Audience', area: true, need: true },
  { k: 'tone', label: 'Tone of voice', list: true, need: true, hint: 'Three to five words, comma separated' },
  { k: 'values', label: 'Values', list: true },
  { k: 'offers', label: 'Products and services', list: true, need: true, hint: 'Comma separated' },
  { k: 'competitors', label: 'Competitors', list: true },
  { k: 'location', label: 'Location' },
];
export const CONTACT_FIELDS = [['website', 'Website', 'url'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel'], ['whatsapp', 'WhatsApp', 'tel'], ['address', 'Address', 'text']];
export const SOCIAL_FIELDS = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['linkedin', 'LinkedIn'], ['youtube', 'YouTube'], ['tiktok', 'TikTok'], ['x', 'X (Twitter)']];

// The short questions for the client: whatever the brief is missing.
export function gapQuestions(b) {
  const q = [];
  const has = (v) => (Array.isArray(v) ? v.length : String(v || '').trim().length);
  if (!b.logo || b.logo.kind === 'none') q.push('Please send your logo files, ideally as a vector file (AI, EPS, SVG or PDF). If you have no logo yet, we will show you six concepts.');
  else if (b.logo.kind === 'image' && !b.logo.vector) q.push('Do you have your logo as a vector file (AI, EPS, SVG or PDF)? We have a picture of it; a vector file prints sharper.');
  if (!b.colors || b.colors.length < 2) q.push('What are your brand colours? Hex or Pantone codes are best.');
  if (!has(b.audience)) q.push('Who are your customers? Age, location and what they need from you.');
  if (!has(b.offers)) q.push('What are your three most important products or services?');
  if (!has(b.tone)) q.push('Which three words should people use to describe your brand?');
  if (!has(b.competitors)) q.push('Who are your two or three main competitors?');
  if (!b.contact || (!b.contact.phone && !b.contact.email)) q.push('Which phone number, email and address should appear on your business cards and letterhead?');
  if (!b.photos || !b.photos.length) q.push('Please send real photos of your products, team or premises. Product pictures only look right when they come from real photos.');
  if (!has(b.tagline)) q.push('Do you have a tagline or slogan you use today?');
  return q.slice(0, 6);
}
