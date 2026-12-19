// Step 5 · Commercial / DVC: the script, a storyboard and an animatic spot with voice-over, plus social cutdowns.
// Any shot can be filmed in the team's video subscription (Kling, Flow/Veo, Runway, Sora, Higgsfield, Hailuo) and
// dropped back in: the clip replaces that frame's picture; the words, logo and end card stay ours.
import { $, html, raw, esc, ICON, toast, download, textBlob, slug, uid } from './util.js';
import { brandContext, text } from './kit.js';
import { aiText, usingAI, toolName, isHandoff, noteFallback, aiImage, aiImagesOn } from './providers.js';
import { matchPhotos, vetPhotos, canSee } from './photocheck.js';
import { picturePrompt } from './images.js';
import { pagesPDF, zipBlob, pngOf } from './exporter.js';
import { LAYOUTS } from './posts.js';
import { pieceCard } from './video.js';
import { sceneStill, extOf } from './motion.js';
import { assetBlob, getSettings, putAsset } from './store.js';

const LENGTHS = { 15: 'A 15-second spot', 30: 'A 30-second spot' };

export async function render(view, ctx) {
  const p = ctx.p, S = p.spot;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Writing the spot…</p>';
  const B = await brandContext(p);
  S.length = S.length || 30;
  if (!S.script) { S.script = await writeScript(B, S.length); ctx.save(); }
  const sc = S.script;
  if (!sc.pics) { await framePictures(ctx, B, sc, (t) => { view.innerHTML = `<p class="muted"><span class="spin"></span> ${esc(t)}</p>`; }); ctx.save(); }
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><h2 class="h2">${sc.title || 'The spot'}</h2><p>${sc.idea || ''}</p></div>
          <div class="row">
            <div class="seg" role="group" aria-label="Length">${Object.keys(LENGTHS).map((k) => html`<button type="button" data-len="${k}" aria-pressed="${+S.length === +k}">${k} s</button>`)}</div>
            <button class="btn" type="button" data-act="rewrite">${raw(ICON.refresh)} ${usingAI() ? 'Write another script' : 'Rebuild the script'}</button>
            <button class="btn" type="button" data-act="pdf">${raw(ICON.down)} Script and storyboard PDF</button>
          </div></div>
        <p class="small muted" style="margin:-4px 0 16px">Script ${sc.by === 'ai' ? `by ${toolName('text')}: check every line and claim` : sc.by === 'team' ? 'edited by the team' : 'built from the brief'}. Each row is one shot: what we see, what we hear, and the words on screen.</p>
        <div class="table-wrap"><table class="t" id="script"><thead><tr><th style="width:60px">Shot</th><th style="width:70px">Secs</th><th>What we see</th><th>Voice-over</th><th style="width:22%">On screen</th><th style="width:44px"><span class="sr">Remove</span></th></tr></thead>
          <tbody>${sc.scenes.map((s, i) => html`<tr data-i="${i}">
            <td>${i + 1}</td>
            <td><input type="number" min="1" max="12" step="0.5" value="${s.dur}" data-f="dur" aria-label="Seconds for shot ${i + 1}" style="width:64px;min-height:36px;padding:4px 8px"></td>
            <td><textarea rows="2" data-f="visual" aria-label="What we see in shot ${i + 1}">${s.visual || ''}</textarea></td>
            <td><textarea rows="2" data-f="vo" aria-label="Voice-over for shot ${i + 1}">${s.vo || ''}</textarea></td>
            <td><input type="text" data-f="super" value="${s.super || ''}" aria-label="On-screen words for shot ${i + 1}"></td>
            <td><button class="icon-btn" type="button" data-act="del" aria-label="Remove shot ${i + 1}">${raw(ICON.trash)}</button></td></tr>`)}</tbody></table></div>
        <div class="row-between" style="margin-top:12px"><button class="btn sm" type="button" data-act="add">${raw(ICON.plus)} Add a shot</button><span class="small muted" id="tot"></span></div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Storyboard</h2><p>One frame per shot, in the brand. Change a frame's picture in the animatic below.</p></div></div>
        <div class="grid" style="--min:220px" id="board">${sc.scenes.map((s, i) => html`<figure style="margin:0"><div class="thumb plain" data-fr="${i}" style="min-height:120px;padding:0;overflow:hidden"></div><figcaption class="small" style="margin-top:6px"><b>${i + 1}.</b> ${s.visual || ''}</figcaption></figure>`)}</div>
      </section>
      <div id="anim"></div>
      <div class="notice"><span>${raw(ICON.play)}</span><span>${getSettings().video === 'payg'
        ? html`<b>Film any shot with AI, pay as you go.</b> Press "Film with AI" on a scene in the animatic above: the shot is filmed from "What we see" and its start frame in 1 to 4 minutes (about 10 cents a second on Balanced). Record again to see it in place. The logo, words and end card stay ours.`
        : isHandoff('video')
        ? html`<b>Film any shot with your video subscription.</b> Press "Film with AI" on a scene in the animatic above: the studio writes the shot prompt from "What we see" and gives you the start frame. Drop the clip back in and record again. The logo, words and end card stay ours.`
        : html`<b>Filmed shots:</b> choose "Filmed shots from your video subscription" under <a href="#/settings">Tools &amp; keys</a> to film any scene in Kling, Flow (Veo), Runway, Sora, Higgsfield or Hailuo.`}</span></div>
    </div>`);
  const total = () => sc.scenes.reduce((a, s) => a + (+s.dur || 0), 0);
  const showTotal = () => { const t = total(); $('#tot').textContent = `Total ${t.toFixed(1)} s (aim for ${S.length} s)${Math.abs(t - S.length) > 1.5 ? ': adjust the seconds' : ''}`; };
  showTotal();
  const syncPieces = () => { S.pieces = buildPieces(sc, S.pieces); };
  syncPieces();
  const drawBoard = async () => {
    const master = S.pieces.find((x) => x.role === 'master');
    for (let i = 0; i < sc.scenes.length; i++) {
      const box = view.querySelector(`[data-fr="${i}"]`); if (!box) continue;
      const c = await sceneStill(B, master.scenes[i], '16:9', i);
      c.style.width = '100%'; c.style.height = 'auto'; c.style.display = 'block'; box.innerHTML = ''; box.append(c);
    }
  };
  const drawAnim = async () => {
    const box = $('#anim'); box.innerHTML = '';
    for (const it of S.pieces) box.append(await pieceCard(it, ctx, B, { compact: true }));
  };
  drawBoard(); drawAnim();
  let tmr;
  view.addEventListener('input', (e) => {
    const f = e.target.dataset.f, tr = e.target.closest('tr[data-i]');
    if (!f || !tr) return;
    const s = sc.scenes[+tr.dataset.i];
    s[f] = f === 'dur' ? Math.max(1, Math.min(12, +e.target.value || 2)) : e.target.value;
    sc.by = 'team'; ctx.touch(); showTotal();
    clearTimeout(tmr); tmr = setTimeout(() => { syncPieces(); ctx.save(); drawBoard(); drawAnim(); }, 900);
  });
  view.addEventListener('click', async (e) => {
    const l = e.target.closest('[data-len]');
    if (l) { S.length = +l.dataset.len; S.script = await writeScript(B, S.length); S.pieces = null; ctx.touch(); return render(view, ctx); }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const a = btn.dataset.act;
    try {
      if (a === 'rewrite') { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Writing…'; S.script = await writeScript(B, S.length, sc); S.pieces = null; ctx.touch(); render(view, ctx); }
      if (a === 'add') { sc.scenes.splice(Math.max(0, sc.scenes.length - 1), 0, { dur: 3, visual: '', vo: '', super: '' }); ctx.touch(); render(view, ctx); }
      if (a === 'del') { const i = +btn.closest('tr').dataset.i; if (sc.scenes.length > 2) { sc.scenes.splice(i, 1); ctx.touch(); render(view, ctx); } else toast('A spot needs at least two shots', 'bad'); }
      if (a === 'pdf') { btn.disabled = true; download(await scriptPDF(B, S), `${slug(B.name)}-${S.length}s-script-storyboard.pdf`); btn.disabled = false; }
    } catch (err) { console.error(err); toast(err.message, 'bad'); btn.disabled = false; }
  });
}

// The master animatic (16:9), a vertical cutdown and a 6-second bumper, all from the one script.
function buildPieces(sc, old) {
  const prev = (role) => (old || []).find((x) => x.role === role);
  const last = sc.scenes.length - 1;
  const toScene = (s, i, keep) => {
    if (i === last) return { kind: 'end', dur: s.dur, vo: s.vo, spec: { line: s.super || '' } };
    const k = keep && keep.scenes[i] && keep.scenes[i].kind === 'post' ? keep.scenes[i].spec : {};
    return { kind: 'post', dur: s.dur, vo: s.vo, visual: s.visual || '', spec: { layout: k.layout || ['photo', 'split', 'photo', 'product', 'frame'][i % 5], theme: k.theme || 'brand', headline: s.super || (s.sketch && s.visual ? s.visual.split(/[,.;:]/)[0].split(' ').slice(0, 7).join(' ') : ''), sub: '', cta: '', photo: k.photo || s.photo || null, bg: k.bg || s.bg || null, noPhoto: k.noPhoto != null ? k.noPhoto : !!s.sketch, clip: k.clip || null } };
  };
  const m = prev('master');
  const master = { id: m ? m.id : uid('s_'), role: 'master', title: 'Animatic spot (16:9)', format: '16:9', kind: 'spot', captions: m ? m.captions : false, voice: true, music: m ? m.music : 'pad', vname: m && m.vname, out: m && m.out, scenes: sc.scenes.map((s, i) => toScene(s, i, m)) };
  const v = prev('vertical');
  // the cutdown follows the master's frames; a shot filmed for 9:16 on the cutdown itself stays
  const ownClip = (i) => { const vs = v && v.scenes[i] && v.scenes[i].spec; return vs && vs.clipOwn && vs.clip ? { clip: vs.clip, clipOwn: true } : {}; };
  const vertical = { id: v ? v.id : uid('s_'), role: 'vertical', title: 'Vertical cutdown (9:16)', format: '9:16', kind: 'spot', captions: v ? v.captions : true, voice: true, music: v ? v.music : 'pad', vname: v && v.vname, out: v && v.out, scenes: master.scenes.map((s, i) => ({ ...s, spec: { ...s.spec, ...ownClip(i) } })) };
  const bu = prev('bumper');
  const first = master.scenes[0];
  const bumper = { id: bu ? bu.id : uid('s_'), role: 'bumper', title: '6-second bumper (16:9)', format: bu ? bu.format : '16:9', kind: 'spot', captions: false, voice: false, music: bu ? bu.music : 'pad', out: bu && bu.out, scenes: [{ ...first, dur: 3.4, vo: '', spec: { ...first.spec } }, { kind: 'end', dur: 3, vo: '', spec: { ...master.scenes[last].spec } }] };
  // a recording no longer matches once the script changes: keep it, but the card says "record again"
  return [master, vertical, bumper];
}

// 19 Dec (client: "storyboard pictures not relevant, generate AI if you don't find relevant in the PDF"): each shot gets
// a brand photo only when the photo really shows that shot (matched by the AI photo check's words). Otherwise an AI
// picture of the shot when AI pictures are on (pay as you go: about 4 cents a frame; never a hand-off job per frame),
// otherwise a words-only frame in the brand's colours (no unrelated photo). Chosen once per script; the animatic's
// "Change picture" still overrides any frame.
async function framePictures(ctx, B, sc, say = () => {}) {
  const shots = sc.scenes.slice(0, -1).map((s) => ({ text: s.visual || s.super || '' }));
  say('Choosing a picture for each frame…');
  const brief = ctx.p.brief;
  if (canSee() && (brief.photos || []).some((ph) => ph.use !== false && !ph.checked)) {
    // the photos have not been looked at yet: one AI check first, so the match is by what they really show
    try { await vetPhotos(brief); } catch (e) { noteFallback(e); }
    for (const im of B.photos || []) { const ph = brief.photos.find((x) => x.asset === im._asset); if (ph) { im._about = ph.about || ''; if (ph.focus) im.focus = ph.focus; } }
  }
  const hit = await matchPhotos(shots, B.photos || [], B.name);
  const canMake = aiImagesOn() && !isHandoff('image');
  for (let i = 0; i < shots.length; i++) {
    const s = sc.scenes[i];
    delete s.photo; delete s.bg; delete s.sketch;
    if (hit[i] >= 0) { s.photo = B.photos[hit[i]]._asset; continue; }
    if (canMake && shots[i].text) {
      try {
        say(`Making a picture for frame ${i + 1} of ${shots.length}…`);
        const blob = await aiImage(picturePrompt(B, { headline: shots[i].text }), 1536, 864, `Storyboard frame ${i + 1}`);
        s.bg = await putAsset(ctx.p.id, blob, { kind: 'ai-image', name: `frame-${i + 1}.png` });
        continue;
      } catch (e) { noteFallback(e); }
    }
    s.sketch = true;
  }
  sc.pics = true;
}

async function writeScript(B, seconds, previous) {
  const b = B.brief;
  try {
    const j = await aiText({
      json: true, purpose: 'main', task: `${seconds}-second spot script`,
      system: 'You are an award-winning commercial director and copywriter. You write TV and digital spots that are simple, visual and true. Never invent prices, offers, statistics, awards, testimonials or product claims that are not in the brief.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location })}\n${previous ? `Write a DIFFERENT idea from this one: ${previous.idea}\n` : ''}Write a ${seconds}-second spot. Return JSON {"title": short working title, "idea": one sentence, "scenes": [${seconds <= 15 ? '4 or 5' : '6 to 8'} shots, each {"dur": seconds, "visual": what we see in one sentence (real places, people and products), "vo": the spoken line (natural, about 2.3 words per second of the shot), "super": on-screen words, max 5, or ""}]}. The last shot is the end card: logo, the tagline as "super", and a closing voice line with the brand name. Durations add up to ${seconds}.`,
    });
    if (j && Array.isArray(j.scenes) && j.scenes.length >= 3) {
      return { by: 'ai', title: String(j.title || `${b.name} ${seconds}`), idea: String(j.idea || ''), scenes: j.scenes.slice(0, 10).map((s) => ({ dur: Math.max(1, Math.min(12, +s.dur || 3)), visual: String(s.visual || ''), vo: String(s.vo || ''), super: String(s.super || '').split(' ').slice(0, 6).join(' ') })) };
    }
  } catch (e) { if (!e.noAI) noteFallback(e); }
  // rules: a simple problem, product, promise and end-card shape from the brief
  const offers = (b.offers || []).slice(0, seconds <= 15 ? 2 : 4);
  const scenes = [{ dur: 3, visual: `Opening: ${b.audience ? `a customer: ${b.audience.split(/[.,;]/)[0]}` : 'the place where the brand lives'}, natural light.`, vo: b.summary || `This is ${b.name}.`, super: '' }];
  offers.forEach((o) => scenes.push({ dur: 3.5, visual: `${o}: close-up of the real thing, then a customer enjoying it.`, vo: `${o}.`, super: o.split(' ').slice(0, 5).join(' ') }));
  if (b.values && b.values[0]) scenes.push({ dur: 3.5, visual: 'The team at work, a genuine moment.', vo: `Because ${b.values[0].toLowerCase()} matters.`, super: '' });
  scenes.push({ dur: 4, visual: 'End card: logo, tagline and website.', vo: `${b.name}.${b.tagline ? ` ${b.tagline}` : ''}`, super: b.tagline || '' });
  const sum = scenes.reduce((a, s) => a + s.dur, 0), k = seconds / sum;
  scenes.forEach((s) => { s.dur = Math.max(1.5, Math.round(s.dur * k * 2) / 2); });
  return { by: 'rules', title: `${b.name}: ${seconds} seconds`, idea: `A simple ${seconds}-second introduction to ${b.name} and what it offers.`, scenes };
}

