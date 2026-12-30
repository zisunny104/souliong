// 原始碼欄位的「編輯／對照／預覽」分頁：<textarea data-preview="md|html"> 會自動套用，之後才插進畫面的也算。
// md 由伺服器的 api=preview 算繪（跟實際顯示同一套）；html 由所在表單的 preview_exhibit 過濾。
(() => {
  const me = document.currentScript;
  const names = JSON.parse(me.dataset.labels);
  const style = document.createElement('style');
  style.textContent = `
    .sp { display: block; flex: 1 1 100%; width: 100%; min-width: 0; grid-column: 1 / -1; container-type: inline-size }
    .sp-bar { display: inline-flex; width: max-content; border: 1px solid var(--line, #ccc); border-radius: 8px; overflow: hidden; margin: 4px 0 }
    .sp-bar button { border: 0; background: transparent; color: inherit; font: inherit; font-size: .8125rem; width: auto; min-height: 32px; margin: 0; padding: 4px 12px; cursor: pointer }
    .sp-bar button[aria-pressed="true"] { background: var(--fg, #222); color: var(--card, #fff) }
    .sp-body { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) }
    .sp-body > textarea { width: 100%; box-sizing: border-box; margin: 0 }
    .sp-out { border: 1px solid var(--line, #ccc); border-radius: 8px; padding: 6px 10px; min-height: 3em; max-height: 45vh; overflow: auto; text-align: left; font-size: .875rem; overflow-wrap: anywhere }
    .sp-out > :first-child { margin-top: 0 } .sp-out > :last-child { margin-bottom: 0 }
    .sp-out img { max-width: 100%; height: auto }
    .sp-body > [hidden] { display: none }
    @container (min-width: 520px) { .sp-body.is-compare { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) } }`;
  document.head.appendChild(style);

  async function render(ta) {
    const fd = new FormData();
    let url = me.dataset.endpoint;
    if (ta.dataset.preview === 'html') {
      const form = ta.form;
      ['csrf', 'project'].forEach(k => fd.append(k, form.elements[k].value));
      fd.append('action', 'preview_exhibit');
      fd.append(ta.name, ta.value);
      url = location.href;
    } else {
      fd.append('md', ta.value);
    }
    const res = await fetch(url, { method: 'POST', body: fd }).catch(() => null);
    const json = res && res.ok ? await res.json().catch(() => null) : null;
    return json ? json.html : null;
  }

  function enhance(ta) {
    if (ta.dataset.spReady) return;
    ta.dataset.spReady = '1';
    const wrap = document.createElement('div'), bar = document.createElement('div'), body = document.createElement('div'), out = document.createElement('div');
    wrap.className = 'sp'; bar.className = 'sp-bar'; body.className = 'sp-body'; out.className = 'sp-out';
    out.setAttribute('role', 'region'); out.setAttribute('aria-label', names.preview); out.tabIndex = 0;
    let mode = 'edit', timer = null, seq = 0;
    const refresh = async () => {
      const mine = ++seq, html = await render(ta);
      if (mine !== seq) return;
      if (html === null) out.textContent = names.failed; else out.innerHTML = html;
    };
    const show = next => {
      mode = next;
      ta.hidden = mode === 'preview';
      out.hidden = mode === 'edit';
      body.classList.toggle('is-compare', mode === 'compare');
      bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
      if (mode !== 'edit') refresh();
    };
    ['edit', 'compare', 'preview'].forEach(m => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.mode = m; b.textContent = names[m]; b.onclick = () => show(m);
      bar.appendChild(b);
    });
    ta.before(wrap);
    wrap.append(bar, body);
    body.append(ta, out);
    ta.addEventListener('input', () => { if (mode === 'compare') { clearTimeout(timer); timer = setTimeout(refresh, 600); } });
    show('edit');
  }

  const scan = root => root.querySelectorAll?.('textarea[data-preview]').forEach(enhance);
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && scan(n.parentNode || n))))
    .observe(document.documentElement, { childList: true, subtree: true });
  scan(document);
})();
