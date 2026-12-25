// Brand Studio "Pay as you go" (user 13 Dec 2026: "make it pay as you go for all, so we test it for faysal bank material
// and sell them"). Every job (writing, pictures, voice, filmed shots) runs on Vercel AI Gateway: one account, billed per
// use, no keys in the browser. The server signs in with the project's OIDC token; a gateway budget caps the spend.
//
// Two quality levels (Tools & keys > Pay as you go):
//   balanced: Claude Sonnet 5.5 (Haiku 5.5 for volume copy), Nano Banana 2 pictures, Veo 3.1 Fast shots, ElevenLabs v4
//   best:     Claude Opus 5.5 (Sonnet 5.5 for volume copy), GPT Image 2 pictures, Veo 3.1 shots, ElevenLabs v4
// Each answer carries its cost in dollars: the gateway's own figure when it gives one, else an estimate from the
// gateway's public price list (fetched at most every 6 hours).
const TIERS = {
  balanced: { text: 'anthropic/claude-sonnet-5.5', volume: 'anthropic/claude-haiku-5.5', image: 'google/gemini-3.1-flash-image', video: 'google/veo-3.1-fast-generate-001', voice: 'elevenlabs/eleven-v4' },
  best: { text: 'anthropic/claude-opus-5.5', volume: 'anthropic/claude-sonnet-5.5', image: 'openai/gpt-image-2', video: 'google/veo-3.1-generate-001', voice: 'elevenlabs/eleven-v4' },
};
const tierOf = (t) => TIERS[t] || TIERS.balanced;
// ElevenLabs premade voices (usable by every account); a voice ID typed in Tools & keys is used as is
const VOICES = { bella: 'hpp4J3VqNfWAUOO0d1Us', roger: 'CwhRBWXzGAHq8TQ4Fs17', rachel: '21m00Tcm4TlvDq8ikWAM', george: 'JBFqnCBsd6RMkjVDRZzb' };
const VEO_SECONDS = [4, 6, 8];
// 25 Dec (user: "video 30 seconds ki ek take mein"): the whole film in one unbroken take. Veo stops at 8 seconds; Kling 4.0
// films 3 to 30 seconds from a start frame: 1080p on Best, 720p on Balanced.
const TAKE = { best: { model: 'klingai/kling-4.0', land: '1920x1080', port: '1080x1920', res: '1080p' }, balanced: { model: 'klingai/kling-4.0', land: '1280x720', port: '720x1280', res: '720p' } };
const takeSeconds = (d) => Math.max(3, Math.min(30, Math.ceil(Number(d) || 30)));

let prices = null, pricesAt = 0;
async function priceList(fetchFn = fetch) {
  if (prices && Date.now() - pricesAt < 6 * 3600e3) return prices;
  try {
    const r = await fetchFn('https://ai-gateway.vercel.sh/v1/models');
    const j = await r.json();
    prices = Object.fromEntries((j.data || []).map((m) => [m.id, m.pricing || {}]));
    pricesAt = Date.now();
  } catch (e) { prices = prices || {}; }
  return prices;
}
const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);
const r4 = (x) => Math.round(x * 10000) / 10000;
const gwCost = (meta) => { const c = meta && meta.gateway && (meta.gateway.cost ?? meta.gateway.gatewayCost); return c != null && !isNaN(Number(c)) ? Number(c) : null; };

function textCost(p, usage) {
  if (!p || !usage) return 0;
  return num(p.input) * num(usage.inputTokens) + num(p.output) * num(usage.outputTokens);
}
function imageCost(p, usage) {
  if (!p) return 0;
  if (p.image) return num(p.image);
  const dq = p.image_dimension_quality_pricing;
  if (Array.isArray(dq)) { const d = dq.find((x) => x.size === '1K' || x.size === 'default') || dq[0]; if (d) return num(d.cost); }
  if (usage && (usage.inputTokens || usage.outputTokens)) return textCost(p, usage);
  return 0.17;   // GPT Image 2, one 1024 picture at high quality (token-priced; used only when no usage comes back)
}
function videoCost(p, seconds, res = '1080p') {
  const list = (p && p.video_duration_pricing) || [];
  const row = list.find((x) => x.resolution === res && x.audio === false) || list.find((x) => x.resolution === res) || list[0];
  return row ? num(row.cost_per_second) * seconds : 0;
}
const speechCost = (p, chars) => num(p && (p.speech_input_character_cost || p.input)) * chars;

