// Regression checks for neutral uncategorized markers, overrides and CSS input validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
// 瀏覽器端是一般 script 的 UMD，用 vm 載入取得匯出。
const sandbox = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(new URL('../assets/js/marker-colors.js', import.meta.url), 'utf8'), sandbox);
const colors = sandbox.module.exports;
const cases = [
  ['missing category stays neutral despite legacy blue', () => colors.spot({}, { color: '#0000ff' }), '#7a7f87'],
  ['default new category stays neutral', () => colors.spot({}, { cat: 'new', color: '#0000ff' }), '#7a7f87'],
  ['existing classified color is preserved', () => colors.spot({}, { cat: 'park', color: '#0000ff' }), '#0000ff'],
  ['project category color replaces stored display color', () => colors.spot({ categoryColors: { park: '#AABBCC' } }, { cat: 'park', color: '#0000ff' }), '#aabbcc'],
  ['invalid override cannot inject CSS', () => colors.spot({ categoryColors: { park: 'red;display:none' } }, { cat: 'park', color: '#0000ff' }), '#0000ff'],
  ['invalid stored color falls back to gray', () => colors.spot({}, { cat: 'park', color: '<script>' }), '#7a7f87'],
  ['single-spot color wins over category color', () => colors.spot({ categoryColors: { park: '#aabbcc' } }, { cat: 'park', marker_color: '#112233' }), '#112233'],
  ['single-spot color applies to uncategorized spots', () => colors.spot({}, { marker_color: '#112233' }), '#112233'],
  ['single-spot color is normalised to lowercase', () => colors.spot({}, { cat: 'park', marker_color: '#ABCDEF' }), '#abcdef'],
  ['empty single-spot color inherits the category', () => colors.spot({ categoryColors: { park: '#aabbcc' } }, { cat: 'park', marker_color: '' }), '#aabbcc'],
  ['invalid single-spot color is ignored', () => colors.spot({ categoryColors: { park: '#aabbcc' } }, { cat: 'park', marker_color: 'red;x' }), '#aabbcc'],
  ['badge defaults to red', () => colors.badge({}), '#c0392b'],
  ['project badge override applies', () => colors.badge({ badgeColor: '#123456' }), '#123456'],
  ['contributor filtering retains its color', () => colors.badge({ badgeColor: '#123456' }, '#abcdef'), '#abcdef'],
  ['invalid badge setting falls back safely', () => colors.badge({ badgeColor: 'url(evil)' }), '#c0392b'],
];
for (const [name, run, expected] of cases) {
  assert.equal(run(), expected, name);
}
console.log(`markercolorcheck: ${cases.length} passed`);
