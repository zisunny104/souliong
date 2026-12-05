// 點位卡展開與縮回大卡片的動畫：寬度單調補間、內容欄數不在動畫中途跳動、動畫途中再按不卡住、結束後沒有殘留 class、偏好減少動態時直接套用。
// 隔離專案加模擬地圖引擎。用法：node tools/panelresizecheck.js（需 Playwright、Chromium、PHP CLI）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
(async () => {
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-layout-')), port = 24600 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; return $c;');
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false, categoryDirectory: true }, contrib: { kinds: ['text'] } }));
    const spots = ['古蹟', '小吃', '公園', '市集', '廟宇', '老街'].map((c, i) => ({ id: 'spot' + i, kind: 'spot', project: 'test', num: i + 1, item_num: i + 1, title: '點位' + (i + 1), cat: 'c' + i, cat_label: c, color: '#aa3311', name: '管理者', lat: 24 + i * .01, lon: 120 + i * .01, created_at: '2026-10-07T10:00:00Z' }));
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', spots.map(JSON.stringify).join('\n') + '\n');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const context = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW' }), page = await context.newPage();
    await context.addInitScript(() => { window.maplibregl = {}; });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(k,s){(window.testLayers||=({}))[k]=s;} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    await context.route('**/*', async route => {
      const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
      if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
      return route.continue();
    });
    const open = async (w, h) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(base + '/test'); await page.evaluate(() => localStorage.setItem('ctlCollapsed', '0')); await page.reload();
      await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
    };
    const topAtCenter = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t && (t.closest(s) ? s : t.id || t.className); }, sel);

    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    const entries = [1, 2, 3, 4, 5, 6, 7, 8].map(i => ({ id: 'entry' + i, kind: 'text', project: 'test', item_num: 1, name: '投稿者', license: 'cc-by-nc', comment: '投稿內容 ' + i, created_at: '2026-10-07T10:0' + i + ':00Z' }));
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', [spot, ...entries].map(JSON.stringify).join('\n') + '\n');
    const openPanel = async (w, h) => { await open(w, h); await page.evaluate(() => window.testLayers.spots[0].onClick()); await page.waitForSelector('#panel.open .gallery .entry', { state: 'attached' }); await page.waitForTimeout(500); };
    // 動畫期間逐幀取樣：panel 寬度、投稿卡的欄數
    const sample = async (clicks) => {
      await page.evaluate(() => { window.__f = []; const s = () => { const p = document.getElementById('panel'); const xs = new Set([...document.querySelectorAll('#panel .gallery .entry')].map(e => Math.round(e.getBoundingClientRect().left))); window.__f.push({ t: performance.now(), pw: p.getBoundingClientRect().width, cols: xs.size, resizing: p.classList.contains('is-resizing'), over: Math.round(p.querySelector('.p-body').getBoundingClientRect().bottom - p.getBoundingClientRect().bottom) }); window.__raf = requestAnimationFrame(s); }; s(); });
      await clicks();
      await page.waitForTimeout(900);
      return page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__f; });
    };
    const analyse = (f) => { const idx = f.map((x, i) => i && Math.abs(x.pw - f[i - 1].pw) > 0.5 ? i : -1).filter(i => i > 0); const seg = f.slice(Math.max(0, idx[0] - 1), idx[idx.length - 1] + 2); const mid = seg.slice(2, -1); return { frames: seg.length, maxOver: Math.max(...f.map(x => x.over)), widths: seg.map(x => x.pw), midColChanges: mid.slice(1).filter((x, i) => x.cols !== mid[i].cols).length, colsAtStart: seg[1].cols, colsAtEnd: seg[seg.length - 1].cols }; };
    const clickExpand = () => page.locator('#panel .p-expand').click();
    await openPanel(1280, 900);
    const widthBefore = await page.evaluate(() => document.getElementById('panel').getBoundingClientRect().width);
    // 1. 展開：寬度單調增加、欄數在動畫中途不變
    let a = analyse(await sample(clickExpand));
    assert.ok(a.frames >= 8, '展開動畫至少 8 幀：' + a.frames);
    assert.ok(a.widths.every((w, i) => !i || w >= a.widths[i - 1] - 0.5), '展開時寬度要單調增加：' + a.widths.join(','));
    assert.equal(a.midColChanges, 0, `展開中途欄數不該變（跳動）：${JSON.stringify(a)}`);
    assert.ok(a.maxOver <= 1, '展開動畫中內容不該超出卡片下緣：' + a.maxOver);
    assert.ok(a.colsAtEnd >= 2, '展開後投稿牆要多欄：' + a.colsAtEnd);
    // 2. 縮回：寬度單調減少、欄數在動畫中途不變、回到原寬
    a = analyse(await sample(clickExpand));
    assert.ok(a.widths.every((w, i) => !i || w <= a.widths[i - 1] + 0.5), '縮回時寬度要單調減少：' + a.widths.join(','));
    assert.equal(a.midColChanges, 0, `縮回中途欄數不該變（跳動）：${JSON.stringify(a)}`);
    assert.ok(a.maxOver <= 1, '縮回動畫中內容不該超出卡片下緣（內容區要在卡片內捲動）：' + a.maxOver);
    const state = () => page.evaluate(() => { const p = document.getElementById('panel'); return { w: Math.round(p.getBoundingClientRect().width), wide: p.classList.contains('wide'), resizing: p.classList.contains('is-resizing'), v: p.style.getPropertyValue('--panel-inner-w'), anims: p.getAnimations().length }; });
    let s = await state();
    assert.ok(Math.abs(s.w - widthBefore) <= 1 && !s.wide && !s.resizing && !s.v && !s.anims, '縮回後要回到原寬且沒有殘留：' + JSON.stringify({ s, widthBefore }));
    // 3. 動畫途中再按：接著走，最後狀態一致、沒有殘留
    await clickExpand(); await page.waitForTimeout(90); await clickExpand(); await page.waitForTimeout(700);
    s = await state();
    assert.ok(!s.wide && !s.resizing && !s.v && !s.anims && Math.abs(s.w - widthBefore) <= 1, '連按兩下後要回到原狀：' + JSON.stringify(s));
    await clickExpand(); await page.waitForTimeout(90); await clickExpand(); await page.waitForTimeout(90); await clickExpand(); await page.waitForTimeout(700);
    s = await state();
    assert.ok(s.wide && !s.resizing && !s.v && !s.anims, '連按三下後要是展開狀態且沒有殘留：' + JSON.stringify(s));
    await clickExpand(); await page.waitForTimeout(500);
    // 4. 偏好減少動態：直接套用，沒有動畫
    const rctx = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } }), rpage = await rctx.newPage();
    await rctx.addInitScript(() => { window.maplibregl = {}; });
    await rctx.route('**/*', async route => { const url = new URL(route.request().url()); if (url.origin !== base) return route.abort(); if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine }); return route.continue(); });
    await rpage.goto(base + '/test'); await rpage.waitForFunction(() => window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
    await rpage.evaluate(() => window.testLayers.spots[0].onClick()); await rpage.waitForSelector('#panel.open .gallery .entry', { state: 'attached' }); await rpage.waitForTimeout(500);
    await rpage.locator('#panel .p-expand').click();
    assert.equal(await rpage.evaluate(() => document.getElementById('panel').getAnimations().length), 0, '減少動態時不該有動畫');
    assert.ok(await rpage.evaluate(() => document.getElementById('panel').classList.contains('wide') && !document.getElementById('panel').classList.contains('is-resizing')));
    assert.ok(!errors.length, errors.join('|'));
    console.log('PASS：點位卡展開與縮回寬度單調補間、內容欄數不在動畫中途跳動、動畫途中再按不卡住、沒有殘留、減少動態直接套用');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})();
