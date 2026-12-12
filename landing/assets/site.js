/* Sunday — shared interactions. No dependencies. Every effect checks
   prefers-reduced-motion and touch input, and degrades to static content. */
(function () {
  'use strict';
  const doc = document.documentElement;
  doc.classList.remove('no-js');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------- page transition ------------------------------------------ */
  const curtain = $('.curtain');
  if (curtain && !reduce) {
    curtain.classList.add('is-out');
    addEventListener('pageshow', (e) => { if (e.persisted) { curtain.className = 'curtain'; } });
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || !/\.html$|\/$/.test(url.pathname)) return;
      if (url.pathname === location.pathname) return;           // in-page anchor
      e.preventDefault();
      curtain.className = 'curtain is-in';
      setTimeout(() => { location.href = url.href; }, 520);
    });
  }

  /* ---------- custom cursor -------------------------------------------- */
  const cursor = $('.cursor');
  if (cursor && finePointer && !reduce) {
    document.body.classList.add('has-cursor');
    const dot = $('.cursor-dot', cursor), ring = $('.cursor-ring', cursor), label = $('.cursor-label', cursor);
    let x = innerWidth / 2, y = innerHeight / 2, rx = x, ry = y;
    addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY; }, { passive: true });
    (function tick() {
      rx += (x - rx) * 0.18; ry += (y - ry) * 0.18;
      dot.style.transform = `translate(${x}px, ${y}px) translate(-50%,-50%)`;
      ring.style.transform = `translate(${rx}px, ${ry}px) translate(-50%,-50%)`;
      label.style.transform = `translate(${rx}px, ${ry}px) translate(-50%,-50%)`;
      requestAnimationFrame(tick);
    })();
    document.addEventListener('pointerover', (e) => {
      const t = e.target.closest('a, button, [data-cursor]');
      cursor.classList.toggle('is-hover', !!t);
      const txt = t && t.getAttribute('data-cursor');
      cursor.classList.toggle('has-label', !!txt);
      if (txt) label.textContent = txt;
    });
    document.addEventListener('pointerleave', () => cursor.style.opacity = '0');
    document.addEventListener('pointerenter', () => cursor.style.opacity = '1');
  } else if (cursor) {
    cursor.remove();
  }

  /* ---------- nav ------------------------------------------------------- */
  const nav = $('.nav');
  if (nav) {
    let last = scrollY;
    const onScroll = () => {
      const y = scrollY;
      nav.classList.toggle('is-scrolled', y > 40);
      if (!nav.classList.contains('is-open')) nav.classList.toggle('is-hidden', y > last && y > 300);
      last = y;
    };
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    const toggle = $('.nav-toggle', nav);
    const setOpen = (open) => {
      nav.classList.toggle('is-open', open);
      if (open) nav.classList.remove('is-hidden');
      toggle.setAttribute('aria-expanded', String(open));
      document.body.style.overflow = open ? 'hidden' : '';
      const menu = $('.menu');
      if (menu) menu.toggleAttribute('inert', !open);
    };
    if (toggle) {
      toggle.addEventListener('click', () => setOpen(!nav.classList.contains('is-open')));
      addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });
      $$('.menu a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
    }
  }

  /* ---------- split text + reveal -------------------------------------- */
  $$('.split').forEach((el) => {
    let i = 0;
    const walk = (node) => {
      Array.from(node.childNodes).forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(' ')); return; }
            const w = document.createElement('span'); w.className = 'w';
            const s = document.createElement('span'); s.textContent = part; s.style.setProperty('--i', i++);
            w.appendChild(s); frag.appendChild(w);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1 && !n.classList.contains('w')) {
          if (n.tagName === 'BR') return;
          walk(n);
        }
      });
    };
    el.setAttribute('aria-label', el.textContent.replace(/\s+/g, ' ').trim());
    walk(el);
    $$('.w', el).forEach((w) => w.setAttribute('aria-hidden', 'true'));
  });

  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.05 });
  // above-the-fold hero content animates in on load, not on scroll
  $$('.reveal, .split').forEach((el) => {
    if (el.closest('.hero, .page-hero')) requestAnimationFrame(() => el.classList.add('in'));
    else io.observe(el);
  });

  /* ---------- magnetic buttons ----------------------------------------- */
  if (finePointer && !reduce) {
    $$('[data-magnetic]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        el.style.setProperty('--bx', ((e.clientX - r.left - r.width / 2) * 0.3) + 'px');
        el.style.setProperty('--by', ((e.clientY - r.top - r.height / 2) * 0.4) + 'px');
      });
      el.addEventListener('pointerleave', () => { el.style.setProperty('--bx', '0px'); el.style.setProperty('--by', '0px'); });
    });
  }

  /* ---------- 3D tilt + spotlight -------------------------------------- */
  $$('[data-tilt]').forEach((el) => {
    const max = parseFloat(el.getAttribute('data-tilt')) || 6;
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
      el.style.setProperty('--mx', (px * 100) + '%');
      el.style.setProperty('--my', (py * 100) + '%');
      if (finePointer && !reduce) {
        el.style.setProperty('--ry', ((px - 0.5) * max * 2) + 'deg');
        el.style.setProperty('--rx', ((0.5 - py) * max * 2) + 'deg');
      }
    });
    el.addEventListener('pointerleave', () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
  });

  /* ---------- counters -------------------------------------------------- */
  const countIO = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      countIO.unobserve(e.target);
      const el = e.target, end = parseFloat(el.dataset.count), dur = reduce ? 0 : 1600, t0 = performance.now();
      const step = (now) => {
        const p = dur ? clamp((now - t0) / dur, 0, 1) : 1;
        el.textContent = Math.round(end * (1 - Math.pow(1 - p, 4))).toLocaleString();
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }, { threshold: 0.6 });
  $$('[data-count]').forEach((el) => countIO.observe(el));

  /* ---------- scroll-linked: editor tilt, journey, read bar ------------ */
  const editorSec = $('.editor-sec'), editor = $('.editor-3d'), heroCopy = $('.hero-copy');
  const journey = $('.journey'), track = $('.journey-track'), bar = $('.journey-bar i'), countEl = $('.journey-count b');
  const scenes = $$('.scene');
  const readBar = $('.read-bar');
  const horizontal = () => journey && !reduce && innerWidth > 720;

  function sizeJourney() {
    if (!journey) return;
    if (!horizontal()) { journey.style.height = ''; track.style.transform = ''; return; }
    const dist = track.scrollWidth - innerWidth;
    journey.style.height = (innerHeight + dist) + 'px';
  }
  sizeJourney();
  addEventListener('resize', sizeJourney);
  addEventListener('load', sizeJourney);

  let ticking = false;
  function onScroll() {
    ticking = false;
    const vh = innerHeight;
    if (heroCopy && !reduce) {
      const p = clamp(scrollY / (vh * 0.55), 0, 1);
      heroCopy.style.opacity = String(1 - p);
      heroCopy.style.transform = 'translate3d(0,' + (-p * 90).toFixed(1) + 'px,0)';
      heroCopy.style.filter = p > 0.01 ? 'blur(' + (p * 8).toFixed(1) + 'px)' : '';
    }
    if (editorSec && editor && !reduce) {
      const r = editorSec.getBoundingClientRect();
      const p = clamp(1 - (r.top - vh * 0.1) / (vh * 0.9), 0, 1);
      editor.style.setProperty('--rx', (28 * (1 - p)).toFixed(2) + 'deg');
      editor.style.setProperty('--s', (0.86 + 0.14 * p).toFixed(3));
    }
    if (horizontal()) {
      const r = journey.getBoundingClientRect();
      const dist = journey.offsetHeight - vh;
      const p = clamp(-r.top / Math.max(1, dist), 0, 1);
      const x = p * (track.scrollWidth - innerWidth);
      track.style.transform = `translate3d(${-x}px,0,0)`;
      if (bar) bar.parentElement.style.setProperty('--p', p.toFixed(4));
      const idx = Math.min(scenes.length - 1, Math.round(p * (scenes.length - 1)));
      if (countEl) countEl.textContent = String(idx + 1).padStart(2, '0');
      scenes.forEach((s) => {
        const sr = s.getBoundingClientRect();
        const c = (sr.left + sr.width / 2) / innerWidth - 0.5;
        s.style.setProperty('--tilt', (c * -18).toFixed(2) + 'deg');
      });
    }
    if (readBar) {
      const h = document.documentElement.scrollHeight - vh;
      readBar.style.transform = `scaleX(${clamp(scrollY / Math.max(1, h), 0, 1)})`;
    }
  }
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  /* ---------- editor agent steps --------------------------------------- */
  const steps = $$('.ed-agent .step');
  if (steps.length) {
    let started = false;
    const run = () => {
      steps.forEach((s) => s.classList.remove('on', 'done', 'run'));
      steps.forEach((s, i) => {
        setTimeout(() => { s.classList.add('on', 'run'); }, 500 + i * 1100);
        setTimeout(() => { s.classList.remove('run'); s.classList.add('done'); }, 1400 + i * 1100);
      });
      if (!reduce) setTimeout(run, 1400 + steps.length * 1100 + 3500);
    };
    new IntersectionObserver(([e], o) => { if (e.isIntersecting && !started) { started = true; o.disconnect(); run(); } }, { threshold: 0.3 })
      .observe(steps[0].closest('.ed-agent'));
  }

  /* ---------- terminal typing ------------------------------------------ */
  $$('[data-term]').forEach((el) => {
    const lines = JSON.parse(el.getAttribute('data-term'));
    let started = false;
    const type = async () => {
      el.innerHTML = '';
      for (const line of lines) {
        const row = document.createElement('div');
        el.appendChild(row);
        if (line.cmd) {
          const pre = document.createElement('span'); pre.className = 'hl'; pre.textContent = '❯ ';
          row.appendChild(pre);
          const txt = document.createElement('span'); row.appendChild(txt);
          const caret = document.createElement('span'); caret.className = 'caret'; row.appendChild(caret);
          for (const ch of line.cmd) { txt.textContent += ch; await wait(reduce ? 0 : 38); }
          await wait(reduce ? 0 : 350); caret.remove();
        } else {
          row.innerHTML = line.html;                 // static, author-controlled markup
          await wait(reduce ? 0 : 160);
        }
      }
      const end = document.createElement('div'); end.innerHTML = '<span class="hl">❯ </span><span class="caret"></span>'; el.appendChild(end);
    };
    new IntersectionObserver(([e], o) => { if (e.isIntersecting && !started) { started = true; o.disconnect(); type(); } }, { threshold: 0.4 }).observe(el);
  });
  function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

  /* ---------- modal ----------------------------------------------------- */
  $$('[data-modal]').forEach((btn) => {
    const modal = document.getElementById(btn.getAttribute('data-modal'));
    if (!modal) return;
    const video = $('video', modal), close = $('.modal-x', modal);
    const open = () => { modal.classList.add('open'); modal.removeAttribute('inert'); close.focus(); if (video) video.play().catch(() => {}); };
    const shut = () => { modal.classList.remove('open'); modal.setAttribute('inert', ''); if (video) video.pause(); btn.focus(); };
    btn.addEventListener('click', (e) => { e.preventDefault(); open(); });
    close.addEventListener('click', shut);
    modal.addEventListener('click', (e) => { if (e.target === modal) shut(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal.classList.contains('open')) shut(); });
  });

  /* ---------- copy buttons on code blocks ------------------------------ */
  $$('.content pre').forEach((pre) => {
    const b = document.createElement('button');
    b.className = 'copy-btn'; b.type = 'button'; b.textContent = 'Copy';
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(pre.innerText.replace(/Copy$/, '').trim()); b.textContent = 'Copied'; }
      catch { b.textContent = 'Press Ctrl+C'; }
      setTimeout(() => (b.textContent = 'Copy'), 1500);
    });
    pre.appendChild(b);
  });

  /* ---------- scroll-spy on inner-page table of contents --------------- */
  const tocLinks = $$('.toc a[href^="#"]');
  if (tocLinks.length) {
    const map = new Map(tocLinks.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        const a = map.get(e.target.id);
        if (a && e.isIntersecting) { tocLinks.forEach((l) => l.style.color = ''); a.style.color = 'var(--sun)'; }
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    map.forEach((_, id) => { const t = document.getElementById(id); if (t) spy.observe(t); });
  }

  $$('[data-year]').forEach((el) => (el.textContent = new Date().getFullYear()));
})();
