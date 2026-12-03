// 地圖重定位的過渡：engine.setView 預設直接跳到；帶 animate 時改用緩動，時間依距離與縮放差決定（450 到 1100 毫秒）。
// 用假的 map 驗證 MapLibreEngine.setView 的行為，不需要瀏覽器。用法：node tools/viewtransitioncheck.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { window: {}, document: { addEventListener() {} }, sessionStorage: { getItem() { return null; }, setItem() {} }, console };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['assets/js/engine/map-engine.js', 'assets/js/engine/maplibre-engine.js']) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
const make = (zoom) => {
  const calls = [];
  const map = {
    getCenter: () => ({ lng: 120, lat: 24 }), getZoom: () => zoom,
    project: ([lng, lat]) => ({ x: (lng ?? 0) * 1000, y: -(lat ?? 0) * 1000 }),
    jumpTo: o => calls.push(['jump', o]), easeTo: o => calls.push(['ease', o]),
  };
  const e = Object.create(ctx.MapLibreEngine.prototype); e.map = map;
  // project 收 LngLat 物件或 [lng,lat]：getCenter 回物件，這裡統一轉成陣列
  map.project = p => { const lng = Array.isArray(p) ? p[0] : p.lng, lat = Array.isArray(p) ? p[1] : p.lat; return { x: lng * 1000, y: -lat * 1000 }; };
  return { e, calls };
};
let { e, calls } = make(13);
e.setView([24.1, 120.1], 14);
assert.equal(calls[0][0], 'jump', '沒帶 animate 要直接跳到（開頁時的初始視角用這個）');
({ e, calls } = make(13));
e.setView([24.0005, 120.0005], 13, { animate: true });
assert.equal(calls[0][0], 'ease', '帶 animate 要用緩動');
const near = calls[0][1].duration;
assert.ok(near >= 450 && near <= 700, '很近時時間要短，實際 ' + near);
({ e, calls } = make(13));
e.setView([29, 125], 17, { animate: true });
const far = calls[0][1].duration;
assert.equal(far, 1100, '很遠時時間上限 1100，實際 ' + far);
assert.ok(far > near, '越遠時間越長');
assert.equal(typeof calls[0][1].easing, 'function', '要有緩動函式');
const ease = calls[0][1].easing;
assert.equal(ease(0), 0); assert.equal(ease(1), 1); assert.ok(ease(0.5) > 0.5, '先快後慢（減速收尾）');
assert.notEqual(calls[0][1].essential, true, '不能標 essential，減少動態時才會自動改成直接跳');
console.log('PASS：重定位預設直接跳到，帶 animate 時用減速緩動，時間依距離 450 到 1100 毫秒，減少動態時不強制動畫');
