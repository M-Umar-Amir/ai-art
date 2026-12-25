// Everything a brand job holds lives in this browser (IndexedDB): one private workspace per client,
// nothing on our server. Projects are JSON; pictures, logos and videos are stored as files (blobs).
// Settings and API keys live in localStorage on this device only.
import { uid, blobImage } from './util.js';

const DB = 'epical-brand-studio';
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' }).createIndex('project', 'projectId');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error || new Error('This browser blocked local storage'));
  });
  return dbp;
}
// One transaction; fn issues its requests synchronously and may return the one whose result is wanted.
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode);
    let result;
    const r = fn(t.objectStore(store));
    if (r instanceof IDBRequest) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => ok(result);
    t.onerror = () => no(t.error);
    t.onabort = () => no(t.error || new Error('Storage was full or blocked'));
  });
}

export async function listProjects() {
  const all = await tx('projects', 'readonly', (s) => s.getAll());
  return (all || []).sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}
export const getProject = (id) => tx('projects', 'readonly', (s) => s.get(id));
export async function saveProject(p) {
  p.updated = new Date().toISOString();
  await tx('projects', 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(p))));
  return p;
}
export async function deleteProject(id) {
  const ids = await tx('assets', 'readonly', (s) => s.index('project').getAllKeys(id));
  await tx('assets', 'readwrite', (s) => { (ids || []).forEach((k) => s.delete(k)); });
  await tx('projects', 'readwrite', (s) => s.delete(id));
  for (const k of ids || []) dropCache(k);
}

// ---------- assets (files) ----------
export async function putAsset(projectId, blob, meta = {}) {
  const id = meta.id || uid('a_');
  await tx('assets', 'readwrite', (s) => s.put({ id, projectId, blob, type: blob.type, size: blob.size, name: meta.name || '', kind: meta.kind || 'file', meta, created: new Date().toISOString() }));
  dropCache(id);
  return id;
}
export const getAsset = (id) => (id ? tx('assets', 'readonly', (s) => s.get(id)) : Promise.resolve(null));
export async function deleteAsset(id) { if (!id) return; await tx('assets', 'readwrite', (s) => s.delete(id)); dropCache(id); }
export const projectAssets = (projectId) => tx('assets', 'readonly', (s) => s.index('project').getAll(projectId));
export async function assetBlob(id) { const a = await getAsset(id); return a ? a.blob : null; }

const urls = new Map(), imgs = new Map();
function dropCache(id) { if (urls.has(id)) URL.revokeObjectURL(urls.get(id)); urls.delete(id); imgs.delete(id); }
export async function assetURL(id) {
  if (!id) return '';
  if (urls.has(id)) return urls.get(id);
  const b = await assetBlob(id);
  if (!b) return '';
  const u = URL.createObjectURL(b);
  urls.set(id, u);
  return u;
}
export function assetImage(id) {
  if (!id) return Promise.resolve(null);
  if (!imgs.has(id)) imgs.set(id, assetBlob(id).then((b) => (b ? blobImage(b) : null)).catch(() => null));
  return imgs.get(id);
}

// ---------- settings (this device only) ----------
const SKEY = 'epical.brandstudio.settings';
export const DEFAULT_SETTINGS = {
  reviewer: '',
  text: 'payg', image: 'payg', voice: 'payg', video: 'payg', payTier: 'best', payVoice: 'bella',
  hoText: 'chatgpt', hoImage: 'chatgpt', hoVideo: 'kling', hoVoice: 'elevenlabs',
  claudeModel: 'claude-opus-5-5', anthropicKey: '',
  oaBase: 'https://api.openai.com/v1', oaKey: '', oaModel: '',
  imgBase: 'https://api.openai.com/v1', imgKey: '', imgModel: '',
  pollKey: '', elevenKey: '', elevenVoice: '', edgeVoice: 'en-GB-SoniaNeural',
};
export function getSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SKEY) || '{}') || {}; } catch (e) { saved = {}; }
  // 9 Dec 2026: the studio runs on the team's own subscriptions. Move a device that was on the old free defaults over,
  // once; a device that chose a paid key (Claude, OpenAI, ElevenLabs) keeps it.
  const v0 = Number(saved.v) || 0;   // 25 Dec: compared as steps; with !== every load undid the team's own choices
  if (v0 < 2) {
    if (!saved.text || saved.text === 'pollinations') saved.text = 'handoff';
    if (!saved.image || saved.image === 'compositor' || saved.image === 'pollinations') saved.image = 'handoff';
    if (!saved.video || saved.video === 'canvas') saved.video = 'handoff';
    saved.v = 2;
    try { localStorage.setItem(SKEY, JSON.stringify(saved)); } catch (e) { /* private mode */ }
  }
  // 13 Dec 2026: pay as you go for every job (user: "make it pay as you go for all"), once per device
  if (v0 < 3) {
    ['text', 'image', 'voice', 'video'].forEach((k) => { saved[k] = 'payg'; });
    saved.v = 3;
    try { localStorage.setItem(SKEY, JSON.stringify(saved)); } catch (e) { /* private mode */ }
  }
  // 21 Dec 2026: the studio is commercial-only, top quality (user chose Veo 3.1 full): every device moves to Best once
  if (v0 < 4) {
    saved.payTier = 'best'; ['text', 'image', 'voice', 'video'].forEach((k) => { saved[k] = 'payg'; });
    saved.v = 4;
    try { localStorage.setItem(SKEY, JSON.stringify(saved)); } catch (e) { /* private mode */ }
  }
  return { ...DEFAULT_SETTINGS, ...saved };
}
export function saveSettings(s) { localStorage.setItem(SKEY, JSON.stringify(s)); }
export function forgetKeys() {
  const s = getSettings();
  ['anthropicKey', 'oaKey', 'imgKey', 'pollKey', 'elevenKey'].forEach((k) => { s[k] = ''; });
  saveSettings(s);
}
