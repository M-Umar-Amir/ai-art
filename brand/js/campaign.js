// Step 6 · Whole campaign: the big idea, audiences and messages, a channel plan, a four-week calendar and the asset list.
import { $, html, raw, esc, ICON, toast, download, textBlob, slug, newCanvas, when } from './util.js';
import { brandContext, text, contain, device, mix, logoOn, rr, onColor } from './kit.js';
import { aiText, usingAI, toolName, noteFallback } from './providers.js';
import { pagesPDF } from './exporter.js';
import { drawPost, postPhoto, SIZES } from './posts.js';
import { STEPS, STATUS } from './model.js';

export async function render(view, ctx) {
  const p = ctx.p, C = p.campaign;
  view.innerHTML = '<p class="muted"><span class="spin"></span> Planning the campaign…</p>';
  const B = await brandContext(p);
  if (!C.plan) { C.plan = await writePlan(B, p); ctx.save(); }
  const pl = C.plan;
  const assets = assetList(p);
  view.innerHTML = String(html`
    <div class="stack-lg">
      <section class="card">
        <div class="card-h"><div><p class="eyebrow" style="margin:0 0 4px">The big idea</p><h2 class="h2" style="font-size:28px">${pl.idea.name}</h2></div>
          <div class="row"><button class="btn" type="button" data-act="rewrite">${raw(ICON.refresh)} ${usingAI() ? 'Plan again' : 'Rebuild the plan'}</button><button class="btn primary" type="button" data-act="deck">${raw(ICON.down)} Campaign deck PDF</button></div></div>
        <p class="small muted" style="margin:-4px 0 16px">Plan ${pl.by === 'ai' ? `by ${toolName('text')}: a starting point for the team` : pl.by === 'team' ? 'edited by the team' : 'built from the brief and the steps so far'}.</p>
        <div class="fields">
          <label class="field"><span>Campaign name</span><input data-p="idea.name" value="${pl.idea.name}"></label>
          <label class="field"><span>Campaign line</span><input data-p="idea.line" value="${pl.idea.line}"></label>
          <label class="field wide"><span>Why it works</span><textarea rows="3" data-p="idea.why">${pl.idea.why}</textarea></label>
        </div>
      </section>
      <section class="card">
        <h2 class="h2">Audiences and messages</h2>
        <div class="table-wrap" style="margin-top:16px"><table class="t"><thead><tr><th>Who</th><th>What they need</th><th>Our message to them</th></tr></thead>
          <tbody>${pl.audiences.map((a, i) => html`<tr><td><input data-p="audiences.${i}.who" value="${a.who}" aria-label="Audience ${i + 1}"></td><td><textarea rows="2" data-p="audiences.${i}.need" aria-label="Need ${i + 1}">${a.need}</textarea></td><td><textarea rows="2" data-p="audiences.${i}.message" aria-label="Message ${i + 1}">${a.message}</textarea></td></tr>`)}</tbody></table></div>
      </section>
      <section class="card">
        <h2 class="h2">Channel plan</h2>
        <div class="table-wrap" style="margin-top:16px"><table class="t"><thead><tr><th>Channel</th><th>Its job</th><th>Formats</th><th>How often</th></tr></thead>
          <tbody>${pl.channels.map((c, i) => html`<tr><td><input data-p="channels.${i}.channel" value="${c.channel}" aria-label="Channel ${i + 1}"></td><td><textarea rows="2" data-p="channels.${i}.role" aria-label="Job of channel ${i + 1}">${c.role}</textarea></td><td><textarea rows="2" data-p="channels.${i}.formats" aria-label="Formats for channel ${i + 1}">${c.formats}</textarea></td><td><textarea rows="2" data-p="channels.${i}.cadence" aria-label="How often, channel ${i + 1}">${c.cadence}</textarea></td></tr>`)}</tbody></table></div>
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Four-week calendar</h2><p>What goes out each week, using the posts, banners and videos from steps 3 to 5.</p></div><button class="btn sm" type="button" data-act="csv">${raw(ICON.down)} Calendar (CSV)</button></div>
        <div class="grid" style="--min:220px">${pl.weeks.map((w, i) => html`<div class="tile" style="padding:16px"><p class="eyebrow" style="margin:0">Week ${i + 1}</p><textarea rows="2" data-p="weeks.${i}.theme" aria-label="Week ${i + 1} theme" style="font-weight:700;margin:6px 0 10px;min-height:0;resize:vertical">${w.theme}</textarea>
          <ul class="small" style="margin:0;padding-left:18px;line-height:1.6">${w.actions.map((a) => html`<li>${a}</li>`)}</ul></div>`)}</div>
      </section>
      <section class="card">
        <h2 class="h2">How we will know it worked</h2>
        <div class="table-wrap" style="margin-top:16px"><table class="t"><thead><tr><th>Goal</th><th>What we measure</th><th>Target</th></tr></thead>
          <tbody>${pl.measures.map((m, i) => html`<tr><td><input data-p="measures.${i}.goal" value="${m.goal}" aria-label="Goal ${i + 1}"></td><td><input data-p="measures.${i}.measure" value="${m.measure}" aria-label="Measure ${i + 1}"></td><td><input data-p="measures.${i}.target" value="${m.target || ''}" placeholder="Agree with the client" aria-label="Target ${i + 1}"></td></tr>`)}</tbody></table></div>
        <p class="small muted" style="margin-top:8px">Targets are left for the client and the team to set from real numbers: the studio never invents them.</p>
        ${pl.checks && pl.checks.length ? html`<h3 class="h3" style="margin-top:24px">Before launch</h3><ul class="small" style="padding-left:18px;line-height:1.7">${pl.checks.map((c) => html`<li>${c}</li>`)}</ul>` : ''}
      </section>
      <section class="card">
        <div class="card-h"><div><h2 class="h2">Every asset</h2><p>From all the steps. "Download everything" in the menu packs them into one folder.</p></div><button class="btn primary" type="button" data-act="all">${raw(ICON.down)} Download everything</button></div>
        <table class="t"><thead><tr><th>Step</th><th>Assets</th><th>Status</th></tr></thead>
          <tbody>${assets.map((a) => html`<tr><td>${a.step}</td><td>${a.what}</td><td><span class="pill ${a.status}">${STATUS[a.status]}</span>${a.by ? html` <span class="small muted">${a.by}</span>` : ''}</td></tr>`)}</tbody></table>
      </section>
    </div>`);
  view.oninput = (e) => {
    const k = e.target.dataset.p;
    if (!k) return;
    const path = k.split('.');
    let o = pl;
    for (let i = 0; i < path.length - 1; i++) o = o[path[i]];
    o[path[path.length - 1]] = e.target.value;
    pl.by = 'team'; ctx.touch();
  };
  view.onclick = async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const a = btn.dataset.act;
    try {
      if (a === 'rewrite') { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Planning…'; C.plan = await writePlan(B, p); ctx.touch(); render(view, ctx); }
      if (a === 'deck') { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Building…'; download(await deckPDF(B, p), `${slug(B.name)}-campaign-deck.pdf`); btn.disabled = false; btn.innerHTML = `${ICON.down} Campaign deck PDF`; }
      if (a === 'csv') download(textBlob(calendarCSV(pl), 'text/csv'), `${slug(B.name)}-campaign-calendar.csv`);
      if (a === 'all') { const m = document.querySelector('[data-act="export-all"]'); if (m) m.click(); else toast('Open the menu and choose "Download everything"'); }
    } catch (err) { console.error(err); toast(err.message, 'bad'); btn.disabled = false; }
  };
}

function assetList(p) {
  const st = (k) => p.steps[k];
  const rec = (items) => items.filter((x) => x.out).length;
  const videos = p.video.items || [], spots = (p.spot && p.spot.pieces) || [];
  const row = (k, what) => { const s = st(k); return { step: `${STEPS.find((x) => x.key === k).n}. ${STEPS.find((x) => x.key === k).title}`, what, status: s.status, by: s.status === 'approved' ? `${s.by || ''} ${when(s.at)}`.trim() : '' }; };
  return [
    row('brief', 'Brand brief with sources, client questions'),
    row('identity', 'Logo pack (PNG, SVG, icons), stationery print PDFs, email signature, social kit'),
    row('design', 'Brand book PDF, social and slide templates, A5 flyer, website concept'),
    row('images', `${p.images.posts.length} social posts in three sizes with captions; banners in 12 sizes`),
    row('video', `${rec(videos)} of ${videos.length} video pieces recorded`),
    row('spot', p.spot.script ? `${p.spot.length}-second script and storyboard; ${rec(spots)} of ${spots.length || 3} animatic files recorded` : 'Not written yet'),
    row('campaign', 'Campaign deck PDF and calendar'),
  ];
}

async function writePlan(B, p) {
  const b = B.brief;
  const have = { posts: p.images.posts.map((x) => x.headline).slice(0, 9), banner: p.images.banner && p.images.banner.headline, videos: (p.video.items || []).map((x) => x.title), spot: p.spot.script && p.spot.script.title };
  try {
    const j = await aiText({
      json: true, purpose: 'main', task: 'Campaign plan',
      system: 'You are a strategy director at a creative agency. You plan practical, focused campaigns for small and mid-size brands. Never invent budgets, statistics, results, prices or targets: leave numbers for the client.',
      prompt: `BRIEF: ${JSON.stringify({ name: b.name, tagline: b.tagline, industry: b.industry, summary: b.summary, audience: b.audience, tone: b.tone, values: b.values, offers: b.offers, location: b.location, socials: Object.keys(b.socials || {}).filter((k) => b.socials[k]) })}\nASSETS ALREADY MADE: ${JSON.stringify(have)}\nReturn JSON {"idea": {"name": campaign name max 5 words, "line": campaign line max 9 words, "why": two sentences}, "audiences": [2 or 3 {"who", "need", "message"}], "channels": [4 to 6 {"channel", "role", "formats", "cadence"}], "weeks": [4 {"theme": max 5 words, "actions": [3 to 5 short actions that use the assets already made]}], "measures": [3 or 4 {"goal", "measure"}], "checks": [3 to 5 things to check before launch, such as claims, licences and approvals]}`,
    });
    if (j && j.idea && Array.isArray(j.weeks)) {
      const s = (x) => String(x || '');
      return {
        by: 'ai',
        idea: { name: s(j.idea.name), line: s(j.idea.line), why: s(j.idea.why) },
        audiences: (j.audiences || []).slice(0, 4).map((a) => ({ who: s(a.who), need: s(a.need), message: s(a.message) })),
        channels: (j.channels || []).slice(0, 7).map((c) => ({ channel: s(c.channel), role: s(c.role), formats: s(c.formats), cadence: s(c.cadence) })),
        weeks: j.weeks.slice(0, 4).map((w) => ({ theme: s(w.theme), actions: (w.actions || []).map(s).slice(0, 6) })),
        measures: (j.measures || []).slice(0, 5).map((m) => ({ goal: s(m.goal), measure: s(m.measure), target: '' })),
        checks: (j.checks || []).map(s).slice(0, 6),
      };
    }
  } catch (e) { if (!e.noAI) noteFallback(e); }
  const socials = Object.keys(b.socials || {}).filter((k) => b.socials[k]);
  const name = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', x: 'X' };
  const ch = (socials.length ? socials : ['instagram', 'facebook']).slice(0, 4).map((k) => ({ channel: name[k], role: k === 'linkedin' ? 'Trust with businesses and hires' : k === 'youtube' ? 'The spot and longer stories' : 'Reach and everyday presence', formats: k === 'youtube' ? 'Spot, cutdowns' : 'Posts, reels, stories', cadence: '3 posts a week' }));
  ch.push({ channel: 'Display and social ads', role: 'Bring new people to the website', formats: 'Banners in 12 sizes, 6-second bumper', cadence: 'Always on during the campaign' });
  if (b.contact && b.contact.website) ch.push({ channel: 'Website', role: 'Where every ad and post leads', formats: 'Landing section with the campaign line', cadence: 'Live from week 1' });
  return {
    by: 'rules',
    idea: { name: b.tagline ? b.tagline.split(' ').slice(0, 5).join(' ') : `This is ${b.name}`, line: b.tagline || b.summary || b.name, why: `It says plainly what ${b.name} offers and who it is for. Every asset carries the same line and look, so each one makes the others work harder.` },
    audiences: [{ who: b.audience ? b.audience.split(/[.;]/)[0] : 'Core customers', need: 'To know what the brand offers and why to choose it', message: b.summary || b.tagline || '' }],
    channels: ch,
    weeks: [
      { theme: 'Introduce the brand', actions: ['Launch the logo sting and the new profile pictures and covers', 'Post the first three social posts', 'Website concept goes live'] },
      { theme: 'Show what we offer', actions: ['Product and service posts from step 3', 'Motion posts on Instagram and Facebook', 'Start the banner ads'] },
      { theme: 'Tell the story', actions: ['Release the spot and the vertical cutdown', 'Statement posts on the brand\'s values', 'Reply to every comment within a day'] },
      { theme: 'Ask for action', actions: ['Reel with the call to action', 'Retarget website visitors with the bumper', 'Review results with the client'] },
    ],
    measures: [{ goal: 'More people know the brand', measure: 'Reach and video views', target: '' }, { goal: 'More visits', measure: 'Website visits from ads and posts', target: '' }, { goal: 'More customers', measure: 'Enquiries, calls or sales', target: '' }],
    checks: ['Every claim in the copy is true and can be shown', 'Stock photo credits are shown where the licence asks', 'Music is licensed for paid ads', 'The client has approved each step'],
  };
}

function calendarCSV(pl) {
  const q = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
  const rows = [['Week', 'Theme', 'Action'].map(q).join(',')];
  pl.weeks.forEach((w, i) => w.actions.forEach((a) => rows.push([i + 1, q(w.theme), q(a)].join(','))));
  return rows.join('\n');
}

async function deckPDF(B, p) {
  const pl = p.campaign.plan, P = B.P, F = B.F, w = 338.67, h = 190.5, m = 20, PT = 0.3528;
  const T = (c, s, x, y, o = {}) => text(c, s, x, y, { fam: o.h ? F.h : F.b, size: (o.pt || 11) * PT, weight: o.w || (o.h ? 700 : 400), color: o.color || P.ink, maxW: o.maxW || w - m * 2, lh: o.lh || 1.35, maxLines: o.ml || 6, align: o.align });
  const head = (c, eyebrow, title) => { c.fillStyle = P.paper; c.fillRect(0, 0, w, h); c.fillStyle = P.primary; c.fillRect(0, 0, w, 2); T(c, eyebrow.toUpperCase(), m, m - 6, { pt: 8, w: 700, color: P.primary }); T(c, title, m, m + 2, { h: 1, pt: 26 }); contain(c, logoOn(B, P.paper), w - m - 40, h - 14, 40, 8, 1, 0.5); };
  const table = (c, cols, rows, y0) => {
    const cw = (w - m * 2) / cols.length;
    c.fillStyle = P.soft; c.fillRect(m, y0, w - m * 2, 9);
    cols.forEach((l, i) => T(c, l, m + i * cw + 3, y0 + 2.4, { pt: 8.5, w: 700, maxW: cw - 6, ml: 1 }));
    let y = y0 + 12;
    rows.forEach((r) => {
      let rh = 0;
      r.forEach((v, i) => { rh = Math.max(rh, T(c, v, m + i * cw + 3, y, { pt: 9, maxW: cw - 6, ml: 4 }).h); });
      y += rh + 4; c.fillStyle = P.line; c.fillRect(m, y - 2, w - m * 2, 0.2);
    });
  };
  const posts = [];
  for (let i = 0; i < Math.min(6, p.images.posts.length); i++) { const c = newCanvas(540, 540); drawPost(c.getContext('2d'), B, p.images.posts[i], 540, 540, { photo: p.images.posts[i].noPhoto ? null : await postPhoto(B, p.images.posts[i], i) }); posts.push(c); }
  const pages = [
    (c) => {
      c.fillStyle = P.primary; c.fillRect(0, 0, w, h);
      device(c, B.device, w * 0.55, 0, w * 0.45, h, [mix(P.primary, P.onPrimary, 0.12), mix(P.primary, P.accent, 0.5)], 1);
      contain(c, logoOn(B, P.primary), m, m, 60, 16, 0, 0);
      T(c, pl.idea.name, m, h * 0.4, { h: 1, pt: 40, color: P.onPrimary, maxW: w * 0.5, ml: 2 });
      T(c, pl.idea.line, m, h * 0.62, { pt: 14, color: P.onPrimary, maxW: w * 0.5, ml: 2 });
      T(c, `Campaign plan · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`, m, h - m, { pt: 8, color: mix(P.onPrimary, P.primary, 0.3) });
    },
    (c) => { head(c, 'The idea', pl.idea.name); T(c, `“${pl.idea.line}”`, m, m + 26, { h: 1, pt: 20, w: 400, color: P.primary, maxW: w * 0.7 }); T(c, pl.idea.why, m, m + 50, { pt: 13, maxW: w * 0.6, ml: 8 }); },
    (c) => { head(c, 'Who and what', 'Audiences and messages'); table(c, ['Who', 'What they need', 'Our message'], pl.audiences.map((a) => [a.who, a.need, a.message]), m + 22); },
    (c) => { head(c, 'Where', 'Channel plan'); table(c, ['Channel', 'Its job', 'Formats', 'How often'], pl.channels.map((x) => [x.channel, x.role, x.formats, x.cadence]), m + 22); },
    (c) => {
      head(c, 'When', 'Four weeks');
      const cw = (w - m * 2 - 12) / 4;
      pl.weeks.forEach((wk, i) => { const x = m + i * (cw + 4); c.fillStyle = P.wash; rr(c, x, m + 22, cw, h - m * 2 - 30, 3); c.fill(); T(c, `WEEK ${i + 1}`, x + 5, m + 27, { pt: 8, w: 700, color: P.primary }); let y = m + 34 + T(c, wk.theme, x + 5, m + 33, { h: 1, pt: 13, maxW: cw - 10, ml: 2 }).h + 2; wk.actions.forEach((a) => { y += T(c, `• ${a}`, x + 5, y, { pt: 9, maxW: cw - 10, ml: 4 }).h + 2; }); });
    },
    ...(posts.length ? [(c) => { head(c, 'The work', 'Social posts'); const s = (w - m * 2 - 20) / 6; posts.forEach((pc, i) => c.drawImage(pc, m + i * (s + 4), m + 30, s, s)); T(c, `${p.images.posts.length} posts in square, portrait and story sizes, plus banners in 12 sizes and ${(p.video.items || []).length} video pieces.`, m, m + 36 + s, { pt: 10, color: P.muted }); }] : []),
    (c) => { head(c, 'Results', 'How we will know it worked'); table(c, ['Goal', 'What we measure', 'Target'], pl.measures.map((x) => [x.goal, x.measure, x.target || 'To agree with the client']), m + 22); if (pl.checks && pl.checks.length) { let y = h - m - 10 - pl.checks.length * 5; T(c, 'BEFORE LAUNCH', m, y - 7, { pt: 8, w: 700, color: P.primary }); pl.checks.forEach((x) => { y += T(c, `• ${x}`, m, y, { pt: 9, ml: 1 }).h + 1; }); } },
    (c) => { head(c, 'Sign-off', 'Approvals'); table(c, ['Step', 'Status'], STEPS.map((S) => { const st = p.steps[S.key]; return [`${S.n}. ${S.title}`, st.status === 'approved' ? `Approved by ${st.by || 'the team'}, ${when(st.at)}` : STATUS[st.status]]; }), m + 22); },
  ];
  return pagesPDF(pages, { w, h, dpi: 150, title: `${B.name} campaign plan` });
}

export async function files(ctx) {
  const p = ctx.p;
  if (!p.campaign.plan) return [{ name: 'README.txt', data: 'No campaign plan yet. Open step 6 to plan it.' }];
  const B = await brandContext(p), n = slug(B.name);
  return [{ name: `${n}-campaign-deck.pdf`, data: await deckPDF(B, p) }, { name: `${n}-campaign-calendar.csv`, data: calendarCSV(p.campaign.plan) }];
}
