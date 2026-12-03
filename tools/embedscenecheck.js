// 嵌入協定（chunghsingshashin 實際使用的 iframe 與 postMessage）搭配真實 MapLibre：ready、scene 飛行、skip、cancel、新場景取代舊場景。
// MAPLIBRE_DIST 必須指向 6.6.0 的 mjs、shared、worker 與 CSS 檔案目錄。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const __dirname=path.dirname(fileURLToPath(import.meta.url));
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
(async()=>{
 const root=path.resolve(__dirname,'..'),dist=process.env.MAPLIBRE_DIST;
 assert.ok(dist,'請設定 MAPLIBRE_DIST（MapLibre 6.6.0 dist 目錄）');
 for(const f of ['maplibre-gl.mjs','maplibre-gl-shared.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])assert.ok(fs.existsSync(path.join(dist,f)),f);
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'souliong-embedscene-')),port=25100+Math.floor(Math.random()*500),base='http://127.0.0.1:'+port;
 let server,browser;
 try{
  for(const dir of ['api','pages','assets','lang','layers'])fs.cpSync(path.join(root,dir),path.join(tmp,dir),{recursive:true});
  for(const file of ['index.php','config.php'])fs.copyFileSync(path.join(root,file),path.join(tmp,file));
  fs.mkdirSync(tmp+'/projects/test',{recursive:true});fs.mkdirSync(tmp+'/state');
  fs.writeFileSync(tmp+'/api/config.php','<?php $c=require '+JSON.stringify(root+'/api/config.example.php')+'; $c["projects_dir"]='+JSON.stringify(tmp+'/projects')+'; $c["state_dir"]='+JSON.stringify(tmp+'/state')+'; $c["primary_pin"]=""; $c["embed_allowed_origins"]=["http://127.0.0.1:'+port+'"]; return $c;');
  fs.writeFileSync(tmp+'/projects/test/meta.json',JSON.stringify({title:'地圖驗證',center:[24,120],zoom:16,features:{upload:false,contentEdit:false,map3d:false},contrib:{kinds:['photo']}}));
  const rows=[];
  for(let i=0;i<50;i++){
   rows.push({id:'spot'+i,kind:'spot',num:i+1,item_num:i+1,project:'test',title:'地點 '+(i+1),cat:'test',lat:24+Math.floor(i/5)*.0005,lon:120+(i%5)*.0006,created_at:'2026-10-08T00:00:00Z'});
   for(let j=0;j<6;j++)rows.push({id:'photo'+i+'_'+j,kind:'photo',project:'test',item_num:i+1,name:'測試者',photo:'photo'+i+'_'+j+'.jpg',featured:true,created_at:'2026-10-08T00:00:0'+j+'Z'});
  }
  fs.writeFileSync(tmp+'/projects/test/spots.jsonl',rows.map(JSON.stringify).join('\n')+'\n');
  fs.writeFileSync(tmp+'/router.php','<?php $p=parse_url($_SERVER["REQUEST_URI"],PHP_URL_PATH); if(is_file(__DIR__.$p))return false; require __DIR__."/index.php";');
  fs.writeFileSync(tmp+'/host.html','<!doctype html><meta charset=utf-8><iframe id=f style="width:480px;height:640px" src="'+base+'/?p=test&embed=1&ui=bare&spots=1&contributions=0&theme=light"></iframe><script>window.msgs=[];addEventListener("message",e=>{if(e.data&&e.data.ns==="souliong")msgs.push(e.data)});window.post=m=>f.contentWindow.postMessage(Object.assign({v:1,ns:"souliong"},m),"'+base+'");</script>');
  server=spawn('php',['-S','127.0.0.1:'+port,'-t',tmp,tmp+'/router.php'],{stdio:'ignore'});
  for(let i=0;i<50;i++){try{await fetch(base);break;}catch{await new Promise(r=>setTimeout(r,100));}}
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/chromium',args:['--no-sandbox','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({locale:'zh-TW'}),errors=[];
  await page.context().grantPermissions(['geolocation'],{origin:base});
  await page.context().setGeolocation({latitude:24.002,longitude:120.0012,accuracy:20});
  await page.addInitScript(()=>{const original=navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);window.locationRequests=0;navigator.geolocation.getCurrentPosition=(...args)=>{window.locationRequests++;return original(...args);};});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.hostname==='unpkg.com'&&url.pathname.startsWith('/maplibre-gl@6.6.0/dist/'))return route.fulfill({path:path.join(dist,path.basename(url.pathname)),contentType:url.pathname.endsWith('.css')?'text/css':'application/javascript'});
   if(url.origin!==base)return route.abort();
   if(url.searchParams.get('api')==='photo')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#76aa95"/><circle cx="40" cy="35" r="20" fill="#e3cf82"/></svg>'});
   if((url.searchParams.get('f')||url.pathname).endsWith('/maplibre-engine.js'))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(root+'/assets/js/engine/maplibre-engine.js','utf8')+'\nwindow.MapLibreEngine=class extends window.MapLibreEngine {_styleFor(){return {version:8,sources:{},layers:[{id:"background",type:"background",paint:{"background-color":"#e9ece8"}}]};} _mountOverlays(){} get supportsSnapshot(){return false;}};'});
   return route.continue();
  });
  await page.setViewportSize({width:500,height:700});
  await page.goto(base+'/host.html');
  await page.waitForFunction(()=>window.msgs.some(m=>m.type==='ready'),null,{timeout:20000});
  const post=(m)=>page.evaluate(m=>post(m),m);
  const wait=(id,ms=8000)=>page.waitForFunction(id=>window.msgs.find(m=>m.id===id&&(m.type==='done'||m.type==='error')),id,{timeout:ms}).then(h=>h.jsonValue());
  const spotId=await page.evaluate(()=>fetch('/?api=spots&project=test').then(r=>r.json()).then(d=>d.spots[10].spotId));
  assert.ok(typeof spotId==='string'&&spotId,'資料 API 有 spotId');
  const t0=Date.now();
  await post({id:'s1',type:'scene',spotId,zoom:17,fly:900,hold:100,glow:true,dim:false});
  const d1=await wait('s1');
  assert.equal(d1.type,'done');assert.equal(d1.state,'completed','scene 飛完要回 completed');
  assert.ok(Date.now()-t0>=800,'飛行要真的花時間（不是瞬間）：'+(Date.now()-t0)+' 毫秒');
  assert.ok(Math.abs(d1.zoom-17)<0.05,'飛到指定縮放：'+d1.zoom);
  await post({id:'s2',type:'scene',spotId,zoom:16,fly:3000});
  await post({id:'s3',type:'scene',spotId:null,fly:3000});
  const d2=await wait('s2');assert.equal(d2.state,'interrupted','新場景取代舊場景，舊的回 interrupted');
  await post({id:'k1',type:'skip'});
  const d3=await wait('s3');assert.equal(d3.state,'skipped','skip 立刻到終點');
  await post({id:'c1',type:'cancel',instant:true});
  const d4=await wait('c1');assert.equal(d4.state,'cancelled');
  await post({id:'bad',type:'nope'});
  const d5=await wait('bad');assert.equal(d5.code,'unknown_command');
  assert.deepEqual(errors,[],'頁面錯誤：'+errors.join(' | '));
  console.log('PASS：嵌入 scene 飛行（真實 MapLibre）：completed、interrupted、skipped、cancelled、unknown_command');
 }finally{if(browser)await browser.close();if(server)server.kill();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
