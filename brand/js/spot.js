// Step 1 · Commercial (21 Dec 2026, user: "make it DVC / commercial only, but top quality").
// The way a production company makes a spot, in six parts on one page:
//   1 The idea     three creative routes from the brief (executive creative director); the team picks one
//   2 The shots    a director's shot list (size, camera move, action, voice-over, on-screen words) plus a continuity
//                  bible (cast, location, product, look) that goes into every frame and every filmed shot
//   3 Key frames   one start frame per shot: a matching brand photo, else an AI frame (GPT Image on Best)
//   4 Filming      the whole film in one unbroken take (Kling 4.0, up to 30 s; 25 Dec), or in two halves where the second
//                  starts on the last frame of the first, or shot by shot from key frames (Veo 3.1)
//   5 Sound        voice-over (ElevenLabs) and an instrumental bed composed to the spot's length (ElevenLabs Music)
//   6 Finish       the 16:9 master, a 9:16 cutdown with captions and a 6-second bumper, plus a treatment PDF
// Logos and on-screen words are always ours (drawn on top), never generated inside the footage.
import { $, html, raw, esc, ICON, toast, download, textBlob, slug, confirmDialog, pickFile, when, newCanvas, canvasBlob } from './util.js';
import { brandContext, text, cover, personality } from './kit.js';
import { aiText, aiImage, speak, noteFallback, toolName, usingAI, isHandoff, aiImagesOn, PAYG_VOICES } from './providers.js';
import { paygVideo, paygMusic, paygSpeech, usd } from './payg.js';
import { handoffVideo } from './handoff.js';
import { matchPhotos, vetPhotos, canSee } from './photocheck.js';
import { pagesPDF } from './exporter.js';
import { renderPiece, sceneStill, extOf, canEncode, pickMime, clipPoster } from './motion.js';
import { cutTake } from './votake.js';
import { assetBlob, assetURL, putAsset, deleteAsset, getSettings, assetImage } from './store.js';

export const SIZES = ['Extreme close-up', 'Close-up', 'Medium close-up', 'Medium', 'Wide', 'Extreme wide', 'Aerial', 'Over the shoulder', 'Macro product'];
export const MOVES = ['Locked off', 'Slow push in', 'Slow pull out', 'Dolly left', 'Dolly right', 'Tracking', 'Handheld', 'Orbit', 'Crane up', 'Tilt down', 'Rack focus'];
const END_DUR = 3.5;
const LENGTHS = [15, 30];
// pay-as-you-go prices (AI Gateway list, 21 Dec 2026): filming per second at 1080p without sound, one key frame
const FILM_RATE = { best: 0.2, balanced: 0.1 };
const FRAME_RATE = { best: 0.17, balanced: 0.04 };
const TAKE_RATE = { best: 0.235, balanced: 0.157 };   // Kling 4.0, one unbroken take: 1080p on Best, 720p on Balanced (25 Dec 2026)
const takeSecs = (d, film) => Math.max(3, Math.min(film === 'halves' ? 15 : 30, Math.ceil(d)));   // a half never asks for more than 15 s
export const billed = (d) => [4, 6, 8].find((s) => s >= (Number(d) || 4)) || 8;
const tier = () => (getSettings().payTier === 'balanced' ? 'balanced' : 'best');
const payg = (k) => getSettings()[k] === 'payg';

// ---------- the job's commercial (older jobs had the animatic shape; it is kept under `old`) ----------
export function ensure(p) {
  const S = p.spot || {};
  if (S.v !== 2) p.spot = { v: 2, length: S.length || 30, routes: null, route: null, bible: null, shots: null, end: null, voice: getSettings().payVoice || 'bella', music: null, cuts: {}, voCache: {}, ...(S.script ? { old: S } : {}) };
  const T = p.spot;
  // how it is filmed: 'take' (one unbroken take), 'halves' (two of up to 15 s, joined on one frame) or 'shots' (the old way)
  if (!T.film) T.film = T.shots ? 'shots' : getSettings().video === 'handoff' ? 'halves' : 'take';
  if (!T.voice) T.voice = getSettings().payVoice || 'bella';
  T.takes = T.takes || [];
  T.cuts = T.cuts || {}; T.voCache = T.voCache || {};
  return T;
}

// ---------- one unbroken take ----------
export const isTake = (S) => S.film === 'take' || S.film === 'halves';
const sumDur = (S, idx) => idx.reduce((a, i) => a + S.shots[i].dur, 0);
// the filmed parts and the moments in each: one, or two split at the moment nearest the middle
export function takeParts(S) {
  const all = S.shots.map((_, i) => i);
  if (S.film !== 'halves' || sumDur(S, all) <= 15 || all.length < 2) return [{ idx: all, dur: sumDur(S, all) }];
  let cut = 1, low = Infinity;
  for (let i = 1; i < all.length; i++) { const m = Math.max(sumDur(S, all.slice(0, i)), sumDur(S, all.slice(i))); if (m < low) { low = m; cut = i; } }
  return [all.slice(0, cut), all.slice(cut)].map((idx) => ({ idx, dur: sumDur(S, idx) }));
}
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}${t % 1 ? '.5' : ''}`;
export function takePrompt(B, S, part, k) {
  let t = 0;
  const lines = part.idx.map((i) => { const x = S.shots[i], a = t; t += x.dur; return `${clock(a)} to ${clock(t)}: ${x.action} (${x.size.toLowerCase()} framing, ${x.move === 'Locked off' ? 'camera settles' : x.move.toLowerCase()})`; });
  return [`One single continuous unbroken take, ${takeSecs(part.dur, S.film)} seconds, no cuts, no edits, no scene changes. One camera moves smoothly from one moment to the next.`,
    k ? 'Continue seamlessly from the start frame: the same people, clothes, place, light and camera speed.' : 'Begin exactly on the start frame.',
    ...lines, ...bibleLines(S),
    'Photorealistic live-action commercial footage, smooth natural motion, real physics, the same faces and clothes all the way through, high production value.',
    'No on-screen text, captions, logos or watermarks.'].join('\n');
}

// ---------- writing ----------
function briefFacts(B) {
  const b = B.brief;
  return { name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, about: String(b.about || '').slice(0, 1200), audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, claims: b.claims, location: b.location };
}
const styleRules = (B) => ((B.S && B.S.rules) || []).map((r) => r.text).slice(0, 8);
const SYSTEM_ECD = 'You are the executive creative director of a world-class advertising agency. You write TV and digital commercials that are simple, visual, emotional and true to the brand, and you know exactly what AI video models can film well. Never invent prices, offers, statistics, awards, testimonials or product claims that are not in the brief.';

export async function writeRoutes(B, seconds, avoid = []) {
  try {
    const j = await aiText({
      json: true, purpose: 'main', task: `Three ideas for a ${seconds}-second commercial`, maxTokens: 5000,
      system: SYSTEM_ECD,
      prompt: `BRIEF: ${JSON.stringify(briefFacts(B))}\nBRAND RULES: ${JSON.stringify(styleRules(B))}\n${avoid.length ? `Do NOT repeat these earlier ideas: ${JSON.stringify(avoid)}\n` : ''}Write THREE genuinely different creative routes for a ${seconds}-second commercial (for example: an emotional human story, a product-hero film, a bold high-energy montage). Return JSON {"routes": [{"title": short working title, "logline": one sentence, "hook": what happens in the first 2 seconds that stops people scrolling, "beats": [3 to 5 short story beats], "tone": 3 or 4 words, "look": colour grade, lighting, lenses and camera style in one sentence, "music": a prompt for an instrumental track (genre, instruments, tempo in BPM, mood, how it builds and lands on the end card), "cast": who we see (or "no people"), "why": why it works for this audience, one sentence}]}.\nEvery route must be filmable with AI video: real places, one to three people at most, simple continuous actions, no crowds, no on-screen text or signs inside the footage, no fiddly hand work, no brand logos in the footage.`,
    });
    const rs = (j && Array.isArray(j.routes) ? j.routes : []).filter((r) => r && r.title).slice(0, 3);
    if (rs.length) return rs.map((r) => ({ by: 'ai', title: String(r.title), logline: String(r.logline || ''), hook: String(r.hook || ''), beats: (Array.isArray(r.beats) ? r.beats : []).map(String).slice(0, 6), tone: String(r.tone || ''), look: String(r.look || ''), music: String(r.music || ''), cast: String(r.cast || ''), why: String(r.why || '') }));
  } catch (e) { if (!e.noAI) noteFallback(e); }
  const b = B.brief, offer = (b.offers || [])[0] || b.industry || 'what we do';
  return [{ by: 'rules', title: `${b.name || 'The brand'}: a day with ${offer}`, logline: `A real customer's moment with ${offer}, ending on ${b.name}.`, hook: `A close-up of ${offer}, in warm morning light.`, beats: ['The everyday moment', `${offer} up close`, 'The customer smiles', 'The end card'], tone: (b.tone || []).slice(0, 3).join(', ') || 'warm, honest', look: 'Natural daylight, soft contrast, 35 mm lens, gentle handheld.', music: 'Warm acoustic guitar and soft piano, 90 BPM, hopeful, builds gently and resolves on the last chord.', cast: b.audience ? String(b.audience).split(/[.,;]/)[0] : 'one customer', why: 'Simple, true and easy to remember.' }];
}

