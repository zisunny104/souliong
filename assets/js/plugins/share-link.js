/* 選用插件：分享（見 souliong/docs/EXTENDING.md 第七節）
   只在該地圖 meta.json 的 features.share 為 true 時，view.php 才會載入這個檔案。
   全螢幕分享卡片（含 QR code）＋複製公開網址，網址會帶入目前的篩選範圍
   （投稿者／分類，以及其他插件透過 MapApp.registerScopeParam() 註冊的參數）。 */
(() => {
  const I18N = window.I18N || {};
  const t = (key, vars) => {
    let s = I18N[key] != null ? I18N[key] : key;
    if (vars) for (const k in vars) s = s.replace('{' + k + '}', vars[k]);
    return s;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

  // 圓點 QR：資料格畫成圓點，三個定位角畫成圓角框加圓角實心方塊；其餘規格與一般 QR 相同，仍可掃描。
  // 定位角以外的格子（含對齊圖樣）一律畫成圓點，半徑為半格，相鄰的點剛好相接。
  const roundedQrSvg = (qr, cellSize, margin) => {
    const n = qr.getModuleCount();
    const size = (n + margin * 2) * cellSize;
    const inFinder = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
    const rr = (x, y, w, h, r) => 'M' + (x + r) + ' ' + y + 'h' + (w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' ' + r + 'v' + (h - 2 * r)
      + 'a' + r + ' ' + r + ' 0 0 1 -' + r + ' ' + r + 'h-' + (w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 -' + r + ' -' + r + 'v-' + (h - 2 * r)
      + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' -' + r + 'z';
    const finder = (r, c) => {
      const x = (margin + c) * cellSize, y = (margin + r) * cellSize, u = cellSize;
      // 外框（7 格、外圓角 2 格）挖掉內側 5 格，再放中心 3 格的圓角方塊
      return '<path fill-rule="evenodd" d="' + rr(x, y, 7 * u, 7 * u, 2.2 * u) + rr(x + u, y + u, 5 * u, 5 * u, 1.3 * u) + '"/>'
        + '<path d="' + rr(x + 2 * u, y + 2 * u, 3 * u, 3 * u, 0.9 * u) + '"/>';
    };
    let body = finder(0, 0) + finder(0, n - 7) + finder(n - 7, 0);
    const rad = cellSize * 0.5;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (inFinder(r, c) || !qr.isDark(r, c)) continue;
        body += '<circle cx="' + ((margin + c + 0.5) * cellSize) + '" cy="' + ((margin + r + 0.5) * cellSize) + '" r="' + rad + '"/>';
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" role="img">'
      + '<rect width="' + size + '" height="' + size + '" fill="#fff"/><g fill="#000">' + body + '</g></svg>';
  };

  class ShareLinkPlugin extends MapApp.Plugin {
    constructor() { super('share'); }

    mount() {
      this.returnFocus = null;
      this.injectStyle();
      this.injectDialog();
      this.injectButton();
      this.mapApp.onHook('closeAll', () => this.close());
      // 快速鍵 s：與核心鍵盤處理分開自己監聽，嵌入模式或表單輸入中不觸發
      document.addEventListener('keydown', e => {
        const tag = (e.target && e.target.tagName) || '';
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key.toLowerCase() === 's' && !this.mapApp.isEmbedMode()) this.open();
      });
      if (!this.mapApp.isEmbedMode()) this.mapApp.registerShortcut({ key: 'S', label: t('shortcut_share') });
    }

    // 比照 embed-code.js：只補「分享卡片獨有」的樣式，遮罩／卡片本體／關閉鈕／按鈕
    // 都直接沿用核心 .dialog／.dialog-box／.icon-btn／.btn，才能一併吃到主題包材質換色
    injectStyle() {
      const style = document.createElement('style');
      style.textContent = `
        .share-box { text-align: center }
        .share-close { position: absolute; top: 10px; right: 10px }
        .share-qr { width: 180px; height: 180px; margin: 8px auto 14px; background: #fff; border-radius: var(--r-md); padding: 12px; box-sizing: border-box; overflow: hidden }
        .share-qr svg { width: 100%; height: 100%; display: block }
        .share-title { font-size: 1.0625rem; font-weight: 800; margin-bottom: 2px; color: var(--fg) }
        .share-url { font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all }
      `;
      document.head.appendChild(style);
    }

    injectDialog() {
      const scr = document.createElement('div');
      scr.id = 'shareScreen';
      scr.className = 'dialog';
      scr.innerHTML = `
        <div class="dialog-box share-box">
          <button class="icon-btn share-close" aria-label="${esc(t('close'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
          <div class="share-qr" id="shareQr" aria-hidden="true"></div>
          <div class="share-title" id="shareTitle"></div>
          <div class="hint" id="shareSub"></div>
          <div class="hint share-url" id="shareUrl"></div>
          <div class="dialog-actions" style="justify-content:center">
            <button class="btn primary" id="shareCopyBtn" title="${esc(t('copy_link'))}" aria-label="${esc(t('copy_link'))}"><i class="fa-solid fa-link" aria-hidden="true"></i></button>
            <span id="shareCopyMsg" class="hint"></span>
          </div>
        </div>
      `;
      document.body.appendChild(scr);

      scr.querySelector('.share-close').onclick = () => this.close();
      scr.querySelector('#shareCopyBtn').onclick = () => this.copyLink();
    }

    injectButton() {
      const btn = document.createElement('button');
      btn.id = 'shareBtn';
      btn.className = 'icon-btn is-hidden-in-embed';
      btn.title = t('share_map');
      btn.setAttribute('aria-label', t('share_map'));
      btn.innerHTML = '<i class="fa-solid fa-share-nodes" aria-hidden="true"></i>';
      btn.onclick = () => this.open();
      // 掛在首頁鈕後面，但那顆是可關閉的模組（homeLink）；它不在時往後找下一個固定版位，
      // 免得少了一顆鈕就讓分享鈕整個不見。依序退到嵌入鈕（embed，也可能被關掉）與主題鈕之前，
      // 這樣不論首頁鈕在不在，分享鈕跟嵌入鈕的先後順序都一樣。
      const homeBtn = document.getElementById('homeBtn');
      const anchor = document.getElementById('embedBtn') || document.getElementById('themeBtn');
      if (homeBtn) homeBtn.insertAdjacentElement('afterend', btn);
      else if (anchor) anchor.insertAdjacentElement('beforebegin', btn);
    }

    // 公開地圖網址（不含 embed/code；帶目前篩選狀態，讓分享連結只給對方看你指定的投稿者或主題）
    publicUrl() {
      const App = this.mapApp;
      const qs = App.currentScopeParams();
      return location.origin + window.APP.base + App.getProjectId() + (qs ? '?' + qs : '');
    }

    open() {
      this.mapApp.trackFeature('share');
      const url = this.publicUrl();
      const meta = window.APP.meta || {};
      document.getElementById('shareTitle').textContent = meta.title || t('app_title');
      document.getElementById('shareSub').textContent = meta.subtitle || t('app_tagline');
      document.getElementById('shareUrl').textContent = url;
      const box = document.getElementById('shareQr'); box.innerHTML = '';
      try { const qr = qrcode(0, 'M'); qr.addData(url); qr.make(); box.innerHTML = roundedQrSvg(qr, 5, 2); }
      catch (e) { box.textContent = t('qr_generate_failed'); }
      this.returnFocus = document.activeElement;
      const scr = document.getElementById('shareScreen');
      scr.classList.add('open');
      const closeBtn = scr.querySelector('.share-close'); if (closeBtn) closeBtn.focus();
    }

    close() {
      const scr = document.getElementById('shareScreen');
      if (!scr) return;
      const restore = (this.returnFocus && document.body.contains(this.returnFocus)) ? this.returnFocus : document.getElementById('shareBtn');
      if (restore && typeof restore.focus === 'function') restore.focus();
      scr.classList.remove('open');
      this.returnFocus = null;
    }

    async copyLink() {
      try { await navigator.clipboard.writeText(this.publicUrl()); } catch (e) { }
      const m = document.getElementById('shareCopyMsg');
      if (m) { m.innerHTML = '<i class="fa-solid fa-check"></i> ' + esc(t('copied')); setTimeout(() => m.textContent = '', 2000); }
    }
  }

  new ShareLinkPlugin().init(window.MapApp);
})();
