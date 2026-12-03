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
    const ty = () => page.evaluate(() => { const m = /matrix\(.*?,\s*(-?[\d.]+)\)$/.exec(getComputedStyle(document.getElementById('panel')).transform); return m ? parseFloat(m[1]) : 0; });
    const state = () => page.evaluate(() => { const p = document.getElementById('panel'); return { open: p.classList.contains('open'), full: p.classList.contains('is-sound-full'), dragging: p.classList.contains('is-sound-dragging'), inline: p.style.transform }; });
    const reopenMedium = async () => {
      await page.goto(base + '/test'); await page.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
      await page.evaluate(() => window.testLayers.spots[0].onClick());
      await page.waitForSelector('#panel.open.has-sound .sound-handle', { timeout: 8000 });
      await page.waitForTimeout(500);
    };
    const handleCenter = async () => { const b = await page.locator('#panel .sound-handle').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const drag = async (from, dy, steps, hold = true) => {
      await page.mouse.move(from[0], from[1]); await page.mouse.down();
      for (let i = 1; i <= steps; i++) { await page.mouse.move(from[0], from[1] + dy * i / steps); await page.waitForTimeout(40); }
      return async () => { await page.mouse.up(); await page.waitForTimeout(700); };
    };

    // 0. 把手可點範圍：手機上約 36 點高，而且不蓋住標題列裡的按鈕，也沒有把標題列往下推
    await reopenMedium();
    const hb0 = await page.locator('#panel .sound-handle').boundingBox();
    assert.ok(hb0.height >= 35, '把手可點高度手機上要約 36，實際 ' + hb0.height);
    await page.locator('#panel .sound-handle').click(); await page.waitForTimeout(600);   // 標題列只在全卡出現
    assert.equal((await state()).full, true, '前提：點把手要進全卡');
    const stolen0 = await page.evaluate(() => [...document.querySelectorAll('#panel .p-head button, #panel .p-head a')].filter(b => { const r = b.getBoundingClientRect(); if (!r.width) return false; const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t && t.classList.contains('sound-handle'); }).length);
    assert.equal(stolen0, 0, '把手不能蓋住標題列的按鈕');
    const headTop0 = await page.evaluate(() => Math.round(document.querySelector('#panel .p-head').getBoundingClientRect().top - document.querySelector('#panel .sound-handle').getBoundingClientRect().top));
    assert.equal(headTop0, 20, '標題列位置不能因為把手變高而下移，實際離把手頂端 ' + headTop0);

    // A. 中卡往下拖：拖到一半時卡片跟著手指（約 1:1），放開超過門檻就收起
    await reopenMedium();
    let up = await drag(await handleCenter(), 90, 6);
    const mid = await ty(), midState = await state();
    assert.ok(mid > 60 && mid < 110, '拖曳中卡片要跟著手指往下約 90，實際 ' + mid);
    assert.equal(midState.dragging, true, '拖曳中要有 is-sound-dragging');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('panel')).willChange), 'transform', '拖曳中要提升成合成層');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#panel .sound-handle')).touchAction), 'none', '把手要自己處理手勢');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('collapseBtn')).touchAction), 'manipulation', '一般按鈕要去掉雙擊縮放的延遲');
    await page.mouse.up();
    const settle = await page.evaluate(() => document.getElementById('panel').style.transitionDuration);
    assert.match(settle, /^\d+ms$/, '放開時要依手指速度設定滑到定位的時間，實際：' + settle);
    assert.ok(parseInt(settle) >= 140 && parseInt(settle) <= 300, '滑到定位的時間要在 140 到 300 毫秒：' + settle);
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.getElementById('panel').style.transitionDuration), '', '滑完後要拿掉行內的 transition-duration');
    assert.equal((await state()).open, false, '往下拖過門檻放開要收起');
    assert.equal((await state()).dragging, false, '放開後要拿掉 is-sound-dragging');
    assert.equal((await state()).inline, '', '放開後不能留下行內位移');

    // B. 往下拖一點就放開：彈回原位、不換狀態
    await reopenMedium();
    up = await drag(await handleCenter(), 14, 4);
    await up();
    let st = await state();
    assert.equal(st.open, true, '拖太少要彈回，不能收起'); assert.equal(st.full, false);
    assert.ok(Math.abs(await ty()) < 1, '彈回後位移要歸零，實際 ' + await ty());

    // C. 中卡往上拖：有阻尼（不是 1:1），放開超過門檻展開成全卡
    await reopenMedium();
    up = await drag(await handleCenter(), -90, 6);
    const upMid = await ty();
    assert.ok(upMid < 0 && upMid >= -48, '往上拖要有阻尼、最多約 48，實際 ' + upMid);
    await up();
    st = await state(); assert.equal(st.full, true, '往上拖過門檻要展開成全卡'); assert.equal(st.inline, '');
    assert.ok(Math.abs(await ty()) < 1, '展開後位移要歸零');

    // D. 全卡往下拖過門檻：回到中卡，不是直接關閉
    up = await drag(await handleCenter(), 90, 6);
    await up();
    st = await state(); assert.equal(st.open, true, '全卡往下拖要回中卡，不能直接關閉'); assert.equal(st.full, false);

    // E. 換狀態時不跳：放開那一刻卡片上緣的位置，和放開前一幀相差不大（FLIP 把視覺位置固定住）
    await reopenMedium();
    const c = await handleCenter();
    await page.mouse.move(c[0], c[1]); await page.mouse.down();
    for (let i = 1; i <= 6; i++) { await page.mouse.move(c[0], c[1] - 20 * i); await page.waitForTimeout(40); }
    const topBefore = await page.evaluate(() => document.getElementById('panel').getBoundingClientRect().top);
    await page.mouse.up();
    const topAfter = await page.evaluate(() => document.getElementById('panel').getBoundingClientRect().top);
    assert.ok(Math.abs(topAfter - topBefore) < 24, `換狀態那一刻卡片上緣不該跳：${topBefore} → ${topAfter}`);
    await page.waitForTimeout(600);

    // G. 迷你列往上滑：跟著手指走（有阻尼、有上限），沒達門檻彈回，達門檻重開點位卡；單點仍重開
    const toMini = async () => { await reopenMedium(); await page.evaluate(() => MapApp.closePanel()); await page.waitForSelector('.sound-mini:not([hidden])'); await page.waitForTimeout(400); };
    const miniBox = () => page.locator('.sound-mini').boundingBox();
    const miniTy = () => page.evaluate(() => { const m = /matrix\(.*?,\s*(-?[\d.]+)\)$/.exec(getComputedStyle(document.querySelector('.sound-mini')).transform); return m ? parseFloat(m[1]) : 0; });
    await toMini();
    let mb = await miniBox(); const mx = mb.x + mb.width * 0.3, my = mb.y + mb.height / 2;
    await page.mouse.move(mx, my); await page.mouse.down();
    for (let i = 1; i <= 4; i++) { await page.mouse.move(mx, my - 5 * i); await page.waitForTimeout(30); }
    const midTy = await miniTy();
    assert.ok(midTy < -8 && midTy > -16, '往上滑 20 點，迷你列跟著走約 12（阻尼 0.6），實際 ' + midTy);
    assert.equal(await page.evaluate(() => document.querySelector('.sound-mini').classList.contains('is-sound-dragging')), true, '拖曳中要有 is-sound-dragging');
    await page.mouse.move(mx, my - 300); await page.waitForTimeout(30);
    assert.equal(await miniTy(), -60, '跟隨有上限 60，實際 ' + await miniTy());
    await page.mouse.move(mx, my - 20); await page.waitForTimeout(30);
    await page.mouse.up(); await page.waitForTimeout(400);
    assert.equal(await miniTy(), 0, '沒達門檻要彈回原位');
    assert.equal(await page.evaluate(() => document.querySelector('.sound-mini').hidden), false, '沒達門檻迷你列還在');
    assert.equal((await state()).open, false, '沒達門檻不重開點位卡');
    assert.equal(await page.evaluate(() => document.querySelector('.sound-mini').style.transform), '', '彈回後不留行內位移');
    await page.mouse.move(mx, my); await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(mx, my - 10 * i); await page.waitForTimeout(30); }
    await page.mouse.up(); await page.waitForTimeout(700);
    assert.equal((await state()).open, true, '往上滑過門檻要重開點位卡');
    await toMini();
    mb = await miniBox();
    await page.mouse.click(mb.x + mb.width * 0.3, mb.y + mb.height / 2); await page.waitForTimeout(700);
    assert.equal((await state()).open, true, '單點迷你列仍會重開');
    // F. 減少動態：不做放開的滑動，但狀態仍正確，也不留殘餘位移
    await context.close();
    const calmContext = await browser.newContext({ timezoneId: 'Asia/Taipei', locale: 'zh-TW', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    const calm = await calmContext.newPage();
    await calmContext.addInitScript(() => { window.maplibregl = {}; });
    await calmContext.route('**/*', async route => {
      const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
      if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
      return route.continue();
    });
    await calm.goto(base + '/test'); await calm.waitForFunction(() => window.MapApp?.effectiveSpots().length > 0 && window.testLayers?.spots?.length > 0, null, { timeout: 15000 });
    await calm.evaluate(() => window.testLayers.spots[0].onClick());
    await calm.waitForSelector('#panel.open.has-sound .sound-handle', { timeout: 8000 }); await calm.waitForTimeout(500);
    const hb = await calm.locator('#panel .sound-handle').boundingBox();
    await calm.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await calm.mouse.down();
    for (let i = 1; i <= 6; i++) { await calm.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 - 20 * i); await calm.waitForTimeout(40); }
    await calm.mouse.up(); await calm.waitForTimeout(400);
    const calmState = await calm.evaluate(() => { const p = document.getElementById('panel'); return { full: p.classList.contains('is-sound-full'), inline: p.style.transform, dragging: p.classList.contains('is-sound-dragging') }; });
    assert.deepEqual(calmState, { full: true, inline: '', dragging: false }, '減少動態時狀態要正確且不留殘餘：' + JSON.stringify(calmState));
    assert.deepEqual(errors, [], '頁面錯誤：' + errors.join(' | '));
    console.log('PASS：聲音卡拖曳跟手、放開依距離換狀態或彈回、換狀態不跳、減少動態正確');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
