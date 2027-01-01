// 投稿驗證回饋：缺欄位時標在欄位上（aria-invalid、焦點）、作者連結格式錯誤要展開並標出。
// 用法：node tools/validcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-valid-')), port = 24800 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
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
    await p.goto(base + '/test'); await p.waitForSelector('#uploadBtn'); await p.locator('#uploadBtn').click(); await p.waitForTimeout(400);
    await p.locator('#contribModal #pickBtn').click(); await p.waitForTimeout(400);
    const card = p.locator('#contribModal .card').first();
    const attr = (sel, a) => card.locator(sel).first().getAttribute(a);

    // 1. 說明空白：欄位標紅、焦點進去、錯誤訊息接到欄位；開始輸入後標記消失
    await p.locator('#contribModal .contrib-modal-foot .btn.primary').click(); await p.waitForTimeout(200);
    assert.equal(await attr('.contrib-card-comment', 'aria-invalid'), 'true', '缺說明時，說明欄要標 aria-invalid');
    const sid = await card.locator('.status').getAttribute('id');
    assert.ok(sid && await attr('.contrib-card-comment', 'aria-describedby') === sid, '欄位要用 aria-describedby 接到錯誤訊息');
    assert.equal(await p.evaluate(() => document.activeElement.classList.contains('contrib-card-comment')), true, '焦點要落在有問題的欄位');
    await card.locator('.contrib-card-comment').first().fill('內容'); 
    assert.equal(await attr('.contrib-card-comment', 'aria-invalid'), null, '開始輸入後要拿掉標記');
    assert.ok(!(await card.locator('.status').textContent()).trim(), '同一則錯誤要一併清掉');

    // 2. 作者連結格式錯：展開摺疊、標在 #authorUrl，不是卡片上的「儲存失敗」
    await p.locator('#authorUrl').evaluate(el => { el.type = 'text'; el.value = 'ftp://x'; });
    assert.equal(await p.locator('#contribModal details.contrib-author-link').evaluate(el => el.open), false, '前提：摺疊原本是收起的');
    await p.locator('#contribModal .contrib-modal-foot .btn.primary').click(); await p.waitForTimeout(200);
    assert.equal(await p.locator('#contribModal details.contrib-author-link').evaluate(el => el.open), true, '作者連結有錯時要展開摺疊');
    assert.equal(await p.locator('#authorUrl').getAttribute('aria-invalid'), 'true', '作者連結欄要標 aria-invalid');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'authorUrl', '焦點要落在作者連結欄');
    assert.ok((await card.locator('.status').textContent()).includes('http'), '訊息要是連結格式提示，不是儲存失敗：' + await card.locator('.status').textContent());
    assert.deepEqual(p._errors, [], '頁面錯誤：' + p._errors.join(' | '));
    console.log('validcheck: 全部通過');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