const SHAPE_SHOTS = (seconds) => `Write the director's shot list for the ${seconds}-second commercial.`;
const SHAPE_TAKE = (seconds) => `This ${seconds}-second commercial is filmed as ONE unbroken take: one camera, no cuts, real time. The "shots" below are the moments of that take, in order; the camera travels from each to the next. Keep it filmable in one go: one place (or places joined by a door, a street, a turn of the camera), the same one to three people throughout, the same time of day and light, nothing that needs a jump in time or place. If the idea has separate scenes, restage it so one camera can pass through it.`;
export async function writeShots(B, seconds, route, take = false) {
  const body = seconds - END_DUR, n = take ? (seconds <= 15 ? '3' : '5 or 6') : seconds <= 15 ? '4 or 5' : '7 to 9';
  try {
    const j = await aiText({
      json: true, purpose: 'main', task: `Shot list for "${route.title}"`, maxTokens: 6000,
      system: `${SYSTEM_ECD} You are also the director: you think in shots, lenses and cuts.`,
      prompt: `BRIEF: ${JSON.stringify(briefFacts(B))}\nBRAND RULES: ${JSON.stringify(styleRules(B))}\nTHE CHOSEN IDEA: ${JSON.stringify(route)}\n${take ? SHAPE_TAKE(seconds) : SHAPE_SHOTS(seconds)} Return JSON {"bible": {"cast": an exact description of every recurring person (age, look, hair, skin, wardrobe) so every shot shows the same people, or "no people", "location": the places, exactly, "product": what the product or service looks like, only from the brief, "look": grade, lighting, lenses, film stock}, "shots": [${n} shots, each {"dur": seconds from 2 to 8, "size": one of ${JSON.stringify(SIZES)}, "move": one of ${JSON.stringify(MOVES)}, "action": what happens in one continuous take, concrete and visual, 1 or 2 sentences, "vo": the voice-over during this shot, natural and spoken (about 2.4 words a second; "" for a silent beat), "super": on-screen words of at most 5, on only 2 or 3 of the shots, else ""}], "end": {"line": the end-card line (the tagline if there is one), "vo": the closing voice line, which says the brand name}}.\nShot durations add up to ${body} seconds; an end card with the logo takes the last ${END_DUR} seconds. Tell the story in time order: shot 1 is the first moment of the story and is the hook; no flash-forwards, no \"earlier\" or flashback shots, no shot that shows the ending or the product before its reveal, no shot that repeats another. Write the voice-over in the language the audience speaks (Roman Urdu is fine for Pakistan); English brand names and slogans stay as they are. ${take ? 'Let the framing change by the camera moving closer or further, never by a cut. One simple action per moment, each leading into the next,' : 'Vary the sizes like a real edit (wide, close, macro). One action per shot, no cuts inside a shot,'} no on-screen text or logos inside the footage.`,
    });
    if (j && Array.isArray(j.shots) && j.shots.length >= 3) {
      const shots = j.shots.slice(0, 12).map(cleanShot);
      fitDurations(shots, body);
      const bi = j.bible || {};
      return { by: 'ai', bible: { cast: String(bi.cast || route.cast || ''), location: String(bi.location || ''), product: String(bi.product || ''), look: String(bi.look || route.look || '') }, shots, end: { line: String((j.end && j.end.line) || B.brief.tagline || ''), vo: String((j.end && j.end.vo) || `${B.brief.name}.`), cta: '', dur: END_DUR } };
    }
  } catch (e) { if (!e.noAI) noteFallback(e); }
  const b = B.brief, offers = (b.offers || []).slice(0, seconds <= 15 ? 2 : 4);
  const shots = [cleanShot({ dur: 3, size: 'Wide', move: 'Slow push in', action: route.hook || `The place where ${b.name} lives, morning light.`, vo: b.summary ? String(b.summary).split(/[.!?]/)[0] + '.' : `This is ${b.name}.` })];
  offers.forEach((o) => shots.push(cleanShot({ dur: 3.5, size: 'Close-up', move: 'Slow push in', action: `${o}, up close, then a customer enjoying it.`, vo: `${o}.`, super: String(o).split(' ').slice(0, 4).join(' ') })));
  shots.push(cleanShot({ dur: 3, size: 'Medium', move: 'Handheld', action: 'A genuine smile from the customer.', vo: '' }));
  fitDurations(shots, body);
  return { by: 'rules', bible: { cast: route.cast || '', location: b.location || '', product: offers.join(', '), look: route.look || '' }, shots, end: { line: b.tagline || '', vo: `${b.name}.${b.tagline ? ` ${b.tagline}` : ''}`, cta: '', dur: END_DUR } };
}
export function cleanShot(s) {
  return { dur: Math.max(2, Math.min(8, Math.round((+s.dur || 3) * 2) / 2)), size: SIZES.includes(s.size) ? s.size : 'Medium', move: MOVES.includes(s.move) ? s.move : 'Slow push in',
    action: String(s.action || s.visual || ''), vo: String(s.vo || ''), super: String(s.super || '').split(/\s+/).filter(Boolean).slice(0, 6).join(' '), still: null, clip: null };
}
// scale the shots so they fill the body of the spot, each 2 to 8 seconds, in half seconds
export function fitDurations(shots, body) {
  const sum = shots.reduce((a, s) => a + s.dur, 0) || 1;
  shots.forEach((s) => { s.dur = Math.max(2, Math.min(8, Math.round((s.dur * body / sum) * 2) / 2)); });
}

// ---------- prompts for a frame and a filmed shot ----------
const camLine = (x) => `${x.size} shot, ${x.move === 'Locked off' ? 'locked-off camera' : x.move.toLowerCase()}.`;
function bibleLines(S) {
  const b = S.bible || {};
  return [b.cast && !/^no people/i.test(b.cast) ? `Cast (same people in every shot): ${b.cast}` : '', b.location ? `Location: ${b.location}` : '', b.product ? `Product: ${b.product}` : '', b.look ? `Look: ${b.look}` : ''].filter(Boolean);
}
export function framePrompt(B, S, x) {
  return [`${camLine(x)} ${x.action}`, ...bibleLines(S),
    'A still from a high-end live-action commercial: photorealistic, cinematic lighting, shallow depth of field, natural skin texture, true colour, 16:9 frame.',
    'No text, letters, captions, signs, logos, watermarks or brand marks anywhere in the picture.'].join('\n');
}
export function shotPrompt(B, S, x) {
  return [x.action, `Camera: ${camLine(x)}`, ...bibleLines(S),
    'Photorealistic live-action commercial footage, smooth natural motion, real physics, consistent with the start frame, high production value.',
    'No on-screen text, captions, logos or watermarks.'].join('\n');
}

