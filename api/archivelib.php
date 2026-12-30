<?php
/**
 * 單一專案的資料歸檔：匯出給人看的 CSV／GeoJSON／照片，加上給另一套 Souliong 匯入的原始資料（souliong/）。
 * 不含 PIN、投稿碼、帳號、授權名單與任何身分雜湊。
 */
require_once __DIR__ . '/store.php';
require_once __DIR__ . '/spotlib.php';
require_once __DIR__ . '/oglib.php';
require_once __DIR__ . '/features.php';
require_once __DIR__ . '/aliases.php';
require_once __DIR__ . '/zip.php';

const ARCHIVE_FORMAT = 'souliong-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_PRIVATE_FIELDS = ['owner_hash', 'src_hash', 'contrib_hash'];
/** souliong/ 底下除了紀錄與設定外，只收這些靜態資源 */
const ARCHIVE_ASSET_RE = '#^(?:pages\.json|(?:cover|pinmark)\.(?:webp|jpg)|(?:layers|packs|regions3d)/[A-Za-z0-9_./-]+\.(?:json|png|jpg|jpeg|webp|css|woff2?|ttf|otf|glb|pbf))$#';

function archive_safe_name(string $s): string
{
    $s = trim((string)preg_replace('#[\\\\/:*?"<>|\x00-\x1f]+#u', ' ', $s), " .");
    return (string)preg_replace('/^(.{0,40}).*$/us', '$1', $s);
}

/** 試算表會把 = + - @ 開頭的儲存格當公式執行，前面加單引號讓它維持文字 */
function archive_csv(array $rows): string
{
    $fp = fopen('php://temp', 'w+');
    foreach ($rows as $row) {
        fputcsv($fp, array_map(fn($v) => preg_match('/^[=+\-@\t\r]/', (string)$v) && !is_numeric($v) ? "'" . $v : (string)$v, $row), ',', '"', '');
    }
    rewind($fp);
    return "\xEF\xBB\xBF" . stream_get_contents($fp);
}

/** 點位內容可能是字串或區塊陣列，攤成純文字 */
function archive_text($v): string
{
    if (is_string($v)) return $v;
    if (!is_array($v)) return '';
    $out = [];
    array_walk_recursive($v, function ($x, $k) use (&$out) {
        if (is_string($x) && in_array($k, ['text', 'md', 'body', 'caption', 'title'], true) && $x !== '') $out[] = $x;
    });
    return implode("\n", $out);
}

function archive_json($v, int $flags = 0): string
{
    return (string)json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | $flags);
}

