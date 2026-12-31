/* 通用地圖檢視器 —— 由 ?p=<project> 載入 projects/<project>/meta.json 與點位資料。
   後端：api/list.php、api/upload.php（純 PHP，append-only）。
   地圖繪製透過 assets/js/engine/ 底下的 MapEngine 抽象層（見 map-engine.js）：這個檔案跟所有
   plugin 一律只呼叫 engine.* / MapApp.getEngine().*，不直接認得 MapLibre 的 API。 */
window.MapApp = (() => {
  const APP = window.APP || { base: './', project: '' };
  const I18N = window.I18N || {};
  // 翻譯輔助：key 缺就直接顯示 key 本身（不會整段消失，方便發現漏翻）
  const t = (key, vars) => {
    let s = I18N[key] != null ? I18N[key] : key;
    if (vars) for (const k in vars) s = s.replace('{' + k + '}', vars[k]);
    return s;
  };
  const params = new URLSearchParams(location.search);
  const PROJECT = (APP.project || params.get('p') || '').replace(/[^a-z0-9_-]/gi, '');
  const EMBED = !!(APP.embed) || params.get('embed') === '1';
  // 嵌入參數（僅 embed=1 有效）。bare＝純地圖，控制由 assets/js/embed-bridge.js 負責，核心只讀這份旗標。
  const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
  const BARE = EMBED && params.get('ui') === 'bare';
  const MOBILE_MQ = '(max-width:640px)';   // 與 assets/css/spot-panel.css 的手機斷點一致
  const SUBMIT = EMBED && params.get('ui') === 'submit';   // 嵌入投稿對話框，嵌入中唯一可投稿的模式
  const EMBED_UI = EMBED ? {
    bare: BARE,
    interactive: BARE && params.get('interactive') === '1',
    bg: pick(params.get('bg'), ['transparent', 'theme'], 'theme'),
    theme: pick(params.get('theme'), ['light', 'dark', 'auto'], ''),
    view: pick(params.get('view'), ['meta', 'fit', 'none'], BARE ? 'meta' : 'fit'),
    layer: /^[\w-]{1,64}$/.test(params.get('layer') || '') ? params.get('layer') : '',   // 須是專案已啟用的底圖，否則忽略
    labels: params.get('labels') !== '0',
    spots: params.get('spots') !== '0',
    contributions: params.get('contributions') !== '0',
  } : null;
  const initialViewMode = () => EMBED_UI ? EMBED_UI.view : (META.initialView === 'fit' ? 'fit' : 'meta');
  let showSpots = !EMBED_UI || EMBED_UI.spots;
  let showContributions = !EMBED_UI || EMBED_UI.contributions;
  function setDisplay(display) {
    if (typeof display.spots === 'boolean') showSpots = display.spots;
    if (typeof display.contributions === 'boolean') showContributions = display.contributions;
    if (engine) { renderSpots(); renderContribLayer(); emitHook('stateChange'); }
    return { spots: showSpots, contributions: showContributions };
  }
  // 瀏覽器儲存可能被封鎖或丟例外（第三方 iframe、無痕）：一律走這兩個函式
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const apiUrl = (action) => APP.base + '?api=' + action;
  // 後台網址由伺服器端的 Route::manager() 算好塞進 APP.manager；前端不自己拼路徑，
  // 後台網址形狀要改時只動 api/routes.php 一個檔案。
  const MANAGER_URL = APP.manager || '';
  // 權限查詢單一入口：APP.perms 是 view.php 依當下身分算好的「此專案此身分具備的權限鍵」陣列
  const can = (key) => Array.isArray(APP.perms) && APP.perms.includes(key);
  APP.can = can;
  const catOrder = ['green', 'pink', 'blue'];

  // 這張地圖的投稿設定（由 view.php 依 souliong_contrib_cfg() 算好塞進 APP.contrib）。
  // 舊部署或獨立部署可能沒有這個欄位，退回「只有照片、不能建點」。
  const CONTRIB_CFG = Object.assign({ kinds: ['photo'], tabs: ['media'], default: 'media', newSpot: 'off' }, APP.contrib || {});

  // 投稿型別在**呈現端**的中繼資料。刻意跟 api/features.php 的註冊表分開：那份管的是
  // 「怎麼收檔案」（受 upload 模組控制、關掉就整套不存在），這份管的是「怎麼顯示」——
  // 唯讀地圖沒有投稿外掛，照樣要畫得出別人投的影片與音訊，所以必須留在核心。
  //   icon    卡片牆與地圖標記用的 Font Awesome 圖示
  //   layer   是否畫進地圖的投稿圖層
  //   box     卡片牆的預覽區長相：image｜video｜audio｜text
  const KINDS = {
    photo: { icon: 'fa-image',            layer: true,  box: 'image' },
    video: { icon: 'fa-film',             layer: true,  box: 'video' },
    audio: { icon: 'fa-microphone-lines', layer: true,  box: 'audio' },
    // 文字投稿不進地圖圖層：它沒有自己的座標（見 contrib/kind-text.js 的 needsLocation()），
    // 只會出現在所屬點位的投稿牆上。
    text:  { icon: 'fa-align-left',       layer: false, box: 'text'  },
  };
  // 沒有 kind 的舊紀錄一律當照片
  const kindOf = (e) => (e && KINDS[e.kind] ? e.kind : 'photo');
  const kindDef = (e) => KINDS[kindOf(e)];

  // 主題：system / light / dark（手動可覆蓋系統偏好）
  const systemDark = () => !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isDark = () => { const t = document.documentElement.dataset.theme; return t === 'dark' ? true : t === 'light' ? false : systemDark(); };

  /* ---------- 地圖圖層（伺服器端見 api/layers.php）----------
     由 view.php 依 meta.json 的 layers（沒寫就用 config 的 default_layers）解析好塞進 APP.layers，
     由下往上排序。相對路徑在 PHP 端就被改寫成絕對網址，所以這裡完全不必分辨圖磚是外部服務
     還是本站 layer 端點輸出的，也不必分辨圖層是全站的還是這張地圖專屬的。
     實際的圖層系統（MapLayer/RasterLayer/ImageLayer/LayerStack）現在活在 assets/js/engine/
     底下每個引擎自己的檔案裡；這裡只負責「該用哪份 manifest」，跟哪個引擎去畫完全無關。 */
  // APP.layers 缺席時的保命底圖定義在 MapEngine.FALLBACK_LAYER（assets/js/engine/map-engine.js）：
  // 每個引擎自己的圖層系統做第二層防禦時也要用同一份，所以放在兩邊都讀得到的地方，不是各自重複一份。
  const layerManifests = () => {
    const all = (APP.layers && APP.layers.length) ? APP.layers : [MapEngine.FALLBACK_LAYER];
    // 嵌入 ?layer=<id>：只留指定的那張底圖（其餘底圖丟掉，非底圖的疊圖照舊）；id 不在專案已啟用清單內就忽略
    const want = EMBED_UI && EMBED_UI.layer && all.find(m => m.id === EMBED_UI.layer && (m.pane || 'art') === 'base');
    return want ? all.filter(m => m === want || (m.pane || 'art') !== 'base') : all;
  };

  // 嵌入帶 ?theme= 時以它為準；bare 不讀取本機偏好
  const embedTheme = EMBED_UI ? EMBED_UI.theme : '';
  let themeMode = embedTheme ? (embedTheme === 'auto' ? 'system' : embedTheme) : (BARE ? 'system' : (lsGet('theme') || 'system'));
  if (themeMode !== 'system') document.documentElement.dataset.theme = themeMode;
  else if (BARE || embedTheme) delete document.documentElement.dataset.theme;

  // 未填暱稱時給一個可愛的隨機匿名名（存在本機，重新整理不會換；長按身分可換新的）
  const ANON_NOUNS = t('anon_nouns').split(',');
  function newAnonName() { return t('anon_prefix') + ANON_NOUNS[Math.floor(Math.random() * ANON_NOUNS.length)]; }
  let SESSION_ANON = newAnonName();
  try { SESSION_ANON = localStorage.getItem('anonName') || SESSION_ANON; localStorage.setItem('anonName', SESSION_ANON); } catch (e) {}
  function rerollAnon() {
    SESSION_ANON = newAnonName();
    try { localStorage.setItem('anonName', SESSION_ANON); localStorage.removeItem('myName'); } catch (e) {}
    const myName = document.getElementById('myName'); if (myName) myName.value = '';
    emitHook('identityChanged');
    emitHook('identityReroll');
    toast(t('toast_new_anon_name', { name: SESSION_ANON }));
  }
  function displayName() {
    const n = (document.getElementById('myName').value || '').trim();
    return n || SESSION_ANON;
  }

  // 擁有者標記（此裝置）：用於「只刪自己的」。90 天後自動更換（過期即無法再刪舊內容）。
  function ownerToken() { return SLContribClient.ownerToken(); }

  let myOwnerHash = '';
  async function computeMyHash() {
    try {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ownerToken()));
      myOwnerHash = [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { myOwnerHash = ''; }
  }

  // 投稿者身分（可選，設 PIN 才有；匿名投稿者無此身分）：token 存於此裝置，跨裝置管理自己的投稿要靠它。
  function contribInfo() { try { return JSON.parse(localStorage.getItem('contrib_' + PROJECT) || 'null') || null; } catch (e) { return null; } }
  function contribToken() { const c = contribInfo(); return (c && c.token) ? c.token : ''; }
  function setContribInfo(info) { try { localStorage.setItem('contrib_' + PROJECT, JSON.stringify(info)); } catch (e) {} }
  let myContribId = '';
  async function computeContribId() {
    const ct = contribToken();
    if (!ct) { myContribId = ''; return; }
    try {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cid|' + ct));
      myContribId = [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 12);
    } catch (e) { myContribId = ''; }
  }
  const isMine = (e) => !!((myOwnerHash && e.owner_hash && e.owner_hash === myOwnerHash) || (myContribId && e.contrib_id && e.contrib_id === myContribId));
  // 編輯他人投稿（edit_others）與投稿軸（canPost）互不相干：自己的投稿要能投稿才能改，改別人的只看權限
  const canEditEntry = (e) => !EMBED && ((canPost() && isMine(e)) || can('edit_others'));

  // 上傳大小預檢（上限由 APP.upload 提供，位元組，null＝不限）。entries：[{ blob, kind }]，kind 為空的只計入單次總量
  // （例如縮圖）。超過就丟出帶 .code='too_large' 的 Error，訊息已含實際大小與上限，呼叫端照一般錯誤顯示即可。
  const mbText = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
  function checkUploadSize(entries) {
    const lim = APP.upload;
    if (!lim) return;
    const fail = (msg) => { const e = new Error(msg); e.code = 'too_large'; return e; };
    let total = 0;
    for (const { blob, kind } of entries) {
      const size = blob && blob.size ? blob.size : 0;
      total += size;
      const max = kind && lim.kinds ? lim.kinds[kind] : null;
      if (max && size > max) throw fail(t('upload_file_too_large', { kind: t('upload_kind_' + kind), size: mbText(size), max: mbText(max) }));
    }
    if (lim.total && total > lim.total) throw fail(t('upload_total_too_large', { size: mbText(total), max: mbText(lim.total) }));
  }
  // 回應非 2xx 時組成 Error：413 沿用後端訊息（沒有 JSON 本文時用通用說明）
  function uploadError(res, j) {
    const msg = j.error || (res.status === 413 ? t('upload_too_large_generic') : 'HTTP ' + res.status);
    const err = new Error(msg + (j.detail ? '：' + j.detail : ''));
    err.status = res.status;
    if (res.status === 413) { err.code = 'too_large'; err.maxBytes = j.max_bytes || null; }
    return err;
  }

  // 新增一筆投稿（照片、文字、音訊等共用）：project/owner/code/ctoken 這些通用欄位統一在這裡補上，呼叫端只要給業務欄位（kind/name/comment/photo…）。
  // 欄位值傳 [blob, filename] 陣列可指定 Blob 的檔名（否則瀏覽器預設存成 "blob"）。
  // opts.maxRetry 搭配 opts.onRetry(waitSeconds, attempt, maxAttempt) 可在遇到伺服器限流（429）時自動倒數重試，不傳 opts 就只送一次。
  async function submitContribution(fields, opts) {
    opts = opts || {};
    const maxRetry = opts.maxRetry || 0;
    checkUploadSize(Object.keys(fields).filter(k => fields[k] instanceof Blob || Array.isArray(fields[k])).map(k => {
      const v = fields[k];
      return { blob: Array.isArray(v) ? v[0] : v, kind: k === 'thumb' ? null : fields.kind };
    }));
    for (let attempt = 0; attempt <= maxRetry; attempt++) {
      const common = { project: PROJECT, owner: ownerToken(), code: storedCode() };
      if (APP.csrf) common.csrf = APP.csrf;
      const ct = contribToken(); if (ct) common.ctoken = ct;
      const res = await SLContribClient.request(apiUrl('upload'), fields, common);
      if (res.status === 429 && attempt < maxRetry) {
        const wait = parseInt(res.headers.get('Retry-After') || '10', 10) || 10;
        if (opts.onRetry) await opts.onRetry(wait, attempt + 1, maxRetry);
        continue;
      }
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.error) throw uploadError(res, j);
      CONTRIB.push(j.item);
      return j.item;
    }
    const err = new Error(t('failed_rate_limited_retry_manually')); err.rateLimited = true; throw err;
  }

  // 建立新點位：身分欄位比照 submitContribution 統一在這裡補齊，但打的是 api/newspot.php——
  // 建點的權限是每張地圖自己設定的（meta.json 的 contrib.newSpot），由那支端點把關，
  // 所以有 csrf 的身分（admin 分支）要一併帶上（見 api/newspot.php）。
  async function submitNewSpot(fields) {
    const fd = new FormData();
    fd.append('project', PROJECT);
    fd.append('owner', ownerToken());
    fd.append('code', storedCode());
    const ct = contribToken(); if (ct) fd.append('ctoken', ct);
    if (APP.csrf) fd.append('csrf', APP.csrf);
    for (const k in fields) {
      const v = fields[k];
      if (v === undefined || v === null) continue;
      fd.append(k, v);
    }
    const res = await fetch(apiUrl('newspot'), { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({ error: 'HTTP ' + res.status }));
    if (!res.ok || j.error) throw new Error((j.error || ('HTTP ' + res.status)) + (j.detail ? '：' + j.detail : ''));
    CONTRIB.push(j.item);
    return j.item;
  }

  // 站內確認對話框，取代原生 confirm()：樣式與其他對話框一致，按鈕寫清楚各自會做什麼
  // （原生只有「確定／取消」，「取消」其實會捨棄草稿，很容易誤按）。回傳 Promise<boolean>；
  // Esc 與點背景視為取消；開啟時焦點在 safeFocus 指定的那顆（會丟資料的動作預設落在安全的一邊）。
  let cfmUid = 0;
  function confirmDialog(message, okLabel, cancelLabel, opts) {
    return new Promise(resolve => {
      const prev = document.activeElement;
      const id = 'dialog-confirm-' + (++cfmUid);
      const dlg = document.createElement('div');
      dlg.className = 'dialog open';
      dlg.setAttribute('role', 'alertdialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', id);
      dlg.innerHTML = '<div class="dialog-box"><p class="dialog-confirm-msg" id="' + id + '">' + esc(message) + '</p>' +
        '<div class="dialog-confirm-actions"><button type="button" class="btn dialog-confirm-cancel">' + esc(cancelLabel) + '</button>' +
        '<button type="button" class="btn primary dialog-confirm-ok">' + esc(okLabel) + '</button></div></div>';
      const ok = dlg.querySelector('.dialog-confirm-ok'), cancel = dlg.querySelector('.dialog-confirm-cancel');
      const done = (value) => {
        dlg.removeEventListener('keydown', onKey);
        dlg.remove();
        if (prev && prev.isConnected) try { prev.focus({ preventScroll: true }); } catch (e) {}
        resolve(value);
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') { ev.preventDefault(); done(false); return; }
        if (ev.key !== 'Tab') return;
        // 兩顆按鈕之間循環，不讓焦點跑到背後的頁面
        ev.preventDefault();
        (document.activeElement === ok ? cancel : ok).focus();
      };
      ok.onclick = () => done(true);
      cancel.onclick = () => done(false);
      dlg.addEventListener('click', (ev) => { if (ev.target === dlg) done(false); });
      dlg.addEventListener('keydown', onKey);
      document.body.appendChild(dlg);
      ((opts && opts.safeFocus) ? cancel : ok).focus();
    });
  }

  async function deleteEntry(id) {
    if (!await confirmDialog(t('confirm_delete'), t('delete'), t('cancel'), { safeFocus: true })) return;
    try {
      const fd = new FormData();
      fd.append('project', PROJECT); fd.append('id', id); fd.append('owner', ownerToken());
      const ct = contribToken(); if (ct) fd.append('ctoken', ct);
      const res = await fetch(apiUrl('delete'), { method: 'POST', body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.error) { notifyError(t('delete_failed', { reason: j.error || ('HTTP ' + res.status) })); return; }
      CONTRIB = CONTRIB.filter(e => String(e.id) !== String(id));
      refreshAll();
    } catch (e) { notifyError(t('delete_failed', { reason: e.message })); }
  }

  // 匿名統計（只累加計數，不送個資）
  function statSend(type, id, extra) {
    try {
      const fd = new FormData();
      fd.append('project', PROJECT); fd.append('type', type);
      if (id != null) fd.append('id', id);
      if (extra) for (const k in extra) fd.append(k, extra[k]);
      if (navigator.sendBeacon) navigator.sendBeacon(apiUrl('stat'), fd);
      else fetch(apiUrl('stat'), { method: 'POST', body: fd, keepalive: true });
    } catch (e) {}
  }
  const feature = (name) => statSend('feature', name);
  function statVisit() {
    const now = new Date();
    statSend('view', null, { h: now.getHours(), d: now.getDay() });
    try {
      if (!sessionStorage.getItem('sVisited')) {
        sessionStorage.setItem('sVisited', '1');
        statSend('session');
        statSend('device', /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'mobile' : 'desktop');
      }
    } catch (e) {}
  }

  // 上傳權限：免碼開放或有效投稿碼皆可投稿。APP.gated＝這張地圖現在有還有效的碼（見 api/security.php contrib_open）；
  // 一組都沒有＝目前未開放投稿，解鎖鈕也不出現。具 bypass_code 權限者免碼視為已解鎖。EMBED 一律不可上傳。
  let codeStillValid = true;
  function storedCode() { try { return localStorage.getItem('uploadCode_' + PROJECT) || ''; } catch (e) { return ''; } }
  function isUnlocked() { return can('bypass_code') || !!(APP.contributionAccess && APP.contributionAccess.open) || (!!APP.gated && !!storedCode() && codeStillValid); }
  function canPost() { return (!EMBED || SUBMIT) && MOD('upload') && isUnlocked(); }
  // 建立點位跟投稿是兩條軸：有編輯點位權限一律可以，訪客要專案開放才比照投稿條件；唯讀地圖（關閉上傳）一律不能建立
  function canCreateSpot() {
    if (EMBED || !MOD('upload')) return false;
    return can('edit_spots') || (CONTRIB_CFG.newSpot === 'contributor' && canPost());
  }
  function applyPostState() {
    document.body.classList.toggle('noupload', !canPost());
    document.body.classList.toggle('nocreate', !canCreateSpot());
    const fab = document.getElementById('unlockFab');
    if (fab) fab.style.display = (APP.gated && !isUnlocked() && !EMBED) ? '' : 'none';
    emitHook('identityChanged');
    if (current) renderEntries();   // 讓「編輯說明」鈕跟著出現/消失
  }
  let accessBoundaryTimer = null;
  async function refreshContributionAccess() {
    if (!MOD('upload') || document.hidden) return;
    try {
      const fd = new FormData(); fd.set('project', PROJECT); fd.set('code', storedCode()); fd.set('owner', ownerToken());
      const ct = contribToken(); if (ct) fd.set('ctoken', ct);
      const response = await fetch(apiUrl('contribstatus'), { method: 'POST', body: fd, cache: 'no-store' });
      if (!response.ok) throw Error('status');
      const status = await response.json();
      clearTimeout(accessBoundaryTimer);
      if (status.next_change_at) accessBoundaryTimer = setTimeout(refreshContributionAccess, Math.max(100, Math.min(Date.parse(status.next_change_at) - Date.parse(status.serverTime) + 100, 2147483647)));
      APP.contributionAccess = status; APP.gated = status.codesAvailable; codeStillValid = status.codeValid === true;
      applyPostState();
    } catch (e) {
      APP.contributionAccess = { open: false }; APP.gated = false; codeStillValid = false; applyPostState();
    }
  }
  setTimeout(refreshContributionAccess, 0);
  setInterval(refreshContributionAccess, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshContributionAccess(); });
  // 管理者「檢視模式」：把整組身分（actor／perms／csrf／isManager）蓋成訪客，能力判斷一律走 can()
  // 與 APP.csrf，所以一次蓋掉全部一起生效；真實值另存一份快照，切回時還原。
  // 不做持久化，重新整理頁面就回到真實身分。
  const REAL_IDENTITY = {
    actor: APP.actor, perms: Array.isArray(APP.perms) ? APP.perms.slice() : [],
    csrf: APP.csrf || null, isManager: !!APP.isManager,
  };
  let PREVIEW_MODE = false;
  const canPreview = () => REAL_IDENTITY.actor != null && REAL_IDENTITY.actor !== 'anon';
  function setPreviewMode(on) {
    if (!canPreview() || on === PREVIEW_MODE) return;
    PREVIEW_MODE = on;
    APP.actor = on ? 'anon' : REAL_IDENTITY.actor;
    APP.perms = on ? [] : REAL_IDENTITY.perms.slice();
    APP.csrf = on ? null : REAL_IDENTITY.csrf;
    APP.isManager = on ? false : REAL_IDENTITY.isManager;
    applyPostState();
    refreshAll();
    if (current) openPanel(current);
  }
  // 右上身分指示鈕的點擊行為（觸發上傳捷徑或解鎖流程）：留在核心是因為要用到 MOD/canPost 等私有狀態；
  // 指示鈕本身的渲染／長按換名／解鎖對話框裡的建立身分欄位都在 assets/js/plugins/contributor-identity.js。
  function identityChipClick() { if (!MOD('upload')) return; if (canPost()) { emitHook('identityUploadShortcut'); } else if (APP.gated) { openUnlock(); } }
  async function doUnlock(code, cpin, cname) {
    code = (code || '').trim();
    if (!code) return { ok: false, msg: t('enter_code') };
    try {
      const fd = new FormData(); fd.append('project', PROJECT); fd.append('code', code);
      if (cpin) { fd.append('cpin', cpin); if (cname) fd.append('cname', cname); }
      const res = await fetch(apiUrl('unlock'), { method: 'POST', body: fd });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) {
        codeStillValid = true;
        try { localStorage.setItem('uploadCode_' + PROJECT, code); } catch (e) {}
        if (j.contrib) { setContribInfo(j.contrib); await computeContribId(); }
        applyPostState(); return { ok: true };
      }
      return { ok: false, msg: j.error || t('code_incorrect') };
    } catch (e) { return { ok: false, msg: t('connection_failed') }; }
  }
  // 錯誤提示：取代原生 alert()（不擋住頁面、樣式一致、讀屏會唸出來）。文字越長停留越久，點一下就收起；
  // 同時只留一則，後來的蓋掉前一則，避免連續失敗時疊成一排。
  function notifyError(message) {
    document.querySelectorAll('.toast-error').forEach(el => el.remove());
    const el = document.createElement('div');
    el.className = 'toast toast-error';
    el.setAttribute('role', 'alert');
    el.innerHTML = '<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ' + esc(String(message));
    document.body.appendChild(el);
    const ms = Math.min(9000, 4000 + String(message).length * 60);
    const fade = setTimeout(() => { el.style.opacity = '0'; }, ms);
    const gone = setTimeout(() => el.remove(), ms + 500);
    el.onclick = () => { clearTimeout(fade); clearTimeout(gone); el.remove(); };
  }
  function toast(html) { const t = document.createElement('div'); t.className = 'toast egg'; t.innerHTML = html; document.body.appendChild(t); setTimeout(() => { t.style.opacity = '0'; }, 2200); setTimeout(() => t.remove(), 2800); }

  // 封面快照：管理者檢視時機會性擷圖更新（伺服器端仍會依最小間距與 custom 模式把關，這裡的
  // 檢查只是避免每次開頁都白白擷圖編碼）。force＝後台「強制刷新」按鈕開的分頁（見 ?snapcover=force），
  // 略過間距檢查並在完成後跳提示，方便管理者確認新圖真的存進去了。
  // 封面統一用淺色主題擷圖：管理者當下若開著深色主題，擷圖前先暫時切回淺色、擷完再切回去，
  // 避免同一批專案的封面卡片因為各管理者擷圖當下開的主題不同而深淺不一。
  function trySnapshotCover(force) {
    if (!can('edit_meta') || !engine || !engine.supportsSnapshot) return;
    const cov = (APP.meta && APP.meta.cover) || null;
    if (!force) {
      if (cov && cov.mode === 'custom') return;
      if (cov && cov.updatedAt && (Date.now() - Date.parse(cov.updatedAt)) < (APP.coverMinInterval || 3600) * 1000) return;
    }
    const needLightSwap = isDark() && engine.hasDarkStyle;
    // 封面不含地名：擷圖前隱藏底圖文字標籤（點位圓點是另外疊繪的，不受影響）。
    // 還原順序與淺色切換相反：先還原標籤，再切回深色；任何失敗路徑都經由 finish() 走同一段還原。
    let restoreLabels = null, done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { if (restoreLabels) restoreLabels(); } catch (e) {}
      if (needLightSwap) engine.applyTheme(true);   // 切回管理者原本開著的深色主題，不留痕跡
    };
    // 標籤隱藏後要等地圖重畫完才擷（否則擷到還有標籤的舊畫面）；idle 遲遲不來就用逾時保底
    const grab = () => {
      if (done) return;
      let dataUrl = null;
      try { dataUrl = engine.getCanvasDataURL('image/jpeg', 0.85); } finally { finish(); }
      upload(dataUrl);
    };
    const capture = () => {
      try { restoreLabels = engine.hideBaseLabels(); } catch (e) { restoreLabels = null; }
      if (!restoreLabels) { grab(); return; }
      const map = engine.getRawMap();
      map.once('idle', grab);
      setTimeout(grab, 4000);
      map.triggerRepaint();
    };
    const upload = dataUrl => {
      if (!dataUrl) return;
      const fd = new FormData();
      fd.append('project', APP.project);
      fd.append('action', 'auto');
      if (force) fd.append('force', '1');
      fd.append('image', dataUrl);
      if (APP.csrf) fd.append('csrf', APP.csrf);
      fetch(APP.coverUrl, { method: 'POST', body: fd }).then(r => r.json()).then(d => {
        if (d && d.ok) {
          APP.meta = APP.meta || {};
          APP.meta.cover = d.cover || null;
          if (force) toast('<i class="fa-solid fa-check"></i> ' + esc(t('cover_refresh_done')));
        } else if (force) {
          toast('<i class="fa-solid fa-triangle-exclamation"></i> ' + esc(t('cover_refresh_failed')));
        }
      }).catch(() => { if (force) toast('<i class="fa-solid fa-triangle-exclamation"></i> ' + esc(t('cover_refresh_failed'))); });
    };
    if (needLightSwap) {
      engine.applyTheme(false);
      engine.getRawMap().once('idle', capture);   // 等新樣式的圖磚真的畫完，不然擷到切換中的半載入畫面
    } else {
      capture();
    }
  }

  // 管理 PIN 連結兌換：秘密只透過網址 fragment（#redeem=...&rmode=grant）傳遞，不落地在 query string／伺服器紀錄。
  // 讀出後立刻用 history.replaceState 清掉，避免重新整理或分享網址時重複兌換／外流。
  // rmode=admin 是舊連結用過的值，已分享出去的連結仍要能兌換，所以與 grant 並認。
  let pendingRedeem = null; // {project, token}，等待使用者在 #adminRedeemDialog 自己輸入 PIN／暱稱後才送出
  async function handleRedeemFragment() {
    if (EMBED || !MOD('delegation')) return;
    const raw = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
    if (!/(^|&)redeem=/.test(raw)) return;
    const hp = new URLSearchParams(raw);
    const token = hp.get('redeem');
    const rmode = hp.get('rmode');
    hp.delete('redeem'); hp.delete('rmode');
    const rest = hp.toString();
    try { history.replaceState(null, '', location.pathname + location.search + (rest ? '#' + rest : '')); } catch (e) {}
    if (!token || (rmode !== 'admin' && rmode !== 'grant')) return;
    pendingRedeem = { project: PROJECT, token };
    openAdminRedeem();
  }

  // 管理 PIN 邀請兌換彈窗：PIN／暱稱由收到連結的人自己輸入，不做自動登入
  function openAdminRedeem() {
    const msg = document.getElementById('adminRedeemMsg'); if (msg) { msg.textContent = ''; msg.style.color = ''; }
    const pinEl = document.getElementById('adminRedeemPinInput'), nameEl = document.getElementById('adminRedeemNameInput');
    if (pinEl) pinEl.value = ''; if (nameEl) nameEl.value = '';
    const dlg = document.getElementById('adminRedeemDialog'); if (dlg) dlg.classList.add('open');
    setTimeout(() => { if (pinEl) pinEl.focus(); }, 60);
  }
  function closeAdminRedeem() { const dlg = document.getElementById('adminRedeemDialog'); if (dlg) dlg.classList.remove('open'); }
  async function trySubmitAdminRedeem() {
    if (!pendingRedeem) { closeAdminRedeem(); return; }
    const msg = document.getElementById('adminRedeemMsg');
    const pinEl = document.getElementById('adminRedeemPinInput'), nameEl = document.getElementById('adminRedeemNameInput');
    const pin = pinEl ? pinEl.value.trim() : '', label = nameEl ? nameEl.value.trim() : '';
    if (msg) { msg.style.color = ''; msg.textContent = t('unlocking_verifying'); }
    try {
      const fd = new FormData();
      fd.append('action', 'grant_redeem'); fd.append('project', pendingRedeem.project);
      fd.append('token', pendingRedeem.token); fd.append('pin', pin); fd.append('label', label);
      const res = await fetch(MANAGER_URL, { method: 'POST', body: fd });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) {
        pendingRedeem = null;
        closeAdminRedeem();
        toast('<i class="fa-solid fa-user-shield"></i> ' + esc(t('redeem_admin_ok')));
        setTimeout(() => location.reload(), 900);
      } else if (msg) {
        msg.style.color = '#c0392b';
        msg.textContent = j.error === 'pin_taken' ? t('redeem_admin_pin_taken') : (j.error || t('redeem_admin_link_invalid'));
      }
    } catch (e) { if (msg) { msg.style.color = '#c0392b'; msg.textContent = t('connection_failed'); } }
  }

  // 解鎖彈窗 + QR 掃描
  let scanStream = null, scanRAF = null;
  function openUnlock() {
    document.getElementById('unlockCodeInput').value = '';
    const msg = document.getElementById('unlockMsg'); msg.textContent = ''; msg.style.color = '';
    document.getElementById('scanBox').style.display = 'none';
    const pinEl = document.getElementById('unlockPinInput'), nameEl = document.getElementById('unlockCnameInput'), identityFields = document.getElementById('identityFields'), idBtn = document.getElementById('identityToggleBtn');
    if (pinEl) pinEl.value = ''; if (nameEl) nameEl.value = '';
    if (identityFields) identityFields.style.display = 'none'; if (idBtn) idBtn.setAttribute('aria-expanded', 'false');
    document.getElementById('unlockDialog').classList.add('open');
    setTimeout(() => document.getElementById('unlockCodeInput').focus(), 60);
  }
  function closeUnlock() { stopScan(); const dlg = document.getElementById('unlockDialog'); if (dlg) dlg.classList.remove('open'); }
  async function trySubmitUnlock() {
    const msg = document.getElementById('unlockMsg');
    msg.style.color = ''; msg.textContent = t('unlocking_verifying');
    const pinEl = document.getElementById('unlockPinInput'), nameEl = document.getElementById('unlockCnameInput');
    const cpin = pinEl ? pinEl.value.trim() : '', cname = nameEl ? nameEl.value.trim() : '';
    const r = await doUnlock(document.getElementById('unlockCodeInput').value, cpin, cname);
    if (r.ok) { closeUnlock(); toast('<i class="fa-solid fa-check"></i> ' + esc(t('unlock_success'))); }
    else { msg.style.color = '#c0392b'; msg.textContent = r.msg; }
  }
  function extractCode(text) { if (!text) return ''; const m = String(text).match(/[?&]code=([^&\s]+)/i); return (m ? decodeURIComponent(m[1]) : String(text)).trim(); }
  async function startScan() {
    if (typeof jsQR === 'undefined') { document.getElementById('unlockMsg').textContent = t('scanner_not_loaded'); return; }
    const box = document.getElementById('scanBox'), video = document.getElementById('scanVideo');
    box.style.display = 'block';
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = scanStream; await video.play();
      const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      const tick = () => {
        if (!scanStream) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          cv.width = video.videoWidth; cv.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, cv.width, cv.height);
          const img = ctx.getImageData(0, 0, cv.width, cv.height);
          const q = jsQR(img.data, img.width, img.height);
          if (q && q.data) { const c = extractCode(q.data); stopScan(); document.getElementById('unlockCodeInput').value = c; trySubmitUnlock(); return; }
        }
        scanRAF = requestAnimationFrame(tick);
      };
      scanRAF = requestAnimationFrame(tick);
    } catch (e) { document.getElementById('unlockMsg').textContent = t('camera_open_failed', { reason: e.message || e }); box.style.display = 'none'; }
  }
  function stopScan() {
    if (scanRAF) { cancelAnimationFrame(scanRAF); scanRAF = null; }
    if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
    const box = document.getElementById('scanBox'); if (box) box.style.display = 'none';
  }

  let META = null, SPOTS = [], CATS = [], active = {}, CONTRIB = [], counts = {}, audioSpots = new Set(), playingSpots = new Set();
  let engine = null, photoLayerOn = false;

  // 效能診斷：網址帶 ?perf=1 才啟用，沒帶時完全不執行。把耗時的階段、圖層組成、畫布大小、長任務與長畫格
  // 印到主控台（前綴 [perf]），並放在 window.__perf，用來判斷卡頓是裝置、圖層還是程式造成。
  function installPerfProbe(eng) {
    const map = eng.getRawMap();
    const t0 = performance.now();
    const log = (window.__perf = { events: [], longTasks: [], longFrames: [] });
    const at = () => Math.round(performance.now() - t0);
    const mark = (name, extra) => { const e = Object.assign({ name, ms: at() }, extra || {}); log.events.push(e); console.info('[perf]', name, e.ms + 'ms', extra || ''); };
    mark('engine created');
    ['load', 'style.load', 'idle'].forEach(name => map.once(name, () => mark(name)));
    let firstRender = true;
    map.on('render', () => { if (firstRender) { firstRender = false; mark('first render'); } });
    try {
      new PerformanceObserver(list => list.getEntries().forEach(en => {
        const e = { start: Math.round(en.startTime - t0), ms: Math.round(en.duration) };
        log.longTasks.push(e); console.info('[perf] long task', e.ms + 'ms', 'at', e.start + 'ms');
      })).observe({ type: 'longtask', buffered: true });
    } catch (e) { /* 瀏覽器不支援 longtask 就只看畫格 */ }
    let last = performance.now();
    const frame = now => {
      if (now - last > 100) { const e = { start: Math.round(last - t0), ms: Math.round(now - last) }; log.longFrames.push(e); console.info('[perf] slow frame', e.ms + 'ms', 'at', e.start + 'ms'); }
      last = now; requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    map.once('idle', () => {
      const canvas = map.getCanvas(), style = map.getStyle() || { layers: [], sources: {} };
      const types = {};
      (style.layers || []).forEach(l => { types[l.type] = (types[l.type] || 0) + 1; });
      const summary = {
        canvas: canvas.width + 'x' + canvas.height, devicePixelRatio: window.devicePixelRatio, in3D: !!eng._in3D,
        layers: (style.layers || []).length, layerTypes: types, sources: Object.keys(style.sources || {}).length, spots: SPOTS.length,
      };
      log.summary = summary; console.info('[perf] summary', summary);
    });
  }

  let filterPerson = '';

  function updateThemeIcon() {
    const icon = { system: 'fa-circle-half-stroke', light: 'fa-sun', dark: 'fa-moon' }[themeMode] || 'fa-circle-half-stroke';
    const btn = document.getElementById('themeBtn');
    if (btn) btn.innerHTML = '<i class="fa-solid ' + icon + '"></i>';
  }
  function applyTheme(mode) {
    themeMode = mode;
    if (mode === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = mode;
    if (!BARE) lsSet('theme', mode);
    updateThemeIcon();
    if (engine) engine.applyTheme(isDark());
  }

  /* ---------- 選用插件掛勾點（見 souliong/docs/EXTENDING.md）----------
     核心只負責「發生了什麼事」（onHook/emitHook）與「讓插件參與渲染結果」（registerPhotoFilter/registerEntriesHint），
     不認得任何特定插件；插件自己的邏輯、DOM、CSS 都放在 assets/js/plugins/ 底下獨立檔案。 */
  const hookListeners = {};
  function onHook(name, fn) { (hookListeners[name] = hookListeners[name] || []).push(fn); }
  function emitHook(name, ...args) { (hookListeners[name] || []).forEach(fn => { try { fn(...args); } catch (err) { console.error('[hook:' + name + ']', err); } }); }
  const photoFilters = [];     // fn(photoEntry, currentSpot) => bool；renderEntries() 的照片清單要 AND 全部通過
  const entriesHintFns = [];   // fn(currentSpot) => HTMLElement|null；renderEntries() 會把回傳的節點插進卡片內容
  const entryActionFns = [];   // fn(entry) => HTMLElement|null；renderEntries() 會把回傳的節點接在每張投稿卡的操作列（編輯／刪除按鈕）後面
  const scopeParamFns = [];    // fn() => {key: value}|null；插件自己在分享連結／嵌入代碼網址上帶的額外參數，讀取時插件自己讀 location.search，不需要核心知道
  const shortcuts = [];        // {key, label}；key 顯示鍵名（例："Esc"／"R"），label 是 i18n 過的說明字串——鍵盤快捷鍵提示彈窗（見 openShortcuts()）照登記順序列出，各檔案自己知道自己註冊了哪個鍵，核心不需要另外維護一份對照表
  function registerPhotoFilter(fn) { photoFilters.push(fn); }
  function registerEntriesHint(fn) { entriesHintFns.push(fn); }
  function registerEntryAction(fn) { entryActionFns.push(fn); }
  function registerScopeParam(fn) { scopeParamFns.push(fn); }
  function registerShortcut(spec) { shortcuts.push(spec); }

  // 插件基底類別：每個插件檔案 class XxxPlugin extends MapApp.Plugin，只需覆寫 mount()——
  // 核心建立實例並呼叫 init(MapApp)，插件自己的 state/DOM/CSS 一律掛在 this 底下，不碰核心內部變數。
  class SouliongPlugin {
    constructor(key) { this.key = key; this.mapApp = null; }
    init(MapApp) { this.mapApp = MapApp; this.mount(); }
    mount() {}
  }

  // 模組開關（見 souliong/api/features.php souliong_modules()）：直接讀 PHP 算好的 APP.moduleState，
  // 不在前端重算一次預設值/相依邏輯，確保跟 view.php 用 $mod() 決定要不要輸出 HTML 時的結果一致。
  function MOD(key) { return !!(APP.moduleState && APP.moduleState[key]); }

  /* ---------- helpers ---------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const pad2 = (n) => String(n).padStart(2, '0');
  function fmtTime(t) {
    if (!t) return '';
    const d = new Date(t); if (isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function bylineText(scope, name, stamp) {
    const datetime = fmtTime(stamp);
    const formats = APP.bylineFormats || {};
    let format = formats[scope] || (scope === 'spot' ? '— {name}・{datetime}' : '{name}\n{datetime}');
    if (!datetime && format === '— {name}・{datetime}') format = '— {name}';
    const values = { name: name || t('anon_fallback'), datetime, date: datetime.split(' ')[0] || '', time: datetime.split(' ')[1] || '' };
    return format.replace(/\{(name|datetime|date|time)\}/g, (_, key) => values[key]);
  }
  function entryBylineHtml(e) {
    if (!MOD('entryByline')) return '';
    const stamp = e.photo_time || e.created_at;
    const edited = e.edited ? ' <span class="entry-edited-tag">' + esc(t('edited_tag')) + '</span>' : '';
    if (APP.bylineFormats?.entry === '{name}\n{datetime}') {
      return '<div class="who">' + esc(e.name || t('anon_fallback')) + edited + '</div><div class="time">' + fmtTime(stamp) + '</div>';
    }
    return '<div class="who entry-byline-text">' + esc(bylineText('entry', e.name, stamp)) + edited + '</div>';
  }
  // 點位的顯示名稱。欄位名稱依資料來源而異（部分地圖是 theme／chair，一般地圖是 title，
  // 訪客建立的點位也是 title），下拉選單與標題都走這一個函式，加新來源時只要改這裡。
  const spotName = (p) => p.theme || p.title || p.chair || '';
  function spotTitle(p) {
    const base = spotName(p);
    if (META.numbering === 'disable') return base;
    if (META.numbering === 'prefix') return (p.num != null ? pad2(p.num) + ' ' : '') + base;
    return base + (p.num != null ? ' ' + pad2(p.num) : '');
  }
  // 點位列表／跳轉選單共用的「編號｜名稱」標籤（回傳值已 HTML 跳脫，可直接接進 innerHTML）
  function spotNumLabel(p) {
    const name = esc(spotName(p));
    return META.numbering === 'disable' ? name : pad2(p.num) + '｜' + name;
  }
  function spotSub(p) {
    const bits = [];
    if (p.area || p.chair) bits.push(esc([p.area, p.chair].filter(Boolean).join(' ・ ')));
    else if (p.sub) bits.push(esc(p.sub));
    if (p.material) bits.push(esc(p.material));
    return bits.join('<br>');
  }
  function spotOptionsHtml(selNum) {
    const none = '<option value=""' + (selNum == null ? ' selected' : '') + '>' + esc(t('spot_none_option')) + '</option>';
    // 用 effectiveSpots() 而非 SPOTS：訪客建立的點位也要能被選成「這則投稿屬於哪個點」
    return none + effectiveSpots().sort((a, b) => a.num - b.num).map(p =>
      '<option value="' + p.num + '"' + (p.num === selNum ? ' selected' : '') +
      (p.color ? ' style="color:' + esc(p.color) + '"' : '') + '>' +
      '● ' + pad2(p.num) + '｜' + esc(spotName(p)) + (p.area ? '（' + esc(p.area) + '）' : '') + '</option>').join('');
  }
  function haversine(aLat, aLon, bLat, bLon) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  function nearestSpot(lat, lon) {
    let best = null, bd = Infinity;
    for (const p of effectiveSpots()) {
      const d = haversine(lat, lon, p.lat, p.lon);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  function photoFullUrl(item) { return item.photo ? apiUrl('photo') + '&f=' + encodeURIComponent(item.photo) : null; }
  // 標記與照片牆用縮圖、燈箱用原圖；舊投稿沒 thumb 欄位就帶 th=1 讓伺服器自動產縮圖（失敗時回原圖）
  function photoThumbUrl(item) { return item.thumb ? apiUrl('photo') + '&f=' + encodeURIComponent(item.thumb) : (item.photo ? photoFullUrl(item) + '&th=1' : null); }
  // 影音走 api/media.php（支援 Range，<audio>/<video> 才拖得動進度條）
  function mediaFullUrl(item) { return item.media ? apiUrl('media') + '&f=' + encodeURIComponent(item.media) : null; }

  // 任一種投稿的主檔／縮圖網址。**縮圖不能一律組 photo.php 的網址**：影片的封面圖存在
  // projects/<id>/media/ 底下，photo.php 只看 photos/，組錯了會整排 404。
  function entryFullUrl(item) { return item.media ? mediaFullUrl(item) : photoFullUrl(item); }
  function entryThumbUrl(item) {
    if (item.media) return item.thumb ? apiUrl('media') + '&f=' + encodeURIComponent(item.thumb) : null;
    return photoThumbUrl(item);
  }

  // 影音時長：upload.php 收下的是前端量到的秒數（浮點），顯示成 m:ss
  function fmtDur(sec) {
    const s = Math.max(0, Math.round(+sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // 哪些紀錄是「排在投稿牆上的一則投稿」。spot 不算，它是點位本身而不是掛在點位底下的內容。
  // 每一種投稿型別（含音訊）一律算。
  const isEntry = (e) => !!(e && (KINDS[e.kind] || (!e.kind && e.photo)));

  // 合併「原始投稿」與其 edit_of 編輯紀錄，算出目前應顯示的內容：
  // 留言/關聯點位/定位取最新一筆編輯，但檔案本身與原始拍攝時間永遠沿用原始那筆（編輯不能換照片/影音檔）。
  function effectiveEntries() {
    const originals = {}, edits = {};
    CONTRIB.forEach(e => {
      if (e.kind === 'spot') return;
      if (e.edit_of) (edits[e.edit_of] = edits[e.edit_of] || []).push(e);
      // photo 紀錄要有圖才算（純留言的照片投稿不上牆）；其餘型別各有自己的成立條件
      else if (isEntry(e) && (e.photo || e.media || (e.kind === 'text' && e.comment))) originals[e.id] = e;
    });
    return Object.keys(originals).map(id => {
      const orig = originals[id];
      const list = edits[id];
      if (!list || !list.length) return orig;
      list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      const latest = list[list.length - 1];
      return {
        ...orig,
        comment: latest.comment,
        html: latest.html,
        item_num: latest.item_num,
        lat: latest.lat,
        lon: latest.lon,
        loc_source: latest.loc_source,
        edited: true,
        editHistory: [orig, ...list],
      };
    });
  }
  // 只要照片的那份。多型別上線前 effectivePhotos() 就是唯一的投稿清單，route-tour／person-explore
  // 兩個插件都在用它畫「某人的觀察路線」與照片時間軸；那些畫面本來就只處理得了 <img>，
  // 所以這裡維持照片語意不變，核心自己的呈現才改吃 effectiveEntries()。
  function effectivePhotos() { return effectiveEntries().filter(e => !!e.photo); }

  // 合併「點位本身」的建立與後續編輯：起點（api/newspot.php 寫入的 kind:'spot'，一定帶 num、
  // 無 edit_of）疊上指向它的 edit_of 版本鏈（api/editspot.php、api/spotcontent.php 寫入）。
  // spots.jsonl 是點位唯一的真相來源，這裡只吃 CONTRIB。
  // 疊加規則與 api/spotlib.php 的 spot_effective() 同一份規格：逐欄疊加，每個可覆寫欄位取
  // 「版本鏈上帶有該 key 的最新一筆」，created_at 相同時檔案裡較後面那筆勝出（sort 是穩定的，
  // list.php 也保持檔案順序）。欄位清單由伺服器給（APP.spotFields），這裡不硬編。
  // origLat/origLon 一律保留起點原始座標，供編輯面板「還原初始位置」使用；
  // contentVersions 是內容的版本序列（舊到新）：起點若帶 content 為基線，之後接鏈上每一筆帶 content 的紀錄。
  // contentRev 是目前內容由哪一筆紀錄寫成（鏈上最後一筆帶 content 的 id，沒有就是起點 id），
  // 整體儲存內容時當 base_rev 帶回去，跟 api/spotlib.php 的 content_rev 同一條規則。
  const SPOT_FIELDS = Array.isArray(APP.spotFields) ? APP.spotFields : [];
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const byCreatedAt = (a, b) => { const x = String(a.created_at || ''), y = String(b.created_at || ''); return x < y ? -1 : x > y ? 1 : 0; };
  // 只在一次同步畫面更新內共用整理結果；離開作用域立即丟棄，避免編輯後仍讀到舊資料。
  let spotSnapshot = null;
  function withSpotSnapshot(update) {
    if (spotSnapshot !== null) return update();
    spotSnapshot = { spots: null };
    try { return update(); } finally { spotSnapshot = null; }
  }
  function effectiveSpots() {
    if (spotSnapshot === null) return buildEffectiveSpots();
    if (spotSnapshot.spots === null) spotSnapshot.spots = buildEffectiveSpots();
    // 清單會就地 sort；每個呼叫保有自己的陣列，避免改變其他呼叫者的順序。
    return spotSnapshot.spots.slice();
  }
  function buildEffectiveSpots() {
    const origins = {}, edits = {};
    CONTRIB.forEach(e => {
      if (e.kind !== 'spot') return;
      if (e.edit_of) (edits[e.edit_of] = edits[e.edit_of] || []).push(e);
      else if (e.num != null) origins[e.id] = e;   // 有 num = 起點（見 api/newspot.php）
    });
    return Object.keys(origins).map(id => {
      const o = origins[id];
      const chain = (edits[id] || []).slice().sort(byCreatedAt);
      const eff = { ...o };
      const asBlocks = (c) => Array.isArray(c) ? c : [];
      let contentRev = o.id;
      const contentVersions = hasOwn(o, 'content') ? [{ baseline: true, name: o.name, created_at: o.created_at, blocks: asBlocks(o.content) }] : [];
      chain.forEach(r => {
        SPOT_FIELDS.forEach(k => { if (hasOwn(r, k)) eff[k] = r[k]; });
        if (hasOwn(r, 'content')) { contentVersions.push({ name: r.name, created_at: r.created_at, blocks: asBlocks(r.content) }); contentRev = r.id; }
      });
      eff.content = asBlocks(eff.content);
      return {
        ...eff, cat: eff.cat || 'new', color: SouliongMarkerColors.spot(META, eff), categoryColor: SouliongMarkerColors.spot(META, { ...eff, marker_color: '' }),
        addedBy: o.name, addedAt: o.created_at,
        posEdited: eff.lat !== o.lat || eff.lon !== o.lon, origLat: o.lat, origLon: o.lon,
        contentVersions, contentRev,
      };
    });
  }

  /* ---------- map ---------- */
  // badgeColor 有給值時（篩選單一投稿者時）覆蓋角標底色，跟該投稿者的路徑同色
  // 回傳的是引擎無關的 marker spec（見 assets/js/engine/map-engine.js 的 setMarkerLayer()），
  // 不是某個引擎的原生 icon 物件——由引擎決定怎麼把它畫出來。
  // 幾何圖形固定由 num 算出（num 是點位建立時分配、之後永不改變的識別碼），
  // 不需要另存欄位：同一個點每次算出來的圖形永遠一樣，效果等同「建立時隨機、之後固定」。
  const PIN_SHAPES = [
    '<polygon points="5,0.5 9.5,9.5 0.5,9.5"/>',                    // 三角形
    '<rect x="1" y="1" width="8" height="8"/>',                     // 正方形
    '<polygon points="5,0 10,5 5,10 0,5"/>',                        // 菱形
    '<polygon points="5,0 9.76,3.42 7.94,9.08 2.06,9.08 0.24,3.42"/>', // 五邊形
    '<polygon points="5,0 6.53,3.53 10,5 6.53,6.47 5,10 3.47,6.47 0,5 3.47,3.53"/>', // 星形
    '<polygon points="2.5,0.5 7.5,0.5 9.5,5 7.5,9.5 2.5,9.5 0.5,5"/>', // 六邊形
  ];
  function pinShapeSvg(num) {
    const n = ((num % PIN_SHAPES.length) + PIN_SHAPES.length) % PIN_SHAPES.length;
    return '<svg viewBox="0 0 10 10" width="10" height="10" fill="currentColor" aria-hidden="true">' + PIN_SHAPES[n] + '</svg>';
  }
  // pinMark='image' 時，所有標記統一換成後台上傳的同一張圖（圓形裁切），取代編號／留空／幾何圖形
  const PIN_MARK_IMAGE_URL = apiUrl('pinmark') + '&project=' + encodeURIComponent(PROJECT);
  // pinSize：圓點直徑——sm/lg 對應 CSS 的 .marker-size-sm/.marker-size-lg 修飾類別，沒設或非白名單值就是預設 24px
  const PIN_SIZE_PX = { sm: 18, lg: 32 };
  // 網址深層連結（?spot=、?entry=）剛進站時：縮放到該地點，並讓那個點位與那則投稿的標記脈衝幾下，之後自動停止。
  // 狀態放在這裡、由圖示函式讀取，標記因縮放重畫時脈衝不會中斷。
  const DEEPLINK_ZOOM = 17, DEEPLINK_PULSE_MS = 6600;   // 2.2 秒一輪 × 3 輪
  let deepPulse = null, deepPulseTimer = 0;
  function startDeepPulse(spotId, entryId) {
    deepPulse = { spotId: spotId != null ? String(spotId) : '', entryId: entryId != null ? String(entryId) : '' };
    clearTimeout(deepPulseTimer);
    deepPulseTimer = setTimeout(() => { deepPulse = null; if (engine) renderSpots(); }, DEEPLINK_PULSE_MS);
    if (engine) renderSpots();
  }
  function spotIcon(c, count, badgeColor) {
    const badgeBg = SouliongMarkerColors.badge(META, badgeColor);
    const badge = count ? '<div class="badge" style="background:' + badgeBg + '">' + count + '</div>' : '';
    const sizeCls = META.pinSize === 'sm' ? ' marker-size-sm' : META.pinSize === 'lg' ? ' marker-size-lg' : '';
    // pinBorder：白色外框開關，沒設過就預設為 true
    const borderCls = META.pinBorder === false ? ' marker-no-border' : '';
    // has-audio：這個點位掛了聲音；is-playing：其中一則正在播放，脈衝光暈只在播放中顯示（見 map-markers.css）
    const cls = 'dot-pin' + sizeCls + borderCls + (count ? ' has-contrib' : '') + (audioSpots.has(c.num) ? ' has-audio' : '') + (playingSpots.has(c.num) ? ' is-playing' : '') + (deepPulse && deepPulse.spotId && deepPulse.spotId === String(c.id || '') ? ' is-highlight' : '');
    // pinMark：地圖上圓點裡要放什麼——number（預設，顯示編號）／blank（留空）／shape（依 num 固定配一個幾何圖形）／image（自訂圖片取代整個標記）
    const isImage = META.pinMark === 'image';
    const pinMark = isImage || META.pinMark === 'blank' ? '' : META.pinMark === 'icon' ? '<span class="marker-pin-icon">' + SouliongPinIcons.svg(APP.pinIcons, (META.categoryIcons || {})[c.cat || 'new']) + '</span>' : META.pinMark === 'shape' ? '<span>' + pinShapeSvg(c.num) + '</span>' : '<span>' + c.num + '</span>';
    const bg = isImage ? 'url(' + PIN_MARK_IMAGE_URL + ') center/cover' : (c.color || '#888');
    const px = PIN_SIZE_PX[META.pinSize] || 24, half = px / 2;
    return {
      size: [px, px], anchor: [half, half],
      html: '<div class="' + cls + '" data-sid="' + esc(String(c.id || '')) + '" style="background:' + bg + '">' + pinMark + badge + '</div>'
    };
  }
  // 音訊播放狀態切換：只有播放中的點位才顯示標記脈衝，切換時才需要重畫標記層
  function setSpotPlaying(num, playing) {
    if (num == null) return;
    const had = playingSpots.has(num);
    if (playing) playingSpots.add(num); else playingSpots.delete(num);
    if (had !== playing) renderSpots();
  }
  // 一則 <audio> 元素綁定播放狀態事件；卸除時（面板重繪／關閉）要先呼叫 pause() 才會確實觸發 pause 事件
  function bindAudioPlayState(audioEl, itemNum) {
    audioEl.addEventListener('play', () => setSpotPlaying(itemNum, true));
    audioEl.addEventListener('pause', () => setSpotPlaying(itemNum, false));
    audioEl.addEventListener('ended', () => setSpotPlaying(itemNum, false));
  }
  // 引擎無關的 spots marker spec 陣列——2D 主地圖跟 map3d.js 的 3D 模式共用同一份，
  // 不要各刻一份。
  function spotMarkerSpecs() {
    // 篩選單一投稿者時：角標改顯示「這個人在這個點的張數」，並跟路徑同色（同一個 personColor 快取）
    let personCounts = null, badgeColor = null;
    if (filterPerson) {
      personCounts = {};
      effectiveEntries().filter(e => e.name === filterPerson).forEach(e => { personCounts[e.item_num] = (personCounts[e.item_num] || 0) + 1; });
      badgeColor = personColor(filterPerson);
    }
    const specs = [];
    if (!showSpots) return specs;
    const previewSpots = featuredVisibleSpots;
    effectiveSpots().forEach(c => {
      if (active[c.cat] === false) return;
      const count = personCounts ? (personCounts[c.num] || 0) : (counts[c.num] || 0);
      const hasPreview = previewSpots.has(c.num);
      const icon = spotIcon(c, showContributions && !hasPreview ? count : 0, badgeColor);
      specs.push({
        id: c.num, lat: c.lat, lon: c.lon, html: icon.html, size: icon.size, anchor: icon.anchor,
        color: c.color || '#888', label: (c.num != null ? c.num + ' ' : '') + spotName(c),
        onClick: () => { if (BARE) { emitHook('spotClick', c); return; } emitHook('panelReset'); openPanel(c); revealSpot(c, true); },
      });
    });
    return specs;
  }
  function renderSpots() {
    engine.setMarkerLayer('spots', spotMarkerSpecs());
  }
  const THUMB_ZOOMS = [14, 16];
  const entrySize = zoom => zoom >= THUMB_ZOOMS[1] ? 32 : zoom >= THUMB_ZOOMS[0] ? 22 : 14;
  // 一則投稿在地圖上的標記。照片與影片有縮圖就鋪成方塊（影片右下角補一個播放角標）；
  // 音訊沒有縮圖、影片也可能因主機沒 GD 而抽不出封面，這時退成同尺寸的圖示方塊。
  function entryIcon(e, sz) {
    const thumb = sz > 14, half = sz / 2;
    const def = kindDef(e);
    const url = entryThumbUrl(e);
    const cls = 'photo-sq' + (thumb ? '' : ' plain') + (deepPulse && deepPulse.entryId && deepPulse.entryId === String(e.id) ? ' is-highlight' : '');
    const dimensions = 'width:' + sz + 'px;height:' + sz + 'px;';
    const html = url
      ? '<div class="' + cls + '" style="' + dimensions + 'background-image:url(' + esc(url) + ')">' +
        (def.box === 'video' && thumb ? '<span class="marker-play"><i class="fa-solid fa-play"></i></span>' : '') + '</div>'
      : '<div class="' + cls + ' marker-icon" style="' + dimensions + '"><i class="fa-solid ' + def.icon + '"></i></div>';
    return { size: [sz, sz], anchor: [half, half], html: html };
  }
  // 精選以點位為顯示錨點，像素偏移只改 marker anchor，不寫回投稿座標。
  // 最多三則，剩餘數量開啟點位面板，避免同一點位無限展開。
  // 位置由 featured-layout.js 依目前縮放排：預覽比任何其他點位都更靠自己的點位、各點位的角度錯開、
  // 避開別人的點位與預覽；每張預覽另畫一條細線連回所屬點位，一眼看得出是誰的。
  let featuredVisibleSpots = new Set(), featuredView = null;
  const nearViewport = (lat, lon) => !engine.isNearViewport || engine.isNearViewport(lat, lon, 96);
  function featuredMarkerSpecs(entries, spots, size) {
    const specs = [], pinPx = PIN_SIZE_PX[META.pinSize] || 24;
    const openSpot = spot => { if (BARE) emitHook('spotClick', spot); else { openPanel(spot); revealSpot(spot, true); } };
    const grouped = new Map();
    entries.forEach(e => {
      if (e.featured !== true) return;
      if (!grouped.has(e.item_num)) grouped.set(e.item_num, []);
      grouped.get(e.item_num).push(e);
    });
    const shown = spots.filter(spot => active[spot.cat] !== false && Number.isFinite(spot.lat) && Number.isFinite(spot.lon) && nearViewport(spot.lat, spot.lon));
    const picked = new Map();
    shown.forEach(spot => { picked.set(spot.num, (grouped.get(spot.num) || []).slice().sort(byCreatedAt)); });
    const layout = window.SouliongFeaturedLayout.place(shown.map(spot => {
      const n = picked.get(spot.num).length;
      const screen = engine.projectPoint ? engine.projectPoint(spot.lat, spot.lon) : null;
      return { id: spot.num, lat: spot.lat, lon: spot.lon, x: screen?.[0], y: screen?.[1], slots: n ? Math.min(n, 3) + (n > 3 ? 1 : 0) : 0 };
    }), engine.getZoom(), { pinPx: pinPx, size: size });
    // 預覽的外框固定在點位中心，真正的位置由內層 .marker-move 的 transform 決定，所以縮放後換位置只改 transform，
    // 瀏覽器用 CSS 緩動滑過去，不重建標記、不閃。煙是 .marker-tie：從點位邊緣依角度與長度伸向預覽，同樣只靠 transform。
    const moveStyle = off => 'transform:translate(' + off.x.toFixed(1) + 'px,' + off.y.toFixed(1) + 'px)';
    const angleOf = off => Math.atan2(off.y, off.x) * 180 / Math.PI;
    const tieStyle = (off, angle) => 'transform:rotate(' + (angle != null ? angle : angleOf(off)).toFixed(1) + 'deg) translateX(' + (pinPx / 2 + 1) + 'px) scaleX(' + (Math.max(4, Math.hypot(off.x, off.y) - pinPx / 2 - 1) / 100).toFixed(3) + ')';
    const withTie = (html, off, label) =>
      '<div class="marker-tie" data-angle="' + angleOf(off).toFixed(1) + '" style="top:' + (size / 2 - 5.5) + 'px;left:' + size / 2 + 'px;' + tieStyle(off) + '"></div>' +
      '<div class="marker-move"' + (label ? ' role="button" tabindex="0" aria-label="' + esc(label) + '"' : '') + ' style="' + moveStyle(off) + '"><div class="marker-featured-body">' + html + '</div></div>';
    const anchorOf = () => [size / 2, size / 2];
    shown.forEach(spot => {
      const selected = picked.get(spot.num), offs = layout.get(spot.num);
      if (!offs?.length) return;
      const visible = selected.length <= offs.length ? Math.min(selected.length, 3) : Math.min(3, Math.max(0, offs.length - 1));
      selected.slice(0, visible).forEach((e, index) => {
        const icon = entryIcon(e, size), url = entryFullUrl(e);
        specs.push({
          id: e.id, spotNum: spot.num, lat: spot.lat, lon: spot.lon, html: withTie(icon.html, offs[index], e.name || t('featured_entry')), size: icon.size, className: 'marker-featured-marker', off: offs[index], tieStyle: tieStyle, moveStyle: moveStyle, angleOf: angleOf,
          anchor: anchorOf(),
          onClick: () => { if (!openEntryCard(e)) { if (url) openLightbox(e, url); else openSpot(spot); } },
        });
      });
      if (selected.length > visible) specs.push({
        id: 'featured-more-' + spot.num, spotNum: spot.num, lat: spot.lat, lon: spot.lon,
        html: withTie('<button type="button" class="marker-featured-more" aria-label="' + esc(t('featured_entry')) + ' +' + (selected.length - visible) + '">+' + (selected.length - visible) + '</button>', offs[visible], ''),
        size: [size, size], anchor: anchorOf(), className: 'marker-featured-marker', off: offs[visible], tieStyle: tieStyle, moveStyle: moveStyle, angleOf: angleOf,
        onClick: () => openSpot(spot),
      });
    });
    return specs;
  }
  function renderContribLayer() {
    if (!showContributions) { engine.clearMarkerLayer('contrib'); return; }
    const size = entrySize(engine.getZoom());
    const entries = effectiveEntries().filter(e => !filterPerson || e.name === filterPerson);
    const spots = effectiveSpots();
    const specs = showSpots ? featuredMarkerSpecs(entries, spots, size) : [];
    const featuredIds = new Set(specs.map(s => s.id));
    const spotNums = new Set(spots.filter(s => active[s.cat] !== false && Number.isFinite(s.lat) && Number.isFinite(s.lon)).map(s => s.num));
    if (EMBED || photoLayerOn) entries.forEach(e => {
      if (!kindDef(e).layer || featuredIds.has(e.id)) return;
      // 已在點位旁呈現或收合的精選不再於原座標重複顯示。
      if (showSpots && e.featured === true && spotNums.has(e.item_num)) return;
      const url = entryFullUrl(e);
      if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon) || !url || !nearViewport(e.lat, e.lon)) return;
      const icon = entryIcon(e, size);
      specs.push({
        id: e.id, lat: e.lat, lon: e.lon, html: icon.html, size: icon.size, anchor: icon.anchor, label: e.name || t('featured_entry'),
        onClick: () => { if (!openEntryCard(e)) openLightbox(e, url); },   // 有所屬點位就開卡片，沒有才退回滿版
      });
    });
    const visibleSpots = new Set(specs.filter(s => s.spotNum != null).map(s => s.spotNum));
    const changed = visibleSpots.size !== featuredVisibleSpots.size || [...visibleSpots].some(num => !featuredVisibleSpots.has(num));
    featuredVisibleSpots = visibleSpots;
    engine.setMarkerLayer('contrib', specs);
    if (changed) renderSpots();
    featuredView = engine.viewportKey ? engine.viewportKey() : null;
    featuredKey = featuredKeyOf(specs, size);
  }
  // 縮放結束：精選預覽的集合沒變就只換位置（CSS 緩動滑過去），變了（例如縮圖與小方塊切換）才整層重建
  let featuredKey = '';
  const featuredKeyOf = (specs, size) => String(size) + specs.map(sp => sp.id).join('|');
  // 縮圖與小方塊切換（跨過縮圖級距）時整層重建，但新標記從舊的位置與大小（FLIP）以緩動滑到新位置，不是閃一下
  function snapshotFeatured() {
    const snap = new Map();
    engine.markerElements('contrib').forEach((el, id) => {
      const move = el.querySelector('.marker-move');
      if (move) { const r = move.getBoundingClientRect(); if (r.width) snap.set(id, r); }
    });
    return snap;
  }
  function glideFeatured(snap) {
    if (!snap.size || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const moves = [];
    engine.markerElements('contrib').forEach((el, id) => {
      const before = snap.get(id), move = el.querySelector('.marker-move');
      if (!before || !move) return;
      const now = move.getBoundingClientRect();
      if (!now.width) return;
      const dx = before.left + before.width / 2 - (now.left + now.width / 2), dy = before.top + before.height / 2 - (now.top + now.height / 2);
      const final = move.style.transform;
      move.style.transition = 'none';
      move.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) ' + final + ' scale(' + (before.width / now.width).toFixed(3) + ')';
      moves.push([move, final]);
    });
    if (!moves.length) return;
    moves[0][0].getBoundingClientRect();   // 先讓起點生效，再恢復過渡與終點，瀏覽器才會補間
    moves.forEach(([move, final]) => { move.style.transition = ''; move.style.transform = final; });
  }
  function renderContribGlide() {
    const snap = snapshotFeatured();
    renderContribLayer();
    glideFeatured(snap);
  }
  function relayoutFeatured() {
    if (!showContributions) return;
    if (engine.viewportKey && engine.viewportKey() === featuredView) return;
    if (!showSpots || EMBED || photoLayerOn) { renderContribGlide(); return; }
    const size = entrySize(engine.getZoom());
    const entries = effectiveEntries().filter(e => !filterPerson || e.name === filterPerson);
    const specs = featuredMarkerSpecs(entries, effectiveSpots(), size);
    if (featuredKeyOf(specs, size) !== featuredKey) { renderContribGlide(); return; }
    featuredView = engine.viewportKey ? engine.viewportKey() : null;
    const els = engine.markerElements('contrib');
    specs.forEach(sp => {
      const el = els.get(String(sp.id));
      if (!el) return;
      const move = el.querySelector('.marker-move'), tie = el.querySelector('.marker-tie');
      if (move) move.style.cssText = sp.moveStyle(sp.off);
      if (tie) {
        // 角度取與上一次最接近的等價值，避免從 170° 轉到 -170° 時繞遠路轉一整圈
        let angle = sp.angleOf(sp.off); const prev = parseFloat(tie.dataset.angle);
        if (Number.isFinite(prev)) { while (angle - prev > 180) angle -= 360; while (angle - prev < -180) angle += 360; }
        tie.dataset.angle = angle.toFixed(1);
        tie.style.transform = sp.tieStyle(sp.off, angle).replace(/^transform:/, '');
      }
    });
  }

  // 某人的觀察路線（照片依時間串連）
  function personPoints(name) {
    return effectivePhotos().filter(e => e.name === name && typeof e.lat === 'number' && typeof e.lon === 'number')
      .sort((a, b) => tv(a) - tv(b));
  }

  /* ---------- 依序探索（選用功能，見 META.personExplore） ----------
     把某人的所有照片依「有沒有綁點位」分兩種：綁點位的（item_num 有值）同一點位合併成一站，
     用該站最早一張照片的時間排序；沒綁點位的零散照片各自一站，用自己的拍攝時間排序。
     兩種站合併後依時間排成一條時間軸，供左上卡片的兩個箭頭逐站切換。 */
  function personTimeline(name) {
    const groups = {}, loose = [];
    effectivePhotos().filter(e => e.name === name).forEach(e => {
      if (e.item_num != null) (groups[e.item_num] = groups[e.item_num] || []).push(e);
      else loose.push(e);
    });
    const stops = Object.keys(groups).map(numStr => {
      const num = +numStr;
      const photos = groups[numStr].sort((a, b) => tv(a) - tv(b));
      return { type: 'spot', num: num, spot: effectiveSpots().find(p => p.num === num), photos: photos, time: tv(photos[0]) };
    });
    loose.forEach(e => stops.push({ type: 'loose', entry: e, time: tv(e) }));
    return stops.sort((a, b) => a.time - b.time);
  }
  // 隨機配色（不用姓名雜湊固定推算）：同一人第一次出現時抽色，之後這個分頁內都沿用同一色，
  // 讓路徑、篩選時的角標...等所有地方顯示的顏色能保持一致。
  const personColorCache = {};
  function personColor(name) {
    if (!personColorCache[name]) personColorCache[name] = 'hsl(' + Math.floor(Math.random() * 360) + ', 70%, 45%)';
    return personColorCache[name];
  }
  // 依目前「全部／投稿」模式切換下拉選單的用途：投稿模式列投稿者（跟 spotList 模組開關無關，
  // 一定要用下拉選單，因為選了要記住、重新整理不會跑掉）；全部模式列點位標籤，開了 spotList
  // 模組時改交給左上角卡片的點位列表（見 renderSpotList()），下拉選單本身隱藏。
  function rebuildPersonFilter() {
    const sel = document.getElementById('personFilter');
    const selRow = document.getElementById('personFilterRow');
    const listBox = document.getElementById('spotList');
    const countPill = document.getElementById('spotFilterCount');
    if (countPill) countPill.hidden = true;
    const menu = document.getElementById('spotFilterMenu');
    if (menu) menu.hidden = true;
    if (sel) sel.hidden = false;
    if (!sel && !listBox) return;
    if (photoLayerOn) {
      if (listBox) listBox.style.display = 'none';
      if (selRow) selRow.style.display = '';
      if (!sel) return;
      sel.title = t('filter_person');
      const names = [...new Set(CONTRIB.filter(e => e.name && (e.photo || e.comment) && !e.edit_of).map(e => e.name))].sort();
      sel.innerHTML = '';
      const all = document.createElement('option'); all.value = ''; all.textContent = t('all_contributors_count', { n: names.length });
      sel.appendChild(all);
      names.forEach(n => { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
      sel.value = names.includes(filterPerson) ? filterPerson : '';
    } else if (listBox) {
      if (selRow) selRow.style.display = 'none';
      renderSpotList(listBox);
    } else {
      sel.title = t('jump_to_spot');
      const pts = effectiveSpots().sort((a, b) => a.num - b.num);
      if (countPill) { countPill.textContent = String(pts.length); countPill.hidden = false; countPill.setAttribute('aria-label', t('jump_to_spot') + ' ' + pts.length); }
      sel.innerHTML = '<option value="">' + esc(t('jump_to_spot_option', { n: pts.length })) + '</option>' +
        pts.map(p =>
          '<option value="' + p.num + '">' + spotNumLabel(p) + (p.area ? '（' + esc(p.area) + '）' : '') + '</option>'
        ).join('');
    }
    syncFilterMenu();
  }

  function syncFilterMenu() {
    const sel = document.getElementById('personFilter');
    const menu = document.getElementById('spotFilterMenu');
    if (!sel || !menu) return;
    sel.hidden = true;
    menu.hidden = false;
    const trigger = document.getElementById('spotFilterTrigger');
    const options = document.getElementById('spotFilterOptions');
    document.getElementById('spotFilterLabel').textContent = sel.selectedOptions[0]?.textContent || '';
    trigger.title = sel.title;
    options.replaceChildren();
    const close = () => { if (options.matches(':popover-open')) options.hidePopover(); options.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
    options.setAttribute('popover', 'manual');
    close();
    Array.from(sel.options).forEach(option => {
      const button = document.createElement('button');
      button.type = 'button';
      const point = !photoLayerOn && option.value ? effectiveSpots().find(p => String(p.num) === option.value) : null;
      if (point && MOD('spotListMarkers')) {
        const marker = document.createElement('span');
        marker.className = 'ctl-list-marker';
        marker.setAttribute('aria-hidden', 'true');
        marker.innerHTML = spotIcon(point, 0).html;
        button.appendChild(marker);
      }
      const label = document.createElement('span');
      label.textContent = option.textContent;
      button.appendChild(label);
      button.className = 'ctl-filter-option';
      button.setAttribute('aria-current', String(option.selected));
      button.onclick = () => { sel.value = option.value; close(); sel.dispatchEvent(new Event('change')); syncFilterMenu(); trigger.focus(); };
      options.appendChild(button);
    });
    trigger.onclick = () => { options.hidden = !options.hidden; trigger.setAttribute('aria-expanded', String(!options.hidden)); if (!options.hidden) { const rect = trigger.getBoundingClientRect(); options.style.left = rect.left + 'px'; options.style.top = rect.bottom + 6 + 'px'; options.style.width = rect.width + 'px'; options.style.maxHeight = Math.max(80, Math.min(240, innerHeight - rect.bottom - 20)) + 'px'; options.showPopover(); } else if (options.matches(':popover-open')) options.hidePopover(); if (!options.hidden) (options.querySelector('[aria-current="true"]') || options.firstElementChild)?.focus(); };
    menu.onkeydown = event => {
      if (event.key === 'Escape') { close(); trigger.focus(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (options.hidden) { trigger.click(); return; }
        const buttons = Array.from(options.children);
        const index = buttons.indexOf(document.activeElement);
        buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    };
    menu.onfocusout = event => { if (!menu.contains(event.relatedTarget)) close(); };
    if (!menu.dataset.bound) { document.addEventListener('click', event => { if (!menu.contains(event.target)) { if (options.matches(':popover-open')) options.hidePopover(); options.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } }); menu.dataset.bound = '1'; }
  }
  // spotList 模組：左上角卡片直接列出可點擊的點位，取代點位下拉選單下拉選單（見上方 rebuildPersonFilter()）
  function renderSpotList(box) {
    const pts = effectiveSpots().sort((a, b) => a.num - b.num);
    box.style.display = '';
    box.innerHTML = '<div class="ctl-spot-list-heading">' + esc(t('spot_list_heading')) + ' <span class="ctl-spot-count">' + pts.length + '</span></div>' +
      pts.map(p =>
        '<button type="button" class="ctl-spot-list-item" data-num="' + p.num + '">' +
          (MOD('spotListMarkers') ? '<span class="ctl-list-marker" aria-hidden="true">' + spotIcon(p, 0).html + '</span>' : '') +
          '<span class="ctl-spot-list-label">' + spotNumLabel(p) + '</span>' +
          (p.area ? '<span class="ctl-spot-list-area">' + esc(p.area) + '</span>' : '') +
        '</button>'
      ).join('');
    box.querySelectorAll('.ctl-spot-list-item').forEach(btn => {
      btn.onclick = () => {
        const pt = effectiveSpots().find(p => p.num === +btn.dataset.num);
        if (pt) { emitHook('panelReset'); openPanel(pt); revealSpot(pt); }
      };
    });
  }

  // 類別名稱只供顯示；內部 key、篩選與樣式維持原值。
  function categoryDisplayName(item) {
    const label = typeof item.cat_label === 'string' ? item.cat_label.trim() : '';
    return label && !(item.cat === 'new' && ['new', '新增點位'].includes(label))
      ? label : String(META.title || '').trim();
  }

  /* ---------- legend ---------- */
  // 圖例的分類清單。用 effectiveSpots() 而非 SPOTS：訪客建立的點位可能帶了一個這張地圖
  // 原本沒有的分類（newspot.php 已把 cat_label／color 存進紀錄），不從這裡推導的話，
  // 那些點會畫在地圖上、圖例卻沒有對應的一格可以開關。投稿載入後會再跑一次。
  const urlCats = (params.get('cat') || '').split(',').map(s => s.trim()).filter(Boolean);
  const catDefaulted = {};   // ?cat= 的預設只對「第一次出現」的分類套用，不覆蓋使用者後來按過的開關
  function rebuildCats() {
    const seen = {};
    effectiveSpots().forEach(c => { if (c.cat && !seen[c.cat]) seen[c.cat] = { key: c.cat, label: categoryDisplayName(c), color: c.categoryColor }; });
    const order = (META && META.categoryOrder) || catOrder;
    CATS = order.filter(k => seen[k]).map(k => seen[k]);
    Object.keys(seen).forEach(k => { if (!CATS.find(c => c.key === k)) CATS.push(seen[k]); });
    // 分享／嵌入可帶 ?cat=key1,key2 只顯示指定主題／分類，其餘分類預設關閉
    if (urlCats.length) CATS.forEach(c => {
      if (catDefaulted[c.key]) return;
      catDefaulted[c.key] = true;
      if (!urlCats.includes(c.key)) active[c.key] = false;
    });
  }
  let openDirectoryCategory = null;
  function buildCategoryDirectory(directory) {
    const points = effectiveSpots().sort((a, b) => a.num - b.num);
    directory.replaceChildren();
    CATS.forEach((category, index) => {
      const section = document.createElement('div');
      const expanded = openDirectoryCategory === category.key;
      const listId = 'category-directory-' + index;
      const config = APP.categoryDirectory?.[category.key];
      const label = typeof config?.label === 'string' && config.label.trim() ? config.label : category.label;
      section.className = 'ctl-directory-section';
      section.innerHTML =
        '<button type="button" class="ctl-directory-toggle" aria-expanded="' + expanded + '" aria-controls="' + listId + '">' +
          '<span>' + esc(label) + '</span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>' +
        '<div class="ctl-directory-content" id="' + listId + '"' + (expanded ? '' : ' hidden') + '></div>';
      const toggle = section.querySelector('button');
      toggle.style.setProperty('--directory-color', category.color);
      const list = section.querySelector('.ctl-directory-content');
      const appendText = (tag, text) => {
        if (typeof text !== 'string' || !text.trim()) return;
        const element = document.createElement(tag);
        element.textContent = text;
        list.appendChild(element);
      };
      const appendPoints = groupPoints => {
        if (!groupPoints.length) return;
        const items = document.createElement('ul');
        items.className = 'ctl-directory-list';
        groupPoints.forEach(point => {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = spotName(point);
          button.onclick = () => { emitHook('panelReset'); openPanel(point); revealSpot(point); };
          item.appendChild(button);
          items.appendChild(item);
        });
        list.appendChild(items);
      };
      appendText('p', config?.description);
      const remaining = new Map(points.filter(point => point.cat === category.key).map(point => [point.num, point]));
      (Array.isArray(config?.groups) ? config.groups : []).forEach(group => {
        const groupPoints = (Array.isArray(group?.spots) ? group.spots : []).flatMap(num => {
          const point = remaining.get(num);
          if (!point) return [];
          remaining.delete(num);
          return [point];
        });
        if (!groupPoints.length) return;
        appendText('h3', group.title);
        appendText('p', group.description);
        appendPoints(groupPoints);
      });
      appendPoints([...remaining.values()]);
      toggle.onclick = () => {
        const expand = openDirectoryCategory !== category.key;
        const previous = directory.querySelector('.ctl-directory-toggle[aria-expanded="true"]');
        if (previous) {
          previous.setAttribute('aria-expanded', 'false');
          document.getElementById(previous.getAttribute('aria-controls')).hidden = true;
        }
        openDirectoryCategory = expand ? category.key : null;
        if (expand) {
          toggle.setAttribute('aria-expanded', 'true');
          list.hidden = false;
        }
      };
      directory.appendChild(section);
    });
  }
  function buildLegend() {
    const directory = document.getElementById('categoryDirectory');
    if (directory) {
      if (directory.classList.contains('ctl-exhibit-html')) {
        const labels = new Map(CATS.map(category => [category.key, category.label]));
        directory.querySelectorAll('[data-exhibit-category]').forEach(element => {
          const label = labels.get(element.dataset.exhibitCategory);
          if (label !== undefined) element.textContent = label;
        });
      } else {
        buildCategoryDirectory(directory);
      }
      return;
    }
    const legend = document.getElementById('legend'); if (!legend) return; legend.innerHTML = '';
    CATS.forEach(c => {
      const el = document.createElement('div'); el.className = 'chip' + (active[c.key] === false ? ' off' : '');
      el.innerHTML = '<span class="dot" style="background:' + esc(c.color) + '"></span>' + esc(c.label);
      el.setAttribute('role', 'button'); el.tabIndex = 0;
      el.setAttribute('aria-pressed', String(active[c.key] !== false));
      el.onclick = () => { active[c.key] = active[c.key] === false ? true : false; el.classList.toggle('off', active[c.key] === false); el.setAttribute('aria-pressed', String(active[c.key] !== false)); renderSpots(); renderContribLayer(); };
      el.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); el.click(); } };
      legend.appendChild(el);
    });
  }

  /* ---------- panel ---------- */
  let current = null, panelReturnFocus = null;
  // 使用者自己拖曳、縮放過地圖之後，就不再自動挪動地圖去避開卡片；每次開卡片重新計算
  let panelUserMoved = false, panelWatching = false, panelRevealFrame = 0;
  function watchPanelCoverage() {
    if (panelWatching || EMBED || BARE || !engine) return;
    panelWatching = true;
    const raw = engine.getRawMap && engine.getRawMap();
    if (raw && raw.on) raw.on('movestart', e => { if (e && e.originalEvent) panelUserMoved = true; });
    const panel = document.getElementById('panel');
    // 卡片內容（照片、投稿）載入後高度會變，原本沒蓋到的地標可能變成被蓋住
    if (panel && window.ResizeObserver) new ResizeObserver(() => {
      if (panelUserMoved || !current || !panel.classList.contains('open')) return;
      // 尺寸動畫途中每一格都會通知，等尺寸停下來才讓地圖移一次
      clearTimeout(panelRevealFrame);
      panelRevealFrame = setTimeout(() => { if (!panelUserMoved && current) revealSpot(current, true, true, deepZoom || undefined); }, 100);
    }).observe(panel);
  }
  // 手機底部卡片（點位卡、迷你列）升起時，左上卡的高度只到它的上緣：把上緣位置寫進 --sheet-top，
  // control-card.css 拿來限制左上卡的 max-height，內容超過就在卡片裡捲動，不會被底部卡片蓋住又捲不到。
  // 用版面尺寸推算（底部固定、高度已知），不讀進場動畫中的實際位置，拖曳時位移也不影響。
  function syncSheetTop() {
    const root = document.documentElement;
    if (!window.matchMedia(MOBILE_MQ).matches) { root.style.removeProperty('--sheet-top'); return; }
    let top = Infinity;
    const panel = document.getElementById('panel');
    if (panel && panel.classList.contains('open')) top = Math.min(top, window.innerHeight - (parseFloat(getComputedStyle(panel).bottom) || 0) - panel.offsetHeight);
    const mini = document.querySelector('.sound-mini:not([hidden])');
    if (mini) top = Math.min(top, window.innerHeight - (parseFloat(getComputedStyle(mini).bottom) || 0) - mini.offsetHeight);
    if (top === Infinity) root.style.removeProperty('--sheet-top');
    else root.style.setProperty('--sheet-top', Math.round(top) + 'px');
  }
  // 右上角按鈕群的寬度（語言、身分、嵌入等，隨功能與語言變動），展開的左上卡要讓開它
  function watchTopright() {
    const group = document.getElementById('topright');
    if (!group || !window.ResizeObserver) return;
    const sync = () => document.documentElement.style.setProperty('--topright-w', Math.ceil(group.getBoundingClientRect().width) + 'px');
    new ResizeObserver(sync).observe(group);
    sync();
  }
  function watchSheetTop() {
    if (EMBED || BARE) return;
    const panel = document.getElementById('panel');
    if (panel && window.ResizeObserver) new ResizeObserver(syncSheetTop).observe(panel);
    // 迷你列的出現與高度由聲音外掛改 body 的 class 與 --sound-mini-gap，跟著它們同步
    if (window.MutationObserver) new MutationObserver(syncSheetTop).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', syncSheetTop);
    syncSheetTop();
  }
  // 卡片蓋住的範圍（相對地圖容器的像素）。手機是底部卡片、電腦是右側卡片；用版面尺寸推算打開後的位置，
  // 不讀進場動畫中的實際位置。
  function panelCoverage() {
    const panel = document.getElementById('panel'), mapEl = document.getElementById('map');
    if (!panel || !mapEl) return null;
    const map = mapEl.getBoundingClientRect();
    const w = panel.offsetWidth, h = Math.min(panel.offsetHeight, window.innerHeight * 0.82);
    // 手機是貼底的卡片。不能讀 computed top 判斷：定位元素的 computed top 是換算後的像素，不會是 auto
    if (window.matchMedia(MOBILE_MQ).matches) return { map, rect: { x0: 0, y0: window.innerHeight - 10 - h - map.top, x1: map.width, y1: map.height } };
    const left = window.innerWidth - 14 - w - map.left;
    return { map, rect: { x0: left, y0: 0, x1: map.width, y1: map.height } };
  }
  // 打開卡片後，讓點位停在沒被卡片蓋住的區域中央。onlyIfCovered：點位本來就看得到就不動地圖
  // zoom：同時縮放到這個級別（深層連結剛進站用；之後再呼叫也要帶同一個值，否則會把進行中的縮放動畫停在半路）。回傳有沒有真的平移。
  function revealSpot(c, onlyIfCovered, auto, zoom) {
    if (EMBED || BARE || !engine || !c || !engine.projectPoint) return false;
    watchPanelCoverage();
    if (auto && panelUserMoved) return false;
    const cover = panelCoverage();
    if (!cover) return false;
    const r = cover.rect, m = cover.map, pad = 36;
    // 電腦版左上卡佔掉半個畫面高以上時，置中也要避開它
    const lc = document.getElementById('controls'), lr = lc && !lc.classList.contains('collapsed') && lc.getBoundingClientRect();
    const leftEdge = lr && r.x0 > 0 && lr.height > m.height / 2 ? Math.max(0, lr.right - m.left) : 0;
    const free = r.x0 > 0 ? { x0: leftEdge, y0: 0, x1: r.x0, y1: m.height } : { x0: 0, y0: 0, x1: m.width, y1: Math.max(0, r.y0) };
    if (free.x1 - free.x0 < 80 || free.y1 - free.y0 < 80) return false;
    if (onlyIfCovered && !zoom) {
      const pt = engine.projectPoint(c.lat, c.lon);
      if (pt && pt[0] >= 0 && pt[1] >= 0 && pt[0] <= m.width && pt[1] <= m.height && !(pt[0] > r.x0 - pad && pt[1] > r.y0 - pad)) return false;
    }
    const opts = { animate: true, offset: [(free.x0 + free.x1) / 2 - m.width / 2, (free.y0 + free.y1) / 2 - m.height / 2] };
    if (zoom) { opts.zoom = zoom; opts.duration = 0.9; }
    engine.panTo(c.lat, c.lon, opts);
    return true;
  }
  function openPanel(c) {
    if (!current || current.num !== c.num) panelUserMoved = false;   // 同一個點位重畫（例如換身分）不重設
    const panel = document.getElementById('panel');
    if (!panel.classList.contains('open')) panelReturnFocus = document.activeElement;
    panel.removeAttribute('inert'); panel.removeAttribute('aria-hidden');
    current = c;
    const cat = CATS.find(x => x.key === c.cat) || { label: '', color: '' };
    document.getElementById('panelCat').textContent = categoryDisplayName(c);
    document.getElementById('panelCat').style.color = c.marker_color ? c.color : cat.color; // 單點有自訂色時，類別字樣跟著這個顏色
    document.getElementById('panelTitle').textContent = spotTitle(c);
    document.getElementById('panelSub').innerHTML = spotSub(c);
    const panelWasOpen = document.getElementById('panel').classList.contains('open');
    document.getElementById('panel').classList.add('open');
    if (!panelWasOpen) emitHook('panelOpen');   // 從關閉到打開才通知，同一張卡重畫不算
    syncSheetTop();
    const peBtn = document.getElementById('spotEditBtn');
    if (peBtn) peBtn.style.display = (!EMBED && can('edit_spots')) ? '' : 'none';
    resetSpotEditor();
    renderNav(c);
    renderEntries();
    statSend('spot', c.num);
  }
  // 點投稿（地圖標記、?entry= 連結）：開啟它所屬點位的卡片並捲到那則投稿、短暫高亮。
  // 滿版檢視（燈箱）只由使用者在卡片上手動點開，不從標記或網址直接觸發——滿版沒有導航，網址帶進來也不該直接蓋滿畫面。
  // 音訊指向時邀請點擊播放，永遠不自動出聲。沒有所屬點位（item_num 空）時回傳 false，由呼叫端決定退路。
  function openEntryCard(e, opts) {
    if (!e || e.item_num == null) return false;
    const o = opts || {};
    const spot = effectiveSpots().find(p => p.num === e.item_num);
    if (!spot) return false;
    openPanel(spot);
    if (engine) { if (o.deepLink) deepLinkFocus(spot); else engine.panTo(spot.lat, spot.lon, { animate: true }); }
    requestAnimationFrame(() => {
      const card = document.querySelector('.entry[data-entry-id="' + CSS.escape(e.id) + '"]');
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('entry-highlight');
      const playBtn = card.querySelector('.audio-play-btn');
      if (playBtn) playBtn.classList.add('is-invited');
      setTimeout(() => card.classList.remove('entry-highlight'), o.highlightMs || 2400);
    });
    return true;
  }
  // 深層連結的縮放：目前縮放比目標小才拉近（已經夠近就不動，也不超過地圖的最大縮放）
  function deepLinkTargetZoom() {
    if (!engine || !engine.getZoom) return 0;
    const z = engine.getZoom(), maxZ = engine.getMaxZoom ? engine.getMaxZoom() : 19;
    const target = Math.min(DEEPLINK_ZOOM, maxZ);
    return z < target ? target : 0;
  }
  // 縮放到該地點，並避開卡片蓋住的區域（跟點點位時的 revealSpot 同一套）；卡片還量不到時退回單純平移＋縮放
  let deepZoom = 0, deepZoomTimer = 0;   // deepZoom：剛進站這幾秒內，卡片大小變動引起的重新定位都要帶同一個縮放，不然會把縮放動畫停在半路
  function deepLinkFocus(spot) {
    deepZoom = deepLinkTargetZoom();
    clearTimeout(deepZoomTimer); deepZoomTimer = setTimeout(() => { deepZoom = 0; }, 3500);
    if (!revealSpot(spot, false, false, deepZoom || undefined) && engine) {
      engine.panTo(spot.lat, spot.lon, deepZoom ? { animate: true, zoom: deepZoom, duration: 0.9 } : { animate: true });
    }
  }
  function closePanel() {
    const panel = document.getElementById('panel');
    if (panel.contains(document.activeElement)) {
      const target = panelReturnFocus?.isConnected && panelReturnFocus !== document.body && !panel.contains(panelReturnFocus) ? panelReturnFocus : document.getElementById('spotFilterTrigger');
      if (target) target.focus({ preventScroll: true });
    }
    panel.classList.remove('open'); panel.setAttribute('inert', ''); panel.setAttribute('aria-hidden', 'true');
    syncSheetTop();
    panelReturnFocus = null; resetSpotEditor(); closeNavMenu(); current = null; emitHook('panelReset');
  }

  /* ---------- 點位導航選單 ---------- */
  // 連結模板由伺服器提供（APP.nav.apps，見 api/navlinks.php）；這裡只套值、依平台過濾、排成選單。
  // 選項用一般 <a>：新分頁、長按複製與鍵盤操作都交給瀏覽器，geo: 之類的協定也直接交給系統挑軟體開啟。
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let navBox = null;
  function navApps() { return (((window.APP || {}).nav || {}).apps || []).filter(a => a.platform !== 'ios' || IS_IOS); }
  // 圖示 class 由伺服器資料提供（APP.nav.icon／apps[].icon），缺了就不畫圖示
  function navIcon(cls) { return cls ? '<i class="' + esc(cls) + '" aria-hidden="true"></i> ' : ''; }
  function navUrl(tpl, c) {
    const lat = +(+c.lat).toFixed(6), lon = +(+c.lon).toFixed(6);
    return String(tpl).replace(/\{lat\}/g, lat).replace(/\{lon\}/g, lon)
      .replace(/\{name\}/g, encodeURIComponent(spotTitle(c) || (lat + ',' + lon)));
  }
  function ensureNavBox() {
    if (navBox) return navBox;
    const editBtn = document.getElementById('spotEditBtn');
    if (!editBtn) return null;
    const row = document.createElement('div');
    row.className = 'p-actions';
    editBtn.parentNode.insertBefore(row, editBtn);
    const wrap = document.createElement('div');
    const navLabel = esc(t('nav_btn'));
    const icon = ((window.APP || {}).nav || {}).icon;
    wrap.innerHTML =
      '<button class="btn small p-nav-trigger" type="button" id="spotNavBtn" aria-haspopup="menu" aria-expanded="false" aria-controls="spotNavMenu" title="' + navLabel + '" aria-label="' + navLabel + '">' +
      (icon ? '<i class="' + esc(icon) + '" aria-hidden="true"></i>' : '') + '</button>';
    // menu 是 portal 到 document.body 的獨立節點，不是 row 的子樹，外側點擊判斷與鍵盤導覽都直接看 menu
    const menu = document.createElement('div');
    menu.className = 'p-nav-menu'; menu.id = 'spotNavMenu'; menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t('nav_menu_title'));
    document.body.appendChild(menu);
    row.appendChild(wrap);
    row.appendChild(editBtn);
    const btn = wrap.querySelector('#spotNavBtn');
    btn.onclick = () => { menu.classList.contains('open') ? closeNavMenu(true) : openNavMenu(); };
    menu.addEventListener('keydown', ev => {
      const items = [...menu.querySelectorAll('[role=menuitem]')];
      const i = items.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown') { ev.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[(i <= 0 ? items.length : i) - 1].focus(); }
    });
    document.addEventListener('click', ev => { if (!row.contains(ev.target) && !menu.contains(ev.target)) closeNavMenu(); });
    // 選單位置是量觸發鈕座標後寫死的 inline style，捲動或視窗尺寸一變就對不準，直接關掉比重新定位乾淨
    window.addEventListener('resize', () => closeNavMenu());
    document.addEventListener('scroll', () => closeNavMenu(), true);
    navBox = { row, wrap, btn, menu };
    return navBox;
  }
  function renderNav(c) {
    const box = ensureNavBox();
    if (!box) return;
    closeNavMenu();
    const ok = Number.isFinite(+c.lat) && Number.isFinite(+c.lon) && c.lat != null && c.lon != null && navApps().length > 0;
    box.wrap.style.display = ok ? '' : 'none';
    const editShown = document.getElementById('spotEditBtn').style.display !== 'none';
    box.row.querySelector('.spot-links')?.remove();
    const links = document.createElement('span'); links.className = 'spot-links';
    (Array.isArray(c.links) ? c.links : []).forEach(link => {
      let url; try { url = new URL(link.url); } catch { return; }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      const types = ['link', 'facebook', 'instagram', 'line', 'threads'];
      const icon = types.includes(link.icon) ? link.icon : 'link';
      const a = document.createElement('a'); a.className = 'btn small spot-link';
      a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.title = (icon === 'link' ? t('spot_link_label') : ({facebook:'Facebook',instagram:'Instagram',line:'LINE',threads:'Threads'})[icon]) + '：' + url.hostname; a.setAttribute('aria-label', a.title);
      a.innerHTML = '<i class="' + (icon === 'link' ? 'fa-solid fa-link' : 'fa-brands fa-' + icon) + '" aria-hidden="true"></i>';
      links.appendChild(a);
    });
    box.row.insertBefore(links, document.getElementById('spotEditBtn'));
    box.row.style.display = (ok || editShown || links.childElementCount) ? '' : 'none';
  }
  // 貼著觸發鈕定位：預設左對齊，右緣放不下才翻右對齊；下方放不下就翻到上面，兩軸都夾在視窗內
  function positionNavMenu() {
    const { btn, menu } = navBox;
    const r = btn.getBoundingClientRect();
    const margin = 8;
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let left = r.left;
    if (left + mw > window.innerWidth - margin) left = r.right - mw;
    left = Math.max(margin, Math.min(left, window.innerWidth - mw - margin));
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - margin) top = r.top - mh - 6;
    menu.style.left = left + 'px';
    menu.style.top = Math.max(margin, top) + 'px';
  }
  function openNavMenu() {
    if (!navBox || !current) return;
    const c = current;
    navBox.menu.innerHTML = navApps().map(a => {
      const url = navUrl(a.url, c), web = /^https?:/i.test(url);
      return '<a class="p-nav-item" role="menuitem" href="' + esc(url) + '"' + (web ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' +
        navIcon(a.icon) + esc(t(a.lang)) + '</a>';
    }).join('');
    navBox.menu.querySelectorAll('.p-nav-item').forEach(a => a.addEventListener('click', () => setTimeout(closeNavMenu, 0)));
    // 定位要用量到的實際尺寸：先用 visibility 量完再放開，避免選單從左上角 (0,0) 飛到點位的閃爍
    navBox.menu.style.visibility = 'hidden';
    navBox.menu.style.display = 'block';
    positionNavMenu();
    navBox.menu.style.visibility = '';
    requestAnimationFrame(() => navBox.menu.classList.add('open'));
    navBox.btn.setAttribute('aria-expanded', 'true');
    const first = navBox.menu.querySelector('.p-nav-item');
    if (first) first.focus();
  }
  // 回傳是否真的關了一個開著的選單，讓 Esc 可以「先關選單、不順便關面板」
  function closeNavMenu(refocus) {
    if (!navBox || !navBox.menu.classList.contains('open')) return false;
    navBox.menu.classList.remove('open');
    navBox.menu.style.display = 'none';
    navBox.btn.setAttribute('aria-expanded', 'false');
    if (refocus) navBox.btn.focus();
    return true;
  }
  // 電腦版：點位卡片在「預設寬度」與「接近全螢幕的大卡片」之間切換（狀態保留到下次開啟）
  // 寬度用 Web Animations 補間，動畫期間內部排版固定在最終寬度（#panel.is-resizing，見 spot-panel.css）：
  // 只有外框在長大或縮小，內容（照片牆、聲音區塊的欄數）一次排好，不會在動畫中途換欄而跳動。
  let panelMorph = null;
  function togglePanelSize() {
    const p = document.getElementById('panel');
    let w0 = p.getBoundingClientRect().width;
    if (panelMorph) { const m = panelMorph; panelMorph = null; m.onfinish = m.oncancel = null; m.cancel(); }   // 動畫途中又按：從目前寬度接著走
    p.classList.add('is-resizing');
    const wide = p.classList.toggle('wide');
    const w1 = p.getBoundingClientRect().width;
    const btn = p.querySelector('.p-expand');
    if (btn) {
      btn.title = t(wide ? 'collapse_panel' : 'expand_panel');
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = '<i class="fa-solid ' + (wide ? 'fa-down-left-and-up-right-to-center' : 'fa-up-right-and-down-left-from-center') + '" aria-hidden="true"></i>';
    }
    // 結束後觸發 resize，讓卡片內的迷你地圖重算尺寸
    const finish = () => { p.classList.remove('is-resizing'); p.style.removeProperty('--panel-inner-w'); window.dispatchEvent(new Event('resize')); };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !p.animate || Math.abs(w1 - w0) < 1) { finish(); return; }
    p.style.setProperty('--panel-inner-w', p.clientWidth + 'px');
    const anim = p.animate([{ width: w0 + 'px' }, { width: w1 + 'px' }], { duration: 300, easing: 'cubic-bezier(.2, .75, .3, 1)' });
    panelMorph = anim;
    anim.onfinish = anim.oncancel = () => { if (panelMorph === anim) panelMorph = null; finish(); };
  }
  function resetSpotEditor() {
    const el = document.getElementById('spotEditor');
    if (!el) return;
    const p = el._picker; if (p) p.destroy();
    el._picker = null; el.style.display = 'none'; el.innerHTML = '';
  }
  // 點位（椅子）位置微調面板：僅管理者可見，比照 buildPhotoEditorPanel 的迷你地圖模式，
  // 但不需要留言/關聯點位欄位，多了「還原初始位置」讓管理者在儲存前能隨時退回起點的原始座標。
  function toggleSpotEditor() {
    const el = document.getElementById('spotEditor');
    if (!el || !current) return;
    if (el.style.display !== 'none') { resetSpotEditor(); return; }
    el.style.display = 'block';
    const c = current;
    const lat0 = c.lat, lon0 = c.lon;
    el.innerHTML =
      '<label class="spot-editor-field"><span>' + esc(t('spot_name_label')) + ' <span class="req">*</span></span><input type="text" class="spot-editor-name" maxlength="80" required value="' + esc(spotName(c)) + '"></label>' +
      '<label class="spot-editor-field">' + esc(t('newspot_cat_label')) + '<select class="spot-editor-cat">' +
      CATS.map(x => '<option value="' + esc(x.key) + '">' + esc(x.label) + '</option>').join('') + '<option value="">' + esc(t('newspot_cat_new')) + '</option></select></label>' +
      '<div class="row spot-editor-newcat" hidden><input type="text" class="spot-editor-catlabel" maxlength="30" aria-label="' + esc(t('newspot_cat_name_placeholder')) + '" placeholder="' + esc(t('newspot_cat_name_placeholder')) + '">' +
      '<input type="color" class="spot-editor-catcolor" value="#7A7F87" aria-label="' + esc(t('newspot_cat_color')) + '"></div>' +
      '<label>' + esc(t('spot_marker_color')) + ' <input type="color" class="spot-editor-color" value="' + esc(c.color) + '"></label><label><input type="checkbox" class="spot-editor-inherit-color"' + (c.marker_color ? '' : ' checked') + '> ' + esc(t('spot_marker_inherit')) + '</label>' +
      '<div class="mini spot-editor-mini"></div><div class="spot-links-editor"><div class="spot-link-rows"></div><button type="button" class="btn small add-spot-link">' + esc(t('spot_link_add')) + '</button></div>' +
      '<div class="row">' +
      '<button class="btn small spot-editor-revert" type="button">' + esc(t('reset_location_btn')) + '</button>' +
      '<button class="btn small spot-editor-cancel" type="button">' + esc(t('cancel')) + '</button>' +
      '<button class="btn primary small spot-editor-save" type="button">' + esc(t('save_spot_btn')) + '</button>' +
      '<span class="status spot-editor-status"></span></div>';
    const catSel = el.querySelector('.spot-editor-cat');
    catSel.value = c.cat;
    catSel.onchange = () => { el.querySelector('.spot-editor-newcat').hidden = catSel.value !== ''; };
    catSel.onchange();
    const rows = el.querySelector('.spot-link-rows');
    const addButton = el.querySelector('.add-spot-link');
    function addLink(value = {}) {
      value = value && typeof value === 'object' ? value : {};
      const row = document.createElement('div'); row.className = 'spot-link-row';
      row.innerHTML = '<select aria-label="' + esc(t('spot_link_icon')) + '"><option value="link">' + esc(t('spot_link_label')) + '</option><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="line">LINE</option><option value="threads">Threads</option></select><input type="url" placeholder="https://" aria-label="' + esc(t('spot_link_url')) + '"><button type="button" class="btn small" aria-label="' + esc(t('spot_link_remove')) + '">×</button>';
      row.querySelector('select').value = ['link','facebook','instagram','line','threads'].includes(value.icon) ? value.icon : 'link'; row.querySelector('input').value = value.url || '';
      row.querySelector('button').onclick = () => { row.remove(); addButton.disabled = false; }; rows.appendChild(row); addButton.disabled = rows.children.length >= 30;
    }
    (Array.isArray(c.links) ? c.links : []).slice(0, 30).forEach(addLink);
    addButton.onclick = () => { if (rows.children.length < 30) { addLink(); rows.lastElementChild.querySelector('input').focus(); } };
    const colorInput = el.querySelector('.spot-editor-color');
    const inheritColor = el.querySelector('.spot-editor-inherit-color');
    colorInput.disabled = inheritColor.checked;
    inheritColor.onchange = () => { colorInput.disabled = inheritColor.checked; };
    const miniDiv = el.querySelector('.spot-editor-mini');
    const picker = engine.createMiniPicker(miniDiv, { lat: lat0, lon: lon0, zoom: 17 });
    el._picker = picker;
    const state = { lat: lat0, lon: lon0 };
    picker.onChange(pos => { state.lat = pos.lat; state.lon = pos.lon; });

    el.querySelector('.spot-editor-revert').onclick = () => {
      picker.setPosition({ lat: c.origLat, lon: c.origLon }, { pan: true });
      state.lat = c.origLat; state.lon = c.origLon;
    };
    el.querySelector('.spot-editor-cancel').onclick = () => resetSpotEditor();
    el.querySelector('.spot-editor-save').onclick = () => savePositionEdit(c, state, el);
  }
  async function savePositionEdit(orig, state, panel) {
    const btn = panel.querySelector('.spot-editor-save'); const status = panel.querySelector('.spot-editor-status');
    btn.disabled = true; status.textContent = t('saving');
    try {
      const links = [...panel.querySelectorAll('.spot-link-row')].map(row => ({ icon: row.querySelector('select').value, url: row.querySelector('input').value.trim() })).filter(link => link.url);
      // 名稱與分類有改才送，版本紀錄只記實際動到的欄位
      const extra = {};
      const title = panel.querySelector('.spot-editor-name').value.trim();
      if (!title) throw new Error(t('newspot_need_title'));
      if (title !== spotName(orig)) extra.title = title;
      const cat = panel.querySelector('.spot-editor-cat').value;
      if (!cat) {
        const label = panel.querySelector('.spot-editor-catlabel').value.trim();
        if (label) Object.assign(extra, { cat: 'c-' + Math.random().toString(36).slice(2, 8), cat_label: label, color: panel.querySelector('.spot-editor-catcolor').value });
      } else if (cat !== orig.cat) extra.cat = cat;
      await submitSpotEdit(orig.num, { ...extra, lat: state.lat, lon: state.lon, links, marker_color: panel.querySelector('.spot-editor-inherit-color').checked ? '' : panel.querySelector('.spot-editor-color').value });
      resetSpotEditor();
    } catch (err) {
      status.textContent = t('save_failed', { err: err.message });
      btn.disabled = false;
    }
  }
  // 點位寫入後重算：目前開著的點位面板換成最新有效狀態（標題、副標、說明區）
  function refreshCurrentSpot(itemNum) {
    const updated = effectiveSpots().find(p => p.num === itemNum);
    if (!updated) return;
    current = updated;
    document.getElementById('panelTitle').textContent = spotTitle(updated);
    document.getElementById('panelSub').innerHTML = spotSub(updated);
    renderNav(updated);
    renderEntries();
  }
  // 寫入點位版本（editspot.php）：座標、選填的 links 與 name，
  // 沒帶的欄位沿用目前有效值。身分靠 csrf，權限是 edit_spots，不是投稿的 owner/code/ctoken 那一套。
  async function submitSpotEdit(itemNum, fields) {
    const fd = new FormData();
    fd.append('project', PROJECT);
    fd.append('item_num', itemNum);
    fd.append('name', fields.name || displayName());
    if (APP.csrf) fd.append('csrf', APP.csrf);
    ['lat', 'lon'].forEach(k => { if (fields[k] !== undefined && fields[k] !== null) fd.append(k, fields[k]); });
    if (fields.marker_color !== undefined) fd.append('marker_color', fields.marker_color);
    if (fields.links !== undefined) fd.append('links', JSON.stringify(fields.links));
    ['title', 'cat', 'cat_label', 'color'].forEach(k => { if (fields[k] !== undefined) fd.append(k, fields[k]); });
    const res = await fetch(apiUrl('editspot'), { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({ error: 'HTTP ' + res.status }));
    if (!res.ok || j.error) throw new Error(j.error || ('HTTP ' + res.status));
    CONTRIB.push(j.item);
    renderSpots(); renderContribLayer(); rebuildPersonFilter();
    refreshCurrentSpot(itemNum);
    return j.item;
  }
  // 點位內容的整體儲存（api/spotcontent.php，權限 edit_spots，跟 submitSpotEdit() 同一組）：一次送出整份
  // 區塊清單，產生一個版本、一個編輯者。opts：
  //   blocks   依顯示順序的區塊陣列；既有區塊帶 id（伺服器只採用 comment），新聲音區塊沒有 id、file 填 media_N
  //   files    { media_N: [blob, 檔名] }，跟 blocks 裡的 file 對應
  //   baseRev  進入編輯時的 spot.contentRev；別人在這之間改過內容，伺服器回 409（err.status），草稿由呼叫端保留
  async function saveSpotContent(itemNum, opts) {
    const fd = new FormData();
    fd.append('project', PROJECT);
    fd.append('item_num', itemNum);
    fd.append('op', 'save');
    fd.append('name', opts.name || displayName());
    if (APP.csrf) fd.append('csrf', APP.csrf);
    if (opts.baseRev) fd.append('base_rev', opts.baseRev);
    fd.append('blocks', JSON.stringify(opts.blocks || []));
    const files = opts.files || {};
    const kindOf = {};
    (opts.blocks || []).forEach(b => { if (b.file) kindOf[b.file] = b.kind; });
    checkUploadSize(Object.keys(files).map(k => ({ blob: files[k][0], kind: kindOf[k] })));
    for (const k in files) fd.append(k, files[k][0], files[k][1]);
    const res = await fetch(apiUrl('spotcontent'), { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) throw uploadError(res, j);
    // 回應只帶內容與版本資訊，這裡補成一筆修訂紀錄（跟 store 內的鏈結欄位一致）放進 CONTRIB
    const it = j.item, origin = effectiveSpots().find(p => p.num === itemNum);
    if (origin && it.content_rev && it.content_rev !== origin.contentRev) {
      CONTRIB.push({ id: it.content_rev, project: PROJECT, kind: 'spot', edit_of: origin.id, content: it.content, name: it.name, created_at: it.created_at });
    }
    // content 會改變地圖標記要不要顯示音訊脈動，跟一般投稿不一樣要重算 audioSpots（見 recount()）
    recount(); renderSpots();
    refreshCurrentSpot(itemNum);
    return j.item;
  }
  // 出處與授權附註（引用外部來源時填的 source_url／source_license），放在該區塊下方
  function sourceLineHtml(item) {
    if (!item || !item.source_url) return '';
    let host = item.source_url;
    try { host = new URL(item.source_url).host || host; } catch (e) {}
    const lic = item.source_license === 'cc-by' ? 'CC BY' : (item.source_license === 'cc0' ? 'CC0' : '');
    return '<div class="story-source">' + esc(t('field_source_label')) + '：<a href="' + esc(item.source_url) + '" target="_blank" rel="noopener">' + esc(host) + '</a>' +
      (lic ? '<span class="story-source-lic">' + lic + '</span>' : '') + '</div>';
  }
  // 點位內容區塊（content 陣列，見 api/spotcontent.php）的算繪器註冊表：區塊的 kind 對應一個 handler，
  // 核心依序把每個區塊交給它畫，新增型別不必動核心。handler 欄位：
  //   valid(item)          這一項能不能顯示（例如音訊要有檔案）
  //   bodyHtml(item, spot) 區塊主體 HTML
  //   footHtml(item, spot) 選填，主體下方的附註
  //   standalone           選填，true＝點位只有這一個區塊時不畫「點位故事」標題，單獨成為說明區主體
  //   audible              選填，true＝地圖標記要顯示聲音脈動（見 recount()）
  //   summary(item)        選填，歷史版本列表用的純文字摘要
  //   wire(el, spot, item) 選填，區塊畫好後綁事件
  const spotContentTypes = {};
  function registerSpotContent(kind, def) { spotContentTypes[kind] = def; }
  const spotContentDef = (item) => (item && spotContentTypes[item.kind]) || null;
  // 目前有效 content 裡有註冊、可顯示的區塊（依序）
  const spotBlocks = (spot) => (spot.content || []).filter(c => { const d = spotContentDef(c); return d && d.valid(c); });
  // 文字區塊：伺服器算好的 html（Markdown 轉出、已逸出）直接使用；沒有時退回純文字，換行靠 .story-body 的 pre-wrap
  registerSpotContent('text', {
    valid: (c) => !!(c.html || c.comment),
    bodyHtml: (c) => c.html ? '<div class="story-body sc-md">' + c.html + '</div>' : '<div class="story-body sc-plain">' + esc(c.comment) + '</div>',
    summary: (c) => String(c.comment || ''),
  });
  // 音訊：大播放鍵＋進度條的自訂播放器（不用瀏覽器原生介面），錄音當時附的文字說明（如果有）放在播放器下方
  registerSpotContent('audio', {
    standalone: true, audible: true,
    valid: (c) => !!c.media,
    // c.thumb 有值就把這段錄音的封面網址記在 data-cover，由播放器插件拿去畫標題列／中卡／迷你列的封面
    // （說明區本身不再放一張大圖，避免跟地點內文的海報重複）
    bodyHtml: (c) => '<div class="story-body"' + (c.thumb ? ' data-cover="' + esc(entryThumbUrl(c) || '') + '"' : '') + '>' +
      audioPlayerHtml(mediaFullUrl(c), c.duration, { big: true }) +
      (c.comment ? '<div class="story-caption">' + esc(c.comment) + '</div>' : '') + '</div>',
    footHtml: (c) => sourceLineHtml(c),
    summary: (c) => String(c.comment || ''),
    wire: (el, spot) => wireAudioPlayer(el, spot.num),
  });
  // 照片：縮圖用伺服器附的 thumb_url，點擊用 photo_url 走現有燈箱（燈箱吃投稿形狀的資料，這裡補上署名與時間）
  registerSpotContent('photo', {
    valid: (c) => !!c.photo,
    bodyHtml: (c) => '<div class="story-body"><button type="button" class="sc-photo-open" aria-label="' + esc(t('view_large_photo')) + '"><img class="sc-photo-img" loading="lazy" src="' +
      esc(c.thumb_url || photoThumbUrl(c)) + '" alt="' + esc(c.comment || '') + '"></button>' +
      (c.comment ? '<div class="story-caption">' + esc(c.comment) + '</div>' : '') + '</div>',
    footHtml: (c) => sourceLineHtml(c),
    summary: (c) => String(c.comment || ''),
    wire: (el, spot, item) => {
      const vs = spot.contentVersions || [], last = vs[vs.length - 1] || {};
      el.querySelector('.sc-photo-open').onclick = () =>
        openLightbox({ kind: 'photo', spotBlock: true, item_num: spot.num, photo: item.photo, thumb: item.thumb, comment: item.comment, name: last.name, created_at: last.created_at }, item.photo_url || photoFullUrl(item));
    },
  });
  // 說明區只署名一次：最新一個內容版本的編輯者與時間（內容是整體編輯，沒有各區塊各自的作者）
  function contentBylineHtml(spot) {
    if (!MOD('spotByline')) return '';
    const vs = spot.contentVersions || [];
    const last = vs[vs.length - 1] || { name: spot.addedBy, created_at: spot.addedAt };
    if (!last.name) return '';
    return '<div class="story-by entry-byline-text">' + esc(bylineText('spot', last.name, last.created_at)) + '</div>';
  }
  function addFeaturedStar(card, entry) {
    const editable = !EMBED && can('manage_contrib');
    if (!editable && entry.featured !== true) return;
    const star = document.createElement(editable ? 'button' : 'span');
    star.className = 'entry-featured-star';
    const color = /^#[0-9a-f]{6}$/i.test(META.featuredColor || '') ? META.featuredColor : '#d6a52a';
    star.style.setProperty('--featured-color', color);
    star.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2.5 15 8.7 21.8 9.7 16.9 14.5 18 21.3 12 18.1 6 21.3 7.1 14.5 2.2 9.7 9 8.7Z"/></svg>';
    if (editable) star.type = 'button'; else star.setAttribute('role', 'img');
    const update = () => {
      const selected = entry.featured === true;
      star.classList.toggle('is-featured', selected);
      const label = editable ? (selected ? t('featured_unset') : t('featured_set')) : t('featured_entry');
      star.title = label; star.setAttribute('aria-label', label);
      if (editable) star.setAttribute('aria-pressed', String(selected));
    };
    update();
    if (editable) star.addEventListener('click', async ev => {
      ev.stopPropagation();
      star.disabled = true;
      try {
        const fd = new FormData();
        fd.append('project', PROJECT); fd.append('id', entry.id);
        fd.append('featured', entry.featured === true ? '0' : '1');
        if (APP.csrf) fd.append('csrf', APP.csrf);
        const res = await fetch(apiUrl('featureentry'), { method: 'POST', body: fd });
        const result = await res.json();
        if (!res.ok || !result.ok) throw new Error(result.error || '儲存失敗');
        const original = CONTRIB.find(row => row.id === entry.id);
        if (original) original.featured = result.featured;
        entry.featured = result.featured;
        update();
        renderSpots(); renderContribLayer();
      } catch (error) { notifyError(error.message || t('save_failed', { err: '' }).replace(/[：:]\s*$/, '')); }
      finally { star.disabled = false; }
    });
    card.appendChild(star);
  }

  // 保留 Markdown 原有標題樣式，讓嵌入片段的閱讀層級接續點位標題。
  function contentHeadingLevels(root, base) {
    root.querySelectorAll('.sc-md').forEach(block => {
      const headings = [...block.querySelectorAll('h1,h2,h3,h4,h5,h6')];
      if (!headings.length) return;
      const firstLevel = Math.min(...headings.map(heading => Number(heading.tagName[1])));
      let previous = base - 1;
      headings.forEach(heading => {
        const level = Math.min(6, previous + 1, base + Number(heading.tagName[1]) - firstLevel);
        heading.setAttribute('aria-level', String(level)); previous = level;
      });
    });
  }

  function renderEntries() {
    if (!current) return;
    const box = document.getElementById('entries');
    // 重繪前先暫停舊的播放器：光把節點丟掉不保證觸發 pause 事件，標記的播放脈衝會卡住不消失
    box.querySelectorAll('audio').forEach(el => { try { el.pause(); } catch (err) {} });
    box.innerHTML = '';
    const entries = effectiveEntries().filter(e => e.item_num === current.num && photoFilters.every(f => f(e, current))).sort((a, b) => tv(a) - tv(b));

    // 點位內容區塊依序渲染，沒有可顯示內容時顯示空狀態。
    const blocks = spotBlocks(current);
    const versions = current.contentVersions || [];
    const story = document.createElement('div'); story.className = 'story';
    story.innerHTML =
      '<div class="sc-list">' + (blocks.length ? '' : '<div class="story-body"><span class="sc-empty">' + esc(t('story_empty')) + '</span></div>') + '</div>' +
      (blocks.length ? contentBylineHtml(current) : '') +
      '<div class="story-actions" id="storyActions">' +
      (!EMBED && MOD('spotHistory') && versions.length > 1 ? '<button class="btn small" id="histBtn" type="button" title="' + esc(t('history_versions', { n: versions.length })) + '" aria-label="' + esc(t('history_versions', { n: versions.length })) + '"><i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i></button>' : '') +
      '</div><div id="descHistory" style="display:none"></div>';
    const list = story.querySelector('.sc-list');
    blocks.forEach(item => {
      const def = spotContentDef(item);
      const el = document.createElement('div');
      el.className = 'sc-block sc-block-' + item.kind;
      if (item.id) el.dataset.blockId = item.id;
      el.innerHTML = def.bodyHtml(item, current) + (def.footHtml ? def.footHtml(item, current) : '');
      list.appendChild(el);
      if (def.wire) def.wire(el, current, item);
      if (!EMBED && item.kind === 'audio' && item.id) el.appendChild(blockLinkButton(current.id, item.id));
    });
    box.appendChild(story);
    const hb = story.querySelector('#histBtn'); if (hb) hb.onclick = () => toggleHistory(versions);

    // 插件掛勾點：讓插件（例如上傳、依序探索）在照片牆前面插入自己的提示區塊或按鈕（如「上傳照片到這個點」「僅顯示 X 的照片・顯示全部」）
    entriesHintFns.forEach(fn => { const el = fn(current); if (el) box.appendChild(el); });

    // 投稿牆：每一筆投稿一律出現在這裡
    const gwrap = document.createElement('div');
    gwrap.className = 'gallery';   // 大卡片模式時靠這個 class 排成多欄
    if (!entries.length && MOD('upload') && (APP.gated || APP.contributionAccess?.open)) gwrap.innerHTML = '<div class="sc-empty" style="margin-top:12px">' + esc(t('photos_empty')) + '</div>';
    entries.forEach(e => {
      const d = document.createElement('div'); d.className = 'entry entry-kind-' + kindOf(e); d.dataset.entryId = e.id;
      const alt = esc(e.comment || (current.chair || current.theme || t('contrib_photo_alt')));
      const canEdit = canEditEntry(e);
      // 只有預覽區依型別換掉，底下的 meta／編輯／刪除／歷史四段所有型別完全共用
      d.innerHTML = entryPreviewHtml(e, alt) + '<div class="meta">' + entryBylineHtml(e) +
        (e.comment ? (['text', 'photo'].includes(kindOf(e)) && e.html ? '<div class="txt sc-md">' + e.html + '</div>' : '<div class="txt">' + esc(e.comment) + '</div>') : '') +
        '<div class="entry-footer"><span class="entry-link-actions"></span><div class="entry-actions">' +
        (canEdit ? '<button class="btn small entry-icon-action edit-btn" type="button" title="' + esc(t('edit')) + '" aria-label="' + esc(t('edit')) + '"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>' : '') +
        (!EMBED && MOD('entryHistory') && e.editHistory && e.editHistory.length > 1 ? '<button class="btn small entry-icon-action entry-history-btn" type="button" title="' + esc(t('history_versions', { n: e.editHistory.length })) + '" aria-label="' + esc(t('history_versions', { n: e.editHistory.length })) + '"><i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i></button>' : '') +
        (!EMBED && isMine(e) ? '<button class="btn small danger entry-icon-action entry-delete-btn" type="button" title="' + esc(t('delete')) + '" aria-label="' + esc(t('delete')) + '"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>' : '') + '</div>' + entryLicenseHtml(e) + '</div>' +
        '</div><div class="photo-editor" style="display:none"></div><div class="photo-history" style="display:none"></div>';
      addFeaturedStar(d, e);
      const open = d.querySelector('.entry-preview-open');   // 文字與音訊沒有這個元素：文字不開燈箱，音訊直接在卡片上聽
      if (open) {
        open.onclick = () => openLightbox(e);
        open.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openLightbox(e); } };
      }
      if (d.querySelector('.audio-player')) wireAudioPlayer(d, e.item_num);
      const del = d.querySelector('.entry-delete-btn'); if (del) del.onclick = () => deleteEntry(e.id);
      const edbtn = d.querySelector('.edit-btn'); if (edbtn) edbtn.onclick = () => togglePhotoEditor(e, d);
      const hbtn = d.querySelector('.entry-history-btn'); if (hbtn) hbtn.onclick = () => togglePhotoEditHistory(e, d);
      const actions = d.querySelector('.entry-actions');
      if (actions) entryActionFns.forEach(fn => { const el = fn(e); if (el) (el.dataset.entryLink ? d.querySelector('.entry-link-actions') : actions).appendChild(el); });
      const footer = d.querySelector('.entry-footer');
      if (footer) footer.insertBefore(citationButton(e), footer.querySelector('.entry-license'));
      gwrap.appendChild(d);
    });
    box.appendChild(gwrap);
    contentHeadingLevels(box, 3);
  }
  // 聲音區塊的分享連結：?spot=<spotId>&block=<id>（舊連結的 num 仍可開啟），進站時由 boot() 展開點位並標出這個聲音。
  // 網址形式沿用 share-link 插件（origin + base + 專案 ID），這裡不依賴該插件。
  function blockLinkButton(spotRef, blockId) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn small sc-block-link';
    b.title = t('copy_link'); b.setAttribute('aria-label', t('copy_link'));
    b.innerHTML = '<i class="fa-solid fa-link" aria-hidden="true"></i>';
    b.onclick = async () => {
      const url = location.origin + window.APP.base + PROJECT + '?spot=' + encodeURIComponent(spotRef) + '&block=' + encodeURIComponent(blockId);
      try { await navigator.clipboard.writeText(url); } catch (e) { }
      b.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i>';
      b.title = t('copied');
      setTimeout(() => { b.innerHTML = '<i class="fa-solid fa-link" aria-hidden="true"></i>'; b.title = t('copy_link'); }, 2000);
    };
    return b;
  }
  // 卡片牆的預覽區。`.entry-preview-open` 是「點了會開燈箱」的標記，只有需要放大／播放的型別才給。
  function entryPreviewHtml(e, alt) {
    const def = kindDef(e);
    const dur = e.duration ? '<span class="audio-duration">' + esc(fmtDur(e.duration)) + '</span>' : '';
    if (def.box === 'image') {
      return '<img class="entry-preview-open" src="' + esc(entryThumbUrl(e) || '') + '" loading="lazy" decoding="async" alt="' + alt + '" role="button" aria-haspopup="dialog" tabindex="0">';
    }
    if (def.box === 'video') {
      // 只鋪封面圖不放 <video>：一個點位可能有十幾則投稿，全部掛播放器等於同時開十幾條連線
      const poster = entryThumbUrl(e);
      return '<div class="entry-preview entry-preview-video entry-preview-open" role="button" tabindex="0" aria-label="' + alt + '">' +
        (poster
          ? '<img src="' + esc(poster) + '" loading="lazy" decoding="async" alt="' + alt + '">'
          : '<div class="entry-preview-blank"><i class="fa-solid ' + def.icon + '"></i></div>') +
        '<span class="audio-play"><i class="fa-solid fa-play"></i></span>' + dur + '</div>';
    }
    if (def.box === 'audio') {
      // 音訊反過來：沒有東西好放大，直接在卡片上聽最省事
      return '<div class="entry-preview entry-preview-audio">' + audioPlayerHtml(entryFullUrl(e), e.duration) + '</div>';
    }
    return '';   // 文字投稿沒有預覽區，內容就是底下 meta 裡的 .txt
  }
  // 自訂音訊播放器：大顆播放鍵＋進度條，不用瀏覽器原生介面（沒有音量／速度／下載等雜項設定）。
  // 卡片牆與說明區的主要聲音內容共用同一個元件；headless 的 <audio> 仍吃 preload=none，捲過不會下載。
  function audioPlayerHtml(src, dur, opts) {
    opts = opts || {};
    return '<div class="audio-player' + (opts.big ? ' audio-player-lg' : '') + '">' +
      '<audio preload="none" src="' + esc(src || '') + '"></audio>' +
      '<button class="audio-play-btn audio-player-btn" type="button" aria-label="' + esc(t('play_audio_btn')) + '"><i class="fa-solid fa-play"></i></button>' +
      '<div class="audio-player-main">' +
        '<div class="audio-player-bar"><div class="audio-player-fill"></div></div>' +
        '<div class="audio-player-time"><span class="audio-player-cur">0:00</span><span class="audio-player-dur">' + esc(dur ? fmtDur(dur) : '') + '</span></div>' +
      '</div></div>';
  }
  // 幫一顆 .audio-player 接上互動：播放鍵切換、進度條點擊／拖曳定位、目前時間更新；
  // itemNum 有給值時順便接上 bindAudioPlayState()，讓地圖標記的播放脈衝對這顆播放器也生效。
  function wireAudioPlayer(root, itemNum) {
    const wrap = root.querySelector('.audio-player'); if (!wrap) return;
    const audio = wrap.querySelector('audio');
    const btn = wrap.querySelector('.audio-player-btn');
    const icon = btn.querySelector('i');
    const bar = wrap.querySelector('.audio-player-bar');
    const fill = wrap.querySelector('.audio-player-fill');
    const curEl = wrap.querySelector('.audio-player-cur');
    const durEl = wrap.querySelector('.audio-player-dur');
    btn.onclick = () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
    audio.addEventListener('play', () => { icon.className = 'fa-solid fa-pause'; btn.classList.remove('is-invited'); });
    audio.addEventListener('pause', () => { icon.className = 'fa-solid fa-play'; });
    audio.addEventListener('ended', () => { icon.className = 'fa-solid fa-play'; });
    audio.addEventListener('timeupdate', () => {
      if (audio.duration) fill.style.setProperty('--progress', Math.min(1, audio.currentTime / audio.duration));
      curEl.textContent = fmtDur(audio.currentTime);
    });
    audio.addEventListener('loadedmetadata', () => { if (!durEl.textContent && audio.duration) durEl.textContent = fmtDur(audio.duration); });
    let dragging = false;
    const seek = (clientX) => {
      const r = bar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      if (!audio.duration) return;
      audio.currentTime = ratio * audio.duration;
      fill.style.setProperty('--progress', ratio);
      curEl.textContent = fmtDur(audio.currentTime);
    };
    bar.addEventListener('pointerdown', ev => { dragging = true; bar.setPointerCapture(ev.pointerId); seek(ev.clientX); });
    bar.addEventListener('pointermove', ev => { if (dragging) seek(ev.clientX); });
    bar.addEventListener('pointerup', () => { dragging = false; });
    bar.addEventListener('pointercancel', () => { dragging = false; });
    if (itemNum != null) bindAudioPlayState(audio, itemNum);
    // 只通知狀態，展區聲波等顯示端自己接；操作仍在這個播放器
    const tell = playing => { const blk = audio.closest('.sc-block'); document.dispatchEvent(new CustomEvent('souliong:audio', { detail: { audio, playing, block: blk && blk.dataset.blockId } })); };
    audio.addEventListener('play', () => tell(true));
    audio.addEventListener('pause', () => tell(false));
    audio.addEventListener('ended', () => tell(false));
    return audio;
  }
  const tv = (e) => new Date(e.photo_time || e.created_at).getTime() || 0;
  function spotColorOf(num) { const p = SPOTS.find(x => x.num === num); return p ? p.color : '#888'; }

  // 編輯照片的留言/關聯點位/定位共用的面板內容建構（原始照片檔案本身不可更換）。
  // opts.onCancel / opts.onSaved 讓呼叫端（照片卡片 vs. 單張檢視）各自決定取消/儲存完成後要做什麼。
  function buildPhotoEditorPanel(e, panel, opts) {
    opts = opts || {};
    panel.innerHTML =
      '<textarea class="photo-editor-comment"' + (['text', 'photo'].includes(kindOf(e)) ? ' data-preview="md"' : '') + ' placeholder="' + esc(t('write_something_placeholder')) + '">' + esc(e.comment || '') + '</textarea>' +
      '<label class="contrib-card-label">' + esc(t('related_spot_label')) + '</label>' +
      '<select class="photo-editor-spot"></select>' +
      '<div class="mini photo-editor-mini"></div>' +
      '<div class="loc photo-editor-location"></div>' +
      '<div class="row"><button class="btn small photo-editor-cancel" type="button">' + esc(t('cancel')) + '</button><button class="btn primary small photo-editor-save" type="button">' + esc(t('save')) + '</button><span class="status photo-editor-status"></span></div>';
    const sel = panel.querySelector('.photo-editor-spot');
    sel.innerHTML = spotOptionsHtml(e.item_num);
    const miniDiv = panel.querySelector('.photo-editor-mini');
    const lat0 = typeof e.lat === 'number' ? e.lat : META.center[0];
    const lon0 = typeof e.lon === 'number' ? e.lon : META.center[1];
    const picker = engine.createMiniPicker(miniDiv, { lat: lat0, lon: lon0, zoom: 16 });
    panel._picker = picker;
    const state = { lat: lat0, lon: lon0, source: e.loc_source || 'manual' };
    const locEl = panel.querySelector('.photo-editor-location');
    locEl.innerHTML = locNote(state.source) + ' <span class="location-hint">' + esc(t('drag_to_fix_hint')) + '</span>';
    const setBorder = () => { miniDiv.style.borderColor = spotColorOf(sel.value ? +sel.value : null); };
    setBorder();
    sel.onchange = setBorder;
    const updLoc = (pos) => {
      state.lat = pos.lat; state.lon = pos.lon; state.source = 'manual';
      locEl.innerHTML = locNote('manual') + ' <span class="location-hint">' + esc(t('drag_to_fix_hint')) + '</span>';
    };
    picker.onChange(updLoc);

    panel.querySelector('.photo-editor-cancel').onclick = () => {
      picker.destroy(); panel._picker = null; panel.style.display = 'none'; panel.innerHTML = '';
      if (opts.onCancel) opts.onCancel();
    };
    panel.querySelector('.photo-editor-save').onclick = () => submitPhotoEdit(e, {
      comment: panel.querySelector('.photo-editor-comment').value,
      item_num: sel.value,
      lat: state.lat, lon: state.lon, loc_source: state.source,
    }, panel, picker, opts.onSaved);
  }
  // 每張卡片一個可收合面板，同時只開一個。
  function togglePhotoEditor(e, container) {
    const panel = container.querySelector('.photo-editor');
    if (panel.style.display !== 'none') { const p2 = panel._picker; if (p2) p2.destroy(); panel.style.display = 'none'; panel.innerHTML = ''; return; }
    document.querySelectorAll('.photo-editor').forEach(p => { if (p !== panel) { const p2 = p._picker; if (p2) p2.destroy(); p.style.display = 'none'; p.innerHTML = ''; } });
    const histPanel = container.querySelector('.photo-history'); if (histPanel) { histPanel.style.display = 'none'; histPanel.innerHTML = ''; }
    panel.style.display = 'block';
    buildPhotoEditorPanel(e, panel);
  }
  // 單張檢視（lightbox）裡的獨立編輯面板：有些照片沒有對應的點位（item_num 為空），
  // 側欄的照片牆是依點位分組顯示，這種照片永遠不會出現在任何照片牆卡片上，
  // 所以這裡不能靠「捲到卡片」，要有一份完全獨立、平行的編輯入口。
  function toggleLightboxEditor(e) {
    const panel = document.getElementById('lbEditor');
    const cap = document.getElementById('lbCap');
    if (panel.style.display !== 'none') { const p2 = panel._picker; if (p2) p2.destroy(); panel.style.display = 'none'; panel.innerHTML = ''; if (cap) cap.style.display = ''; return; }
    document.querySelectorAll('.photo-editor').forEach(p => { if (p !== panel) { const p2 = p._picker; if (p2) p2.destroy(); p.style.display = 'none'; p.innerHTML = ''; } });
    if (cap) cap.style.display = 'none';  // 編輯面板跟 caption 都貼底置中，同時顯示會疊在一起，編輯時先收起 caption
    panel.style.display = 'block';
    buildPhotoEditorPanel(e, panel, {
      onCancel: () => { if (cap) cap.style.display = ''; },
      onSaved: () => {
        const updated = effectiveEntries().find(x => x.id === e.id) || e;
        openLightbox(updated);
      }
    });
  }
  async function submitPhotoEdit(orig, vals, panel, picker, onSaved) {
    const btn = panel.querySelector('.photo-editor-save'); const status = panel.querySelector('.photo-editor-status');
    btn.disabled = true; status.textContent = t('saving');
    try {
      const fd = new FormData();
      fd.append('project', PROJECT);
      fd.append('edit_of', orig.id);
      if (vals.item_num !== '' && vals.item_num != null) fd.append('item_num', vals.item_num);
      fd.append('comment', (vals.comment || '').trim());
      if (vals.lat != null) fd.append('lat', vals.lat);
      if (vals.lon != null) fd.append('lon', vals.lon);
      fd.append('loc_source', vals.loc_source || 'manual');
      fd.append('name', displayName());
      fd.append('owner', ownerToken());
      const ct = contribToken(); if (ct) fd.append('ctoken', ct);
      if (APP.csrf) fd.append('csrf', APP.csrf);
      const res = await fetch(apiUrl('editentry'), { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || ('HTTP ' + res.status));
      CONTRIB.push(j.item);
      picker.destroy(); panel._picker = null;
      panel.style.display = 'none'; panel.innerHTML = '';
      recount(); renderSpots(); renderContribLayer(); rebuildPersonFilter(); emitHook('stateChange');
      if (current) renderEntries();
      if (onSaved) onSaved(j.item);
    } catch (err) {
      status.textContent = t('save_failed', { err: err.message });
      btn.disabled = false;
    }
  }
  // 照片編輯歷史：原始投稿與之後每一次編輯都保留，新到舊列出
  function togglePhotoEditHistory(e, container) {
    if (!MOD('entryHistory')) return;
    const panel = container.querySelector('.photo-history');
    if (panel.style.display !== 'none') { panel.style.display = 'none'; panel.innerHTML = ''; return; }
    const editor = container.querySelector('.photo-editor'); if (editor) { const p2 = editor._picker; if (p2) p2.destroy(); editor.style.display = 'none'; editor.innerHTML = ''; }
    panel.style.display = 'block';
    const list = (e.editHistory || []).slice().reverse();
    panel.innerHTML = '<div class="entry-history-title">' + esc(t('photo_history_title')) + '</div>' +
      list.map((v, i) => {
        const isOrig = !v.edit_of;
        return '<div class="entry-history-item"><div class="entry-history-meta">' + (i === 0 ? '<b>' + esc(t('latest_tag')) + '</b>・' : '') +
          (MOD('entryByline') ? esc(bylineText('entry', v.name, v.photo_time || v.created_at)) + '・' : '') +
          (isOrig ? esc(t('original_submission_tag')) : '') +
          (!EMBED && isMine(v) && !isOrig ? ' <button class="entry-delete-btn" type="button" data-id="' + esc(v.id) + '">' + esc(t('delete')) + '</button>' : '') + '</div>' +
          '<div class="entry-history-text">' + (v.comment ? esc(v.comment) : '<span class="sc-empty">' + esc(t('empty_comment')) + '</span>') + '</div></div>';
      }).join('');
    panel.querySelectorAll('.entry-delete-btn[data-id]').forEach(b => b.onclick = () => deleteEntry(b.dataset.id));
  }

  // 說明區的內容版本歷史：versions 是 effectiveSpots() 算出的 contentVersions（舊到新），這裡新到舊列出
  // （時間、編輯者、區塊數、文字預覽）；有編輯器插件時每個舊版本多一個「還原此版本」，還原只是載入成草稿。
  function toggleHistory(versions) {
    if (!MOD('spotHistory')) return;
    const el = document.getElementById('descHistory');
    if (el.style.display !== 'none') { el.style.display = 'none'; el.innerHTML = ''; return; }
    el.style.display = 'block';
    const canRestore = !EMBED && can('edit_spots') && window.SLContentEditor && window.SLContentEditor.restore;
    const preview = (blocks) => {
      // 文字區塊的內容優先當預覽，沒有文字才退回其他區塊的說明文字
      const first = blocks.slice().sort((a, b) => (b.kind === 'text') - (a.kind === 'text'))
        .map(b => { const d = spotContentDef(b); return d && d.summary ? d.summary(b) : ''; }).find(x => x);
      return first ? esc(first.length > 60 ? first.slice(0, 60) + '…' : first) : '<span class="sc-empty">' + esc(t('empty_comment')) + '</span>';
    };
    el.innerHTML = '<div class="entry-history-title">' + esc(t('desc_history_title')) + '</div>' +
      versions.slice().reverse().map((v, i) =>
        '<div class="entry-history-item"><div class="entry-history-meta">' + (i === 0 ? '<b>' + esc(t('latest_tag')) + '</b>・' : '') +
        (MOD('spotByline') ? esc(bylineText('spot', v.name, v.created_at)) + '・' : '') + esc(t('content_blocks_count', { n: v.blocks.length })) +
        (v.baseline ? esc(t('original_submission_tag')) : '') + '</div>' +
        '<div class="entry-history-text">' + preview(v.blocks) + '</div>' +
        (i > 0 && canRestore ? '<button class="btn small sc-restore" type="button" data-i="' + i + '">' + esc(t('content_history_restore_btn')) + '</button>' : '') +
        '</div>').join('');
    el.querySelectorAll('.sc-restore').forEach(b => {
      b.onclick = () => window.SLContentEditor.restore(current, versions.slice().reverse()[+b.dataset.i].blocks);
    });
  }
  function citationButton(e) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'btn small entry-icon-action';
    button.title = t('copy_citation'); button.setAttribute('aria-label', t('copy_citation'));
    button.innerHTML = '<i class="fa-solid fa-quote-right" aria-hidden="true"></i>';
    button.onclick = async event => {
      event.stopPropagation();
      const license = APP.licenses?.[e.license];
      const url = location.origin + APP.base + PROJECT + '?entry=' + encodeURIComponent(e.id);
      const attribution = [e.name || '', license?.label || ''].filter(Boolean).join(' · ');
      const text = [attribution, url].filter(Boolean).join('\n');
      try { await navigator.clipboard.writeText(text); button.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i>'; setTimeout(() => { button.innerHTML = '<i class="fa-solid fa-quote-right" aria-hidden="true"></i>'; }, 2000); } catch (err) {}
    };
    return button;
  }
  function entryLicenseHtml(e) {
    const license = APP.licenses?.[e.license];
    if (!license) return '';
    let author = esc(e.name || '');
    try {
      const url = new URL(e.author_url);
      if (['http:', 'https:'].includes(url.protocol)) author = '<a href="' + esc(url.href) + '" target="_blank" rel="noopener noreferrer">' + author + '</a>';
    } catch (err) {}
    const symbols = e.license === 'cc0' ? ['creative-commons', 'creative-commons-zero'] : ['creative-commons', 'creative-commons-by'].concat(e.license.includes('-nc') ? ['creative-commons-nc'] : [], e.license.endsWith('-nd') ? ['creative-commons-nd'] : [], e.license.endsWith('-sa') ? ['creative-commons-sa'] : []);
    return '<span class="entry-license"><a href="' + esc(license.url) + '" target="_blank" rel="license noopener noreferrer" title="' + esc(license.label) + '">' + symbols.map(icon => '<i class="fa-brands fa-' + icon + '" aria-hidden="true"></i>').join(' ') + ' <span class="entry-license-label">' + esc(license.label) + '</span></a>' + (author && e.license !== 'cc0' ? ' · ' + author : '') + '</span>';
  }
  /* ---------- lightbox ---------- */
  // 單張的「i」資訊內容：相機 EXIF（機身/鏡頭/光圈/快門/焦段/ISO）、拍攝時間、座標與定位來源
  function photoInfoHtml(e) {
    const x = e.exif || {};
    const rows = [];
    // 影音沒有 EXIF，但有長度與檔案型別，這兩項填在同一張資訊表上（欄位缺就整列不出現）
    if (e.duration) rows.push([t('info_duration'), esc(fmtDur(e.duration))]);
    if (e.media_mime) rows.push([t('info_media_type'), esc(e.media_mime)]);
    const cam = [x.make, x.model].filter(Boolean).join(' ');
    if (cam) rows.push([t('info_camera'), esc(cam)]);
    if (x.lens) rows.push([t('info_lens'), esc(x.lens)]);
    const shot = [];
    if (x.f) shot.push('f/' + (+x.f));
    if (x.exp) shot.push((+x.exp) >= 1 ? (+x.exp) + 's' : '1/' + Math.round(1 / (+x.exp)) + 's');
    if (x.focal) shot.push((+x.focal) + 'mm');
    if (x.iso) shot.push('ISO ' + (+x.iso));
    if (shot.length) rows.push([t('info_params'), shot.join(' · ')]);
    if (x.sw) rows.push([t('info_software'), esc(x.sw)]);
    // 「沒有相機資訊」只對照片說得通；影音本來就不會有 EXIF，不必特地報告一次
    if (!rows.length && kindDef(e).box === 'image' && !e.spotBlock) rows.push([t('info_camera'), '<span class="sc-empty">' + esc(t('info_no_camera')) + '</span>']);
    const shotTime = e.photo_time || e.created_at;
    if (shotTime) rows.push([t('info_shot_time'), fmtTime(shotTime)]);
    if (e.lat != null && e.lon != null) rows.push([t('info_coords'), (+e.lat).toFixed(5) + ', ' + (+e.lon).toFixed(5)]);
    if (!e.spotBlock) rows.push([t('info_loc_source'), locNote(e.loc_source)]);   // 說明區照片區塊沒有自己的座標
    return rows.map(r => '<div class="lb-info-row"><span class="lb-info-key">' + r[0] + '</span><span class="lb-info-value">' + r[1] + '</span></div>').join('');
  }
  // 傳整筆投稿資料進來，才能連留言／說明文字一起顯示成卡片（不只圖片+姓名時間）
  function openLightbox(e, url) {
    const def = kindDef(e);
    if (def.box === 'text') return;   // 文字投稿沒有東西好放大，內容本來就整段顯示在卡片上
    const lbImg = document.getElementById('lbImg');
    const lbMedia = document.getElementById('lbMedia');
    const nextUrl = url || entryFullUrl(e);
    // 換一則投稿一定要先卸掉上一個播放器：留著它 src 不變，音軌會在燈箱關掉後繼續在背景播
    clearLightboxMedia();
    if (def.box === 'video' || def.box === 'audio') {
      lbImg.removeAttribute('src');
      lbImg.style.display = 'none';
      const poster = def.box === 'video' ? entryThumbUrl(e) : null;
      lbMedia.innerHTML = def.box === 'video'
        ? '<video controls autoplay playsinline preload="metadata"' + (poster ? ' poster="' + esc(poster) + '"' : '') +
          ' src="' + esc(nextUrl || '') + '"></video>'
        : '<div class="lb-audio"><i class="fa-solid ' + def.icon + '" aria-hidden="true"></i>' +
          '<audio controls preload="metadata" src="' + esc(nextUrl || '') + '"></audio></div>';
      lbMedia.style.display = '';
      if (def.box === 'audio') { const lbAudio = lbMedia.querySelector('audio'); if (lbAudio) bindAudioPlayState(lbAudio, e.item_num); }
    } else {
      lbImg.style.display = '';
      // 換照片時先淡出，避免舊照片在新資訊（姓名/時間/說明）已更新後還被誤認成「已載入完成」
      if (lbImg.src !== new URL(nextUrl, location.href).href) {
        lbImg.classList.add('loading');
        lbImg.onload = lbImg.onerror = () => lbImg.classList.remove('loading');
      }
      lbImg.src = nextUrl;
    }
    // 照片資訊用「時間後面的 i 小圖示」呈現，不佔獨立按鈕
    const who = (MOD(e.spotBlock ? 'spotByline' : 'entryByline') ? esc(bylineText(e.spotBlock ? 'spot' : 'entry', e.name, e.photo_time || e.created_at)).replace(/\n/g, ' ・ ') : '');
    const infoBtn = '<button class="lb-info-i" type="button" id="lbInfoBtn" title="' + esc(t('photo_info_title')) + '" aria-label="' + esc(t('photo_info_title')) + '"><i class="fa-solid fa-circle-info" aria-hidden="true"></i></button>';
    const markdown = !e.spotBlock && ['text', 'photo'].includes(kindOf(e)) && e.html;
    const txt = e.comment ? '<div class="lb-txt' + (markdown ? ' sc-md' : '') + '">' + (markdown || esc(e.comment)) + '</div>' : '';
    const canEdit = !e.spotBlock && canEditEntry(e);   // 說明區的照片區塊不是投稿，沒有可編輯的投稿紀錄
    const actions =
      (canEdit ? '<button class="btn small entry-icon-action" type="button" id="lbEditBtn" title="' + esc(t('edit')) + '" aria-label="' + esc(t('edit')) + '"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>' : '') +
      (!EMBED && isMine(e) ? '<button class="btn small danger entry-icon-action" type="button" id="lbDelBtn" title="' + esc(t('delete')) + '" aria-label="' + esc(t('delete')) + '"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>' : '');
    const cap = document.getElementById('lbCap');
    cap.style.display = '';
    cap.innerHTML = infoBtn + (who ? '<div class="lb-who entry-byline-text">' + who + '</div>' : '') + txt + (!e.spotBlock ? '<div class="entry-footer"><span class="lb-link-actions"></span>' + (actions ? '<div class="lb-actions">' + actions + '</div>' : '') + entryLicenseHtml(e) + '</div>' : '') +
      '<div class="lb-info" id="lbInfo" style="display:none"></div>';
    if (!e.spotBlock) entryActionFns.forEach(fn => { const el = fn(e); if (el?.dataset.entryLink) cap.querySelector('.lb-link-actions').appendChild(el); });
    if (!e.spotBlock) { const footer = cap.querySelector('.entry-footer'); footer.insertBefore(citationButton(e), footer.querySelector('.entry-license')); }
    contentHeadingLevels(cap, 2);
    // 只剩 i 鈕（沒有署名、說明、頁尾）時不畫說明卡；展開照片資訊後才回到卡片
    const iconOnly = !who && !txt && !!e.spotBlock;
    cap.classList.toggle('is-icon-only', iconOnly);
    const ib = cap.querySelector('#lbInfoBtn');
    if (ib) ib.onclick = (ev) => {
      ev.stopPropagation();
      const box = cap.querySelector('#lbInfo');
      if (box.style.display === 'none') { box.innerHTML = photoInfoHtml(e); box.style.display = ''; feature('info'); }
      else { box.style.display = 'none'; box.innerHTML = ''; }
      cap.classList.toggle('is-icon-only', iconOnly && box.style.display === 'none');
    };
    const eb = cap.querySelector('#lbEditBtn');
    if (eb) eb.onclick = (ev) => { ev.stopPropagation(); toggleLightboxEditor(e); };
    const db = cap.querySelector('#lbDelBtn');
    if (db) db.onclick = (ev) => { ev.stopPropagation(); closeLightbox(); deleteEntry(e.id); };
    // 換一張照片時，上一張留在 lbEditor 裡未存檔的編輯面板（含迷你地圖）要先清掉，避免殘留
    const oldPanel = document.getElementById('lbEditor');
    if (oldPanel) { const p2 = oldPanel._picker; if (p2) p2.destroy(); oldPanel._picker = null; oldPanel.style.display = 'none'; oldPanel.innerHTML = ''; }
    const lbEl = document.getElementById('lb');
    if (lbEl.style.display === 'none' || !lbEl.style.display) lbReturnFocus = document.activeElement;
    lbEl.style.display = 'flex';
    lbEl.focus({ preventScroll: true });
  }
  // 燈箱是對話框：開啟時焦點移進來，Tab 只在燈箱內循環，關閉後回到原本的元素
  let lbReturnFocus = null;
  function lightboxFocusables() {
    return [...document.querySelectorAll('#lb button, #lb a[href], #lb input, #lb select, #lb textarea, #lb [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.disabled && el.getClientRects().length);
  }
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Tab') return;
    const lbEl = document.getElementById('lb');
    if (!lbEl || getComputedStyle(lbEl).display === 'none') return;
    const list = lightboxFocusables();
    if (!list.length) { ev.preventDefault(); lbEl.focus(); return; }
    const first = list[0], last = list[list.length - 1], active = document.activeElement;
    if (ev.shiftKey && (active === first || active === lbEl)) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && (active === last || !lbEl.contains(active))) { ev.preventDefault(); first.focus(); }
  });
  // 清掉燈箱裡的播放器。用 pause() + removeAttribute('src') + load() 三步而不只是清 innerHTML：
  // 光把節點拿掉，某些瀏覽器仍會讓已經開始的音訊播完那一段緩衝。
  function clearLightboxMedia() {
    const lbMedia = document.getElementById('lbMedia');
    if (!lbMedia) return;
    lbMedia.querySelectorAll('video, audio').forEach(el => {
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch (err) {}
    });
    lbMedia.innerHTML = '';
    lbMedia.style.display = 'none';
  }
  function closeLightbox() {
    const panel = document.getElementById('lbEditor');
    if (panel) { const p2 = panel._picker; if (p2) p2.destroy(); panel._picker = null; panel.style.display = 'none'; panel.innerHTML = ''; }
    clearLightboxMedia();
    document.getElementById('lb').style.display = 'none';
    if (lbReturnFocus && lbReturnFocus.isConnected && lbReturnFocus.focus) { try { lbReturnFocus.focus({ preventScroll: true }); } catch (err) {} }
    lbReturnFocus = null;
  }

  // 照片定位來源標示：lightbox 資訊面板（核心）與上傳插件的批次卡片共用，故留在核心並開放給插件呼叫
  const SRC_META = {
    exif:    { key: 'loc_src_exif',    tone: 'ok',    icon: 'fa-location-dot' },
    device:  { key: 'loc_src_device',  tone: 'warn',  icon: 'fa-location-crosshairs' },
    chair:   { key: 'loc_src_spot',    tone: 'muted', icon: 'fa-location-dot' },
    manual:  { key: 'loc_src_manual',  tone: 'info',  icon: 'fa-hand-pointer' },
    default: { key: 'loc_src_default', tone: 'muted', icon: 'fa-location-dot' },
  };
  function srcTone(src) { return (SRC_META[src] || SRC_META.default).tone; }
  function locNote(src) {
    const m = SRC_META[src] || SRC_META.default;
    return '<span class="location-source ' + m.tone + '"><i class="fa-solid ' + m.icon + '"></i> ' + esc(t(m.key)) + '</span>';
  }

  // 地圖標記角標與「投稿」鈕的數字：所有型別一起算（文字投稿也是一則投稿）
  let contribTotal = 0;
  function recount() {
    counts = {}; contribTotal = 0; audioSpots = new Set();
    effectiveEntries().forEach(e => {
      contribTotal++;
      if (e.item_num != null) {
        counts[e.item_num] = (counts[e.item_num] || 0) + 1;
        if (kindOf(e) === 'audio') audioSpots.add(e.item_num);
      }
    });
    // 點位自己的原生內容（目前只有音訊）不是投稿，不計進 counts／contribTotal，
    // 但一樣要讓地圖標記顯示音訊脈動（has-audio，見 spotIcon()）。
    effectiveSpots().forEach(s => {
      if (spotBlocks(s).some(c => spotContentDef(c).audible)) audioSpots.add(s.num);
    });
    updatePhotoBtn();
  }
  // 供插件在自己完成一次會影響地圖/清單顯示的動作（例如上傳、建立點位）後，一次重繪所有受影響的畫面。
  // rebuildCats() 要排在 renderSpots() 之前：新建立的點位可能帶來一個新分類，圖例得先有那一格。
  function refreshMapAndFilters() {
    withSpotSnapshot(() => { rebuildCats(); buildLegend(); recount(); renderSpots(); renderContribLayer(); rebuildPersonFilter(); });
  }
  function refreshAll() { refreshMapAndFilters(); emitHook('stateChange'); renderEntries(); }
  // 「投稿」鈕顯示投稿總則數；有投稿的點位數移到 title 提示裡
  function updatePhotoBtn() {
    const btn = document.getElementById('photoLayerBtn');
    if (!btn) return;
    const nPts = Object.keys(counts).length;
    btn.innerHTML = '<i class="fa-solid fa-photo-film"></i> ' + esc(t('contrib')) + (contribTotal ? ' <span class="cnt">' + contribTotal + '</span>' : '');
    btn.title = contribTotal
      ? t('photo_layer_title_active', { n: contribTotal, a: nPts, b: effectiveSpots().length })
      : t('photo_layer_title_inactive');
  }

  /* ---------- data loading ---------- */
  async function loadContributions() {
    try {
      const url = apiUrl('list') + '&project=' + encodeURIComponent(PROJECT);
      let res = await fetch(url, { headers: { Accept: 'application/json' } });
      const isJson = response => (response.headers.get('Content-Type') || '').toLowerCase().includes('application/json');
      if (!isJson(res)) {
        res = await fetch(url, { cache: 'reload', headers: { Accept: 'application/json' } });
      }
      if (!isJson(res)) throw new Error('HTTP ' + res.status + ' · Content-Type');
      const j = await res.json();
      if (j.error) throw new Error(j.error + (j.detail ? '：' + j.detail : ''));
      // 點位的版本紀錄是稀疏的：沒帶 lat／lon 的 edit_of 紀錄要維持「沒有這個 key」，補成 null 會被
      // 逐欄疊加（見 effectiveSpots()）當成明確清空座標。
      CONTRIB = (j.items || []).map(x => {
        const r = { ...x };
        const sparse = x.kind === 'spot' && x.edit_of;
        ['lat', 'lon'].forEach(k => { if (!sparse || hasOwn(x, k)) r[k] = x[k] != null ? +x[k] : null; });
        return r;
      });
      // 投稿裡可能含 kind:'newspot'（訪客建立的點位），分類與圖例得重算一次才看得到那些點
      refreshMapAndFilters(); emitHook('stateChange');
      if (current && document.querySelector('#categoryDirectory.ctl-exhibit-html')) refreshCurrentSpot(current.num);
      // 注意：這裡不因為 filterPerson 記得先前篩選就把地圖對焦過去——那樣專案層級的進站縮放
      // 會被投稿者自己散落各地的投稿位置拉開，核心點位範圍反而被壓縮成一小塊。進站永遠維持
      // boot() 那份只看 SPOTS 的縮放；使用者自己從下拉選單「重新選取」投稿者時（見下方
      // #personFilter 的 onchange）才會對焦到那個人的範圍，這是刻意保留的互動行為。
      document.getElementById('cloudWarn').style.display = 'none';
    } catch (e) {
      document.getElementById('cloudWarn').style.display = 'block';
      document.getElementById('cloudWarn').textContent = t('backend_conn_failed', { detail: e.message ? ('（' + e.message + '）') : '' });
    }
  }

  async function boot() {
    // 資料由 view.php 伺服器端內嵌（框架不供應靜態檔）；獨立部署時退回 fetch。
    META = APP.meta || await fetch(APP.base + 'projects/' + PROJECT + '/meta.json').then(r => r.json());
    SPOTS = APP.spots || [];
    document.title = APP.docTitle || (META.title || t('map_title_fallback')) + (META.subtitle ? '・' + META.subtitle : '');   // 伺服器算好的標題優先，與分享標題同一串
    document.getElementById('titleTxt').textContent = META.title || t('map_title_fallback');
    document.getElementById('titleSub').textContent = META.subtitle ? '・' + META.subtitle : '';
    // 資料來源連結（meta.sources = [{label,url}]，可展開看原始 StoryMaps）與原始單位署名（meta.credit）
    var srcLinks = '';
    if (Array.isArray(META.sources) && META.sources.length) {
      srcLinks = '<details class="src-links"><summary>' + esc(t('source_links_summary', { n: META.sources.length })) + '</summary>' +
        META.sources.map(function (s) {
          var safeUrl = /^https?:\/\//i.test(s.url || '') ? s.url : '#';
          return '<a href="' + esc(safeUrl) + '" target="_blank" rel="noopener">' + esc(s.label || s.url) + '</a>';
        }).join('') +
        '</details>';
    }
    document.getElementById('foot').innerHTML =
      (META.source ? '<div class="ctl-foot-src">' + esc(t('source_label', { src: META.source })) + '</div>' : '') +
      srcLinks +
      (META.credit ? '<div class="ctl-foot-src">' + esc(META.credit) + '</div>' : '') +
      '<div class="ctl-foot-note">' + esc(t('contrib_public_notice')) + '<a href="' + esc(APP.base) + 'privacy" target="_blank" rel="noopener">' + esc(t('privacy_link_text')) + '</a></div>';

    rebuildCats();   // 此時 CONTRIB 還是空的，結果就是 SPOTS 的分類；投稿載入後會再算一次

    // MapLibre 沒有 <script src> 吃得下去的全域版本（v6 只出 ESM），前面 <head> 那段
    // type="module" shim 只保證晚於文件解析完才執行、服務不了這裡同步的 boot()——
    // 所以自己 import() 動態載入，跟 map3d.js 對 three.js 的
    // lazy-load 手法一致（見該檔 maybeLoadThree()）；跟 map3d 開關同時開時載入同一個
    // 網址，瀏覽器 module 快取本來就會共用，不會重複下載。
    if (!window.maplibregl) {
      window.maplibregl = await import('https://unpkg.com/maplibre-gl@6.6.0/dist/maplibre-gl.mjs');
    }
    engine = new window.MapLibreEngine({
      container: 'map', center: META.center || [23.9, 120.7], zoom: META.zoom ?? 14,
      dark: isDark(), manifests: layerManifests(),
      // 嵌入的純地圖（bare）多半是背景：移動時畫格持續太慢才自動降低像素比，裝置夠快就維持完整解析度
      adaptivePixelRatio: BARE,
    });
    engine.mountControls({ zoomPosition: 'bottomleft', attributionPosition: 'bottomright', opButtons: [{ el: document.getElementById('resetBtn') }, { el: document.getElementById('locateBtn') }] });
    const redrawContrib = () => renderContribGlide();
    THUMB_ZOOMS.forEach(zoom => engine.onZoomThresholdCross(zoom, redrawContrib));
    if (engine.onMoveEnd) engine.onMoveEnd(() => relayoutFeatured());
    else engine.onZoomEnd(() => relayoutFeatured()); // 預覽的位置依縮放重排，避開變近的點位；只換位置，緩動滑過去

    buildLegend();
    renderSpots();
    // 嵌入 view=meta／none 不自動 fitBounds：鏡頭已在引擎建構時設為 meta center/zoom
    if (SPOTS.length && initialViewMode() === 'fit') engine.fitBounds(SPOTS.map(c => [c.lat, c.lon]), { pad: 0.08 });
    emitHook('engineReady', engine);
    if (params.get('perf') === '1') installPerfProbe(engine);

    // 封面快照要等圖磚真的畫完才擷圖，不然存到的是半載入的畫面；只有 MapLibre 引擎有 'idle' 事件
    // 可等（見 engine.supportsSnapshot）。
    if (engine.supportsSnapshot && !BARE) {
      const forceSnap = new URLSearchParams(location.search).get('snapcover') === 'force';
      engine.getRawMap().once('idle', () => trySnapshotCover(forceSnap));
    }

    // 暱稱隱藏欄位（單一真實來源；與上傳視窗 #modalName 的同步交給 contribution-upload.js 自己處理）
    const myName = document.getElementById('myName');
    myName.value = lsGet('myName') || '';

    // 收折
    // 品牌互動：連點變形狀（點→線→三→四→五→六角）→ 六角小彩蛋；長按 → 管理入口
    // delegation 關閉時這張地圖不接受新的專案 PIN／邀請登入，連彩蛋入口都不掛，管理者一律走 /manager 直接登入
    if (MOD('delegation') && !BARE) setupBrandEgg();

    // 主題切換（系統／淺／深）
    updateThemeIcon();
    document.getElementById('themeBtn').onclick = () => {
      const order = ['system', 'light', 'dark'];
      applyTheme(order[(order.indexOf(themeMode) + 1) % 3]);
      feature('theme');
    };
    if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themeMode === 'system' && engine) engine.applyTheme(isDark()); });

    // 語言切換（手動覆寫）：客製化下拉（原生 select 選單樣式無法跟主題搭配），選了哪個就切哪個，
    // 帶著目前網址參數整頁重新載入，讓伺服器端重新解析並寫入 lang cookie
    const langMenu = document.getElementById('langMenu');
    const langBtn = document.getElementById('langBtn');
    const langList = document.getElementById('langList');
    if (langMenu && langBtn && langList) {
      langBtn.onclick = () => {
        const open = langMenu.classList.toggle('open');
        langBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      langList.querySelectorAll('li').forEach(li => {
        li.onclick = () => {
          const url = new URL(location.href);
          url.searchParams.set('lang', li.dataset.lang);
          location.href = url.toString();
        };
      });
      document.addEventListener('click', e => {
        if (langMenu.classList.contains('open') && !langMenu.contains(e.target)) {
          langMenu.classList.remove('open');
          langBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    const controls = document.getElementById('controls');
    const chevron = (collapsed) => '<i class="fa-solid fa-chevron-' + (collapsed ? 'right' : 'down') + '"></i>';
    // 網址帶 ?collapsed=1/0 時蓋過已存偏好與裝置預設（分享特定連結時可指定開合狀態）；
    // 沒帶這個參數、也沒存過使用者偏好時，手機版（同 CSS 斷點 640px）預設收合，桌機維持展開。
    // 只決定這次載入的初始狀態，使用者手動切換仍照舊存回 localStorage，不會被網址參數卡住。
    const urlCollapsed = params.get('collapsed');
    const savedCollapsed = lsGet('ctlCollapsed');
    // 手機用 ?spot= / ?entry= 帶內容進站時，卡片會直接打開：左上面板一律先收起來讓出畫面，
    // 不受先前存過的偏好影響（只是這次載入的初始狀態，不寫回偏好）
    const deepLinked = !BARE && !!(params.get('spot') || params.get('entry')) && window.matchMedia(MOBILE_MQ).matches;
    const startCollapsed = urlCollapsed === '1' ? true
      : urlCollapsed === '0' ? false
      : deepLinked ? true
      : savedCollapsed !== null ? savedCollapsed === '1'
      : window.matchMedia(MOBILE_MQ).matches;
    if (startCollapsed) { controls.classList.add('collapsed'); document.getElementById('collapseBtn').innerHTML = chevron(true); }
    const htmlDirectory = document.querySelector('#categoryDirectory.ctl-exhibit-html');
    if (htmlDirectory) {
      htmlDirectory.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const link = event.target.closest('a[href]');
        if (!link) return;
        if (navigateInSite(link.getAttribute('href'))) event.preventDefault();
      });
    }
    // 左上卡的寬高變化（展開目錄、收合、手機上被點位卡讓位）用 Web Animations 補間：
    // mutate 先照常改好 class 並量出新尺寸，再從舊尺寸補到新尺寸。收合時內容在動畫期間保留，結束才真正隱藏。
    // 偏好減少動態、尺寸沒變、或瀏覽器不支援時直接套用。
    let morphing = null;
    const morphCard = (mutate, collapsing) => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce || !controls.animate) { mutate(); return; }
      if (morphing) { morphing.cancel(); morphing = null; }
      const body = document.getElementById('controlsBody');
      const w0 = controls.getBoundingClientRect().width, h0 = controls.getBoundingClientRect().height;
      mutate();
      const w1 = controls.getBoundingClientRect().width, h1 = controls.getBoundingClientRect().height;
      if (Math.abs(w1 - w0) < 1 && Math.abs(h1 - h0) < 1) return;
      if (collapsing && body) body.style.display = 'flex';
      const anim = controls.animate(
        [{ width: w0 + 'px', height: h0 + 'px', maxWidth: 'none', maxHeight: 'none' }, { width: w1 + 'px', height: h1 + 'px', maxWidth: 'none', maxHeight: 'none' }],
        { duration: 300, easing: 'cubic-bezier(.2, .75, .3, 1)' }
      );
      morphing = anim;
      const done = () => { if (morphing === anim) morphing = null; if (body) body.style.display = ''; };
      anim.onfinish = done; anim.oncancel = done;
    };
    const directoryExpand = document.getElementById('directoryExpandBtn');
    const setDirectoryExpanded = expanded => {
      if (!directoryExpand) return;
      controls.classList.toggle('ctl-directory-expanded', expanded);
      directoryExpand.setAttribute('aria-pressed', String(expanded));
      directoryExpand.firstElementChild.classList.toggle('fa-expand', !expanded);
      directoryExpand.firstElementChild.classList.toggle('fa-compress', expanded);
    };
    if (directoryExpand) {
      if (!startCollapsed && !window.matchMedia(MOBILE_MQ).matches && directoryExpand.dataset.defaultExpanded === '1') {
        setDirectoryExpanded(true);
      }
      directoryExpand.onclick = () => {
        controls.classList.add('ctl-directory-resizable');
        const next = directoryExpand.getAttribute('aria-pressed') !== 'true';
        morphCard(() => setDirectoryExpanded(next));
      };
    }
    document.getElementById('collapseBtn').onclick = function () {
      const c = !controls.classList.contains('collapsed');
      morphCard(() => {
        controls.classList.toggle('collapsed', c);
        if (c) setDirectoryExpanded(false);
      }, c);
      this.innerHTML = chevron(c);
      lsSet('ctlCollapsed', c ? '1' : '0');
    };

    // 手機上點位卡（含聲音卡）從下面升起時，左上卡讓位：自動收合，不寫回偏好；之後使用者自己展開就照他的
    // 網址明確帶 ?collapsed=0 時，進站那一次的開卡不收合（使用者指定要展開）
    let keepExpandedOnce = urlCollapsed === '0';
    onHook('panelOpen', () => {
      if (keepExpandedOnce) { keepExpandedOnce = false; return; }
      if (!window.matchMedia(MOBILE_MQ).matches || controls.classList.contains('collapsed')) return;
      morphCard(() => { controls.classList.add('collapsed'); setDirectoryExpanded(false); }, true);
      document.getElementById('collapseBtn').innerHTML = chevron(true);
    });

    watchSheetTop();
    watchTopright();
    // iOS Safari 要頁面上有 touchstart 監聽，按鈕的 :active（按下回饋）才會在手指按下當下套用；空的被動監聽不影響捲動
    document.addEventListener('touchstart', () => {}, { passive: true });

    // 點位位置微調（僅有 edit_spots 權限者，顯示與否由 openPanel() 依 APP.canEditSpots 控制）
    const peBtn = document.getElementById('spotEditBtn');
    if (peBtn) peBtn.onclick = toggleSpotEditor;

    // 全部點位／投稿：互斥的顯示模式，預設「全部」；?contrib=1（嵌入用）或曾記住的投稿者篩選可預設改成「投稿」
    // apb/plb 不存在＝這張地圖關了 contribBrowse 模組（見 api/features.php），photoLayerOn 永遠留在
    // 預設值 false，行為等同一直停在「全部」模式；#personFilter 仍會渲染，只是只剩點位清單用途。
    const apb = document.getElementById('allSpotsBtn'), plb = document.getElementById('photoLayerBtn');
    if (apb && plb) {
      function setContribMode(on, opts) {
        photoLayerOn = on;
        plb.classList.toggle('on', on);
        apb.classList.toggle('on', !on);
        document.body.classList.toggle('is-focus-contrib', on);
        if (!on) filterPerson = '';   // 切回「全部」時，下拉選單改為點位清單，投稿者篩選狀態一併清掉
        rebuildPersonFilter();
        renderContribLayer();
        if (on && !(opts && opts.silent)) feature('photos');
        renderSpots(); emitHook('stateChange');
      }
      apb.onclick = function () { if (photoLayerOn) setContribMode(false); };
      plb.onclick = function () { if (!photoLayerOn) setContribMode(true); };
      const personPrefKey = 'filterPerson_' + PROJECT;
      let savedPerson = ''; try { savedPerson = localStorage.getItem(personPrefKey) || ''; } catch (e) {}
      // ?contributor=<name>（分享／嵌入帶入的指定投稿者）優先於本機記住的篩選，但不落地存到 localStorage，
      // 避免別人分享的連結覆蓋掉這台裝置本來記住的篩選對象
      const urlPerson = params.get('contributor') || '';
      if (urlPerson) filterPerson = urlPerson;
      else if (savedPerson) filterPerson = savedPerson;
      setContribMode(params.get('contrib') === '1' || !!filterPerson, { silent: true });
    }

    // 下拉選單依模式切換用途：「投稿」模式＝篩選投稿者（看他的觀察地圖，選擇會記住，重新整理不會跑掉）；
    // 「全部」模式＝跳到指定點位標籤（不是持續篩選，選完會自動重置）
    const pf = document.getElementById('personFilter');
    if (pf) pf.onchange = () => {
      if (photoLayerOn) {
        filterPerson = pf.value;
        try { if (filterPerson) localStorage.setItem(personPrefKey, filterPerson); else localStorage.removeItem(personPrefKey); } catch (e) {}
        if (filterPerson) feature('filter');
        renderContribLayer(); renderSpots(); emitHook('stateChange');
        const pts = filterPerson ? personPoints(filterPerson).map(e => [e.lat, e.lon]) : [];
        if (pts.length) engine.fitBounds(pts, { pad: 0.25 });
      } else {
        const num = pf.value ? +pf.value : null;
        pf.value = '';
        if (num != null) {
          const pt = effectiveSpots().find(p => p.num === num);
          if (pt) { emitHook('panelReset'); openPanel(pt); revealSpot(pt); }
        }
      }
    };

    // 右上：手機收成漢堡（避免遮住卡片），點外部或 Esc 收合
    const trGroup = document.getElementById('topright');
    const topRightToggle = document.getElementById('topRightToggle');
    if (topRightToggle && trGroup) {
      topRightToggle.onclick = () => {
        const open = trGroup.classList.toggle('open');
        topRightToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      document.addEventListener('click', e => {
        if (trGroup.classList.contains('open') && !trGroup.contains(e.target)) {
          trGroup.classList.remove('open');
          topRightToggle.setAttribute('aria-expanded', 'false');
        }
      });
    }

    // 右上：重置；左下：重置地圖（身分指示鈕的渲染／互動見 assets/js/plugins/contributor-identity.js）
    const resetBtn = document.getElementById('resetBtn'); if (resetBtn) resetBtn.onclick = resetView;
    const locateBtn = document.getElementById('locateBtn');
    if (locateBtn) locateBtn.onclick = () => {
      if (!navigator.geolocation || !window.isSecureContext) { notifyError(t('locate_unavailable')); return; }
      locateBtn.disabled = true; locateBtn.setAttribute('aria-busy', 'true');
      const finish = () => { locateBtn.disabled = false; locateBtn.removeAttribute('aria-busy'); };
      navigator.geolocation.getCurrentPosition(position => {
        try {
          const { latitude: lat, longitude: lon } = position.coords;
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) { notifyError(t('locate_failed')); return; }
          engine.setMarkerLayer('location', [{
            id: 'me', lat, lon, size: [20, 20], anchor: [10, 10],
            html: '<div class="marker-user-location" role="img" aria-label="' + esc(t('locate_here')) + '"></div>',
          }]);
          engine.setView([lat, lon], Math.max(16, engine.getZoom()), { animate: true });
        } finally { finish(); }
      }, error => {
        finish();
        notifyError(t(error.code === 1 ? 'locate_denied' : error.code === 3 ? 'locate_timeout' : 'locate_failed'));
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    };


    // 上傳權限：解鎖 FAB（右下）+ 彈窗（含 QR 掃描）+ 邀請連結 ?code=
    const ub = document.getElementById('unlockFab');
    if (ub) ub.onclick = openUnlock;
    if (document.getElementById('unlockDialog')) {
      document.getElementById('unlockSubmit').onclick = trySubmitUnlock;
      document.getElementById('scanBtn').onclick = startScan;
    }
    const arSubmit = document.getElementById('adminRedeemSubmit');
    if (arSubmit) arSubmit.onclick = trySubmitAdminRedeem;
    const arPin = document.getElementById('adminRedeemPinInput');
    if (arPin) arPin.addEventListener('keydown', e => { if (e.key === 'Enter') trySubmitAdminRedeem(); });
    const uci = document.getElementById('unlockCodeInput');
    if (uci) uci.addEventListener('keydown', e => { if (e.key === 'Enter') trySubmitUnlock(); });
    const pinForm = document.getElementById('pinForm');
    if (pinForm) pinForm.addEventListener('submit', e => { e.preventDefault(); pinSubmit(); });
    if (params.get('code') && (!EMBED || SUBMIT) && MOD('upload')) {
      const c = params.get('code');
      params.delete('code');
      const qs = params.toString();
      try { history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash); } catch (e) {}
      doUnlock(c).then(r => { if (r.ok) toast('<i class="fa-solid fa-check"></i> ' + esc(t('invite_unlock_success'))); });
    }
    await handleRedeemFragment();
    applyPostState();

    // 關閉浮動卡片：×、地圖背景點擊、Esc
    const pc = document.querySelector('.p-close'); if (pc) pc.onclick = closePanel;
    engine.onBackgroundClick(() => closePanel());
    setupTitleMarquee();

    // 鍵盤快速鍵（無障礙）：方向鍵/＋－由地圖本身平移縮放；此處補全域鍵
    if (!BARE) document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName) || '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        const lb = document.getElementById('lb');
        if (lb && getComputedStyle(lb).display !== 'none') { closeLightbox(); return; }   // 燈箱在最上層，先只關它
        if (closeNavMenu(true)) return;
        closePanel(); if (!SUBMIT) closeUnlock(); closePin(); closeAdminRedeem(); closeShortcuts(); emitHook('closeAll');
        const trG = document.getElementById('topright'), trT = document.getElementById('topRightToggle');
        if (trG) { trG.classList.remove('open'); if (trT) trT.setAttribute('aria-expanded', 'false'); }
      }
      else if (k === 'r') { resetView(); }
      else if (k === 't') { const b = document.getElementById('themeBtn'); if (b) b.click(); }
    });
    const shortcutsBtn = document.getElementById('shortcutsBtn');
    if (shortcutsBtn) shortcutsBtn.onclick = openShortcuts;

    await computeMyHash();       // 先算出本裝置擁有者雜湊（供「刪自己的」判斷）
    await computeContribId();    // 若已建立投稿者身分，算出對外可見的投稿者ID（供「刪自己的」判斷）
    await loadContributions();

    // 網址帶 ?spot=<num> 時直接開啟該點位卡片並平移過去（QR／NFC／分享連結用，例如聲音地景現場掃碼）；
    // 要排在 loadContributions() 之後：effectiveSpots() 疊的是 CONTRIB（spots.jsonl 的即時內容），
    // 伺服器端內嵌的 SPOTS 只是進站當下的快照，剛建立或剛編輯的點位得等 CONTRIB 抓回來才找得到。
    // 找不到對應點位（號碼錯誤或已刪除）就安靜略過，不擋其餘初始化。
    const urlSpot = BARE ? '' : params.get('spot');
    if (urlSpot) {
      const pt = effectiveSpots().find(p => p.id === urlSpot || (/^\d{1,9}$/.test(urlSpot) && p.num === +urlSpot));
      if (pt) {
        openPanel(pt); deepLinkFocus(pt); startDeepPulse(pt.id, null);
        // 進站當下地圖還在載入、卡片內容也還在長：載完再確認一次，使用者還沒動過地圖才會自動挪
        const rawMap = engine && engine.getRawMap && engine.getRawMap();
        if (rawMap && rawMap.once) rawMap.once('idle', () => { if (current && !panelUserMoved) revealSpot(current, true, true, deepZoom || undefined); });
        const urlBlock = params.get('block');
        if (urlBlock) focusBlock(urlBlock);
      }
    }

    // 網址帶 ?entry=<投稿id>：開啟它所屬點位的卡片並捲到那則投稿（QR／分享連結用）；不開滿版檢視。
    // 找不到那則或它沒有所屬點位就安靜略過。
    const urlEntry = BARE ? '' : params.get('entry');
    if (urlEntry && !urlSpot) {
      const hit = effectiveEntries().find(e => e.id === urlEntry);
      if (hit && openEntryCard(hit, { deepLink: true, highlightMs: DEEPLINK_PULSE_MS })) {
        const hitSpot = effectiveSpots().find(p => p.num === hit.item_num);
        startDeepPulse(hitSpot && hitSpot.id, hit.id);
      }
    }

    if (!BARE) statVisit();      // 匿名累加瀏覽 / 工作階段 / 裝置別
    hideSkeleton();
    emitHook('bootDone');
  }
  // 站內連結通道：以「?」開頭的 href 在站內處理，不重新載入頁面。
  //   ?spot=<id|編號>                 開啟該點位卡片並平移過去
  //   ?spot=<id|編號>&block=<區塊id>   同上，並捲到那個說明區塊（聲音就邀請點擊播放）
  //   ?entry=<投稿id>                 開啟它所屬點位的卡片並捲到那則投稿
  // 其他參數插件自己認：先發 'internalLink' 掛鉤，傳入 ctx = { href, params, handled }，
  // 插件處理了就把 ctx.handled 設為 true，核心便不再做預設處理。
  // 回傳 true 表示已在站內處理（呼叫端應 preventDefault）；回傳 false 就讓瀏覽器照一般連結跑。
  function navigateInSite(href) {
    if (typeof href !== 'string' || href.charAt(0) !== '?') return false;
    let params;
    try { params = new URLSearchParams(href.slice(1)); } catch (err) { return false; }
    const ctx = { href, params, handled: false };
    emitHook('internalLink', ctx);
    if (ctx.handled) return true;
    const key = params.get('spot');
    if (key && /^[a-z0-9_-]+$/i.test(key)) {
      const spot = effectiveSpots().find(point => point.id === key || (/^\d{1,9}$/.test(key) && point.num === +key));
      if (!spot) return false;
      emitHook('panelReset');
      openPanel(spot);
      revealSpot(spot);
      const block = params.get('block');
      if (block) focusBlock(block);
      return true;
    }
    const entryId = params.get('entry');
    if (entryId && !key) {
      const hit = effectiveEntries().find(e => e.id === entryId);
      if (!hit) return false;
      emitHook('panelReset');
      if (!openEntryCard(hit, { deepLink: true, highlightMs: DEEPLINK_PULSE_MS })) return false;
      const hitSpot = effectiveSpots().find(p => p.num === hit.item_num);
      startDeepPulse(hitSpot && hitSpot.id, hit.id);
      return true;
    }
    return false;
  }
  // ?block=<id>：捲到該說明區塊，聲音就邀請點擊播放（播放後由播放器自己拿掉脈衝）
  function focusBlock(id) {
    emitHook('blockFocus', id);
    const el = [...document.querySelectorAll('#entries .sc-block')].find(x => x.dataset.blockId === id);
    if (!el) return;
    const play = el.querySelector('.audio-play-btn');
    if (play) play.classList.add('is-invited');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function hideSkeleton() {
    const sk = document.getElementById('skeleton');
    if (!sk) return;
    sk.classList.add('hide');
    setTimeout(() => { if (sk.parentNode) sk.remove(); }, 500);
  }
  setTimeout(hideSkeleton, 9000);   // 保險：即使載入卡住也移除骨架

  // 目前畫面的篩選狀態（投稿者／分類，再加上插件透過 registerScopeParam() 註冊的額外參數），
  // 供分享連結／嵌入代碼帶入範圍限制；沒有特別篩選時回傳空字串
  function currentScopeParams() {
    const sp = new URLSearchParams();
    if (photoLayerOn && filterPerson) sp.set('contributor', filterPerson);
    const visibleCats = CATS.filter(c => active[c.key] !== false).map(c => c.key);
    if (CATS.length && visibleCats.length < CATS.length) sp.set('cat', visibleCats.join(','));
    scopeParamFns.forEach(fn => {
      try {
        const extra = fn();
        if (extra) Object.entries(extra).forEach(([k, v]) => { if (v != null && v !== '') sp.set(k, v); });
      } catch (err) { console.error('[scopeParam]', err); }
    });
    return sp.toString();
  }
  // 重置地圖回初始視角（左下地圖操作）
  function resetView() {
    if (!engine) return;
    if (initialViewMode() === 'fit' && SPOTS && SPOTS.length) engine.fitBounds(effectiveSpots().map(c => [c.lat, c.lon]), { pad: 0.08 });
    else engine.setView(META.center || [23.9, 120.7], META.zoom ?? 14, { animate: true });
    feature('reset');
  }
  // 標題單擊 → 若名稱溢出則跑馬燈一次（與形狀彩蛋並存，兩者都綁在同一次點擊）
  function setupTitleMarquee() {
    const el = document.getElementById('title');
    if (!el) return;
    const run = () => {
      if (el.scrollWidth > el.clientWidth + 2) {
        el.classList.remove('marquee'); void el.offsetWidth; el.classList.add('marquee');
        setTimeout(() => el.classList.remove('marquee'), 9000);
      }
    };
    el.addEventListener('click', run);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(); } });
  }

  // 圓角形狀（內嵌 SVG，stroke-linejoin:round → 尖角變圓角）；顏色用 currentColor 跟主題
  function polyPoints(sides, R, rot) {
    rot = rot || 0;
    const p = [];
    for (let i = 0; i < sides; i++) { const a = (-90 + rot + i * 360 / sides) * Math.PI / 180; p.push((12 + R * Math.cos(a)).toFixed(1) + ',' + (12 + R * Math.sin(a)).toFixed(1)); }
    return p.join(' ');
  }
  function shapeSVG(kind) {
    // 角度各有變化：方塊微斜、五角略轉、六角平頂；線改厚矩形；stroke-linejoin:round → 圓角
    const open = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">';
    const inner = {
      dot: '<circle cx="12" cy="12" r="5.5" stroke="none"/>',
      line: '<rect x="3.5" y="8.5" width="17" height="7" rx="3.5" stroke="none"/>',
      triangle: '<polygon points="' + polyPoints(3, 8.2, 0) + '"/>',
      square: '<rect x="5.5" y="5.5" width="13" height="13" rx="4.5" transform="rotate(7 12 12)"/>',
      pentagon: '<polygon points="' + polyPoints(5, 8, -8) + '"/>',
      hexagon: '<polygon points="' + polyPoints(6, 8, 30) + '"/>',
    }[kind] || '';
    return open + inner + '</svg>';
  }

  // 連點標題 → 圓角形狀在標題旁依序出現（點→線→三→四→五角→六角）→ 六角跳彩蛋並開 PIN 面板
  function setupBrandEgg() {
    const el = document.getElementById('title');
    const slot = document.getElementById('brandShape');
    if (!el || !slot) return;
    const SHAPES = ['dot', 'line', 'triangle', 'square', 'pentagon', 'hexagon'];   // 別叫 KINDS，那是投稿型別表
    let n = 0, timer = null;
    const reset = () => { n = 0; slot.innerHTML = ''; };
    el.addEventListener('click', ev => {
      if (ev.target.closest && ev.target.closest('#titleSub')) return;   // 只有主標題算數，副標題不啟動彩蛋
      n = Math.min(n + 1, SHAPES.length);
      clearTimeout(timer);
      timer = setTimeout(reset, 1800);
      slot.innerHTML = shapeSVG(SHAPES[n - 1]);
      slot.style.animation = 'none'; void slot.offsetWidth; slot.style.animation = '';
      if (n === SHAPES.length) { eggPop(); openPinPad(); }
    });
  }
  function eggPop() {
    const e = document.createElement('div');
    e.className = 'toast egg';
    e.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> ' + esc(t('easter_egg_msg'));
    document.body.appendChild(e);
    setTimeout(() => { e.style.opacity = '0'; }, 3000);
    setTimeout(() => e.remove(), 3600);
  }

  // ---- 管理 PIN 面板（數字鍵盤／鍵盤切換輸入，見 pin-input.js） ----
  async function pinSubmit() {
    const input = document.getElementById('pinInput');
    const pin = input ? input.value : '';
    if (!pin) return;
    try {
      const fd = new FormData(); fd.append('action', 'login'); fd.append('json', '1'); fd.append('pin', pin); fd.append('project', PROJECT);
      const res = await fetch(MANAGER_URL, { method: 'POST', body: fd });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) {
        if (j.label) { try { localStorage.setItem('myName', j.label); } catch (e) {} }
        closePin(); location.href = MANAGER_URL; return;
      }
    } catch (e) {}
    if (input) { input.value = ''; input.dispatchEvent(new Event('input')); }
    const msg = document.getElementById('pinMsg'); if (msg) msg.textContent = t('admin_pin_incorrect');
    const box = document.querySelector('.pin-box'); if (box) { box.style.animation = 'none'; void box.offsetWidth; box.style.animation = 'pinshake .3s'; }
  }
  function openPinPad() {
    const input = document.getElementById('pinInput'), msg = document.getElementById('pinMsg');
    if (input) { input.value = ''; input.dispatchEvent(new Event('input')); }
    if (msg) msg.textContent = '';
    document.getElementById('pinDialog').classList.add('open');
    if (input) input.focus();
  }
  function closePin() { const dlg = document.getElementById('pinDialog'); if (dlg) dlg.classList.remove('open'); }

  // ── 鍵盤快捷鍵提示彈窗：內容不是寫死的清單，開啟當下才照 shortcuts 註冊表現組——
  //    核心自己的 Esc/R/T 跟各插件各自登記的鍵（見 registerShortcut()），沒有哪個檔案要另外
  //    維護一份別人的鍵位表。按鈕本身只在滑鼠／觸控板環境才會出現（見 page-frame.css 的
  //    any-hover/any-pointer 媒體查詢），因為快捷鍵能不能用跟能不能發現是兩件事，但沒有實體
  //    鍵盤的裝置沒必要看到這顆鈕。
  function openShortcuts() {
    const list = document.getElementById('shortcutsList');
    if (list) list.innerHTML = shortcuts.map(s => '<dt>' + esc(s.key) + '</dt><dd>' + esc(s.label) + '</dd>').join('');
    const dlg = document.getElementById('shortcutsDialog');
    if (dlg) dlg.classList.add('open');
  }
  function closeShortcuts() { const dlg = document.getElementById('shortcutsDialog'); if (dlg) dlg.classList.remove('open'); }

  // ── 外部連結離站確認：任何連到不同網域的連結，先跳確認框才真的開新分頁 ──
  // （同一分頁工作階段內，同網域點過一次後不再重複詢問，避免每次點資料來源都要按兩下；
  //   Ctrl/Cmd/中鍵點擊等瀏覽器原生「開背景分頁」手勢不攔截，尊重使用者原本習慣）
  let extLinkPending = null;
  function extLinkOkHosts() {
    try { return JSON.parse(sessionStorage.getItem('extLinkOk') || '[]'); } catch (e) { return []; }
  }
  if (!BARE) document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    let url;
    try { url = new URL(a.href, location.href); } catch (err) { return; }
    if (url.origin === location.origin || extLinkOkHosts().includes(url.host)) return;
    e.preventDefault();
    extLinkPending = url.href;
    document.getElementById('extLinkHost').textContent = url.host;
    document.getElementById('extLinkDialog').classList.add('open');
  });
  function extLinkProceed() {
    if (!extLinkPending) return;
    try {
      const host = new URL(extLinkPending).host, hosts = extLinkOkHosts();
      if (!hosts.includes(host)) { hosts.push(host); sessionStorage.setItem('extLinkOk', JSON.stringify(hosts)); }
    } catch (e) {}
    window.open(extLinkPending, '_blank', 'noopener');
    closeExtLinkDialog();
  }
  function closeExtLinkDialog() { extLinkPending = null; const dlg = document.getElementById('extLinkDialog'); if (dlg) dlg.classList.remove('open'); }

  // 核心自己的全域鍵位先登記——同步呼叫，保證排在任何插件（各自在自己的 mount() 裡登記）
  // 前面，快捷鍵提示彈窗才會照「核心鍵在前、插件鍵在後」的固定順序列出。
  registerShortcut({ key: 'Esc', label: t('shortcut_esc') });
  registerShortcut({ key: 'R', label: t('shortcut_reset_view') });
  registerShortcut({ key: 'T', label: t('shortcut_toggle_theme') });

  boot();
  return {
    closePanel, togglePanelSize, openLightbox, openEntryCard, closeLightbox, closePin, closeUnlock, closeAdminRedeem,
    extLinkProceed, closeExtLinkDialog, openShortcuts, closeShortcuts,
    // ---- 選用插件掛勾點 API（見 souliong/docs/EXTENDING.md）----
    onHook, registerPhotoFilter, registerEntriesHint, registerEntryAction, registerScopeParam, registerShortcut,
    personTimeline, spotTitle, photoFullUrl, openPanel, openUnlock, refreshEntries: renderEntries,
    refreshPersonFilter: rebuildPersonFilter,
    // 正式的引擎存取介面，回傳 MapEngine 抽象基底的實例（見 docs/EXTENDING.md）。
    getEngine: () => engine,
    getFilterPerson: () => filterPerson, isPhotoLayerOn: () => photoLayerOn,
    getCurrentSpot: () => current,
    isUnlocked, isEmbedMode: () => EMBED, isSubmitEmbed: () => SUBMIT, embedOpts: () => EMBED_UI, applyTheme,
    canTogglePreview: canPreview, isPreviewMode: () => PREVIEW_MODE, setPreviewMode,
    hasIdentity: () => !!contribToken(),
    trackFeature: feature, confirmDialog, currentScopeParams, getProjectId: () => PROJECT,
    // effectivePhotos／photoFullUrl 是「只有照片」的那份，route-tour／person-explore 兩個插件在用
    // （那些畫面只處理得了 <img>）；要拿到全部型別的投稿請用 effectiveEntries + entryFullUrl。
    effectivePhotos, effectiveEntries, entryFullUrl, entryThumbUrl, effectiveSpots, spotMarkerSpecs,
    kindOf, contribCfg: () => CONTRIB_CFG, fmtDur,
    // 自訂聲音播放器元件（大播放鍵＋進度條，取代預設 <audio controls>）：說明區、投稿卡片預覽共用，
    // 供插件（如 content-editor.js 錄音後的即時試聽）也能用同一套外觀，見 renderEntries() 內的用法。
    audioPlayerHtml, wireAudioPlayer, mediaFullUrl,
    personColor, toast, notifyError,
    displayName, anonName: () => SESSION_ANON, submitContribution, submitNewSpot, submitSpotEdit, saveSpotContent,
    can, registerSpotContent,
    rerollAnon, identityChipClick,
    spotOptionsHtml, nearestSpot, locNote, srcTone, fmtTime,
    setDisplay, getDisplay: () => ({ spots: showSpots, contributions: showContributions }),
    getMeta: () => META, getCats: () => CATS.slice(),
    refreshCounts: recount, refreshAll, refreshCurrentSpot, reloadContributions: loadContributions,
    Plugin: SouliongPlugin,
  };
})();
