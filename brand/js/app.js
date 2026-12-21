// Brand Studio shell: router, the ladder in the sidebar, home, tools & keys, step frame and approvals.
import { $, $$, html, raw, esc, ICON, toast, openDialog, confirmDialog, download, textBlob, debounce, when, plural, pickFile, blobToDataURL, dataURLToBlob, slug, api, studioKey, setStudioKey } from './util.js';
import { listProjects, getProject, saveProject, deleteProject, getSettings, saveSettings, forgetKeys, projectAssets, putAsset, assetURL } from './store.js';
import { STEPS, stepOf, STATUS, newProject } from './model.js';
import { TOOLS, EDGE_VOICES } from './providers.js';
import { spentBy, ledger, clearLedger, usd, noteSpent } from './payg.js';
import { SUBS } from './handoff.js';
const HO_PREF = { text: 'hoText', image: 'hoImage', video: 'hoVideo', voice: 'hoVoice' };
import { dropBrandCache } from './kit.js';
import { appIcon, STEP_ICON, THEMES, getTheme, setTheme } from './look.js';

const main = $('#main');
let current = null;          // the open project
let pendingFile = null;      // a PDF chosen on the home page, read by the intake step
let renderToken = 0;

// ---------- chrome ----------
$('#menuBtn').innerHTML = ICON.menu;
$('#sideClose').innerHTML = ICON.x;
const app = $('#app');
function menu(open) {
  app.classList.toggle('menu-open', open);
  $('#scrim').hidden = !open;
  $('#menuBtn').setAttribute('aria-expanded', String(open));
  if (open) $('#side').querySelector('a,button').focus();
}
$('#menuBtn').addEventListener('click', () => menu(true));
$('#sideClose').addEventListener('click', () => menu(false));
$('#scrim').addEventListener('click', () => menu(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && app.classList.contains('menu-open')) menu(false); });

function sidebar() {
  const body = $('#sideBody');
  const route = parse();
  if (!current) {
    body.innerHTML = String(html`
      <nav class="side-nav" aria-label="Studio">
        <a class="side-link" href="#/"${route.page === 'home' ? raw(' aria-current="page"') : ''}>${raw(ICON.jobs)} Brand jobs</a>
        <a class="side-link" href="#/settings"${route.page === 'settings' ? raw(' aria-current="page"') : ''}>${raw(ICON.gear)} Tools &amp; keys</a>
      </nav>
      <div class="side-foot"><button class="side-link" type="button" data-act="lock">${raw(ICON.lock)} Lock the studio</button></div>`);
    return;
  }
  const p = current;
  body.innerHTML = String(html`
    <button class="proj" type="button" data-act="switch" aria-label="Switch brand job (current: ${p.brief.name || p.name})">
      <span class="proj-logo" id="sideLogo"></span>
      <span style="min-width:0;flex:1"><span class="proj-name">${p.brief.name || p.name}</span><small>${approvedCount(p)} of ${STEPS.length} approved</small>${dots(p)}</span>
    </button>
    <p class="side-section" id="ladderLabel">Steps</p>
    <ol class="ladder" aria-labelledby="ladderLabel">
      ${STEPS.map((s) => { const st = p.steps[s.key].status; return html`<li data-hue="${s.key}"><a href="#/p/${p.id}/${s.key}" data-st="${st}"${route.step === s.key ? raw(' aria-current="page"') : ''}>
        ${raw(appIcon(s.key, 32))}
        <span class="t">${s.title}<small>${s.sub}</small></span>
        <span class="st">${st === 'approved' ? raw(`<span class="ok">${ICON.check}</span>`) : st === 'review' ? raw('<span class="dot"></span>') : ''}<span class="sr">${STATUS[st]}</span></span></a></li>`; })}
    </ol>
    <div class="side-foot">
      <button class="side-link" type="button" data-act="export-all">${raw(ICON.down)} Download everything</button>
      <button class="side-link" type="button" data-act="backup">${raw(ICON.copy)} Back up this job</button>
      <a class="side-link" href="#/settings">${raw(ICON.gear)} Tools &amp; keys</a>
      <a class="side-link" href="#/">${raw(ICON.jobs)} All brand jobs</a>
      <button class="side-link" type="button" data-act="lock">${raw(ICON.lock)} Lock the studio</button>
      <p class="save-state" id="saveState">${saveText()}</p>
    </div>`);
  logoThumb(p).then((src) => { const el = $('#sideLogo'); if (el && src) el.innerHTML = `<img alt="" src="${esc(src)}">`; });
}
const approvedCount = (p) => STEPS.filter((s) => p.steps[s.key].status === 'approved').length;
const dots = (p) => html`<span class="steps-dots" aria-hidden="true">${STEPS.map((s) => html`<i class="${p.steps[s.key].status}" data-hue="${s.key}"></i>`)}</span>`;
async function logoThumb(p) {
  const L = p.brief.logo || {};
  if (L.kind === 'image' && L.asset) return assetURL(L.asset);
  if (L.thumb) return L.thumb;
  return '';
}

