// 建立點位草稿：打字後存進 localStorage、關閉視窗保留、重新整理後問是否接續、取消與捨棄清掉、過期與壞資料不採用。
// 用法：node tools/draftcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-draft-')), port = 24800 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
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

    const KEY = 'newSpotDraft:test';
    const p = await newPage(true);
    const openCreate = async () => { await p.goto(base + '/test'); await p.waitForSelector('#createBtn'); await p.locator('#createBtn').click(); await p.waitForTimeout(500); };
    const draft = () => p.evaluate(k => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
    const card = () => p.locator('#spotModal .card').first();

    // 1. 打字後存草稿（debounce 400 毫秒）
    await openCreate();
    assert.equal(await p.locator('.dialog-confirm-msg').count(), 0, '沒有草稿時不問');
    await p.locator('#spotModal #pickBtn').click(); await p.waitForTimeout(400);
    await card().locator('.contrib-card-title').fill('草稿點位');
    await card().locator('.contrib-card-comment').fill('一段還沒送出的說明');
    await p.waitForTimeout(700);
    let d = await draft();
    assert.ok(d && d.v === 1 && d.cards.length === 1, '輸入後要存草稿');
    assert.equal(d.cards[0].title, '草稿點位'); assert.equal(d.cards[0].comment, '一段還沒送出的說明');
    assert.ok(d.cards[0].loc && Number.isFinite(d.cards[0].loc.lat), '要存位置');

    // 2. 關閉視窗不清草稿
    await p.evaluate(() => MapApp.closeSpotModal()); await p.waitForTimeout(400);
    assert.ok(await draft(), '關閉視窗要保留草稿');

    // 3. 重新整理後再開：問要不要接續，選接續就還原標題、說明、位置
    await openCreate();
    await p.waitForSelector('.dialog-confirm-msg');
    assert.equal(await p.locator('.dialog-confirm-ok').textContent(), '接續編輯');
    await p.locator('.dialog-confirm-ok').click(); await p.waitForTimeout(500);
    assert.equal(await card().locator('.contrib-card-title').inputValue(), '草稿點位');
    assert.equal(await card().locator('.contrib-card-comment').inputValue(), '一段還沒送出的說明');
    assert.deepEqual(p._errors, [], '頁面錯誤：' + p._errors.join(' | '));

    // 4. 取消這張卡片：草稿清掉
    await card().locator('.contrib-card-cancel').click(); await p.waitForTimeout(700);
    assert.equal(await draft(), null, '取消卡片後要清草稿');

    // 5. 捨棄：寫一份草稿，重開選捨棄，草稿清掉、佇列是空的
    await p.evaluate(k => localStorage.setItem(k, JSON.stringify({ v: 1, t: Date.now(), cards: [{ title: 'x', comment: '', cat: '', catLabel: '', catColor: '', loc: null }] })), KEY);
    await openCreate();
    await p.waitForSelector('.dialog-confirm-msg');
    await p.locator('.dialog-confirm-cancel').click(); await p.waitForTimeout(400);
    assert.equal(await draft(), null, '選捨棄要清草稿');
    assert.equal(await p.locator('#spotModal .card').count(), 0, '捨棄後不還原卡片');

    // 6. 過期（超過 7 天）與壞資料不採用
    await p.evaluate(k => localStorage.setItem(k, JSON.stringify({ v: 1, t: Date.now() - 8 * 864e5, cards: [{ title: 'old', comment: '' }] })), KEY);
    await openCreate();
    assert.equal(await p.locator('.dialog-confirm-msg').count(), 0, '過期草稿不問');
    await p.evaluate(k => localStorage.setItem(k, '{壞掉'), KEY);
    await openCreate();
    assert.equal(await p.locator('.dialog-confirm-msg').count(), 0, '壞資料不問也不出錯');
    assert.deepEqual(p._errors, [], '頁面錯誤：' + p._errors.join(' | '));
    console.log('draftcheck: 全部通過');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
