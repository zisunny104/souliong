#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# 與其他開利手專案共用部署輸出慣例。
source tools/deploy-output.sh


show_help() {
  cat <<EOF
${BOLD}用法${RESET}
  ./deploy.sh [選項]

${BOLD}不加選項${RESET}
  更新程式並檢查：取得遠端版本、檢查程式、快轉更新、修復權限與網站檢查。

${BOLD}選項${RESET}
  --check-only           不更新程式，只跑設定與網站檢查
  --setup-admin          設定主要 PIN 或主要帳號，只存雜湊
  --set-check-url URL    儲存網站對外網址，網站檢查會用它連線測試
  --fix-perms            更新時一併修復 projects/、state/、config 的權限
  --fix-perms-only       只修復權限，不更新程式
  --no-fix-perms         更新時略過權限修復
  --dry-run              搭配權限修復，只列出會做的事
  -h, --help, help       顯示這份說明

${BOLD}環境變數${RESET}
  DEPLOY_BRANCH          要更新的分支，預設 main
  DEPLOY_WEB_USER        PHP 執行身分，未指定時依 php-fpm／apache 行程、state/ 與 projects/ 現有擁有者偵測
  DEPLOY_RELOAD_CMD      程式碼有更新時要執行的重載指令
  DEPLOY_CHECK_URL       網站對外網址，優先於已儲存的設定
  DEPLOY_SKIP_SOCIAL_PREVIEW  設為 1 時略過社群地圖預覽環境安裝

${DIM}範例：./deploy.sh --set-check-url https://example.com/project${RESET}
EOF
}

for a in "$@"; do case "$a" in -h|--help|help) show_help; exit 0 ;; esac; done

# ── 選用：修復路徑權限（./deploy.sh --fix-perms[-only] [--dry-run]）──────────────────
# 預設部署會修復權限；--no-fix-perms 可略過。只動 projects/、state/、api/config.php：
# 資料夾 2775（setgid，新檔繼承群組）、檔案 664、擁有者＝php-fpm 使用者；config.php 640（含機密，不給 other 讀）。
# php-fpm 使用者：DEPLOY_WEB_USER 指定，否則依 php-fpm／apache 行程偵測，再沿用 state/、projects/ 的非 root 擁有者。需要 root 或 sudo。
# 儲存網站對外網址，供自我檢查使用：./deploy.sh --set-check-url https://example.com/project
if [ "${1:-}" = "--set-check-url" ]; then
  case "${2:-}" in https://*|http://*) ;; *) fail "請提供以 https:// 或 http:// 開頭的網址"; exit 2 ;; esac
  [ -d state ] || { fail "找不到 state/"; exit 1; }
  printf '%s\n' "${2%/}" > state/deploy_check_url
  ok "已儲存"
  echo "  ${DIM}之後 ./deploy.sh 會自動使用${RESET}"
  exit 0
fi

if [ "${1:-}" = "--setup-admin" ]; then
  require_cmd php php-cli
  echo "設定管理者登入：1) 主要 PIN  2) 主要帳號"
  printf '選擇 [1/2]: '; read -r pick
  case "$pick" in 1) php tools/admin-setup.php pin ;; 2) php tools/admin-setup.php account ;; *) fail "請輸入 1 或 2"; exit 2 ;; esac
  rc=$?
  [ "$rc" -eq 0 ] && { ./deploy.sh --fix-perms-only >/dev/null 2>&1 || true; }
  exit "$rc"
fi

FIX_PERMS=1; FIX_ONLY=0; DRY_RUN=0; AUTO=1; CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --fix-perms)      FIX_PERMS=1; AUTO=0 ;;
    --no-fix-perms)   FIX_PERMS=0 ;;
    --fix-perms-only) FIX_PERMS=1; FIX_ONLY=1; AUTO=0 ;;
    --dry-run)        DRY_RUN=1 ;;
    --check-only)     CHECK_ONLY=1; FIX_PERMS=0 ;;
    -h|--help|help) show_help; exit 0 ;;
    *) fail "未知參數：$arg，用 ./deploy.sh --help 查看說明"; exit 2 ;;
  esac
done

