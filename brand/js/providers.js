// The tools behind each job, as plug-in slots. Since 13 Dec 2026 the default is "pay as you go" (payg.js: Vercel AI Gateway,
// billed per use to the Epical account). Before that it was "your subscription": the studio writes the prompt and a
// person runs it in their own logged-in ChatGPT / Claude / Gemini / Midjourney / Kling / ElevenLabs (handoff.js).
// Free tools and pay-per-use API keys (kept in this browser only, sent straight to that provider) remain as options.
// To add a tool later: add an entry to TOOLS with its settings fields and write its adapter below.
import { getSettings } from './store.js';
import { api } from './util.js';
import { handoffText, handoffImage, handoffVoice } from './handoff.js';
import { paygText, paygImage, paygSpeech, PAYG_TIERS, PAYG_VOICES } from './payg.js';
export { PAYG_TIERS, PAYG_VOICES };

const SUB = 'Your plan', PAYG = 'Pay as you go';
const payg = (kind, extra = {}) => ({ id: 'payg', name: 'Pay as you go (Epical AI account)', short: 'pay as you go', tag: PAYG, note: NOTE[kind], ...extra });
const NOTE = {'text': 'Claude writes every brief, line of copy and script by itself (Sonnet 5.5 on Balanced, Opus 5.5 on Best). Billed per use to the Epical AI account, about 1 to 5 cents a step. No keys here.', 'image': 'New pictures are made by themselves (Nano Banana 2 on Balanced, about 7 cents; GPT Image 2 on Best, about 17 cents). Brand photos and free stock still come first; the logo and words are still added by us.', 'voice': 'ElevenLabs v4 voices with a commercial licence, made by themselves: about 1 cent per 125 letters, in many languages.', 'video': 'Press "Film with AI" on a scene and the shot is filmed by itself from its start frame (Veo 3.1 Fast on Balanced, about 10 cents a second; Veo 3.1 on Best, about 20 cents). A commercial in one take is filmed by Kling 4.0, up to 30 seconds without a cut (about 16 cents a second on Balanced, 24 on Best). A shot takes 1 to 4 minutes; it comes back muted, the voice-over and music are added here.'};

