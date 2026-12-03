// 觸控範圍：手機（粗指標）上，小圖示鈕實際可點的高度約 44、寬度不被鄰居搶走；滑鼠環境不變。
// 隔離專案加模擬地圖引擎。用法：node tools/tapcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-tap-')), port = 24400 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; return $c;');
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false, pages: true, categoryDirectory: true }, contrib: { kinds: ['text'] } }));
    fs.writeFileSync(tmp + '/projects/test/pages.json', JSON.stringify({ rev: 'r1', pages: [{ id: 'p1', title: '關於', md: '說明' }] }));
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', JSON.stringify(spot) + '\n');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(k,s){(window.testLayers||=({}))[k]=s;} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    // 量某顆鈕實際可點的高度：沿垂直線每 1 點探測，連續落在這顆鈕（或它的子孫）上的長度
    const effectiveHeight = (page, sel) => page.evaluate(s => {
      const el = document.querySelector(s); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; let n = 0;
      for (let y = Math.floor(r.top - 30); y < r.bottom + 30; y++) { const t = document.elementFromPoint(x, y); if (t && (el === t || el.contains(t))) n++; }
      return n;
    }, sel);
    for (const [mobile, expectTall] of [[true, true], [false, false]]) {
      const context = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', viewport: { width: 390, height: 844 }, hasTouch: mobile, isMobile: mobile }), page = await context.newPage();
      await context.addInitScript(() => { window.maplibregl = {}; });
      await context.route('**/*', async route => {
        const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
        if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
        return route.continue();
      });
      await page.goto(base + '/test'); await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), mobile, '環境的指標類型不對');
      await page.evaluate(() => { MapApp.closePanel(); window.testLayers.spots[0].onClick(); });
      await page.waitForTimeout(500);
      await page.evaluate(() => { const c = document.getElementById('controls'); if (c && c.classList.contains('collapsed')) document.getElementById('collapseBtn').click(); });
      await page.waitForTimeout(400);
      for (const sel of ['#collapseBtn', '#pagesBtn', '#topRightToggle', '#panel .p-close', '#title', '.ctl-foot-note a']) {
        const h = await effectiveHeight(page, sel);
        if (expectTall) assert.ok(h >= 42, `${sel} 可點高度要約 44，實際 ${h}`);
        else assert.ok(h <= 34, `滑鼠環境 ${sel} 的可點範圍不該被撐大，實際 ${h}`);
      }
      // 相鄰的鈕不能互相搶：說明鈕左右兩側各取鈕邊外 2 點，不該落在說明鈕上
      if (expectTall) {
        const stolen = await page.evaluate(() => { const el = document.querySelector('#pagesBtn'), r = el.getBoundingClientRect(), y = r.top + r.height / 2; return [r.left - 5, r.right + 5].filter(x => { const t = document.elementFromPoint(x, y); return t && el.contains(t); }).length; });
        assert.equal(stolen, 0, '說明鈕橫向撐太多，會搶到鄰居的點擊');
      }
      await context.close();
    }
    console.log('PASS：手機上小圖示鈕可點高度約 44，橫向不搶鄰居，滑鼠環境不變');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
