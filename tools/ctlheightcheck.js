// 手機底部卡片（點位卡／聲音卡／迷你列）升起時，左上卡只長到它的上緣，內容超過就在卡片裡捲動，不被蓋住又捲不到。
// 隔離專案加模擬地圖引擎。用法：node tools/ctlheightcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-ctlheight-')), port = 24200 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; return $c;');
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false, categoryDirectory: true }, contrib: { kinds: ['text', 'audio'] } }));
    const n = 8000, wav = Buffer.alloc(44 + n * 2); wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
    fs.writeFileSync(tmp + '/projects/test/sound.wav', wav);
    const cats = ['古蹟', '小吃', '公園', '市集', '廟宇', '老街', '學校', '車站'];
    const spots = cats.map((c, k) => ({ id: 'spot' + (k + 1), kind: 'spot', project: 'test', num: k + 1, item_num: k + 1, title: '點位' + (k + 1) + '名稱比較長一點的地方', cat: 'c' + k, catLabel: c, color: '#aa3311', name: '管理者', lat: 24 + k * .01, lon: 120 + k * .01, created_at: '2026-10-07T10:00:00Z' }));
    const edit = { ...spots[0], id: 'edit1', edit_of: 'spot1', content: [{ id: 't1', kind: 'text', comment: '點位介紹。'.repeat(20) }, { id: 'a1', kind: 'audio', media: 'sound.wav', comment: '聲音說明' }], created_at: '2026-10-07T11:00:00Z' }; delete edit.num;
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', spots.concat([edit]).map(JSON.stringify).join('\n') + '\n');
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
    const bottomOf = sel => page.evaluate(s => document.querySelector(s).getBoundingClientRect().bottom, sel);
    const topOf = sel => page.evaluate(s => document.querySelector(s).getBoundingClientRect().top, sel);
    const open = async (w, h) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(base + '/test'); await page.evaluate(() => localStorage.setItem('ctlCollapsed', '0')); await page.reload();
      await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
    };
    const openSheetAndExpandCard = async () => {
      await page.evaluate(() => window.testLayers.spots[0].onClick());
      await page.waitForSelector('#panel.open.sl-has-audio .sl-mp-handle', { timeout: 8000 });
      await page.waitForTimeout(700);
      if (await page.locator('#controls.collapsed').count()) await page.locator('#collapseBtn').click();   // 打開卡片會自動收合左上卡，使用者再展開
      await page.waitForTimeout(500);
    };

    // 1. 360×740：中卡開著，左上卡展開，底不能超過聲音卡的頂，而且內容可以捲到底
    await open(360, 740);
    await openSheetAndExpandCard();
    assert.ok(await bottomOf('#controls') <= await topOf('#panel') + 1, `左上卡底 ${await bottomOf('#controls')} 不該超過聲音卡頂 ${await topOf('#panel')}`);
    const scroll = await page.evaluate(() => { const b = document.getElementById('ctlBody'); return { total: b.scrollHeight, view: b.clientHeight }; });
    assert.ok(scroll.total > scroll.view, '內容比可視範圍高時，左上卡要能捲動：' + JSON.stringify(scroll));
    await page.evaluate(() => { const b = document.getElementById('ctlBody'); b.scrollTop = b.scrollHeight; });
    await page.waitForTimeout(200);
    const lastVisible = await page.evaluate(() => { const b = document.getElementById('ctlBody'), r = b.getBoundingClientRect(), last = [...b.querySelectorAll('button, a, .btn')].filter(e => e.getBoundingClientRect().width > 0).pop(); return last ? last.getBoundingClientRect().bottom <= r.bottom + 1 : true; });
    assert.ok(lastVisible, '捲到底後，最後一個控制項要在左上卡的可視範圍內');

    // 2. 聲音卡展開成全卡（變高）：左上卡跟著變矮，仍不重疊
    await page.locator('#panel .sl-mp-handle').click();
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.getElementById('panel').classList.contains('sl-full')), true, '要變成全卡');
    assert.ok(await bottomOf('#controls') <= await topOf('#panel') + 1, `全卡時左上卡底 ${await bottomOf('#controls')} 不該超過聲音卡頂 ${await topOf('#panel')}`);

    // 3. 視窗變矮（轉橫向或縮放）：仍不重疊
    await page.setViewportSize({ width: 360, height: 600 });
    await page.waitForTimeout(500);
    assert.ok(await bottomOf('#controls') <= await topOf('#panel') + 1 || (await bottomOf('#controls') - await topOf('#controls')) <= 121, '視窗變矮後左上卡要跟著調整（下限 120 點）');

    // 4. 關掉點位卡：有聲音的點位會退成迷你列，--sl-sheet-top 就改成迷你列的頂；沒有任何底部卡片時才拿掉
    await page.evaluate(() => MapApp.closePanel());
    await page.waitForTimeout(500);
    const afterClose = await page.evaluate(() => { const m = document.querySelector('.sl-mp-mini:not([hidden])'); return { v: document.documentElement.style.getPropertyValue('--sl-sheet-top'), miniTop: m ? Math.round(m.getBoundingClientRect().top) : null }; });
    if (afterClose.miniTop === null) assert.equal(afterClose.v, '', '沒有底部卡片時不該留著 --sl-sheet-top');
    else assert.equal(afterClose.v, afterClose.miniTop + 'px', '退成迷你列後 --sl-sheet-top 要等於迷你列的頂：' + JSON.stringify(afterClose));
    await page.evaluate(() => { const m = document.querySelector('.sl-mp-mini'); if (m) m.hidden = true; document.body.classList.remove('sl-mini-open'); });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--sl-sheet-top')), '', '迷你列收掉後要拿掉 --sl-sheet-top');

    // 5. 迷你列：播放後關掉點位卡，迷你列出現，左上卡底不超過迷你列的頂
    await open(360, 740);
    await page.evaluate(() => window.testLayers.spots[0].onClick());
    await page.waitForSelector('#panel.open.sl-has-audio', { timeout: 8000 }); await page.waitForTimeout(600);
    await page.evaluate(() => { const b = document.querySelector('.sl-aplay-btn'); if (b) b.click(); });
    await page.waitForTimeout(600);
    await page.evaluate(() => MapApp.closePanel());
    await page.waitForSelector('.sl-mp-mini:not([hidden])', { timeout: 5000 }); await page.waitForTimeout(500);
    if (await page.locator('#controls.collapsed').count()) await page.locator('#collapseBtn').click();
    await page.waitForTimeout(500);
    assert.ok(await bottomOf('#controls') <= await topOf('.sl-mp-mini') + 1, `左上卡底 ${await bottomOf('#controls')} 不該超過迷你列頂 ${await topOf('.sl-mp-mini')}`);

    // 6. 桌機：不設 --sl-sheet-top，左上卡高度不受影響
    await open(1280, 800);
    await page.evaluate(() => window.testLayers.spots[0].onClick());
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--sl-sheet-top')), '', '桌機不該設 --sl-sheet-top');
    assert.deepEqual(errors, [], '頁面錯誤：' + errors.join(' | '));
    console.log('PASS：底部卡片升起時左上卡只長到它的上緣、可捲到底、全卡與迷你列與視窗變矮都跟著調整、桌機不受影響');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
