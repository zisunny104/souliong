// 軟鍵盤：模擬 visualViewport 縮到 400 點高，聚焦底部欄位後要被捲進可視範圍，內容區要留出鍵盤高度。
// 用法：node tools/keyboardcheck.js（需 Playwright、Chromium、PHP CLI）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
(async () => {
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-kb-')), port = 24800 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; $c["primary_pin"]=""; $c["ip_salt"]="isolated-flow-test"; return $c;');
    const meta = { title: '測試地圖', features: { upload: true, contentEdit: true, delegation: false, identity: false, map3d: false }, contributionAccess: { enabled: true, starts_at: null, expires_at: null }, contrib: { kinds: ['text'], newSpot: 'contributor' } };
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify(meta));
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'test', cat_label: '測試類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, content: [{ id: 'text1', kind: 'text', comment: '初版' }], created_at: '2026-10-07T10:00:00Z' };
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', JSON.stringify(spot) + '\n');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} getCenter(){return {lat:24,lon:120};} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(k,s){(window.testLayers||=({}))[k]=s;} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    const auth = JSON.parse(execFileSync('php', ['-r', 'require ' + JSON.stringify(tmp + '/api/security.php') + '; $cfg=require ' + JSON.stringify(tmp + '/api/config.php') + '; $token=primary_session_issue($cfg,"cfg"); echo json_encode(["name"=>PRIMARY_COOKIE,"token"=>$token]);'], { encoding: 'utf8' }));
    const newPage = async (mobile) => {
      const context = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', viewport: { width: 390, height: 844 }, hasTouch: mobile, isMobile: mobile }), page = await context.newPage();
      await context.addInitScript(() => { window.maplibregl = {}; });
      await context.addCookies([{ name: auth.name, value: auth.token, url: base }]);   // 主要管理者：有 edit_spots，才看得到編輯按鈕
      await context.route('**/*', async route => {
        const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
        if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
        return route.continue();
      });
      page._errors = []; page._native = [];
      page.on('pageerror', e => page._errors.push(e.message));
      page.on('dialog', d => { if (d.type() === 'beforeunload') { d.accept(); return; } page._native.push(d.type()); d.dismiss(); });   // 離開頁面的提醒放行，其他原生對話框都記下來
      return page;
    };
    const height = (page, sel) => page.locator(sel).evaluate(el => Math.round(el.getBoundingClientRect().height));

    const p = await newPage(true);
    await p.addInitScript(() => {
      const vv = new EventTarget(); vv.height = 844; vv.offsetTop = 0; window.__vv = vv;
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    });
    await p.goto(base + '/test'); await p.waitForSelector('#uploadBtn'); await p.locator('#uploadBtn').click(); await p.waitForTimeout(400);
    await p.locator('#contribModal #pickBtn').click(); await p.waitForTimeout(400);
    await p.locator('#contribModal details.contrib-author-link summary').click();
    const field = p.locator('#authorUrl');
    await p.evaluate(() => { __vv.height = 400; __vv.dispatchEvent(new Event('resize')); });
    await field.focus(); await p.waitForTimeout(500);
    assert.equal(await p.locator('#contribModal').evaluate(el => el.style.getPropertyValue('--contrib-kb')), '444px', '要算出鍵盤高度');
    const bottom = await field.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
    assert.ok(bottom <= 400, '聚焦的欄位要在可視視窗內，實際底部 ' + bottom);
    await p.evaluate(() => { __vv.height = 844; __vv.dispatchEvent(new Event('resize')); });
    assert.equal(await p.locator('#contribModal').evaluate(el => el.style.getPropertyValue('--contrib-kb')), '0px', '鍵盤收起後要歸零');
    assert.deepEqual(p._errors, [], '頁面錯誤：' + p._errors.join(' | '));
    console.log('keyboardcheck: 全部通過');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