// ---- the four jobs; `ai` is the AI SDK module (tests pass a fake) ----
// images: up to 10 data URLs (the chosen pages of a brand guidelines PDF, a website screenshot) the model looks at with the prompt
async function text(ai, { system, prompt, json, purpose, maxTokens, tier, images }) {
  const T = tierOf(tier), model = purpose === 'volume' && !(images && images.length) ? T.volume : T.text;
  const sys = String(system || '') + (json ? '\nReply with one JSON object only, no other text.' : '');
  const pics = (Array.isArray(images) ? images : []).filter((u) => /^data:image\/(jpeg|png|webp);base64,/.test(String(u))).slice(0, 10);
  const input = pics.length
    ? { messages: [{ role: 'user', content: [...pics.map((u) => ({ type: 'image', image: u })), { type: 'text', text: String(prompt || '') }] }] }
    : { prompt: String(prompt || '') };
  const r = await ai.generateText({ model, system: sys, ...input, maxOutputTokens: Math.min(16000, Math.max(1024, Number(maxTokens) || 8000)) });
  if (!r.text) throw Object.assign(new Error('The AI writer gave an empty answer'), { status: 502 });
  const cost = gwCost(r.providerMetadata) ?? textCost((await priceList())[model], r.usage);
  return { text: r.text, model, cost: r4(cost) };
}

