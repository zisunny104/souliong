<?php
/**
 * 未公開的專案（meta.json 的 hidden:true）：只有這個專案的管理者看得到。
 * 每支會吐出或寫入專案內容的端點，在讀完設定後呼叫 souliong_hidden_guard()。
 */
require_once __DIR__ . '/store.php';

function souliong_project_hidden(array $cfg, string $project): bool
{
    $m = json_decode((string)@file_get_contents(project_dir($cfg, $project) . '/meta.json'), true);
    return !empty($m['hidden']);
}

/** 請求指到任何一個看不到的專案就當作不存在 */
function souliong_hidden_guard(array $cfg): void
{
    $names = [];
    foreach ([$_GET, $_POST] as $bag) {
        foreach (['project', 'p', 'f'] as $key) {
            $v = $bag[$key] ?? null;
            if (is_string($v) && $v !== '') $names[explode('/', $v)[0]] = true;
        }
    }
    foreach (array_keys($names) as $name) {
        $name = (string)$name;
        if (!preg_match('/^[a-z0-9_-]+$/', $name) || !souliong_project_hidden($cfg, $name)) continue;
        require_once __DIR__ . '/auth.php';
        if (Auth::actor($cfg, $name)->isMember($name)) continue;
        json_out(['error' => 'project not found'], 404);
    }
}