/** 打包成 $out。成功回傳 true。 */
function archive_build(array $cfg, string $project, string $out): bool
{
    $dir = project_dir($cfg, $project);
    $meta = json_decode((string)@file_get_contents($dir . '/meta.json'), true) ?: [];
    $title = (string)($meta['title'] ?? $project);
    $tmp = [];
    $files = [];
    $put = function (string $name, string $content) use (&$tmp, &$files): void {
        $t = tempnam(sys_get_temp_dir(), 'sar');
        file_put_contents($t, $content);
        $tmp[] = $t;
        $files[$name] = $t;
    };

    $spots = spot_effective_all($cfg, $project);
    $spotName = [];
    foreach ($spots as $s) $spotName[(int)$s['num']] = souliong_og_spot_name($s);

    $all = store_all($cfg, $project);
    $originals = [];
    $edits = [];
    foreach ($all as $r) {
        if (($r['kind'] ?? '') === 'spot') continue;
        if (empty($r['edit_of'])) $originals[(string)($r['id'] ?? '')] = $r;
        else $edits[(string)$r['edit_of']][] = $r;
    }
    foreach ($edits as $id => $chain) {
        if (!isset($originals[$id])) continue;
        usort($chain, fn($a, $b) => strcmp((string)($a['created_at'] ?? ''), (string)($b['created_at'] ?? '')));
        $last = end($chain);
        foreach (['comment', 'item_num', 'lat', 'lon'] as $k) if (array_key_exists($k, $last)) $originals[$id][$k] = $last[$k];
    }

    // 只帶紀錄裡提得到的檔案
    $raw = archive_json($all);
    $numOf = [];
    foreach ($originals as $e) {
        foreach (['photo', 'media'] as $k) if (!empty($e[$k])) $numOf[basename((string)$e[$k])] = (int)($e['item_num'] ?? 0);
    }
    $media = [];
    $arcOf = [];
    foreach (['photos' => '照片', 'media' => '影音'] as $sub => $label) {
        foreach (glob($dir . '/' . $sub . '/*') ?: [] as $f) {
            $base = basename($f);
            if (!is_file($f) || strpos($raw, $base) === false) continue;
            if (preg_match('/_t\.[A-Za-z0-9]+$/', $base)) {
                $arc = 'souliong/thumbs/' . $base;
            } else {
                $n = $numOf[$base] ?? 0;
                $name = $n ? archive_safe_name($spotName[$n] ?? '') : '';
                $arc = $label . '/' . ($n ? sprintf('%03d-', $n) : '') . ($name !== '' ? $name . '-' : '') . $base;
            }
            $files[$arc] = $f;
            $media[$arc] = $sub . '/' . $base;
            $arcOf[$base] = $arc;
        }
    }

    $rows = [['編號', '名稱', '分類', '緯度', '經度', '內容']];
    $geo = [];
    foreach ($spots as $s) {
        $text = archive_text($s['content'] ?? '');
        $rows[] = [$s['num'], souliong_og_spot_name($s), $s['cat_label'] ?? ($s['cat'] ?? ''), $s['lat'] ?? '', $s['lon'] ?? '', $text];
        if (is_numeric($s['lat'] ?? null) && is_numeric($s['lon'] ?? null)) {
            $geo[] = ['type' => 'Feature', 'geometry' => ['type' => 'Point', 'coordinates' => [(float)$s['lon'], (float)$s['lat']]],
                'properties' => ['num' => (int)$s['num'], 'title' => souliong_og_spot_name($s), 'category' => (string)($s['cat_label'] ?? ($s['cat'] ?? '')), 'content' => $text]];
        }
    }
    $put('點位.csv', archive_csv($rows));
    $put('點位.geojson', archive_json(['type' => 'FeatureCollection', 'features' => $geo], JSON_PRETTY_PRINT));

    $rows = [['點位編號', '點位名稱', '類型', '署名', '時間', '授權', '標題', '文字', '檔案']];
    usort($originals, fn($a, $b) => [(int)($a['item_num'] ?? 0), (string)($a['created_at'] ?? '')] <=> [(int)($b['item_num'] ?? 0), (string)($b['created_at'] ?? '')]);
    foreach ($originals as $e) {
        $file = basename((string)($e['photo'] ?? ($e['media'] ?? '')));
        $n = (int)($e['item_num'] ?? 0);
        $rows[] = [$n ?: '', $spotName[$n] ?? '', souliong_kind_label((string)($e['kind'] ?? 'photo')), $e['name'] ?? '',
            $e['created_at'] ?? '', $e['license'] ?? '', $e['title'] ?? '', $e['comment'] ?? '', $arcOf[$file] ?? ''];
    }
    $put('投稿.csv', archive_csv($rows));

    $put('說明.txt', implode("\r\n", [
        $title, '匯出日期：' . date('Y-m-d'), '',
        '點位.csv      點位清單，可用試算表開啟',
        '點位.geojson  點位座標，可匯入地圖軟體',
        '投稿.csv      投稿者、時間、授權、文字與檔名',
        '照片、影音    檔名開頭是點位編號',
        'souliong      給另一套 Souliong 匯入用', '',
        '各投稿的授權以投稿.csv 的授權欄為準。', '',
    ]));

    foreach (['spots', 'entries'] as $store) {
        $lines = '';
        foreach (_store_read_lines($dir . '/' . $store . '.jsonl') as $r) {
            $lines .= archive_json(array_diff_key($r, array_flip(ARCHIVE_PRIVATE_FIELDS))) . "\n";
        }
        $put('souliong/' . $store . '.jsonl', $lines);
    }
    $put('souliong/meta.json', archive_json($meta, JSON_PRETTY_PRINT));
    if (is_dir($dir)) {
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS)) as $f) {
            $rel = ltrim(str_replace('\\', '/', substr($f->getPathname(), strlen($dir))), '/');
            if ($f->isFile() && preg_match(ARCHIVE_ASSET_RE, $rel)) $files['souliong/' . $rel] = $f->getPathname();
        }
    }
    $put('souliong/manifest.json', archive_json([
        'format' => ARCHIVE_FORMAT, 'version' => ARCHIVE_VERSION, 'project' => $project, 'title' => $title,
        'exported_at' => gmdate('c'), 'media' => $media,
    ], JSON_PRETTY_PRINT));

    $ok = zip_pack($out, $files);
    foreach ($tmp as $t) @unlink($t);
    return $ok;
}

