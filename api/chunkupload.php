<?php
/** 大檔分段上傳與匯出暫存檔：放在 state_dir/tmp（磁碟），整站備份不收這個資料夾。 */

function souliong_tmp_dir(array $cfg): string
{
    $dir = rtrim($cfg['state_dir'], '/\\') . '/tmp';
    if (!is_dir($dir)) @mkdir($dir, 0770, true);
    foreach (glob($dir . '/*') ?: [] as $old) {
        if ((int)@filemtime($old) < time() - 86400) @unlink($old);
    }
    return $dir;
}

/** 打包用暫存檔；下載中途取消也會刪掉 */
function souliong_tmp_file(array $cfg): string
{
    $f = (string)tempnam(souliong_tmp_dir($cfg), 'zip');
    register_shutdown_function(static fn() => @unlink($f));
    return $f;
}

function souliong_chunk_path(array $cfg, string $id): ?string
{
    return preg_match('/^[a-f0-9]{32}$/', $id) ? souliong_tmp_dir($cfg) . '/' . $id . '.part' : null;
}

/** 分段大小跟著伺服器上限走（留兩成給表單其他欄位），最多 16MB */
function souliong_chunk_size(): int
{
    $bytes = static function (string $key): int {
        $v = trim((string)ini_get($key));
        $n = (int)$v;
        $n <<= ['k' => 10, 'm' => 20, 'g' => 30][strtolower(substr($v, -1))] ?? 0;
        return $n > 0 ? $n : PHP_INT_MAX;
    };
    return min(16 * 1024 * 1024, (int)(min($bytes('upload_max_filesize'), $bytes('post_max_size')) * 0.8));
}

/** 依序接上一段；回傳目前大小，順序不對、編號不合法或磁碟快滿回 null */
function souliong_chunk_append(array $cfg, string $id, int $offset, string $src): ?int
{
    $path = souliong_chunk_path($cfg, $id);
    if ($path === null || $offset < 0) return null;
    if ((float)@disk_free_space(dirname($path)) < 512 * 1024 * 1024) return null;
    $out = @fopen($path, 'c+b');
    if (!$out || !flock($out, LOCK_EX)) return null;
    $have = (int)fstat($out)['size'];
    // 同一段重送：從該位置覆寫
    if ($offset > $have) { fclose($out); return null; }
    ftruncate($out, $offset);
    fseek($out, $offset);
    $in = @fopen($src, 'rb');
    $n = $in ? (int)stream_copy_to_stream($in, $out) : 0;
    if ($in) fclose($in);
    fclose($out);
    return $offset + $n;
}

/** 匯入用的來源檔：分段上傳過的或表單直接送的；沒有回 null */
function souliong_upload_source(array $cfg, string $field): ?string
{
    $staged = (string)($_POST['staged'] ?? '');
    if ($staged !== '') {
        $path = souliong_chunk_path($cfg, $staged);
        if ($path === null || !is_file($path)) return null;
        register_shutdown_function(static fn() => @unlink($path));
        return $path;
    }
    return ($_FILES[$field]['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_OK ? $_FILES[$field]['tmp_name'] : null;
}
