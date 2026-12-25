// The motion renderer: scenes drawn on a canvas, built frame by frame into an MP4 (or recorded live) with voice-over, music and captions.
import { newCanvas } from './util.js';
import { assetBlob, assetImage } from './store.js';
import { text, fit, contain, cover, device, mix, rgba, logoOn, rr, onColor, contrast, lum } from './kit.js';
import { drawPost, postPhoto } from './posts.js';
import { speak } from './providers.js';

export const FORMATS = { '16:9': { W: 1920, H: 1080, label: 'Landscape 16:9' }, '9:16': { W: 1080, H: 1920, label: 'Vertical 9:16' }, '1:1': { W: 1080, H: 1080, label: 'Square 1:1' } };
export const XF = 0.4; // crossfade between scenes, seconds
const FPS = 30;

export function pickMime() {
  const opts = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  return (window.MediaRecorder && opts.find((m) => MediaRecorder.isTypeSupported(m))) || '';
}
export const extOf = (mime) => (/mp4/.test(mime) ? 'mp4' : 'webm');

// ---------- filmed clips (made in the team's video subscription, dropped back in) ----------
// A clip stands in for the scene's picture: a muted <video> drawn frame by frame, so the layout, words and logo stay ours.
export async function clipVideo(id) {
  const blob = await assetBlob(id);
  if (!blob) return null;
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.src = URL.createObjectURL(blob);
  try {
    await new Promise((ok, no) => {
      const t = setTimeout(() => no(new Error('A filmed clip took too long to load')), 20000);
      v.onloadeddata = () => { clearTimeout(t); ok(); };
      v.onerror = () => { clearTimeout(t); no(new Error('A filmed clip cannot be played in this browser: bring it back as MP4')); };
    });
  } catch (e) { URL.revokeObjectURL(v.src); throw e; }
  v.width = v.videoWidth; v.height = v.videoHeight; // cover()/contain() read width and height
  return v;
}
const posters = new Map();
// One still frame of a clip, for storyboards and scene thumbnails.
// at: seconds into the clip (a moment of a one-take film); without it, near the start.
export function clipPoster(id, at = null) {
  if (!id) return Promise.resolve(null);
  const key = at == null ? id : `${id}@${at.toFixed(1)}`;
  if (!posters.has(key)) posters.set(key, (async () => {
    const v = await clipVideo(id);
    if (!v) return null;
    try {
      await new Promise((ok) => { v.onseeked = ok; v.currentTime = at == null ? Math.min(0.8, (v.duration || 2) / 2) : Math.max(0, Math.min((v.duration || 2) - 0.1, at)); setTimeout(ok, 4000); });
      const c = newCanvas(v.videoWidth, v.videoHeight);
      c.getContext('2d').drawImage(v, 0, 0);
      return c;
    } finally { URL.revokeObjectURL(v.src); v.removeAttribute('src'); }
  })().catch(() => null));
  return posters.get(key);
}
const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const easeIO = (x) => { x = Math.min(1, Math.max(0, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };

// ---------- the special scenes ----------
function drawSting(ctx, B, W, H, t, dur) {
  const P = B.P, min = Math.min(W, H);
  ctx.fillStyle = P.primary; ctx.fillRect(0, 0, W, H);
  const k = easeIO(t / 1.4);
  ctx.save();
  ctx.globalAlpha = 0.9 * k;
  const s = 0.7 + 0.3 * k;
  ctx.translate(W / 2, H / 2); ctx.scale(s, s); ctx.rotate((1 - k) * -0.2); ctx.translate(-W / 2, -H / 2);
  device(ctx, B.device, 0, 0, W, H, [mix(P.primary, P.onPrimary, 0.12), mix(P.primary, P.accent, 0.5)], 1, 2);
  ctx.restore();
  const lk = ease((t - 0.5) / 0.9);
  ctx.save();
  ctx.globalAlpha = lk;
  const ls = 0.88 + 0.12 * lk;
  const lw = W * (W > H ? 0.42 : 0.66), lh = min * 0.26;
  ctx.translate(W / 2, H / 2); ctx.scale(ls, ls); ctx.translate(-W / 2, -H / 2);
  const r = contain(ctx, logoOn(B, P.primary), (W - lw) / 2, (H - lh) / 2 - (B.brief.tagline ? min * 0.04 : 0), lw, lh);
  ctx.restore();
  if (B.brief.tagline) {
    const tk = ease((t - 1.5) / 0.7);
    ctx.save(); ctx.globalAlpha = tk;
    const size = fit(ctx, B.brief.tagline, { fam: B.F.b, weight: 600, max: min * 0.045, min: min * 0.022, maxW: W * 0.8, maxH: min * 0.1, maxLines: 2 });
    text(ctx, B.brief.tagline, W / 2, r.y + r.h + min * 0.05 + (1 - tk) * min * 0.02, { fam: B.F.b, size, weight: 600, color: P.onPrimary, align: 'center', maxW: W * 0.8, maxLines: 2 });
    ctx.restore();
  }
  const out = ease((t - (dur - 0.5)) / 0.5);
  if (out > 0) { ctx.fillStyle = rgba(P.primary, out * 0.0); ctx.fillRect(0, 0, W, H); }
}
export function drawEnd(ctx, B, W, H, t, spec = {}) {
  const P = B.P, min = Math.min(W, H), b = B.brief;
  ctx.fillStyle = P.paper; ctx.fillRect(0, 0, W, H);
  device(ctx, B.device, 0, H * 0.62, W, H * 0.38, [mix(P.paper, P.primary, 0.14), mix(P.paper, P.accent, 0.3)], ease(t / 0.6));
  const k = ease((t - 0.15) / 0.6);
  ctx.save(); ctx.globalAlpha = k;
  const lw = W * (W > H ? 0.36 : 0.62), lh = min * 0.2;
  const r = contain(ctx, logoOn(B, P.paper), (W - lw) / 2, H * (W > H ? 0.2 : 0.26), lw, lh);
  ctx.restore();
  let y = r.y + r.h + min * 0.06;
  const line = spec.line || b.tagline || '';
  if (line) {
    const k2 = ease((t - 0.5) / 0.6);
    ctx.save(); ctx.globalAlpha = k2;
    const size = fit(ctx, line, { fam: B.F.h, weight: 700, max: min * 0.065, min: min * 0.03, maxW: W * 0.8, maxH: min * 0.16, maxLines: 2 });
    y += text(ctx, line, W / 2, y, { fam: B.F.h, size, weight: 700, color: P.ink, align: 'center', maxW: W * 0.8, maxLines: 2 }).h + min * 0.04;
    ctx.restore();
  }
  const cta = spec.cta || String((b.contact && b.contact.website) || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '') || (b.contact && b.contact.phone) || '';
  if (cta) {
    const k3 = ease((t - 0.8) / 0.6);
    ctx.save(); ctx.globalAlpha = k3;
    const s = min * 0.036;
    ctx.font = `700 ${s}px ${B.F.b}`;
    const tw = Math.min(W * 0.8, ctx.measureText(cta).width + s * 2.6);
    const bg = contrast(P.primary, P.paper) >= 3 ? P.primary : P.ink;
    ctx.fillStyle = bg; rr(ctx, (W - tw) / 2, y, tw, s * 2.4, s * 1.2); ctx.fill();
    text(ctx, cta, W / 2, y + s * 0.72, { fam: B.F.b, size: s, weight: 700, color: onColor(bg, P.ink), align: 'center', maxW: tw - s, maxLines: 1 });
    ctx.restore();
  }
}
// 21 Dec (commercial-only studio): a filmed shot, full frame. The clip (or, before filming, its key frame with a slow push
// in), a light vignette, and the on-screen words as a lower third in the brand's heading font with a short brand-colour bar.
function drawFilm(ctx, B, W, H, local, s) {
  const P = B.P, min = Math.min(W, H);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (s.img) cover(ctx, s.img, 0, 0, W, H, s.vid ? 1 : 1 + 0.05 * easeIO(local / Math.max(1, s.dur)));
  const g = ctx.createRadialGradient(W / 2, H / 2, min * 0.38, W / 2, H / 2, Math.hypot(W, H) / 2);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.26)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const words = String((s.spec && s.spec.super) || '').trim();
  if (!words) return;
  const a = Math.max(0, Math.min(ease((local - 0.35) / 0.5), (s.dur - local) / 0.3, 1));
  if (a <= 0) return;
  const wide = W > H, size = min * (wide ? 0.058 : 0.064), x = W * (wide ? 0.065 : 0.08), maxW = W * (wide ? 0.62 : 0.84);
  const top = H * (wide ? 0.7 : 0.66), dy = (1 - a) * min * 0.025;
  ctx.save(); ctx.globalAlpha = a;
  const sh = ctx.createLinearGradient(0, H * 0.5, 0, H);
  sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.5)');
  ctx.fillStyle = sh; ctx.fillRect(0, H * 0.5, W, H * 0.5);
  const bar = lum(P.primary) > 0.06 && lum(P.primary) < 0.85 ? P.primary : (P.accent || P.primary);
  ctx.fillStyle = bar; ctx.fillRect(x, top - size * 0.55 + dy, size * 1.5, Math.max(4, size * 0.11));
  ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = size * 0.4;
  text(ctx, words, x, top + dy, { fam: B.F.h, size, weight: 700, color: '#FFFFFF', maxW, maxLines: 2, lh: 1.12 });
  ctx.restore();
}
function drawCaption(ctx, B, W, H, str, a, top = H) {
  // the band under the picture, in the brand's darkest colour; the words centred in it
  if (top < H) { ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = B.P.ink || '#0C0C0E'; ctx.fillRect(0, top, W, H - top); ctx.restore(); }
  if (!str || a <= 0) return;
  const min = Math.min(W, H), size = min * (W > H ? 0.038 : 0.042);
  const maxW = W * 0.84;
  ctx.save(); ctx.globalAlpha = a;
  ctx.font = `600 ${size}px ${B.F.b}`;
  const words = str.split(/\s+/); const lines = []; let line = '';
  words.forEach((w) => { const t = line ? `${line} ${w}` : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; });
  if (line) lines.push(line);
  const show = lines.slice(-2), lh = size * 1.3;
  const bh = show.length * lh + size * 0.6;
  const y = top < H ? top + (H - top - bh) / 2 : H * (W > H ? 0.86 : 0.74) - bh;
  ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  show.forEach((l, i) => ctx.fillText(l, W / 2, y + size * 0.3 + i * lh + size * 0.1));
  ctx.restore();
}
// Caption text in short chunks timed across the voice line.
function captionAt(line, local, dur) {
  if (!line) return '';
  const words = line.split(/\s+/).filter(Boolean), per = 7;
  const chunks = []; for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per).join(' '));
  const k = Math.min(chunks.length - 1, Math.floor((local / Math.max(0.1, dur)) * chunks.length));
  return chunks[Math.max(0, k)];
}

