// The motion renderer: scenes drawn on a canvas and recorded in real time with voice-over, music and captions.
import { newCanvas } from './util.js';
import { assetBlob } from './store.js';
import { text, fit, contain, device, mix, rgba, logoOn, rr, onColor, contrast } from './kit.js';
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
export function clipPoster(id) {
  if (!id) return Promise.resolve(null);
  if (!posters.has(id)) posters.set(id, (async () => {
    const v = await clipVideo(id);
    if (!v) return null;
    try {
      await new Promise((ok) => { v.onseeked = ok; v.currentTime = Math.min(0.8, (v.duration || 2) / 2); setTimeout(ok, 4000); });
      const c = newCanvas(v.videoWidth, v.videoHeight);
      c.getContext('2d').drawImage(v, 0, 0);
      return c;
    } finally { URL.revokeObjectURL(v.src); v.removeAttribute('src'); }
  })().catch(() => null));
  return posters.get(id);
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
function drawCaption(ctx, B, W, H, str, a) {
  if (!str || a <= 0) return;
  const min = Math.min(W, H), size = min * (W > H ? 0.038 : 0.042);
  const maxW = W * 0.84;
  ctx.save(); ctx.globalAlpha = a;
  ctx.font = `600 ${size}px ${B.F.b}`;
  const words = str.split(/\s+/); const lines = []; let line = '';
  words.forEach((w) => { const t = line ? `${line} ${w}` : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; });
  if (line) lines.push(line);
  const show = lines.slice(-2), lh = size * 1.3;
  const bw = Math.max(...show.map((l) => ctx.measureText(l).width)) + size * 1.2, bh = show.length * lh + size * 0.6;
  const y = H * (W > H ? 0.86 : 0.74) - bh;
  ctx.fillStyle = 'rgba(12,12,14,0.78)'; rr(ctx, (W - bw) / 2, y, bw, bh, size * 0.35); ctx.fill();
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

// Build and record. piece: { format, scenes: [{ kind: 'sting' | 'post' | 'end', spec, dur, vo, photo }], captions, music: 'pad' | 'none' | assetId, mood }
export async function renderPiece(B, piece, { voBlobs = [], onProgress, signal } = {}) {
  const mime = pickMime();
  if (!mime) throw new Error('This browser cannot record video. Use Chrome or Edge on a computer.');
  const { W, H } = FORMATS[piece.format] || FORMATS['16:9'];
  const ac = new AudioContext({ sampleRate: 48000 });
  const vids = [];
  try {
    // voice lines -> durations
    const vo = [];
    for (let i = 0; i < piece.scenes.length; i++) {
      const b = voBlobs[i];
      vo.push(b ? await ac.decodeAudioData(await b.arrayBuffer()) : null);
    }
    const scenes = piece.scenes.map((s, i) => ({ ...s, dur: Math.max(s.dur || 3, vo[i] ? vo[i].duration + 0.9 : 0) }));
    let t = 0;
    for (const s of scenes) { s.start = t; t += s.dur - XF; }
    const total = t + XF;
    // pictures
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      if (s.kind !== 'post') continue;
      if (s.spec.clip) { s.vid = await clipVideo(s.spec.clip); if (s.vid) { vids.push(s.vid); s.img = s.vid; continue; } }
      s.img = s.spec.noPhoto ? null : await postPhoto(B, s.spec, i);
    }
    // audio graph: voice normalised, music ducked under it, gentle limiter
    const dest = ac.createMediaStreamDestination();
    const lim = ac.createDynamicsCompressor(); lim.threshold.value = -10; lim.ratio.value = 4; lim.attack.value = 0.005; lim.release.value = 0.2;
    const outG = ac.createGain(); outG.gain.value = 0.9;
    lim.connect(outG).connect(dest);
    const music = ac.createGain(); music.gain.value = 0; music.connect(lim);
    const startAt = ac.currentTime + 0.35;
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
    // canvas and recorder
    const cv = newCanvas(W, H), ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const track = cv.captureStream(0).getVideoTracks()[0];
    const stream = new MediaStream([track, dest.stream.getAudioTracks()[0]]);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: W * H > 2e6 ? 12e6 : 8e6, audioBitsPerSecond: 192e3 });
    const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const done = new Promise((ok) => { rec.onstop = ok; });
    const frame = (time, live = true) => {
      ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      let cap = '', capA = 0;
      for (const s of scenes) {
        const local = time - s.start;
        if (local < 0 || local > s.dur) continue;
        if (s.vid && live && !s.vidOn) {
          // play the clip from its start when its scene begins; a short clip plays a little slower, then holds its last frame
          s.vidOn = true; s.vid.currentTime = 0;
          s.vid.playbackRate = Math.max(0.6, Math.min(1, (s.vid.duration || s.dur) / s.dur));
          s.vid.play().catch(() => {});
        }
        const a = s.start === 0 ? 1 : Math.min(1, local / XF);
        ctx.save(); ctx.globalAlpha = a;
        if (s.kind === 'sting') drawSting(ctx, B, W, H, local, s.dur);
        else if (s.kind === 'end') drawEnd(ctx, B, W, H, local, s.spec);
        else drawPost(ctx, B, s.spec, W, H, { photo: s.img, anim: { time: local, dur: s.dur } });
        ctx.restore();
        if (piece.captions && s.vo && local > 0.3 && local < s.dur - XF) { cap = captionAt(s.vo, local - 0.3, s.dur - XF - 0.3); capA = Math.min(1, (local - 0.3) / 0.2, (s.dur - XF - local) / 0.2); }
      }
      drawCaption(ctx, B, W, H, cap, capA);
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
  else {
    const photo = (scene.spec.clip && await clipPoster(scene.spec.clip)) || (scene.spec.noPhoto ? null : await postPhoto(B, scene.spec, i));
    drawPost(ctx, B, scene.spec, W, H, { photo, anim: at < 99 ? { time: at, dur: scene.dur || 4 } : undefined });
  }
  return c;
}
