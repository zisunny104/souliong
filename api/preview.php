<?php
/** 編輯欄位的 Markdown 預覽：POST md，回 {html}。只做算繪，不讀寫任何資料。 */
require_once __DIR__ . '/security.php';
require_once __DIR__ . '/spotlib.php';
$cfg = require __DIR__ . '/config.php';
if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_out(['error' => 'bad request'], 405);
$cfg['rate_limits']['preview'] ??= ['max' => 120, 'window' => 60];
rate_limit($cfg, 'preview');
$md = $_POST['md'] ?? '';
if (!is_string($md) || strlen($md) > 20000) json_out(['error' => 'bad request'], 400);
json_out(['html' => spot_markdown($md)]);