// ---------- page ----------
export async function render(view, ctx) {
  const p = ctx.p, S = ensure(p);
  view.innerHTML = '<p class="muted"><span class="spin"></span> Reading the brief…</p>';
  const B = await brandContext(p);
  if (!S.routes) {
    view.innerHTML = `<p class="muted"><span class="spin"></span> Writing three ideas${usingAI() ? ` with ${esc(toolName('text'))}` : ''}…</p>`;
    S.routes = await writeRoutes(B, S.length); ctx.save();
  }
  const route = S.route != null ? S.routes[S.route] : null;
  const st = getSettings(), filmOn = st.video === 'payg' || st.video === 'handoff';
  const shots = S.shots || [];
  const T = isTake(S), parts = T && S.shots ? takeParts(S) : [], takesLeft = parts.filter((_, k) => !(S.takes[k] && S.takes[k].clip));
  const need = T ? shots.slice(0, 1) : shots;   // a take starts from one frame
  const framesDone = need.filter((x) => x.still).length, filmed = shots.filter((x) => x.clip).length;
  const takeCost = (d) => takeSecs(d, S.film) * TAKE_RATE[tier()];
  const filmCost = shots.filter((x) => !x.clip).reduce((a, x) => a + billed(x.dur), 0) * FILM_RATE[tier()];
  const frameCost = need.filter((x) => !x.still).length * FRAME_RATE[tier()];
  const total = shots.reduce((a, x) => a + x.dur, 0) + (S.end ? S.end.dur : END_DUR);
  // a fresh element per render, so the click and input handlers never pile up on the step's container
  const root = document.createElement('div');
  root.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card" aria-labelledby="h1i">
        <div class="card-h"><div><h2 class="h2" id="h1i">1 · The idea</h2><p>Three creative routes from the brief. Pick the one to make.</p></div>
          <div class="row"><div class="seg" role="group" aria-label="Length">${LENGTHS.map((k) => html`<button type="button" data-len="${k}" aria-pressed="${+S.length === k}">${k} s</button>`)}</div>
            <div class="seg" role="group" aria-label="How it is filmed">${[['take', 'One take'], ['halves', 'Two halves'], ['shots', 'Separate shots']].map(([k, l]) => html`<button type="button" data-film="${k}" aria-pressed="${S.film === k}">${l}</button>`)}</div>
            <button class="btn" type="button" data-act="routes">${raw(ICON.refresh)} Three new ideas</button></div></div>
        <div class="grid" style="--min:260px">${S.routes.map((r, i) => html`
          <article class="card flat route" style="padding:16px;border:2px solid ${S.route === i ? 'var(--accent)' : 'var(--sep)'}">
            <h3 class="h3" style="margin:0 0 6px">${r.title}</h3>
            <p style="margin:0 0 8px">${r.logline}</p>
            <p class="small" style="margin:0 0 6px"><b>Opens on:</b> ${r.hook}</p>
            ${r.beats.length ? html`<ol class="small" style="margin:0 0 8px;padding-left:18px">${r.beats.map((x) => html`<li>${x}</li>`)}</ol>` : ''}
            <p class="small muted" style="margin:0 0 4px"><b>Tone:</b> ${r.tone} · <b>Cast:</b> ${r.cast}</p>
            <p class="small muted" style="margin:0 0 4px"><b>Look:</b> ${r.look}</p>
            <p class="small muted" style="margin:0 0 10px"><b>Music:</b> ${r.music}</p>
            ${r.why ? html`<p class="small" style="margin:0 0 10px"><i>${r.why}</i></p>` : ''}
            <button class="btn ${S.route === i ? 'good' : 'primary'} sm" type="button" data-route="${i}">${S.route === i ? raw(`${ICON.check} Chosen`) : 'Make this one'}</button>
          </article>`)}</div>
      </section>

      ${route && S.shots ? html`
      <section class="card" aria-labelledby="h2s">
        <div class="card-h"><div><h2 class="h2" id="h2s">2 · ${T ? 'The moments' : 'The shots'}</h2><p>${T ? 'The moments of one unbroken take, in order' : "The director's shot list"}${S.by === 'ai' ? `${T ? '. Written' : ''} by ${payg('text') ? 'Claude' : toolName('text')}: check every line and claim` : ''}. The bible below goes into every frame and every filmed shot, so the people, place and product stay the same.</p></div>
          <button class="btn" type="button" data-act="reshoot">${raw(ICON.refresh)} Rewrite the ${T ? 'moments' : 'shots'}</button></div>
        <div class="grid" style="--min:240px;margin-bottom:16px">${['cast', 'location', 'product', 'look'].map((k) => html`
          <label class="field"><span>${{ cast: 'Cast', location: 'Location', product: 'Product', look: 'Look (grade, light, lens)' }[k]}</span><textarea rows="3" data-bible="${k}">${(S.bible || {})[k] || ''}</textarea></label>`)}</div>
        <div class="table-wrap"><table class="t" id="shotlist"><thead><tr><th style="width:44px">${T ? 'Part' : 'Shot'}</th><th style="width:70px">Secs</th><th style="width:150px">Camera</th><th>Action</th><th>Voice-over</th><th style="width:18%">On screen</th><th style="width:44px"><span class="sr">Remove</span></th></tr></thead>
          <tbody>${shots.map((x, i) => html`<tr data-i="${i}">
            <td>${i + 1}</td>
            <td><input type="number" min="2" max="8" step="0.5" value="${x.dur}" data-f="dur" aria-label="Seconds for shot ${i + 1}" style="width:64px;min-height:36px;padding:4px 8px"></td>
            <td><select data-f="size" aria-label="Shot size for shot ${i + 1}" style="margin-bottom:6px">${SIZES.map((k) => html`<option${x.size === k ? raw(' selected') : ''}>${k}</option>`)}</select>
                <select data-f="move" aria-label="Camera move for shot ${i + 1}">${MOVES.map((k) => html`<option${x.move === k ? raw(' selected') : ''}>${k}</option>`)}</select></td>
            <td><textarea rows="3" data-f="action" aria-label="Action in shot ${i + 1}">${x.action}</textarea></td>
            <td><textarea rows="3" data-f="vo" aria-label="Voice-over for shot ${i + 1}">${x.vo}</textarea></td>
            <td><input type="text" data-f="super" value="${x.super}" aria-label="On-screen words for shot ${i + 1}"></td>
            <td><button class="icon-btn" type="button" data-act="del" aria-label="Remove shot ${i + 1}">${raw(ICON.trash)}</button></td></tr>`)}
            <tr data-end="1"><td>End</td><td><input type="number" min="2" max="6" step="0.5" value="${S.end.dur}" data-e="dur" aria-label="Seconds for the end card" style="width:64px;min-height:36px;padding:4px 8px"></td>
              <td class="small muted">Logo end card</td>
              <td><input type="text" data-e="line" value="${S.end.line}" aria-label="End-card line" placeholder="End-card line (tagline)"></td>
              <td><textarea rows="2" data-e="vo" aria-label="Closing voice-over">${S.end.vo}</textarea></td>
              <td><input type="text" data-e="cta" value="${S.end.cta || ''}" aria-label="Call to action" placeholder="Website or call to action"></td><td></td></tr></tbody></table></div>
        <div class="row-between" style="margin-top:12px"><button class="btn sm" type="button" data-act="add">${raw(ICON.plus)} Add a ${T ? 'moment' : 'shot'}</button><span class="small muted" id="tot">Total ${total.toFixed(1)} s (aim for ${S.length} s)</span></div>
      </section>

      <section class="card" aria-labelledby="h3f">
        <div class="card-h"><div><h2 class="h2" id="h3f">3 · ${T ? 'The start frame' : 'Key frames'}</h2><p>${T ? 'The frame the take starts on: a brand photo when it really shows the first moment, otherwise an AI frame. Everything after it is filmed in one go.' : 'The first frame of each shot. A brand photo is used when it really shows the shot; otherwise an AI frame from the shot and the bible. Each shot is filmed from its frame.'}</p></div>
          ${framesDone < need.length ? html`<button class="btn primary" type="button" data-act="frames"${aiImagesOn() ? '' : raw(' disabled')}>${raw(ICON.spark)} Make ${T ? 'the start frame' : framesDone ? 'the missing frames' : 'all frames'}${payg('image') ? ` (about ${usd(frameCost)})` : ''}</button>` : html`<span class="tag ai">${raw(ICON.check)} ${T ? 'Start frame ready' : `All ${shots.length} frames ready`}</span>`}</div>
        <div class="grid" style="--min:230px" id="frames">${need.map((x, i) => html`<figure style="margin:0" data-fi="${i}">
          <div class="thumb plain" data-fr="${i}" style="aspect-ratio:16/9;padding:0;overflow:hidden;display:grid;place-items:center">${x.still ? '' : html`<span class="small muted">No frame yet</span>`}</div>
          <figcaption class="small" style="margin-top:6px"><b>${i + 1}.</b> ${x.size}, ${x.move.toLowerCase()} · ${x.dur} s${x.stillBy ? html` · <span class="muted">${{ ai: 'AI frame', photo: 'brand photo', upload: 'uploaded' }[x.stillBy] || ''}</span>` : ''}</figcaption>
          <div class="row" style="gap:6px;margin-top:6px"><button class="btn sm" type="button" data-act="frame"${aiImagesOn() ? '' : raw(' disabled')}>${raw(ICON.spark)} ${x.still ? 'New' : 'Make'} frame</button>
            ${B.photos.length ? html`<button class="btn sm" type="button" data-act="photo">Brand photo</button>` : ''}
            <button class="btn sm ghost" type="button" data-act="upframe">${raw(ICON.upload)} Upload</button></div>
        </figure>`)}</div>
      </section>

      ${T ? html`<section class="card" aria-labelledby="h4v">
        <div class="card-h"><div><h2 class="h2" id="h4v">4 · Filming</h2><p>${filmOn ? html`${parts.length > 1 ? 'Two halves: the second starts on the last frame of the first, so they join without a jump.' : 'The whole film in one unbroken take.'} ${st.video === 'payg' ? `Kling 4.0 at ${tier() === 'best' ? '1080p' : '720p'}, pay as you go. It can need 10 minutes or more; if the tab closes, press Film again and the same take is picked up.` : `You get the prompt and the start frame for your video tool (${toolName('video')}); bring the clip back.`} The logo end card comes after it.` : html`Choose a video tool under <a href="#/settings">Tools &amp; keys</a> to film.`} The 9:16 cutdown is reframed from the same footage.</p></div>
          ${takesLeft.length ? '' : html`<span class="tag ai">${raw(ICON.check)} Filmed</span>`}</div>
        <ol style="list-style:none;margin:0;padding:0;display:grid;gap:12px" id="filmrows">${parts.map((q, k) => { const t = S.takes[k] || {}; return html`
          <li data-part="${k}" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:16px;align-items:start;padding:12px;border:1px solid var(--sep);border-radius:var(--r-sm)">
            <div data-take="${k}" style="aspect-ratio:16/9;background:#000;border-radius:6px;overflow:hidden"></div>
            <div class="stack" style="gap:8px">
              <div class="row-between"><b class="small">${parts.length > 1 ? `${k ? 'Second' : 'First'} half` : 'One take'} · ${takeSecs(q.dur, S.film)} s</b>${t.clip ? html`<span class="tag ai">Filmed ${when(t.at)}</span>` : ''}</div>
              <p class="small muted" style="margin:0">${q.idx.map((i) => shots[i].action).join(' → ')}</p>
              ${t.clip && t.prompt && t.prompt !== takePrompt(B, S, q, k) ? html`<p class="small" style="margin:0;color:var(--warn,#b7791f)">The moments changed after filming: film it again to match.</p>` : ''}
              <div class="row" style="gap:6px">${filmOn ? html`<button class="btn ${t.clip ? '' : 'primary'} sm" type="button" data-act="filmtake">${raw(ICON.play)} ${t.job ? 'Pick up the take' : `${t.clip ? 'Film again' : 'Film'}${st.video === 'payg' ? ` (about ${usd(takeCost(q.dur))})` : ''}`}</button>` : ''}
                <button class="btn sm ghost" type="button" data-act="uptake">${raw(ICON.upload)} Upload a clip</button>
                ${t.clip ? html`<button class="btn sm ghost" type="button" data-act="untake">Remove the clip</button>` : ''}</div>
              <span class="small muted" data-ts="${k}"></span>
            </div></li>`; })}</ol>
      </section>` : html`<section class="card" aria-labelledby="h4v">
        <div class="card-h"><div><h2 class="h2" id="h4v">4 · Filming</h2><p>${filmOn ? (st.video === 'payg' ? html`Each shot is filmed from its key frame on ${tier() === 'best' ? 'Veo 3.1 (top quality)' : 'Veo 3.1 Fast (draft quality)'}, pay as you go, in 1 to 4 minutes. Shots are billed in 4, 6 or 8-second takes.` : html`Each shot gets a prompt and its start frame for your video tool (${toolName('video')}); bring the clip back.`) : html`Choose a video tool under <a href="#/settings">Tools &amp; keys</a> to film the shots.`} The 9:16 cutdown is reframed from the same footage.</p></div>
          ${filmOn && filmed < shots.length ? html`<button class="btn primary" type="button" data-act="filmall">${raw(ICON.play)} Film ${filmed ? 'the remaining' : 'all'} ${shots.length - filmed} shots${st.video === 'payg' ? ` (about ${usd(filmCost)})` : ''}</button>` : filmed ? html`<span class="tag ai">${raw(ICON.check)} ${filmed} of ${shots.length} filmed</span>` : ''}</div>
        <ol style="list-style:none;margin:0;padding:0;display:grid;gap:12px" id="filmrows">${shots.map((x, i) => html`
          <li data-vi="${i}" style="display:grid;grid-template-columns:200px 1fr;gap:16px;align-items:start;padding:12px;border:1px solid var(--sep);border-radius:var(--r-sm)">
            <div data-clip="${i}" style="aspect-ratio:16/9;background:#000;border-radius:6px;overflow:hidden"></div>
            <div class="stack" style="gap:8px">
              <div class="row-between"><b class="small">Shot ${i + 1} · ${x.dur} s</b>${x.clip ? html`<span class="tag ai">Filmed ${when(x.clipAt)}</span>` : ''}</div>
              <p class="small muted" style="margin:0">${x.action}</p>
              ${x.clip && x.clipPrompt && x.clipPrompt !== shotPrompt(B, S, x) ? html`<p class="small" style="margin:0;color:var(--warn,#b7791f)">The shot changed after filming: film it again to match.</p>` : ''}
              <div class="row" style="gap:6px">${filmOn ? html`<button class="btn sm" type="button" data-act="film">${raw(ICON.play)} ${x.clip ? 'Film again' : 'Film'}</button>` : ''}
                <button class="btn sm ghost" type="button" data-act="upclip">${raw(ICON.upload)} Upload a clip</button>
                ${x.clip ? html`<button class="btn sm ghost" type="button" data-act="unclip">Remove the clip</button>` : ''}</div>
              <span class="small muted" data-fs="${i}"></span>
            </div></li>`)}</ol>
      </section>`}

      <section class="card" aria-labelledby="h5s">
        <div class="card-h"><div><h2 class="h2" id="h5s">5 · Sound</h2><p>Voice-over from the list above${oneVoice() ? ', read in one go and cut at the pauses so it stays one voice' : ''}, and an instrumental track composed to the spot's length. The music dips under the voice automatically.</p></div></div>
        <div class="grid" style="--min:280px">
          <div class="stack">
            ${payg('voice') ? html`<label class="field"><span>Voice</span><select data-act-change="voice">${PAYG_VOICES.map(([k, l]) => html`<option value="${k}"${S.voice === k ? raw(' selected') : ''}>${l}</option>`)}${PAYG_VOICES.some(([k]) => k === S.voice) ? '' : html`<option value="${S.voice}" selected>Voice ID ${S.voice}</option>`}</select></label>
            <label class="field"><span>Or an ElevenLabs voice ID <span class="muted" style="font-weight:400">(e.g. a native Urdu voice from the ElevenLabs Voice Library)</span></span><input type="text" data-act-change="voiceid" placeholder="Paste the voice ID" value="${PAYG_VOICES.some(([k]) => k === S.voice) ? '' : S.voice}" spellcheck="false"></label>` : html`<p class="small muted">Voice: ${toolName('voice')}</p>`}
            <button class="btn" type="button" data-act="hearvo">${raw(ICON.play)} Hear the voice-over</button>
            ${oneVoice() && S.voTake ? html`<button class="btn ghost" type="button" data-act="newvo">${raw(ICON.refresh)} Record a new read</button>` : ''}
            <div id="voList" class="stack" style="gap:6px"></div>
          </div>
          <div class="stack">
            <label class="field"><span>Music brief</span><textarea rows="4" data-music="prompt">${(S.music && S.music.prompt) || route.music || ''}</textarea></label>
            <div class="row" style="gap:8px">
              ${payg('voice') ? html`<button class="btn primary" type="button" data-act="compose">${raw(ICON.spark)} ${S.music && S.music.by === 'ai' ? 'Compose again' : 'Compose the music'} (about ${usd(0.0025 * (S.length + 2))})</button>` : ''}
              <button class="btn" type="button" data-act="upmusic">${raw(ICON.upload)} Upload a licensed track</button>
              ${S.music && S.music.asset ? html`<button class="btn ghost" type="button" data-act="nomusic">Use the soft bed instead</button>` : ''}</div>
            <p class="small muted" style="margin:0">${S.music && S.music.asset ? (S.music.by === 'ai' ? `Composed by ElevenLabs Music ${when(S.music.at)}.` : `Your track: ${S.music.name || 'uploaded'}. Make sure it is licensed for this use.`) : 'Now: a soft bed made in this browser (a placeholder).'}</p>
            <div id="musicPlayer"></div>
          </div>
        </div>
      </section>

      <section class="card" aria-labelledby="h6c">
        <div class="card-h"><div><h2 class="h2" id="h6c">6 · Finish</h2><p>The cuts, built frame by frame into MP4 in this browser${canEncode() ? '' : ' (this browser records in real time: keep the tab in front)'}. ${T ? 'Until it is filmed, the start frame stands in.' : 'Shots not filmed yet show their key frame.'}</p></div>
          <button class="btn" type="button" data-act="pdf">${raw(ICON.down)} Treatment PDF</button></div>
        ${canEncode() || pickMime() ? '' : html`<div class="notice bad"><span><b>This browser cannot make video.</b> Open the studio in Chrome or Edge on a computer.</span></div>`}
        <div class="grid" style="--min:280px">${CUTS.map(([k, label, note]) => { const o = S.cuts[k]; return html`
          <div class="card flat" style="padding:16px" data-cut="${k}">
            <h3 class="h3" style="margin:0 0 4px">${label}</h3><p class="small muted" style="margin:0 0 10px">${note}</p>
            <div data-cutvid="${k}"></div>
            <div class="row" style="gap:8px;margin-top:8px"><button class="btn ${o ? '' : 'primary'} sm" type="button" data-act="build">${raw(ICON.play)} ${o ? 'Build again' : 'Build'}</button>
              ${o ? html`<button class="btn sm" type="button" data-act="dlcut">${raw(ICON.down)} Download ${extOf(o.mime).toUpperCase()}</button><span class="small muted">${o.W} × ${o.H} · ${Math.round(o.seconds)} s</span>` : ''}</div>
            <div class="progress" data-prog hidden style="margin-top:8px;height:8px;border-radius:4px;background:var(--fill);overflow:hidden"><div style="height:100%;width:0;background:var(--accent);transition:width .2s"></div></div>
            <span class="small muted" data-cs></span>
          </div>`; })}</div>
      </section>` : route ? html`<p class="muted"><span class="spin"></span> Writing the shots…</p>` : html`<div class="notice"><span>${raw(ICON.spark)}</span><span>Pick one of the three ideas to write the shot list.</span></div>`}
    </div>`);
  view.innerHTML = ''; view.append(root);

  if (route && !S.shots) { await chooseRoute(ctx, B, S, S.route); return render(view, ctx); }
  if (S.shots) { drawFrames(root, B, S); drawClips(root, S); drawCuts(root, S); drawMusic(root, S); }
  wire(root, view, ctx, B, S);
}

const CUTS = [['master', 'Master · 16:9', 'The full spot for TV, YouTube and the website. No captions.'],
  ['vertical', 'Cutdown · 9:16', 'Reels, TikTok and Shorts: the same film reframed, with captions.'],
  ['bumper', 'Bumper · 6 s', 'A 6-second ad: the hero shot and the end card, music only.']];

function dropTakes(S, from = 0) { S.takes.slice(from).forEach((t) => t && t.clip && deleteAsset(t.clip)); S.takes = S.takes.slice(0, from); }
async function chooseRoute(ctx, B, S, i) {
  S.route = i;
  const w = await writeShots(B, S.length, S.routes[i], isTake(S));
  dropTakes(S);
  for (const x of S.shots || []) { if (x.clip) deleteAsset(x.clip); if (x.still && x.stillBy !== 'photo') deleteAsset(x.still); }
  Object.assign(S, { by: w.by, bible: w.bible, shots: w.shots, end: w.end, cuts: {} });
  if (!S.music || S.music.by !== 'upload') S.music = { prompt: S.routes[i].music || '' };
  ctx.touch();
}

// ---------- drawing the parts that need pictures ----------
const filmScene = (S, x) => {
  if (!isTake(S)) return { kind: 'film', dur: x.dur, vo: x.vo, spec: { clip: x.clip || null, still: x.still || null, super: x.super } };
  const i = S.shots.indexOf(x), parts = takeParts(S), k = parts.findIndex((q) => q.idx.includes(i)), q = parts[k];
  return { kind: 'film', dur: x.dur, vo: x.vo, spec: { clip: (S.takes[k] && S.takes[k].clip) || null, takeAt: sumDur(S, q.idx.filter((j) => j < i)), still: x.still || S.shots[0].still || null, super: x.super } };
};
async function drawFrames(view, B, S) {
  for (let i = 0; i < S.shots.length; i++) {
    const x = S.shots[i], box = view.querySelector(`[data-fr="${i}"]`);
    if (!box || !x.still) continue;
    const c = await sceneStill(B, { kind: 'film', dur: x.dur, spec: { still: x.still, super: x.super } }, '16:9', i);
    c.style.width = '100%'; c.style.height = 'auto'; c.style.display = 'block'; box.innerHTML = ''; box.append(c);
  }
}
async function drawClips(view, S) {
  if (isTake(S)) {
    for (const box of view.querySelectorAll('[data-take]')) {
      const k = +box.dataset.take, t = S.takes[k], still = k ? null : S.shots[0].still;
      if (t && t.clip) box.innerHTML = `<video src="${esc(await assetURL(t.clip))}" muted loop playsinline controls preload="metadata" style="width:100%;height:100%;object-fit:cover" aria-label="Filmed take ${k + 1}"></video>`;
      else if (k) box.innerHTML = '<div class="small" style="height:100%;display:grid;place-items:center;padding:16px;text-align:center;color:#c9c9cf">Starts on the last frame of the first half</div>';
      else if (still) box.innerHTML = `<img alt="Start frame" src="${esc(await assetURL(still))}" style="width:100%;height:100%;object-fit:cover;opacity:.55">`;
    }
    return;
  }
  for (let i = 0; i < S.shots.length; i++) {
    const x = S.shots[i], box = view.querySelector(`[data-clip="${i}"]`);
    if (!box) continue;
    if (x.clip) { const u = await assetURL(x.clip); box.innerHTML = `<video src="${esc(u)}" muted loop playsinline controls preload="metadata" style="width:100%;height:100%;object-fit:cover" aria-label="Filmed shot ${i + 1}"></video>`; }
    else if (x.still) { const u = await assetURL(x.still); box.innerHTML = `<img alt="Key frame of shot ${i + 1}" src="${esc(u)}" style="width:100%;height:100%;object-fit:cover;opacity:.55">`; }
  }
}
async function drawCuts(view, S) {
  for (const [k] of CUTS) {
    const o = S.cuts[k], box = view.querySelector(`[data-cutvid="${k}"]`);
    if (!box || !o) continue;
    const u = await assetURL(o.asset);
    box.innerHTML = `<video controls playsinline src="${esc(u)}" style="width:100%;max-height:420px;border-radius:var(--r-sm);background:#000"></video>`;
  }
}
async function drawMusic(view, S) {
  const box = view.querySelector('#musicPlayer');
  if (!box || !S.music || !S.music.asset) return;
  box.innerHTML = `<audio controls src="${esc(await assetURL(S.music.asset))}" style="width:100%"></audio>`;
}

// ---------- jobs ----------
async function toFrame(blob) {   // any picture -> an exact 16:9 JPEG at 1920 x 1080, centred on its subject
  const im = await createImageBitmap(blob);
  const c = newCanvas(1920, 1080);
  cover(c.getContext('2d'), im, 0, 0, 1920, 1080);
  return canvasBlob(c, 'image/jpeg', 0.92);
}
async function setStill(ctx, x, blob, by, i) {
  if (x.still && x.stillBy !== 'photo') deleteAsset(x.still);
  x.still = await putAsset(ctx.p.id, await toFrame(blob), { kind: 'key-frame', name: `frame-${i + 1}.jpg` });
  x.stillBy = by;
}
async function aiFrame(ctx, B, S, i) {
  const x = S.shots[i];
  const blob = await aiImage(framePrompt(B, S, x), 1536, 1024, `Key frame for shot ${i + 1}`);
  await setStill(ctx, x, blob, 'ai', i);
}
async function photoFrame(ctx, x, photo, i) {
  const blob = await assetBlob(photo._asset);
  if (blob) await setStill(ctx, x, blob, 'photo', i);
}
async function makeFrames(ctx, B, S, say) {
  const want = S.shots.map((x, i) => (x.still || (isTake(S) && i) ? -1 : i)).filter((i) => i >= 0);
  if (!want.length) return;
  const brief = ctx.p.brief;
  let hit = want.map(() => -1);
  if (B.photos.length) {
    say('Looking for brand photos that show the shots…');
    if (canSee() && (brief.photos || []).some((ph) => ph.use !== false && !ph.checked)) {
      try { await vetPhotos(brief); } catch (e) { noteFallback(e); }
      for (const im of B.photos) { const ph = brief.photos.find((q) => q.asset === im._asset); if (ph) { im._about = ph.about || ''; if (ph.focus) im.focus = ph.focus; } }
    }
    try { hit = await matchPhotos(want.map((i) => ({ text: `${S.shots[i].action} ${S.shots[i].super}` })), B.photos, B.name); } catch (e) { noteFallback(e); }
  }
  let k = 0;
  for (let j = 0; j < want.length; j++) {
    const i = want[j];
    if (hit[j] >= 0) { await photoFrame(ctx, S.shots[i], B.photos[hit[j]], i); continue; }
    say(`Making key frame ${++k} (shot ${i + 1} of ${S.shots.length})…`);
    try { await aiFrame(ctx, B, S, i); } catch (e) { if (e.cancelled) break; toast(`Shot ${i + 1}: ${e.message}`, 'bad'); }
    ctx.save();
  }
}
async function filmOne(ctx, B, S, i, onStatus) {
  const x = S.shots[i], prompt = shotPrompt(B, S, x);
  const frame = x.still ? () => assetBlob(x.still) : null;
  const clip = getSettings().video === 'payg'
    ? await paygVideo({ prompt, format: '16:9', dur: x.dur, frame, onStatus })
    : await handoffVideo({ task: `Commercial · shot ${i + 1}`, prompt, format: '16:9', dur: x.dur, frame });
  if (x.clip) deleteAsset(x.clip);
  x.clip = await putAsset(ctx.p.id, clip, { kind: 'ai-clip', name: `shot-${i + 1}.${/webm/.test(clip.type) ? 'webm' : 'mp4'}` });
  x.clipAt = new Date().toISOString(); x.clipPrompt = prompt;
}
// 25 Dec: one part of a one-take film. The job is saved while it runs, so a closed tab does not lose a paid take.
async function filmTake(ctx, B, S, k, onStatus) {
  const part = takeParts(S)[k], t = S.takes[k] || (S.takes[k] = {}), prompt = takePrompt(B, S, part, k), dur = takeSecs(part.dur, S.film);
  let frame = null;
  if (k) {
    if (!(S.takes[k - 1] && S.takes[k - 1].clip)) throw new Error('Film the first half first: the second starts on its last frame');
    frame = async () => canvasBlob(await clipPoster(S.takes[k - 1].clip, 1e6), 'image/jpeg', 0.92);
  } else if (S.shots[0].still) frame = () => assetBlob(S.shots[0].still);
  const live = t.job && Date.now() - Date.parse(t.jobAt) < 24 * 3600e3 ? t.job : null;
  if (!live) t.jobPrompt = prompt;
  const clip = getSettings().video === 'payg'
    ? await paygVideo({ prompt, format: '16:9', dur, frame, take: true, job: live, onStatus, onJob: async (j) => { t.job = j; t.jobAt = j ? new Date().toISOString() : null; await ctx.save(); } })
    : await handoffVideo({ task: `Commercial · ${S.film === 'halves' ? `${k ? 'second' : 'first'} half` : 'one take'}`, prompt, format: '16:9', dur, frame });
  await setTake(ctx, S, k, clip, t.jobPrompt);
}
async function setTake(ctx, S, k, blob, prompt) {
  const old = S.takes[k] || {};
  if (old.clip) deleteAsset(old.clip);
  dropTakes(S, k + 1);   // a second half filmed from the old first half no longer joins
  S.takes[k] = { clip: await putAsset(ctx.p.id, blob, { kind: 'ai-clip', name: `take-${k + 1}.${/webm/.test(blob.type) ? 'webm' : 'mp4'}` }), prompt, at: new Date().toISOString() };
}
// 22 Dec (Faysal spot: "voice-over first 2 lines were good then it got worse"): Roman Urdu read by the voice as if it
// were English drifts. Before speaking, one small AI call writes each line in its own script (Urdu in Urdu script; English
// words, brand names and slogans kept as written) and names the language; cached per wording. Each line is then read with
// the lines either side (ElevenLabs previousText / nextText) and one seed per spot, so the voice stays the same person.
export async function spokenLines(S, lines) {
  const list = lines.map((x) => String(x || '').trim()).filter(Boolean), key = JSON.stringify(list);
  if (S.spoken && S.spoken.key === key) return S.spoken;
  let out = { key, lang: '', lines: list };
  if (list.length && list.some((x) => /[a-z]/i.test(x))) {
    try {
      const j = await aiText({ json: true, purpose: 'volume', task: 'Voice-over in its own script', maxTokens: 2000,
        system: 'You prepare commercial voice-over scripts for a text-to-speech voice.',
        prompt: `LINES: ${JSON.stringify(list)}\nName the main spoken language (ISO 639-1 code). If a line is in a non-English language written in Latin letters (for example Roman Urdu or Roman Hindi), rewrite it in that language's own script (Urdu in Urdu script) with exactly the same words. Keep English words, brand names, product names and English slogans exactly as written, in Latin letters. Do not translate, add or drop words. Return JSON {"lang": code, "lines": [one string per line, same order]}.` });
      if (j && Array.isArray(j.lines) && j.lines.length === list.length) out = { key, lang: /^[a-z]{2}$/.test(String(j.lang || '')) ? j.lang : '', lines: j.lines.map((x, k) => String(x || '').trim() || list[k]) };
    } catch (e) { if (!e.noAI) noteFallback(e); }
  }
  S.spoken = out;
  return out;
}
// one voice line (made once per wording, voice and neighbours: a rebuild does not pay again)
async function voBlob(ctx, S, line, i, sp) {
  const t = String(line || '').trim();
  if (!t) return null;
  const k = sp ? sp.key ? JSON.parse(sp.key).indexOf(t) : -1 : -1;
  const say = k >= 0 ? sp.lines[k] : t, prev = k > 0 ? sp.lines[k - 1] : '', next = k >= 0 && k < sp.lines.length - 1 ? sp.lines[k + 1] : '';
  const voice = payg('voice') ? S.voice || 'bella' : getSettings().voice;
  if (S.seed == null) S.seed = Math.floor(Math.random() * 1e9);
  const key = `${voice}|${say}|${prev}|${next}|${S.seed}`;
  if (S.voCache[key]) { const b = await assetBlob(S.voCache[key]); if (b) return b; }
  const b = payg('voice') ? await paygSpeech(say, S.voice, { prev, next, seed: S.seed, lang: sp && sp.lang }) : await speak(say, getSettings().edgeVoice, `Voice line ${i + 1}`);
  S.voCache[key] = await putAsset(ctx.p.id, b, { kind: 'voice', name: `vo-${i + 1}.mp3` });
  return b;
}
// 25 Dec: every line in ONE recording, cut at the pauses (votake.js), so the voice stays one person in one mood. Voices that
// are read by hand or free keep a file per line, and so does a recording whose pauses are not clear.
const oneVoice = () => ['payg', 'eleven'].includes(getSettings().voice);
async function voiceOver(ctx, S, lines, say = () => {}) {
  const sp = await spokenLines(S, lines), has = lines.map((x) => !!String(x || '').trim()), all = sp.lines.join('\n\n');
  if (oneVoice() && sp.lines.length > 1 && all.length <= 2400) {
    const key = `${payg('voice') ? S.voice || 'bella' : getSettings().elevenVoice}|${all}`;
    let blob = S.voTake && S.voTake.key === key ? await assetBlob(S.voTake.asset) : null;
    if (!blob) {
      say('Recording the voice-over in one take…');
      blob = payg('voice') ? await paygSpeech(all, S.voice) : await speak(all, '', 'Voice-over');
      if (S.voTake) deleteAsset(S.voTake.asset);
      S.voTake = { key, asset: await putAsset(ctx.p.id, blob, { kind: 'voice', name: 'voice-over.mp3' }), at: new Date().toISOString() };
      ctx.save();
    }
    const cut = await cutTake(blob, sp.lines);
    if (cut) { let k = 0; return { take: blob, blobs: has.map((h) => (h ? cut[k++] : null)) }; }
    toast('The pauses in this read are not clear, so the lines are read one by one. Record a new read to try again.');
  }
  const blobs = [];
  for (let i = 0; i < lines.length; i++) { say(`Voice line ${i + 1} of ${lines.length}…`); blobs.push(await voBlob(ctx, S, lines[i], i, sp)); }
  return { take: null, blobs };
}
function pieceOf(B, S, k) {
  const end = { kind: 'end', dur: S.end.dur || END_DUR, vo: S.end.vo, spec: { line: S.end.line, cta: S.end.cta } };
  const music = S.music && S.music.asset ? S.music.asset : 'pad';
  const base = { kind: 'spot', music, mood: personality(B.brief), xf: 0.12, voice: true };
  if (k === 'bumper') {
    const has = (x) => !!filmScene(S, x).spec.clip, hero = S.shots.find((x) => x.super && has(x)) || S.shots.find(has) || S.shots[0];
    return { ...base, format: '16:9', captions: false, voice: false, scenes: [{ ...filmScene(S, hero), dur: 3, vo: '' }, { ...end, dur: 3, vo: '' }] };
  }
  return { ...base, format: k === 'vertical' ? '9:16' : '16:9', captions: k === 'vertical', scenes: [...S.shots.map((x) => filmScene(S, x)), end] };
}
async function buildCut(ctx, B, S, k, box) {
  const prog = box.querySelector('[data-prog]'), bar = prog.firstElementChild, cs = box.querySelector('[data-cs]');
  prog.hidden = false;
  const piece = pieceOf(B, S, k);
  let voBlobs = [];
  if (piece.voice) {
    cs.textContent = 'Preparing the voice-over…';
    voBlobs = (await voiceOver(ctx, S, piece.scenes.map((x) => x.vo), (m) => { cs.textContent = m; })).blobs;
    ctx.save();
  }
  cs.textContent = canEncode() ? 'Building the video frame by frame…' : 'Recording: keep this tab in front';
  const r = await renderPiece(B, piece, { voBlobs, onProgress: (q) => { bar.style.width = `${Math.round(q * 100)}%`; } });
  if (S.cuts[k]) deleteAsset(S.cuts[k].asset);
  S.cuts[k] = { asset: await putAsset(ctx.p.id, r.blob, { kind: 'video', name: `${k}.${extOf(r.mime)}` }), mime: r.mime, seconds: r.seconds, W: r.W, H: r.H, at: new Date().toISOString() };
}

