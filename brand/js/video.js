// Step 4 · Video: logo sting, motion posts and a reel, recorded in this browser with voice-over, music and captions.
import { $, html, raw, esc, ICON, toast, download, slug, uid, openDialog, pickFile, when, newCanvas, canvasBlob } from './util.js';
import { putAsset, assetBlob, assetURL, deleteAsset, getSettings } from './store.js';
import { brandContext, personality, dropBrandCache, cover } from './kit.js';
import { aiText, EDGE_VOICES, toolName, noteFallback } from './providers.js';
import { handoffVideo } from './handoff.js';
import { paygVideo } from './payg.js';
import { postIdeas, postPhoto, needsPhoto, LAYOUTS, THEMES, layoutList } from './posts.js';
import { FORMATS, renderPiece, voiceLines, sceneStill, extOf, pickMime, canEncode, varyScenes } from './motion.js';
import { choosePicture } from './images.js';

export async function render(view, ctx) {
  const p = ctx.p, V = p.video;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Setting up the video pieces…</p>';
  const B = await brandContext(p);
  if (!V.items.length) { V.items = await defaultPieces(B, p); ctx.save(); }
  const canRecord = canEncode() || !!pickMime();
  view.innerHTML = String(html`
    <div class="stack-lg">
      ${canRecord ? '' : html`<div class="notice bad"><span><b>This browser cannot record video.</b> Open the studio in Chrome or Edge on a computer to make the videos.</span></div>`}
      <div class="notice"><span>${raw(ICON.play)}</span><span>${canEncode() ? html`Videos are built frame by frame into an MP4, so nothing is dropped even if this tab is in the background. A 15-second reel takes about half a minute.` : html`Videos record in real time: a 15-second reel takes about 15 seconds. <b>Keep this tab open and in front while it records.</b> ${/mp4/.test(pickMime()) ? 'Files come out as MP4.' : 'This browser records WebM; convert to MP4 for platforms that need it.'}`} Voice: ${toolName('voice')}.</span></div>
      <div class="stack-lg" id="pieces"></div>
      <div class="row"><button class="btn" type="button" data-act="add-reel">${raw(ICON.plus)} Add a reel</button><button class="btn" type="button" data-act="add-motion">${raw(ICON.plus)} Add a motion post</button><button class="btn" type="button" data-act="add-sting">${raw(ICON.plus)} Add a logo sting</button></div>
    </div>`);
  const box = $('#pieces');
  for (const it of V.items) box.append(await pieceCard(it, ctx, B, { onDelete: () => { V.items = V.items.filter((x) => x !== it); if (it.out) deleteAsset(it.out.asset); ctx.touch(); render(view, ctx); } }));
  view.querySelector('[data-act="add-reel"]').onclick = async () => { V.items.push(await reelPiece(B, p)); ctx.touch(); render(view, ctx); };
  view.querySelector('[data-act="add-motion"]').onclick = async () => { const posts = p.images.posts.length ? p.images.posts : (await postIdeas(B, 3)).posts; V.items.push(motionPiece(posts[V.items.filter((x) => x.kind === 'motion').length % posts.length])); ctx.touch(); render(view, ctx); };
  view.querySelector('[data-act="add-sting"]').onclick = () => { V.items.push(stingPiece('9:16')); ctx.touch(); render(view, ctx); };
}

