<?php
// 一次性資料欄位遷移（可重複執行，沒有舊欄位就什麼都不做）：
//   projects/<專案>/spots.jsonl、entries.jsonl 裡的紀錄欄位 catLabel → cat_label、markerColor → marker_color。
// 規範見 docs/NAMING.md 第 7 節：紀錄欄位一律 snake_case，不保留舊欄位的相容讀取，所以升級程式後要跑這支。
//
// 用法：
//   php tools/migrate-record-fields.php                  乾跑：只列出會改多少筆，不寫檔
//   php tools/migrate-record-fields.php --apply          實際改寫（改寫前先備份成 <檔名>.pre-rename-<時間>）
//   php tools/migrate-record-fields.php --project=<id>   只處理一個專案
//   php tools/migrate-record-fields.php --dir=<路徑>     指定專案資料夾（預設讀 api/config.php 的 projects_dir）
//
// 只改每筆紀錄最上層的鍵，保留鍵的位置與其他內容；新舊鍵同時存在時以新鍵為準、丟掉舊鍵並在報告裡列出。
// 改寫時對檔案上排他鎖，跟網站寫入用的是同一種鎖。
if (PHP_SAPI !== 'cli') { fwrite(STDERR, "CLI only\n"); exit(1); }

const MIGRATE_RENAMES = ['catLabel' => 'cat_label', 'markerColor' => 'marker_color'];
const MIGRATE_FILES = ['spots.jsonl', 'entries.jsonl'];

/** 改一筆紀錄的鍵，保持鍵順序。回傳 [新紀錄, 改了幾個鍵, 衝突的舊鍵清單] */
function migrate_record(array $rec): array
{
    $out = [];
    $changed = 0;
    $dropped = [];
    foreach ($rec as $k => $v) {
        if (!isset(MIGRATE_RENAMES[$k])) { $out[$k] = $v; continue; }
        $new = MIGRATE_RENAMES[$k];
        if (array_key_exists($new, $rec)) { $dropped[] = $k; $changed++; continue; }   // 新鍵已存在：以新鍵為準
        $out[$new] = $v;
        $changed++;
    }
    return [$out, $changed, $dropped];
}

/** 遷移一個 jsonl 檔。回傳 [改了幾筆紀錄, 讀不懂的行數, 衝突數] */
function migrate_file(string $path, bool $apply): array
{
    $fp = fopen($path, 'c+b');
    if (!$fp) { fwrite(STDERR, "無法開啟：$path\n"); return [0, 0, 0]; }
    flock($fp, LOCK_EX);
    $lines = [];
    $records = 0;
    $bad = 0;
    $conflicts = 0;
    while (($line = fgets($fp)) !== false) {
        $t = trim($line);
        if ($t === '') continue;
        $rec = json_decode($t, true);
        if (!is_array($rec)) { $bad++; $lines[] = $t; continue; }
        [$new, $n, $dropped] = migrate_record($rec);
        if ($n > 0) {
            $records++;
            $conflicts += count($dropped);
            if ($dropped) fwrite(STDERR, "  衝突（新舊鍵並存，保留新鍵）：$path id=" . ($rec['id'] ?? '?') . ' 舊鍵 ' . implode(',', $dropped) . "\n");
            $t = json_encode($new, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }
        $lines[] = $t;
    }
    if ($apply && $records > 0) {
        $backup = $path . '.pre-rename-' . date('Ymd-His');
        if (!@copy($path, $backup)) { fwrite(STDERR, "備份失敗，不改寫：$path\n"); flock($fp, LOCK_UN); fclose($fp); return [0, $bad, $conflicts]; }
        ftruncate($fp, 0);
        rewind($fp);
        foreach ($lines as $l) fwrite($fp, $l . "\n");
        fflush($fp);
    }
    flock($fp, LOCK_UN);
    fclose($fp);
    return [$records, $bad, $conflicts];
}

$apply = false;
$only = null;
$dir = null;
foreach (array_slice($argv, 1) as $arg) {
    if ($arg === '--apply') $apply = true;
    elseif (str_starts_with($arg, '--project=')) $only = preg_replace('/[^a-z0-9_-]/', '', substr($arg, 10));
    elseif (str_starts_with($arg, '--dir=')) $dir = rtrim(substr($arg, 6), '/\\');
    else { fwrite(STDERR, "未知參數：$arg\n"); exit(2); }
}
if ($dir === null) {
    $cfgFile = __DIR__ . '/../api/config.php';
    $cfg = is_file($cfgFile) ? (require $cfgFile) : [];
    $dir = rtrim((string)($cfg['projects_dir'] ?? (__DIR__ . '/../projects')), '/\\');
}
if (!is_dir($dir)) { fwrite(STDERR, "找不到專案資料夾：$dir\n"); exit(2); }

$totalRecords = 0;
$totalFiles = 0;
$totalBad = 0;
foreach (glob($dir . '/*', GLOB_ONLYDIR) ?: [] as $projDir) {
    $proj = basename($projDir);
    if ($only !== null && $only !== '' && $proj !== $only) continue;
    foreach (MIGRATE_FILES as $name) {
        $path = $projDir . '/' . $name;
        if (!is_file($path)) continue;
        [$n, $bad, $conf] = migrate_file($path, $apply);
        $totalBad += $bad;
        if ($n > 0) {
            $totalRecords += $n;
            $totalFiles++;
            echo ($apply ? '已改寫' : '將改寫') . "：{$proj}/{$name}，{$n} 筆紀錄\n";
        }
    }
}
if ($totalRecords === 0) {
    echo "沒有需要遷移的欄位。\n";
} elseif ($apply) {
    echo "完成：{$totalFiles} 個檔案、{$totalRecords} 筆紀錄已改寫（原檔備份在同資料夾，檔名 .pre-rename-<時間>）。\n";
} else {
    echo "乾跑：$totalFiles 個檔案、$totalRecords 筆紀錄需要改寫。確認後加 --apply 實際執行。\n";
}
if ($totalBad > 0) echo "注意：有 $totalBad 行不是合法 JSON，已原樣保留。\n";
exit(0);
