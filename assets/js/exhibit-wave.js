/* 展區聲波：固定條寬與高度，只負責顯示。點位卡的播放器用 souliong:audio 事件告知播放狀態，
   對應那一段的聲波跟著錄音的音量起伏跳動。沒有起伏資料時各條自行跳動。 */
(function () {
  const root = document.getElementById('categoryDirectory');
  if (!root) return;
  const NS = 'http://www.w3.org/2000/svg', STEP = 5, H = 29, COUNT = 160;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const waves = [];

  root.querySelectorAll('li.exhibit-spot[class*="exhibit-wave-"]').forEach(li => {
    const name = li.querySelector('a.exhibit-name');
    if (!name) return;
    let path = '';
    try { path = decodeURIComponent(getComputedStyle(li).getPropertyValue('--exhibit-wave')); } catch (e) { return; }
    const base = [...path.matchAll(/M[\d.]+ ([\d.]+)V([\d.]+)/g)].map(m => m[2] - m[1]);
    if (!base.length) return;
    const box = document.createElement('span'), svg = document.createElementNS(NS, 'svg');
    box.className = 'exhibit-bars';
    box.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', COUNT * STEP);
    svg.setAttribute('height', H);
    const bars = Array.from({ length: COUNT }, (_, i) => {
      const el = document.createElementNS(NS, 'line');
      el.setAttribute('x1', 2 + i * STEP);
      el.setAttribute('x2', 2 + i * STEP);
      svg.appendChild(el);
      return { el, h: base[i % base.length] * .75, y: 0, to: 0, next: 0, gain: .35 + Math.random() * 1.05,
        up: .45 + Math.random() * .35, down: .08 + Math.random() * .12, lag: Math.floor(Math.random() * 4) };
    });
    bars.forEach(draw);
    box.appendChild(svg);
    name.appendChild(box);
    name.classList.add('has-bars');
    const blocks = [...li.querySelectorAll('a[href*="block="]')].map(a => new URL(a.href).searchParams.get('block'));
    waves.push({ name, bars, blocks, audio: null, levels: '' });
  });
  if (!waves.length) return;

  function draw(b) {
    const h = Math.min(H - 3, Math.max(2, b.h * (1 + b.y)));
    b.el.setAttribute('y1', (H - h) / 2);
    b.el.setAttribute('y2', (H + h) / 2);
  }
  const cache = new Map();
  function levelsOf(audio) {
    const src = audio.currentSrc || audio.src;
    if (!cache.has(src)) cache.set(src, fetch(src + '&lv=1').then(r => r.ok ? r.text() : '').then(x => /^\d+$/.test(x) ? x : '').catch(() => ''));
    return cache.get(src);
  }

  let raf = 0;
  function frame(t) {
    let busy = false;
    for (const w of waves) {
      const on = !!w.audio && !w.audio.paused && w.audio.isConnected;
      if (w.audio && !on) stop(w);
      const k = on ? Math.floor(w.audio.currentTime * 10 * 2) : 0;
      let moving = 0;
      for (const b of w.bars) {
        if (!on) b.to = 0;
        else if (w.levels) b.to = (w.levels.charCodeAt(Math.max(0, (k - b.lag) >> 1)) - 48 || 0) / 9 * b.gain * 1.3 - .45;
        else if (t > b.next) { b.to = Math.random() * 1.1 - .45; b.next = t + 110 + Math.random() * 200; }
        b.y += (b.to - b.y) * (b.to > b.y ? b.up : b.down);
        moving += Math.abs(b.y);
        draw(b);
      }
      if (on || moving > .05) busy = true;
    }
    raf = busy ? requestAnimationFrame(frame) : 0;
  }
  function stop(w) { w.audio = null; w.name.classList.remove('is-sounding'); }

  document.addEventListener('souliong:audio', e => {
    const { audio, block, playing } = e.detail;
    for (const w of waves) {
      if (!playing) { if (w.audio === audio) stop(w); continue; }
      if (!block || !w.blocks.includes(block)) continue;
      w.audio = audio;
      w.levels = '';
      w.name.classList.add('is-sounding');
      levelsOf(audio).then(x => { if (w.audio === audio) w.levels = x; });
    }
    if (!raf && !still.matches) raf = requestAnimationFrame(frame);
  });
})();
