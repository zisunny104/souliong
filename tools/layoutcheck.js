// 小螢幕版面：右上漢堡不擋左上卡的收合鈕、平板展開的左上卡不蓋右邊點位卡、手機點位卡升起時左上卡自動讓位。
// 隔離專案加模擬地圖引擎。用法：node tools/layoutcheck.js（需 Playwright、Chromium、PHP CLI）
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

    // 1. 漢堡不擋收合鈕：320 預設、320／360／390 左上展開
    for (const [w, h, expand] of [[320, 640, false], [320, 640, true], [360, 740, true], [390, 844, true]]) {
      await open(w, h);
      if (expand) await page.locator('#directoryExpandBtn').click();
      await page.waitForTimeout(400);
      assert.equal(await topAtCenter('#collapseBtn'), '#collapseBtn', `${w} 寬${expand ? '展開時' : ''}收合鈕被別的東西蓋住`);
    }
    // 2. 平板 768：展開的左上卡不蓋右邊點位卡
    await open(768, 1024);
    await page.locator('#directoryExpandBtn').click();
    await page.evaluate(() => window.testLayers.spots[0].onClick());
    await page.waitForTimeout(500);
    const gap = await page.evaluate(() => document.getElementById('panel').getBoundingClientRect().left - document.getElementById('controls').getBoundingClientRect().right);
    assert.ok(gap >= 0, '768 寬展開的左上卡不該蓋到點位卡：間距 ' + gap);
    // 3. 手機：點位卡升起時左上卡自動收合，不寫回偏好；之後自己展開就照使用者的
    await open(390, 844);
    assert.equal(await page.locator('#controls').evaluate(el => el.classList.contains('collapsed')), false);
    await page.evaluate(() => window.testLayers.spots[0].onClick());
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#controls').evaluate(el => el.classList.contains('collapsed')), true, '手機點位卡升起，左上卡要自動收合');
    assert.equal(await page.evaluate(() => localStorage.getItem('ctlCollapsed')), '0', '自動收合不寫回偏好');
    await page.locator('#collapseBtn').click();
    assert.equal(await page.locator('#controls').evaluate(el => el.classList.contains('collapsed')), false, '使用者自己展開要尊重');
    await page.evaluate(() => { const p = window.testLayers.spots[0]; p.onClick(); });   // 同一張卡重畫不再強制收合
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#controls').evaluate(el => el.classList.contains('collapsed')), false, '卡片已開著時重畫不能再收合');
    // 4. 桌機：點位卡升起不影響左上卡
    await open(1280, 800);
    await page.evaluate(() => window.testLayers.spots[0].onClick());
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#controls').evaluate(el => el.classList.contains('collapsed')), false, '桌機不自動收合');
    assert.deepEqual(errors, [], '頁面錯誤：' + errors.join(' | '));
    console.log('PASS：手機漢堡不擋收合鈕、平板展開不蓋點位卡、點位卡升起時左上卡讓位');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
