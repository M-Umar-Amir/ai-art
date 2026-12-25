// /api/brand-ai — Brand Studio "Pay as you go" (13 Dec 2026): writing, pictures, voice and filmed shots on Vercel AI Gateway,
// billed per use to the Epical Vercel account (see api/_lib/brandai.js). Same studio key as /api/brand.
//   POST ?op=text         { system, prompt, json, purpose, maxTokens, tier }  -> { text, model, cost }
//   POST ?op=image        { prompt, w, h, tier }                              -> the picture (X-Cost, X-Model headers)
//   POST ?op=speech       { text, voice, tier }                               -> mp3 audio (X-Cost, X-Model headers)
//   POST ?op=music        { prompt, seconds }                                 -> instrumental music, mp3 (21 Dec, ElevenLabs Music)
//   POST ?op=video-start  { prompt, format, dur, frame (data URL), tier, take }  (take: one unbroken film, up to 30 s) -> { model, operation, seconds, cost }
//   POST ?op=video-status { model, operation }  -> { status: 'pending' | 'error' } as JSON, or the finished clip streamed
//        (streamed so a clip over 4.5 MB still comes back)
// Errors say in plain words what happened: no credit, budget reached, busy, refused.
const crypto = require('crypto');
const { Readable } = require('stream');
const brandai = require('./_lib/brandai');

const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
const studioKeys = () => String(process.env.BRAND_STUDIO_KEY || '').split(',').map((k) => k.trim()).filter(Boolean);
function keyOK(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return false;
  const given = digest(m[1]);
  return studioKeys().some((k) => crypto.timingSafeEqual(given, digest(k)));
}
const body = (req) => (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {});

// what the gateway said, in words the team can act on
function plain(e) {
  const st = Number(e && (e.statusCode || e.status)) || 0, m = String((e && e.message) || '');
  if (/insufficient|credit|balance|402/i.test(m) || st === 402) return { status: 402, error: 'The AI account is out of credit. Add credit in Vercel → AI Gateway → Credits, then try again.' };
  if (/budget/i.test(m)) return { status: 402, error: 'The AI spending cap for this month is reached. Raise it in Vercel → AI Gateway → Budgets.' };
  if (st === 429 || /rate.?limit/i.test(m)) return { status: 429, error: 'The AI model is busy right now; try again in a minute.' };
  if (st === 401 || st === 403 || /oidc|unauthori[sz]ed|authentication/i.test(m)) return { status: 503, error: 'The server could not sign in to the AI account. Tell the Epical team.' };
  if (/safety|policy|blocked|refus/i.test(m)) return { status: 422, error: 'The AI model refused this request (its safety rules). Reword it and try again.' };
  return { status: e && e.status >= 400 && e.status < 500 ? e.status : 502, error: m ? `The AI model failed: ${m.slice(0, 200)}` : 'The AI model failed; try again.' };
}

module.exports = async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') return res.status(403).json({ error: 'Not allowed' });
  if (!studioKeys().length) return res.status(503).json({ error: 'The studio key is not set up on the server yet' });
  if (!keyOK(req)) return res.status(401).json({ error: 'not authorised' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  // the gateway signs in with the project's OIDC token; Vercel sends it per request
  if (!process.env.AI_GATEWAY_API_KEY && req.headers['x-vercel-oidc-token']) process.env.VERCEL_OIDC_TOKEN = String(req.headers['x-vercel-oidc-token']);
  const op = String((req.query && req.query.op) || '');
  let b;
  try { b = body(req); } catch (e) { return res.status(400).json({ error: 'Bad request' }); }
  try {
    const ai = await import('ai');   // AI SDK 7 is an ES module
    if (op === 'text') return res.status(200).json(await brandai.text(ai, b));
    if (op === 'image' || op === 'speech' || op === 'music') {
      const r = op === 'image' ? await brandai.image(ai, b) : op === 'music' ? await brandai.music(ai, b) : await brandai.speech(ai, b);
      res.setHeader('Content-Type', r.type); res.setHeader('X-Cost', String(r.cost)); res.setHeader('X-Model', r.model);
      res.setHeader('Access-Control-Expose-Headers', 'X-Cost, X-Model');
      return res.status(200).send(r.bytes);
    }
    if (op === 'video-start') return res.status(200).json(await brandai.videoStart(ai, b));
    if (op === 'video-status') {
      const s = await brandai.videoStatus(ai, b);
      if (s.status !== 'completed') return res.status(200).json(s);
      const v = s.video;
      res.setHeader('Content-Type', v.mediaType || 'video/mp4');
      res.setHeader('X-Status', 'completed');
      if (v.type === 'base64') { const buf = Buffer.from(v.data, 'base64'); for (let i = 0; i < buf.length; i += 1 << 20) res.write(buf.subarray(i, i + (1 << 20))); return res.end(); }
      if (v.type === 'url') {
        const r = await fetch(v.url);
        if (!r.ok || !r.body) return res.status(502).json({ error: `The finished clip could not be downloaded (${r.status})` });
        return Readable.fromWeb(r.body).pipe(res);
      }
      return res.status(502).json({ error: 'The clip came back in a form the studio cannot read' });
    }
    return res.status(400).json({ error: 'Unknown op' });
  } catch (e) {
    console.error('[brand-ai]', op, e && e.message);
    const p = plain(e);
    if (!res.headersSent) return res.status(p.status).json({ error: p.error });
    res.end();
  }
};
module.exports.plain = plain;
