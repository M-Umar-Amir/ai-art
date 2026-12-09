// Hand-off: the AI work runs on the team's own subscriptions (ChatGPT, Claude, Gemini, Midjourney, Kling, ElevenLabs…),
// by a person. The studio writes the prompt in the shape each tool wants; you run it in your own logged-in tab and
// bring the answer, picture, clip or voice file back. No bots, no stored logins, no API keys: the studio never talks
// to those services, so nothing here can break their terms or get an account blocked.
import { html, raw, esc, ICON, toast, fetchRemoteImage, download } from './util.js';
import { getSettings, saveSettings } from './store.js';

export const SUBS = {
  text: [
    { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
    { id: 'claude', name: 'Claude', url: 'https://claude.ai/new' },
    { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app' },
  ],
  image: [
    { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
    { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app' },
    { id: 'midjourney', name: 'Midjourney', url: 'https://www.midjourney.com/imagine' },
    { id: 'ideogram', name: 'Ideogram', url: 'https://ideogram.ai/' },
    { id: 'firefly', name: 'Firefly', url: 'https://firefly.adobe.com/' },
  ],
  video: [
    { id: 'kling', name: 'Kling', url: 'https://app.klingai.com/global/' },
    { id: 'veo', name: 'Flow (Veo)', url: 'https://labs.google/fx/tools/flow' },
    { id: 'runway', name: 'Runway', url: 'https://app.runwayml.com/' },
    { id: 'sora', name: 'Sora', url: 'https://sora.chatgpt.com/' },
    { id: 'higgsfield', name: 'Higgsfield', url: 'https://higgsfield.ai/' },
    { id: 'hailuo', name: 'Hailuo', url: 'https://hailuoai.video/' },
  ],
  voice: [
    { id: 'elevenlabs', name: 'ElevenLabs', url: 'https://elevenlabs.io/app/speech-synthesis/text-to-speech' },
  ],
};
const PREF = { text: 'hoText', image: 'hoImage', video: 'hoVideo', voice: 'hoVoice' };
const toolOf = (kind) => { const id = getSettings()[PREF[kind]]; return SUBS[kind].find((t) => t.id === id) || SUBS[kind][0]; };
const remember = (kind, id) => { const s = getSettings(); s[PREF[kind]] = id; saveSettings(s); };

// ---------- shapes ----------
const RATIOS = [[1, 1], [4, 5], [5, 4], [3, 2], [2, 3], [4, 3], [3, 4], [16, 9], [9, 16]];
export function ratioOf(w, h) {
  const r = w / h;
  const [a, b] = RATIOS.reduce((best, x) => (Math.abs(Math.log(x[0] / x[1] / r)) < Math.abs(Math.log(best[0] / best[1] / r)) ? x : best));
  return `${a}:${b}`;
}
const shapeOf = (ar) => { const [a, b] = ar.split(':').map(Number); return a > b ? 'landscape' : a < b ? 'portrait' : 'square'; };

function textPrompt(system, prompt, json) {
  return [String(system || '').trim(), '', String(prompt || '').trim(), '',
    json ? 'Answer with ONE JSON object only, inside a ```json code block, with nothing before or after it.' : 'Answer with the text only: no introduction and no notes after it.'].join('\n');
}
function imagePrompt(tool, prompt, ar) {
  const p = String(prompt || '').trim().replace(/\s+$/, '');
  if (tool === 'midjourney') return `${p.replace(/\n+/g, ' ')} --ar ${ar} --style raw --no text, letters, logo, watermark`;
  return `Create one image, ${shapeOf(ar)}, aspect ratio ${ar}.\n${p}`;
}
function videoPrompt(tool, prompt, ar, dur) {
  const secs = Math.max(2, Math.round(dur || 5));
  const len = tool === 'kling' || tool === 'hailuo' ? (secs <= 6 ? '5' : '10') : tool === 'veo' ? '8' : String(secs);
  return `${String(prompt || '').trim()}\nShot: about ${len} seconds, ${shapeOf(ar)} ${ar}. One continuous shot, no cuts.`;
}

// ---------- one dialog at a time ----------
let chain = Promise.resolve(), waiting = 0;
function queued(fn) {
  waiting++;
  const run = chain.then(() => { waiting--; return fn(); });
  chain = run.catch(() => {});
  return run;
}
export class Skipped extends Error { constructor(what) { super(`Skipped: no ${what} was brought back`); this.cancelled = true; } }

// The shared sheet. kind: text | image | video | voice. Resolves with a string (text) or a Blob.
function sheet(kind, o) {
  return new Promise((resolve, reject) => {
    let tool = toolOf(kind), blob = null, done = false;
    const ar = o.ar || '1:1';
    const promptFor = () => (kind === 'text' ? o.text : kind === 'image' ? imagePrompt(tool.id, o.prompt, ar) : kind === 'video' ? videoPrompt(tool.id, o.prompt, ar, o.dur) : o.prompt);
    const verbs = { text: ['the answer', 'Paste the whole answer here'], image: ['the picture', 'Bring the picture back'], video: ['the clip', 'Bring the clip back'], voice: ['the voice file', 'Bring the voice file back'] };
    const accept = { image: 'image/*', video: 'video/*', voice: 'audio/*' }[kind];
    const d = document.createElement('dialog');
    d.className = 'dlg wide handoff';
    d.setAttribute('aria-labelledby', 'hoTitle');
    d.innerHTML = String(html`<div class="dlg-in">
      <header class="dlg-h"><div><p class="eyebrow">Your subscription${o.task ? ` · ${o.task}` : ''}</p><h2 id="hoTitle">${o.title}</h2></div>
        <button class="icon-btn" type="button" data-ho="close" aria-label="Close">${raw(ICON.x)}</button></header>
      <div class="dlg-b">
        ${waiting ? html`<p class="small muted">${waiting} more waiting after this one.</p>` : ''}
        <ol class="ho-steps">
          <li><span class="ho-n" aria-hidden="true">1</span><div class="ho-body">
            <div class="row-between"><b>Copy the prompt, open your tool</b><span class="small muted" data-ho="len"></span></div>
            ${SUBS[kind].length > 1 ? html`<div class="seg" role="group" aria-label="Tool">${SUBS[kind].map((t) => html`<button type="button" data-tool="${t.id}" aria-pressed="${t.id === tool.id}">${t.name}</button>`)}</div>` : ''}
            <label class="sr" for="hoPrompt">Prompt</label>
            <textarea id="hoPrompt" class="ho-prompt" rows="${kind === 'text' ? 7 : 4}" spellcheck="false"></textarea>
            <div class="row">
              <button type="button" class="btn primary" data-ho="go">${raw(ICON.copy)} <span data-label="go"></span></button>
              <button type="button" class="btn" data-ho="copy">Copy only</button>
              ${o.frame ? html`<button type="button" class="btn" data-ho="frame">${raw(ICON.down)} Start frame</button>` : ''}
            </div>
            ${o.hint ? html`<p class="small muted">${o.hint}</p>` : ''}
          </div></li>
          <li><span class="ho-n" aria-hidden="true">2</span><div class="ho-body">
            <b id="hoBackL">${verbs[kind][1]}</b>
            ${kind === 'text' ? html`
              <textarea id="hoAnswer" rows="8" aria-labelledby="hoBackL" placeholder="Use the copy button under the reply, then paste it here"></textarea>
              <div class="row"><button type="button" class="btn sm" data-ho="paste">Paste from clipboard</button></div>`
            : html`
              <button type="button" class="drop" data-ho="drop" aria-describedby="hoBackL">${raw(ICON.upload)}<span>Drop the file here, paste it (Ctrl+V) or choose it</span></button>
              ${kind === 'image' ? html`<label class="field"><span>…or paste the picture's link</span><input type="url" data-ho="url" placeholder="https://…" inputmode="url"></label>` : ''}
              <div class="ho-preview" data-ho="preview" hidden></div>`}
            <p class="ho-err" role="alert" data-ho="err"></p>
          </div></li>
        </ol>
      </div>
      <footer class="dlg-f"><button class="btn ghost" type="button" data-ho="skip">Skip</button><button class="btn primary" type="button" data-ho="ok" disabled>${o.okLabel || `Use ${verbs[kind][0]}`}</button></footer>
    </div>`);
    document.body.append(d);
    const q = (k) => d.querySelector(`[data-ho="${k}"]`);
    const ta = d.querySelector('#hoPrompt'), ans = d.querySelector('#hoAnswer'), ok = q('ok'), err = q('err');
    const showPrompt = () => {
      ta.value = promptFor();
      q('len').textContent = `${ta.value.length.toLocaleString()} characters`;
      d.querySelector('[data-label="go"]').textContent = `Copy and open ${tool.name}`;
    };
    showPrompt();
    const finish = (val, e) => { if (done) return; done = true; d.close(); d.remove(); if (e) reject(e); else resolve(val); };
    const copy = async () => {
      try { await navigator.clipboard.writeText(ta.value); toast('Prompt copied: paste it into ' + tool.name, 'good'); return true; }
      catch (e) { ta.focus(); ta.select(); document.execCommand && document.execCommand('copy'); toast('Prompt selected: press Ctrl+C if it was not copied'); return false; }
    };
    const setErr = (m) => { err.textContent = m || ''; };
    const setBlob = async (b, name = '') => {
      setErr('');
      if (!b) return;
      const want = kind === 'voice' ? 'audio' : kind;
      if (!new RegExp(`^${want}/`).test(b.type || '') && !(kind === 'voice' && /\.(mp3|wav|m4a|ogg)$/i.test(name)) && !(kind === 'video' && /\.(mp4|webm|mov)$/i.test(name))) {
        setErr(`That is not ${kind === 'image' ? 'a picture' : kind === 'video' ? 'a video clip' : 'an audio file'}.`); return;
      }
      const box = q('preview'), url = URL.createObjectURL(b);
      box.hidden = false;
      if (kind === 'image') {
        box.innerHTML = `<img alt="The picture you brought back" src="${esc(url)}">`;
        box.querySelector('img').onerror = () => { setErr('This browser cannot show that picture: save it as PNG or JPG and try again.'); ok.disabled = true; };
      } else {
        const tag = kind === 'video' ? 'video' : 'audio';
        box.innerHTML = `<${tag} controls playsinline ${tag === 'video' ? 'muted' : ''} src="${esc(url)}"></${tag}><span class="small muted" data-ho="meta"></span>`;
        const m = box.querySelector(tag);
        m.onloadedmetadata = () => { const meta = q('meta'); if (meta) meta.textContent = `${m.duration.toFixed(1)} s${kind === 'video' ? ` · ${m.videoWidth} × ${m.videoHeight}` : ''}`; };
        m.onerror = () => { setErr(`This browser cannot play that file. Download it from ${tool.name} as ${kind === 'video' ? 'MP4' : 'MP3'} and try again.`); ok.disabled = true; };
      }
      blob = b; ok.disabled = false; ok.focus();
    };
    const fromURL = async (u) => {
      u = String(u || '').trim();
      if (!u) return;
      if (kind !== 'image') { setErr('Links to clips and audio cannot be read here: download the file, then drop it in.'); return; }
      setErr(''); q('drop').classList.add('over');
      try { await setBlob(/^data:image\//.test(u) ? await (await fetch(u)).blob() : await fetchRemoteImage(u, { direct: true })); }
      catch (e) { setErr(`That link could not be read (${e.message}). Download the picture and drop the file in instead.`); }
      finally { q('drop').classList.remove('over'); }
    };

    d.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-tool]');
      if (t) { tool = SUBS[kind].find((x) => x.id === t.dataset.tool) || tool; remember(kind, tool.id); d.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b === t))); showPrompt(); return; }
      const a = e.target.closest('button[data-ho]');
      if (!a) return;
      const k = a.dataset.ho;
      // once used, the step's button steps back so the one loud button left is the one that finishes the job
      if (k === 'go') { await copy(); window.open(tool.url, '_blank', 'noopener'); a.classList.remove('primary'); (ans || q('drop')).focus(); }
      if (k === 'copy') copy();
      if (k === 'frame') {
        a.disabled = true;
        try { const f = await o.frame(); if (f) download(f, `start-frame-${ar.replace(':', 'x')}.png`); else toast('This scene has no picture yet: choose one first, or film it from the prompt alone', 'bad'); }
        finally { a.disabled = false; }
      }
      if (k === 'paste') {
        try { ans.value = await navigator.clipboard.readText(); ans.dispatchEvent(new Event('input')); }
        catch (x) { ans.focus(); toast('The browser did not allow it: click in the box and press Ctrl+V'); }
      }
      if (k === 'drop') { const f = await pickAny(accept); if (f) setBlob(f, f.name); }
      if (k === 'skip' || k === 'close') finish(null, new Skipped(kind === 'text' ? 'answer' : kind === 'voice' ? 'voice file' : kind === 'video' ? 'clip' : 'picture'));
      if (k === 'ok') {
        if (kind === 'text') {
          const v = ans.value.trim();
          try { if (o.check) o.check(v); } catch (x) { setErr(`${x.message}. Copy the whole reply with the copy button under it, then paste again.`); return; }
          finish(v);
        } else if (blob) finish(blob);
      }
    });
    if (ans) ans.addEventListener('input', () => { ok.disabled = !ans.value.trim(); setErr(''); });
    const url = q('url');
    if (url) url.addEventListener('change', () => fromURL(url.value));
    const drop = q('drop');
    if (drop) {
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => {
        e.preventDefault(); drop.classList.remove('over');
        const f = e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) return setBlob(f, f.name);
        fromURL(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
      });
      d.addEventListener('paste', (e) => {
        if (e.target === url) return;
        const f = [...(e.clipboardData ? e.clipboardData.files : [])][0];
        if (f) { e.preventDefault(); setBlob(f, f.name); return; }
        const t = e.clipboardData && e.clipboardData.getData('text/plain');
        if (t && /^(https?:|data:image\/)/.test(t.trim()) && e.target !== ta) { e.preventDefault(); fromURL(t); }
      });
    }
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(null, new Skipped(kind === 'text' ? 'answer' : 'file')); });
    d.showModal();
    q('go').focus();
  });
}
function pickAny(accept) {
  return new Promise((ok) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept || '';
    i.onchange = () => ok(i.files[0] || null);
    i.click();
  });
}

