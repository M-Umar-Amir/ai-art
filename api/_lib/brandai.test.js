// node --test api/_lib/brandai.test.js — Brand Studio pay as you go (13 Dec 2026): models per tier, costs, video jobs.
// A fake AI SDK module: nothing is sent and nothing is billed.
const test = require('node:test');
const assert = require('node:assert/strict');
const brandai = require('./brandai');
const { plain } = require('../brand-ai');

brandai._setPrices({
  'anthropic/claude-sonnet-5.5': { input: '0.000002', output: '0.00001' },
  'anthropic/claude-haiku-5.5': { input: '0.0000001', output: '0.0000005' },
  'google/gemini-3.1-flash-image': { image_dimension_quality_pricing: [{ size: '1K', cost: '0.067' }] },
  'openai/gpt-image-2': { input: '0.000005', output: '0.00003' },
  'elevenlabs/eleven-v4': { speech_input_character_cost: '0.00008' },
  'google/veo-3.1-fast-generate-001': { video_duration_pricing: [{ resolution: '1080p', audio: true, cost_per_second: '0.15' }, { resolution: '1080p', audio: false, cost_per_second: '0.1' }] },
});
const calls = [];
const fake = {
  generateText: async (o) => { calls.push(['text', o]); return /image/.test(o.model)
    ? { text: '', files: [{ mediaType: 'image/png', uint8Array: new Uint8Array([1, 2, 3]) }] }
    : { text: 'hello', usage: { inputTokens: 1000, outputTokens: 500 } }; },
  generateImage: async (o) => { calls.push(['image', o]); return { image: { uint8Array: new Uint8Array([9]), mediaType: 'image/png' }, usage: {} }; },
  generateSpeech: async (o) => { calls.push(['speech', o]); return { audio: { uint8Array: new Uint8Array([7]), mediaType: 'audio/mpeg' } }; },
  experimental_startVideo: async (o) => { calls.push(['vstart', o]); if (o.prompt.image === 'BIG') throw Object.assign(new Error('Request too large'), { statusCode: 413 }); return { operation: { id: 'op1' } }; },
  experimental_getVideoStatus: async (m, { operation }) => (operation.id === 'done' ? { status: 'completed', videos: [{ type: 'url', url: 'https://x/v.mp4', mediaType: 'video/mp4' }] } : { status: 'pending' }),
};

test('writing: Sonnet on balanced, Haiku for volume, Opus on best; cost from tokens', async () => {
  const r = await brandai.text(fake, { system: 's', prompt: 'p', json: true });
  assert.equal(r.model, 'anthropic/claude-sonnet-5.5');
  assert.equal(r.cost, 0.007);   // 1000 x $2/M + 500 x $10/M
  assert.match(calls.at(-1)[1].system, /JSON object only/);
  assert.equal((await brandai.text(fake, { prompt: 'p', purpose: 'volume' })).model, 'anthropic/claude-haiku-5.5');
  assert.equal((await brandai.text(fake, { prompt: 'p', tier: 'best' })).model, 'anthropic/claude-opus-5.5');
});

test('pictures: Nano Banana answers with a file, GPT Image on best', async () => {
  const a = await brandai.image(fake, { prompt: 'a bank', w: 1920, h: 1080 });
  assert.equal(a.model, 'google/gemini-3.1-flash-image'); assert.equal(a.cost, 0.067); assert.equal(a.bytes.length, 3);
  assert.match(calls.at(-1)[1].prompt, /16:9/);
  const b = await brandai.image(fake, { prompt: 'a bank', tier: 'best', w: 1024, h: 1536 });
  assert.equal(b.model, 'openai/gpt-image-2'); assert.equal(calls.at(-1)[1].size, '1024x1536');
});

test('voice: ElevenLabs v4, premade voice by name, cost per letter', async () => {
  const r = await brandai.speech(fake, { text: 'x'.repeat(1000), voice: 'roger' });
  assert.equal(r.cost, 0.08);
  assert.equal(calls.at(-1)[1].voice, brandai.VOICES.roger);
  await assert.rejects(brandai.speech(fake, { text: '  ' }), /no voice-over/);
});

