// 命名檢查：CSS class 用 kebab-case 且前綴要登記、HTML id 用 camelCase、前端檔名 kebab-case、i18n 鍵 snake_case。
// 規範見 docs/NAMING.md。舊名稱列在 LEGACY_*，每遷移一批就從清單刪掉，清單清空就代表規範全面生效。
// 用法：node tools/namingcheck.js（不需要瀏覽器與 PHP）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 已登記的元件前綴（第一段）。新元件先在 docs/NAMING.md 登記，再加進這裡。
const REGISTERED = new Set([
  'p', 'sc', 'spot', 'entry', 'story', 'photo', 'src',      // 點位卡與內容
  'contrib', 'src',                                         // 投稿
  'sound',                                                  // 聲音卡
  'nsheet', 'lb', 'embed', 'pin', 'lang', 'icon', 'dialog', 'dot', 'is', 'route', 'credit', 'skeleton',
  'markdown', 'stat', 'has', 'ctl', 'brand', 'sheet', 'toast', 'layer', 'pack', 'tab', 'card', 'btn', 'field', 'modal-field',
]);
// 舊名稱：目前還在使用，等對應批次遷移後刪除（見 docs/NAMING.md 遷移批次）
const LEGACY_PREFIXES = new Set([
  'sl', 'c', 'modal', 'tr', 'cr', 'sk',                     // 批次 D、E：依 docs/NAMING.md 改名
  'queue', 'license', 'author', 'location',                 // 投稿視窗內部，歸到 contrib-
  'name', 'eb', 'lbi', 'del', 'shortcuts', 'mapop', 'foot', 'pt', 'hist', 'edited', 'pe', 'loc', 'byline', // 小元件，各自登記或併入所屬元件
  'focus', 'hide', 'upload', 'create',                      // 模式旗標，改成 is-／has- 形式
]);
const LEGACY_FILES = new Set(['viewer.core.js']);
const LEGACY_CLASSES = new Set(['closePanel']);
const THIRD_PARTY = /^(maplibregl|mapboxgl|fa|fas|far|fab|leaflet|ol)(-|$)/;

const problems = [];
const walk = (dir, ext, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p, ext, out); } else if (p.endsWith(ext)) out.push(p);
  }
  return out;
};
const rel = f => path.relative(root, f);

// 1. 前端檔名
for (const f of [...walk(path.join(root, 'assets/js'), '.js'), ...walk(path.join(root, 'assets/css'), '.css')]) {
  if (!LEGACY_FILES.has(path.basename(f)) && !/^[a-z0-9]+(-[a-z0-9]+)*\.(js|css)$/.test(path.basename(f))) problems.push(`檔名要 kebab-case：${rel(f)}`);
}

// 2. CSS class
const classes = new Map();
for (const f of walk(path.join(root, 'assets/css'), '.css')) {
  const text = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '');
  for (const sel of text.match(/[^{}@;]+(?=\{)/g) || []) {
    for (const m of sel.matchAll(/\.([A-Za-z_][\w-]*)/g)) if (!/^\d/.test(m[1])) { if (!classes.has(m[1])) classes.set(m[1], rel(f)); }
  }
}
for (const [cls, file] of classes) {
  if (THIRD_PARTY.test(cls) || LEGACY_CLASSES.has(cls)) continue;
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(cls)) { problems.push(`class 要 kebab-case：.${cls}（${file}）`); continue; }
  const prefix = cls.split('-')[0];
  if (!cls.includes('-')) continue;                                  // 單字 class（框架骨架）不查前綴
  if (!REGISTERED.has(prefix) && !LEGACY_PREFIXES.has(prefix)) problems.push(`class 前綴 ${prefix}- 未登記：.${cls}（${file}）`);
}

// 3. HTML id（只查寫死的字面值，動態組合的略過）
const idSources = [...walk(path.join(root, 'pages'), '.php'), ...walk(path.join(root, 'assets/js'), '.js')];
for (const f of idSources) {
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bid="([^"<>?{}$'+\s]+)"/g)) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(m[1])) problems.push(`id 要 camelCase：${m[1]}（${rel(f)}）`);
  }
}

// 4. i18n 鍵
const langFile = path.join(root, 'lang/zh_TW.php');
if (fs.existsSync(langFile)) {
  for (const m of fs.readFileSync(langFile, 'utf8').matchAll(/^\s+'([^']+)'\s*=>/gm)) {
    if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*(_[a-z]{2}_[A-Z]{2})?$/.test(m[1]))   // 結尾的語系代碼（zh_TW）允許大寫
      problems.push(`i18n 鍵要 snake_case：${m[1]}`);
  }
}

if (problems.length) {
  console.error(`命名檢查失敗，${problems.length} 項：\n  ` + [...new Set(problems)].slice(0, 60).join('\n  '));
  process.exit(1);
}
console.log(`PASS：${classes.size} 個 class、前端檔名、id、i18n 鍵符合命名規範（舊名稱 ${LEGACY_PREFIXES.size} 個前綴、${LEGACY_CLASSES.size} 個 class、${LEGACY_FILES.size} 個檔名待遷移）`);