// ---------- music: a soft pad bed made here (no licence needed), or the team's own file ----------
const KEYS = { warm: [196, 246.94, 293.66, 392], luxury: [174.61, 220, 261.63, 329.63], modern: [220, 277.18, 329.63, 440], friendly: [261.63, 329.63, 392, 523.25], bold: [146.83, 220, 293.66, 369.99], classic: [196, 246.94, 293.66, 369.99], clean: [233.08, 293.66, 349.23, 466.16], editorial: [207.65, 261.63, 311.13, 415.3] };
function padMusic(ac, outNode, startAt, total, mood) {
  const chord = KEYS[mood] || KEYS.clean;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; lp.Q.value = 0.4; lp.connect(outNode);
  const chords = [chord, chord.map((f, i) => (i === 1 ? f * 1.0595 : f)), chord.map((f) => f * 0.8909), chord];
  const bar = Math.max(2.5, total / 4);
  chords.forEach((ch, ci) => {
    const t0 = startAt + ci * bar;
    if (t0 > startAt + total) return;
    ch.forEach((f) => {
      const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
      const o2 = ac.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 1.003;
      const g = ac.createGain(); g.gain.value = 0;
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.045, t0 + 0.8); g.gain.setValueAtTime(0.045, t0 + bar - 0.3); g.gain.linearRampToValueAtTime(0, t0 + bar + 0.6);
      o.connect(g); o2.connect(g); g.connect(lp);
      o.start(t0); o2.start(t0); o.stop(t0 + bar + 0.7); o2.stop(t0 + bar + 0.7);
    });
  });
}
function chime(ac, outNode, at, mood) {
  const base = (KEYS[mood] || KEYS.clean)[2] * 2;
  [1, 1.5, 2, 3].forEach((m, i) => {
    const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = base * m;
    const g = ac.createGain(); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.12 / (i + 1), at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, at + 2.2);
    o.connect(g).connect(outNode); o.start(at); o.stop(at + 2.3);
  });
}

