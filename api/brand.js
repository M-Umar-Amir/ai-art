// /api/brand — the Brand Studio's (epical.art/brand) only server piece: it reads a client's public website
// for the intake step, because browsers cannot read other sites directly. Everything else runs in the browser.
//   ?op=page&url=…  -> JSON { url, status, type, text }  an HTML page (up to 2 MB)
//   ?op=css&url=…   -> text/css                          a stylesheet (up to 600 KB)
//   ?op=img&url=…   -> the image bytes                   a logo or photo (up to 4 MB)
//   ?op=pdf&url=…   -> application/pdf                   a linked brand PDF (up to 4 MB)
// Safety: http(s) on ports 80/443 only; every hop of a redirect is checked again; private, loopback,
// link-local and cloud-metadata addresses are refused at connect time (no DNS rebinding); size and time
// caps; responses are sandboxed so a hostile SVG or page can never run on epical.art.
// Access: every call needs the studio key (Authorization: Bearer <key>). BRAND_STUDIO_KEY holds one key,
// or several separated by commas (one per person, so one can be withdrawn). ?op=check tests a key.
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');

const LIMITS = { page: 2e6, css: 6e5, img: 4e6, pdf: 4e6 };
const TIMEOUT_MS = 12000;
const MAX_HOPS = 5;
const UA = 'Mozilla/5.0 (compatible; EpicalBrandReader/1.0; +https://epical.art/brand)';

const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]].forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv4'));
[['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96], ['100::', 64]]
  .forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv6'));

function isBlocked(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1];
  const v = net.isIP(ip);
  if (!v) return true;
  return blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

// DNS lookup that refuses private addresses; used by the socket itself, so the address checked is the one used.
function safeLookup(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs || !addrs.length || addrs.some((a) => isBlocked(a.address))) {
      const e = new Error('That address is not a public website'); e.code = 'EBLOCKED'; return cb(e);
    }
    if (opts && opts.all) return cb(null, addrs);
    return cb(null, addrs[0].address, addrs[0].family);
  });
}

function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (e) { throw Object.assign(new Error('Not a valid link'), { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http and https links'), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error('Links with a login are not read'), { status: 400 });
  if (u.port && !['80', '443'].includes(u.port)) throw Object.assign(new Error('Only standard web ports'), { status: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlocked(host)) throw Object.assign(new Error('That address is not a public website'), { status: 400 });
  if (/^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host) || !host.includes('.') && !net.isIP(host)) {
    throw Object.assign(new Error('That address is not a public website'), { status: 400 });
  }
  return u;
}

// truncate: for pages and stylesheets, keep the first `limit` bytes instead of refusing (the head and top of the page hold what we need)
function getOnce(u, accept, limit, truncate = false) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (v) => { if (!settled) { settled = true; resolve(v); } };
    const no = (e) => { if (!settled) { settled = true; reject(e); } };
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'GET', lookup: safeLookup, timeout: TIMEOUT_MS,
      headers: { 'user-agent': UA, accept, 'accept-encoding': 'gzip, deflate, br', 'accept-language': 'en;q=0.9, *;q=0.5' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return ok({ redirect: new URL(res.headers.location, u).toString(), status: res.statusCode });
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = []; let size = 0;
      const type = String(res.headers['content-type'] || '');
      stream.on('data', (c) => {
        if (settled) return;
        size += c.length;
        if (size > limit) {
          if (truncate) { chunks.push(c.subarray(0, c.length - (size - limit))); ok({ status: res.statusCode, type, body: Buffer.concat(chunks), truncated: true }); }
          else no(Object.assign(new Error('The file is too large to read here; download it and upload it instead'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => ok({ status: res.statusCode, type, body: Buffer.concat(chunks) }));
      stream.on('error', no);
    });
    req.on('timeout', () => { req.destroy(Object.assign(new Error('The website took too long to answer'), { status: 504 })); });
    req.on('error', (e) => no(e.code === 'EBLOCKED' ? Object.assign(e, { status: 400 }) : e));
    req.end();
  });
}

async function fetchSafe(raw, accept, limit, truncate = false) {
  let u = checkUrl(raw);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const r = await getOnce(u, accept, limit, truncate);
    if (!r.redirect) return { ...r, url: u.toString() };
    u = checkUrl(r.redirect);
  }
  throw Object.assign(new Error('Too many redirects'), { status: 508 });
}

// Relay to the free AI writer (Pollinations), used only when the browser's own call is refused.
// Fixed destination, so no address checks are needed; same-origin pages only; small bodies only.
async function relayWrite(req, res, site) {
  res.setHeader('Cache-Control', 'no-store');
  if (site !== 'same-origin' || req.headers['x-brand-studio'] !== '1') { res.status(403).json({ error: 'Not allowed' }); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body.prompt !== 'string' || typeof body.system !== 'string') { res.status(400).json({ error: 'Bad request' }); return; }
  if (body.prompt.length + body.system.length > 60000) { res.status(413).json({ error: 'The brief is too long for the free writer' }); return; }
  try {
    const r = await fetch('https://text.pollinations.ai/openai', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ model: 'openai', private: true, messages: [{ role: 'system', content: body.system }, { role: 'user', content: body.prompt }], ...(body.json ? { response_format: { type: 'json_object' } } : {}) }),
      signal: AbortSignal.timeout(55000),
    });
    if (r.status === 402 || r.status === 429) { res.status(429).json({ error: 'The free AI writer has used up its free allowance for now' }); return; }
    if (!r.ok) { res.status(502).json({ error: `The free AI writer answered ${r.status}` }); return; }
    const j = await r.json();
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!text) { res.status(502).json({ error: 'The free AI writer gave an empty answer' }); return; }
    res.status(200).json({ text });
  } catch (e) { res.status(504).json({ error: 'The free AI writer did not answer in time' }); }
}