// ---------- the four jobs ----------
export const handoffText = ({ system, prompt, json, task, check }) => queued(() => sheet('text', {
  title: json ? 'Run this in your AI chat' : 'Write this in your AI chat', task, text: textPrompt(system, prompt, json), check,
  hint: 'Start a new chat for each prompt so earlier brands do not leak in.',
}));
export const handoffImage = ({ prompt, w = 1024, h = 1024, task }) => queued(() => sheet('image', {
  title: 'Make this picture in your image tool', task: task || 'Picture', prompt, ar: ratioOf(w, h),
  hint: 'Keep it free of words and logos: the studio adds the headline and the logo on top.',
}));
export const handoffVideo = ({ prompt, format = '16:9', dur = 5, task, frame }) => queued(() => sheet('video', {
  title: 'Film this shot in your video tool', task: task || 'Filmed shot', prompt, ar: format, dur, frame,
  hint: frame ? 'For image-to-video, download the start frame and give it to the tool with the prompt. The clip is cut to the scene length and muted: the voice-over and music are added here.' : 'The clip is cut to the scene length and muted: the voice-over and music are added here.',
  okLabel: 'Use this clip',
}));
export const handoffVoice = ({ text, task }) => queued(() => sheet('voice', {
  title: 'Record this line in your voice tool', task: task || 'Voice line', prompt: String(text || '').trim(),
  hint: 'Use the same voice for every line of a video.',
}));
