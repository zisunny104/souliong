<?php
// 編輯點位本身的座標與連結。權限是點位軸的 edit_spots（含 CSRF），預設僅限主要管理者，可個別授權給專案管理者。
// 點位不論是官方資料還是 newspot.php 建立的動態點位，此刻都是 spots.jsonl 裡同一種起點紀錄
// （一定有 num），因此不比照 editentry.php 驗 owner/ctoken。
// 不覆寫起點，而是新增一筆 kind:'spot' 版本紀錄（spot_append_version()），edit_of 指回起點紀錄 id；
// 版本紀錄是稀疏的，只寫有帶的欄位，content 不動（疊加規則見 spot_effective()）。
// POST project, item_num（必填，起點的 num 或 spotId）, lat, lon, csrf；title、cat（新分類另帶 cat_label、color）、links、name 有帶才改。
require_once __DIR__ . '/store.php';
require_once __DIR__ . '/security.php';
require_once __DIR__ . '/spotlib.php';
$cfg = require __DIR__ . '/config.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(['error' => 'POST only'], 405);
}
rate_limit($cfg, 'write');

$project = preg_replace('/[^a-z0-9_-]/', '', $_POST['project'] ?? '');
if ($project === '' || !is_dir($cfg['projects_dir'] . '/' . $project)) {
    json_out(['error' => 'bad request'], 400);
}

$actor = Auth::require($cfg, $project, 'edit_spots', true, auth_msg('deny_edit_spot'));

$item_num = spot_num_from_ref($cfg, $project, $_POST['item_num'] ?? '');   // num 或 spotId
$lat      = num_or_null($_POST['lat'] ?? null);
$lon      = num_or_null($_POST['lon'] ?? null);
if ($item_num === null || $item_num === false || $lat === null || $lon === null || $lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
    json_out(['error' => 'bad request'], 400);
}

try {
    $eff = spot_effective($cfg, $project, $item_num);
    if ($eff === null) {
        json_out(['error' => '找不到這個點位'], 404);
    }
    $changes = ['lat' => $lat, 'lon' => $lon];
    if (isset($_POST['links'])) {
        try { $changes['links'] = spot_links_validate(json_decode($_POST['links'], true)); }
        catch (Throwable $e) { json_out(['error' => '連結格式錯誤，請確認網址、圖示及筆數'], 400); }
    }
    if (array_key_exists('marker_color', $_POST)) {
        $color = $_POST['marker_color'];
        if (!is_string($color) || ($color !== '' && !preg_match('/^#[0-9a-f]{6}$/iD', $color))) json_out(['error' => '地標顏色格式錯誤'], 400);
        $changes['marker_color'] = strtolower($color);
    }
    if (isset($_POST['title'])) {
        $title = clean_str($_POST['title'], 80);
        if ($title === null) json_out(['error' => '請給這個點位一個名稱'], 400);
        $changes['title'] = $title;
        // 名稱優先讀 theme（早期匯入的資料），有這欄的點位要一起改才看得到
        if (isset($eff['theme'])) $changes['theme'] = $title;
    }
    if (isset($_POST['cat'])) {
        $changes += spot_resolve_category($cfg, $project, $_POST['cat'], $_POST['cat_label'] ?? null, $_POST['color'] ?? '');
        if ($changes['cat'] === '' || $changes['cat_label'] === null) json_out(['error' => '請給分類一個名稱'], 400);
        $changes['color'] ??= '#7a7f87';
    }
    $name   = clean_str($_POST['name'] ?? null, $cfg['name_max']) ?? '管理者';
    $record = spot_append_version($cfg, $project, $eff, $changes, $actor->audit(), $name);
    json_out(['ok' => true, 'item' => $record]);
} catch (Throwable $e) {
    error_log('souliong editspot: ' . $e->getMessage());
    json_out(['error' => 'server'] + (!empty($cfg['debug']) ? ['detail' => $e->getMessage()] : []), 500);
}
