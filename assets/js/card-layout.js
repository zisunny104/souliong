/* 版面協調：左上卡與點位卡彼此知道對方。同一時間只有一張大版，另一張自動退一級，關掉後還原。
   大小只有三種：迷你、標準、大版。內容不重排，只決定外框給多少空間。 */
(function () {
  const panel = document.getElementById('panel'), controls = document.getElementById('controls');
  if (!panel || !controls) return;
  const text = JSON.parse(document.currentScript.dataset.labels || '{}');
  const desk = window.matchMedia('(min-width: 641px)');
  const expandBtn = document.getElementById('directoryExpandBtn');
  const collapseBtn = document.getElementById('collapseBtn');
  const wideBtn = panel.querySelector('.p-expand');
  const miniBtn = panel.querySelector('.p-mini-btn');
  const grab = panel.querySelector('.p-grab');
  const has = (el, c) => el.classList.contains(c);
  const isOpen = () => has(panel, 'open');
  const isWide = () => has(panel, 'wide');
  const isLargeDir = () => has(controls, 'ctl-directory-expanded') && !has(controls, 'collapsed');

  const live = document.createElement('div');
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  document.body.appendChild(live);
  const say = key => { live.textContent = text[key] || ''; };

  let shrunkDir = false, autoMini = false, wideTarget = 720, timer = 0;

  function setCollapsed(v) {
    controls.classList.toggle('collapsed', v);
    if (collapseBtn) collapseBtn.innerHTML = '<i class="fa-solid fa-chevron-' + (v ? 'right' : 'down') + '" aria-hidden="true"></i>';
  }
  // 大版只在有東西可以排成多欄時提供
  function measure() {
    const body = panel.querySelector('.p-body');
    if (!body || !isOpen()) return;
    const count = sel => [...body.querySelectorAll(sel)].filter(e => e.offsetParent !== null).length;
    const cols = Math.min(3, Math.max(count('.gallery .entry'), count('.story:not(.sc-editing) .sc-block-audio')));
    const can = cols >= 2;
    panel.classList.toggle('p-multi', can);
    if (wideBtn) wideBtn.hidden = !can;
    wideTarget = Math.round(Math.max(560, Math.min(cols * 360, window.innerWidth * 0.6)));
    panel.style.setProperty('--panel-wide', wideTarget + 'px');
    if (!can && isWide() && desk.matches && wideBtn) wideBtn.click();
  }
  const measureSoon = () => { clearTimeout(timer); timer = setTimeout(measure, 350); };

  // 大版點位卡放得下左卡又留四成地圖，左卡維持標準；放不下就先收成標題列
  function yieldToWidePanel() {
    if (!desk.matches) return;
    if (isLargeDir() && expandBtn) { shrunkDir = true; expandBtn.click(); }
    const left = Math.max(280, controls.offsetWidth);
    if (!has(controls, 'collapsed') && window.innerWidth - left - wideTarget - 42 < window.innerWidth * 0.4) {
      autoMini = true;
      setCollapsed(true);
    }
  }
  function restore() {
    if (autoMini && !(isOpen() && isWide())) { autoMini = false; setCollapsed(false); }
    if (shrunkDir && !isOpen()) {
      shrunkDir = false;
      if (!isLargeDir() && !has(controls, 'collapsed') && expandBtn) expandBtn.click();
    }
  }
  // 高度變化用補間；收成迷你時內容留到動畫結束才隱藏
  let morph = null;
  function morphHeight(change, shrinking) {
    if (morph) { morph.cancel(); morph = null; }
    if (!isOpen() || !panel.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return; }
    const body = panel.querySelector('.p-body');
    const h0 = panel.offsetHeight, shown = body ? getComputedStyle(body).display : '';
    change();
    const h1 = panel.offsetHeight;
    if (Math.abs(h1 - h0) < 1) return;
    if (shrinking && body) body.style.display = shown;
    const anim = panel.animate([{ height: h0 + 'px', maxHeight: 'none' }, { height: h1 + 'px', maxHeight: 'none' }],
      { duration: 300, easing: 'cubic-bezier(.2, .75, .3, 1)' });
    morph = anim;
    anim.onfinish = anim.oncancel = () => { if (morph === anim) morph = null; if (body) body.style.display = ''; };
  }
  function setMini(v) {
    if (has(panel, 'p-mini') === v) return;
    if (v && isWide() && desk.matches && wideBtn) wideBtn.click();
    morphHeight(() => { panel.classList.remove('p-tall'); panel.classList.toggle('p-mini', v); }, v);
    if (miniBtn) {
      miniBtn.title = text[v ? 'restore' : 'mini'];
      miniBtn.setAttribute('aria-label', miniBtn.title);
      miniBtn.innerHTML = '<i class="fa-solid ' + (v ? 'fa-window-maximize' : 'fa-window-minimize') + '" aria-hidden="true"></i>';
    }
    if (isOpen()) say(v ? 'now_mini' : 'now_standard');
  }

  let was = { open: isOpen(), wide: isWide(), dir: isLargeDir() };
  function sync() {
    const now = { open: isOpen(), wide: isWide(), dir: isLargeDir() };
    const before = was;
    was = now;
    if (now.open && !before.open) {
      if (now.dir && desk.matches && expandBtn) { shrunkDir = true; expandBtn.click(); }
      measureSoon();
    }
    if (now.open && now.wide && !(before.open && before.wide)) { measure(); if (isWide()) yieldToWidePanel(); say('now_large'); }
    else if (now.open && before.wide && !now.wide) say('now_standard');
    if (now.dir && !before.dir && now.open && now.wide && wideBtn) { shrunkDir = false; wideBtn.click(); }
    if (!now.open) setMini(false);
    restore();
  }
  const watch = new MutationObserver(sync);
  watch.observe(panel, { attributes: true, attributeFilter: ['class'] });
  watch.observe(controls, { attributes: true, attributeFilter: ['class'] });
  const body = panel.querySelector('.p-body');
  if (body) new MutationObserver(measureSoon).observe(body, { childList: true, subtree: true });
  const title = document.getElementById('panelTitle');
  if (title) new MutationObserver(() => { setMini(false); measureSoon(); }).observe(title, { childList: true, characterData: true, subtree: true });
  window.addEventListener('resize', measureSoon);

  // 使用者自己動過左卡，就不再替他還原
  if (collapseBtn) collapseBtn.addEventListener('click', () => { autoMini = false; shrunkDir = false; });
  if (expandBtn) expandBtn.addEventListener('click', e => { if (e.isTrusted) shrunkDir = false; });

  if (miniBtn) miniBtn.addEventListener('click', () => setMini(!has(panel, 'p-mini')));

  // 雙擊標題列是按鈕的捷徑
  const dbl = (head, btn) => head && head.addEventListener('dblclick', e => {
    if (!btn || btn.hidden || e.target.closest('button, a, input, select, textarea, label')) return;
    btn.click();
  });
  dbl(panel.querySelector('.p-head'), wideBtn);
  dbl(controls.querySelector('.ctl-head'), expandBtn);

  // Esc 一次退一級
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const lb = document.getElementById('lb');
    if ((lb && getComputedStyle(lb).display !== 'none') || [...document.querySelectorAll('dialog[open], .p-nav-menu')].some(x => x.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) return;
    let done = false;
    if (isOpen() && isWide() && desk.matches && wideBtn) { wideBtn.click(); done = true; }
    else if (!isOpen() && isLargeDir() && expandBtn) { expandBtn.click(); done = true; }
    if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  // 手機把手：上滑放大一級，下滑縮小一級；點一下在迷你與標準之間切換
  if (grab) {
    let y = null, dragged = false;
    grab.addEventListener('pointerdown', e => { y = e.clientY; dragged = false; try { grab.setPointerCapture(e.pointerId); } catch (err) {} });
    grab.addEventListener('pointerup', e => {
      if (y === null) return;
      const dy = e.clientY - y;
      y = null;
      if (Math.abs(dy) < 30) return;
      dragged = true;
      if (dy < 0) {
        if (has(panel, 'p-mini')) setMini(false);
        else { morphHeight(() => panel.classList.add('p-tall')); say('now_large'); }
      } else if (has(panel, 'p-tall')) { morphHeight(() => panel.classList.remove('p-tall')); say('now_standard'); }
      else if (!has(panel, 'p-mini')) setMini(true);
      else window.MapApp.closePanel();
    });
    grab.addEventListener('pointercancel', () => { y = null; });
    grab.addEventListener('click', () => { if (dragged) { dragged = false; return; } setMini(!has(panel, 'p-mini')); });
  }
})();
