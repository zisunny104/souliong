// 展開／收合圖示與狀態一致：控制卡收合鈕、點位卡展開鈕、聲音卡把手標籤，
// 在點擊、自動收合、關閉重開、跨手機斷點等切換後都要對得上。用法：node tools/iconcheck.js
// 聲音卡（手機底部抽屜）跟手與吸附：拖曳時卡片跟著手指，放開依距離或速度換狀態或彈回，換狀態不跳。
// 隔離專案加模擬地圖引擎，用滑鼠產生 pointer 事件。用法：node tools/sheetcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-sheet-')), port = 24300 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; return $c;');
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false }, contrib: { kinds: ['text', 'audio'] } }));
    const n = 8000, wav = Buffer.alloc(44 + n * 2); wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
    fs.writeFileSync(tmp + '/projects/test/sound.wav', wav);
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    const edit = { ...spot, id: 'spot2', edit_of: 'spot1', content: [{ id: 't1', kind: 'text', comment: '點位介紹。'.repeat(20) }, { id: 'a1', kind: 'audio', media: 'sound.wav', comment: '聲音說明' }], created_at: '2026-10-07T11:00:00Z' }; delete edit.num;
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', [spot, edit].map(JSON.stringify).join('\n') + '\n');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(k,s){(window.testLayers||=({}))[k]=s;} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    const context = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), page = await context.newPage();
    await context.addInitScript(() => { window.maplibregl = {}; });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
      if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
      return route.continue();
    });
    const mk = async (w, h, touch) => { const c = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch }), p = await c.newPage();
      await c.addInitScript(() => { window.maplibregl = {}; });
      await c.route('**/*', async route => { const url = new URL(route.request().url()); if (url.origin !== base) return route.abort(); if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine }); return route.continue(); });
      p.on('pageerror', e => console.log('頁面錯誤', e.message)); return p; };
    const snap = (page) => page.evaluate(() => {
      const mob = matchMedia('(max-width:640px)').matches, c = document.getElementById('controls'), cb = document.getElementById('collapseBtn').innerHTML, pn = document.getElementById('panel'), pe = pn.querySelector('.p-expand'), h = pn.querySelector('.sound-handle');
      return { mob, ctlCollapsed: c.classList.contains('collapsed'), ctlIcon: /chevron-(\w+)/.exec(cb)?.[1], wide: pn.classList.contains('wide'), full: pn.classList.contains('is-sound-full'), open: pn.classList.contains('open'),
        peIcon: pe ? (/fa-(down-left|up-right)/.exec(pe.innerHTML) || [])[1] : null, peTitle: pe && pe.title, handle: h && h.getAttribute('aria-label') };
    });
    const bad = [];
    const check = (tag, s) => {
      if (s.ctlIcon !== (s.ctlCollapsed ? 'right' : 'down')) bad.push(tag + '：控制卡' + (s.ctlCollapsed ? '收合' : '展開') + '但圖示是 chevron-' + s.ctlIcon);
      const ex = s.mob ? s.full : s.wide;
      if (s.peIcon && s.peIcon !== (ex ? 'down-left' : 'up-right')) bad.push(tag + '：展開狀態=' + ex + ' 但展開鈕圖示是 ' + s.peIcon);
      if (s.mob && s.handle && !s.handle.includes(ex ? '縮回' : '展開')) bad.push(tag + '：展開狀態=' + ex + ' 但把手標籤是 ' + s.handle);
    };
    const openSpot = async (page) => { await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 }); await page.evaluate(() => window.testLayers.spots[0].onClick()); await page.waitForTimeout(600); };

    // 手機
    const m = await mk(390, 844, true);
    await m.goto(base + '/test'); await m.waitForSelector('#collapseBtn'); await m.waitForTimeout(500);
    check('手機 初始', await snap(m));
    await m.locator('#collapseBtn').click(); check('手機 點收合鈕一次', await snap(m));
    await m.locator('#collapseBtn').click(); check('手機 點收合鈕兩次', await snap(m));
    await openSpot(m); check('手機 開聲音點位（左上卡自動收）', await snap(m));
    await m.locator('#panel .sound-handle').click(); await m.waitForTimeout(500); check('手機 點把手進全卡', await snap(m));
    await m.locator('#collapseBtn').click({ force: true }).catch(() => {}); check('手機 全卡時點收合鈕', await snap(m));
    await m.evaluate(() => MapApp.closePanel()); await m.waitForTimeout(600); check('手機 關閉卡片（迷你列）', await snap(m));
    await m.evaluate(() => window.testLayers.spots[0].onClick()); await m.waitForTimeout(600); check('手機 同一點位重開', await snap(m));
    await m.setViewportSize({ width: 1000, height: 700 }); await m.waitForTimeout(500); check('手機→桌機寬度', await snap(m));

    // 桌機
    const d = await mk(1000, 700, false);
    await d.goto(base + '/test'); await d.waitForSelector('#collapseBtn'); await d.waitForTimeout(500);
    check('桌機 初始', await snap(d));
    await openSpot(d); check('桌機 開點位', await snap(d));
    await d.locator('#panel .p-expand').click(); await d.waitForTimeout(400); check('桌機 點展開鈕', await snap(d));
    await d.evaluate(() => MapApp.closePanel()); await d.waitForTimeout(500); check('桌機 展開狀態下關閉', await snap(d));
    await d.evaluate(() => window.testLayers.spots[0].onClick()); await d.waitForTimeout(600); check('桌機 展開過後重開', await snap(d));
    await d.locator('#panel .p-expand').click(); await d.waitForTimeout(400); check('桌機 再點縮小鈕', await snap(d));
    await d.setViewportSize({ width: 390, height: 844 }); await d.waitForTimeout(500); check('桌機→手機寬度', await snap(d));
    assert.equal(bad.length, 0, '展開／收合圖示與狀態對不上：\n  ' + bad.join('\n  '));
    console.log('PASS：控制卡收合鈕、點位卡展開鈕與聲音卡把手的圖示標籤，在各種切換下都跟狀態一致');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