detect_web_user() {
  local u=""
  if [ -n "${DEPLOY_WEB_USER:-}" ]; then echo "$DEPLOY_WEB_USER"; return; fi
  u="$(ps -eo user=,comm= 2>/dev/null | awk '$2 ~ /^(php-fpm|php-cgi)/ && $1 != "root" {print $1; exit}')"
  if [ -z "$u" ]; then
    u="$(ps -eo user=,comm= 2>/dev/null | awk '$2 ~ /^(apache2|httpd)/ && $1 != "root" {print $1; exit}')"
  fi
  if [ -z "$u" ]; then
    # 行程看不到時沿用 state/、projects/ 現有的非 root 擁有者，避免改成別的帳號
    local d o
    for d in state projects; do
      o="$(stat -c %U "$d" 2>/dev/null || true)"
      case "$o" in ""|root|UNKNOWN) continue ;; esac
      id "$o" >/dev/null 2>&1 && { u="$o"; break; }
    done
  fi
  if [ -z "$u" ]; then
    for c in www-data nginx apache http; do id "$c" >/dev/null 2>&1 && { u="$c"; break; }; done
  fi
  echo "$u"
}

fix_perms() {
  step "修復路徑權限"
  local WEB_USER WEB_GROUP SUDO=""
  WEB_USER="$(detect_web_user)"
  if [ -z "$WEB_USER" ] || ! id "$WEB_USER" >/dev/null 2>&1; then
    fail "找不到 php-fpm 使用者；請指定：DEPLOY_WEB_USER=www-data ./deploy.sh --fix-perms"
    return 1
  fi
  WEB_GROUP="$(id -gn "$WEB_USER" 2>/dev/null || id -g "$WEB_USER")"
  echo "  ${DIM}目標：${WEB_USER}:${WEB_GROUP}　範圍：projects/ state/ api/config.php${RESET}"
  if [ "$(id -u)" -ne 0 ]; then
    if [ "$AUTO" -eq 1 ] && ! { command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; }; then
      warn "非 root 且無免密碼 sudo，略過自動修復；需要時用 root／sudo 執行 ./deploy.sh --fix-perms-only"; return 0
    fi
    if command -v sudo >/dev/null 2>&1; then SUDO="sudo"; else
      fail "需要 root 才能 chown；請用 root 或安裝 sudo 後重跑"; return 1
    fi
  fi
  local d bad_o bad_d bad_f
  for d in projects state; do
    [ -d "$d" ] || { warn "$d/ 不存在，略過"; continue; }
    bad_o="$(find "$d" -path state/social-preview-runtime -prune -o \( ! -user "$WEB_USER" -o ! -group "$WEB_GROUP" \) -print 2>/dev/null | wc -l | tr -d ' ')"
    bad_d="$(find "$d" -path state/social-preview-runtime -prune -o -type d ! -perm 2775 -print 2>/dev/null | wc -l | tr -d ' ')"
    bad_f="$(find "$d" -path state/social-preview-runtime -prune -o -type f ! -perm 664 -print 2>/dev/null | wc -l | tr -d ' ')"
    if [ "$DRY_RUN" -eq 1 ]; then
      warn "$d/：擁有者不符 ${bad_o}、資料夾權限不符 ${bad_d}、檔案權限不符 ${bad_f}（dry-run，未修改）"
      continue
    fi
    if [ "$((bad_o + bad_d + bad_f))" -eq 0 ]; then ok "$d/：權限已正確"; continue; fi
    $SUDO find "$d" -path state/social-preview-runtime -prune -o -exec chown --no-dereference "$WEB_USER:$WEB_GROUP" {} + || return 1
    $SUDO find "$d" -path state/social-preview-runtime -prune -o -type d -exec chmod 2775 {} + || return 1
    $SUDO find "$d" -path state/social-preview-runtime -prune -o -type f -exec chmod 664 {} + || return 1
    ok "$d/：已修正（擁有者 ${bad_o}、資料夾 ${bad_d}、檔案 ${bad_f} 項）"
  done
  if [ -f api/config.php ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      warn "api/config.php：目前 $(stat -c '%a %U:%G' api/config.php 2>/dev/null || echo '?')，將設為 640（dry-run，未修改）"
    else
      if [ "$(stat -c %a api/config.php 2>/dev/null)" = "640" ] && [ "$(stat -c %G api/config.php 2>/dev/null)" = "$WEB_GROUP" ]; then ok "api/config.php：已是 640"; else
      $SUDO chgrp "$WEB_GROUP" api/config.php || return 1
      $SUDO chmod 640 api/config.php || return 1
      ok "api/config.php：640，群組 ${WEB_GROUP}（機密不給 other 讀）"; fi
    fi
  fi
}

# ── 設定與網站檢查（部署後執行；也可單獨跑：./deploy.sh --check-only）──────────────
CANARY_TEXT="souliong-selfcheck-canary-do-not-serve"
CRIT=0

# 向 $1 發 GET（不跟隨轉址、8 秒逾時），輸出「HTTP 狀態碼」與內容比對結果：
#   exposed＝200 且內容是金絲雀；redirect＝3xx；unreach＝連不上；其他為狀態碼本身
probe_canary() {
  local tmp code
  tmp="$(mktemp)"
  code="$(curl -sS --max-time 8 --max-redirs 0 -o "$tmp" -w '%{http_code}' "$1" 2>/dev/null)" || code="000"
  if [ "$code" = "000" ]; then echo "unreach"
  elif [ "$code" = "200" ] && grep -qF "$CANARY_TEXT" "$tmp" 2>/dev/null; then echo "exposed"
  else echo "$code"; fi
  rm -f "$tmp"
}

# 向 $1/.git/HEAD 發 GET，輸出 exposed（200 且以 ref: 開頭）、notgit（200 但不是 git 內容）、unreach 或狀態碼
probe_git() {
  local tmp code
  tmp="$(mktemp)"
  code="$(curl -sS --max-time 8 --max-redirs 0 -o "$tmp" -w '%{http_code}' "$1/.git/HEAD" 2>/dev/null)" || code="000"
  if [ "$code" = "000" ]; then echo "unreach"
  elif [ "$code" = "200" ]; then
    if head -c 4 "$tmp" 2>/dev/null | grep -q '^ref:'; then echo "exposed"; else echo "notgit"; fi
  else echo "$code"; fi
  rm -f "$tmp"
}

NGINX_SNIPPET='    location ~ /(state|projects)/ { deny all; return 404; }
    location ~ \.jsonl$ { deny all; return 404; }
    location ~ /\.git { deny all; return 404; }'

selfcheck_web() {
  local d f base url r exposed=0 notfound=0
  # 金絲雀由腳本建立與維護，已在 .gitignore；寫不進去就沒辦法測，不當成錯誤
  for d in state projects; do
    f="$d/.canary-selfcheck"
    if [ -d "$d" ] && [ -w "$d" ]; then
      [ "$(cat "$f" 2>/dev/null)" = "$CANARY_TEXT" ] || printf '%s' "$CANARY_TEXT" > "$f"
    fi
  done
  CHECK_URL="${DEPLOY_CHECK_URL:-}"
  [ -n "$CHECK_URL" ] || CHECK_URL="$(head -n1 state/deploy_check_url 2>/dev/null || true)"
  if [ -z "$CHECK_URL" ]; then
    warn "未設定網址，略過網站檢查"
    echo "    ${DIM}只需設一次：./deploy.sh --set-check-url https://example.com/project${RESET}"
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    warn "缺少 curl，略過網站檢查"
    install_hint curl
    return 0
  fi
  base="${CHECK_URL%/}"
  case "$base" in
    https://*) ok "檢查網址使用 HTTPS" ;;
    http://*)
      warn "檢查網址是 http://，全站請走 HTTPS"
      echo "    ${DIM}定位、相機與刪除判斷都需要安全情境${RESET}" ;;
    *)         warn "檢查網址要以 https:// 或 http:// 開頭"; echo "    ${DIM}$base${RESET}"; return 0 ;;
  esac
  for d in state projects; do
    [ -f "$d/.canary-selfcheck" ] || { warn "$d/ 沒有金絲雀檔，略過"; echo "    ${DIM}資料夾不可寫${RESET}"; continue; }
    url="$base/$d/.canary-selfcheck"
    r="$(probe_canary "$url")"
    case "$r" in
      exposed)
        exposed=1
        fail "${BOLD}${RED}$d/ 可被下載${RESET}  ${DIM}回 200，$url${RESET}" ;;
      unreach)
        warn "$d/ 連不上，略過" ;;
      3??)
        warn "$d/ 回 $r 轉址，不跟隨"
        echo "    ${DIM}請改用最終網址${RESET}" ;;
      200)
        warn "$d/ 回 200 但不是預期內容"
        echo "    ${DIM}請確認檢查網址指向本站${RESET}" ;;
      *)
        [ "$r" = 404 ] && notfound=1
        ok "$d/ 已擋住  ${DIM}回 $r${RESET}" ;;
    esac
  done
  r="$(probe_git "$base")"
  case "$r" in
    exposed)
      exposed=1
      fail "${BOLD}${RED}.git/ 可被下載${RESET}  ${DIM}回 200，$base/.git/HEAD${RESET}" ;;
    unreach)
      warn ".git/ 連不上，略過" ;;
    notgit)
      warn ".git/ 回 200 但不是 git 內容"
      echo "    ${DIM}請確認檢查網址指向本站${RESET}" ;;
    3??)
      warn ".git/ 回 $r 轉址，不跟隨"
      echo "    ${DIM}請改用最終網址${RESET}" ;;
    403|404)
      ok ".git/ 已擋住  ${DIM}回 $r${RESET}" ;;
    *)
      warn ".git/ 回 $r，無法判斷" ;;
  esac
  if [ "$exposed" -eq 1 ]; then
    CRIT=1
    echo "  ${BOLD}${RED}投稿代碼、明碼管理 PIN 或整份原始碼與提交歷史，任何人都能取得${RESET}"
    echo "  ${BOLD}修法${RESET}：貼進 nginx 的 server 區塊，再 reload"
    echo "${CYAN}${NGINX_SNIPPET}${RESET}"
    echo "  ${DIM}完成後執行 ./deploy.sh --check-only 重測${RESET}"
    echo "  ${DIM}已外流的 PIN 與投稿代碼請一併更換${RESET}"
  elif [ "$notfound" -eq 1 ]; then
    echo "  ${DIM}回 404 時，請確認檢查網址指向本站，而不是別的站台${RESET}"
  fi
}