// Voice lines for scenes: one call per line, so every line starts with its scene.
export async function voiceLines(scenes, voice, onStep, title = '') {
  const out = [], n = scenes.filter((s) => (s.vo || '').trim()).length;
  let k = 0;
  for (let i = 0; i < scenes.length; i++) {
    const line = (scenes[i].vo || '').trim();
    if (!line) { out.push(null); continue; }
    onStep && onStep(i);
    out.push(await speak(line, voice, `${title ? `${title} · ` : ''}voice line ${++k} of ${n}`));
  }
  return out;
}

// Build the video. Chrome and Edge build it frame by frame (WebCodecs): the picture and the sound are made separately and
// joined into one MP4, so the tab may be hidden or slow and nothing is dropped (user 19 Dec 2026: the live recorder lost
// the second half of a reel's picture while the sound ran on). Browsers without WebCodecs record live, as before.
// piece: { format, scenes: [{ kind: 'sting' | 'post' | 'end', spec, dur, vo, photo }], captions, music: 'pad' | 'none' | assetId, mood }
export const canEncode = () => !!(window.VideoEncoder && window.AudioEncoder && window.VideoFrame && window.AudioData && window.OfflineAudioContext);
export async function renderPiece(B, piece, opts = {}) {
  if (canEncode() && !opts.live) {
    try { return await renderEncoded(B, piece, opts); } catch (e) {
      if (/Stopped/.test(e.message)) throw e;
      console.warn('Frame-by-frame video failed; recording live instead', e);
    }
  }
  return renderLive(B, piece, opts);
}