$('#side').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (e.target.closest('a')) menu(false);
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'switch') location.hash = '#/';
  if (act === 'export-all') { menu(false); exportAll(); }
  if (act === 'backup') backup(current);
  if (act === 'lock') { menu(false); await flush(); lock('The studio is locked on this device.'); }
});

// ---------- router ----------
function parse() {
  const h = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (h[0] === 'settings') return { page: 'settings' };
  if (h[0] === 'p' && h[1]) return { page: 'step', id: h[1], step: h[2] || '', tab: h[3] || '' };
  return { page: 'home' };
}
async function route() {
  if (/^#k=/.test(location.hash)) return;
  const token = ++renderToken;
  const r = parse();
  if (r.page !== 'step') {
    if (current) await flush();
    current = null;
    document.body.dataset.hue = 'studio';
    sidebar();
    $('#topTitle').textContent = 'Brand Studio';
    if (r.page === 'settings') settingsPage(); else await homePage();
    focusMain();
    return;
  }
  if (!current || current.id !== r.id) {
    if (current) await flush();
    current = await getProject(r.id);
    dropBrandCache();
    if (!current) { toast('That brand job is not in this browser', 'bad'); location.hash = '#/'; return; }
    migrate(current);
  }
  if (!r.step || !stepOf(r.step)) {
    const next = STEPS.find((s) => current.steps[s.key].status !== 'approved') || STEPS[0];
    location.replace(`#/p/${current.id}/${next.key}`);
    return;
  }
  if (token !== renderToken) return;
  sidebar();
  $('#topTitle').textContent = current.brief.name || current.name;
  await stepPage(current, stepOf(r.step), r.tab, token);
  focusMain();
}
function focusMain() {
  main.focus({ preventScroll: true }); window.scrollTo(0, 0);
  main.classList.remove('enter'); void main.offsetWidth; main.classList.add('enter');
}
window.addEventListener('hashchange', route);

function migrate(p) {
  STEPS.forEach((s) => { p.steps[s.key] = p.steps[s.key] || { status: 'todo', notes: [] }; p.steps[s.key].notes = p.steps[s.key].notes || []; });
  const fresh = newProject();
  ['identity', 'design', 'images', 'video', 'spot', 'campaign'].forEach((k) => { p[k] = { ...fresh[k], ...(p[k] || {}) }; });
}

// ---------- saving ----------
let savedAt = null, saving = false;
function saveText() { return saving ? 'Saving…' : savedAt ? `Saved in this browser at ${savedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Saved in this browser'; }
function showSave() { const el = $('#saveState'); if (el) el.textContent = saveText(); }
const saveNow = debounce(() => {
  if (!current) return;
  saveProject(current).then(() => { savedAt = new Date(); }).catch((e) => toast(`Not saved: ${e.message}`, 'bad')).finally(() => { saving = false; showSave(); });
}, 500);
function saveSoon() { saving = true; showSave(); saveNow(); }
async function flush() { if (current) await saveProject(current).catch(() => {}); }
window.addEventListener('pagehide', () => { if (current) saveProject(current); });

// ---------- a step ----------
async function stepPage(p, S, tab, token) {
  const st = p.steps[S.key];
  const tabs = S.tabs || null;
  const activeTab = tabs ? (tabs.find((t) => t[0] === tab) || tabs[0])[0] : '';
  document.body.dataset.hue = S.key;
  main.innerHTML = String(html`
    <div class="page-h">
      <div class="ph-id">${raw(appIcon(S.key, 64))}
        <div><p class="eyebrow">${S.n ? `Step ${S.n} of ${STEPS.length - 1}` : 'Start here'}</p><h1>${S.title}</h1></div></div>
      <span class="pill ${st.status}" id="statusPill">${STATUS[st.status]}</span>
      <p class="lead">${S.lead}</p>
    </div>
    ${tabs ? html`<nav class="tabs" aria-label="${S.title}">${tabs.map(([k, label]) => html`<a href="#/p/${p.id}/${S.key}/${k}"${k === activeTab ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav>` : ''}
    ${S.key !== 'brief' && p.steps.brief.status !== 'approved' ? html`<div class="notice warn" style="margin-bottom:24px"><span>${raw(ICON.spark)}</span><span><b>The brief is not approved yet.</b> You can work here, but every step reads the brief, so approve it first to keep the work consistent. <a href="#/p/${p.id}/brief">Open the brief</a></span></div>` : ''}
    <div id="stepBody"><div class="row muted"><span class="spin"></span> Loading…</div></div>
    <section id="approveArea"></section>`);
  const ctx = makeCtx(p, S, activeTab);
  try {
    const mod = await S.load();
    if (token !== renderToken) return;
    await mod.render($('#stepBody'), ctx);
  } catch (e) {
    console.error(e);
    $('#stepBody').innerHTML = String(html`<div class="notice bad"><span><b>This step could not load.</b> ${e.message}</span></div>`);
  }
  approveArea(p, S);
}
function makeCtx(p, S, tab) {
  const ctx = {
    p, step: S, tab,
    save() { saveSoon(); },
    // something in a step changed: an approved step needs approval again
    touch(key = S.key) {
      const st = p.steps[key];
      if (st.status === 'approved') { st.status = 'review'; st.by = ''; st.at = ''; toast('Changed after approval: this step needs approval again'); }
      else if (st.status === 'todo') st.status = 'review';
      saveSoon();
      refreshStatus(p, S);
    },
    rerender: () => route(),
    takePendingFile() { const f = pendingFile; pendingFile = null; return f; },
    refreshSide: () => sidebar(),
  };
  return ctx;
}
function refreshStatus(p, S) {
  const pill = $('#statusPill');
  if (pill) { const st = p.steps[S.key].status; pill.className = `pill ${st}`; pill.textContent = STATUS[st]; }
  approveArea(p, S);
  sidebar();
}
function approveArea(p, S) {
  const box = $('#approveArea');
  if (!box) return;
  const st = p.steps[S.key];
  const blocked = S.key !== 'brief' && p.steps.brief.status !== 'approved';
  const open = (st.notes || []).filter((n) => !n.done).length;
  box.innerHTML = String(html`
    <div class="approve-bar ${st.status === 'approved' ? 'done' : ''}">
      ${st.status === 'approved'
    ? html`<span>${raw(ICON.check)} <b>Approved</b> by ${st.by || 'the team'} · ${when(st.at)}</span>
           <span class="row" style="gap:8px"><button class="btn" type="button" data-act="reopen">Reopen</button>${STEPS[S.n + 1] ? html`<a class="btn primary" data-hue="${STEPS[S.n + 1].key}" href="#/p/${p.id}/${STEPS[S.n + 1].key}">Next: ${STEPS[S.n + 1].title} ${raw(ICON.next)}</a>` : html`<button class="btn primary" type="button" data-act="export-all">${raw(ICON.down)} Download everything</button>`}</span>`
    : html`<span>${blocked ? 'Approve the brief first: every step reads it.' : open ? `${plural(open, 'change request')} still open.` : 'When the team or the client signs off, approve this step.'}</span>
           <button class="btn good" type="button" data-act="approve"${blocked ? raw(' disabled') : ''}>${raw(ICON.check)} Approve step ${S.n}</button>`}
    </div>
    <div class="card flat" style="margin-top:16px">
      <div class="card-h"><div><h2 class="h3">Change requests</h2><p>Ask for a change in words; tick it off when it is done.</p></div></div>
      <ul class="list" id="notes">${(st.notes || []).map((n, i) => html`<li><label class="check"><input type="checkbox" data-note="${i}"${n.done ? raw(' checked') : ''}><span${n.done ? raw(' style="text-decoration:line-through;color:var(--text-3)"') : ''}>${n.text} <span class="src">${n.by ? `${n.by}, ` : ''}${when(n.at)}</span></span></label></li>`)}</ul>
      <form class="row" data-act="note" style="margin-top:12px"><label class="sr" for="noteIn">New change request</label><input id="noteIn" type="text" placeholder="For example: make the logo bigger on the card" style="flex:1;min-width:220px"><button class="btn" type="submit">Add</button></form>
    </div>`);
  box.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.tagName === 'FORM') return;
    if (b.dataset.act === 'approve') {
      const who = await reviewerName();
      if (!who) return;
      Object.assign(st, { status: 'approved', by: who, at: new Date().toISOString() });
      saveSoon(); refreshStatus(p, S);
      toast(`${S.title} approved`, 'good');
      box.querySelector('.approve-bar .btn.primary')?.focus();
    }
    if (b.dataset.act === 'export-all') exportAll();
    if (b.dataset.act === 'reopen') { st.status = 'review'; st.by = ''; st.at = ''; saveSoon(); refreshStatus(p, S); }
  };
  box.onchange = (e) => { const i = e.target.dataset.note; if (i == null) return; st.notes[+i].done = e.target.checked; saveSoon(); approveArea(p, S); };
  box.querySelector('form[data-act="note"]').onsubmit = async (e) => {
    e.preventDefault();
    const v = $('#noteIn').value.trim();
    if (!v) return;
    st.notes.push({ text: v, at: new Date().toISOString(), by: getSettings().reviewer || '', done: false });
    if (st.status === 'approved') { st.status = 'review'; st.by = ''; st.at = ''; }
    saveSoon(); refreshStatus(p, S);
    $('#noteIn').focus();
  };
}
async function reviewerName() {
  const s = getSettings();
  if (s.reviewer) return s.reviewer;
  const r = await openDialog({
    title: 'Who is approving?',
    body: html`<p class="muted">Every approval records who signed it off. This name is kept on this device.</p><label class="field"><span>Your name</span><input type="text" name="who" required autocomplete="name"></label>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'Approve', value: '__data', primary: true }],
  });
  const who = r && r.who && r.who.trim();
  if (who) { s.reviewer = who; saveSettings(s); }
  return who || null;
}

// ---------- home ----------
async function homePage() {
  const list = await listProjects();
  main.innerHTML = String(html`
    <section class="hero">
      <p class="eyebrow">Epical Studio · internal</p>
      <h1>From a website or a PDF <span class="grad-text">to a filmed commercial.</span></h1>
      <p>Bring in what the client sent us. The studio writes one brand brief, then makes the commercial: three ideas, a director's shot list, key frames, every shot filmed with AI, voice-over and composed music, finished as a 16:9 master, a 9:16 cutdown and a 6-second bumper. A person approves every step.</p>
      <ol class="suite" aria-label="The steps">${STEPS.map((s) => html`<li data-hue="${s.key}">${raw(appIcon(s.key, 44))}<span class="n" aria-hidden="true">${s.n}</span><span><b>${s.title}</b><small>${s.sub}</small></span></li>`)}</ol>
    </section>
    <div class="two">
      <section class="card feature">
        <h2 class="h2">Start a brand job</h2>
        <p class="muted small" style="margin-bottom:16px">Give a website link, a PDF, or both. You can also start blank and type the brief.</p>
        <form id="newJob" class="stack">
          <label class="field"><span>Brand name <span class="muted" style="font-weight:400">(optional)</span></span><input type="text" name="name" placeholder="Read from the website or PDF if left empty"></label>
          <label class="field"><span>Website link</span><input type="url" name="url" placeholder="https://client-website.com" inputmode="url"></label>
          <div class="field"><span class="label" id="pdfLbl">Brand PDF</span>
            <button type="button" class="drop" id="pdfDrop" aria-describedby="pdfLbl">${raw(ICON.upload)}<span id="pdfName">Choose a PDF or drop it here (brand guide, proposal, profile)</span></button></div>
          <div class="row"><button class="btn primary" type="submit">Start the job</button><span class="muted small">Files stay in this browser.</span></div>
        </form>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Brand jobs</h2><p>${list.length ? plural(list.length, 'job') + ' in this browser' : 'None yet in this browser'}</p></div>
          <button class="btn sm" type="button" id="importBtn">${raw(ICON.upload)} Restore a backup</button></div>
        <div class="stack">${list.length ? list.map((p) => html`
          <a class="card flat proj-card" href="#/p/${p.id}" style="padding:16px">
            <span class="proj-logo" data-logo="${p.id}"></span>
            <span style="min-width:0;flex:1"><b class="proj-name" style="display:block">${p.brief.name || p.name}</b>
              <span class="muted small">${p.brief.industry || 'Brand job'} · updated ${when(p.updated)}</span>
              <span class="sr">${approvedCount(p)} of ${STEPS.length} steps approved</span>${dots(p)}</span>
          </a>`) : html`<p class="empty">No brand jobs yet. Start one with a website link or a PDF.</p>`}</div>
      </section>
    </div>
    <p class="muted small" style="margin-top:32px">Each client's files are kept privately in this browser and never used for another brand. Back up a job (from its menu) to move it to another computer. The AI work runs on your own subscriptions: the studio writes each prompt, you run it in ChatGPT, Midjourney, Kling or ElevenLabs and bring the result back. Change tools under <a href="#/settings">Tools &amp; keys</a>.</p>`);
  for (const p of list) logoThumb(p).then((src) => { const el = main.querySelector(`[data-logo="${p.id}"]`); if (el && src) el.innerHTML = `<img alt="" src="${esc(src)}">`; });
  const drop = $('#pdfDrop');
  const setFile = (f) => { if (f && /pdf$/i.test(f.type || f.name)) { pendingFile = f; $('#pdfName').textContent = f.name; } else if (f) toast('That is not a PDF', 'bad'); };
  drop.addEventListener('click', async () => setFile(await pickFile('application/pdf')));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); setFile(e.dataTransfer.files[0]); });
  $('#newJob').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    let url = String(fd.get('url') || '').trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    const p = newProject(String(fd.get('name') || '').trim());
    if (url) p.source.pendingUrl = url;
    if (pendingFile) p.source.pendingPdf = pendingFile.name;
    await saveProject(p);
    location.hash = `#/p/${p.id}/brief`;
  });
  $('#importBtn').addEventListener('click', restore);
}

