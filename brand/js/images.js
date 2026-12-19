// Step 3 · Images: a set of social posts and one ad campaign in every standard banner size.
// Pictures: client photos, free stock or an optional AI picture. The logo and the words are always drawn by us.
import { $, html, raw, esc, ICON, toast, download, textBlob, slug, newCanvas, uid, openDialog } from './util.js';
import { putAsset, assetURL } from './store.js';
import { brandContext, dropBrandCache } from './kit.js';
import { zipBlob, pngOf, jpgOf } from './exporter.js';
import { aiText, aiImage, aiImagesOn, usingAI, toolName, isHandoff } from './providers.js';
import { drawPost, postPhoto, postIdeas, LAYOUTS, THEMES, SIZES, needsPhoto, layoutList } from './posts.js';
import { styleOf } from './style.js';
import { stockDialog } from './pickers.js';

export async function render(view, ctx) {
  if (ctx.tab === 'banners') return bannersTab(view, ctx);
  return postsTab(view, ctx);
}
function busy(btn, on, label) {
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spin"></span> ${label || 'Working…'}`; }
  else { btn.disabled = false; btn.innerHTML = btn.dataset.label || label || btn.innerHTML; }
}

// Choose the picture for a post or banner. Resolves true when something changed.
export async function choosePicture(ctx, B, spec, hint = '') {
  const p = ctx.p;
  const urls = await Promise.all(B.photos.map((ph) => assetURL(ph._asset)));
  const ai = aiImagesOn();
  let choice = null, aiPrompt = '';
  const res = await openDialog({
    title: 'Picture', wide: true,
    body: html`<p class="muted small">The brand's own photos first. Free stock photos and ${ai ? 'AI pictures' : 'AI pictures (turn them on in Tools & keys)'} are extra options. The logo and words are never put into the picture: we add them on top.</p>
      ${B.photos.length ? html`<div class="photo-grid" id="cp">${B.photos.map((ph, i) => html`<button type="button" class="photo" data-i="${i}" aria-pressed="${spec.photo === ph._asset && !spec.bg}"><img alt="Brand photo ${i + 1}" src="${urls[i]}"><span class="badge">${raw(ICON.check)}</span></button>`)}</div>` : html`<div class="empty">No brand photos yet. Add some in the brief, or use the options below.</div>`}
      <div class="row" style="margin-top:8px">
        <button class="btn" type="button" data-pick="stock">${raw(ICON.search)} Free stock photo</button>
        <button class="btn" type="button" data-pick="ai"${ai ? '' : raw(' disabled')}>${raw(ICON.spark)} ${isHandoff('image') ? 'Make one in your image tool' : 'Make a picture with AI'}</button>
        <button class="btn ghost" type="button" data-pick="none">No picture</button>
      </div>
      <div id="aiBox" hidden class="stack" style="margin-top:8px"><label class="field"><span>Describe the picture (no words or logos: they are added later)</span><textarea id="aiPrompt" rows="3"></textarea></label></div>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'Use', value: 'ok', primary: true }],
    onOpen(d) {
      const grid = d.querySelector('#cp'), ta = d.querySelector('#aiPrompt');
      ta.oninput = () => { aiPrompt = ta.value; };
      if (grid) grid.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; choice = { photo: +b.dataset.i }; grid.querySelectorAll('.photo').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); };
      d.querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => {
        const k = b.dataset.pick;
        if (k === 'ai') { d.querySelector('#aiBox').hidden = false; ta.value = ta.value || `${hint || spec.headline || ''}. ${B.brief.industry || ''}, ${B.brief.name}. Natural light, real-life photo, calm space for a headline.`.trim(); aiPrompt = ta.value; ta.focus(); choice = { ai: true }; }
        else { choice = { [k]: true }; d.querySelector('form').requestSubmit(d.querySelector('.dlg-f .btn.primary')); }
      }; });
    },
  });
  if (res !== 'ok' || !choice) return false;
  if (choice.none) { spec.photo = null; spec.bg = null; spec.noPhoto = true; return true; }
  if (choice.photo != null) { spec.photo = B.photos[choice.photo]._asset; spec.bg = null; spec.noPhoto = false; return true; }
  if (choice.stock) {
    const got = await stockDialog(`${B.brief.industry || ''} ${hint || ''}`.trim(), { multiple: false });
    if (!got || !got.length) return false;
    const g = got[0];
    const id = await putAsset(p.id, g.blob, { kind: 'photo', credit: g.credit });
    p.brief.photos.push({ asset: id, from: 'stock (Openverse)', credit: g.credit, use: true });
    dropBrandCache();
    spec.photo = id; spec.bg = null; spec.noPhoto = false;
    return true;
  }
  if (choice.ai) {
    if (!isHandoff('image')) toast('Making the picture: this can take up to a minute…');
    const prompt = `${String(aiPrompt || hint).trim().replace(/[.\s]+$/, '')}. Photographic, no text, no letters, no words, no logos, no watermark.`;
    let blob;
    try { blob = await aiImage(prompt, 1024, 1024, hint ? `Picture for "${String(hint).slice(0, 40)}"` : 'Picture'); }
    catch (e) { if (e.cancelled) { toast(e.message); return false; } throw e; }
    spec.bg = await putAsset(p.id, blob, { kind: 'ai-picture', name: 'ai-picture.jpg' });
    spec.bgPrompt = aiPrompt; spec.noPhoto = false;
    return true;
  }
  return false;
}
const photoFor = async (B, spec, i) => (spec.noPhoto ? null : postPhoto(B, spec, i));

// A picture for every post that shows one (user 19 Dec 2026: posts came out as words only).
// The brand's own photos first (website, PDF, uploads), each used once before any repeats; then, when AI pictures are on,
// one AI picture per remaining post in the brand's photo style. The logo and words are still drawn by us on top.
export function picturePrompt(B, x) {
  const S = B.S || styleOf(B.brief), b = B.brief;
  const look = S.rules.filter((r) => /photo|image|pictur|light|colour|color/i.test(r.text)).map((r) => r.text).slice(0, 3).join(' ');
  return [`${x.headline}${x.sub ? `: ${x.sub}` : ''}.`, `A scene for ${b.name}${b.industry ? `, ${b.industry}` : ''}${b.location ? `, in ${b.location}` : ''}${b.audience ? `, for ${String(b.audience).slice(0, 120)}` : ''}.`,
    look || 'Real-life photograph, natural light, true colour.', S.mood.length ? `Mood: ${S.mood.join(', ')}.` : '',
    S.photoTreat === 'mono' ? 'Black and white.' : '', 'Leave calm space for a headline. Photographic, no text, no letters, no words, no logos, no watermark.'].filter(Boolean).join(' ');
}
export async function fillPictures(ctx, B, list, { ai = false, onStep } = {}) {
  const p = ctx.p;
  const want = list.filter((x) => needsPhoto(x.layout, B) && !x.noPhoto && !x.photo && !x.bg);
  let used = 0, made = 0;
  const taken = new Set(list.map((x) => x.photo).filter(Boolean));
  const free = B.photos.filter((ph) => !taken.has(ph._asset));
  want.forEach((x, k) => {
    if (k < free.length) { x.photo = free[k]._asset; used++; }
    else if (!ai && B.photos.length) { x.photo = B.photos[k % B.photos.length]._asset; used++; }
  });
  if (ai) {
    const rest = want.filter((x) => !x.photo);
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k];
      onStep && onStep(k, rest.length);
      try {
        const blob = await aiImage(picturePrompt(B, x), 1024, 1024, `Picture for "${String(x.headline).slice(0, 40)}"`);
        x.bg = await putAsset(p.id, blob, { kind: 'ai-picture', name: `post-picture-${k + 1}.jpg` });
        x.bgPrompt = picturePrompt(B, x); made++;
      } catch (e) { if (e.cancelled) break; console.warn(e); if (!made) throw e; }
    }
  }
  return { used, made, missing: want.filter((x) => !x.photo && !x.bg).length };
}

// =====================================================================================================
// Social posts
// =====================================================================================================
async function postsTab(view, ctx) {
  const p = ctx.p, I = p.images;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Getting the posts ready…</p>';
  const B = await brandContext(p);
  I.size = I.size || 'square';
  if (!I.posts.length) {
    const { posts, by } = await postIdeas(B, 9);
    I.posts = posts.map((x) => ({ id: uid('po_'), ...x }));
    I.by = by;
    I.autoPics = true;
    ctx.touch();
  }
  if (I.autoPics) {
    // the first time: pictures for every post that shows one (AI pictures only on pay as you go or a key, never a hand-off queue)
    delete I.autoPics;
    const ai = aiImagesOn() && !isHandoff('image');
    const n = I.posts.filter((x) => needsPhoto(x.layout, B) && !x.noPhoto && !x.photo && !x.bg).length - B.photos.length;
    view.innerHTML = `<p class="muted"><span class="spin"></span> Choosing pictures for the posts${ai && n > 0 ? `: making ${n} picture${n > 1 ? 's' : ''} in the brand's photo style (about a minute)` : ''}…</p>`;
    try { await fillPictures(ctx, B, I.posts, { ai, onStep: (k, t) => { const el = view.querySelector('p'); if (el) el.innerHTML = `<span class="spin"></span> Making picture ${k + 1} of ${t}…`; } }); } catch (e) { toast(`Pictures: ${e.message}`, 'bad'); }
    ctx.touch();
  }
  const sz = SIZES[I.size];
  const missingPics = I.posts.filter((x) => needsPhoto(x.layout, B) && !x.noPhoto && !x.photo && !x.bg && !B.photos.length).length;
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="row-between">
          <div><h2 class="h2">${I.posts.length} social posts</h2><p class="muted small">Words ${I.by === 'ai' ? `by ${toolName('text')}: check every line` : I.by === 'team' ? 'edited by the team' : 'built from the brief'}. Pictures: ${aiImagesOn() ? `brand photos, stock, or ${toolName('image')}` : 'brand photos and free stock'}.</p></div>
          <div class="row">
            <div class="seg" role="group" aria-label="Post size">${Object.entries(SIZES).map(([k, s]) => html`<button type="button" data-size="${k}" aria-pressed="${I.size === k}">${s.label.split(' ')[0]}</button>`)}</div>
            <button class="btn" type="button" data-act="pics"${aiImagesOn() || B.photos.length ? '' : raw(' disabled title="Add brand photos in the brief, or turn on AI pictures in Tools &amp; keys"')}>${raw(ICON.spark)} Pictures for all posts</button>
            <button class="btn" type="button" data-act="more">${raw(ICON.refresh)} Write new posts</button>
            <button class="btn primary" type="button" data-act="zip">${raw(ICON.down)} Download all</button>
          </div>
        </div>
      </section>
      ${missingPics ? html`<div class="notice"><span>${missingPics} post${missingPics > 1 ? 's have' : ' has'} no picture yet and ${missingPics > 1 ? 'are' : 'is'} shown in a words-only layout. Press <b>Pictures for all posts</b>, add brand photos in the brief, or pick one per post.</span></div>` : ''}
      <div class="grid" style="--min:280px" id="posts">${I.posts.map((x, i) => html`
        <article class="tile" data-id="${x.id}">
          <div class="thumb plain" data-prev="${x.id}" style="min-height:240px;padding:0;overflow:hidden"></div>
          <div class="stack" style="gap:8px;padding:12px 4px 0">
            <div class="row" style="gap:8px">
              <label class="sr" for="lay_${x.id}">Layout</label><select id="lay_${x.id}" data-k="layout" style="flex:1;min-width:0">${layoutList(B).map(([k, l]) => html`<option value="${k}"${x.layout === k ? raw(' selected') : ''}>${l}</option>`)}</select>
              <label class="sr" for="th_${x.id}">Colour</label><select id="th_${x.id}" data-k="theme" style="width:120px">${THEMES.map(([k, l]) => html`<option value="${k}"${x.theme === k ? raw(' selected') : ''}>${l}</option>`)}</select>
            </div>
            <p class="small muted" style="margin:0">${x.caption || ''}</p>
            <div class="row" style="gap:8px">
              <button class="btn sm" type="button" data-act="edit">Edit</button>
              <button class="btn sm" type="button" data-act="pic">Picture</button>
              ${usingAI() ? html`<button class="btn sm ghost" type="button" data-act="again" title="Write this post again">${raw(ICON.refresh)}</button>` : ''}
              <button class="btn sm ghost" type="button" data-act="png" aria-label="Download post ${i + 1}">${raw(ICON.down)}</button>
              <button class="btn sm ghost" type="button" data-act="del" aria-label="Remove post ${i + 1}">${raw(ICON.trash)}</button>
            </div>
          </div>
        </article>`)}
        <button type="button" class="drop" data-act="add" style="min-height:240px">${raw(ICON.plus)}<span>Add a post</span></button>
      </div>
    </div>`);
  const drawOne = async (x, i) => {
    const box = view.querySelector(`[data-prev="${x.id}"]`);
    if (!box) return;
    const s = Math.min(1, 560 / sz.W);
    const c = newCanvas(sz.W * s, sz.H * s), cx = c.getContext('2d');
    cx.scale(s, s);
    drawPost(cx, B, x, sz.W, sz.H, { photo: await photoFor(B, x, i) });
    c.style.width = '100%'; c.style.height = 'auto'; c.style.display = 'block';
    box.innerHTML = ''; box.append(c);
    if (needsPhoto(x.layout, B) && !(await photoFor(B, x, i))) { const n = document.createElement('p'); n.className = 'tiny muted'; n.style.padding = '4px 8px'; n.textContent = 'No picture: shown as bold type'; box.append(n); }
  };
  I.posts.forEach((x, i) => drawOne(x, i));
  const find = (el) => { const t = el.closest('[data-id]'); return t ? I.posts.findIndex((x) => x.id === t.dataset.id) : -1; };
  view.onchange = (e) => {
    const k = e.target.dataset.k, i = find(e.target);
    if (!k || i < 0) return;
    I.posts[i][k] = e.target.value; ctx.touch(); drawOne(I.posts[i], i);
  };
  view.onclick = async (e) => {
    const sb = e.target.closest('[data-size]');
    if (sb) { I.size = sb.dataset.size; ctx.save(); postsTab(view, ctx); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const a = btn.dataset.act, i = find(btn), x = I.posts[i];
    try {
      if (a === 'pics') {
        const ai = aiImagesOn();
        I.posts.forEach((q) => { if (!q.noPhoto) { q.photo = null; q.bg = null; } });
        busy(btn, true, 'Pictures…');
        const r = await fillPictures(ctx, B, I.posts, { ai, onStep: (k, t) => { btn.innerHTML = `<span class="spin"></span> Picture ${k + 1} of ${t}…`; } });
        ctx.touch(); toast(`${r.used} brand photo${r.used === 1 ? '' : 's'}${r.made ? ` and ${r.made} new picture${r.made === 1 ? '' : 's'}` : ''} placed`, 'good');
        const B2 = await brandContext(p); Object.assign(B, B2); postsTab(view, ctx);
      }
      if (a === 'more') { busy(btn, true, 'Writing…'); const { posts, by } = await postIdeas(B, 9, `Avoid repeating these headlines: ${I.posts.map((q) => q.headline).join(' | ')}`); I.posts = posts.map((q) => ({ id: uid('po_'), ...q })); I.by = by; I.autoPics = true; ctx.touch(); postsTab(view, ctx); }
      if (a === 'add') { I.posts.push({ id: uid('po_'), headline: B.brief.tagline || B.name, sub: B.brief.summary || '', cta: 'Find out more', tag: '', layout: (layoutList(B)[0] || ['type'])[0], theme: 'brand', caption: '' }); ctx.touch(); postsTab(view, ctx); }
      if (a === 'del') { I.posts.splice(i, 1); ctx.touch(); postsTab(view, ctx); }
      if (a === 'png') { const c = newCanvas(sz.W, sz.H); drawPost(c.getContext('2d'), B, x, sz.W, sz.H, { photo: await photoFor(B, x, i) }); download(await pngOf(c), `${slug(B.name)}-post-${i + 1}-${I.size}.png`); }
      if (a === 'edit') {
        const r = await openDialog({
          title: `Post ${i + 1}`,
          body: html`<div class="stack"><label class="field"><span>Headline</span><input name="headline" value="${x.headline}" required maxlength="90"></label>
            <label class="field"><span>Line under it</span><input name="sub" value="${x.sub || ''}" maxlength="160"></label>
            <div class="two"><label class="field"><span>Button</span><input name="cta" value="${x.cta || ''}" maxlength="30"></label><label class="field"><span>Label (one word)</span><input name="tag" value="${x.tag || ''}" maxlength="20"></label></div>
            <label class="field"><span>Caption</span><textarea name="caption" rows="4">${x.caption || ''}</textarea></label></div>`,
          actions: [{ label: 'Cancel', value: null }, { label: 'Save', value: '__data', primary: true }],
        });
        if (r) { Object.assign(x, r); I.by = 'team'; ctx.touch(); postsTab(view, ctx); }
      }
      if (a === 'pic') { if (await choosePicture(ctx, B, x, x.headline)) { ctx.touch(); const B2 = await brandContext(p); Object.assign(B, B2); drawOne(x, i); } }
      if (a === 'again') {
        busy(btn, true, '');
        const j = await aiText({ json: true, purpose: 'volume', task: 'Rewrite one post', system: 'You are the senior copywriter at a creative studio. Never invent prices, discounts, numbers, testimonials or reviews.', prompt: `BRIEF: ${JSON.stringify({ name: B.brief.name, tagline: B.brief.tagline, summary: B.brief.summary, tone: B.brief.tone, offers: B.brief.offers })}\nRewrite this social post with a fresh angle, same topic: ${JSON.stringify({ headline: x.headline, sub: x.sub, cta: x.cta })}\nReturn JSON {"headline": max 7 words, "sub": max 16 words, "cta": max 3 words, "caption": max 45 words}` });
        Object.assign(x, { headline: j.headline || x.headline, sub: j.sub ?? x.sub, cta: j.cta ?? x.cta, caption: j.caption || x.caption });
        ctx.touch(); postsTab(view, ctx);
      }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}
export async function postFiles(B, I) {
  const n = slug(B.name), out = [], caps = [];
  for (let i = 0; i < I.posts.length; i++) {
    const x = I.posts[i], photo = await photoFor(B, x, i);
    for (const k of ['square', 'portrait', 'story']) {
      const s = SIZES[k], c = newCanvas(s.W, s.H);
      drawPost(c.getContext('2d'), B, x, s.W, s.H, { photo });
      out.push({ name: `posts/${k}/${n}-post-${String(i + 1).padStart(2, '0')}-${k}.png`, data: await pngOf(c) });
    }
    caps.push(`Post ${i + 1}\n${x.caption || [x.headline, x.sub].filter(Boolean).join('. ')}\n`);
  }
  const credits = B.photos.filter((p) => p._credit).map((p) => p._credit);
  out.push({ name: 'posts/captions.txt', data: caps.join('\n') + (credits.length ? `\nPhoto credits (show where the licence asks):\n${[...new Set(credits)].join('\n')}\n` : '') });
  return out;
}

// =====================================================================================================
// Ad banners: one message in every standard size
// =====================================================================================================
export const BANNERS = [
  ['mrec', 300, 250, 'Medium rectangle'], ['leader', 728, 90, 'Leaderboard'], ['sky', 160, 600, 'Wide skyscraper'], ['half', 300, 600, 'Half page'],
  ['mobile', 320, 50, 'Mobile banner'], ['mobile-lg', 320, 100, 'Large mobile banner'], ['billboard', 970, 250, 'Billboard'], ['large-rect', 336, 280, 'Large rectangle'],
  ['fb-feed', 1200, 628, 'Facebook / LinkedIn feed'], ['ig-feed', 1080, 1080, 'Instagram feed'], ['story', 1080, 1920, 'Stories ad'], ['display-sq', 250, 250, 'Square'],
];
async function bannersTab(view, ctx) {
  const p = ctx.p, bn = p.images.banner;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Laying out the banners…</p>';
  const B = await brandContext(p);
  if (!bn.headline) { bn.headline = B.brief.tagline || (B.brief.offers || [])[0] || B.name; bn.sub = B.brief.summary || ''; bn.cta = 'Find out more'; bn.layout = 'photo'; bn.theme = 'brand'; }
  bn.layout = bn.layout || 'photo'; bn.theme = bn.theme || 'brand';
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><h2 class="h2">One ad, ${BANNERS.length} sizes</h2><p>Standard display sizes plus social feed and story ads. Keep the headline short: it has to fit a 320 × 50 banner.</p></div>
          <button class="btn primary" type="button" data-act="zip">${raw(ICON.down)} Download all sizes</button></div>
        <div class="fields">
          <label class="field"><span>Headline</span><input data-b="headline" value="${bn.headline}" maxlength="60"></label>
          <label class="field"><span>Line under it</span><input data-b="sub" value="${bn.sub || ''}" maxlength="120"></label>
          <label class="field"><span>Button</span><input data-b="cta" value="${bn.cta || ''}" maxlength="24"></label>
          <label class="field"><span>Layout (larger sizes)</span><select data-b="layout">${layoutList(B).map(([k, l]) => html`<option value="${k}"${bn.layout === k ? raw(' selected') : ''}>${l}</option>`)}</select></label>
          <label class="field"><span>Colour</span><select data-b="theme">${THEMES.map(([k, l]) => html`<option value="${k}"${bn.theme === k ? raw(' selected') : ''}>${l}</option>`)}</select></label>
          <div class="field"><span class="label">Picture</span><button class="btn" type="button" data-act="pic">Choose the picture</button></div>
        </div>
        ${(bn.headline || '').split(' ').length > 6 ? html`<div class="notice warn" style="margin-top:16px"><span>Six words or fewer reads best on the small banners.</span></div>` : ''}
      </section>
      <section class="card"><div class="banner-wall" id="wall" style="display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start">${BANNERS.map(([k, w, h, label]) => html`<figure style="margin:0;max-width:100%"><div data-ban="${k}"></div><figcaption class="tiny muted" style="margin-top:6px">${label} · ${w} × ${h}</figcaption></figure>`)}</div></section>
    </div>`);
  const draw = async () => {
    const photo = await photoFor(B, bn, 0);
    for (const [k, w, h] of BANNERS) {
      const s = Math.min(1, 300 / Math.max(w, h) * (w > 900 || h > 900 ? 1.3 : 1.6));
      const c = newCanvas(w * 2 * s, h * 2 * s), cx = c.getContext('2d');
      cx.scale(2 * s, 2 * s);
      drawPost(cx, B, bn, w, h, { photo });
      c.style.width = `${w * s}px`; c.style.maxWidth = '100%'; c.style.height = 'auto'; c.style.display = 'block'; c.style.boxShadow = 'var(--shadow)';
      const box = view.querySelector(`[data-ban="${k}"]`); box.innerHTML = ''; box.append(c);
    }
  };
  draw();
  let tmr;
  const upd = (e) => { const k = e.target.dataset.b; if (!k) return; bn[k] = e.target.value; ctx.touch(); clearTimeout(tmr); tmr = setTimeout(draw, 350); };
  view.oninput = upd; view.onchange = upd;
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    try {
      if (btn.dataset.act === 'pic') { if (await choosePicture(ctx, B, bn, bn.headline)) { ctx.touch(); Object.assign(B, await brandContext(p)); draw(); } }
      if (btn.dataset.act === 'zip') { busy(btn, true, 'Building…'); download(await zipBlob(await bannerFiles(B, bn)), `${slug(B.name)}-banners.zip`); busy(btn, false); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); busy(btn, false); }
  };
}
export async function bannerFiles(B, bn) {
  const n = slug(B.name), out = [], photo = await photoFor(B, bn, 0);
  for (const [k, w, h] of BANNERS) {
    const c = newCanvas(w, h); drawPost(c.getContext('2d'), B, bn, w, h, { photo });
    out.push({ name: `banners/${n}-${k}-${w}x${h}.png`, data: await pngOf(c) });
    if (w <= 1000 && h <= 1000) out.push({ name: `banners/jpg/${n}-${k}-${w}x${h}.jpg`, data: await jpgOf(c, 0.88) });
  }
  out.push({ name: 'banners/README.txt', data: 'PNG files for social and programmatic platforms. JPG copies for ad networks with small file-size limits (most need under 150 KB: re-save at lower quality if a network refuses one).' });
  return out;
}

export async function files(ctx) {
  const B = await brandContext(ctx.p), I = ctx.p.images, out = [];
  if (I.posts.length) out.push(...await postFiles(B, I));
  if (I.banner && I.banner.headline) out.push(...await bannerFiles(B, I.banner));
  return out;
}