selfcheck_php_ini() {
  [ "$HAS_PHP" -eq 1 ] || return 0
  local out
  # 取各投稿型別上限的最大值（影片 64 MB 等）；max_file_uploads 供切圖磚工具一批 16 張
  out="$(php -r '
    $b = static function ($k) { $v = trim((string)ini_get($k)); $m = ["k"=>1024,"m"=>1048576,"g"=>1073741824][strtolower(substr($v,-1))] ?? 1; $n = (int)((float)$v * $m); return $n > 0 ? $n : PHP_INT_MAX; };
    $cfg = is_file("api/config.php") ? (require "api/config.php") : ["max_bytes" => 12 * 1048576];
    require "api/features.php";
    $need = (int)($cfg["max_bytes"] ?? 0);
    foreach (souliong_kinds() as $d) if (!empty($d["file"])) $need = max($need, (int)($d["max_bytes"] ?? 0));
    $mb = static fn($n) => $n === PHP_INT_MAX ? "不限" : (int)ceil($n / 1048576) . "M";
    $w = [];
    if ($b("upload_max_filesize") < $need) $w[] = "upload_max_filesize=" . $mb($b("upload_max_filesize")) . "（需 ≥ " . $mb($need) . "）";
    if ($b("post_max_size") < $need) $w[] = "post_max_size=" . $mb($b("post_max_size")) . "（需 ≥ " . $mb($need) . "，建議多留幾 MB）";
    if ((int)ini_get("max_file_uploads") < 20) $w[] = "max_file_uploads=" . ini_get("max_file_uploads") . "（需 ≥ 20，否則切圖磚工具一批 16 張會被無聲丟掉）";
    echo implode("; ", $w), "\n", (int)ceil($need / 1048576);
  ' 2>/dev/null || true)"
  local need_mb="${out##*$'\n'}"
  out="${out%%$'\n'*}"
  if [ -n "$out" ]; then
    warn "PHP CLI 讀到的上傳設定偏小：$out"
    echo "  ${DIM}CLI 與 FPM 的 php.ini 可能不同；以下建議值請套用在 FPM 與反向代理${RESET}"
    if [[ "$need_mb" =~ ^[0-9]+$ ]]; then
      echo "  ${BOLD}建議值${RESET}：upload_max_filesize ${need_mb}M、post_max_size $((need_mb + 8))M、max_file_uploads 20、Nginx client_max_body_size $((need_mb + 16))m"
      echo "  ${BOLD}修法${RESET}：前三行放 php-fpm 池設定並 reload，最後一行放 nginx server 區塊並 reload："
      echo "${CYAN}php_admin_value[upload_max_filesize] = ${need_mb}M"
      echo "php_admin_value[post_max_size] = $((need_mb + 8))M"
      echo "php_admin_value[max_file_uploads] = 20"
      echo "client_max_body_size $((need_mb + 16))m;${RESET}"
    fi
  else
    ok "PHP CLI 的上傳設定足夠（FPM 的 php.ini 與反向代理的請求大小上限請另外確認）"
  fi
}

