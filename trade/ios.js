/* Trade Desk · iOS behaviour (14 Dec 2026), with ios.css. Loaded on the desk, the bots / experiment page and the Ask page.
   - sheets: a grabber, and drag down to close (phones)
   - long bot explanations fold to three lines with "more" (phones)
   - pull down to refresh where Safari has none: the Home Screen app and the bot pages inside the desk */
(() => {
  const phone = () => matchMedia('(max-width: 700px)').matches;
  const touch = matchMedia('(pointer: coarse)').matches;

  // ---- sheets ----
  function closeDialog(d) {
    const x = d.querySelector('.x, .why-x, [data-close]');
    if (x) x.click(); else d.close();
  }
  function wireSheet(d) {
    if (d.dataset.ios) return; d.dataset.ios = '1';
    const g = document.createElement('div'); g.className = 'grabber'; g.setAttribute('aria-hidden', 'true');
    d.prepend(g);
    let y0 = null, dy = 0, t0 = 0;
    d.addEventListener('touchstart', (e) => {
      if (!phone() || d.scrollTop > 0 || e.touches.length !== 1) { y0 = null; return; }
      // not from inside a chart or a horizontal scroller: those use their own drags
      if (e.target.closest('canvas, .achart, #chartBox, [class*="chart"] svg, .xv-scroll, .rqwrap, input, textarea, select')) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0; t0 = performance.now();
    }, { passive: true });
    d.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      dy = e.touches[0].clientY - y0;
      if (dy <= 0 || d.scrollTop > 0) { d.style.transform = ''; d.classList.remove('dragging'); return; }
      d.classList.add('dragging');
      d.style.transform = `translateY(${dy}px)`;
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const end = () => {
      if (y0 == null) return;
      const v = dy / Math.max(1, performance.now() - t0);
      y0 = null; d.classList.remove('dragging');
      if (dy > 140 || (dy > 48 && v > 0.6)) {
        d.style.transition = 'transform .22s ease-in'; d.style.transform = 'translateY(100%)';
        setTimeout(() => { d.style.transition = ''; d.style.transform = ''; closeDialog(d); }, 200);
      } else if (dy > 0) {
        d.style.transition = 'transform .3s cubic-bezier(.32,.72,0,1)'; d.style.transform = '';
        setTimeout(() => { d.style.transition = ''; }, 300);
      }
    };
    d.addEventListener('touchend', end); d.addEventListener('touchcancel', end);
    // a tap on the dimmed area above the sheet closes it
    d.addEventListener('click', (e) => { if (e.target === d) { const r = d.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) closeDialog(d); } });
  }

  // ---- fold long explanations (phones) ----
  const FOLD = '.bot .sub, .others .sub, .asst-head .sub, .chart-head .sub, .xv-intro > p';
  const OPENED = new Set();
  function fold(root) {
    if (!phone()) return;
    for (const p of root.querySelectorAll(FOLD)) {
      if (p.dataset.fold || p.textContent.length < 200) continue;
      // the pages redraw every minute: a paragraph you opened stays open (keyed by its first words)
      const id = p.textContent.trim().slice(0, 60), was = OPENED.has(id);
      p.dataset.fold = '1'; if (!was) p.classList.add('ios-clamp');
      const b = document.createElement('button'); b.type = 'button'; b.className = 'ios-more'; b.textContent = was ? 'less' : 'more';
      b.setAttribute('aria-expanded', String(was));
      b.addEventListener('click', () => {
        const shut = p.classList.toggle('ios-clamp'); b.textContent = shut ? 'more' : 'less'; b.setAttribute('aria-expanded', String(!shut));
        if (shut) OPENED.delete(id); else OPENED.add(id);
      });
      p.after(b);
    }
  }

  // ---- pull to refresh ----
  function pullToRefresh() {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const framed = window.parent !== window;
    if (!touch || !(standalone || framed)) return;
    const ind = document.createElement('div');
    ind.setAttribute('aria-hidden', 'true');
    ind.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 8px);width:32px;height:32px;margin-left:-16px;border-radius:50%;z-index:90;pointer-events:none;'
      + 'background:var(--surface);box-shadow:0 2px 10px rgba(0,0,0,.18);display:grid;place-items:center;opacity:0;transform:translateY(-48px);transition:opacity .2s';
    ind.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="color:var(--text-2)"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>';
    document.body.appendChild(ind);
    let y0 = null, dy = 0;
    const atTop = () => (document.scrollingElement || document.documentElement).scrollTop <= 0;
    document.addEventListener('touchstart', (e) => {
      y0 = (atTop() && !document.querySelector('dialog[open]') && e.touches.length === 1) ? e.touches[0].clientY : null; dy = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      const p = Math.min(1, dy / 90);
      ind.style.opacity = String(p); ind.style.transform = `translateY(${-48 + p * 56}px) rotate(${p * 270}deg)`;
    }, { passive: true });
    document.addEventListener('touchend', () => {
      if (y0 == null) return; y0 = null;
      if (dy >= 90) {
        ind.firstChild.style.animation = 'iosSpin .8s linear infinite';
        if (typeof window.iosRefresh === 'function') Promise.resolve(window.iosRefresh()).finally(() => { ind.style.opacity = '0'; ind.firstChild.style.animation = ''; });
        else location.reload();
      } else { ind.style.opacity = '0'; ind.style.transform = 'translateY(-48px)'; }
    });
    const st = document.createElement('style'); st.textContent = '@keyframes iosSpin{to{transform:rotate(360deg)}}'; document.head.appendChild(st);
  }

  // ---- tap the tab you are on: back to the top (desk tab bar) ----
  function tabToTop() {
    const nav = document.getElementById('tabs'); if (!nav) return;
    nav.addEventListener('click', (e) => {
      const b = e.target.closest('[role=tab]');
      if (!b || b.getAttribute('aria-selected') !== 'true') return;
      const fr = ['c5', 'ap', 'usd', 'w500', 'ewp'].includes(b.dataset.tab) ? 'botsFrame' : null;   // 16 Dec: family tabs share one frame
      const w = fr ? document.getElementById(fr).contentWindow : window;
      try { w.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } catch (err) { /* frame not loaded */ }
    }, true);
  }

  function init() {
    document.querySelectorAll('dialog').forEach(wireSheet);
    fold(document);
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) {
        if (n.tagName === 'DIALOG') wireSheet(n);
        fold(n.parentNode || n);
      }
    }).observe(document.body, { childList: true, subtree: true });
    pullToRefresh();
    tabToTop();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