export const TOOLS = {
  text: {
    label: 'Writing (briefs, copy, scripts, plans)',
    options: [
      payg('text', { fields: [{ k: 'payTier', label: 'Quality', options: PAYG_TIERS }] }),
      { id: 'handoff', name: 'Your AI subscription (ChatGPT, Claude or Gemini)', short: 'your AI subscription', tag: SUB, note: 'The studio writes each prompt; you run it in your own logged-in ChatGPT, Claude or Gemini and paste the answer back. No API costs, no bots, nothing stored about your accounts.' },
      { id: 'pollinations', name: 'Free AI writer (Pollinations)', tag: 'Free', note: 'No key needed; about 1,000 requests a day. The text of the brief is sent to pollinations.ai, so use offline rules for confidential clients.' },
      { id: 'rules', name: 'Offline rules (no AI)', tag: 'Free', note: 'Nothing leaves this browser. The copy is plainer: built from the brief with fixed patterns.' },
      { id: 'claude', name: 'Claude (your Anthropic key)', tag: 'Paid', note: 'The roadmap choice: Opus 5.5 for briefs and scripts, Sonnet 5.5 for volume copy. Called straight from this browser.',
        fields: [{ k: 'anthropicKey', label: 'Anthropic API key', secret: true }, { k: 'claudeModel', label: 'Model', options: [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']] }] },
      { id: 'openai', name: 'Any OpenAI-compatible API (your key)', tag: 'Paid', note: 'OpenAI, OpenRouter, Groq, DeepSeek and others that use the chat/completions format.',
        fields: [{ k: 'oaBase', label: 'API base URL' }, { k: 'oaKey', label: 'API key', secret: true }, { k: 'oaModel', label: 'Model name' }] },
    ],
  },
  image: {
    label: 'Pictures (AI images for posts and shots)',
    options: [
      payg('image', {}),
      { id: 'handoff', name: 'Your image subscription (ChatGPT, Gemini, Midjourney, Ideogram or Firefly)', short: 'your image subscription', tag: SUB, note: 'Brand photos and free stock come first. When a post needs a new picture, the studio writes the prompt in the right shape for your tool; you make it there and drop it back in. The logo and the words are still added by us.' },
      { id: 'compositor', name: 'Brand compositor (built in)', tag: 'Free', note: 'No AI: client photos, free stock photos and the brand\'s own graphics, composed here.' },
      { id: 'pollinations', name: 'Free AI images (Pollinations)', tag: 'Free, often busy', note: 'Works without a key when the free service has room; a Pollinations key (enter.pollinations.ai) makes it reliable. Prompts are sent to pollinations.ai.',
        fields: [{ k: 'pollKey', label: 'Pollinations key (optional)', secret: true }] },
      { id: 'openai', name: 'OpenAI-compatible image API (your key)', tag: 'Paid', note: 'For GPT Image and other image models that use the images/generations format. Not yet tested with a live key.',
        fields: [{ k: 'imgBase', label: 'API base URL' }, { k: 'imgKey', label: 'API key', secret: true }, { k: 'imgModel', label: 'Model name' }] },
    ],
    planned: ['Nano Banana 2.1 (Google)', 'Background removal model', 'Product-shot relighting'],
  },
  voice: {
    label: 'Voice-over',
    options: [
      payg('voice', { fields: [{ k: 'payVoice', label: 'Voice', options: PAYG_VOICES }] }),
      { id: 'handoff', name: 'Your voice subscription (ElevenLabs)', short: 'your ElevenLabs subscription', tag: SUB, note: 'Each voice line is copied for you; make it in ElevenLabs with the same voice every time and drop the audio file back in, one line per scene.' },
      { id: 'edge', name: 'Free neural voices (Microsoft Edge)', tag: 'Free', note: 'Made on our server from the script text. Fine for drafts and social; use a licensed voice for broadcast.' },
      { id: 'eleven', name: 'ElevenLabs (your key)', tag: 'Paid', note: 'Commercial licence voices (the roadmap choice for commercials). Not yet tested with a live key.',
        fields: [{ k: 'elevenKey', label: 'ElevenLabs API key', secret: true }, { k: 'elevenVoice', label: 'Voice ID' }] },
    ],
  },
  video: {
    label: 'Video',
    options: [
      payg('video', {}),
      { id: 'handoff', name: 'Filmed shots from your video subscription (Kling, Flow/Veo, Runway, Sora, Higgsfield or Hailuo)', short: 'your video subscription', tag: SUB, note: 'Any scene can be filmed: the studio writes the shot prompt and gives you its start frame; you make the clip there and drop it back in. The studio then cuts the clips with the voice-over, music, words and end card.' },
      { id: 'canvas', name: 'Motion graphics only (built in)', tag: 'Free', note: 'Logo stings, motion posts, reels and animatic spots from the brand\'s photos, recorded in this browser in real time. No filmed shots.' },
    ],
    planned: ['Cloud rendering for long spots'],
  },
};
export const EDGE_VOICES = [
  ['en-GB-SoniaNeural', 'Sonia, British English'], ['en-GB-RyanNeural', 'Ryan, British English'],
  ['en-US-AvaNeural', 'Ava, American English'], ['en-US-AndrewNeural', 'Andrew, American English'],
  ['en-IN-NeerjaNeural', 'Neerja, Indian English'], ['en-AU-NatashaNeural', 'Natasha, Australian English'],
  ['ur-PK-UzmaNeural', 'Uzma, Urdu'], ['ur-PK-AsadNeural', 'Asad, Urdu'],
];

// A step fell back to the brief because the AI writer failed or the hand-off was skipped: say so once, briefly.
let lastNote = 0;
export function noteFallback(e) {
  if (e && e.cancelled) { import('./util.js').then(({ toast }) => toast('Skipped: these words come from the brief for now. Use the rewrite button to run the prompt later.')); return; }
  console.warn('AI writer failed; used the brief instead:', e && e.message);
  if (Date.now() - lastNote < 20000) return;
  lastNote = Date.now();
  import('./util.js').then(({ toast }) => toast(`${(e && e.message) || 'The AI writer failed'}. Used the brief instead: words are plainer.`, 'bad'));
}
export class NoAI extends Error { constructor() { super('Offline rules are selected'); this.noAI = true; } }
export const usingAI = () => getSettings().text !== 'rules';
export const isHandoff = (kind) => getSettings()[kind] === 'handoff';
export function toolName(kind) {
  const s = getSettings(), o = TOOLS[kind].options.find((x) => x.id === s[kind]) || TOOLS[kind].options[0];
  return o.short || o.name;
}

// ---------- writing ----------
// aiText({ system, prompt, json, purpose }) -> string, or a parsed object when json is true.
// purpose 'volume' uses the lighter Claude model when Opus is selected (roadmap: Sonnet for volume copy).
// images (data URLs) are looked at only on pay as you go; other tools get the words alone
export async function aiText({ system, prompt, json = false, purpose = 'main', maxTokens = 8000, task = '', images }) {
  const s = getSettings();
  const sys = system + (json ? '\nReply with one JSON object only, no other text.' : '');
  let out;
  if (s.text === 'rules') throw new NoAI();
  if (s.text === 'handoff') out = await handoffText({ system, prompt, json, task, check: json ? parseJSON : null });
  else if (s.text === 'payg') out = await paygText({ system, prompt, json, purpose, maxTokens, images });
  else if (s.text === 'claude') out = await claudeText(s, sys, prompt, purpose, maxTokens);
  else if (s.text === 'openai') out = await openaiText(s.oaBase, s.oaKey, s.oaModel, sys, prompt, json);
  else out = await pollinationsText(sys, prompt, json);
  return json ? parseJSON(out) : out.trim();
}
export function parseJSON(t) {
  let s = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(s); } catch (e) { /* find the object inside */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { /* fall through */ } }
  throw new Error('The AI reply was not in the expected format; try again');
}
async function relayText(system, prompt, json) {
  const r = await api('/api/brand?op=write', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Brand-Studio': '1' }, body: JSON.stringify({ system, prompt, json }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.text) throw new Error(j.error || `The free AI writer is unavailable (${r.status})`);
  return j.text;
}
async function pollinationsText(system, prompt, json) {
  let last, refused = false;
  for (let attempt = 0; attempt < 3 && !refused; attempt++) {
    // 413: the browser route takes less text than our server's route, so a long brief goes through the server
    try {
      const r = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'openai', messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], ...(json ? { response_format: { type: 'json_object' } } : {}), private: true }),
      });
      if (r.status === 403 || r.status === 401 || r.status === 413) { refused = true; last = Object.assign(new Error(r.status === 413 ? 'The brief is too long for the free AI writer' : 'The free AI writer refused this browser'), { tooLong: r.status === 413 }); break; } // refused in the browser: go through our server
      if (r.status === 429 || r.status >= 500) throw new Error(`The free AI writer is busy (${r.status})`);
      if (r.status === 402) throw new Error('The free AI writer has used up its free allowance for now');
      if (!r.ok) throw new Error(`The free AI writer answered ${r.status}`);
      const j = await r.json();
      const c = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (!c) throw new Error('The free AI writer gave an empty answer');
      return c;
    } catch (e) { last = e; await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1))); }
  }
  if (refused) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await relayText(system, prompt, json); } catch (e) {
        last = Object.assign(e, { tooLong: (last && last.tooLong) || /413|too long/i.test(e.message) });
        if (/allowance/.test(e.message)) break;
        await new Promise((ok) => setTimeout(ok, 2000));
      }
    }
  }
  throw last;
}
async function openaiText(base, key, model, system, prompt, json) {
  if (!key || !model) throw new Error('Add the API key and model name in Tools & keys');
  const r = await fetch(`${String(base || '').replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], ...(json ? { response_format: { type: 'json_object' } } : {}) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || `The API answered ${r.status}`);
  return j.choices[0].message.content;
}
let anthropicMod = null;
async function claudeText(s, system, prompt, purpose, maxTokens) {
  if (!s.anthropicKey) throw new Error('Add your Anthropic API key in Tools & keys');
  anthropicMod = anthropicMod || await import('https://esm.sh/@anthropic-ai/sdk@1.17.0');
  const Anthropic = anthropicMod.default;
  // the key is the team's own, used from this browser only
  const client = new Anthropic({ apiKey: s.anthropicKey, dangerouslyAllowBrowser: true });
  const model = purpose === 'volume' && s.claudeModel === 'claude-opus-5-5' ? 'claude-sonnet-5-5' : s.claudeModel || 'claude-opus-5-5';
  const params = { model, max_tokens: Math.max(1024, maxTokens), system, messages: [{ role: 'user', content: prompt }] };
  let msg;
  try {
    // if a safety check declines, the API retries on its default fallback model in the same call
    msg = model === 'claude-haiku-5-5'
      ? await client.messages.create(params)
      : await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } catch (e) {
    const st = e && e.status;
    if (st === 401) throw new Error('The Anthropic key was not accepted');
    if (st === 429) throw new Error('Claude is rate-limited right now; try again in a minute');
    throw new Error((e && e.message) || 'Claude could not be reached');
  }
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request');
  const out = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (!out) throw new Error('Claude gave an empty answer');
  return out;
}

// ---------- pictures ----------
export const aiImagesOn = () => getSettings().image !== 'compositor';
export async function aiImage(prompt, w = 1024, h = 1024, task = '') {
  const s = getSettings();
  if (s.image === 'handoff') return handoffImage({ prompt, w, h, task });
  if (s.image === 'payg') return paygImage(prompt, w, h);
  if (s.image === 'openai') {
    if (!s.imgKey || !s.imgModel) throw new Error('Add the image API key and model name in Tools & keys');
    const size = w > h * 1.2 ? '1536x1024' : h > w * 1.2 ? '1024x1536' : '1024x1024';
    const r = await fetch(`${String(s.imgBase || '').replace(/\/+$/, '')}/images/generations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.imgKey}` },
      body: JSON.stringify({ model: s.imgModel, prompt, size, n: 1 }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || `The image API answered ${r.status}`);
    const d = j.data && j.data[0];
    if (d && d.b64_json) return (await fetch(`data:image/png;base64,${d.b64_json}`)).blob();
    if (d && d.url) return (await fetch(d.url)).blob();
    throw new Error('The image API returned no picture');
  }
  if (s.image === 'pollinations') {
    const q = new URLSearchParams({ width: String(Math.min(1536, w)), height: String(Math.min(1536, h)), nologo: 'true', private: 'true', seed: String(Math.floor(Math.random() * 1e6)) });
    const url = s.pollKey ? `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?${q}` : `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${q}`;
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, s.pollKey ? { headers: { Authorization: `Bearer ${s.pollKey}` } } : {});
        const type = r.headers.get('content-type') || '';
        if (r.ok && type.startsWith('image/')) return r.blob();
        const j = await r.json().catch(() => ({}));
        throw new Error((j.error && j.error.message) || `The free image service answered ${r.status}`);
      } catch (e) { last = e; await new Promise((ok) => setTimeout(ok, 4000 * (attempt + 1))); }
    }
    throw new Error(`${last.message}. The free image service is often full: try again later, add a Pollinations key, or use photos.`);
  }
  throw new Error('AI pictures are off: choose an image tool in Tools & keys');
}

// Free stock photos with licences that allow commercial use (Openverse: CC0, public domain, CC BY).
export async function stockSearch(q, page = 1) {
  const p = new URLSearchParams({ q, page: String(page), page_size: '24', license: 'cc0,pdm,by', mature: 'false' });
  const r = await fetch(`https://api.openverse.org/v1/images/?${p}`);
  if (!r.ok) throw new Error(`Photo search answered ${r.status}`);
  const j = await r.json();
  return (j.results || []).filter((x) => x.url).map((x) => ({
    id: x.id, url: x.url, thumb: x.thumbnail || x.url, title: x.title || 'Untitled', creator: x.creator || 'unknown',
    license: `${String(x.license || '').toUpperCase()}${x.license_version ? ' ' + x.license_version : ''}`, licenseUrl: x.license_url || '',
    landing: x.foreign_landing_url || '', w: x.width, h: x.height,
    credit: `"${x.title || 'Photo'}" by ${x.creator || 'unknown'}, ${String(x.license || '').toUpperCase()}${x.license_version ? ' ' + x.license_version : ''} (via Openverse)`,
  }));
}

// ---------- voice ----------
export async function speak(textIn, voice, task = '') {
  const s = getSettings();
  const text = String(textIn || '').trim().slice(0, 2500);
  if (!text) throw new Error('There is no voice-over text');
  if (s.voice === 'handoff') return handoffVoice({ text, task });
  if (s.voice === 'payg') return paygSpeech(text);
  if (s.voice === 'eleven') {
    if (!s.elevenKey || !s.elevenVoice) throw new Error('Add the ElevenLabs key and voice ID in Tools & keys');
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.elevenVoice)}`, {
      method: 'POST', headers: { 'xi-api-key': s.elevenKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    });
    if (!r.ok) throw new Error(`ElevenLabs answered ${r.status}`);
    return r.blob();
  }
  const r = await fetch('/api/automation-tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice: voice || s.edgeVoice }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The voice service is unavailable; try again');
  return r.blob();
}