check_admin_login() {
  [ "$HAS_PHP" -eq 1 ] || return 0
  php tools/admin-setup.php status >/dev/null 2>&1 && { ok "已有管理者登入方式"; return 0; }
  warn "尚未設定任何主要 PIN 或主要帳號，後台無法登入"
  if [ -t 0 ] && [ "$CHECK_ONLY" -eq 0 ]; then
    printf '  現在設定嗎？[Y/n] '; read -r yn
    case "${yn:-Y}" in [Nn]*) echo "  ${DIM}之後執行 ./deploy.sh --setup-admin${RESET}" ;; *) ./deploy.sh --setup-admin || true ;; esac
  else
    echo "  ${DIM}請執行 ./deploy.sh --setup-admin${RESET}"
  fi
}

ffmpeg_ready() {
  [ "$HAS_PHP" -eq 1 ] || return 1
  php -r '
    require "api/uploadlib.php";
    $c = is_file("api/config.php") ? require "api/config.php" : [];
    exit(uploadlib_ffmpeg_bin($c) === null ? 1 : 0);
  ' >/dev/null 2>&1
}

check_ffmpeg() {
  step "音訊工具"
  if ffmpeg_ready; then
    ok "PHP CLI 可執行 FFmpeg：AAC 可直接封裝為 M4A（不重新編碼）"
    return 0
  fi
  warn "FFmpeg 不可用：AAC 仍可上傳原檔，部分瀏覽器可能無法播放"
  local answer="n" installer=()
  if command -v apt-get >/dev/null 2>&1; then
    if [ -t 0 ]; then
      read -r -p "  要現在安裝 FFmpeg 嗎？ [Y/n] " answer || answer="n"
    fi
    case "$answer" in
      ''|y|Y|yes|YES)
        if [ "$(id -u)" -ne 0 ]; then
          if command -v sudo >/dev/null 2>&1; then installer=(sudo)
          else warn "安裝需要 root 或 sudo；AAC 原檔上傳仍可使用"; return 0; fi
        fi
        if "${installer[@]}" apt-get update && "${installer[@]}" apt-get install -y ffmpeg; then
          if ffmpeg_ready; then
            ok "FFmpeg 已安裝，AAC 可直接封裝為 M4A"
            return 0
          fi
          warn "套件已安裝，但 PHP CLI 仍無法執行 FFmpeg"
        else
          warn "FFmpeg 安裝未完成；AAC 原檔上傳仍可使用"
        fi ;;
      *) echo "  安裝：sudo apt-get update && sudo apt-get install -y ffmpeg" ;;
    esac
  else
    echo "  請以系統套件管理工具安裝 ffmpeg"
  fi
  echo "  若已安裝，檢查 api/config.php 的 ffmpeg_bin 與 PHP 的 proc_open；PHP-FPM 也須能執行 FFmpeg"
}

