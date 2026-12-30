/*
 * Sunday site — interaction layer (v2). No dependencies.
 * Everything degrades: without JS the .no-js class keeps content visible,
 * and prefers-reduced-motion turns the scroll-driven effects off.
 */
(function () {
  'use strict';

  const doc = document.documentElement;
  doc.classList.remove('no-js');
  doc.classList.add('js');

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  // One rAF-throttled scroll/resize loop that every scroll effect hooks into.
  const onScroll = [];
  let ticking = false;
  function runScroll() { ticking = false; for (const fn of onScroll) fn(); }
  function requestScroll() { if (!ticking) { ticking = true; requestAnimationFrame(runScroll); } }
  addEventListener('scroll', requestScroll, { passive: true });
  addEventListener('resize', requestScroll, { passive: true });

  /* ---- year ------------------------------------------------------------- */
  $$('[data-year]').forEach((el) => { el.textContent = new Date().getFullYear(); });

  /* ---- page curtain: CSS lifts the bars on load; JS drops them before ---- */
  /* ---- an internal navigation so pages hand over without a flash.     ---- */
  // Browsers with cross-document view transitions animate the page change in
  // CSS (@view-transition in site.css), so the curtain is only the fallback.
  const curtain = $('.curtain');
  const pageVT = 'CSSViewTransitionRule' in window;
  if (curtain && !reduce && !pageVT) {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || !/(\.html|\/)$/.test(url.pathname)) return;
      if (url.pathname === location.pathname) return;            // same page or hash link
      e.preventDefault();
      curtain.classList.add('is-in');
      setTimeout(() => { location.href = url.href; }, 520);
    });
    addEventListener('pageshow', (e) => {
      if (e.persisted) curtain.classList.remove('is-in');
    });
  }

  /* ---- nav: glass after scroll, hides on the way down, mobile menu ------- */
  const nav = $('.nav');
  const menu = $('#menu');
  const toggle = $('.nav-toggle');
  let lastY = scrollY;
  if (nav) onScroll.push(() => {
    const y = scrollY;
    nav.classList.toggle('is-scrolled', y > 24);
    if (!nav.classList.contains('is-open') && y > 320 && y > lastY + 2) nav.classList.add('is-hidden');
    if (y < lastY - 2 || y <= 320) nav.classList.remove('is-hidden');
    lastY = y;
  });
  function setMenu(open) {
    if (!nav || !menu) return;
    nav.classList.toggle('is-open', open);
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
    if (open) menu.removeAttribute('inert'); else menu.setAttribute('inert', '');
    document.body.style.overflow = open ? 'hidden' : '';
  }
  if (toggle) toggle.addEventListener('click', () => setMenu(!nav.classList.contains('is-open')));
  if (menu) menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

  /* ---- custom cursor ---------------------------------------------------- */
  const cursor = $('.cursor');
  if (cursor && fine && !reduce) {
    document.body.classList.add('has-cursor');
    const dot = $('.cursor-dot', cursor), ring = $('.cursor-ring', cursor), label = $('.cursor-label', cursor);
    let x = -100, y = -100, rx = x, ry = y, shown = false;
    cursor.style.opacity = '0';
    addEventListener('pointermove', (e) => {
      x = e.clientX; y = e.clientY;
      if (!shown) { shown = true; rx = x; ry = y; cursor.style.opacity = '1'; }
    }, { passive: true });
    document.addEventListener('pointerleave', () => { cursor.style.opacity = '0'; shown = false; });
    document.addEventListener('pointerover', (e) => {
      const lab = e.target.closest('[data-cursor]');
      const hot = e.target.closest('a, button, summary, [data-hover]');
      cursor.classList.toggle('has-label', !!lab);
      cursor.classList.toggle('is-hover', !!hot && !lab);
      if (lab) label.textContent = lab.getAttribute('data-cursor');
    });
    (function tick() {
      rx += (x - rx) * 0.18; ry += (y - ry) * 0.18;
      dot.style.transform = `translate(${x - 3}px, ${y - 3}px)`;
      const w = ring.offsetWidth;
      ring.style.transform = `translate(${rx - w / 2}px, ${ry - w / 2}px)`;
      label.style.transform = `translate(${rx - label.offsetWidth / 2}px, ${ry - label.offsetHeight / 2}px)`;
      requestAnimationFrame(tick);
    })();
  }

  /* ---- magnetic buttons ------------------------------------------------- */
  if (fine && !reduce) {
    $$('[data-magnetic]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty('--bx', `${(e.clientX - r.left - r.width / 2) * 0.25}px`);
        el.style.setProperty('--by', `${(e.clientY - r.top - r.height / 2) * 0.35}px`);
      });
      el.addEventListener('pointerleave', () => { el.style.setProperty('--bx', '0px'); el.style.setProperty('--by', '0px'); });
    });
  }

  /* ---- spotlight: cards light up under the pointer ---------------------- */
  $$('[data-spot]').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${e.clientX - r.left}px`);
      el.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
  });

  /* ---- split headings: letters hinge up in 3D, like the footer wordmark -- */
  // Walks text nodes, so inline markup (<span class="serif">, <br>) survives.
  // Gradient text (.grad) moves word by word, so its gradient stays one sweep.
  // Screen readers get the heading once, from a hidden copy of its text.
  $$('.split').forEach((root) => {
    const copy = root.cloneNode(true);
    copy.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
    const text = copy.textContent.replace(/\s+/g, ' ').trim();
    let i = 0;
    const walk = (node, grad) => {
      Array.from(node.childNodes).forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach((p) => {
            if (!p) return;
            if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(' ')); return; }
            const w = document.createElement('span'); w.className = 'w';
            if (grad) {
              const s = document.createElement('span'); s.textContent = p; s.style.setProperty('--i', i);
              w.appendChild(s); i += p.length;
            } else {
              for (const ch of p) {
                const c = document.createElement('span'); c.className = 'lt'; c.textContent = ch; c.style.setProperty('--i', i++);
                w.appendChild(c);
              }
            }
            frag.appendChild(w);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1 && n.tagName !== 'BR') walk(n, grad || n.classList.contains('grad'));
      });
    };
    walk(root, root.classList.contains('grad'));
    const shown = document.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    while (root.firstChild) shown.appendChild(root.firstChild);
    const sr = document.createElement('span'); sr.className = 'sr'; sr.textContent = text;
    root.append(shown, sr);
  });

  /* ---- reveal on enter -------------------------------------------------- */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  $$('.reveal, .split, .line-grow, .elist, .sec-top').forEach((el) => io.observe(el));

  /* ---- count-up numbers ------------------------------------------------- */
  const countIO = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      countIO.unobserve(e.target);
      const el = e.target, raw = el.getAttribute('data-count');
      const end = parseFloat(raw), dec = (raw.split('.')[1] || '').length;
      if (reduce) { el.textContent = end.toFixed(dec); return; }
      const t0 = performance.now(), dur = 1400;
      (function step(now) {
        const p = clamp((now - t0) / dur);
        el.textContent = (end * (1 - Math.pow(1 - p, 4))).toFixed(dec);
        if (p < 1) requestAnimationFrame(step);
      })(t0);
    });
  }, { threshold: 0.6 });
  $$('[data-count]').forEach((el) => countIO.observe(el));

  /* ---- reading progress (inner pages) ----------------------------------- */
  const bar = $('.read-bar');
  if (bar) onScroll.push(() => {
    const max = doc.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
  });

  if (!reduce) {
    /* ---- the pinned hero plays a sunset (sun.js draws it from the same  */
    /* ---- progress): the copy drifts up and fades first, a clock runs   */
    /* ---- from golden hour to night, and the stage fades into the page. */
    const hero = $('.hero'), copy = $('.hero-copy'), stage = $('.hero-stage');
    const phaseEl = $('[data-sunset-phase]'), timeEl = $('[data-sunset-time]');
    // Where the shader's sun touches the sea (0.2), is gone (0.66), and it is dark (0.88).
    const phaseAt = (p) => (p < 0.2 ? 'Golden hour' : p < 0.66 ? 'Sunset' : p < 0.88 ? 'Dusk' : 'Night');
    const clockAt = (p) => { const m = Math.round(17 * 60 + 40 + p * 130); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
    if (hero && copy) onScroll.push(() => {
      const r = hero.getBoundingClientRect();
      const p = clamp(-r.top / Math.max(1, r.height - innerHeight));
      copy.style.opacity = String(1 - clamp(p * 2.5));
      copy.style.transform = `translate(-50%, ${-p * 200}px)`;
      copy.style.visibility = p >= 0.4 ? 'hidden' : '';
      if (stage) stage.style.setProperty('--night', String(clamp((p - 0.6) / 0.4)));
      if (phaseEl) { const ph = phaseAt(p); if (phaseEl.textContent !== ph) phaseEl.textContent = ph; }
      if (timeEl) timeEl.textContent = clockAt(p);
    });

    /* ---- 3D device tilts flat as it enters ------------------------------ */
    const device = $('.device');
    if (device) onScroll.push(() => {
      const r = device.getBoundingClientRect();
      const p = clamp(1 - (r.top - innerHeight * 0.15) / (innerHeight * 0.75));
      device.style.setProperty('--rx', `${38 * (1 - p)}deg`);
      device.style.setProperty('--s', String(0.84 + 0.16 * p));
      device.style.setProperty('--p', p.toFixed(3));
    });

    /* ---- stacking cards: the covered card sinks back -------------------- */
    const cards = $$('.stack-card');
    if (cards.length) onScroll.push(() => {
      const flat = innerWidth <= 860;
      cards.forEach((c, i) => {
        const next = cards[i + 1];
        if (flat || !next) { c.style.transform = ''; c.style.filter = ''; return; }
        const a = c.getBoundingClientRect(), b = next.getBoundingClientRect();
        const p = clamp(1 - (b.top - a.top) / Math.max(1, a.height));
        c.style.transform = `scale(${1 - p * 0.05})`;
        c.style.filter = `brightness(${1 - p * 0.45})`;
      });
    });

    /* ---- footer sun rises behind the wordmark as the page ends ---------- */
    const word = $('.foot-word');
    if (word) onScroll.push(() => {
      const r = word.getBoundingClientRect();
      const p = clamp(1 - (r.top - innerHeight * 0.35) / (innerHeight * 0.65));
      word.style.setProperty('--sy', `${70 - 48 * p}%`);
    });
  }
  /* ---- statement: words light up in reading order as it scrolls past ---- */
  $$('.statement[data-scrub]').forEach((st) => {
    const words = [];
    const walk = (node) => {
      Array.from(node.childNodes).forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach((p) => {
            if (!p) return;
            if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(p)); return; }
            const s = document.createElement('span'); s.className = 'sw'; s.textContent = p;
            words.push(s); frag.appendChild(s);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1 && n.classList.contains('pill')) {
          words.push(n);                       // a pill pops when reading reaches it
        } else if (n.nodeType === 1) walk(n);
      });
    };
    walk(st);
    if (reduce) { words.forEach((w) => w.classList.add(w.classList.contains('pill') ? 'pop' : 'on')); return; }
    onScroll.push(() => {
      const r = st.getBoundingClientRect();
      // 0 when the top reaches 85% of the screen, 1 when the bottom reaches 45%
      const p = clamp((innerHeight * 0.85 - r.top) / Math.max(1, r.height + innerHeight * 0.4));
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.classList.toggle(w.classList.contains('pill') ? 'pop' : 'on', i < lit));
    });
  });

  /* ---- a soft glow follows the pointer inside marked sections ---------- */
  if (fine && !reduce) $$('[data-glow]').forEach((sec) => {
    const g = $('.glow', sec);
    sec.addEventListener('pointermove', (e) => {
      const r = sec.getBoundingClientRect();
      g.style.setProperty('--gx', `${e.clientX - r.left}px`);
      g.style.setProperty('--gy', `${e.clientY - r.top}px`);
    });
  });

  /* ---- 3D tilt toward the pointer -------------------------------------- */
  if (fine && !reduce) $$('[data-tilt]').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      el.style.setProperty('--tx', `${x * 10}deg`);
      el.style.setProperty('--ty', `${y * -10}deg`);
    });
    el.addEventListener('pointerleave', () => { el.style.setProperty('--tx', '0deg'); el.style.setProperty('--ty', '0deg'); });
  });

  /* ---- headings lean slightly with scroll speed ------------------------ */
  // Set on the headings themselves, not on <html>: a custom property on the
  // root makes the browser recompute style for the whole page on every
  // scroll frame (about 3.3 s of every 4 s of scrolling, measured).
  if (!reduce) {
    const leaners = $$('.d2');
    const lean = (v) => { for (const el of leaners) el.style.setProperty('--skew', v); };
    let prevY = scrollY, prevT = performance.now(), settle = 0;
    if (leaners.length) onScroll.push(() => {
      const now = performance.now(), v = (scrollY - prevY) / Math.max(1, now - prevT);   // px per ms
      prevY = scrollY; prevT = now;
      lean(`${clamp(v * -1.2, -1.6, 1.6).toFixed(2)}deg`);
      clearTimeout(settle);
      settle = setTimeout(() => lean('0deg'), 140);
    });
  }

  /* ---- stacking cards: play each illustration when its card arrives ---- */
  const cardIO = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      cardIO.unobserve(e.target);
      e.target.classList.add('live');
      const box = $('.prompt-box[data-type]', e.target);
      if (box && !reduce) typeOut(box);
      else if (box) box.classList.add('done');
    });
  }, { threshold: 0.45 });
  $$('.stack-card').forEach((c) => cardIO.observe(c));

  // Types the prompt character by character, keeping the inline <span class="ph"> mentions.
  function typeOut(box) {
    const typed = $('.typed', box);
    const parts = Array.from(typed.childNodes).map((n) => ({ text: n.textContent, ph: n.nodeType === 1 }));
    typed.textContent = '';
    let pi = 0, ci = 0, cur = null;
    (function tick() {
      if (pi >= parts.length) { box.classList.add('done'); return; }
      const part = parts[pi];
      if (!cur) { cur = part.ph ? document.createElement('span') : document.createTextNode(''); if (part.ph) cur.className = 'ph'; typed.appendChild(cur); }
      cur.textContent += part.text[ci++];
      if (ci >= part.text.length) { pi++; ci = 0; cur = null; }
      setTimeout(tick, 22 + Math.random() * 38);
    })();
  }

  requestScroll();

  /* ---- device demo: the agent works through its actions on a loop ------- */
  const acts = $$('.device .act');
  if (acts.length) {
    let k = 0, timer = 0, running = false;
    const reset = () => acts.forEach((a) => a.classList.remove('on', 'ok'));
    const step = () => {
      if (k > 0) { acts[k - 1].classList.remove('on'); acts[k - 1].classList.add('ok'); }
      if (k < acts.length) { acts[k].classList.add('on'); k++; timer = setTimeout(step, 1100); }
      else timer = setTimeout(() => { reset(); k = 0; step(); }, 2600);
    };
    if (reduce) acts.forEach((a) => a.classList.add('ok'));
    else new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !running) { running = true; reset(); k = 0; step(); }
      else if (!e.isIntersecting && running) { running = false; clearTimeout(timer); }
    }, { threshold: 0.3 }).observe($('.device'));
  }

  /* ---- docs sidebar scroll-spy ----------------------------------------- */
  const sideLinks = $$('.side a[href^="#"]');
  if (sideLinks.length) {
    const map = new Map();
    sideLinks.forEach((a) => { const t = document.getElementById(decodeURIComponent(a.hash.slice(1))); if (t) map.set(t, a); });
    const seen = new Set();
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((e) => (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target)));
      const top = [...seen].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      if (top) sideLinks.forEach((a) => a.classList.toggle('active', a === map.get(top)));
    }, { rootMargin: '-90px 0px -55% 0px' });
    map.forEach((_, t) => spy.observe(t));
  }

  /* ---- copy buttons on code blocks ------------------------------------- */
  $$('.prose pre').forEach((pre) => {
    const code = $('code', pre) || pre;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'copy-btn'; b.textContent = 'Copy';
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(code.innerText.trim()); b.textContent = 'Copied'; }
      catch { b.textContent = 'Press Ctrl+C'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1600);
    });
    pre.appendChild(b);
  });

  /* ---- switchers: one button group shows one of several panels ---------- */
  $$('[data-switch]').forEach((group) => {
    const name = group.getAttribute('data-switch');
    const buttons = $$('button[data-show]', group);
    const panels = $$(`[data-panel-of="${name}"]`);
    const show = (id) => {
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-show') === id)));
      panels.forEach((p) => {
        const on = p.getAttribute('data-panel') === id;
        p.hidden = !on;
        if (on) $$('li', p).forEach((li) => { li.style.animation = 'none'; void li.offsetWidth; li.style.animation = ''; });
      });
    };
    buttons.forEach((b) => b.addEventListener('click', () => show(b.getAttribute('data-show'))));
  });

  // Runs `fn(dt)` every frame, but only while `el` is on screen.
  function whileVisible(el, fn, threshold = 0.05) {
    let raf = 0, last = 0;
    const loop = (now) => { fn(Math.min(64, now - (last || now))); last = now; raf = requestAnimationFrame(loop); };
    new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !raf) { last = 0; raf = requestAnimationFrame(loop); }
      else if (!e.isIntersecting && raf) { cancelAnimationFrame(raf); raf = 0; }
    }, { threshold }).observe(el);
  }

  /* ---- footer sparks: the setting sun breaks into sparks that settle into
     the wordmark, then hands over to the real letters. Returns false when it
     cannot run, so the caller falls back to the letter flip. -------------- */
  function gather(box, letters, done) {
    const row = $('.fw-row', box), sun = $('.fw-sun', box);
    const W = box.clientWidth, H = box.clientHeight;
    const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
    const off = document.createElement('canvas'), oc = off.getContext('2d', { willReadFrequently: true });
    if (!ctx || !oc || !row || !W || !H) return false;

    // 1. Draw each letter where the page lays it out (offsets ignore the
    //    hidden letters' transforms), then keep every few pixels it covers.
    off.width = W; off.height = H;
    const cs = getComputedStyle(letters[0]), fs = parseFloat(cs.fontSize);
    oc.font = `${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
    oc.textBaseline = 'alphabetic'; oc.fillStyle = '#fff';
    const m = oc.measureText('Sunday');
    const asc = m.fontBoundingBoxAscent || fs * 0.97, desc = m.fontBoundingBoxDescent || fs * 0.24;
    letters.forEach((l) => {
      const x = row.offsetLeft + l.offsetLeft + (parseFloat(getComputedStyle(l).paddingLeft) || 0);
      const top = row.offsetTop + l.offsetTop;
      oc.fillText(l.textContent, x, top + (l.offsetHeight - (asc + desc)) / 2 + asc);
    });
    const data = oc.getImageData(0, 0, W, H).data;
    let gap = Math.max(2, Math.round(fs / 70));
    let pts = [];
    for (let y = 0; y < H; y += gap) for (let x = 0; x < W; x += gap) if (data[(y * W + x) * 4 + 3] > 140) pts.push(x, y);
    if (!pts.length) return false;
    if (pts.length > 18000) { const keep = []; const k = pts.length / 18000; for (let i = 0; i < 9000; i++) { const j = Math.floor(i * k) * 2; keep.push(pts[j], pts[j + 1]); } pts = keep; gap *= Math.sqrt(k); }

    // 2. Each spark starts inside the footer sun, coloured like the wordmark's
    //    gradient at the place it will land. Seeded, so every visit matches.
    const b = box.getBoundingClientRect(), sr = sun ? sun.getBoundingClientRect() : null;
    const cx = sr ? sr.left + sr.width / 2 - b.left : W / 2, cy = sr ? Math.min(H * 0.9, sr.top + sr.height / 2 - b.top) : H * 0.8;
    const R = (sr ? sr.width : W * 0.4) * 0.42;
    const PAL = ['#f4e4c1', '#ead39f', '#e4c580', '#d6b36d', '#c8a25a', '#d6b36d', '#e4c580', '#ead39f', '#f4e4c1'];
    const buckets = PAL.map(() => []);
    let seed = 20260101;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < pts.length; i += 2) {
      const a = rnd() * 6.2832, r = Math.sqrt(rnd()) * R;
      const sx = cx + Math.cos(a) * r, sy = cy + Math.sin(a) * r * 0.8, ex = pts[i], ey = pts[i + 1];
      const dist = Math.hypot(ex - sx, ey - sy);
      buckets[Math.min(PAL.length - 1, Math.floor((ex / W) * PAL.length))].push({
        sx, sy, ex, ey, d: Math.min(0.45, (dist / W) * 0.35 + rnd() * 0.12), arc: (rnd() - 0.5) * dist * 0.35,
        nx: -(ey - sy) / (dist || 1), ny: (ex - sx) / (dist || 1),
      });
    }

    // 3. Fly them in (about 1.8 s), then fade the canvas over the real letters.
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.className = 'fw-sparks'; cv.setAttribute('aria-hidden', 'true');
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    box.appendChild(cv);
    const size = Math.max(1.2, gap * 0.78), DUR = 1800, t0 = performance.now();
    const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
    (function draw(now) {
      const t = Math.min(1, (now - t0) / DUR);
      ctx.clearRect(0, 0, W, H);
      buckets.forEach((list, bi) => {
        ctx.fillStyle = PAL[bi];
        for (const s of list) {
          const k = clamp((t - s.d) / (1 - s.d)), e = ease(k), bend = Math.sin(Math.PI * e) * s.arc;
          ctx.globalAlpha = 0.35 + 0.65 * e;
          ctx.fillRect(s.sx + (s.ex - s.sx) * e + s.nx * bend, s.sy + (s.ey - s.sy) * e + s.ny * bend, size, size);
        }
      });
      ctx.globalAlpha = 1;
      if (t < 1) { requestAnimationFrame(draw); return; }
      done();
      cv.classList.add('out');
      setTimeout(() => cv.remove(), 700);
    })(t0);
    return true;
  }

  /* ---- run console: the agent works until the tests pass, on a loop ---- */
  const run = $('[data-run]');
  if (run) {
    const lines = $$('.run-log p', run), rail = $$('.run-rail li[data-st]', run), track = $('.run-track', run);
    const nEl = $('[data-run-n]', run), stEl = $('[data-run-state]', run), tEl = $('[data-run-tests]', run);
    const ring = $('.run-side .val', run), timeEl = $('[data-run-time]', run), dots = $$('.run-dots i', run), burst = $('.run-burst', run);
    const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
    lines.forEach((p) => { p.dataset.icon = $('i', p).textContent; });
    let k = 0, timer = 0, on = false, t0 = 0, clock = 0, spinT = 0, frame = 0;

    // Track spans from the first stage pill's centre to the last one's.
    const placeTrack = () => {
      const c = (li) => li.offsetLeft + li.offsetWidth / 2;
      track.style.setProperty('--tl', c(rail[0]) + 'px');
      track.style.setProperty('--tw', (c(rail[rail.length - 1]) - c(rail[0])) + 'px');
    };
    placeTrack(); addEventListener('resize', placeTrack, { passive: true });
    const fmt = (ms) => { const s = ms / 1000; return String(Math.floor(s / 60)).padStart(2, '0') + ':' + (s % 60).toFixed(1).padStart(4, '0'); };
    const setDots = (cls) => dots.forEach((d, i) => { d.className = cls[i] || ''; });
    const pop = () => {
      burst.textContent = '';
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2, r = 70 + Math.random() * 40, d = document.createElement('i');
        d.style.setProperty('--dx', (Math.cos(a) * r).toFixed(1) + 'px');
        d.style.setProperty('--dy', (Math.sin(a) * r).toFixed(1) + 'px');
        d.style.setProperty('--c', i % 3 ? '#15db95' : '#e4c580');
        burst.appendChild(d);
      }
    };
    const paint = () => {
      const shown = lines.slice(0, k), last = shown[shown.length - 1];
      const won = k === lines.length, badSeen = shown.some((p) => p.classList.contains('bad'));
      const lastBad = !!last && last.classList.contains('bad'), st = last ? +last.dataset.st : -1;
      lines.forEach((p, j) => {
        p.classList.toggle('on', j < k);
        p.classList.toggle('cur', j === k - 1 && !won);
        if (j >= k) p.classList.remove('fresh');
        if (j !== k - 1 || won) { p.classList.remove('spin'); $('i', p).textContent = p.dataset.icon; }
      });
      const seen = new Set(shown.map((p) => +p.dataset.st));
      rail.forEach((li) => {
        const s = +li.dataset.st;
        li.classList.toggle('now', s === st && !lastBad && !won);
        li.classList.toggle('fail', s === st && lastBad);
        li.classList.toggle('done', seen.has(s) && (s !== st || won));
      });
      track.style.setProperty('--tp', (st < 0 ? 0 : (st / (rail.length - 1)) * 100) + '%');
      nEl.textContent = k;
      ring.style.setProperty('--off', String(100 - (k / lines.length) * 100));
      run.classList.toggle('won', won);
      run.classList.toggle('failing', badSeen && !won);
      run.classList.toggle('going', on && k > 0 && !won);
      stEl.textContent = won ? 'passing' : lastBad ? 'failing' : badSeen ? 'fixing' : k ? 'working' : 'waiting';
      tEl.textContent = won ? '4 passing' : badSeen ? '3 passing · 1 failing' : k >= 5 ? 'running tests' : 'tests —';
      setDots(k === 5 ? ['run', 'run', 'run', 'run'] : k === 6 || k === 7 ? ['ok', 'ok', 'ok', 'bad'] : k === 8 ? ['ok', 'ok', 'ok', 'run'] : won ? ['ok', 'ok', 'ok', 'ok'] : []);
    };
    // Braille spinner on the line that is still working.
    const spin = () => {
      const p = lines[k - 1];
      if (p && on && k < lines.length && !p.classList.contains('bad') && !p.classList.contains('ok')) {
        p.classList.add('spin'); $('i', p).textContent = SPIN[frame++ % SPIN.length];
      }
      spinT = setTimeout(spin, 80);
    };
    const tick = () => { timeEl.textContent = fmt(performance.now() - t0); };
    const step = () => {
      if (k < lines.length) {
        if (k === 0) { t0 = performance.now(); clearInterval(clock); clock = setInterval(tick, 100); }
        k++;
        lines[k - 1].classList.add('fresh');
        paint();
        const p = lines[k - 1];
        if (p.classList.contains('bad')) { run.classList.add('shake'); setTimeout(() => run.classList.remove('shake'), 900); }
        if (k === lines.length) { clearInterval(clock); tick(); pop(); }
        timer = setTimeout(step, p.classList.contains('bad') ? 1800 : p.dataset.icon === '$' ? 1500 : 950);
      } else timer = setTimeout(() => { k = 0; timeEl.textContent = fmt(0); burst.textContent = ''; paint(); timer = setTimeout(step, 700); }, 4200);
    };
    if (reduce) { k = lines.length; paint(); timeEl.textContent = '00:11.4'; }
    else {
      paint();
      new IntersectionObserver(([e]) => {
        if (e.isIntersecting && !on) { on = true; k = 0; timeEl.textContent = fmt(0); paint(); timer = setTimeout(step, 400); spin(); }
        else if (!e.isIntersecting && on) { on = false; clearTimeout(timer); clearTimeout(spinT); clearInterval(clock); paint(); }
      }, { threshold: 0.35 }).observe(run);
    }
  }

  /* ---- setup tabs: provider x shell, with a copy button ---------------- */
  const setup = $('[data-setup]');
  if (setup) {
    let prov = 'gw', sh = /Win/i.test(navigator.userAgent) ? 'ps' : 'sh';
    const paint = () => {
      $$('[data-prov]', setup).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.prov === prov)));
      $$('.code-tabs [data-sh]', setup).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sh === sh)));
      $$('.setup-steps', setup).forEach((o) => { o.hidden = o.dataset.of !== prov; });
      $$('pre[data-of]', setup).forEach((p) => { p.hidden = !(p.dataset.of === prov && p.dataset.sh === sh); });
    };
    setup.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.prov) { prov = b.dataset.prov; paint(); }
      else if (b.dataset.sh) { sh = b.dataset.sh; paint(); }
      else if (b.hasAttribute('data-copy')) {
        const pre = $$('pre[data-of]', setup).find((p) => !p.hidden);
        try { await navigator.clipboard.writeText(pre.innerText.trim()); b.textContent = 'Copied'; }
        catch { b.textContent = 'Press Ctrl+C'; }
        setTimeout(() => { b.textContent = 'Copy'; }, 1600);
      }
    });
    paint();
  }

  /* ---- orbit map: tilts in on scroll, spins, cycles through guardrails -- */
  const orbit = $('[data-orbit]');
  if (orbit) {
    const plane = $('.orbit-plane.nodes', orbit), nodes = $$('.onode', orbit);
    const items = $$('.safety [data-k]').filter((el) => !el.classList.contains('onode'));
    const title = $('[data-orbit-title]', orbit), text = $('[data-orbit-text]', orbit), hud = $('.orbit-hud', orbit);
    const size = () => plane.style.setProperty('--R', plane.offsetWidth + 'px');
    size(); addEventListener('resize', size, { passive: true });
    let cur = -1, hold = false, since = 0, spin = 0;
    const pick = (k) => {
      if (k === cur) return;
      cur = k; since = 0;
      nodes.forEach((n) => n.classList.toggle('hot', +n.dataset.k === k));
      items.forEach((el) => el.classList.toggle('hot', +el.dataset.k === k));
      const n = nodes.find((x) => +x.dataset.k === k), it = items.find((x) => +x.dataset.k === k);
      title.textContent = n.dataset.name;
      text.textContent = it ? it.dataset.ev : '';
      hud.classList.remove('flash'); void hud.offsetWidth; hud.classList.add('flash');
    };
    pick(0);
    [...nodes, ...items].forEach((el) => {
      const k = +el.dataset.k;
      el.addEventListener('mouseenter', () => { hold = true; pick(k); });
      el.addEventListener('mouseleave', () => { hold = false; });
      el.addEventListener('focus', () => { hold = true; pick(k); });
      el.addEventListener('blur', () => { hold = false; });
    });
    nodes.forEach((n) => n.addEventListener('click', () => pick(+n.dataset.k)));

    // Star field: a few hundred points that twinkle and drift with the spin.
    const cv = $('[data-stars]', orbit), ctx = cv.getContext('2d');
    let W = 0, H = 0, stars = [];
    const dpr = Math.min(2, devicePixelRatio || 1);
    const seed = () => {
      W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = Array.from({ length: Math.round((W * H) / 1400) }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.2 + .2, p: Math.random() * 6.28, s: Math.random() * .002 + .0006 }));
    };
    const drawStars = (t) => {
      ctx.clearRect(0, 0, W, H);
      for (const s of stars) {
        const a = .25 + .75 * (.5 + .5 * Math.sin(s.p + t * s.s * 2));
        const x = ((s.x + spin * .0004 * s.r) % 1) * W;
        ctx.globalAlpha = a; ctx.fillStyle = s.r > 1.1 ? '#f4e4c1' : '#f2ead8';
        ctx.beginPath(); ctx.arc(x, s.y * H, s.r, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    seed(); addEventListener('resize', seed, { passive: true });

    if (reduce) { orbit.style.setProperty('--tilt', '56deg'); drawStars(0); }
    else {
      let t = 0;
      whileVisible(orbit, (dt) => {
        t += dt; spin = (spin + dt * .008) % 360; since += dt;
        const r = orbit.getBoundingClientRect(), vh = innerHeight;
        const p = clamp((vh - r.top) / (vh * .9));
        orbit.style.setProperty('--tilt', (12 + 44 * (1 - Math.pow(1 - p, 3))).toFixed(2) + 'deg');
        plane.style.setProperty('--spin', spin.toFixed(2) + 'deg');
        if (!hold && since > 2600) pick((cur + 1) % nodes.length);
        drawStars(t);
      });
    }
  }

  /* ---- isometric flow: blocks rise in view, legend lights the parts ---- */
  const iso = $('[data-iso]');
  if (iso) {
    const fit = $('.iso-fit', iso), blks = $$('.iso-blk', iso), legend = $$('.iso-legend li');
    const scale = () => fit.style.setProperty('--s', Math.min(iso.clientWidth / 820, iso.clientHeight / 660).toFixed(3));
    scale(); addEventListener('resize', scale, { passive: true });
    let hot = -1, hold = false, timer = 0;
    const light = (k) => {
      hot = k;
      blks.forEach((b) => b.classList.toggle('hot', +b.dataset.k === k));
      legend.forEach((l) => l.classList.toggle('hot', +l.dataset.k === k));
    };
    legend.forEach((l) => {
      l.addEventListener('mouseenter', () => { hold = true; light(+l.dataset.k); });
      l.addEventListener('mouseleave', () => { hold = false; });
    });
    const cycle = () => { if (!hold) light((hot + 1) % blks.length); timer = setTimeout(cycle, 2200); };
    if (reduce) iso.classList.add('in');
    else new IntersectionObserver(([e]) => {
      iso.classList.toggle('in', e.isIntersecting);
      clearTimeout(timer);
      if (e.isIntersecting) timer = setTimeout(cycle, 1200); else light(-1);
    }, { threshold: 0.3 }).observe(iso);
  }

  /* ---- ask-to-change sketch: a few words steer a wireframe surface ----- */
  const ask = $('[data-ask]');
  if (ask) {
    const cv = $('[data-wave]', ask), ctx = cv.getContext('2d');
    const form = $('[data-ask-form]', ask), input = $('input', form);
    const reply = $('[data-ask-reply]', ask), out = $('[data-ask-out]', ask), codeBtn = $('[data-ask-code]', ask);
    const DEF = { amplitude: 1, speed: 1, lines: 26, chaos: .3, color: 'gold' };
    const COLORS = { gold: ['#f4e4c1', '#e4c580'], warm: ['#e4c580', '#ea580c'], bright: ['#fffaf0', '#f4e4c1'] };
    const target = { ...DEF }, now = { ...DEF };
    const lim = (v, a, b) => Math.round(Math.min(b, Math.max(a, v)) * 100) / 100;
    const RULES = [
      [/\b(calm|calmer|gentle|soft|quiet|peaceful)\b/, (s) => { s.amplitude *= .6; s.speed *= .6; s.chaos *= .5; }],
      [/\b(wild|wilder|chaos|chaotic|storm|crazy)\b/, (s) => { s.amplitude *= 1.4; s.chaos += .4; s.speed *= 1.3; }],
      [/\b(dense|denser|more lines|detailed)\b/, (s) => { s.lines += 10; }],
      [/\b(sparse|sparser|fewer|simpler|less)\b/, (s) => { s.lines -= 8; }],
      [/\b(tall|taller|bigger|higher|stronger)\b/, (s) => { s.amplitude *= 1.4; }],
      [/\b(flat|flatter|lower|smaller|still)\b/, (s) => { s.amplitude *= .4; }],
      [/\b(fast|faster|quick|quicker)\b/, (s) => { s.speed *= 1.6; }],
      [/\b(slow|slower)\b/, (s) => { s.speed *= .6; }],
      [/\b(warm|warmer|hot|fire|orange)\b/, (s) => { s.color = 'warm'; }],
      [/\b(gold|golden|light|bright)\b/, (s) => { s.color = 'bright'; }],
    ];
    const code = () => `const sketch = {\n  amplitude: ${target.amplitude.toFixed(2)},\n  speed: ${target.speed.toFixed(2)},\n  lines: ${target.lines},\n  chaos: ${target.chaos.toFixed(2)},\n  color: "${target.color}",\n};`;
    const apply = (q) => {
      q = q.toLowerCase().trim();
      if (!q) return;
      const before = { ...target };
      if (/\breset|start over|default\b/.test(q)) Object.assign(target, DEF);
      else {
        let hit = false;
        for (const [re, fn] of RULES) if (re.test(q)) { fn(target); hit = true; }
        if (!hit) { reply.innerHTML = 'I don’t know that word yet. Try <b>calmer</b>, <b>wilder</b>, <b>denser</b>, <b>taller</b>, <b>faster</b>, <b>flat</b> or <b>warm</b>.'; return; }
      }
      target.amplitude = lim(target.amplitude, .15, 2.6); target.speed = lim(target.speed, .1, 4);
      target.chaos = lim(target.chaos, 0, 1.6); target.lines = Math.round(lim(target.lines, 10, 60));
      const diff = Object.keys(target).filter((k) => target[k] !== before[k])
        .map((k) => `${k} <b>${before[k]} → ${target[k]}</b>`);
      reply.innerHTML = diff.length ? 'Changed ' + diff.join(', ') + '.' : 'Already like that.';
      out.textContent = code();
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); apply(input.value); input.value = ''; });
    $$('.ask-chips [data-q]', ask).forEach((b) => b.addEventListener('click', () => apply(b.dataset.q)));
    codeBtn.addEventListener('click', () => {
      const show = out.hidden; out.hidden = !show; codeBtn.setAttribute('aria-pressed', String(show)); out.textContent = code();
    });
    const tips = ['what if it was calmer?', 'make it wilder', 'denser, and warm', 'flat and slow', 'taller and golden'];
    let tip = 0;
    setInterval(() => { if (document.activeElement !== input) input.placeholder = tips[tip = (tip + 1) % tips.length]; }, 3200);

    let W = 0, H = 0;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const sizeIt = () => { W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    sizeIt(); addEventListener('resize', sizeIt, { passive: true });
    let t = 0;
    const draw = () => {
      ctx.clearRect(0, 0, W, H);
      const n = Math.round(now.lines), cols = 46, rot = t * .00008 * now.speed + .6;
      const [c1, c2] = COLORS[target.color];
      const cr = Math.cos(rot), sr = Math.sin(rot), f = W * 1.45;
      for (let i = 0; i < n; i++) {
        const z0 = -1 + (2 * i) / (n - 1);
        ctx.beginPath();
        for (let j = 0; j < cols; j++) {
          const x0 = -1 + (2 * j) / (cols - 1);
          const ph = t * .0012 * now.speed;
          const y = now.amplitude * .2 * (Math.sin(x0 * 3 + ph) + .6 * Math.cos(z0 * 2.6 - ph * .8) + now.chaos * Math.sin((x0 + z0) * 7 + ph * 1.7));
          const x = x0 * cr - z0 * sr, z = x0 * sr + z0 * cr + 3;
          const px = W / 2 + (x * f) / z, py = H * .5 + ((y - .1) * f) / z + (z - 3) * H * .16;
          j ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.strokeStyle = i % 2 ? c1 : c2;
        ctx.globalAlpha = .25 + .6 * (i / n);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    if (reduce) { Object.assign(now, target); draw(); form.addEventListener('submit', () => setTimeout(() => { Object.assign(now, target); draw(); })); $$('.ask-chips [data-q]', ask).forEach((b) => b.addEventListener('click', () => { Object.assign(now, target); draw(); })); }
    else whileVisible(cv, (dt) => {
      t += dt;
      for (const k of ['amplitude', 'speed', 'lines', 'chaos']) now[k] += (target[k] - now[k]) * Math.min(1, dt * .004);
      draw();
    });
  }

  /* ---- footer wordmark: letters flip up, then bob and follow the cursor - */
  const fw = $('[data-fw]');
  if (fw) {
    const letters = $$('.fw-l', fw);
    if (reduce) fw.classList.add('in');
    else {
      new IntersectionObserver(([e], io) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        const flip = () => { fw.classList.add('in'); setTimeout(() => fw.classList.add('live'), 900 + letters.length * 90); };
        document.fonts.ready.then(() => {
          if (!gather(fw, letters, () => { fw.classList.add('pf', 'in'); setTimeout(() => fw.classList.add('live'), 600); })) flip();
        }, flip);
      }, { threshold: 0.25 }).observe(fw);
      let px = null, t = 0;
      fw.addEventListener('pointermove', (e) => {
        const r = fw.getBoundingClientRect();
        px = e.clientX;
        fw.style.setProperty('--gx', `${e.clientX - r.left}px`);
        fw.style.setProperty('--gy', `${e.clientY - r.top}px`);
        fw.classList.add('hover');
      });
      fw.addEventListener('pointerleave', () => { px = null; fw.classList.remove('hover'); });
      whileVisible(fw, (dt) => {
        if (!fw.classList.contains('live')) return;
        t += dt;
        const w = fw.clientWidth;
        letters.forEach((l, i) => {
          const r = l.getBoundingClientRect();
          const near = px == null ? 0 : Math.max(0, 1 - Math.abs(px - (r.left + r.width / 2)) / (w * 0.16));
          const bob = Math.sin(t * 0.0018 + i * 0.8) * 0.018;
          l.style.setProperty('--w', (bob - near * 0.09).toFixed(4));
          l.style.setProperty('--sc', (1 + near * 0.07).toFixed(4));
          l.style.setProperty('--gl', near.toFixed(3));
        });
      });
    }
  }

  /* ---- teaser: plays without sound while it is on screen. With reduced motion,
     or once the viewer pauses it, it waits for the play button. ---- */
  const teaser = $('video[data-teaser]');
  if (teaser && !reduce) {
    let ours = false, stopped = false;
    teaser.addEventListener('pause', () => { if (!ours) stopped = true; ours = false; });
    new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !stopped) teaser.play().catch(() => {});
      else if (!e.isIntersecting && !teaser.paused) { ours = true; teaser.pause(); }
    }, { threshold: 0.5 }).observe(teaser);
  }
})();
