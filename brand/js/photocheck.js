// Brand photos, checked (19 Dec 2026, client: "photos not cropped right", storyboard "pictures not relevant").
//  - vetPhotos: one AI look at the brand's photos (pay as you go, about $0.03 for a PDF's photos). Each gets: keep or not
//    (finished ads, posters, billboards and pictures with words baked in are left out), a few words on what it shows, and
//    where its subject is, so every crop keeps the subject in frame. Without AI nothing changes; crops then centre on
//    the busiest part of the picture (kit.focusOf).
//  - matchPhotos: for a list of scene descriptions, the photo that really fits each one (or none), by the AI's words.
import { assetImage, getSettings } from './store.js';
import { aiText, usingAI } from './providers.js';
import { newCanvas } from './util.js';
import { dropBrandCache } from './kit.js';

const smallURL = (im, side = 512) => {
  const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height, k = Math.min(1, side / Math.max(w, h));
  const c = newCanvas(Math.round(w * k), Math.round(h * k));
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
};
export const canSee = () => getSettings().text === 'payg';   // only pay as you go sends pictures to the AI

// b: the brief. Checks the photos not checked yet (or all with force). log(text, tone) is optional. Returns how many it left out.
export async function vetPhotos(b, { force = false, log = () => {} } = {}) {
  if (!canSee() || !usingAI()) return { checked: 0, dropped: 0, why: 'needs pay as you go' };
  const todo = (b.photos || []).map((ph, i) => ({ ph, i })).filter(({ ph }) => force || !ph.checked);
  if (!todo.length) return { checked: 0, dropped: 0 };
  let dropped = 0, checked = 0;
  for (let k = 0; k < todo.length; k += 10) {
    const part = todo.slice(k, k + 10);
    const ims = await Promise.all(part.map(({ ph }) => assetImage(ph.asset)));
    const list = part.map((x, j) => ({ ...x, im: ims[j] })).filter((x) => x.im);
    if (!list.length) continue;
    log(`Checking ${list.length} photo${list.length > 1 ? 's' : ''} with AI…`);
    const r = await aiText({
      system: 'You are a senior art director choosing photos for a brand\'s social posts, banners and films. Be strict.',
      prompt: `BRAND: ${b.name || ''} (${b.industry || ''}). ${b.summary || ''}\n${list.length} pictures are attached, in order (1 to ${list.length}).\nFor each, return JSON {"photos": [{"n": 1, "keep": true|false, "why": "short reason", "about": "what it shows in under 12 words", "words": true|false, "focus": {"x": 0..1, "y": 0..1}}]}.\nkeep is false for: finished ads, posters, billboards, product cards or screenshots (anything with words, prices or logos baked in), flat graphics, textures, blurry or tiny pictures, and pictures that do not suit this brand. keep is true for clean real photos (people, places, products, moods) a designer could put words and a logo on; a polished product picture with no words in it is fine. Do not leave a clean photo out only because it is generic or a landscape: the brand needs several photos to choose from.\nwords: true if the picture has readable words in it.\nfocus: the centre of the main subject (a face, hands, the product), x from the left and y from the top, 0 to 1.`,
      json: true, task: 'Check brand photos', images: list.map((x) => smallURL(x.im)), maxTokens: 1500,
    });
    const out = (r && Array.isArray(r.photos)) ? r.photos : [];
    list.forEach((x, j) => {
      const a = out.find((o) => Number(o.n) === j + 1) || out[j];
      if (!a) return;
      const f = a.focus && Number.isFinite(+a.focus.x) && Number.isFinite(+a.focus.y) ? { x: Math.min(1, Math.max(0, +a.focus.x)), y: Math.min(1, Math.max(0, +a.focus.y)) } : null;
      Object.assign(x.ph, { checked: true, about: String(a.about || '').slice(0, 120), focus: f || x.ph.focus || null, aiWhy: String(a.why || '').slice(0, 120) });
      if (a.keep === false || a.words === true) { if (x.ph.use !== false) dropped++; x.ph.use = false; x.ph.left = 'AI: ' + (a.why || (a.words ? 'has words in it' : 'not a clean photo')); }
      checked++;
    });
  }
  dropBrandCache();
  if (checked) log(`${checked} photo${checked > 1 ? 's' : ''} checked: ${dropped ? `${dropped} left out (ads or pictures with words; tick them again to use them)` : 'all usable'}`, 'ok');
  return { checked, dropped };
}

// scenes: [{ text }]. photos: B.photos (images with _about). Returns, for each scene, the index of a photo that fits or -1.
// Each photo is used at most once. Without AI: -1 everywhere (the caller makes or sketches a picture instead).
export async function matchPhotos(scenes, photos, brandName = '') {
  const withAbout = photos.map((im, i) => ({ i, about: im._about })).filter((x) => x.about);
  if (!scenes.length || !withAbout.length || !usingAI()) return scenes.map(() => -1);
  try {
    const r = await aiText({
      system: 'You match storyboard frames to photos. Only match when the photo truly shows the scene (same kind of place, people and action). A mood match is not enough.',
      prompt: `BRAND: ${brandName}\nFRAMES:\n${scenes.map((s, k) => `${k + 1}. ${s.text}`).join('\n')}\nPHOTOS:\n${withAbout.map((p) => `P${p.i}: ${p.about}`).join('\n')}\nReturn JSON {"match": [{"frame": 1, "photo": "P3" or null}]}. Use each photo at most once.`,
      json: true, task: 'Match storyboard pictures', purpose: 'volume', maxTokens: 800,
    });
    const used = new Set();
    return scenes.map((_, k) => {
      const m = (r && r.match || []).find((x) => Number(x.frame) === k + 1);
      const n = m && m.photo ? Number(String(m.photo).replace(/\D/g, '')) : NaN;
      if (!Number.isFinite(n) || used.has(n) || !photos[n]) return -1;
      used.add(n); return n;
    });
  } catch (e) { return scenes.map(() => -1); }
}