// ---------- tools & keys ----------
function settingsPage() {
  const s = getSettings();
  const field = (f) => f.options
    ? html`<label class="field"><span>${f.label}</span><select name="${f.k}">${f.options.map(([v, l]) => html`<option value="${v}"${s[f.k] === v ? raw(' selected') : ''}>${l}</option>`)}</select></label>`
    : html`<label class="field"><span>${f.label}</span><input type="${f.secret ? 'password' : 'text'}" name="${f.k}" value="${s[f.k] || ''}" autocomplete="off" spellcheck="false"></label>`;
  main.innerHTML = String(html`
    <div class="page-h"><div><p class="eyebrow">Settings</p><h1>Tools &amp; keys</h1>
      <p class="lead">Every job runs pay as you go by default: writing, pictures, voice and filmed shots are made by themselves on the Epical AI account and billed per use, with the cost of each one kept below. Your own subscriptions (hand-off), free tools and your own API keys stay available as choices.</p>
      <p class="muted small" id="setState" aria-live="polite" style="margin-top:8px">Changes are saved on this device as you make them.</p></div></div>
    <form id="settings" class="stack-lg">
      <section class="card" id="spendCard"><h2 class="h2">Pay-as-you-go spending</h2><p class="muted small" style="margin-bottom:12px">What each brand job has used, from each job's price (kept on this device). Use it to quote the client. The account itself is capped in Vercel → AI Gateway → Budgets.</p>
        <div id="spendList" class="small">Adding up…</div></section>
      <section class="card"><h2 class="h2">Reviewer</h2><p class="muted small" style="margin-bottom:12px">Recorded on every approval.</p>
        <label class="field" style="max-width:360px"><span>Your name</span><input type="text" name="reviewer" value="${s.reviewer}" autocomplete="name"></label></section>
      <section class="card"><h2 class="h2">Appearance</h2><p class="muted small" style="margin-bottom:14px">Dark is the studio look; light suits bright rooms. Kept on this device.</p>
        <div class="seg" role="group" aria-label="Appearance" id="themeSeg">${THEMES.map(([v, l]) => html`<button type="button" data-theme="${v}" aria-pressed="${getTheme() === v}">${l}</button>`)}</div></section>
      ${Object.entries(TOOLS).map(([cap, T]) => html`
        <section class="card"><h2 class="h2">${T.label}</h2>
          <fieldset class="stack" style="border:0;padding:0;margin:12px 0 0"><legend class="sr">${T.label}</legend>
          ${T.options.map((o) => html`
            <div class="card flat opt" style="padding:16px">
              <label class="check"><input type="radio" name="${cap}" value="${o.id}"${s[cap] === o.id ? raw(' checked') : ''}>
                <span><b>${o.name}</b> <span class="tag ${/free/i.test(o.tag) ? 'free' : 'paid'}">${o.tag}</span><br><span class="muted small">${o.note}</span></span></label>
              ${o.fields ? html`<div class="fields" style="margin:12px 0 0 30px">${o.fields.map(field)}</div>` : ''}
              ${cap === 'voice' && o.id === 'edge' ? html`<div class="fields" style="margin:12px 0 0 30px">${field({ k: 'edgeVoice', label: 'Default voice', options: EDGE_VOICES })}</div>` : ''}
              ${o.id === 'handoff' && SUBS[cap] && SUBS[cap].length > 1 ? html`<div class="fields" style="margin:12px 0 0 30px;max-width:360px">${field({ k: HO_PREF[cap], label: 'Open first', options: SUBS[cap].map((t) => [t.id, t.name]) })}</div>` : ''}
            </div>`)}
          </fieldset>
          ${T.planned ? html`<p class="muted small" style="margin-top:12px"><b>Planned slots:</b> ${T.planned.join(' · ')}. Each one plugs in here when we pick the vendor.</p>` : ''}
        </section>`)}
      <section class="card flat"><h2 class="h3">Studio access</h2><p class="muted small" style="margin:4px 0 12px">This device is signed in with the studio key. Lock it on a shared computer; the brand jobs stay here for the next sign-in.</p>
        <div class="row"><button class="btn" type="button" data-act="lock-here">${raw(ICON.lock)} Lock the studio</button><button class="btn danger" type="button" id="forget">Forget all API keys on this device</button></div></section>
      <section class="card flat"><h2 class="h3">Storage</h2><p class="muted small" id="storage">Checking…</p>
        <button class="btn sm" type="button" id="persist" style="margin-top:12px">Ask the browser to keep this data</button></section>
    </form>`);
  const form = $('#settings');
  const persist = () => {
    const fd = new FormData(form), n = getSettings();
    for (const [k, v] of fd.entries()) n[k] = String(v).trim();
    saveSettings(n);
    $('#setState').textContent = `Saved on this device at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
  };
  form.addEventListener('change', persist);
  form.addEventListener('input', debounce(persist, 600));
  form.addEventListener('submit', (e) => { e.preventDefault(); persist(); });
  form.querySelector('[data-act="lock-here"]').addEventListener('click', () => lock('The studio is locked on this device.'));
  $('#themeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme]');
    if (!b) return;
    setTheme(b.dataset.theme);
    $$('#themeSeg [data-theme]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  $('#forget').addEventListener('click', async () => { if (await confirmDialog('Forget all keys?', 'Every API key saved on this device will be removed.', 'Forget keys', true)) { forgetKeys(); settingsPage(); toast('Keys removed'); } });
  $('#persist').addEventListener('click', async () => { const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; toast(ok ? 'The browser will keep this data' : 'The browser did not agree; back up important jobs'); });
  renderSpend();
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then((x) => { $('#storage').textContent = `Using ${(x.usage / 1e6).toFixed(1)} MB of about ${(x.quota / 1e9).toFixed(1)} GB available to this site.`; });
}

// Pay-as-you-go spending per brand job (payg.js ledger), newest jobs first.
async function renderSpend() {
  const box = $('#spendList');
  if (!box) return;
  const ids = [...new Set(ledger().map((x) => x.p))];
  if (!ids.length) { box.textContent = 'Nothing spent yet on this device.'; return; }
  const names = Object.fromEntries((await listProjects()).map((p) => [p.id, (p.brief && p.brief.name) || p.name || 'Untitled']));
  const all = spentBy();
  const KINDS = ['writing', 'pictures', 'voice', 'video'];
  box.innerHTML = String(html`<div style="overflow-x:auto"><table class="spend" style="width:100%;min-width:560px;border-collapse:collapse">
    <thead><tr><th style="text-align:left">Brand job</th>${KINDS.map((k) => html`<th style="text-align:right">${k[0].toUpperCase() + k.slice(1)}</th>`)}<th style="text-align:right">Total</th><th></th></tr></thead>
    <tbody>${ids.map((id) => { const s = spentBy(id); return html`<tr><td>${names[id] || (id === 'none' ? 'Outside a job' : 'Deleted job')}</td>${KINDS.map((k) => html`<td style="text-align:right">${s.by[k] ? usd(s.by[k]) : '–'}</td>`)}<td style="text-align:right"><b>${usd(s.total)}</b></td><td style="text-align:right"><button class="btn sm ghost" type="button" data-clear="${id}">Reset</button></td></tr>`; })}</tbody>
    <tfoot><tr><td><b>All jobs</b></td>${KINDS.map((k) => html`<td style="text-align:right">${all.by[k] ? usd(all.by[k]) : '–'}</td>`)}<td style="text-align:right"><b>${usd(all.total)}</b></td><td></td></tr></tfoot></table></div>
    <p class="muted small" style="margin-top:8px">About PKR ${Math.round(all.total * 280).toLocaleString()} in all at 280 rupees to the dollar. Prices come from the AI Gateway price list; the exact bill is in Vercel → AI Gateway → Logs.</p>`);
  box.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', async () => {
    if (await confirmDialog('Reset this record?', 'The spending record for this brand job is cleared on this device. The bill itself does not change.', 'Reset', true)) { clearLedger(b.dataset.clear); renderSpend(); }
  }));
}

// ---------- backup / restore ----------
async function backup(p) {
  if (!p) return;
  await flush();
  toast('Preparing the backup…');
  const assets = await projectAssets(p.id);
  const files = [];
  for (const a of assets) files.push({ id: a.id, name: a.name, kind: a.kind, meta: a.meta, data: await blobToDataURL(a.blob) });
  download(textBlob(JSON.stringify({ app: 'epical-brand-studio', v: 1, project: p, assets: files }), 'application/json'), `${slug(p.brief.name || p.name)}-brand-job.json`);
}
async function restore() {
  const f = await pickFile('application/json,.json');
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (j.app !== 'epical-brand-studio' || !j.project) throw new Error('This is not a Brand Studio backup');
    const existing = await getProject(j.project.id);
    if (existing && !(await confirmDialog('Replace this job?', `"${existing.brief.name || existing.name}" is already in this browser. Restoring replaces it.`, 'Replace', true))) return;
    if (existing) await deleteProject(existing.id);
    for (const a of j.assets || []) await putAsset(j.project.id, await dataURLToBlob(a.data), { ...(a.meta || {}), id: a.id, name: a.name, kind: a.kind });
    await saveProject(j.project);
    toast('Restored', 'good');
    location.hash = `#/p/${j.project.id}`;
  } catch (e) { toast(e.message, 'bad'); }
}

