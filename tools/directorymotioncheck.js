// 左上卡展開目錄與收合的寬度、高度補間：視窗 641 到 720 寬展開也有明顯變化、動畫中途尺寸介於前後之間、收合時內容保留到結束、偏好減少動態時直接套用。
// 隔離專案加模擬地圖引擎。用法：node tools/directorymotioncheck.js（需 Playwright、Chromium、PHP CLI）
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

    const size = () => page.evaluate(() => { const c = document.getElementById('controls'), r = c.getBoundingClientRect(), b = document.getElementById('controlsBody'); return { w: Math.round(r.width), h: Math.round(r.height), body: getComputedStyle(b).display, cls: c.className }; });
    const waitIdle = () => page.waitForFunction(() => !document.getElementById('controls').getAnimations().length, null, { timeout: 3000 });
    // 1. 視窗 641–720 寬：展開要有明顯變化（原本只多 0 到 28 點）
    for (const w of [660, 700, 720, 768, 1024]) {
      await open(w, 900);
      const before = await size();
      await page.locator('#directoryExpandBtn').click(); await waitIdle();
      const after = await size();
      const clear = await page.evaluate(() => document.getElementById('topright').getBoundingClientRect().left - document.getElementById('controls').getBoundingClientRect().right);
      assert.ok(clear >= 8, `${w} 寬展開的左上卡不該蓋到右上角按鈕群：間距 ${clear}`);
      assert.ok(after.w - before.w >= 60, `${w} 寬展開只變 ${after.w - before.w} 點：${JSON.stringify({ before, after })}`);
      assert.equal(await page.locator('#directoryExpandBtn').getAttribute('aria-pressed'), 'true');
      await page.locator('#directoryExpandBtn').click(); await waitIdle();
      assert.equal((await size()).w, before.w, `${w} 寬收回後寬度要回到原值`);
    }
    // 2. 展開時寬度有補間：點下去約 90ms 後，寬度介於前後之間
    await open(768, 900);
    const w0 = (await size()).w;
    await page.locator('#directoryExpandBtn').click(); await page.waitForTimeout(90);
    const mid = await size(); await waitIdle(); const w1 = (await size()).w;
    assert.ok(mid.w > w0 && mid.w < w1, `展開中途寬度要在 ${w0} 與 ${w1} 之間，實際 ${mid.w}`);
    // 3. 收合有補間：中途高度介於前後之間，且內容還在，結束後才隱藏
    await open(1024, 900);
    const full = await size();
    await page.locator('#collapseBtn').click(); await page.waitForTimeout(90);
    const mid2 = await size(); await waitIdle(); const end2 = await size();
    assert.ok(mid2.h < full.h && mid2.h > end2.h, `收合中途高度要在 ${full.h} 與 ${end2.h} 之間，實際 ${mid2.h}`);
    assert.notEqual(mid2.body, 'none', '收合動畫期間內容要保留');
    assert.equal(end2.body, 'none', '動畫結束後內容才隱藏');
    assert.ok(end2.h < 80, '收合後只剩標題列：' + end2.h);
    // 4. 再展開有補間
    await page.locator('#collapseBtn').click(); await page.waitForTimeout(90);
    const mid3 = await size(); await waitIdle(); const end3 = await size();
    assert.ok(mid3.h > end2.h && mid3.h < end3.h, `展開中途高度要在 ${end2.h} 與 ${end3.h} 之間，實際 ${mid3.h}`);
    assert.equal(end3.h, full.h, '展開後高度回到原值');
    // 5. 點位卡開著時，展開的左上卡仍不蓋到它（768）
    await open(768, 1024);
    await page.locator('#directoryExpandBtn').click(); await waitIdle();
    await page.evaluate(() => window.testLayers.spots[0].onClick()); await page.waitForTimeout(500); await waitIdle().catch(() => {});
    const gap = await page.evaluate(() => document.getElementById('panel').getBoundingClientRect().left - document.getElementById('controls').getBoundingClientRect().right);
    assert.ok(gap >= 0, '點位卡開著時展開的左上卡不該蓋到它：間距 ' + gap);
    // 6. 偏好減少動態：直接套用、沒有動畫
    const rctx = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', reducedMotion: 'reduce' }), rpage = await rctx.newPage();
    await rctx.addInitScript(() => { window.maplibregl = {}; });
    await rctx.route('**/*', async route => { const url = new URL(route.request().url()); if (url.origin !== base) return route.abort(); if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine }); return route.continue(); });
    await rpage.setViewportSize({ width: 1024, height: 900 }); await rpage.goto(base + '/test'); await rpage.evaluate(() => localStorage.setItem('ctlCollapsed', '0')); await rpage.reload();
    await rpage.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0, null, { timeout: 15000 });
    await rpage.locator('#collapseBtn').click();
    assert.equal(await rpage.evaluate(() => document.getElementById('controls').getAnimations().length), 0, '減少動態時不該有動畫');
    assert.ok(!errors.length, errors.join('|'));
    console.log('PASS：展開目錄在 660 到 1024 寬都有明顯變化、展開與收合有寬高補間、收合時內容保留到結束、點位卡開著不重疊、減少動態直接套用');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})();