run_selfcheck() {
  check_ffmpeg
  step "設定與網站檢查"
  echo "  ${DIM}密鑰與權限需要人判斷，腳本只檢查、不代勞${RESET}"
  if [ ! -f api/config.php ]; then
    fail "api/config.php 不存在——幾乎每一支 api/*.php 都會 require 它，整站目前無法運作"
    echo "  ${DIM}手動執行：cp api/config.example.php api/config.php，再編輯填入 primary_pin_hash／ip_salt，並把 trust_forwarded 設 true（Nginx 反代後）、debug 設 false${RESET}"
    echo "  ${DIM}這一步刻意不自動做——自動產生等於用範本裡的預設密鑰上線，不安全${RESET}"
  else
    ok "api/config.php 存在"
    if [ "$HAS_PHP" -eq 1 ]; then
      php tools/admin-setup.php strip-pin 2>/dev/null | while IFS= read -r l; do ok "$l"; done
      CFG_WARN="$(php -r '
        $c = require "api/config.php";
        $w = [];
        if (($c["primary_pin"] ?? "") !== "") $w[] = "primary_pin 是明文，請用 ./deploy.sh --setup-admin 改設雜湊登入，再移除這個鍵";
        if (($c["ip_salt"] ?? "") === "CHANGE-ME-隨機鹽值") $w[] = "ip_salt 仍是範本預設值，請改成隨機字串";
        if (($c["debug"] ?? false) === true) $w[] = "debug 是 true：錯誤會回傳內部細節，上線穩定後請設 false";
        if (($c["trust_forwarded"] ?? false) === false) $w[] = "trust_forwarded 是 false：若前面有 Nginx 反代請設 true，否則所有訪客共用一個 IP，限流與統計會失準（直接對外、沒有反代則維持 false）";
        foreach ((array)($c["default_layers"] ?? []) as $l) {
          if (strpos((string)$l, "carto-") === 0) { $w[] = "default_layers 含已封存的 carto-*（$l），請改成 [\"paper-ink\"]"; break; }
        }
        echo implode("\n", $w);
      ' 2>/dev/null || true)"
      if [ -n "$CFG_WARN" ]; then
        while IFS= read -r line; do warn "$line"; done <<< "$CFG_WARN"
      else
        ok "primary_pin_hash／ip_salt／debug／trust_forwarded／default_layers 都已調整"
      fi
    fi
  fi
  local d
  for d in projects state; do
    if [ -d "$d" ] && [ -w "$d" ]; then
      ok "$d/ 可寫（以目前執行者身分測試；php-fpm 執行者若是不同帳號，仍請另外確認）"
    else
      warn "$d/ 以目前執行者身分測試為不可寫：可執行 ./deploy.sh --fix-perms 自動修復（需 root／sudo）"
    fi
  done
  selfcheck_php_ini
  check_admin_login
  selfcheck_web
}