/** 紀錄裡指向舊代號的路徑改成新代號 */
function archive_rename($v, string $old, string $new)
{
    if (is_array($v)) return array_map(fn($x) => archive_rename($x, $old, $new), $v);
    if (!is_string($v)) return $v;
    if (str_starts_with($v, $old . '/')) return $new . substr($v, strlen($old));
    return preg_replace('#((?:photo|media|model3d|layer)/|[?&]f=)' . preg_quote($old, '#') . '/#', '${1}' . $new . '/', $v);
}

/**
 * 匯入成新專案，不覆寫任何現有專案。
 * 回傳 ['ok'=>true,'id'=>…,'skipped'=>[…]] 或 ['ok'=>false,'error'=>'format'|'id_invalid'|'id_taken']。
 */
function archive_import(array $cfg, string $zip, string $newId = ''): array
{
    $entries = new ZipEntries($zip, fn($n) => !str_contains((string)$n, '..') && preg_match('#^(souliong|照片|影音)/#u', (string)$n) === 1,
        64 * 1024 * 1024);
    $man = json_decode((string)($entries['souliong/manifest.json'] ?? ''), true);
    if (!is_array($man) || ($man['format'] ?? '') !== ARCHIVE_FORMAT || (int)($man['version'] ?? 0) > ARCHIVE_VERSION) {
        return ['ok' => false, 'error' => 'format'];
    }
    $old = (string)($man['project'] ?? '');
    $id = $newId !== '' ? $newId : $old;
    if (!souliong_slug_valid($id) || in_array($id, SOULIONG_RESERVED_SLUGS, true)) return ['ok' => false, 'error' => 'id_invalid'];
    $dir = project_dir($cfg, $id);
    if (file_exists($dir) || isset(souliong_url_registry($cfg, true)['names'][$id])) return ['ok' => false, 'error' => 'id_taken'];
    if (!@mkdir($dir, 0775, true)) return ['ok' => false, 'error' => 'format'];

    $write = function (string $rel, string $content) use ($dir): void {
        $dest = $dir . '/' . $rel;
        if (!is_dir(dirname($dest))) @mkdir(dirname($dest), 0775, true);
        @file_put_contents($dest, $content, LOCK_EX);
    };

    // 公開代號與別名屬於原站，帶過來會和這邊的網址打架
    $meta = json_decode((string)($entries['souliong/meta.json'] ?? ''), true) ?: [];
    unset($meta['slug'], $meta['aliases']);
    $meta['id'] = $id;
    $meta['hidden'] = true;
    $write('meta.json', archive_json(archive_rename($meta, $old, $id), JSON_PRETTY_PRINT));

    foreach (['spots', 'entries'] as $store) {
        $lines = '';
        foreach (preg_split('/\r?\n/', (string)($entries['souliong/' . $store . '.jsonl'] ?? '')) as $ln) {
            $r = json_decode($ln, true);
            if (!is_array($r)) continue;
            $r = archive_rename(array_diff_key($r, array_flip(ARCHIVE_PRIVATE_FIELDS)), $old, $id);
            $r['project'] = $id;
            $lines .= archive_json($r) . "\n";
        }
        $write($store . '.jsonl', $lines);
    }

    foreach ($entries->keys() as $name) {
        if (!str_starts_with($name, 'souliong/')) continue;
        $rel = substr($name, 9);
        if (str_contains($rel, '/.') || !preg_match(ARCHIVE_ASSET_RE, $rel)) continue;
        if (($content = $entries[$name]) !== null) $write($rel, $content);
    }

    // 影音照片：副檔名要和實際內容相符才收
    $types = (array)($cfg['allowed_mime'] ?? []);
    foreach (souliong_kinds() as $k) $types += (array)($k['mimes'] ?? []);
    $finfo = class_exists('finfo') ? new finfo(FILEINFO_MIME_TYPE) : null;
    foreach ((array)($man['media'] ?? []) as $arc => $rel) {
        if (!isset($entries[$arc]) || !is_string($rel) || !preg_match('#^(photos|media)/[A-Za-z0-9_-][A-Za-z0-9_.-]*$#', $rel)) continue;
        if (($content = $entries[$arc]) === null) continue;
        $mime = $finfo ? (string)$finfo->buffer($content) : (string)(@getimagesizefromstring($content)['mime'] ?? '');
        $ext = strtolower(pathinfo($rel, PATHINFO_EXTENSION));
        if (!isset($types[$mime]) || str_replace('jpeg', 'jpg', $ext) !== $types[$mime]) { $skipped[] = (string)$arc; continue; }
        $write($rel, $content);
    }
    return ['ok' => true, 'id' => $id, 'skipped' => $entries->skipped];
}