// ---------- the default pieces ----------
const stingPiece = (format = '16:9') => ({ id: uid('v_'), kind: 'sting', title: 'Logo sting', format, scenes: [{ kind: 'sting', dur: 4.2 }], captions: false, voice: false, music: 'pad' });
function motionPiece(post) {
  const spec = { layout: post.layout, theme: post.theme, headline: post.headline, sub: post.sub, cta: post.cta, tag: post.tag, photo: post.photo || null, bg: post.bg || null, noPhoto: post.noPhoto };
  return { id: uid('v_'), kind: 'motion', title: `Motion post: ${post.headline}`, format: '1:1', scenes: [{ kind: 'post', dur: 6, spec, vo: '' }, { kind: 'end', dur: 2.6, spec: {}, vo: '' }], captions: false, voice: false, music: 'pad' };
}
export async function reelPiece(B, p, n = 3) {
  const posts = (p.images.posts.length ? p.images.posts : (await postIdeas(B, n)).posts).slice(0, n);
  const lines = await voLines(B, posts.map((x) => x.headline), 15);
  const scenes = posts.map((x, i) => ({ kind: 'post', dur: 3.4, spec: { layout: x.layout === 'statement' || x.layout === 'announce' ? x.layout : ['photo', 'split', 'product'][i % 3], theme: x.theme, headline: x.headline, sub: '', cta: '', tag: x.tag, photo: x.photo || null, bg: x.bg || null, noPhoto: x.noPhoto }, vo: lines[i] || '' }));
  scenes.push({ kind: 'end', dur: 3, spec: {}, vo: lines[n] || '' });
  return { id: uid('v_'), kind: 'reel', title: 'Reel (about 15 seconds)', format: '9:16', scenes, captions: true, voice: true, music: 'pad' };
}
async function defaultPieces(B, p) {
  const posts = p.images.posts.length ? p.images.posts : (await postIdeas(B, 3)).posts;
  return [stingPiece('16:9'), await reelPiece(B, p), motionPiece(posts[0])];
}
// Voice-over lines: one per scene plus a closing line. Never invents facts.
export async function voLines(B, heads, seconds = 15) {
  const b = B.brief, n = heads.length;
  try {
    const j = await aiText({
      json: true, purpose: 'volume', task: 'Voice-over lines',
      system: 'You write voice-over scripts for short brand videos. Natural spoken English, in the brand\'s tone. Never invent prices, numbers, awards or claims.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, summary: b.summary, tone: b.tone, offers: b.offers })}\nThe video has ${n} scenes with these on-screen headlines: ${JSON.stringify(heads)}, then an end card with the logo. Total length about ${seconds} seconds (about ${Math.round(seconds * 2.3)} words in all). Return JSON {"lines": [${n + 1} strings: one spoken line per scene, then the closing line that says the brand name]}. Do not repeat the on-screen words exactly.`,
    });
    if (Array.isArray(j.lines) && j.lines.length >= n) return j.lines.map((x) => String(x).trim());
  } catch (e) { if (!e.noAI) noteFallback(e); }
  return [...heads.map((h) => h.replace(/[.!?]*$/, '.')), `${b.name}.${b.tagline ? ` ${b.tagline.replace(/[.!?]*$/, '.')}` : ''}`];
}

// ---------- filmed shots: the prompt and start frame for the team's video tool ----------
export function shotPrompt(B, sc) {
  const b = B.brief;
  const what = String(sc.visual || sc.spec.headline || b.summary || '').trim().replace(/[.\s]+$/, '');
  const where = [b.industry, b.location].filter(Boolean).join(', ');
  return [`${what}.`, where ? `Setting: ${where}.` : '',
    'Look: real-life footage, natural light, cinematic, shallow depth of field, one gentle camera move.',
    'No text, no words, no captions, no logos and no watermark: the brand\'s words and logo are added afterwards.'].filter(Boolean).join('\n');
}
export async function startFrame(B, sc, format, i) {
  const photo = sc.spec.noPhoto ? null : await postPhoto(B, sc.spec, i);
  if (!photo) return null;
  const { W, H } = FORMATS[format] || FORMATS['16:9'];
  const c = newCanvas(W, H);
  cover(c.getContext('2d'), photo, 0, 0, W, H);
  return canvasBlob(c, 'image/png');
}

