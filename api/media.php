<?php
// 由 PHP 輸出影片／音訊檔（框架不供應靜態檔）。用法：?api=media&f=<project>/<file>
// &th=1 輸出既有的 <檔名>_t.* 縮圖（影片封面，由前端抽第一幀在投稿時一起上傳）。
//
// 跟 photo.php 的兩個差異，都是刻意的：
//   1. **支援 HTTP Range**。<audio>/<video> 靠 Range 才能拖曳進度條，Safari 更是拿不到
//      Accept-Ranges 就直接不播。這是這支檔案存在的主要理由，不是「順便加的優化」。
//   2. 縮圖只找不生。photo.php 找不到縮圖時會用 GD 現產一張，但 GD 解不了影格，
//      這裡找不到就回 404，由前端退回圖示顯示。
require __DIR__ . '/store.php';
$cfg = require __DIR__ . '/config.php';
require_once __DIR__ . '/visibility.php';
souliong_hidden_guard($cfg);

$f = $_GET['f'] ?? '';
// 僅允許 <project>/<檔名>，禁止路徑穿越
if (!is_string($f) || strpos($f, '..') !== false || !preg_match('#^[a-z0-9_-]+/[A-Za-z0-9_.-]+$#', $f)) {
    http_response_code(400);
    exit;
}
$path = media_abs_path($cfg, $f);
if ($path === null || !is_file($path)) {
    http_response_code(404);
    exit;
}
// lv=1：聲音的音量起伏，每秒 10 個 0 到 9 的數字，第一次要求時用 ffmpeg 算好快取在 state/levels
if (!empty($_GET['lv'])) {
    require_once __DIR__ . '/uploadlib.php';
    $isAudio = preg_match('/\.(mp3|m4a|aac|ogg|wav|weba)$/i', $path);
    $dir = dirname(__DIR__) . '/state/levels';
    $cache = $dir . '/' . sha1($f . '|' . filemtime($path));
    $levels = is_file($cache) ? (string)file_get_contents($cache) : '';
    if ($levels === '' && $isAudio && ($bin = uploadlib_ffmpeg_bin($cfg)) !== null) {
        $p = proc_open([$bin, '-v', 'quiet', '-t', '1800', '-i', $path, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], [1 => ['pipe', 'w']], $pipes);
        if (is_resource($p)) {
            $rms = [];
            while (($chunk = stream_get_contents($pipes[1], 1600)) !== false && strlen($chunk) >= 2) {
                $sum = 0;
                $samples = unpack('v*', substr($chunk, 0, strlen($chunk) & ~1));
                foreach ($samples as $v) { $v = $v > 32767 ? $v - 65536 : $v; $sum += $v * $v; }
                $rms[] = sqrt($sum / count($samples));
            }
            fclose($pipes[1]);
            if (proc_close($p) === 0 && $rms) {
                $sorted = $rms;
                sort($sorted);
                $lo = $sorted[(int)(count($sorted) * .1)];
                $span = max(1, $sorted[(int)(count($sorted) * .96)] - $lo);
                foreach ($rms as $v) $levels .= (string)(int)round(max(0, min(1, ($v - $lo) / $span)) * 9);
                if ((is_dir($dir) || @mkdir($dir, 0775, true)) && @file_put_contents($cache . '.tmp', $levels) !== false) @rename($cache . '.tmp', $cache);
            }
        }
    }
    if ($levels === '') {
        http_response_code(404);
        exit;
    }
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: public, max-age=86400');
    echo $levels;
    exit;
}
if (!empty($_GET['th'])) {
    $base = preg_replace('/\.[A-Za-z0-9]+$/', '', $path);
    $thumb = null;
    if (substr($base, -2) !== '_t') {
        foreach (['webp', 'jpg', 'png'] as $te) {
            if (is_file($base . '_t.' . $te)) { $thumb = $base . '_t.' . $te; break; }
        }
    }
    if ($thumb === null) {
        http_response_code(404);
        exit;
    }
    $path = $thumb;
}

$ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
$mimes = [
    'mp4' => 'video/mp4', 'webm' => 'video/webm', 'mov' => 'video/quicktime',
    'weba' => 'audio/webm', 'mp3' => 'audio/mpeg', 'm4a' => 'audio/mp4',
    'aac' => 'audio/aac', 'ogg' => 'audio/ogg', 'wav' => 'audio/wav',
    // 縮圖（th=1）也走這支輸出
    'webp' => 'image/webp', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png',
];
$mime = $mimes[$ext] ?? 'application/octet-stream';
// 在送出成功標頭前確認實際可讀，HEAD 與 GET 使用相同檢查。
$fp = @fopen($path, 'rb');
$stat = $fp ? fstat($fp) : false;
if (!$fp || $stat === false || !isset($stat['size']) || $stat['size'] < 0) {
    if (is_resource($fp)) fclose($fp);
    error_log('souliong media: cannot open or stat media file');
    http_response_code(500);
    header('Cache-Control: no-store');
    header('Content-Length: 0');
    exit;
}
$size = $stat['size'];

// 有 gzip 之類的輸出緩衝在跑時，送出去的 Content-Length 會跟實際位元組數對不上，
// 播放器（尤其是還要靠 Range 續傳的）會直接壞掉，所以先把緩衝全部關掉。
while (ob_get_level() > 0) { @ob_end_clean(); }

header('Content-Type: ' . $mime);
header('Cache-Control: public, max-age=31536000, immutable');
header('Accept-Ranges: bytes');
// 檔名是我們自己產的亂數，附上只是讓使用者另存時有個合理名字
header('Content-Disposition: inline; filename="' . basename($path) . '"');

$start = 0;
$end   = $size - 1;
$range = $_SERVER['HTTP_RANGE'] ?? '';
// 只處理單一區間。多重區間（bytes=0-99,200-299）依 RFC 允許整份回 200，播放器一律吃得下，
// 不值得為它做 multipart/byteranges。
if ($size > 0 && preg_match('/^bytes=(\d*)-(\d*)$/', trim($range), $m)) {
    $hasFrom = $m[1] !== '';
    $hasTo   = $m[2] !== '';
    if (!$hasFrom && !$hasTo) {
        $ok = false;
    } elseif (!$hasFrom) {
        // bytes=-N：最後 N 個位元組
        $len   = min((int)$m[2], $size);
        $start = $size - $len;
        $ok    = $len > 0;
    } else {
        $start = (int)$m[1];
        $end   = $hasTo ? min((int)$m[2], $size - 1) : $size - 1;
        $ok    = $start <= $end && $start < $size;
    }
    if (!$ok) {
        http_response_code(416);
        header('Content-Range: bytes */' . $size);
        header('Cache-Control: no-store');
        header('Content-Length: 0');
        fclose($fp);
        exit;
    }
    http_response_code(206);
    header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
}

if (fseek($fp, $start) !== 0) {
    fclose($fp);
    http_response_code(500);
    header('Cache-Control: no-store');
    header_remove('Content-Range');
    header('Content-Length: 0');
    exit;
}
$length = $end - $start + 1;
header('Content-Length: ' . $length);
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') { fclose($fp); exit; }
$remain = $length;
while ($remain > 0 && !feof($fp)) {
    $chunk = fread($fp, (int)min(262144, $remain));
    if ($chunk === false || $chunk === '') break;
    echo $chunk;
    $remain -= strlen($chunk);
    flush();
    // 使用者拖進度條會直接斷線，繼續讀完整支影片只是白燒 CPU 跟頻寬
    if (connection_aborted()) break;
}
fclose($fp);