test('video: Veo lengths 4/6/8, no sound, portrait for 9:16, big frame falls back to words', async () => {
  assert.deepEqual([3, 5, 6, 7, 12].map(brandai.veoSeconds), [4, 6, 6, 8, 8]);
  const r = await brandai.videoStart(fake, { prompt: 'p', format: '9:16', dur: 5, frame: 'data:image/jpeg;base64,AAAA' });
  const o = calls.at(-1)[1];
  assert.equal(o.aspectRatio, '9:16'); assert.equal(o.generateAudio, false); assert.equal(o.prompt.image, 'AAAA');
  assert.equal(r.seconds, 6); assert.equal(r.cost, 0.6);   // 6 s x $0.10 (no sound)
  await brandai.videoStart(fake, { prompt: 'p', format: '16:9', dur: 4, frame: 'data:image/jpeg;base64,BIG' });
  assert.equal(calls.at(-1)[1].prompt, 'p');
  assert.deepEqual(await brandai.videoStatus(fake, { model: r.model, operation: { id: 'op1' } }), { status: 'pending' });
  assert.equal((await brandai.videoStatus(fake, { model: r.model, operation: { id: 'done' } })).video.url, 'https://x/v.mp4');
  await assert.rejects(brandai.videoStatus(fake, { model: 'evil/model', operation: {} }), /Unknown video model/);
});

test('errors in plain words', () => {
  assert.equal(plain({ message: 'Insufficient credits' }).status, 402);
  assert.match(plain({ message: 'Budget exceeded for project' }).error, /cap/);
  assert.equal(plain({ statusCode: 429 }).status, 429);
});

test('music: an instrumental bed of the asked length, priced per second', async () => {
  brandai._setPrices({ 'elevenlabs/music-v2.5': { speech_output_cost_per_second: '0.0025' } });
  const r = await brandai.music(fake, { prompt: 'warm piano, hopeful', seconds: 30 });
  const o = calls.at(-1)[1];
  assert.equal(o.model, 'elevenlabs/music-v2.5');
  assert.deepEqual(o.providerOptions.elevenlabs, { musicLengthMs: 30000, forceInstrumental: true });
  assert.equal(r.cost, 0.075);
  await assert.rejects(brandai.music(fake, { prompt: ' ' }), /Describe the music/);
});

test('speech: context lines, seed and language go to ElevenLabs; a refusal falls back to a plain read', async () => {
  await brandai.speech(fake, { text: 'Amanat lautana', voice: 'bella', prev: 'Phir bhi', next: 'Faysal Islami', seed: 42, lang: 'ur' });
  const o = calls.at(-1)[1];
  assert.equal(o.language, 'ur');
  assert.equal(o.providerOptions.elevenlabs.previousText, 'Phir bhi');
  assert.equal(o.providerOptions.elevenlabs.nextText, 'Faysal Islami');
  assert.equal(o.providerOptions.elevenlabs.seed, 42);
  let n = 0;
  const picky = { generateSpeech: async (x) => { n++; if (x.providerOptions) throw Object.assign(new Error('bad option'), { statusCode: 400 }); return { audio: { uint8Array: new Uint8Array([1]), mediaType: 'audio/mpeg' } }; } };
  const r = await brandai.speech(picky, { text: 'x', prev: 'y' });
  assert.equal(n, 2); assert.equal(r.bytes.length, 1);
});

test('one take: Kling 4.0 up to 30 s from the start frame, 1080p on Best, 720p on Balanced, long prompt kept', async () => {
  brandai._setPrices({ 'klingai/kling-4.0': { video_duration_pricing: [{ resolution: '720p', cost_per_second: '0.157' }, { resolution: '1080p', cost_per_second: '0.235' }, { resolution: '1080p', cost_per_second: '0.141' }] } });
  assert.deepEqual([1, 26.5, 44].map(brandai.takeSeconds), [3, 27, 30]);
  const r = await brandai.videoStart(fake, { take: true, tier: 'best', prompt: 'x'.repeat(5000), format: '16:9', dur: 26.5, frame: 'data:image/jpeg;base64,AAAA' });
  const o = calls.at(-1)[1];
  assert.equal(o.model, 'klingai/kling-4.0'); assert.equal(o.duration, 27); assert.equal(o.resolution, '1920x1080'); assert.equal(o.prompt.image, 'AAAA'); assert.equal(o.prompt.text.length, 5000);
  assert.equal(r.cost, 6.345);
  const b = await brandai.videoStart(fake, { take: true, tier: 'balanced', prompt: 'p', dur: 15 });
  assert.equal(calls.at(-1)[1].resolution, '1280x720'); assert.equal(b.cost, 2.355);
  await assert.rejects(brandai.videoStart(fake, { take: true, prompt: 'p', dur: 30, frame: 'data:image/jpeg;base64,BIG' }), /too large/);   // never a paid take without its frame
  assert.equal((await brandai.videoStatus(fake, { model: r.model, operation: { id: 'op1' } })).status, 'pending');
});
