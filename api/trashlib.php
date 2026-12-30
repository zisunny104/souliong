<?php
// 刪除的專案移在 state_dir/trash/{id}-{Ymd-His}，這裡負責列出與搬回

function souliong_trash_dir(array $cfg): string
{
    return rtrim($cfg['state_dir'], '/\\') . '/trash';
}

function souliong_trash_parse(string $entry): ?array
{
    return preg_match('/^([a-z0-9_-]{1,40})-(\d{8}-\d{6})$/', $entry, $m) ? [$m[1], $m[2]] : null;
}

function souliong_trash_list(array $cfg): array
{
    $out = [];
    foreach (glob(souliong_trash_dir($cfg) . '/*', GLOB_ONLYDIR) ?: [] as $dir) {
        $p = souliong_trash_parse(basename($dir));
        if ($p === null) continue;
        $meta = json_decode((string)@file_get_contents($dir . '/meta.json'), true);
        $when = DateTime::createFromFormat('Ymd-His', $p[1]);
        $out[] = [
            'entry' => basename($dir),
            'id'    => $p[0],
            'title' => (string)($meta['title'] ?? $p[0]),
            'when'  => $when ? $when->format('Y-m-d H:i') : $p[1],
            'sort'  => $p[1],
            'taken' => file_exists(project_dir($cfg, $p[0])),
        ];
    }
    usort($out, fn($a, $b) => strcmp($b['sort'], $a['sort']));
    return $out;
}

// 成功回傳專案代號；名稱已被使用或項目不存在回 null
function souliong_trash_restore(array $cfg, string $entry): ?string
{
    $p = souliong_trash_parse($entry);
    $src = souliong_trash_dir($cfg) . '/' . $entry;
    if ($p === null || !is_dir($src)) return null;
    $dest = project_dir($cfg, $p[0]);
    if (file_exists($dest) || !@rename($src, $dest)) return null;
    $removed = $dest . '/pins.removed.json';
    if (is_file($removed)) {
        $list = json_decode((string)file_get_contents($removed), true);
        if (is_array($list)) {
            $pins = pins_load($cfg);
            $pins['projects'][$p[0]] = $list;
            pins_save($cfg, $pins);
        }
        @unlink($removed);
    }
    return $p[0];
}
