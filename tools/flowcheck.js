// 建立與編輯流程（投稿、建立點位、點位內容編輯）：手機按鈕至少 44 點、空狀態只有一顆新增鈕、
// 草稿還原與捨棄改用站內對話框（不呼叫原生 confirm）。隔離專案加模擬地圖引擎。
// 用法：node tools/flowcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-flow-')), port = 24800 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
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

    // 1. 手機：投稿與建立點位視窗的按鈕至少 44 點，空狀態只有一顆新增鈕
    const m = await newPage(true);
    for (const [entryBtn, modal, pick, add, submit] of [['#uploadBtn', '#contribModal', '#pickBtn', '#addMoreBtn', '#submitAllBtn'], ['#createBtn', '#spotModal', '#pickBtn', '#spotAddMore', '#spotSubmitAll']]) {
      await m.goto(base + '/test'); await m.waitForSelector(entryBtn);
      await m.locator(entryBtn).click(); await m.waitForTimeout(400);
      const box = m.locator(modal);
      assert.ok(await box.locator(pick).evaluate(el => el.getBoundingClientRect().height) >= 43.5, `${modal} 的主要按鈕手機上要至少 44 點`);
      assert.ok(await box.locator(submit).evaluate(el => el.getBoundingClientRect().height) >= 43.5, `${modal} 的送出鈕手機上要至少 44 點`);
      assert.equal(await box.locator(add).evaluate(el => getComputedStyle(el).display), 'none', `${modal} 空狀態底部的新增鈕要收起，畫面中央已有同一個動作`);
      await box.locator(pick).click(); await m.waitForTimeout(400);
      assert.notEqual(await box.locator(add).evaluate(el => getComputedStyle(el).display), 'none', `${modal} 有卡片後底部的新增鈕要出現`);
      await m.evaluate(() => MapApp.closeModal()); await m.waitForTimeout(200);
    }
    assert.deepEqual(m._errors, [], '頁面錯誤：' + m._errors.join(' | '));

    // 2. 滑鼠環境：按鈕不被撐高
    const d = await newPage(false);
    await d.goto(base + '/test'); await d.waitForSelector('#uploadBtn'); await d.locator('#uploadBtn').click(); await d.waitForTimeout(400);
    assert.ok(await height(d, '#contribModal #submitAllBtn') < 43, '滑鼠環境不該被撐成 44 點');

    // 3. 內容編輯：草稿還原、捨棄都用站內對話框，不呼叫原生 confirm
    const openEditor = async (page) => {
      await page.goto(base + '/test'); await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
      await page.evaluate(() => window.testLayers.spots[0].onClick());
      await page.waitForSelector('.sc-edit-btn', { timeout: 8000 });
    };
    const e = await newPage(true);
    await openEditor(e);
    await e.locator('.sc-edit-btn').click();
    await e.waitForSelector('.sc-ta');
    await e.locator('.sc-ta').first().fill('草稿內容測試');
    await e.waitForTimeout(700);                       // 草稿 400 毫秒後寫進 localStorage

    // 3a. 編輯中按取消：站內對話框，選「繼續編輯」留在編輯，選「捨棄」才關閉
    await e.locator('.sc-cancel').click();
    await e.waitForSelector('.dialog-confirm-msg');
    assert.equal(await e.locator('.dialog-confirm-ok').textContent(), '捨棄');
    assert.equal(await e.evaluate(() => document.activeElement.classList.contains('dialog-confirm-cancel')), true, '會丟資料的對話框，焦點要落在安全的一邊');
    await e.locator('.dialog-confirm-cancel').click();
    assert.equal(await e.locator('.dialog-confirm-msg').count(), 0, '對話框要關閉');
    assert.equal(await e.locator('.sc-ta').first().inputValue(), '草稿內容測試', '選繼續編輯要留著草稿');

    // 3b. 重新整理後再按編輯：問要不要接續；Esc 視為「捨棄草稿」之外的取消，這裡選接續
    await openEditor(e);
    await e.locator('.sc-edit-btn').click();
    await e.waitForSelector('.dialog-confirm-msg');
    assert.equal(await e.locator('.dialog-confirm-ok').textContent(), '接續編輯');
    assert.ok(await e.locator('.dialog-confirm-ok').evaluate(el => el.getBoundingClientRect().height) >= 43.5, '手機上對話框按鈕至少 44 點');
    await e.locator('.dialog-confirm-ok').click();
    await e.waitForSelector('.sc-ta');
    assert.equal(await e.locator('.sc-ta').first().inputValue(), '草稿內容測試', '接續編輯要還原草稿文字');

    // 3c. 再重新整理，這次選「捨棄草稿」：從原本內容開始，存著的草稿被清掉
    await openEditor(e);
    await e.locator('.sc-edit-btn').click();
    await e.waitForSelector('.dialog-confirm-msg');
    await e.keyboard.press('Escape');                  // Esc 等於按取消按鈕，也就是捨棄草稿
    await e.waitForSelector('.sc-ta');
    assert.equal(await e.locator('.sc-ta').first().inputValue(), '初版', '捨棄草稿後要回到原本內容');

    // 4. 核心提供的共用確認對話框（刪除投稿、關閉說明頁編輯、刪除分頁都用它）
    const g = await newPage(true);
    await g.goto(base + '/test'); await g.waitForFunction(() => window.MapApp && MapApp.confirmDialog, null, { timeout: 15000 });
    assert.equal(await g.evaluate(() => typeof MapApp.confirmDialog), 'function', '核心要提供 MapApp.confirmDialog');
    const ask = g.evaluate(() => MapApp.confirmDialog('測試訊息', '好', '否'));
    await g.waitForSelector('.dialog-confirm-msg'); await g.keyboard.press('Escape');
    assert.equal(await ask, false, 'Esc 視為取消');
    const ask2 = g.evaluate(() => MapApp.confirmDialog('測試訊息', '好', '否'));
    await g.waitForSelector('.dialog-confirm-ok'); await g.locator('.dialog-confirm-ok').click();
    assert.equal(await ask2, true, '按確認回傳 true');
    // 錯誤提示改站內 toast：不擋頁面、role=alert、同時只留一則、點一下收起
    await g.evaluate(() => { MapApp.notifyError('第一則'); MapApp.notifyError('第二則'); });
    assert.equal(await g.locator('.toast-error').count(), 1, '同時只留一則錯誤提示');
    assert.equal(await g.locator('.toast-error').getAttribute('role'), 'alert');
    assert.ok((await g.locator('.toast-error').textContent()).includes('第二則'), '後來的蓋掉前一則');
    await g.locator('.toast-error').click();
    assert.equal(await g.locator('.toast-error').count(), 0, '點一下收起');
    // 定位被拒絕：出現站內提示，不呼叫原生 alert
    await g.evaluate(() => { Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (ok, err) => err({ code: 1 }) }, configurable: true }); });
    await g.evaluate(() => document.getElementById('locateBtn').click());   // 模擬地圖引擎沒有掛載這顆鈕，直接觸發
    await g.waitForSelector('.toast-error', { timeout: 3000 });
    assert.deepEqual(g._native, [], '不該出現原生對話框：' + g._native.join(','));
    assert.deepEqual(g._errors, [], '頁面錯誤：' + g._errors.join(' | '));
    assert.deepEqual(e._native, [], '不該再出現原生對話框：' + e._native.join(','));
    assert.deepEqual(e._errors, [], '頁面錯誤：' + e._errors.join(' | '));
    console.log('PASS：手機按鈕至少 44 點、空狀態只有一顆新增鈕、草稿還原與捨棄用站內對話框');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
