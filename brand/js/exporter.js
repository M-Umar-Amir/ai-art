// Files out: print-ready PDFs (3 mm bleed, crop marks, 300 dpi pages), multi-page PDFs and ZIP packs.
import { newCanvas, canvasBlob } from './util.js';

const scripts = new Map();
export function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => { scripts.delete(src); no(new Error('A library failed to load; check the connection')); };
      document.head.append(s);
    }));
  }
  return scripts.get(src);
}
export async function getJsPDF() { await loadScript('/brand/vendor/jspdf.umd.min.js'); return window.jspdf.jsPDF; }
export async function getJSZip() { await loadScript('/brand/vendor/jszip.min.js'); return window.JSZip; }

const MM_PER_IN = 25.4;
// Draws one print item at a given resolution. item: { w, h (trim, mm), draw(ctx, { w, h, bleed }) }.
// The drawing uses millimetres with (0, 0) at the trim corner; the bleed lies outside 0..w, 0..h.
export async function renderPrint(item, dpi = 300, bleed = 3) {
  const k = dpi / MM_PER_IN;
  const c = newCanvas((item.w + 2 * bleed) * k, (item.h + 2 * bleed) * k);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(k, 0, 0, k, bleed * k, bleed * k);
  await item.draw(ctx, { w: item.w, h: item.h, bleed, k });
  return c;
}
// A preview at screen size, cut to the trim (what the finished piece looks like).
export async function renderPreview(item, widthPx) {
  const k = widthPx / item.w;
  const c = newCanvas(widthPx, item.h * k);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, item.w, item.h); ctx.clip();
  await item.draw(ctx, { w: item.w, h: item.h, bleed: 0, k });
  ctx.restore();
  return c;
}

// items: [{ name, w, h, draw }] -> one PDF, a page per item, each with 3 mm bleed and crop marks.
export async function printPDF(items, { title = 'Print file', dpi = 300, bleed = 3 } = {}) {
  const J = await getJsPDF();
  const slugMm = 12;
  let doc = null;
  for (const it of items) {
    const pw = it.w + 2 * (bleed + slugMm), ph = it.h + 2 * (bleed + slugMm);
    const orient = pw > ph ? 'landscape' : 'portrait';
    if (!doc) doc = new J({ unit: 'mm', format: [pw, ph], orientation: orient, compress: true });
    else doc.addPage([pw, ph], orient);
    const c = await renderPrint(it, dpi, bleed);
    doc.addImage(c.toDataURL('image/jpeg', 0.95), 'JPEG', slugMm, slugMm, it.w + 2 * bleed, it.h + 2 * bleed, undefined, 'FAST');
    // crop marks: start just outside the bleed, 6 mm long, in registration black
    const x0 = slugMm + bleed, y0 = slugMm + bleed, x1 = x0 + it.w, y1 = y0 + it.h, g = bleed + 1, L = 6;
    doc.setDrawColor(0); doc.setLineWidth(0.25);
    [[x0, y0 - g - L, x0, y0 - g], [x1, y0 - g - L, x1, y0 - g], [x0, y1 + g, x0, y1 + g + L], [x1, y1 + g, x1, y1 + g + L],
      [x0 - g - L, y0, x0 - g, y0], [x0 - g - L, y1, x0 - g, y1], [x1 + g, y0, x1 + g + L, y0], [x1 + g, y1, x1 + g + L, y1]]
      .forEach(([a, b, c2, d]) => doc.line(a, b, c2, d));
    doc.setFontSize(6); doc.setTextColor(90);
    doc.text(`${it.name}  ·  trim ${it.w} × ${it.h} mm  ·  ${bleed} mm bleed  ·  RGB, ${dpi} dpi  ·  check colours on a printed proof`, x0, ph - 5);
  }
  doc.setProperties({ title, creator: 'Epical Brand Studio' });
  return doc.output('blob');
}

// pages: [async (ctx, { w, h }) => {}] drawn in mm on pages of w × h mm -> one PDF (screen documents).
export async function pagesPDF(pages, { w, h, dpi = 150, title = 'Document' }) {
  const J = await getJsPDF();
  const orient = w > h ? 'landscape' : 'portrait';
  const doc = new J({ unit: 'mm', format: [w, h], orientation: orient, compress: true });
  const k = dpi / MM_PER_IN;
  for (let i = 0; i < pages.length; i++) {
    if (i) doc.addPage([w, h], orient);
    const c = newCanvas(w * k, h * k), ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(k, 0, 0, k, 0, 0);
    await pages[i](ctx, { w, h, k });
    doc.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, w, h, undefined, 'FAST');
  }
  doc.setProperties({ title, creator: 'Epical Brand Studio' });
  return doc.output('blob');
}

// files: [{ name: 'folder/file.png', data: Blob | string }] -> a ZIP blob
export async function zipBlob(files) {
  const Z = await getJSZip();
  const z = new Z();
  files.forEach((f) => z.file(f.name, f.data));
  return z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
export async function pngOf(canvas) { return canvasBlob(canvas, 'image/png'); }
export async function jpgOf(canvas, q = 0.9) { return canvasBlob(canvas, 'image/jpeg', q); }
