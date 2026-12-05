/* 選用插件：聲音地圖的播放器／點位卡片（見 souliong/docs/EXTENDING.md 第七節）
   只在該地圖 meta.json 的 contrib.kinds 有開放 audio 型別時，view.php 才會載入這個檔案——
   任何一個點位都可能帶有 audio 原生內容，不看是不是「聲音地圖」，看的是有沒有 audio 內容。
   不碰 viewer-core.js 一行程式碼——全靠 registerEntriesHint()（每次 renderEntries() 都會呼叫，
   可以動任何 DOM，不限於 #entries）跟 panelReset 這個既有 hook 來擴充既有的 #panel，
   .p-close/.p-expand 的 onclick 完全沿用核心預設，這裡不重新綁定。
   手機版在既有的單一底部抽屜狀態之外，多插「中卡」「迷你列」兩個狀態，靠 .sound-handle 拖曳
   切換（中卡/全卡/退回迷你列），不用另外的圖示按鈕；電腦版完全不動既有的 .wide 展開機制，
   只在 .p-head 多畫一張封面圖。播放器本身也不重做：所有新按鈕／進度條都直接
   操作核心 audioPlayerHtml() 產生的同一顆 <audio>，不另外建立第二顆播放器（見 onAudioChanged()）。 */
(() => {
  const I18N = window.I18N || {};
  const t = (key, vars) => {
    let s = I18N[key] != null ? I18N[key] : key;
    if (vars) for (const k in vars) s = s.replace('{' + k + '}', vars[k]);
    return s;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

  class SoundPlayerPlugin extends MapApp.Plugin {
    constructor() {
      super('soundPlayer');
      this.audioEl = null;      // 中卡／迷你列目前操作的那一顆（預設第一顆，哪顆開始播就換成哪顆）
      this.audios = [];         // 說明區內所有音訊區塊的 <audio>
      this.bigCtls = [];        // 每個大播放器各自的循環／靜音鍵：{ audio, loopBtn, muteBtn }
      this.knownDurs = new Map();
      this.hasAudio = false;
      this.lastNum = null;
      this.miniSpot = null;
      this.miniCatText = '';
      this.miniCatColor = '';
      this.miniTitleText = '';
      this.miniSubText = '';
      this.miniCoverUrl = null;
    }

    mount() {
      const panel = document.getElementById('panel');
      if (!panel) return;
      panel.classList.add('has-sound-player');
      this.buildHandle(panel);
      this.buildHeadCover(panel);
      this.buildMedium(panel);
      this.attachMediumGesture(this.medium);
      this.attachCollapseGesture(this.head);
      this.buildMini();
      this.mapApp.registerEntriesHint(spot => { this.onRender(spot); return null; });
      this.mapApp.onHook('panelReset', () => this.onPanelReset());
      // 分享連結指到某個聲音區塊時，手機的中卡狀態會把區塊藏起來，先展開成全卡
      this.mapApp.onHook('blockFocus', () => this.setSize('full'));
    }

    isMobile() { return window.matchMedia('(max-width:640px)').matches; }

    /* ---------- 跟手與吸附 ----------
       拖曳時卡片跟著手指走（往下 1:1，往上有阻尼），放開時才決定要不要換狀態：
       達標就執行 action（切尺寸或關閉），沒達標就彈回。換狀態時卡片高度會瞬間改變，
       用 FLIP 把視覺位置先固定在手指放開的地方，再交給 CSS transition 滑到新位置，不會跳一下。 */
    dragFollow(panel, dy) {
      if (!panel.classList.contains('is-sound-dragging')) this.dragSamples = [];
      panel.classList.add('is-sound-dragging');
      const y = dy > 0 ? dy : Math.max(-48, dy * 0.35);
      panel.style.transform = 'translateY(' + y + 'px)';
      // 記下最近 100 毫秒的位置，放開時用「手指最後的速度」決定滑到定位要多久：甩得快就快滑到，慢慢放就慢一點
      const now = performance.now();
      this.dragSamples.push({ y: dy, t: now });
      while (this.dragSamples.length > 1 && now - this.dragSamples[0].t > 100) this.dragSamples.shift();
    }

    dragVelocity() {
      const sm = this.dragSamples || [];
      if (sm.length < 2) return 0;
      const a = sm[0], b = sm[sm.length - 1];
      return b.t > a.t ? Math.abs(b.y - a.y) / (b.t - a.t) : 0;   // 像素／毫秒
    }

    dragRelease(panel, action, closing) {
      if (!panel.classList.contains('is-sound-dragging')) { if (action) action(); return; }
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const before = panel.getBoundingClientRect().top;
      const current = panel.style.transform;
      const match = /translateY\((-?[\d.]+)px\)/.exec(current);
      let offset = match ? parseFloat(match[1]) : 0;
      const velocity = this.dragVelocity();
      this.dragSamples = [];
      if (action) action();
      if (!calm && action) {
        offset += before - panel.getBoundingClientRect().top;
        panel.style.transform = 'translateY(' + offset + 'px)';
      }
      void panel.offsetHeight;   // 先讓上面的位置生效，再開 transition
      // 滑到定位的時間 = 剩下的距離 ÷ 手指最後的速度，夾在 140 到 300 毫秒；彈回最多 240
      const distance = closing ? Math.max(0, panel.offsetHeight + 28 - Math.max(0, offset)) : Math.abs(offset);
      let duration = Math.round(Math.min(300, Math.max(140, distance / Math.max(0.5, velocity))));
      if (!action) duration = Math.min(duration, 240);
      if (!calm) panel.style.transitionDuration = duration + 'ms';
      panel.classList.remove('is-sound-dragging');
      panel.style.transform = '';
      if (!calm) setTimeout(() => { if (!panel.classList.contains('is-sound-dragging')) panel.style.removeProperty('transition-duration'); }, duration + 80);
    }

    /* ---------- 建立一次性的新 DOM ---------- */

    buildHandle(panel) {
      const handle = document.createElement('div');
      handle.className = 'sound-handle';
      handle.setAttribute('role', 'button');
      handle.tabIndex = 0;
      handle.setAttribute('aria-label', t('expand_panel'));
      panel.insertBefore(handle, panel.firstChild);
      this.handle = handle;
      // 視窗寬度跨過手機斷點（轉向、拖寬視窗）時，圖示與標籤改照新斷點該看的那套狀態重畫
      window.matchMedia('(max-width:640px)').addEventListener('change', () => this.syncExpandIcon(this.isExpanded()));
      let startY = null, startT = 0, moved = false;
      handle.addEventListener('pointerdown', ev => {
        startY = ev.clientY; startT = performance.now(); moved = false;
        try { handle.setPointerCapture(ev.pointerId); } catch (err) {}
      });
      handle.addEventListener('pointermove', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        if (Math.abs(dy) < 6 && !moved) return;
        moved = true;
        this.dragFollow(panel, dy);
      });
      const endHandle = ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY, dt = Math.max(1, performance.now() - startT);
        startY = null;
        if (!moved) return;
        const up = dy < -30 || dy / dt < -0.5, down = dy > 30 || dy / dt > 0.5;
        const isFull = panel.classList.contains('is-sound-full');
        if (up && !isFull) this.dragRelease(panel, () => this.setSize('full'));
        else if (down && isFull) this.dragRelease(panel, () => this.setSize('medium'));
        else if (down && !isFull) this.dragRelease(panel, () => this.mapApp.closePanel(), true);
        else this.dragRelease(panel, null);
      };
      handle.addEventListener('pointerup', endHandle);
      handle.addEventListener('pointercancel', () => { startY = null; if (moved) this.dragRelease(panel, null); });
      handle.addEventListener('click', () => { if (!moved) this.toggleSize(); });
      // 鍵盤等效：上下滑動手勢分別對應方向鍵，Enter/Space 對應點擊（切換全卡／中卡）
      handle.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.toggleSize(); }
        else if (ev.key === 'ArrowUp') { ev.preventDefault(); this.setSize('full'); }
        else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (panel.classList.contains('is-sound-full')) this.setSize('medium');
          else this.mapApp.closePanel();
        }
      });
    }

    buildHeadCover(panel) {
      const cover = document.createElement('div');
      cover.className = 'sound-cover sound-head-cover';
      const head = panel.querySelector('.p-head');
      head.insertBefore(cover, head.firstChild);
      this.headCover = cover;
      this.head = head;
    }

    buildMedium(panel) {
      const el = document.createElement('div');
      el.className = 'sound-medium';
      el.innerHTML =
        '<div class="sound-medium-top">' +
          '<div class="sound-cover sound-medium-cover"></div>' +
          '<div class="sound-medium-text">' +
            '<div class="sound-cat"></div>' +
            '<div class="sound-title"></div>' +
            '<div class="sound-sub"></div>' +
          '</div>' +
        '</div>' +
        '<div class="sound-medium-controls">' +
          '<button class="sound-side-btn sound-medium-loop" type="button"><i class="fa-solid fa-repeat" aria-hidden="true"></i></button>' +
          '<button class="audio-play-btn sound-medium-play" type="button" aria-label="' + esc(t('play_audio_btn')) + '"><i class="fa-solid fa-play" aria-hidden="true"></i></button>' +
          '<button class="sound-side-btn sound-medium-mute" type="button"><i class="fa-solid fa-volume-high" aria-hidden="true"></i></button>' +
        '</div>' +
        '<div class="sound-medium-bar"><div class="sound-medium-fill"></div></div>' +
        '<div class="sound-medium-time"><span class="sound-medium-cur">0:00</span><span class="sound-medium-dur"></span></div>';
      const body = panel.querySelector('.p-body');
      panel.insertBefore(el, body);
      this.medium = el;
      this.mediumCat = el.querySelector('.sound-cat');
      this.mediumTitle = el.querySelector('.sound-title');
      this.mediumSub = el.querySelector('.sound-sub');
      this.mediumCover = el.querySelector('.sound-medium-cover');
      this.mediumBtn = el.querySelector('.sound-medium-play');
      this.mediumLoopBtn = el.querySelector('.sound-medium-loop');
      this.mediumMuteBtn = el.querySelector('.sound-medium-mute');
      this.mediumBar = el.querySelector('.sound-medium-bar');
      this.mediumFill = el.querySelector('.sound-medium-fill');
      this.mediumCur = el.querySelector('.sound-medium-cur');
      this.mediumDur = el.querySelector('.sound-medium-dur');
      this.mediumBtn.onclick = () => this.togglePlay();
      this.mediumLoopBtn.onclick = () => this.toggleLoop();
      this.mediumMuteBtn.onclick = () => this.toggleMute();
      this.initSeekAria(this.mediumBar);
      this.attachSeek(this.mediumBar);
    }

    /* 整張中卡都能滑／點展開收合，不侷限 .sound-handle 窄把手（播放鍵／進度條自行處理
       手勢，此處排除）。上滑或點擊展開大卡；下滑收成迷你列，效果同把手下滑。 */
    attachMediumGesture(el) {
      const IGNORE = '.sound-medium-play, .sound-medium-bar';
      let startY = null, startT = 0, moved = false;
      el.addEventListener('pointerdown', ev => {
        if (ev.target.closest(IGNORE)) return;
        startY = ev.clientY; startT = performance.now(); moved = false;
        try { el.setPointerCapture(ev.pointerId); } catch (err) {}
      });
      const panel = document.getElementById('panel');
      el.addEventListener('pointermove', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        if (Math.abs(dy) > 6) moved = true;
        if (moved) this.dragFollow(panel, dy);
      });
      el.addEventListener('pointerup', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        const dt = Math.max(1, performance.now() - startT);
        startY = null;
        if (dy < -30 || dy / dt < -0.5 || !moved) { this.dragRelease(panel, () => this.setSize('full')); return; }
        if (dy > 30 || dy / dt > 0.5) this.dragRelease(panel, () => this.mapApp.closePanel(), true);
        else this.dragRelease(panel, null);
      });
      el.addEventListener('pointercancel', () => { startY = null; if (moved) this.dragRelease(panel, null); });
    }

    /* .p-head 下滑收合成中卡，只做下滑、不做點擊（標題文字／編輯鈕本來就要點擊閱讀，
       點擊收合易誤觸）。只在手機＋有聲音投稿時生效：.p-head 電腦版也一直顯示，若不擋住
       會跟核心 togglePanelSize() 的 .wide／.p-expand 圖示互相覆寫，顯示狀態對不上。 */
    attachCollapseGesture(el) {
      const IGNORE = 'button, a, input, select, textarea, .spot-editor';
      const panel = document.getElementById('panel');
      let startY = null, startT = 0;
      el.addEventListener('pointerdown', ev => {
        if (!this.isMobile() || !panel.classList.contains('has-sound')) return;
        if (ev.target.closest(IGNORE)) return;
        startY = ev.clientY; startT = performance.now();
        try { el.setPointerCapture(ev.pointerId); } catch (err) {}
      });
      el.addEventListener('pointermove', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        if (dy > 6) this.dragFollow(panel, dy);
      });
      el.addEventListener('pointerup', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        const dt = Math.max(1, performance.now() - startT);
        startY = null;
        if (dy > 30 || dy / dt > 0.5) this.dragRelease(panel, () => this.setSize('medium'));
        else this.dragRelease(panel, null);
      });
      el.addEventListener('pointercancel', () => { startY = null; this.dragRelease(panel, null); });
    }

    /* 迷你列點擊會重開；往上滑時迷你列跟著手指走（阻尼 0.6、最多 60 點），放開時達門檻（距離 30 點或速度
       0.5 點/毫秒）就重開，沒達門檻彈回原位。手勢達標時標記 swiped，讓隨後補發的 click 略過，避免重複
       觸發 reopen()。跟著走的是迷你列自己（點位卡是重開後才升起），減少動態時彈回不做動畫。 */
    attachMiniGesture(el) {
      const IGNORE = '.sound-mini-play, .sound-mini-bar';
      let startY = null, startT = 0, swiped = false, moved = false;
      const follow = dy => { el.style.transform = dy < 0 ? 'translateY(' + Math.max(-60, dy * 0.6).toFixed(1) + 'px)' : ''; };
      const settle = () => {
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        el.classList.remove('is-sound-dragging');
        el.style.transition = calm ? 'none' : 'transform 0.2s var(--ease-out)';
        el.style.transform = '';
        if (calm) return;
        setTimeout(() => { el.style.transition = ''; }, 220);
      };
      el.addEventListener('pointerdown', ev => {
        swiped = false; moved = false;
        if (ev.target.closest(IGNORE)) return;
        startY = ev.clientY; startT = performance.now();
        try { el.setPointerCapture(ev.pointerId); } catch (err) {}
      });
      el.addEventListener('pointermove', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dy) < 4) return;   // 小抖動不算拖曳，維持點擊
        moved = true;
        el.classList.add('is-sound-dragging'); el.style.transition = 'none';
        follow(dy);
      });
      el.addEventListener('pointerup', ev => {
        if (startY == null) return;
        const dy = ev.clientY - startY;
        const dt = Math.max(1, performance.now() - startT);
        startY = null;
        if (dy < -30 || dy / dt < -0.5) {
          swiped = true;
          el.classList.remove('is-sound-dragging'); el.style.transition = ''; el.style.transform = '';
          this.reopen();
        } else if (moved) { swiped = true; settle(); }   // 拖了但沒達標：彈回，不當成點擊
      });
      el.addEventListener('pointercancel', () => { if (startY != null && moved) settle(); startY = null; });
      el.addEventListener('click', ev => {
        if (ev.target.closest(IGNORE)) return;
        if (swiped) return;
        this.reopen();
      });
    }

    buildMini() {
      const el = document.createElement('div');
      el.className = 'sound-mini';
      el.hidden = true;
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.setAttribute('aria-label', t('reopen_player_aria'));
      el.innerHTML =
        '<div class="sound-cover sound-mini-cover"></div>' +
        '<div class="sound-mini-info">' +
          '<div class="sound-cat"></div>' +
          '<div class="sound-title"></div>' +
          '<div class="sound-sub"></div>' +
        '</div>' +
        '<button class="audio-play-btn sound-mini-play" type="button" aria-label="' + esc(t('play_audio_btn')) + '"><i class="fa-solid fa-play" aria-hidden="true"></i></button>' +
        '<div class="sound-mini-bar"><div class="sound-mini-fill"></div></div>';
      document.body.appendChild(el);
      this.mini = el;
      if (window.ResizeObserver) {
        new ResizeObserver(() => { if (!el.hidden) this.updateMiniGap(); }).observe(el);
      }
      this.miniCover = el.querySelector('.sound-mini-cover');
      this.miniCatEl = el.querySelector('.sound-cat');
      this.miniTitleEl = el.querySelector('.sound-title');
      this.miniSubEl = el.querySelector('.sound-sub');
      this.miniBtn = el.querySelector('.sound-mini-play');
      this.miniBar = el.querySelector('.sound-mini-bar');
      this.miniFill = el.querySelector('.sound-mini-fill');
      this.miniBtn.onclick = (ev) => { ev.stopPropagation(); this.togglePlay(); };
      this.initSeekAria(this.miniBar);
      this.attachSeek(this.miniBar);
      this.attachMiniGesture(el);
      el.addEventListener('keydown', ev => {
        if (ev.target.closest('.sound-mini-play, .sound-mini-bar')) return;
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.reopen(); }
      });
    }

    /* ---------- 每次 renderEntries() 都會重跑一次 ---------- */

    onRender(spot) {
      const panel = document.getElementById('panel');
      // 說明區可以有多個音訊區塊：每個大播放器都套用插件版面，中卡／迷你列跟著最近一次播放的那一顆
      const wraps = Array.from(document.querySelectorAll('#entries .story .sc-list .audio-player'))
        .filter(w => { const a = w.querySelector('audio'); return a && a.getAttribute('src'); });
      this.audios = wraps.map(w => w.querySelector('audio'));
      this.hasAudio = this.audios.length > 0;
      this.audioEl = this.audios[0] || null;
      // <audio> 吃 preload="none"（見 viewer-core.js audioPlayerHtml() 註解，避免捲過卡片牆就整批下載），
      // duration 要等按下播放才會有值；.audio-player-dur 是同一顆音訊在說明區的播放器，用投稿時存的
      // 秒數欄位直接填字，不用等瀏覽器讀檔，借來當作播放前的預顯示值，播放後才換成 audio.duration 現測值。
      this.knownDurs = new Map(wraps.map(w => [w.querySelector('audio'), (w.querySelector('.audio-player-dur') || {}).textContent || '']));
      this.bigCtls = wraps.filter(w => w.classList.contains('audio-player-lg')).map(w => this.enhanceBigPlayer(w)).filter(Boolean);

      const isNewSpot = spot.num !== this.lastNum;
      this.lastNum = spot.num;
      if (isNewSpot) panel.classList.remove('is-sound-full');
      panel.classList.toggle('has-sound', this.hasAudio);

      const catEl = document.getElementById('panelCat');
      const catText = catEl ? catEl.textContent : '';
      const catColor = catEl ? catEl.style.color : '';
      const titleText = document.getElementById('panelTitle').textContent;
      const subRaw = document.getElementById('panelSub').innerHTML || '';
      const subText = subRaw.replace(/<br\s*\/?>/gi, ' ・ ').trim();

      this.mediumCat.textContent = catText;
      this.mediumCat.style.color = catColor;
      this.mediumTitle.textContent = titleText;
      this.mediumSub.textContent = subText;

      const url = this.coverUrlFor(spot, this.audioEl);
      panel.classList.toggle('has-sound-cover', !!url);
      this.paintCover(this.headCover, url);
      this.paintCover(this.mediumCover, url);

      this.syncExpandIcon(this.isExpanded());

      this.miniSpot = spot;
      this.miniCatText = catText;
      this.miniCatColor = catColor;
      this.miniTitleText = titleText;
      this.miniSubText = subText;
      this.miniCoverUrl = url;

      this.onAudioChanged();
      this.hideMini();
    }

    // 說明區的大播放器（.audio-player-lg）是電腦版跟手機全卡共用的同一顆，核心 audioPlayerHtml()
    // 沒有循環／靜音鍵，時間跟播放鍵各自佔一列太鬆。這裡把時間搬進按鈕列兩端（時間仍左右
    // 分居），按鈕居中一組，進度條獨立一列在下面；.audio-player-time 淨空後隱藏。只搬動既有節點＋
    // 插入新按鈕，核心 wireAudioPlayer() 靠 class 選取＋事件監聽都不受影響。
    enhanceBigPlayer(wrap) {
      const audio = wrap.querySelector('audio');
      const playBtn = wrap.querySelector('.audio-player-btn');
      if (!audio || !playBtn) return null;
      const controls = document.createElement('div');
      controls.className = 'sound-big-controls';
      wrap.insertBefore(controls, playBtn);

      const btns = document.createElement('div');
      btns.className = 'sound-big-btns';
      btns.insertAdjacentHTML('beforeend', '<button class="sound-side-btn sound-big-loop" type="button"><i class="fa-solid fa-repeat" aria-hidden="true"></i></button>');
      btns.appendChild(playBtn);
      btns.insertAdjacentHTML('beforeend', '<button class="sound-side-btn sound-big-mute" type="button"><i class="fa-solid fa-volume-high" aria-hidden="true"></i></button>');

      const curEl = wrap.querySelector('.audio-player-cur');
      const durEl = wrap.querySelector('.audio-player-dur');
      if (curEl) controls.appendChild(curEl);
      controls.appendChild(btns);
      if (durEl) controls.appendChild(durEl);

      const ctl = { audio, loopBtn: btns.querySelector('.sound-big-loop'), muteBtn: btns.querySelector('.sound-big-mute') };
      ctl.loopBtn.onclick = () => this.toggleLoop(audio);
      ctl.muteBtn.onclick = () => this.toggleMute(audio);
      return ctl;
    }

    onPanelReset() {
      if (!this.isMobile() || !this.hasAudio || !this.audioEl) return;
      this.showMini();
    }

    /* ---------- 封面圖：點位自己的 photo/thumb 欄位，沒有就用分類色＋唱片圖示頂替 ---------- */

    // 優先用這段錄音自己的封面（audio 區塊的 thumb，核心記在 .story-body 的 data-cover），沒有才用點位的圖
    coverUrlFor(spot, audio) {
      const body = audio && audio.closest('.story-body');
      return (body && body.dataset.cover) || this.mapApp.entryThumbUrl(spot) || null;
    }

    // 換成別段錄音播放時，標題列與迷你列的封面跟著換
    syncCover(audio) {
      const url = this.coverUrlFor(this.miniSpot, audio);
      document.getElementById('panel').classList.toggle('has-sound-cover', !!url);
      this.paintCover(this.headCover, url);
      this.paintCover(this.mediumCover, url);
      this.miniCoverUrl = url;
      this.paintCover(this.miniCover, url);
    }

    paintCover(el, url) {
      if (!el) return;
      el.hidden = !url;
      if (url) el.innerHTML = '<img src="' + esc(url) + '" alt="" loading="lazy">';
    }

    /* ---------- 手機中卡／全卡尺寸 ---------- */

    setSize(state) {
      const panel = document.getElementById('panel');
      const full = state === 'full';
      panel.classList.toggle('is-sound-full', full);
      this.syncExpandIcon(full);
    }

    toggleSize() {
      const panel = document.getElementById('panel');
      this.setSize(panel.classList.contains('is-sound-full') ? 'medium' : 'full');
    }

    // 目前算不算「展開」：手機看全卡，電腦看 .wide（兩套狀態各管各的，換視窗寬度時要照目前的那套重畫圖示）
    isExpanded() {
      const panel = document.getElementById('panel');
      return panel.classList.contains(this.isMobile() ? 'is-sound-full' : 'wide');
    }

    syncExpandIcon(expanded) {
      const btn = document.querySelector('#panel .p-expand');
      if (btn) {
        btn.title = t(expanded ? 'collapse_panel' : 'expand_panel');
        btn.setAttribute('aria-label', btn.title);
        btn.innerHTML = '<i class="fa-solid ' + (expanded ? 'fa-down-left-and-up-right-to-center' : 'fa-up-right-and-down-left-from-center') + '" aria-hidden="true"></i>';
      }
      if (this.handle) this.handle.setAttribute('aria-label', t(expanded ? 'collapse_panel' : 'expand_panel'));
    }

    /* ---------- 迷你列：退到探索地圖但音訊繼續播 ---------- */

    showMini() {
      if (!this.miniSpot) return;
      this.miniCatEl.textContent = this.miniCatText;
      this.miniCatEl.style.color = this.miniCatColor;
      this.miniTitleEl.textContent = this.miniTitleText;
      this.miniSubEl.textContent = this.miniSubText;
      this.paintCover(this.miniCover, this.miniCoverUrl);
      this.mini.hidden = false;
      document.body.classList.add('is-sound-mini-open');
      this.updateMiniGap();
    }

    hideMini() {
      this.mini.hidden = true;
      document.body.classList.remove('is-sound-mini-open');
      document.body.style.removeProperty('--sound-mini-gap');
    }

    // 左下地圖操作區／版權列往上推的距離：迷你列自身高度＋它的 bottom:10px 留白＋
    // 再留 10px 間距，跟現有的 10px 視覺節奏一致（見 sound-player.css 的 .is-sound-mini-open 規則）
    updateMiniGap() {
      const h = this.mini.getBoundingClientRect().height;
      document.body.style.setProperty('--sound-mini-gap', h ? (h + 20) + 'px' : '0px');
    }

    reopen() {
      if (!this.miniSpot) return;
      const panel = document.getElementById('panel');
      const cur = this.mapApp.getCurrentSpot();
      if (cur && cur.num === this.miniSpot.num) panel.classList.add('open');
      else this.mapApp.openPanel(this.miniSpot);
      this.hideMini();
    }

    /* ---------- 播放器：中卡／迷你列的按鈕與進度條都操作同一顆 <audio> ---------- */

    initSeekAria(bar) {
      bar.setAttribute('role', 'slider');
      bar.tabIndex = 0;
      bar.setAttribute('aria-label', t('seek_audio_aria'));
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '0');
      bar.setAttribute('aria-valuenow', '0');
    }

    attachSeek(bar) {
      let dragging = false;
      let rect = null;
      const seek = (clientX) => {
        const a = this.audioEl;
        if (!a || !a.duration || !rect) return;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        a.currentTime = ratio * a.duration;
        this.syncProgress();
      };
      bar.addEventListener('pointerdown', ev => {
        if (!this.audioEl) return;
        dragging = true;
        rect = bar.getBoundingClientRect();
        try { bar.setPointerCapture(ev.pointerId); } catch (err) {}
        seek(ev.clientX);
        ev.stopPropagation();
      });
      // rect 在拖曳開始時量一次就好：拖曳中每次 pointermove 都重量會跟 syncProgress()
      // 寫入的 style.width 輪流觸發強制重排（layout thrashing），拖曳期間位置不會變不需要重量。
      bar.addEventListener('pointermove', ev => { if (dragging) seek(ev.clientX); });
      bar.addEventListener('pointerup', () => { dragging = false; rect = null; });
      bar.addEventListener('pointercancel', () => { dragging = false; rect = null; });
      // 鍵盤等效：左右／上下鍵各跳 5 秒，Home/End 跳到頭尾，取代僅能用滑鼠拖曳的操作
      bar.addEventListener('keydown', ev => {
        const a = this.audioEl;
        if (!a || !a.duration) return;
        let handled = true;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') a.currentTime = Math.min(a.duration, a.currentTime + 5);
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') a.currentTime = Math.max(0, a.currentTime - 5);
        else if (ev.key === 'Home') a.currentTime = 0;
        else if (ev.key === 'End') a.currentTime = a.duration;
        else handled = false;
        if (!handled) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.syncProgress();
      });
    }

    togglePlay() {
      const a = this.audioEl;
      if (!a) return;
      if (a.paused) a.play().catch(() => {}); else a.pause();
    }

    // 循環／靜音的狀態直接讀寫 <audio> 本身，不另外存旗標——renderEntries() 每次都重建 <audio>，
    // 換點位時自然重置回預設值。中卡的按鈕作用在 this.audioEl，大播放器的按鈕作用在自己那一顆。
    toggleLoop(a) {
      a = a || this.audioEl;
      if (!a) return;
      a.loop = !a.loop;
      this.syncLoopIcon();
    }

    toggleMute(a) {
      a = a || this.audioEl;
      if (!a) return;
      a.muted = !a.muted;
      this.syncMuteIcon();
    }

    onAudioChanged() {
      this.syncAll();
      const onlyCurrent = (el, fn) => () => { if (el === this.audioEl) fn(); };
      this.audios.forEach(el => {
        el.addEventListener('play', () => {
          this.audios.forEach(o => { if (o !== el && !o.paused) o.pause(); });
          this.audioEl = el;
          this.syncCover(el);
          this.syncAll();
        });
        el.addEventListener('pause', onlyCurrent(el, () => this.syncPlayIcon(false)));
        el.addEventListener('ended', onlyCurrent(el, () => this.syncPlayIcon(false)));
        el.addEventListener('timeupdate', onlyCurrent(el, () => this.syncProgress()));
        el.addEventListener('loadedmetadata', onlyCurrent(el, () => this.syncProgress()));
      });
    }

    syncAll() {
      const a = this.audioEl;
      this.syncPlayIcon(!!a && !a.paused);
      this.syncLoopIcon();
      this.syncMuteIcon();
      this.syncProgress();
    }

    syncPlayIcon(playing) {
      const cls = 'fa-solid fa-' + (playing ? 'pause' : 'play');
      this.mediumBtn.querySelector('i').className = cls;
      this.miniBtn.querySelector('i').className = cls;
    }

    syncLoopIcon() {
      const paint = (btn, on) => {
        if (!btn) return;
        const label = t(on ? 'loop_off_btn' : 'loop_on_btn');
        btn.classList.toggle('on', on);
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', String(on));
      };
      paint(this.mediumLoopBtn, !!this.audioEl && this.audioEl.loop);
      this.bigCtls.forEach(c => paint(c.loopBtn, c.audio.loop));
    }

    syncMuteIcon() {
      const paint = (btn, on) => {
        if (!btn) return;
        const label = t(on ? 'mute_off_btn' : 'mute_on_btn');
        btn.classList.toggle('on', on);
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', String(on));
        btn.querySelector('i').className = 'fa-solid ' + (on ? 'fa-volume-xmark' : 'fa-volume-high');
      };
      paint(this.mediumMuteBtn, !!this.audioEl && this.audioEl.muted);
      this.bigCtls.forEach(c => paint(c.muteBtn, c.audio.muted));
    }

    syncProgress() {
      const a = this.audioEl;
      const ratio = (a && a.duration) ? Math.min(1, a.currentTime / a.duration) : 0;
      this.mediumFill.style.transform = 'scaleX(' + ratio + ')';
      this.miniFill.style.transform = 'scaleX(' + ratio + ')';
      this.mediumCur.textContent = a ? this.mapApp.fmtDur(a.currentTime) : '0:00';
      this.mediumDur.textContent = (a && a.duration) ? this.mapApp.fmtDur(a.duration) : (this.knownDurs.get(a) || '');
      const dur = (a && a.duration) ? a.duration : 0;
      const cur = a ? a.currentTime : 0;
      const valuetext = (a && a.duration)
        ? this.mapApp.fmtDur(cur) + ' / ' + this.mapApp.fmtDur(dur)
        : '0:00';
      this.setSeekAria(this.mediumBar, dur, cur, valuetext);
      this.setSeekAria(this.miniBar, dur, cur, valuetext);
    }

    setSeekAria(bar, dur, cur, valuetext) {
      bar.setAttribute('aria-valuemax', Math.round(dur));
      bar.setAttribute('aria-valuenow', Math.round(cur));
      bar.setAttribute('aria-valuetext', valuetext);
    }
  }

  new SoundPlayerPlugin().init(window.MapApp);
})();