async function image(ai, { prompt, w = 1024, h = 1024, tier }) {
  const model = tierOf(tier).image;
  const ar = w > h * 1.2 ? (w > h * 1.6 ? '16:9' : '3:2') : h > w * 1.2 ? (h > w * 1.6 ? '9:16' : '2:3') : '1:1';
  const p = (await priceList())[model];
  if (/gemini/.test(model)) {   // Nano Banana answers like a chat model, with the picture as a file
    const r = await ai.generateText({ model, prompt: `${prompt}\n\nMake one ${ar} photograph. No words, letters, logos or watermarks in the picture.`,
      providerOptions: { google: { imageConfig: { aspectRatio: ar } } } });
    const f = (r.files || []).find((x) => /^image\//.test(x.mediaType || ''));
    if (!f) throw Object.assign(new Error('The picture model returned no picture; try again or reword the prompt'), { status: 502 });
    return { bytes: Buffer.from(f.uint8Array), type: f.mediaType, model, cost: r4(gwCost(r.providerMetadata) ?? imageCost(p, null)) };
  }
  const size = w > h * 1.2 ? '1536x1024' : h > w * 1.2 ? '1024x1536' : '1024x1024';
  const r = await ai.generateImage({ model, prompt: String(prompt || ''), size, n: 1 });
  const img = r.image || (r.images && r.images[0]);
  if (!img) throw Object.assign(new Error('The picture model returned no picture'), { status: 502 });
  return { bytes: Buffer.from(img.uint8Array), type: img.mediaType || 'image/png', model, cost: r4(gwCost(r.providerMetadata) ?? imageCost(p, r.usage)) };
}

async function speech(ai, { text: t, voice, tier, prev, next, seed, lang }) {
  const model = tierOf(tier).voice, txt = String(t || '').trim().slice(0, 2500);
  if (!txt) throw Object.assign(new Error('There is no voice-over text'), { status: 400 });
  const v = VOICES[voice] || (/^[A-Za-z0-9]{16,32}$/.test(String(voice || '')) ? voice : VOICES.bella);
  // 22 Dec (Faysal spot: "first 2 lines good, then it got worse"): each line used to be spoken cold. Now the lines either
  // side go with it (ElevenLabs previousText / nextText), one seed per spot and steadier settings keep the read consistent,
  // and `language` names the language (Urdu lines arrive in Urdu script). If the gateway refuses the extras, plain read.
  const ctxT = (x) => (x ? String(x).trim().slice(0, 1000) : undefined);
  const el = { voiceSettings: { stability: 0.6, similarityBoost: 0.8, style: 0.15, useSpeakerBoost: true },
    ...(ctxT(prev) ? { previousText: ctxT(prev) } : {}), ...(ctxT(next) ? { nextText: ctxT(next) } : {}),
    ...(Number.isInteger(seed) && seed >= 0 ? { seed } : {}) };
  const base = { model, text: txt, voice: v, outputFormat: 'mp3', ...(/^[a-z]{2}$/.test(String(lang || '')) ? { language: lang } : {}) };
  let r;
  try { r = await ai.generateSpeech({ ...base, providerOptions: { elevenlabs: el } }); }
  catch (e) { if (Number(e && (e.statusCode || e.status)) >= 500 || /rate|credit|budget/i.test(String(e && e.message))) throw e; r = await ai.generateSpeech({ model, text: txt, voice: v, outputFormat: 'mp3' }); }
  return { bytes: Buffer.from(r.audio.uint8Array), type: r.audio.mediaType || 'audio/mpeg', model, cost: r4(speechCost((await priceList())[model], txt.length)) };
}

// Music for a commercial (21 Dec: Brand Studio is commercial-only): an instrumental bed composed to the spot's length by
// ElevenLabs Music on the gateway (generateSpeech with musicLengthMs), about a quarter of a cent a second.
const MUSIC_MODEL = 'elevenlabs/music-v2.5';
async function music(ai, { prompt, seconds }) {
  const sec = Math.max(5, Math.min(120, Math.round(Number(seconds) || 30)));
  const txt = String(prompt || '').trim().slice(0, 1500);
  if (!txt) throw Object.assign(new Error('Describe the music first'), { status: 400 });
  const r = await ai.generateSpeech({ model: MUSIC_MODEL, text: txt, providerOptions: { elevenlabs: { musicLengthMs: sec * 1000, forceInstrumental: true } } });
  const p = (await priceList())[MUSIC_MODEL];
  return { bytes: Buffer.from(r.audio.uint8Array), type: r.audio.mediaType || 'audio/mpeg', model: MUSIC_MODEL, cost: r4(num(p && p.speech_output_cost_per_second) * sec) };
}

// Filmed shots run as gateway jobs: start returns at once; the page checks the status every few seconds.
const veoSeconds = (d) => VEO_SECONDS.find((s) => s >= (Number(d) || 5)) || 8;
async function videoStart(ai, { prompt, format, dur, frame, tier, take }) {
  const T = take ? TAKE[tier] || TAKE.balanced : null;
  const model = T ? T.model : tierOf(tier).video, seconds = T ? takeSeconds(dur) : veoSeconds(dur);
  const portrait = format === '9:16';
  const opts = { model, duration: seconds, aspectRatio: portrait ? '9:16' : '16:9', resolution: T ? (portrait ? T.port : T.land) : portrait ? '1080x1920' : '1920x1080', generateAudio: false };
  const text = String(prompt || '').slice(0, T ? 8000 : 2000);
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(String(frame || ''));
  let r;
  try { r = await ai.experimental_startVideo({ ...opts, prompt: m ? { image: m[2], text } : text }); }
  catch (e) {   // a start frame too big for the job: film from the words alone
    if (!T && m && /413|too large/i.test(String(e && (e.statusCode || e.message)))) r = await ai.experimental_startVideo({ ...opts, prompt: text });
    else throw e;
  }
  return { model, operation: r.operation, seconds, cost: r4(videoCost((await priceList())[model], seconds, T ? T.res : '1080p')) };
}
async function videoStatus(ai, { model, operation }) {
  if (![...Object.values(TIERS).map((t) => t.video), ...Object.values(TAKE).map((t) => t.model)].includes(model)) throw Object.assign(new Error('Unknown video model'), { status: 400 });
  const s = await ai.experimental_getVideoStatus(model, { operation });
  if (s.status === 'pending') return { status: 'pending' };
  if (s.status === 'error') return { status: 'error', error: s.message || s.error || 'The video model could not make this shot' };
  const v = (s.videos || [])[0];
  if (!v) return { status: 'error', error: 'The video model returned no clip' };
  return { status: 'completed', video: v };
}

module.exports = { TAKE, takeSeconds, TIERS, VOICES, MUSIC_MODEL, tierOf, text, image, speech, music, videoStart, videoStatus, veoSeconds, priceList, textCost, imageCost, videoCost, speechCost, _setPrices: (p) => { prices = p; pricesAt = Date.now(); } };