// ---------- download everything ----------
async function exportAll() {
  const p = current;
  if (!p) return;
  const { zipBlob } = await import('./exporter.js');
  toast('Building the full pack: this can take a minute…');
  const files = [];
  for (const S of STEPS) {
    try {
      const mod = await S.load();
      if (mod.files) {
        const fs = await mod.files(makeCtx(p, S, ''));
        fs.forEach((f) => files.push({ name: `${S.n}-${slug(S.title)}/${f.name}`, data: f.data }));
      }
    } catch (e) { console.error(e); toast(`Step ${S.n} skipped: ${e.message}`, 'bad'); }
  }
  files.push({ name: 'approvals.txt', data: STEPS.map((S) => { const st = p.steps[S.key]; return `Step ${S.n} ${S.title}: ${STATUS[st.status]}${st.status === 'approved' ? ` by ${st.by} on ${when(st.at)}` : ''}`; }).join('\n') });
  download(await zipBlob(files), `${slug(p.brief.name || p.name)}-brand-pack.zip`);
  toast('Downloaded', 'good');
}

// ---------- the studio key (like the trade desk: kept on this device; a link with #k=… signs in) ----------
const gate = $('#gate');
$('#gateMark').innerHTML = STEP_ICON.studio;
$('#gateSuite').innerHTML = STEPS.map((s) => appIcon(s.key, 28)).join('');
let started = false;
function keyFromLink() {
  const m = /^#k=([^&]+)/.exec(location.hash);
  if (!m) return false;
  setStudioKey(decodeURIComponent(m[1]));
  history.replaceState(null, '', `${location.pathname}#/`);
  return true;
}
keyFromLink();
// the sign-in link pasted into a tab that is already open
window.addEventListener('hashchange', () => { if (keyFromLink()) { const first = !started; openStudio(); if (!first) route(); api('/api/brand?op=check', { cache: 'no-store' }).then((r) => r.text()).catch(() => {}); } });
function openStudio() {
  gate.hidden = true; app.hidden = false;
  if (!started) { started = true; route(); }
}
function lock(msg) {
  setStudioKey('');
  app.hidden = true; gate.hidden = false; menu(false);
  $('#gateMsg').textContent = msg || '';
  $('#gateKey').value = '';
  $('#gateKey').focus();
}
window.addEventListener('studio:locked', () => lock('That studio key no longer works. Enter it again.'));
noteSpent();   // a short note when a pay-as-you-go job costs more than 5 cents
$('#gateForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const key = $('#gateKey').value.trim(), btn = $('#gateBtn'), msg = $('#gateMsg');
  if (!key) { msg.textContent = 'Enter the studio key.'; $('#gateKey').focus(); return; }
  btn.disabled = true; btn.textContent = 'Checking…'; msg.textContent = '';
  try {
    const r = await fetch('/api/brand?op=check', { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store' });
    if (r.ok) { setStudioKey(key); openStudio(); return; }
    msg.textContent = r.status === 401 ? 'That key did not work. Check it and try again.' : r.status === 503 ? 'The studio key is not set up on the server yet.' : `The studio server answered ${r.status}. Try again in a minute.`;
  } catch (err) {
    msg.textContent = 'The studio server could not be reached. Check the connection and try again.';
  } finally { btn.disabled = false; btn.textContent = 'Open the studio'; }
  $('#gateKey').select();
});
if (studioKey()) { openStudio(); api('/api/brand?op=check', { cache: 'no-store' }).then((r) => r.text()).catch(() => {}); } else lock('');
