// 燈箱底部說明列：照片區塊沒有署名與說明時只剩一顆 i 鈕（不畫空卡片、不出現捲軸）、展開照片資訊後回到說明卡、有說明時照常、背景夠暗。
// 隔離專案加模擬地圖引擎。用法：node tools/lightboxcheck.js（需 Playwright、Chromium、PHP CLI）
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

    // 點位內容：兩張照片區塊，一張沒有說明、一張有說明；關掉點位署名
    fs.writeFileSync(tmp + '/projects/test/p.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64'));
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify({ title: '測試地圖', features: { upload: false, contentEdit: false, delegation: false, identity: false, map3d: false, spotByline: false }, contrib: { kinds: ['text'] } }));
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    const edit = { ...spot, id: 'spot2', edit_of: 'spot1', content: [{ id: 'p1', kind: 'photo', photo: 'p.png' }, { id: 'p2', kind: 'photo', photo: 'p.png', comment: '有說明的照片' }], created_at: '2026-10-07T11:00:00Z' }; delete edit.num;
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', [spot, edit].map(JSON.stringify).join('\n') + '\n');
    const capState = () => page.evaluate(() => { const lb = document.getElementById('lb'), cap = document.getElementById('lbCap'), r = cap.getBoundingClientRect(), cs = getComputedStyle(cap); return { shown: getComputedStyle(lb).display !== 'none', iconOnly: cap.classList.contains('is-icon-only'), w: Math.round(r.width), h: Math.round(r.height), scrolls: cap.scrollHeight > cap.clientHeight + 1, bg: cs.backgroundColor, overlay: getComputedStyle(lb).backgroundColor, text: cap.innerText.trim().slice(0, 30) }; });
    for (const [w, h] of [[1280, 800], [390, 844]]) {
      await open(w, h);
      await page.evaluate(() => window.testLayers.spots[0].onClick()); await page.waitForSelector('#panel.open .sc-photo-open', { state: 'attached' }); await page.waitForTimeout(400);
      // 1. 沒有署名與說明：只剩 i 鈕
      await page.locator('.sc-photo-open').nth(0).evaluate(el => el.click()); await page.waitForTimeout(300);
      let s = await capState();
      assert.ok(s.shown && s.iconOnly, `${w} 寬：沒有署名與說明時只該剩 i 鈕：` + JSON.stringify(s));
      assert.ok(!s.scrolls, `${w} 寬：只剩 i 鈕時不該有捲軸：` + JSON.stringify(s));
      assert.ok(s.w <= 44 && s.h <= 44, `${w} 寬：只剩 i 鈕時尺寸要是 44 以內：` + JSON.stringify(s));
      assert.equal(s.bg, 'rgba(0, 0, 0, 0)', '只剩 i 鈕時不畫卡片底色');
      assert.match(s.overlay, /rgba\(0, 0, 0, 0\.9[6-9]\)|rgb\(0, 0, 0\)/, '燈箱背景要夠暗：' + s.overlay);
      // 2. 展開照片資訊：回到說明卡，收起又回到 i 鈕
      await page.locator('#lbInfoBtn').click(); await page.waitForTimeout(200);
      s = await capState(); assert.ok(!s.iconOnly && s.w > 100, `${w} 寬：展開照片資訊要回到說明卡：` + JSON.stringify(s));
      await page.locator('#lbInfoBtn').click(); await page.waitForTimeout(200);
      s = await capState(); assert.ok(s.iconOnly, `${w} 寬：收起照片資訊要回到 i 鈕：` + JSON.stringify(s));
      await page.keyboard.press('Escape'); await page.waitForTimeout(200);
      // 3. 有說明的照片：照常是說明卡
      await page.locator('.sc-photo-open').nth(1).evaluate(el => el.click()); await page.waitForTimeout(300);
      s = await capState();
      assert.ok(!s.iconOnly && s.text.includes('有說明的照片') && !s.scrolls, `${w} 寬：有說明時照常顯示說明卡：` + JSON.stringify(s));
      await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    }
    assert.ok(!errors.length, errors.join('|'));
    console.log('PASS：照片區塊沒有署名與說明時只剩 i 鈕、不畫空卡片也不出現捲軸；展開照片資訊回到說明卡；有說明時照常；燈箱背景夠暗');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})();
