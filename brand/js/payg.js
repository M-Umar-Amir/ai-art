// Pay as you go (13 Dec 2026): every job on Vercel AI Gateway through /api/brand-ai, billed per use to the Epical account.
// Each job's cost is added to a spending record on this device, per brand job, so a client can be quoted from real numbers
// ("this campaign used $18 of AI"). The server sets the price from the gateway's own price list.
import { getSettings } from './store.js';
import { api, toast, sleep } from './util.js';

const LKEY = 'epical.brandstudio.spend';
export const PAYG_TIERS = [['balanced', 'Balanced: Claude Sonnet, Nano Banana, Veo 3.1 Fast'], ['best', 'Best: Claude Opus, GPT Image, Veo 3.1 full (top quality, about 2x the filming cost)']];
export const PAYG_VOICES = [['bella', 'Bella, warm female (ElevenLabs)'], ['rachel', 'Rachel, calm female (ElevenLabs)'], ['roger', 'Roger, confident male (ElevenLabs)'], ['george', 'George, British male (ElevenLabs)']];

// ---- spending record (this device) ----
const jobId = () => (/^#\/p\/([^/]+)/.exec(location.hash) || [])[1] || 'none';
export function ledger() { try { return JSON.parse(localStorage.getItem(LKEY) || '[]') || []; } catch (e) { return []; } }
function record(kind, model, cost) {
  const c = Number(cost) || 0;
  const l = ledger();
  l.push({ p: jobId(), at: new Date().toISOString(), kind, model, cost: c });
  try { localStorage.setItem(LKEY, JSON.stringify(l.slice(-5000))); } catch (e) { /* full: keep going */ }
  window.dispatchEvent(new CustomEvent('payg:spent', { detail: { kind, cost: c } }));
}
export function spentBy(pid) {
  const l = ledger().filter((x) => !pid || x.p === pid);
  const by = {};
  for (const x of l) by[x.kind] = (by[x.kind] || 0) + x.cost;
  return { total: l.reduce((a, x) => a + x.cost, 0), count: l.length, by };
}
export function clearLedger(pid) { localStorage.setItem(LKEY, JSON.stringify(pid ? ledger().filter((x) => x.p !== pid) : [])); }
export const usd = (x) => `$${(Number(x) || 0).toFixed(Number(x) >= 10 ? 2 : 3)}`;

async function fail(r) {
  const j = await r.json().catch(() => ({}));
  throw new Error(j.error || `The AI service answered ${r.status}`);
}
const post = (op, payload) => api(`/api/brand-ai?op=${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tier: getSettings().payTier, ...payload }) });

// ---- the jobs ----
export async function paygText({ system, prompt, json, purpose, maxTokens, images }) {
  const r = await post('text', { system, prompt, json, purpose, maxTokens, images });
  if (!r.ok) await fail(r);
  const j = await r.json();
  record('writing', j.model, j.cost);
  return j.text;
}
async function media(op, kind, payload) {
  const r = await post(op, payload);
  if (!r.ok) await fail(r);
  const blob = await r.blob();
  record(kind, r.headers.get('X-Model') || '', r.headers.get('X-Cost'));
  return blob;
}
export const paygImage = (prompt, w, h) => media('image', 'pictures', { prompt, w, h });
// extra (22 Dec): { prev, next, seed, lang } so each line is read in context, with one seed per spot
export const paygSpeech = (text, voice, extra = {}) => media('speech', 'voice', { text, voice: voice || getSettings().payVoice, ...extra });
// 21 Dec: an instrumental music bed composed to the spot's length (ElevenLabs Music, about 8 cents for 30 seconds)
export const paygMusic = (prompt, seconds) => media('music', 'music', { prompt, seconds });

// A filmed shot: start the job, then check every 6 seconds (a clip takes 1 to 4 minutes). onStatus gets plain words.
const toDataURL = (blob) => new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = no; fr.readAsDataURL(blob); });
async function smallFrame(blob) {   // a JPEG under ~400 KB, so the job's start request stays small
  if (!blob) return null;
  const bmp = await createImageBitmap(blob), k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const out = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.82));
  return toDataURL(out);
}
// 25 Dec: take = one unbroken film of up to 30 seconds (Kling 4.0). It costs dollars and takes minutes, so its job is handed to
// onJob to be saved: after a closed tab or a long wait, passing it back as `job` picks the same film up without paying again.
export async function paygVideo({ prompt, format, dur, frame, take = false, job = null, onJob = () => {}, onStatus = () => {} }) {
  if (!job) {
    onStatus(take ? 'Starting the take…' : 'Starting the shot…');
    const f = frame ? await smallFrame(await frame()).catch(() => null) : null;
    if (take && frame && !f) throw new Error('The start frame could not be read; make the frame again');
    const r = await post('video-start', { prompt, format, dur, frame: f, take });
    if (!r.ok) await fail(r);
    job = await r.json();
    await onJob(job);
  }
  const t0 = Date.now();
  for (;;) {
    await sleep(take ? 15000 : 6000);
    const s = await post('video-status', { model: job.model, operation: job.operation });
    if (!s.ok) await fail(s);
    if (s.headers.get('X-Status') === 'completed' || /^video\//.test(s.headers.get('content-type') || '')) {
      const blob = await s.blob();
      record('video', job.model, job.cost);
      await onJob(null);
      return blob;
    }
    const j = await s.json();
    if (j.status === 'error') await onJob(null);
    if (j.status === 'error') throw new Error(j.error || 'The video model could not make this shot');
    const sec = Math.round((Date.now() - t0) / 1000);
    onStatus(take ? `Filming the ${job.seconds}-second take… ${Math.floor(sec / 60)} min ${sec % 60} s (a long take can need 10 minutes or more)` : `Filming the ${job.seconds}-second shot… ${sec} s (usually 1 to 4 minutes)`);
    if (sec > (take ? 2700 : 900)) throw new Error(take ? 'The take is still being filmed: press Film again later to pick it up, nothing is charged twice' : 'The shot is taking over 15 minutes; try again later');
  }
}
export function noteSpent() {
  let last = 0;
  window.addEventListener('payg:spent', (e) => { if (Date.now() - last > 4000 && e.detail.cost > 0.05) { last = Date.now(); toast(`${e.detail.kind}: ${usd(e.detail.cost)} of AI used`); } });
}