// ---------- events ----------
function wire(root, host, ctx, B, S) {
  const view = root;
  const again = () => render(host, ctx);
  let tmr;
  const later = () => { clearTimeout(tmr); tmr = setTimeout(() => { ctx.save(); }, 700); };
  view.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.bible) { S.bible[t.dataset.bible] = t.value; ctx.touch(); return later(); }
    if (t.dataset.music) { S.music = { ...(S.music || {}), prompt: t.value }; return later(); }
    if (t.dataset.e) { S.end[t.dataset.e] = t.dataset.e === 'dur' ? Math.max(2, Math.min(6, +t.value || END_DUR)) : t.value; ctx.touch(); return later(); }
    const tr = t.closest('tr[data-i]'); if (!tr || !t.dataset.f) return;
    const x = S.shots[+tr.dataset.i], f = t.dataset.f;
    x[f] = f === 'dur' ? Math.max(2, Math.min(8, +t.value || 3)) : t.value;
    ctx.touch(); later();
    const tot = $('#tot'); if (tot) tot.textContent = `Total ${(S.shots.reduce((a, s) => a + s.dur, 0) + S.end.dur).toFixed(1)} s (aim for ${S.length} s)`;
  });
  view.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.actChange === 'voice') { S.voice = t.value; ctx.touch(); ctx.save(); return; }
    if (t.dataset.actChange === 'voiceid') { const v = t.value.trim(); if (!v) { S.voice = getSettings().payVoice || 'bella'; } else if (/^[A-Za-z0-9]{16,32}$/.test(v)) S.voice = v; else { toast('That does not look like an ElevenLabs voice ID (16 to 32 letters and numbers)', 'bad'); return; } ctx.touch(); ctx.save(); return again(); }
    if (t.dataset.f === 'size' || t.dataset.f === 'move') { const x = S.shots[+t.closest('tr').dataset.i]; x[t.dataset.f] = t.value; ctx.touch(); ctx.save(); }
  });
  view.addEventListener('click', async (e) => {
    const lenB = e.target.closest('[data-len]');
    if (lenB) {
      if (+lenB.dataset.len === +S.length) return;
      if (S.shots && !(await confirmDialog('Change the length?', 'The shot list is written again for the new length. Filmed shots of the old list are removed.', 'Change'))) return;
      S.length = +lenB.dataset.len; S.routes = null; S.route = null; S.shots = null; ctx.touch(); return again();
    }
    const fb = e.target.closest('[data-film]');
    if (fb) {
      const k = fb.dataset.film, rewrite = S.shots && isTake({ film: k }) !== isTake(S), made = S.takes.some((t) => t && (t.clip || t.job)) || (S.shots || []).some((x) => x.clip);
      if (k === S.film) return;
      if ((rewrite || made) && !(await confirmDialog('Change how it is filmed?', `${rewrite ? 'The list is written again to suit. ' : ''}${made ? 'What was filmed so far is removed.' : ''}`, 'Change'))) return;
      S.film = k;
      if (rewrite) { fb.innerHTML = '<span class="spin"></span> Writing…'; try { await chooseRoute(ctx, B, S, S.route); } catch (err) { toast(err.message, 'bad'); } } else dropTakes(S);
      ctx.touch(); ctx.save(); return again();
    }
    const rb = e.target.closest('[data-route]');
    if (rb) {
      const i = +rb.dataset.route;
      if (S.route === i) return;
      if (S.shots && (S.shots.some((x) => x.clip || x.still) || S.takes.some((t) => t && (t.clip || t.job))) && !(await confirmDialog('Make this idea instead?', 'A new shot list is written; the frames and filmed shots of the current one are removed.', 'Make this one'))) return;
      rb.disabled = true; rb.innerHTML = '<span class="spin"></span> Writing the shots…';
      try { await chooseRoute(ctx, B, S, i); } catch (err) { toast(err.message, 'bad'); }
      return again();
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act, row = b.closest('[data-i],[data-fi],[data-vi]');
    const i = row ? +(row.dataset.i ?? row.dataset.fi ?? row.dataset.vi) : -1;
    const busy = (label) => { b.disabled = true; b.innerHTML = `<span class="spin"></span> ${esc(label)}`; };
    try {
      if (a === 'routes') { busy('Writing…'); S.routes = await writeRoutes(B, S.length, S.routes.map((r) => r.title)); S.route = null; ctx.touch(); return again(); }
      if (a === 'reshoot') {
        if ((S.shots.some((x) => x.clip) || S.takes.some((t) => t && (t.clip || t.job))) && !(await confirmDialog('Rewrite the shots?', 'The filmed shots of this list are removed.', 'Rewrite'))) return;
        busy('Writing…'); await chooseRoute(ctx, B, S, S.route); return again();
      }
      if (a === 'add') { S.shots.push(cleanShot({ dur: 3, size: 'Close-up', move: 'Slow push in', action: '' })); ctx.touch(); return again(); }
      if (a === 'del') {
        if (S.shots.length <= 2) return toast('A commercial needs at least two shots', 'bad');
        const [x] = S.shots.splice(i, 1); if (x.clip) deleteAsset(x.clip); ctx.touch(); return again();
      }
      if (a === 'frames') { busy('Starting…'); await makeFrames(ctx, B, S, (m) => { b.innerHTML = `<span class="spin"></span> ${esc(m)}`; }); ctx.touch(); return again(); }
      if (a === 'frame') { busy('Making…'); await aiFrame(ctx, B, S, i); ctx.touch(); return again(); }
      if (a === 'photo') { const ph = await pickPhoto(B); if (ph) { await photoFrame(ctx, S.shots[i], ph, i); ctx.touch(); return again(); } return; }
      if (a === 'upframe') { const f = await pickFile('image/*'); if (f) { await setStill(ctx, S.shots[i], f, 'upload', i); ctx.touch(); return again(); } return; }
      if (a === 'filmtake' || a === 'uptake' || a === 'untake') {
        const k = +b.closest('[data-part]').dataset.part, t = S.takes[k] || {}, part = takeParts(S)[k];
        if (a === 'untake') { dropTakes(S, k); ctx.touch(); return again(); }
        if (a === 'uptake') { const f = await pickFile('video/*'); if (!f) return; await setTake(ctx, S, k, f, takePrompt(B, S, part, k)); ctx.touch(); return again(); }
        const paid = getSettings().video === 'payg';
        if (!k && !S.shots[0].still) return toast('Make the start frame first (part 3): the take is filmed from it', 'bad');
        if (paid && !t.job && !(await confirmDialog(S.film === 'halves' ? `Film the ${k ? 'second' : 'first'} half?` : 'Film the whole take?', `About ${usd(takeSecs(part.dur, S.film) * TAKE_RATE[tier()])} on Kling 4.0 for ${takeSecs(part.dur, S.film)} seconds, pay as you go. It is one take, so a change later means filming ${S.film === 'halves' ? 'that half' : 'all of it'} again.`, 'Film'))) return;
        busy('Filming…');
        const out = view.querySelector(`[data-ts="${k}"]`);
        await filmTake(ctx, B, S, k, (m) => { if (out) out.textContent = m; });
        ctx.touch(); toast('Filmed', 'good'); return again();
      }
      if (a === 'film') {
        if (getSettings().video === 'payg' && !(await confirmDialog(`Film shot ${i + 1}?`, `About ${usd(billed(S.shots[i].dur) * FILM_RATE[tier()])} on ${tier() === 'best' ? 'Veo 3.1' : 'Veo 3.1 Fast'}, pay as you go.`, 'Film'))) return;
        if (!S.shots[i].still) toast('No key frame: the shot is filmed from the words alone. Make a frame first for better continuity.');
        busy('Filming…');
        const out = view.querySelector(`[data-fs="${i}"]`);
        await filmOne(ctx, B, S, i, (m) => { if (out) out.textContent = m; });
        ctx.touch(); return again();
      }
      if (a === 'filmall') {
        const todo = S.shots.map((x, k) => (x.clip ? -1 : k)).filter((k) => k >= 0);
        const cost = todo.reduce((s, k) => s + billed(S.shots[k].dur), 0) * FILM_RATE[tier()];
        if (getSettings().video === 'payg' && !(await confirmDialog(`Film ${todo.length} shots?`, `About ${usd(cost)} on ${tier() === 'best' ? 'Veo 3.1 (top quality)' : 'Veo 3.1 Fast'}, pay as you go. Three shots film at a time; each takes 1 to 4 minutes. Keep this tab open.${S.shots.some((x) => !x.still) ? ' Shots without a key frame are filmed from the words alone.' : ''}`, 'Film them'))) return;
        busy('Filming…');
        let done = 0, failed = 0;
        const next = async () => {
          for (let k = todo.shift(); k != null; k = todo.shift()) {
            const out = view.querySelector(`[data-fs="${k}"]`);
            try { await filmOne(ctx, B, S, k, (m) => { if (out) out.textContent = m; }); done++; ctx.save(); if (out) out.textContent = 'Filmed.'; drawClips(view, S); }
            catch (err) { failed++; if (out) out.textContent = `Not filmed: ${err.message}`; if (err.cancelled) { todo.length = 0; } }
            b.innerHTML = `<span class="spin"></span> Filming… ${done} done${failed ? `, ${failed} failed` : ''}`;
          }
        };
        await Promise.all([next(), next(), next()].slice(0, getSettings().video === 'payg' ? 3 : 1));
        ctx.touch();
        toast(failed ? `${done} shots filmed, ${failed} failed: film those again` : `All ${done} shots filmed`, failed ? 'bad' : 'good');
        return again();
      }
      if (a === 'upclip') { const f = await pickFile('video/*'); if (f) { const x = S.shots[i]; if (x.clip) deleteAsset(x.clip); x.clip = await putAsset(ctx.p.id, f, { kind: 'clip', name: f.name }); x.clipAt = new Date().toISOString(); x.clipPrompt = shotPrompt(B, S, x); ctx.touch(); return again(); } return; }
      if (a === 'unclip') { const x = S.shots[i]; deleteAsset(x.clip); x.clip = null; x.clipPrompt = null; ctx.touch(); return again(); }
      if (a === 'newvo' && S.voTake) { deleteAsset(S.voTake.asset); S.voTake = null; }
      if (a === 'hearvo' || a === 'newvo') {
        busy('Making the voice-over…');
        const lines = [...S.shots.map((x) => x.vo), S.end.vo];
        const v = await voiceOver(ctx, S, lines), urls = v.blobs.map((bl, k) => (bl ? [k, URL.createObjectURL(bl)] : null)).filter(Boolean);
        if (v.take) urls.unshift([-1, URL.createObjectURL(v.take)]);
        ctx.save();
        $('#voList').innerHTML = urls.map(([k, u]) => `<div class="row" style="gap:8px"><span class="small" style="width:56px">${k < 0 ? 'All' : k < S.shots.length ? `${isTake(S) ? 'Part' : 'Shot'} ${k + 1}` : 'End'}</span><audio controls src="${u}" style="flex:1;height:36px"></audio></div>`).join('');
        b.disabled = false; b.innerHTML = a === 'newvo' ? `${ICON.refresh} Record a new read` : `${ICON.play} Hear the voice-over`;
        return;
      }
      if (a === 'compose') {
        const prompt = String((S.music && S.music.prompt) || '').trim();
        if (!prompt) return toast('Write the music brief first', 'bad');
        busy('Composing (about a minute)…');
        const blob = await paygMusic(`${prompt}. Instrumental, made for a ${S.length}-second commercial: room for a voice-over, a clear ending on the last second.`, S.length + 2);
        if (S.music && S.music.asset) deleteAsset(S.music.asset);
        S.music = { prompt, by: 'ai', asset: await putAsset(ctx.p.id, blob, { kind: 'music', name: 'music.mp3' }), at: new Date().toISOString() };
        ctx.touch(); return again();
      }
      if (a === 'upmusic') { const f = await pickFile('audio/*'); if (f) { if (S.music && S.music.asset && S.music.by === 'ai') deleteAsset(S.music.asset); S.music = { ...(S.music || {}), by: 'upload', name: f.name, asset: await putAsset(ctx.p.id, f, { kind: 'music', name: f.name }) }; toast('Music added: make sure the track is licensed for this use'); ctx.touch(); return again(); } return; }
      if (a === 'nomusic') { S.music = { prompt: S.music.prompt }; ctx.touch(); return again(); }
      if (a === 'build') {
        const k = b.closest('[data-cut]').dataset.cut;
        busy('Building…');
        await buildCut(ctx, B, S, k, b.closest('[data-cut]'));
        ctx.save(); toast('Built', 'good'); return again();
      }
      if (a === 'dlcut') { const k = b.closest('[data-cut]').dataset.cut, o = S.cuts[k]; download(await assetBlob(o.asset), `${slug(B.name)}-${S.length}s-${k}.${extOf(o.mime)}`); return; }
      if (a === 'pdf') { busy('Making the PDF…'); download(await treatmentPDF(B, S), `${slug(B.name)}-${S.length}s-treatment.pdf`); b.disabled = false; b.innerHTML = `${ICON.down} Treatment PDF`; return; }
    } catch (err) {
      if (!err.cancelled) console.error(err);
      toast(err.message, err.cancelled ? '' : 'bad');
      ctx.save(); again();
    }
  });
}

