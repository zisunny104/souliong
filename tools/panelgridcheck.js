// 點位卡展開成大卡片時，聲音區塊排成多欄、文字區塊占滿一列；一般寬度仍是單欄；編輯模式不受影響。
// 隔離專案加模擬地圖引擎。用法：node tools/panelgridcheck.js（需 Playwright、Chromium、PHP CLI）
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

    // 點位內容：一段文字加五個聲音區塊
    const wavN = 8000, wav = Buffer.alloc(44 + wavN * 2); wav.write('RIFF', 0); wav.writeUInt32LE(36 + wavN * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wavN * 2, 40);
    fs.writeFileSync(tmp + '/projects/test/sound.wav', wav);
    const spot = { id: 'spot1', kind: 'spot', project: 'test', num: 1, item_num: 1, title: '點位一', cat: 'c', cat_label: '類別', color: '#aa3311', name: '管理者', lat: 24, lon: 120, created_at: '2026-10-07T10:00:00Z' };
    const content = [{ id: 't1', kind: 'text', comment: '點位介紹。'.repeat(20) }, ...[1, 2, 3, 4, 5].map(i => ({ id: 'a' + i, kind: 'audio', media: 'sound.wav', comment: '聲音說明 ' + i }))];
    const edit = { ...spot, id: 'spot2', edit_of: 'spot1', content, created_at: '2026-10-07T11:00:00Z' }; delete edit.num;
    fs.writeFileSync(tmp + '/projects/test/spots.jsonl', [spot, edit].map(JSON.stringify).join('\n') + '\n');
    const lay = () => page.evaluate(() => {
      const pn = document.getElementById('panel'), list = pn.querySelector('.sc-list');
      const rect = el => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width) }; };
      const text = list.querySelector('.sc-block-text'), audios = [...list.querySelectorAll('.sc-block-audio')];
      return { wide: pn.classList.contains('wide'), grid: getComputedStyle(list).display, listW: Math.round(list.getBoundingClientRect().width), text: text && rect(text), audios: audios.map(rect), overflow: Math.max(0, ...audios.map(a => Math.round(a.getBoundingClientRect().right - list.getBoundingClientRect().right)), list.scrollWidth - list.clientWidth) };
    });
    const cols = a => new Set(a.audios.map(x => x.l)).size;
    for (const [w, h, wantCols] of [[1280, 900, 2], [1920, 1000, 3]]) {
      await open(w, h);
      await page.evaluate(() => window.testLayers.spots[0].onClick()); await page.waitForSelector('#panel.open .sc-block-audio');
      const normal = await lay();
      assert.equal(normal.wide, false); assert.equal(cols(normal), 1, `${w} 一般寬度聲音區塊應為單欄：` + JSON.stringify(normal.audios));
      await page.locator('#panel .p-expand').click(); await page.waitForTimeout(500);
      const wide = await lay();
      assert.equal(wide.wide, true); assert.equal(wide.grid, 'grid');
      assert.ok(cols(wide) >= wantCols, `${w} 大卡片聲音區塊至少 ${wantCols} 欄，實際 ${cols(wide)}：` + JSON.stringify(wide.audios));
      assert.ok(wide.text.w >= wide.listW - 2, `${w} 文字區塊要占滿一列：${wide.text.w} vs ${wide.listW}`);
      // 順序：由左到右、由上到下
      const a = wide.audios; for (let i = 1; i < a.length; i++) assert.ok(a[i].t > a[i - 1].t || a[i].l > a[i - 1].l, `${w} 聲音區塊順序錯亂：` + JSON.stringify(a));
      assert.ok(wide.overflow <= 1, `${w} 大卡片的區塊不該超出清單右緣：${wide.overflow}`);
      if (w === 1280) await page.screenshot({ path: process.env.PANEL_SHOT || '/tmp/panelgrid.png' });
      // 縮回一般寬度又變回單欄
      await page.locator('#panel .p-expand').click(); await page.waitForTimeout(500);
      assert.equal(cols(await lay()), 1, `${w} 縮回後應為單欄`);
    }
    assert.ok(!errors.length, errors.join('|'));
    console.log('PASS：大卡片聲音區塊多欄（1280 兩欄以上、1920 三欄以上）、文字區塊占滿一列、順序正確、縮回單欄、不橫向溢出');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})();