// The caption band: when a piece has captions, the scenes are drawn above it and the words sit in it, never on the headline.
const bandOf = (piece, W, H) => (piece.captions ? Math.round(H * (W > H ? 0.15 : W === H ? 0.14 : 0.1)) : 0);

// 19 Dec (client: video "composition is template driven"): scenes still on the old shared arrangements (photo, split,
// product...) each get a different one of the brand's own layouts (one with a photo when the scene has a picture, a
// words-only one for a scene without), and each scene its own camera move on the photo (towards the subject, back
// out, a pan across it) and its own way the words come in.
export function varyScenes(B, scenes) {
  const ds = (B.S && B.S.designs) || [];
  const ids = new Set(ds.map((d) => d.id));
  const withPhoto = ds.filter((d) => d.photo !== false && d.square && d.square.photo), words = ds.filter((d) => !(d.square && d.square.photo));
  let k = 0, j = 0;
  scenes.forEach((s, i) => {
    if (s.kind !== 'post' || !s.spec) return;
    if (s.move == null) s.move = i % 4;
    if (s.style == null) s.style = i % 3;
    if (ids.has(s.spec.layout) || !ds.length) return;
    const photo = !s.spec.noPhoto && (s.spec.photo || s.spec.bg || s.img || (B.photos && B.photos.length));
    const pool = photo && withPhoto.length ? withPhoto : words.length ? words : ds;
    s.spec = { ...s.spec, layout: pool[(photo ? k++ : j++) % pool.length].id };
  });
}