async function pickPhoto(B) {
  const { openDialog } = await import('./util.js');
  const urls = await Promise.all(B.photos.map((ph) => assetURL(ph._asset)));
  let pick = -1;
  const r = await openDialog({ title: 'Brand photo as the key frame', wide: true,
    body: html`<p class="muted small">Real product and place photos keep the film true to the brand.</p><div class="photo-grid" id="pp">${B.photos.map((ph, i) => html`<button type="button" class="photo" data-i="${i}" aria-pressed="false"><img alt="Brand photo ${i + 1}" src="${urls[i]}"><span class="badge">${raw(ICON.check)}</span></button>`)}</div>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'Use', value: 'ok', primary: true }],
    onOpen(d) { d.querySelector('#pp').onclick = (e) => { const x = e.target.closest('[data-i]'); if (!x) return; pick = +x.dataset.i; d.querySelectorAll('.photo').forEach((y) => y.setAttribute('aria-pressed', String(y === x))); }; } });
  return r === 'ok' && pick >= 0 ? B.photos[pick] : null;
}

// ---------- the treatment PDF: the idea, the bible and the storyboard with the shot list ----------
async function treatmentPDF(B, S) {
  const r = S.routes[S.route], P = B.P, F = B.F, PT = 0.3528;
  const stills = [];
  for (let i = 0; i < S.shots.length; i++) stills.push(await sceneStill(B, filmScene(S, S.shots[i]), '16:9', i));
  const endStill = await sceneStill(B, { kind: 'end', dur: 3.5, spec: { line: S.end.line, cta: S.end.cta } }, '16:9');
  const pages = [(c, { w, h }) => {
    c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
    c.fillStyle = P.primary; c.fillRect(0, 0, 8, h);
    text(c, `${B.name} · ${S.length}-second commercial`, 22, 18, { fam: F.b, size: 10 * PT, weight: 700, color: P.muted, tracking: 0.08 });
    let y = 26 + text(c, r.title, 22, 26, { fam: F.h, size: 30 * PT, weight: 700, color: P.ink, maxW: w - 130, maxLines: 2 }).h + 4;
    y += text(c, r.logline, 22, y, { fam: F.b, size: 13 * PT, color: P.ink, maxW: w - 130, lh: 1.35, maxLines: 3 }).h + 6;
    const rows = [['Opens on', r.hook], ['Story', r.beats.map((x, i) => `${i + 1}. ${x}`).join('   ')], ['Tone', r.tone], ['Look', (S.bible && S.bible.look) || r.look], ['Cast', (S.bible && S.bible.cast) || r.cast], ['Location', S.bible && S.bible.location], ['Product', S.bible && S.bible.product], ['Music', (S.music && S.music.prompt) || r.music], ['Why it works', r.why]];
    for (const [k, v] of rows) {
      if (!v) continue;
      text(c, k.toUpperCase(), 22, y, { fam: F.b, size: 7 * PT, weight: 700, color: P.primary, tracking: 0.1 });
      y += text(c, v, 62, y - 0.5, { fam: F.b, size: 9 * PT, color: P.ink, maxW: y < 66 ? w - 172 : w - 84, lh: 1.35, maxLines: 4 }).h + 3.5;   // beside the frame picture, then full width
    }
    c.drawImage(stills[0], w - 98, 18, 76, 76 * 9 / 16);
  }];
  const all = [...S.shots.map((x, i) => ({ x, i, img: stills[i] })), { x: { dur: S.end.dur, size: 'End card', move: '', action: `Logo${S.end.line ? `, "${S.end.line}"` : ''}${S.end.cta ? `, ${S.end.cta}` : ''}`, vo: S.end.vo, super: '' }, i: S.shots.length, img: endStill, end: true }];
  for (let p0 = 0; p0 < all.length; p0 += 6) {
    pages.push((c, { w, h }) => {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      text(c, `${B.name}: ${r.title} · storyboard`, 16, 10, { fam: F.h, size: 13 * PT, weight: 700, color: P.ink, maxW: w - 32, maxLines: 1 });
      all.slice(p0, p0 + 6).forEach((q, j) => {
        const col = j % 3, row = Math.floor(j / 3), cw = (w - 32 - 16) / 3, x0 = 16 + col * (cw + 8), y0 = 20 + row * 93, fh = cw * 9 / 16;
        c.drawImage(q.img, x0, y0, cw, fh);
        c.strokeStyle = '#DDDDDD'; c.lineWidth = 0.3; c.strokeRect(x0, y0, cw, fh);
        let y = y0 + fh + 3;
        y += text(c, `${q.end ? 'End' : q.i + 1} · ${q.x.dur} s${q.end ? '' : ` · ${q.x.size}, ${q.x.move.toLowerCase()}`}`, x0, y, { fam: F.b, size: 8 * PT, weight: 700, color: P.primary, maxW: cw, maxLines: 1 }).h + 1.5;
        y += text(c, q.x.action || '—', x0, y, { fam: F.b, size: 7.5 * PT, color: P.ink, maxW: cw, lh: 1.3, maxLines: 3 }).h + 1.5;
        if (q.x.vo) y += text(c, `VO: ${q.x.vo}`, x0, y, { fam: F.b, size: 7.5 * PT, color: P.muted, maxW: cw, lh: 1.3, maxLines: 3 }).h + 1;
        if (q.x.super) text(c, `On screen: ${q.x.super}`, x0, y, { fam: F.b, size: 7.5 * PT, weight: 700, color: P.ink, maxW: cw, maxLines: 1 });
      });
      text(c, `${isTake(S) ? 'One unbroken take: frames show its moments.' : 'Frames are the key frames each shot is filmed from.'} Logo and on-screen words are added by Epical, never generated in the footage.`, 16, h - 7, { fam: F.b, size: 6.5 * PT, color: P.muted, maxW: w - 32 });
    });
  }
  return pagesPDF(pages, { w: 297, h: 210, dpi: 150, title: `${B.name} ${S.length}s treatment` });
}

export async function files(ctx) {
  const S = ensure(ctx.p), out = [];
  if (!S.shots) return [{ name: 'README.txt', data: 'No commercial yet. Open the Commercial step, pick an idea and make it.' }];
  const B = await brandContext(ctx.p), n = slug(B.name);
  out.push({ name: `${n}-${S.length}s-treatment.pdf`, data: await treatmentPDF(B, S) });
  out.push({ name: `${n}-${S.length}s-shot-list.txt`, data: textBlob(`${S.routes[S.route].title}\n${S.routes[S.route].logline}\n\n${S.shots.map((x, i) => `${i + 1}. [${x.dur}s] ${x.size}, ${x.move}\n   SEE: ${x.action}\n   HEAR: ${x.vo || '—'}${x.super ? `\n   ON SCREEN: ${x.super}` : ''}`).join('\n\n')}\n\nEND [${S.end.dur}s] ${S.end.line || ''}\n   HEAR: ${S.end.vo || '—'}`) });
  for (const [k] of CUTS) { const o = S.cuts[k]; if (!o) continue; const bl = await assetBlob(o.asset); if (bl) out.push({ name: `${n}-${S.length}s-${k}.${extOf(o.mime)}`, data: bl }); }
  if (S.music && S.music.asset) { const bl = await assetBlob(S.music.asset); if (bl) out.push({ name: `${n}-music.${/wav/.test(bl.type) ? 'wav' : 'mp3'}`, data: bl }); }
  for (let i = 0; i < S.shots.length; i++) { const x = S.shots[i]; if (!x.clip) continue; const bl = await assetBlob(x.clip); if (bl) out.push({ name: `rushes/shot-${String(i + 1).padStart(2, '0')}.${/webm/.test(bl.type) ? 'webm' : 'mp4'}`, data: bl }); }
  for (let k = 0; k < S.takes.length; k++) { const t = S.takes[k], bl = t && t.clip && await assetBlob(t.clip); if (bl) out.push({ name: `rushes/take-${k + 1}.${/webm/.test(bl.type) ? 'webm' : 'mp4'}`, data: bl }); }
  return out;
}
