// Small shared helpers: safe HTML templates, dialogs, toasts, downloads, images.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Safe(String(s == null ? '' : s));
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function val(v) {
  if (v == null || v === false) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(val).join('');
  return esc(v);
}
// html`<p>${userText}</p>`: every value is escaped unless it is html`` itself or raw().
export function html(strs, ...vals) {
  let o = '';
  strs.forEach((s, i) => { o += s; if (i < vals.length) o += val(vals[i]); });
  return new Safe(o);
}

export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const slug = (s) => String(s || 'brand').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 48) || 'brand';
export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
export const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export const when = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
export const titleCase = (s) => String(s || '').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1));
export const initials = (name) => {
  const w = String(name || '').replace(/[^\p{L}\p{N}\s&]/gu, ' ').split(/\s+/).filter((x) => x && !/^(&|and|the|of|co|ltd|llc|inc|pvt)$/i.test(x));
  if (!w.length) return 'B';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
};

// ---------- toasts ----------
export function toast(msg, kind = '') {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', kind === 'bad' ? 'alert' : 'status');
  el.textContent = msg;
  box.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, kind === 'bad' ? 7000 : 3800);
}

// ---------- dialogs ----------
// openDialog({ title, body: html``, actions: [{ label, value, primary, danger }], wide, onOpen(dlg) })
export function openDialog({ title, body, actions = [{ label: 'Close', value: null }], wide = false, onOpen }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = `dlg${wide ? ' wide' : ''}`;
    d.innerHTML = String(html`<form method="dialog" class="dlg-in">
      <header class="dlg-h"><h2>${title}</h2><button class="icon-btn" value="__x" formnovalidate aria-label="Close">${raw(ICON.x)}</button></header>
      <div class="dlg-b">${body}</div>
      <footer class="dlg-f">${actions.map((a, i) => html`<button class="btn ${a.primary ? 'primary' : a.danger ? 'danger' : ''}" value="${i}"${a.value === '__data' || (a.value && a.value.withData) ? '' : raw(' formnovalidate')}>${a.label}</button>`)}</footer>
    </form>`);
    document.body.append(d);
    d.addEventListener('close', () => {
      const v = d.returnValue;
      const out = v === '__x' || v === '' ? null : actions[+v] ? actions[+v].value : null;
      const data = Object.fromEntries(new FormData(d.querySelector('form')).entries());
      d.remove();
      resolve(out && typeof out === 'object' && out.withData ? { ...out, data } : out === '__data' ? data : out);
    });
    d.showModal();
    if (onOpen) onOpen(d);
  });
}
export const confirmDialog = (title, text, yes = 'Yes', danger = false) =>
  openDialog({ title, body: html`<p>${text}</p>`, actions: [{ label: 'Cancel', value: false }, { label: yes, value: true, primary: !danger, danger }] });

// ---------- files ----------
export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
export const textBlob = (s, type = 'text/plain') => new Blob([s], { type: `${type};charset=utf-8` });
export function canvasBlob(c, type = 'image/png', q = 0.92) {
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Could not export the image'))), type, q));
}
export const blobToDataURL = (b) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(b); });
export async function dataURLToBlob(u) { return (await fetch(u)).blob(); }
export function pickFile(accept, multiple = false) {
  return new Promise((ok) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.onchange = () => ok(multiple ? [...i.files] : i.files[0] || null);
    i.click();
  });
}
export function loadImage(src) {
  return new Promise((ok, no) => {
    const im = new Image();
    if (/^https?:/.test(src)) im.crossOrigin = 'anonymous';
    im.decoding = 'async';
    im.onload = () => ok(im);
    im.onerror = () => no(new Error('Image failed to load'));
    im.src = src;
  });
}
export async function blobImage(blob) {
  const u = URL.createObjectURL(blob);
  try { return await loadImage(u); } finally { setTimeout(() => URL.revokeObjectURL(u), 60000); }
}
export function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}
// ---- the studio key: every call to our server carries it; a refused key locks the studio ----
const KEY = 'epical.brandstudio.key';
export const studioKey = () => { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } };
export const setStudioKey = (k) => { try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch (e) { /* private mode */ } };
export async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${studioKey()}` } });
  if (r.status === 401) window.dispatchEvent(new CustomEvent('studio:locked'));
  return r;
}

// A remote picture, read straight if its site allows it, else through our reader (/api/brand?op=img).
export async function fetchRemoteImage(url, { direct = false } = {}) {
  if (direct) try {
    const r = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (r.ok && /^image\//.test(r.headers.get('content-type') || '')) return await r.blob();
  } catch (e) { /* fall through to the reader */ }
  const r = await api(`/api/brand?op=img&url=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Image could not be read');
  return r.blob();
}

export const ICON = {
  jobs: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="13" y="4" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="4" y="13" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="13" y="13" width="7" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  next: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12h13m0 0l-5-5m5 5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  gear: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2L5.5 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  spark: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z" fill="currentColor"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  upload: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5M5 19.5h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 15V6a1 1 0 0 1 1-1h9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};