// scene timing, voice lines and pictures (shared by both ways of making the video)
async function prepare(B, piece, ac, voBlobs) {
  const vo = [];
  for (let i = 0; i < piece.scenes.length; i++) {
    const b = voBlobs[i];
    vo.push(b ? await ac.decodeAudioData(await b.arrayBuffer()) : null);
  }
  const scenes = piece.scenes.map((s, i) => ({ ...s, dur: Math.max(s.dur || 3, vo[i] ? vo[i].duration + 0.9 : 0) }));
  varyScenes(B, scenes);
  const xf = piece.xf ?? XF;   // a commercial cuts (0.12 s); the older pieces crossfade 0.4 s
  let t = 0;
  for (const s of scenes) { s.start = t; t += s.dur - xf; }
  const total = t + xf;
  const vids = [];
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (s.kind === 'film' && s.spec.clip && s.spec.takeAt != null) {   // moments of one unbroken take: one video runs on under them
      const p = scenes[i - 1];
      if (p && p.vid && p.kind === 'film' && p.spec.takeAt != null && p.spec.clip === s.spec.clip) { s.vid = p.vid; s.img = p.img; s.vidStart = p.vidStart; s.vidBase = p.vidBase; s.vidRate = p.vidRate; continue; }
      let j = i; while (scenes[j + 1] && scenes[j + 1].kind === 'film' && scenes[j + 1].spec.takeAt != null && scenes[j + 1].spec.clip === s.spec.clip) j++;
      s.vid = await clipVideo(s.spec.clip).catch(() => null);
      if (s.vid) {
        vids.push(s.vid); s.img = s.vid; s.vidStart = s.start; s.vidBase = s.spec.takeAt;
        const need = scenes[j].start + scenes[j].dur - s.start;
        const fit = ((s.vid.duration || need) - s.vidBase) / need;   // a voice line that runs long slows the film a touch; a clip a hair longer than its part is played to its last frame, where the next half begins
        s.vidRate = Math.max(0.6, fit <= 1.08 ? fit : 1);
        continue;
      }
    }
    if (s.kind === 'film') {
      if (s.spec.clip && s.spec.takeAt == null) { s.vid = await clipVideo(s.spec.clip).catch(() => null); if (s.vid) { vids.push(s.vid); s.img = s.vid; s.vidRate = Math.max(0.6, Math.min(1, (s.vid.duration || s.dur) / s.dur)); continue; } }
      s.img = s.spec.still ? await assetImage(s.spec.still) : null;
      continue;
    }
    if (s.kind !== 'post') continue;
    if (s.spec.clip) { s.vid = await clipVideo(s.spec.clip); if (s.vid) { vids.push(s.vid); s.img = s.vid; s.vidRate = Math.max(0.6, Math.min(1, (s.vid.duration || s.dur) / s.dur)); continue; } }
    s.img = s.spec.noPhoto ? null : await postPhoto(B, s.spec, i);
  }
  return { vo, scenes, total, vids };
}