if [ "$CHECK_ONLY" -eq 1 ]; then
  HAS_PHP=0; command -v php >/dev/null 2>&1 && HAS_PHP=1
  run_selfcheck
  [ "$CRIT" -eq 0 ]
  exit $?
fi

if [ "$FIX_ONLY" -eq 1 ]; then
  fix_perms
  exit $?
fi

BRANCH="${DEPLOY_BRANCH:-main}"

# souliong 以檔案儲存，沒有資料庫、沒有編譯步驟。
# 流程：fetch → fast-forward 更新 → 選用重載服務 → 部署與網站檢查。

require_cmd git git

step "檢查本機變更"
# 伺服器上的檔案被手動改過時，git fast-forward merge 會中途失敗；先擋下來，講清楚是哪些檔案。
DIRTY="$(git status --porcelain --untracked-files=no)"
if [ -n "$DIRTY" ]; then
  fail "有未提交的修改，部署已中止："
  sed 's/^/    /' <<< "$DIRTY"
  echo "  ${DIM}請先提交或備份上述修改，再執行 ./deploy.sh${RESET}"
  exit 1
fi
ok "沒有未提交的修改"

HAS_PHP=0
if command -v php >/dev/null 2>&1; then
  HAS_PHP=1
  ok "PHP CLI：$(php -r 'echo PHP_VERSION;')"
  if ! php -r 'exit(PHP_VERSION_ID >= 80000 ? 0 : 1);'; then
    fail "PHP 版本太舊，需要 PHP 8.0 以上，請先升級"
    exit 1
  fi