async function scriptPDF(B, S) {
  const sc = S.script, master = S.pieces.find((x) => x.role === 'master'), P = B.P, F = B.F, PT = 0.3528;
  const stills = [];
  for (let i = 0; i < master.scenes.length; i++) stills.push(await sceneStill(B, master.scenes[i], '16:9', i));
  const per = 4, pages = [];
  for (let p0 = 0; p0 < sc.scenes.length; p0 += per) {
    pages.push((c, { w, h }) => {
      c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, w, h);
      text(c, `${B.name}: ${sc.title}`, 16, 12, { fam: F.h, size: 16 * PT, weight: 700, color: P.ink, maxW: w - 32, maxLines: 1 });
      text(c, `${S.length}-second spot · ${sc.idea}`, 16, 20, { fam: F.b, size: 8.5 * PT, color: P.muted, maxW: w - 32, maxLines: 2 });
      sc.scenes.slice(p0, p0 + per).forEach((s, j) => {
        const i = p0 + j, y = 32 + j * 43, fw = 68, fh = fw * 9 / 16;
        c.drawImage(stills[i], 16, y, fw, fh);
        c.strokeStyle = P.line; c.lineWidth = 0.3; c.strokeRect(16, y, fw, fh);
        text(c, `${i + 1}`, 90, y, { fam: F.h, size: 14 * PT, weight: 700, color: P.primary });
        text(c, `${s.dur} s`, 90, y + 7, { fam: F.b, size: 8 * PT, color: P.muted });
        text(c, 'SEE', 104, y, { fam: F.b, size: 6.5 * PT, weight: 700, color: P.muted, tracking: 0.1 });
        text(c, s.visual || '—', 104, y + 3.5, { fam: F.b, size: 9 * PT, color: P.ink, maxW: 88, lh: 1.35, maxLines: 5 });
        text(c, 'HEAR', 198, y, { fam: F.b, size: 6.5 * PT, weight: 700, color: P.muted, tracking: 0.1 });
        text(c, s.vo ? `VO: ${s.vo}` : '—', 198, y + 3.5, { fam: F.b, size: 9 * PT, color: P.ink, maxW: 82, lh: 1.35, maxLines: 5 });
        if (s.super) text(c, `On screen: ${s.super}`, 198, y + 26, { fam: F.b, size: 8 * PT, weight: 700, color: P.primary, maxW: 82, maxLines: 2 });
        c.fillStyle = P.line; c.fillRect(16, y + 40, w - 32, 0.2);
      });
      text(c, 'Animatic frames from the brand kit. Final shots are filmed or generated after approval.', 16, h - 8, { fam: F.b, size: 7 * PT, color: P.muted, maxW: w - 32 });
    });
  }
  return pagesPDF(pages, { w: 297, h: 210, dpi: 150, title: `${B.name} ${S.length}s script` });
}

export async function files(ctx) {
  const S = ctx.p.spot, out = [];
  if (!S.script) return [{ name: 'README.txt', data: 'No script yet. Open step 5 to write the spot.' }];
  const B = await brandContext(ctx.p), n = slug(B.name);
  if (!S.pieces) S.pieces = buildPieces(S.script, null);
  out.push({ name: `${n}-${S.length}s-script-storyboard.pdf`, data: await scriptPDF(B, S) });
  out.push({ name: `${n}-${S.length}s-script.txt`, data: `${S.script.title}\n${S.script.idea}\n\n${S.script.scenes.map((s, i) => `${i + 1}. [${s.dur}s] SEE: ${s.visual}\n   HEAR: ${s.vo || '—'}${s.super ? `\n   ON SCREEN: ${s.super}` : ''}`).join('\n\n')}` });
  for (const it of S.pieces) {
    if (!it.out) continue;
    const blob = await assetBlob(it.out.asset);
    if (blob) out.push({ name: `${n}-${slug(it.title)}.${extOf(it.out.mime)}`, data: blob });
  }
  return out;
}