// voice normalised, music ducked under it, a chime on stings, a gentle limiter; everything starts at startAt
async function mixAudio(ac, out, piece, scenes, vo, startAt, total) {
  const lim = ac.createDynamicsCompressor(); lim.threshold.value = -10; lim.ratio.value = 4; lim.attack.value = 0.005; lim.release.value = 0.2;
  const outG = ac.createGain(); outG.gain.value = 0.9;
  lim.connect(outG).connect(out);
  const music = ac.createGain(); music.gain.value = 0; music.connect(lim);
  if (piece.music && piece.music !== 'none' && piece.music !== 'pad') {
    const blob = await assetBlob(piece.music);
    if (blob) { const src = ac.createBufferSource(); src.buffer = await ac.decodeAudioData(await blob.arrayBuffer()); src.connect(music); src.start(startAt); src.stop(startAt + total + 0.2); }
  } else if (piece.music !== 'none') padMusic(ac, music, startAt, total + 0.5, piece.mood);
  const mg = music.gain;
  mg.setValueAtTime(0, startAt); mg.linearRampToValueAtTime(0.8, startAt + 0.8);
  scenes.forEach((s, i) => {
    if (!vo[i]) return;
    let rms = 0; const ch = vo[i].getChannelData(0);
    for (let j = 0; j < ch.length; j += 4) rms += ch[j] * ch[j];
    rms = Math.sqrt(rms / (ch.length / 4)) || 0.1;
    const g = ac.createGain(); g.gain.value = Math.min(4, 0.2 / rms);
    const src = ac.createBufferSource(); src.buffer = vo[i]; src.connect(g).connect(lim);
    const at = startAt + s.start + 0.35;
    src.start(at);
    mg.setTargetAtTime(0.22, at - 0.25, 0.12);
    mg.setTargetAtTime(0.8, at + vo[i].duration + 0.05, 0.35);
  });
  scenes.forEach((s) => { if (s.kind === 'sting') chime(ac, lim, startAt + s.start + 0.6, piece.mood); });
  mg.setTargetAtTime(0, startAt + total - 0.9, 0.25);
}

// one frame of the piece at a time (seconds); scenes above the caption band, the caption in it
function framePainter(B, piece, scenes, W, H) {
  const band = bandOf(piece, W, H), SH = H - band;
  // each scene drawn once, fully shown, before the film: what is behind the logo is measured on the scene itself, not
  // on a crossfade with the scene before (19 Dec: a dark photo got the navy logo)
  const xf = piece.xf ?? XF;
  try { const warm = newCanvas(W, SH).getContext('2d'); for (const s of scenes) if (s.kind === 'post') drawPost(warm, B, s.spec, W, SH, { photo: s.img, anim: { time: s.dur * 0.6, dur: s.dur, move: s.move || 0, style: s.style || 0 } }); } catch (e) { /* only a head start */ }
  return (ctx, time) => {
    ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    let cap = '', capA = 0;
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, SH); ctx.clip();
    for (const s of scenes) {
      const local = time - s.start;
      if (local < 0 || local > s.dur) continue;
      const a = s.start === 0 || (s.kind === 'film' && s.spec.takeAt != null) ? 1 : Math.min(1, local / xf);   // no fade inside an unbroken take: it would flicker
      ctx.save(); ctx.globalAlpha = a;
      if (s.kind === 'sting') drawSting(ctx, B, W, SH, local, s.dur);
      else if (s.kind === 'end') drawEnd(ctx, B, W, SH, local, s.spec);
      else if (s.kind === 'film') drawFilm(ctx, B, W, SH, local, s);
      else drawPost(ctx, B, s.spec, W, SH, { photo: s.img, anim: { time: local, dur: s.dur, move: s.move || 0, style: s.style || 0 } });
      ctx.restore();
      if (piece.captions && s.vo && local > 0.3 && local < s.dur - xf) { cap = captionAt(s.vo, local - 0.3, s.dur - xf - 0.3); capA = Math.min(1, (local - 0.3) / 0.2, (s.dur - xf - local) / 0.2); }
    }
    ctx.restore();
    if (band) drawCaption(ctx, B, W, H, cap, capA, SH);
  };
}

