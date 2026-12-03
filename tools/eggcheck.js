// 品牌彩蛋：只有主標題連點會啟動，副標題不算。用法：node tools/eggcheck.js（需 Playwright、Chromium、PHP CLI）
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
  const root = path.resolve(__dirname, '..'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souliong-egg-')), port = 25300 + Math.floor(Math.random() * 400), base = 'http://127.0.0.1:' + port;
  let server, browser;
  try {
    for (const dir of ['api', 'pages', 'assets', 'lang', 'layers']) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true });
    for (const file of ['index.php', 'config.php']) fs.copyFileSync(path.join(root, file), path.join(tmp, file));
    fs.mkdirSync(path.join(tmp, 'projects/test'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'state'));
    fs.writeFileSync(path.join(tmp, 'api/config.php'), '<?php $c=require ' + JSON.stringify(path.join(root, 'api/config.example.php')) + '; $c["projects_dir"]=' + JSON.stringify(tmp + '/projects') + '; $c["state_dir"]=' + JSON.stringify(tmp + '/state') + '; $c["primary_pin"]=""; $c["ip_salt"]="isolated-egg-test"; return $c;');
    const meta = { title: '測試地圖', subtitle: '副標題', features: { delegation: true, map3d: false }, contributionAccess: { enabled: true, starts_at: null, expires_at: null } };
    fs.writeFileSync(tmp + '/projects/test/meta.json', JSON.stringify(meta)); fs.writeFileSync(tmp + '/projects/test/spots.jsonl', '');
    fs.writeFileSync(tmp + '/router.php', '<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
    server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', tmp, tmp + '/router.php'], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    const engine = 'window.MapLibreEngine=class {constructor(){this.supportsSnapshot=false;} getZoom(){return 13;} getCenter(){return {lat:24,lon:120};} markerElements(){return new Map();} mountControls(){} onZoomEnd(){} onZoomThresholdCross(){} fitBounds(){} setMarkerLayer(){} clearMarkerLayer(){} onBackgroundClick(){} projectPoint(){return [100,100];} panTo(){} applyTheme(){} setView(){} createMiniPicker(){return {onChange(){},setPosition(){},destroy(){}}}};';
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } }), page = await ctx.newPage();
    await ctx.addInitScript(() => { window.maplibregl = {}; });
    await ctx.route('**/*', async route => {
      const url = new URL(route.request().url()); if (url.origin !== base) return route.abort();
      if ((url.searchParams.get('f') || url.pathname).endsWith('/maplibre-engine.js')) return route.fulfill({ contentType: 'application/javascript', body: engine });
      return route.continue();
    });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(base + '/test'); await page.waitForFunction(() => document.getElementById('titleSub')?.textContent);
    const shape = () => page.locator('#brandShape').innerHTML();
    // 點副標題 6 下：不出現任何形狀，也不開 PIN 面板
    for (let i = 0; i < 6; i++) await page.locator('#titleSub').click({ delay: 10 });
    assert.equal((await shape()).trim(), '', '點副標題不該出現形狀');
    assert.equal(await page.locator('.egg-pop, .sl-egg').count(), 0, '點副標題不該跳彩蛋');
    // 點主標題 1 下：出現第一個形狀
    await page.locator('#titleTxt').click();
    assert.ok((await shape()).includes('<svg'), '點主標題要出現形狀');
    // 完整流程：主標題連點 6 下（中間夾副標題不算數）開出 PIN 面板
    await page.waitForTimeout(1900);   // 讓前面累計的第一下過期重來
    for (let i = 0; i < 5; i++) { await page.locator('#titleTxt').click(); await page.locator('#titleSub').click(); }
    assert.equal(await page.locator('#pinDialog.open').count(), 0, '主標題只點 5 下，PIN 面板不該開');
    await page.locator('#titleTxt').click();
    assert.equal(await page.locator('#pinDialog.open').count(), 1, '主標題連點 6 下要開 PIN 面板');
    assert.deepEqual(errors, [], '頁面錯誤：' + errors.join(' | '));
    console.log('eggcheck: 只有主標題會啟動彩蛋');
  } finally { if (browser) await browser.close(); if (server) server.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
