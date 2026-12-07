// Shared dialogs: free stock photo search, and cropping a logo or photo out of a PDF page.
import { html, raw, esc, ICON, openDialog, toast, fetchRemoteImage, newCanvas } from './util.js';
import { stockSearch } from './providers.js';

// Search Openverse (CC0 / public domain / CC BY). Resolves [{ blob, credit, licenseUrl, landing }] or null.
export async function stockDialog(query = '', { multiple = true } = {}) {
  let results = [], chosen = new Set(), page = 1;
  const res = await openDialog({
    title: 'Free stock photos', wide: true,
    body: html`<p class="muted small">Openverse photos whose licence allows commercial use (CC0, public domain or CC BY). The credit line is kept with each photo; CC BY photos need it shown where they are used.</p>
      <div class="row"><label class="sr" for="sq">Search</label><input id="sq" type="search" value="${query}" placeholder="For example: bakery bread close-up" style="flex:1;min-width:200px">
        <button class="btn" type="button" id="sgo">${raw(ICON.search)} Search</button></div>
      <div id="sres" class="photo-grid"></div>
      <div class="row"><button class="btn sm" type="button" id="smore" hidden>More photos</button><span class="muted small" id="scount"></span></div>`,
    actions: [{ label: 'Cancel', value: null }, { label: multiple ? 'Add selected' : 'Use selected', value: 'ok', primary: true }],
    onOpen(d) {
      const box = d.querySelector('#sres'), q = d.querySelector('#sq');
      const draw = () => {
        box.innerHTML = String(html`${results.map((r, i) => html`<button type="button" class="photo" data-i="${i}" aria-pressed="${chosen.has(i)}" title="${r.credit}"><img loading="lazy" alt="${r.title}" src="${r.thumb}" referrerpolicy="no-referrer"><span class="badge">${raw(ICON.check)}</span></button>`)}`);
        d.querySelector('#scount').textContent = results.length ? `${chosen.size} selected` : '';
      };
      const go = async (more) => {
        if (!q.value.trim()) return;
        page = more ? page + 1 : 1;
        if (!more) { results = []; chosen = new Set(); }
        box.innerHTML = '<p class="muted"><span class="spin"></span> Searching…</p>';
        try {
          const r = await stockSearch(q.value.trim(), page);
          results = results.concat(r);
          d.querySelector('#smore').hidden = r.length < 24;
          if (!results.length) box.innerHTML = '<p class="muted">No photos found. Try simpler words.</p>'; else draw();
        } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
      };
      d.querySelector('#sgo').onclick = () => go(false);
      d.querySelector('#smore').onclick = () => go(true);
      q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(false); } };
      box.onclick = (e) => {
        const b = e.target.closest('[data-i]');
        if (!b) return;
        const i = +b.dataset.i;
        if (!multiple) chosen.clear();
        if (chosen.has(i)) chosen.delete(i); else chosen.add(i);
        draw();
      };
      if (query) go(false); else q.focus();
    },
  });
  if (res !== 'ok' || !chosen.size) return null;
  toast(`Downloading ${chosen.size} photo${chosen.size > 1 ? 's' : ''}…`);
  const out = [];
  for (const i of chosen) {
    const r = results[i];
    try { out.push({ blob: await fetchRemoteImage(r.url, { direct: true }), credit: r.credit, licenseUrl: r.licenseUrl, landing: r.landing }); } catch (e) { toast(`One photo could not be downloaded: ${e.message}`, 'bad'); }
  }
  return out;
}

// Pick from a list of pictures [{ url | dataUrl, label }]. Resolves the chosen indexes.
export async function pickPictures(title, items, { multiple = false, note = '' } = {}) {
  const chosen = new Set();
  const res = await openDialog({
    title, wide: true,
    body: html`${note ? html`<p class="muted small">${note}</p>` : ''}<div class="photo-grid" id="pp">${items.map((it, i) => html`<button type="button" class="photo" style="background:var(--checker)" data-i="${i}" aria-pressed="false" title="${it.label || ''}"><img alt="${it.label || 'Option ' + (i + 1)}" src="${it.src}" style="object-fit:contain" referrerpolicy="no-referrer"><span class="badge">${raw(ICON.check)}</span></button>`)}</div>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'Use', value: 'ok', primary: true }],
    onOpen(d) {
      d.querySelectorAll('.photo').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      d.querySelector('#pp').onclick = (e) => {
        const b = e.target.closest('[data-i]');
        if (!b) return;
        const i = +b.dataset.i;
        if (!multiple) chosen.clear();
        if (chosen.has(i)) chosen.delete(i); else chosen.add(i);
        d.querySelectorAll('.photo').forEach((x) => x.setAttribute('aria-pressed', String(chosen.has(+x.dataset.i))));
      };
    },
  });
  return res === 'ok' ? [...chosen] : [];
}

// Drag a box on a page picture to crop it. Resolves a canvas or null.
export async function cropDialog(title, source) {
  let box = null;
  const res = await openDialog({
    title, wide: true,
    body: html`<p class="muted small">Drag a box around the logo or photo. Keyboard: the whole page is used if no box is drawn.</p>
      <div style="text-align:center"><div class="crop-stage" id="cs"><div class="crop-box" id="cb" hidden></div></div></div>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'Use this area', value: 'ok', primary: true }],
    onOpen(d) {
      const stage = d.querySelector('#cs'), cb = d.querySelector('#cb');
      const view = newCanvas(source.width, source.height);
      view.getContext('2d').drawImage(source, 0, 0);
      view.style.maxHeight = '62vh';
      stage.prepend(view);
      let start = null;
      const pos = (e) => { const r = view.getBoundingClientRect(); return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)), r }; };
      stage.onpointerdown = (e) => { stage.setPointerCapture(e.pointerId); start = pos(e); cb.hidden = false; };
      stage.onpointermove = (e) => {
        if (!start) return;
        const p = pos(e);
        const x = Math.min(start.x, p.x), y = Math.min(start.y, p.y), w = Math.abs(p.x - start.x), h = Math.abs(p.y - start.y);
        Object.assign(cb.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
        const k = source.width / p.r.width;
        box = w > 6 && h > 6 ? { x: x * k, y: y * k, w: w * k, h: h * k } : null;
      };
      stage.onpointerup = () => { start = null; };
    },
  });
  if (res !== 'ok') return null;
  const b = box || { x: 0, y: 0, w: source.width, h: source.height };
  const out = newCanvas(b.w, b.h);
  out.getContext('2d').drawImage(source, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
  return out;
}