const AVC = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.640032', 'avc1.42001f'];
async function pickAvc(W, H, bitrate) {
  for (const codec of AVC) {
    try { const r = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate, framerate: FPS }); if (r.supported) return codec; } catch (e) { /* next */ }
  }
  return '';
}
async function pickAudio() {
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    try { const r = await AudioEncoder.isConfigSupported({ codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 }); if (r.supported) return { codec, mux }; } catch (e) { /* next */ }
  }
  return null;
}
// a filmed clip, moved to the frame the scene needs (a short clip plays a little slower, then holds its last frame)
function seekClip(v, t) {
  const want = Math.max(0, Math.min((v.duration || 0) - 0.04, t));
  if (Math.abs(v.currentTime - want) < 0.004) return Promise.resolve();
  return new Promise((ok) => { const d = () => { clearTimeout(tm); v.removeEventListener('seeked', d); ok(); }; const tm = setTimeout(d, 4000); v.addEventListener('seeked', d); v.currentTime = want; });
}

async function renderEncoded(B, piece, { voBlobs = [], onProgress, signal } = {}) {
  const { W, H } = FORMATS[piece.format] || FORMATS['16:9'];
  const bitrate = W * H > 2e6 ? 12e6 : 8e6;
  const codec = await pickAvc(W, H, bitrate), au = await pickAudio();
  if (!codec || !au) throw new Error('No H.264/AAC encoder in this browser');
  const dec = new OfflineAudioContext(2, 48000, 48000);
  const { vo, scenes, total, vids } = await prepare(B, piece, dec, voBlobs);
  try {
    // sound first: mixed faster than real time
    const len = Math.ceil((total + 0.2) * 48000);
    const oac = new OfflineAudioContext(2, len, 48000);
    await mixAudio(oac, oac.destination, piece, scenes, vo, 0, total);
    const buf = await oac.startRendering();
    onProgress && onProgress(0.05, total);
    const { Muxer, ArrayBufferTarget } = await import('/brand/vendor/mp4-muxer.mjs');
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({ target, video: { codec: 'avc', width: W, height: H, frameRate: FPS }, audio: { codec: au.mux, sampleRate: 48000, numberOfChannels: 2 }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
    let fail = null;
    const ae = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { fail = e; } });
    ae.configure({ codec: au.codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    for (let off = 0; off < len; off += 1024) {
      const n = Math.min(1024, len - off), data = new Float32Array(n * 2);
      data.set(L.subarray(off, off + n), 0); data.set(R.subarray(off, off + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((off * 1e6) / 48000), data });
      ae.encode(ad); ad.close();
    }
    await ae.flush(); ae.close();
    if (fail) throw fail;
    // the picture, one frame at a time
    const ve = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { fail = e; } });
    ve.configure({ codec, width: W, height: H, bitrate, framerate: FPS, avc: { format: 'avc' } });
    const cv = newCanvas(W, H), ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const paint = framePainter(B, piece, scenes, W, H);
    const frames = Math.ceil(total * FPS), us = 1e6 / FPS;
    for (let i = 0; i < frames; i++) {
      if (signal && signal.aborted) throw new Error('Stopped');
      if (fail) throw fail;
      const time = i / FPS;
      for (const s of scenes) {
        if (!s.vid) continue;
        const local = time - s.start;
        if (local >= 0 && local <= s.dur) await seekClip(s.vid, (s.vidBase || 0) + (time - (s.vidStart ?? s.start)) * s.vidRate);
      }
      paint(ctx, time);
      const vf = new VideoFrame(cv, { timestamp: Math.round(i * us), duration: Math.round(us) });
      ve.encode(vf, { keyFrame: i % (FPS * 2) === 0 });
      vf.close();
      while (ve.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
      if (i % 6 === 0) { onProgress && onProgress(0.05 + 0.95 * (i / frames), total); await new Promise((r) => setTimeout(r, 0)); }
    }
    await ve.flush(); ve.close();
    if (fail) throw fail;
    muxer.finalize();
    onProgress && onProgress(1, total);
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), mime: 'video/mp4', seconds: total, W, H };
  } finally {
    vids.forEach((v) => { v.pause(); URL.revokeObjectURL(v.src); v.removeAttribute('src'); });
  }
}

