#!/usr/bin/env bash
# 統一入口：依序跑 tools/ 下所有 *check.js（Playwright 瀏覽器測試與純 node 檢查），每支有逾時上限，
# 最後列出耗時與失敗。缺環境變數的（realmapcheck、embedscenecheck 要 MAPLIBRE_DIST；accessibilitycheck 要 AXE_PATH）
# 會明確略過並註明，不算失敗。PHP 檢查走 `php tools/checkall.php`，不在這裡。
#
# 用法：tools/runbrowser.sh [--timeout=秒（預設 120）] [--list] [檔名關鍵字…]
# 環境變數：CHROME_PATH（預設 /usr/bin/chromium）、MAPLIBRE_DIST、AXE_PATH。
# 為什麼依序跑：並行會讓 Playwright 因 CPU 搶用逾時，反而更慢更不穩。目前全部約 2 分鐘。
set -u
cd "$(dirname "$0")/.."
LIST=0; TIMEOUT=120; FILTERS=()
for a in "$@"; do
  case "$a" in --list) LIST=1 ;; --timeout=*) TIMEOUT="${a#*=}" ;; -h|--help) sed -n '2,9p' "$0"; exit 0 ;; *) FILTERS+=("$a") ;; esac
done
export CHROME_PATH="${CHROME_PATH:-/usr/bin/chromium}"
NEED_MAP=" realmapcheck.js embedscenecheck.js "; NEED_AXE=" accessibilitycheck.js "
pass=0; fail=0; skip=0; FAILED=(); TIMES=(); t_all=$(date +%s)
for f in tools/*check.js; do
  n=$(basename "$f")
  if [ ${#FILTERS[@]} -gt 0 ]; then m=0; for k in "${FILTERS[@]}"; do [[ "$n" == *"$k"* ]] && m=1; done; [ $m -eq 0 ] && continue; fi
  if [ $LIST -eq 1 ]; then echo "$n"; continue; fi
  if [[ "$NEED_MAP" == *" $n "* ]] && [ -z "${MAPLIBRE_DIST:-}" ]; then echo "略過 $n（需要 MAPLIBRE_DIST）"; skip=$((skip+1)); continue; fi
  if [[ "$NEED_AXE" == *" $n "* ]] && [ -z "${AXE_PATH:-}" ]; then echo "略過 $n（需要 AXE_PATH）"; skip=$((skip+1)); continue; fi
  t0=$(date +%s); out=$(timeout "$TIMEOUT" node "$f" 2>&1); code=$?; d=$(( $(date +%s) - t0 )); TIMES+=("$d $n")
  if [ $code -eq 0 ]; then pass=$((pass+1)); printf '通過  %4ss  %s\n' "$d" "$n"
  else
    fail=$((fail+1)); FAILED+=("$n"); why="結束碼 $code"; [ $code -eq 124 ] && why="逾時（${TIMEOUT}s）"
    printf '失敗  %4ss  %s（%s）\n' "$d" "$n" "$why"; printf '%s\n' "$out" | grep -E -A4 "Error|Assertion|FAIL" | head -6 | sed 's/^/        /' | cut -c1-200
  fi
done
[ $LIST -eq 1 ] && exit 0
echo; echo "===== 結果：通過 $pass、失敗 $fail、略過 $skip，共 $(( $(date +%s) - t_all )) 秒 ====="
[ ${#TIMES[@]} -gt 0 ] && { echo "最久的 5 支："; printf '%s\n' "${TIMES[@]}" | sort -rn | head -5 | awk '{printf "  %5ss  %s\n",$1,$2}'; }
[ $fail -gt 0 ] && { echo "失敗：${FAILED[*]}"; exit 1; }
exit 0