else
  warn "缺少 PHP CLI，略過 PHP 執行環境檢查"
  install_hint php-cli
fi

step "取得遠端版本"
BEFORE=$(git rev-parse --short HEAD)
git fetch --quiet origin "$BRANCH"
AFTER=$(git rev-parse --short FETCH_HEAD)
ok "遠端分支 ${BRANCH}：${AFTER}"

if [ "$(git rev-parse HEAD)" != "$(git rev-parse FETCH_HEAD)" ] && ! git merge-base --is-ancestor HEAD FETCH_HEAD; then
  # local 有 remote 沒有的 commit（或兩邊 diverge）：fast-forward 做不到，硬 merge 會在伺服器上產生 merge commit，都不是預期的部署結果
  fail "本機與遠端版本已分歧，無法快轉更新，部署已中止"
  echo "  ${DIM}請先保留並確認本機提交：git log ${AFTER}..HEAD${RESET}"
  exit 1
fi

if [ "$BEFORE" = "$AFTER" ]; then
  ok "已是最新版本（${AFTER}）"
else
  step "更新程式"
  git merge --ff-only --quiet FETCH_HEAD
  ok "已更新：${DIM}${BEFORE}${RESET} → ${GREEN}${BOLD}${AFTER}${RESET}"
  echo "  ${DIM}此次更新的變更：${RESET}"
  git log --oneline "${BEFORE}..${AFTER}" | sed 's/^/    /'
fi

# 選用：PHP 開了 opcache 且不檢查檔案時間戳（validate_timestamps=0）的伺服器，
# 換了檔案要重載服務-FPM 才會生效；用環境變數帶進來，例如
#   DEPLOY_RELOAD_CMD="systemctl reload php-fpm" ./deploy.sh
if [ -n "${DEPLOY_RELOAD_CMD:-}" ] && [ "$BEFORE" != "$AFTER" ]; then
  step "重載服務"
  if bash -c "$DEPLOY_RELOAD_CMD"; then
    ok "${DEPLOY_RELOAD_CMD}"
  else
    fail "重載失敗：${DEPLOY_RELOAD_CMD}（程式碼已更新，請手動重載服務-FPM）"
    exit 1
  fi
fi
# 資料欄位遷移（可重複執行，沒有舊欄位就什麼都不做）：catLabel／markerColor → cat_label／marker_color，
# 見 docs/NAMING.md 第 7 節。程式已不再讀舊欄位，所以每次部署都跑一次，確保新舊版本之間不會漏改。
if [ "$HAS_PHP" -eq 1 ] && [ -f tools/migrate-record-fields.php ]; then
  step "資料欄位遷移"
  if MIGRATE_OUT="$(php tools/migrate-record-fields.php --apply 2>&1)"; then
    ok "$(printf '%s' "$MIGRATE_OUT" | tail -n 1)"
  else
    fail "資料欄位遷移失敗：${MIGRATE_OUT}"
    exit 1
  fi
fi
if [ "${DEPLOY_SKIP_SOCIAL_PREVIEW:-0}" != 1 ] && [ -f tools/setup-social-preview.sh ]; then
  mkdir -p state
  if bash tools/setup-social-preview.sh --check > state/social-preview-environment.log 2>&1; then
    step "社群預覽環境"
    ok "Node.js、Chromium、Playwright 與 PHP 圖像功能已就緒"
  else
    if ! DEPLOY_OUTPUT_STARTED=1 bash tools/setup-social-preview.sh ||
       ! bash tools/setup-social-preview.sh --check > state/social-preview-environment.log 2>&1; then
      warn "社群地圖預覽環境尚未就緒，目前使用淡底名片；詳見 tools/setup-social-preview.sh"
    fi
  fi
fi
if [ "$FIX_PERMS" -eq 1 ]; then fix_perms || exit 1; fi
run_selfcheck
VERSION=''
if [ "$HAS_PHP" -eq 1 ]; then
  VERSION="$(php -r '$c = require "config.php"; echo $c["version"] ?? "?";' 2>/dev/null || echo '?')"
fi
deployment_summary "$VERSION" "$CRIT"
[ "$CRIT" -eq 0 ] || { echo; fail "網站檢查未通過，請依上方訊息處理"; exit 1; }