// The old way: recorded in real time from the canvas (Safari, Firefox and older browsers).
async function renderLive(B, piece, { voBlobs = [], onProgress, signal } = {}) {
  const mime = pickMime();
  if (!mime) throw new Error('This browser cannot record video. Use Chrome or Edge on a computer.');
  const { W, H } = FORMATS[piece.format] || FORMATS['16:9'];
  const ac = new AudioContext({ sampleRate: 48000 });
  let vids = [];
  try {
    const prep = await prepare(B, piece, ac, voBlobs);
    const { vo, scenes, total } = prep; vids = prep.vids;
    const dest = ac.createMediaStreamDestination();
    const startAt = ac.currentTime + 0.35;
    await mixAudio(ac, dest, piece, scenes, vo, startAt, total);
    const cv = newCanvas(W, H), ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const track = cv.captureStream(0).getVideoTracks()[0];
    const stream = new MediaStream([track, dest.stream.getAudioTracks()[0]]);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: W * H > 2e6 ? 12e6 : 8e6, audioBitsPerSecond: 192e3 });
    const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const done = new Promise((ok) => { rec.onstop = ok; });
    const paint = framePainter(B, piece, scenes, W, H);
    const frame = (time, live = true) => {
      for (const s of scenes) {
        if (!s.vid || !live || s.vidOn) continue;
        const local = time - s.start;
        if (local < 0 || local > s.dur) continue;
        s.vidOn = true;
        if (s.vidStart != null && s.vidStart !== s.start) continue;   // the take is already running
        s.vid.currentTime = s.vidBase || 0; s.vid.playbackRate = s.vidRate; s.vid.play().catch(() => {});
      }
      paint(ctx, time);
    };
    frame(0, false);
    rec.start(1000);
    track.requestFrame && track.requestFrame();
    let last = -1;
    await new Promise((ok, no) => {
      const tick = () => {
        if (signal && signal.aborted) return no(new Error('Stopped'));
        const time = ac.currentTime - startAt;
        if (time >= total + 0.15) return ok();
        const idx = Math.floor(Math.max(0, time) * FPS);
        if (idx > last) { last = idx; frame(Math.min(Math.max(0, time), total)); track.requestFrame && track.requestFrame(); }
        onProgress && onProgress(Math.max(0, Math.min(1, time / total)), total);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }).finally(() => { if (rec.state !== 'inactive') rec.stop(); });
    await done;
    return { blob: new Blob(parts, { type: mime.split(';')[0] }), mime: mime.split(';')[0], seconds: total, W, H };
  } finally {
    ac.close().catch(() => {});
    vids.forEach((v) => { v.pause(); URL.revokeObjectURL(v.src); v.removeAttribute('src'); });
  }
}

// A still of one scene, for storyboards.
export async function sceneStill(B, scene, format, i = 0, at = 99) {
  const { W, H } = FORMATS[format] || FORMATS['16:9'];
  const c = newCanvas(W, H), ctx = c.getContext('2d');
  if (scene.kind === 'sting') drawSting(ctx, B, W, H, 3, 4);
  else if (scene.kind === 'end') drawEnd(ctx, B, W, H, 3, scene.spec);
  else if (scene.kind === 'film') {
    const img = (scene.spec.clip && await clipPoster(scene.spec.clip, scene.spec.takeAt == null ? null : scene.spec.takeAt + Math.min(0.8, (scene.dur || 2) / 2))) || (scene.spec.still ? await assetImage(scene.spec.still) : null);
    drawFilm(ctx, B, W, H, at < 99 ? at : 2, { ...scene, img, dur: scene.dur || 4 });
  } else {
    const photo = (scene.spec.clip && await clipPoster(scene.spec.clip)) || (scene.spec.noPhoto ? null : await postPhoto(B, scene.spec, i));
    drawPost(ctx, B, scene.spec, W, H, { photo, anim: at < 99 ? { time: at, dur: scene.dur || 4 } : undefined });
  }
  return c;
}