const ACCEPT = {
  page: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
  css: 'text/css,*/*;q=0.5',
  img: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8',
  pdf: 'application/pdf',
};

const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
function studioKeys() { return String(process.env.BRAND_STUDIO_KEY || '').split(',').map((k) => k.trim()).filter(Boolean); }
function keyOK(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return false;
  const given = digest(m[1]);
  return studioKeys().some((k) => crypto.timingSafeEqual(given, digest(k)));
}

module.exports = async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Only the Brand Studio page itself may use this (browsers send Sec-Fetch-Site on every request).
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') { res.status(403).json({ error: 'Not allowed' }); return; }
  if (!studioKeys().length) { res.status(503).json({ error: 'The studio key is not set up on the server yet' }); return; }
  if (!keyOK(req)) { res.setHeader('Cache-Control', 'no-store'); res.status(401).json({ error: 'not authorised' }); return; }
  const op = String((req.query && req.query.op) || '');
  if (req.method === 'GET' && op === 'check') { res.setHeader('Cache-Control', 'no-store'); res.status(200).json({ ok: true }); return; }
  if (req.method === 'POST' && op === 'write') return relayWrite(req, res, site);
  if (req.method !== 'GET') { res.status(405).json({ error: 'Method not allowed' }); return; }
  if (!LIMITS[op]) { res.status(400).json({ error: 'Unknown op' }); return; }
  try {
    const r = await fetchSafe(req.query.url, ACCEPT[op], LIMITS[op], op === 'page' || op === 'css');
    const type = r.type.split(';')[0].trim().toLowerCase();
    if (op === 'page') {
      if (r.status >= 400) { res.status(502).json({ error: `The website answered ${r.status}`, status: r.status }); return; }
      if (type && !/html|xml|text\/plain/.test(type)) {
        res.status(415).json({ error: type === 'application/pdf' ? 'This link is a PDF: use it as a PDF' : `This link is not a web page (${type})`, type });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ url: r.url, status: r.status, type, truncated: !!r.truncated, text: r.body.toString('utf8') });
      return;
    }
    if (r.status >= 400) { res.status(502).json({ error: `The website answered ${r.status}` }); return; }
    if (op === 'css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.status(200).send(r.body);
      return;
    }
    if (op === 'img' && !/^image\//.test(type)) { res.status(415).json({ error: `Not an image (${type || 'unknown'})` }); return; }
    if (op === 'pdf' && type !== 'application/pdf' && r.body.slice(0, 5).toString() !== '%PDF-') { res.status(415).json({ error: 'Not a PDF' }); return; }
    res.setHeader('Content-Type', op === 'pdf' ? 'application/pdf' : type);
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(r.body);
  } catch (e) {
    const status = e.status || (e.code === 'ENOTFOUND' ? 404 : 502);
    const msg = e.code === 'ENOTFOUND' ? 'That website could not be found' : e.status ? e.message : 'The website could not be read';
    res.status(status).json({ error: msg });
  }
};
