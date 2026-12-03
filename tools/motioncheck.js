// 觸控動態：圖示鈕按下時裡面的圖示縮一下，放開彈回；系統設定減少動態時不縮。
// 隔離專案加模擬地圖引擎。用法：node tools/motioncheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-motion-')), port = 24500 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; return $c;');
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false }, contrib: { kinds: ['text'] } }));
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', JSON.stringify(spot) + '\n');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(k,s){(window.testLayers||=({}))[k]=s;} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    for (const [motion, expectScale] of [['no-preference', true], ['reduce', false]]) {
      const context = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', reducedMotion: motion, viewport: { width: 1280, height: 800 } }), page = await context.newPage();
      await context.addInitScript(() => { window.maplibregl = {}; });
      await context.route('**/*', async route => {
        const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
        if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
        return route.continue();
      });
      await page.goto(base + '/test'); await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0, null, { timeout: 15000 });
      const scaleOf = () => page.evaluate(() => { const i = document.querySelector('#collapseBtn > i'); return i ? getComputedStyle(i).transform : 'none'; });
      assert.equal(await scaleOf(), 'none', motion + '：沒按時圖示不該縮');
      const box = await page.locator('#collapseBtn').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      const pressed = await scaleOf();
      if (expectScale) assert.match(pressed, /^matrix\(0\.8/, motion + '：按下時圖示要縮到約 0.82，實際 ' + pressed);
      else assert.equal(pressed, 'none', motion + '：減少動態不該縮，實際 ' + pressed);
      await page.mouse.up();
      await page.waitForTimeout(400);
      assert.ok(['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(await scaleOf()), motion + '：放開後圖示要回到原大小');
      await context.close();
    }
    console.log('PASS：圖示鈕按下縮放，放開彈回，減少動態時不縮');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