// ---------- one piece: settings, scenes, record, result ----------
export async function pieceCard(it, ctx, B, { onDelete, compact = false } = {}) {
  const s = getSettings();
  const filmOn = s.video === 'handoff' || s.video === 'payg';
  const el = document.createElement('section');
  el.className = 'card';
  const outURL = it.out ? await assetURL(it.out.asset) : '';
  // 19 Dec: scenes on the old shared arrangements get the brand's own layouts, one different layout per scene (saved)
  if (it.scenes.some((sc) => sc.kind === 'post' && sc.spec && !layoutList(B).some(([k]) => k === sc.spec.layout))) { varyScenes(B, it.scenes); ctx.touch(); }
  const total = it.scenes.reduce((a, x) => a + (x.dur || 3), 0) - 0.4 * (it.scenes.length - 1);
  el.innerHTML = String(html`
    <div class="card-h"><div><h2 class="h2">${it.title}</h2><p>${it.scenes.length} scene${it.scenes.length > 1 ? 's' : ''} · about ${Math.round(total)} s before voice timing${it.out ? ` · recorded ${when(it.out.at)}` : ''}</p></div>
      ${onDelete ? html`<button class="icon-btn" type="button" data-a="del" aria-label="Remove ${it.title}">${raw(ICON.trash)}</button>` : ''}</div>
    <div class="row" style="gap:16px;margin-bottom:16px">
      <div class="seg" role="group" aria-label="Format">${Object.entries(FORMATS).map(([k, f]) => html`<button type="button" data-fmt="${k}" aria-pressed="${it.format === k}">${k}</button>`)}</div>
      ${it.kind !== 'sting' ? html`<label class="check"><input type="checkbox" data-opt="voice"${it.voice ? raw(' checked') : ''}><span>Voice-over</span></label>
      <label class="check"><input type="checkbox" data-opt="captions"${it.captions ? raw(' checked') : ''}><span>Captions</span></label>` : ''}
      <label class="row" style="gap:8px"><span class="small">Music</span><select data-opt="music" style="width:auto">
        <option value="pad"${it.music === 'pad' ? raw(' selected') : ''}>Soft bed (made here)</option><option value="none"${it.music === 'none' ? raw(' selected') : ''}>None</option>
        ${it.music && !['pad', 'none'].includes(it.music) ? html`<option value="${it.music}" selected>Our music file</option>` : ''}<option value="__upload">Upload a licensed track…</option></select></label>
      ${it.voice && s.voice === 'edge' ? html`<label class="row" style="gap:8px"><span class="small">Voice</span><select data-opt="vname" style="width:auto">${EDGE_VOICES.map(([v, l]) => html`<option value="${v}"${(it.vname || s.edgeVoice) === v ? raw(' selected') : ''}>${l}</option>`)}</select></label>` : ''}
    </div>
    ${it.kind === 'sting' ? '' : html`<ol class="scenes" style="list-style:none;margin:0;padding:0;display:grid;gap:12px">${it.scenes.map((sc, i) => html`
      <li class="scene" data-i="${i}" style="display:grid;grid-template-columns:${compact ? '120px' : '160px'} 1fr;gap:16px;align-items:start;padding:12px;border:1px solid var(--sep);border-radius:var(--r-sm)">
        <div class="thumb plain" data-still="${i}" style="min-height:90px;padding:0;overflow:hidden"></div>
        <div class="stack" style="gap:8px">
          <div class="row-between"><b class="small">Scene ${i + 1} · ${sc.kind === 'end' ? 'End card' : 'Picture and headline'}</b>
            <span class="row" style="gap:6px"><label class="small" for="d_${it.id}_${i}">Seconds</label><input id="d_${it.id}_${i}" type="number" min="1.5" max="12" step="0.5" value="${sc.dur}" data-sc="dur" style="width:72px;min-height:36px;padding:4px 8px"></span></div>
          ${sc.kind === 'post' ? html`<div class="row" style="gap:8px"><input type="text" data-sc="headline" value="${sc.spec.headline || ''}" aria-label="On-screen words for scene ${i + 1}" style="flex:1;min-width:160px">
            <select data-sc="layout" aria-label="Layout" style="width:auto">${layoutList(B).map(([k, l]) => html`<option value="${k}"${sc.spec.layout === k ? raw(' selected') : ''}>${l}</option>`)}</select>
            <select data-sc="theme" aria-label="Colour" style="width:auto">${THEMES.map(([k, l]) => html`<option value="${k}"${sc.spec.theme === k ? raw(' selected') : ''}>${l}</option>`)}</select>
            <button class="btn sm" type="button" data-a="pic">Picture</button>
            ${filmOn ? html`<button class="btn sm" type="button" data-a="film">${raw(ICON.play)} ${sc.spec.clip ? 'Film again' : 'Film with AI'}</button>` : ''}</div>
          ${sc.spec.clip ? html`<div class="row" style="gap:8px"><span class="tag ai">Filmed shot</span><button class="btn sm ghost" type="button" data-a="unfilm">Remove the filmed shot</button></div>` : ''}` : ''}
          ${it.voice ? html`<input type="text" data-sc="vo" value="${sc.vo || ''}" placeholder="Voice-over line for this scene" aria-label="Voice-over for scene ${i + 1}">` : ''}
        </div>
      </li>`)}</ol>`}
    <div class="row" style="margin-top:16px;gap:12px">
      <button class="btn primary" type="button" data-a="rec">${raw(ICON.play)} ${it.out ? 'Record again' : 'Record the video'}</button>
      <div class="progress" data-prog hidden style="flex:1;min-width:160px;height:8px;border-radius:4px;background:var(--fill);overflow:hidden"><div style="height:100%;width:0;background:var(--accent);transition:width .2s"></div></div>
      <span class="small muted" data-status></span>
    </div>
    ${it.out ? html`<div class="video-out" style="margin-top:16px"><video controls playsinline src="${outURL}" style="max-width:100%;max-height:480px;border-radius:var(--r-sm);background:#000"></video>
      <div class="row" style="margin-top:8px"><button class="btn" type="button" data-a="dl">${raw(ICON.down)} Download ${extOf(it.out.mime).toUpperCase()}</button><span class="small muted">${it.out.W} × ${it.out.H} · ${Math.round(it.out.seconds)} s</span></div></div>` : ''}`);
  // stills
  if (it.kind !== 'sting') it.scenes.forEach(async (sc, i) => { const c = await sceneStill(B, sc, it.format, i); const box = el.querySelector(`[data-still="${i}"]`); c.style.width = '100%'; c.style.height = 'auto'; c.style.display = 'block'; box.innerHTML = ''; box.append(c); });
  const rerender = async () => el.replaceWith(await pieceCard(it, ctx, B, { onDelete, compact }));
  const sceneOf = (t) => { const li = t.closest('[data-i]'); return li ? it.scenes[+li.dataset.i] : null; };
  el.addEventListener('change', async (e) => {
    const t = e.target, sc = sceneOf(t);
    if (t.dataset.opt === 'music' && t.value === '__upload') {
      const f = await pickFile('audio/*');
      if (f) { it.music = await putAsset(ctx.p.id, f, { kind: 'music', name: f.name }); toast('Music added: make sure the track is licensed for this use'); }
      ctx.touch(); return rerender();
    }
    if (t.dataset.opt) { it[t.dataset.opt === 'vname' ? 'vname' : t.dataset.opt] = t.type === 'checkbox' ? t.checked : t.value; ctx.touch(); if (t.dataset.opt === 'voice') rerender(); return; }
    if (sc && t.dataset.sc) {
      const k = t.dataset.sc;
      if (k === 'dur') sc.dur = Math.max(1.5, Math.min(12, +t.value || 3));
      else if (k === 'vo') sc.vo = t.value;
      else sc.spec[k] = t.value;
      ctx.touch();
      if (['headline', 'layout', 'theme'].includes(k)) { const i = it.scenes.indexOf(sc); const c = await sceneStill(B, sc, it.format, i); const box = el.querySelector(`[data-still="${i}"]`); c.style.width = '100%'; c.style.height = 'auto'; box.innerHTML = ''; box.append(c); }
    }
  });
  el.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-fmt]');
    if (f) { it.format = f.dataset.fmt; ctx.touch(); return rerender(); }
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    try {
      if (a === 'del' && onDelete) onDelete();
      if (a === 'pic') { const sc = sceneOf(b); if (await choosePicture(ctx, B, sc.spec, sc.spec.headline)) { ctx.touch(); Object.assign(B, await brandContext(ctx.p)); rerender(); } }
      if (a === 'film') {
        const sc = sceneOf(b), i = it.scenes.indexOf(sc);
        const frame = () => startFrame(B, sc, it.format, i);
        let clip;
        if (getSettings().video === 'payg') {
          const st = el.querySelector('[data-status]'); b.disabled = true;
          try { clip = await paygVideo({ prompt: shotPrompt(B, sc), format: it.format, dur: sc.dur, frame, onStatus: (m) => { st.textContent = `Scene ${i + 1}: ${m}`; } }); }
          finally { b.disabled = false; st.textContent = ''; }
        } else clip = await handoffVideo({ task: `${it.title} · scene ${i + 1}`, prompt: shotPrompt(B, sc), format: it.format, dur: sc.dur, frame });
        sc.spec.clip = await putAsset(ctx.p.id, clip, { kind: 'ai-clip', name: `scene-${i + 1}.${/webm/.test(clip.type) ? 'webm' : 'mp4'}` });
        if (it.role === 'vertical') sc.spec.clipOwn = true;
        if (!needsPhoto(sc.spec.layout, B)) { const d = ((B.S && B.S.designs) || []).find((x) => x.square && x.square.photo); sc.spec.layout = d ? d.id : 'photo'; }
        ctx.touch(); toast('Shot added: record the video to see it in place', 'good');
        return rerender();
      }
      if (a === 'unfilm') { const sc = sceneOf(b); sc.spec.clip = null; sc.spec.clipOwn = false; ctx.touch(); return rerender(); }
      if (a === 'dl') { const blob = await assetBlob(it.out.asset); download(blob, `${slug(B.name)}-${slug(it.title)}-${it.format.replace(':', 'x')}.${extOf(it.out.mime)}`); }
      if (a === 'rec') await record(it, ctx, B, el, rerender);
    } catch (err) { if (!err.cancelled) console.error(err); toast(err.message, err.cancelled ? '' : 'bad'); }
  });
  return el;
}
async function record(it, ctx, B, el, rerender) {
  const btn = el.querySelector('[data-a="rec"]'), prog = el.querySelector('[data-prog]'), bar = prog.firstElementChild, status = el.querySelector('[data-status]');
  btn.disabled = true; prog.hidden = false;
  try {
    let voBlobs = [];
    if (it.voice && it.scenes.some((x) => (x.vo || '').trim())) {
      status.textContent = 'Making the voice-over…';
      voBlobs = await voiceLines(it.scenes, it.vname, (i) => { status.textContent = `Voice line ${i + 1}…`; }, it.title);
    }
    status.textContent = canEncode() ? 'Building the video frame by frame…' : 'Recording: keep this tab in front';
    const mood = personality(B.brief);
    const r = await renderPiece(B, { ...it, scenes: it.voice ? it.scenes : it.scenes.map((x) => ({ ...x, vo: it.captions ? x.vo : '' })), mood }, { voBlobs, onProgress: (k) => { bar.style.width = `${Math.round(k * 100)}%`; } });
    if (it.out) deleteAsset(it.out.asset);
    const asset = await putAsset(ctx.p.id, r.blob, { kind: 'video', name: `${slug(it.title)}.${extOf(r.mime)}` });
    it.out = { asset, mime: r.mime, seconds: r.seconds, W: r.W, H: r.H, at: new Date().toISOString() };
    ctx.touch();
    toast('Video recorded', 'good');
    rerender();
  } catch (e) {
    btn.disabled = false; prog.hidden = true; status.textContent = '';
    throw e;
  }
}

export async function files(ctx) {
  const out = [], n = slug(ctx.p.brief.name || ctx.p.name);
  for (const it of ctx.p.video.items) {
    if (!it.out) continue;
    const blob = await assetBlob(it.out.asset);
    if (blob) out.push({ name: `${n}-${slug(it.title)}-${it.format.replace(':', 'x')}.${extOf(it.out.mime)}`, data: blob });
  }
  const scripts = ctx.p.video.items.filter((x) => x.voice).map((x) => `${x.title}\n${x.scenes.map((s, i) => `  ${i + 1}. ${s.kind === 'end' ? '[end card]' : s.spec.headline}  |  VO: ${s.vo || '—'}`).join('\n')}`);
  if (scripts.length) out.push({ name: 'voice-over-scripts.txt', data: scripts.join('\n\n') });
  if (!out.length) out.push({ name: 'README.txt', data: 'No videos recorded yet. Open step 4 and press "Record the video" on each piece.' });
  return out;
}
