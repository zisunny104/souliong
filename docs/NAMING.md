# 命名規範

適用於 souliong 全部前端、後端與資料。現有程式碼已按第 9 節的批次遷移完成；新程式碼一律照本文件寫。
檢查：`node tools/namingcheck.js`（已併入 `php tools/checkall.php`）。檢查腳本裡的 `REGISTERED` 清單是前綴註冊表的程式版，兩邊要一起改；`LEGACY_*` 清單目前是空的，如果之後必須暫時保留舊名稱，才往裡面加。

## 1. 原則

1. 一種東西一種寫法：同一層只用一種大小寫風格，並遵守該語言的慣例（CSS kebab-case、JS camelCase、PHP snake_case、JSON 紀錄 snake_case）。
2. 名稱說「是什麼」，不說「長什麼樣」：`.sheet-handle`，不是 `.grey-bar`。
3. 前綴 = 元件，只能在第 3 節的註冊表定義。新增元件先登記，再寫程式。
4. 不寫縮寫，除非註冊表登記過。
5. 磁碟上已存在的資料欄位，只能用一次性遷移改名，不保留舊欄位的相容讀取。

## 2. 各層風格

| 層 | 風格 | 例 |
|---|---|---|
| 前端檔名（JS、CSS） | kebab-case | `sound-player.js`、`control-card.css` |
| `api/` 檔名 | 小寫單字連寫，輔助庫加 `lib` 尾綴；子頁用 `<父頁>-<子頁>` | `upload.php`、`uploadlib.php`、`manager-contribaccess.php` |
| `tools/` 測試 | `<主題>check.<js\|php>` | `tapcheck.js` |
| `tools/` 腳本 | kebab-case，不帶 `check` | `osm-fetch.php` |
| CSS class | kebab-case：`<前綴>-<部位>` | `.nsheet-body` |
| CSS 狀態 | `is-<形容詞或過去式>`、`has-<名詞>`，掛在元件根節點 | `is-open`、`has-audio` |
| CSS 變數 | 全站語意色無前綴；元件私有變數帶元件前綴 | `--accent`、`--sound-mini-gap` |
| HTML id | camelCase：`<名詞><元素類型>` | `collapseBtn`、`pinInput` |
| id 元素類型尾綴 | `Btn`、`Input`、`Msg`、`Dialog`、`List`、`Title`、`Sub` | 不要同一個意思寫兩種 |
| data 屬性 | HTML 寫 kebab-case，JS 讀 camelCase | `data-pin-toggle`／`dataset.pinToggle` |
| JS 變數、函式 | camelCase，動詞開頭 | `openPanel`、`syncExpandIcon` |
| JS 常數 | UPPER_SNAKE | `MOBILE_MQ` |
| JS 類別 | PascalCase；外掛為 `<名稱>Plugin` | `SoundPlayerPlugin` |
| JS 全域 | `SL` + PascalCase；基礎三個除外（`MapApp`、`MapEngine`、`MapLibreEngine`） | `SLContrib`、`SLContribClient`、`SLPinInput` |
| hook、事件 | camelCase；已發生用過去式／名詞，要求動作用動詞 | `stateChange`、`closeAll` |
| PHP 函式 | snake_case；跨檔案公用加 `souliong_` 前綴，單檔內部用主題前綴 | `souliong_dir_bytes()`、`account_load()` |
| PHP 類別 | PascalCase | `Auth`、`Actor` |
| 設定鍵（`config.php`） | snake_case，單位寫尾綴 | `projects_dir`、`model3d_max_bytes` |
| `meta.json` 鍵 | camelCase（專案設定） | `contributionAccess` |
| 紀錄與 API 欄位 | snake_case | `created_at`、`edit_of` |
| URL 參數 | 小寫單字，必要時底線；布林用 `1`／`0` | `spot`、`collapsed=1` |
| i18n 鍵 | `<元件>_<用途>[_<細項>]`，snake_case；結尾語系代碼允許大寫 | `content_discard_yes`、`maplabel_lang_zh_TW` |
| localStorage 鍵 | camelCase；偏好類用 `pref` 開頭；新增的動態尾綴用 `:` | `ctlCollapsed`、`prefLicense` |

## 3. 元件前綴註冊表

| 元件 | 前綴 | CSS 檔 | 備註 |
|---|---|---|---|
| 點位卡（標題列、內文容器） | `p-`、`spot-` | spot-panel | `p-` 是縮寫，已登記 |
| 點位內容區塊 | `sc-` | spot-panel | spot content，已登記 |
| 投稿條目 | `entry-` | spot-panel、lightbox | |
| 投稿視窗與卡片 | `contrib-`（卡片 `contrib-card-`、視窗 `contrib-modal-`） | contrib | 原 `c-`、`modal-`、`queue-`、`license-`、`author-`、`location-` 併入 |
| 聲音卡 | `sound-` | sound-player | 原 `sl-mp-*`；狀態 `is-sound-*`、`has-sound*` |
| 音訊播放器（卡片內） | `audio-player-`、`audio-play-` | spot-panel、sound-player | 原 `sl-aplay-*`、`sl-play-*` |
| 控制卡（左上） | `ctl-` | control-card | 原 `sl-directory-*`、`sl-filter-*`、`sl-spot-list*` |
| 展區內容（左上卡內） | `exhibit-` | control-card、exhibit-wave.js | |
| 地圖標記 | `marker-` | map-markers | 原 `sl-featured-*`、`sl-mk-*` 等 |
| 身分選單 | `identity-menu-` | page-frame | 原 `sl-idmenu-*` |
| 底部導航面板 | `nsheet-` | navsheet | |
| 燈箱 | `lb-` | lightbox | 縮寫，已登記 |
| 右上角工具列 | `topright-` | page-frame | 原 `tr-`（top right） |
| 版權列 | `copyright-` | map-controls | 原 `cr-` |
| 嵌入 | `embed-` | embed-bare、embed-submit | |
| 密碼面板 | `pin-` | popups | |
| 語言選單 | `lang-` | page-frame | |
| 對話框 | `dialog-` | popups | 原 `sl-cfm-` 併入；投稿視窗另屬 `contrib-modal-` |
| 骨架載入 | `skeleton-` | theme | 原 `sk-` |
| 圖示鈕 | `icon-` | 多處 | |
| 狀態 | `is-`、`has-` | 多處 | 第 4 節 |

其他已登記的前綴：`story`、`photo`、`src`、`map`、`location`、`sr`、`kind`、`shortcuts`、`dot`、`markdown`、`stat`、`brand`、`sheet`、`toast`、`layer`、`pack`、`tab`、`card`、`btn`、`field`。

## 4. CSS 規則

- 部位用名詞（`-head`、`-body`、`-close`）。單字 class 只用於頁面骨架。
- 狀態一律 `is-*`（行為狀態）或 `has-*`（內容旗標），不要 `<前綴>-dragging` 這種寫法。
- 禁止：camelCase class、底線、以外觀命名的 class。
- 元件私有 CSS 變數必須帶元件前綴，新增時登記在該元件的 CSS 檔開頭註解。

## 5. HTML id

- 只用於 JS 要找的錨點；樣式優先用 class。
- 格式 `<名詞><元素類型>`，不寫縮寫前綴。`lb` 是燈箱的登記縮寫（`lbImg`、`lbMedia`），允許用於 id；其餘不寫縮寫。

## 6. JavaScript

- 函式動詞字彙：`open`／`close`／`toggle`（顯示切換）、`render`／`build`（產生 DOM）、`sync`／`refresh`（讓畫面對齊狀態）、`set`（改狀態）、`register`（登記回呼）、`is`／`has`／`can`（回傳布林）。同一種意思不混用 `show`／`hide`。
- 外掛檔名 kebab-case，類別為檔名的 PascalCase 加 `Plugin`。
- 新增 hook 前先查 `docs/EXTENDING.md` 第七節。

## 7. 資料欄位

- 專案設定 `meta.json`：camelCase。
- 存進磁碟或在 API 往返的紀錄欄位（`spots.jsonl`、`entries.jsonl`、POST 參數、API 回傳）：snake_case，例如 `created_at`、`edit_of`、`cat_label`、`marker_color`。
- 例外：資料 API、postMessage、`newspot`、`contribstatus` 已對外使用 `spotId`、`updatedAt`、`styleUrl`、`tileUrl`、`serverTime`、`codeValid`、`codesAvailable`，維持原樣。
- 只存在於前端記憶體、由紀錄算出來的欄位：JS 慣例 camelCase（`contentRev`、`contentVersions`、`addedAt`、`addedBy` 是 `effectiveSpots()` 算出的衍生值，不寫回磁碟）。
- 舊欄位 `catLabel`、`markerColor` 已改名為 `cat_label`、`marker_color`。程式不再讀舊欄位；`tools/migrate-record-fields.php` 負責把磁碟資料改過來（先乾跑、`--apply` 才寫檔、改前備份成 `<檔名>.pre-rename-<時間>`、可重複執行），`deploy.sh` 每次部署會自動跑一次。
- 還原舊的備份（ZIP 或 `.bak`）後，要再跑一次遷移腳本。

## 8. i18n

- 同一功能只用一個前綴，與元件前綴一致；投稿一律 `contrib_`。
- 管理頁與工具頁的鍵用該頁名稱當前綴（`tilecut_`、`region3d_`、`exiffix_`、`newproject_`、`layermigrate_`，已是現況）；現在仍與前台的鍵放在同一個檔案，沒有分檔。
- 不用否定詞開頭：空狀態用 `empty_<用途>`，沒有權限一類的錯誤用 `error_<用途>`（原 `no_*` 已改）。
- 全站共用的短動詞（`cancel`、`delete`）不加元件前綴。

## 9. 舊名稱與遷移批次

以下批次都已完成；`namingcheck` 的 `LEGACY_*` 清單已清空。

| 批次 | 內容 | 風險 | 驗證 |
|---|---|---|---|
| A | 本文件、`namingcheck`（已完成） | 無 | `node tools/namingcheck.js` |
| B | `tools/` 腳本改 kebab-case、`viewer.core.js`→`viewer-core.js`、i18n `contribution_`→`contrib_` | 低 | `checkall`、對應 `*check` |
| C | 全域名稱：`SouliongContribution`→`SLContribClient`、`PinInput`→`SLPinInput`（`SLContrib` 是投稿型別註冊表，保留） | 中 | contributionuicheck、embedcheck、flowcheck |
| D | CSS：`c-`→`contrib-card-`、`modal-`→`contrib-modal-`、`queue-`／`license-`／`author-`／`location-`→`contrib-`；`tr-`→`topright-`；`cr-`→`copyright-`；`sk-`→`skeleton-`；模式旗標改 `is-`（已完成） | 中 | layoutcheck、tapcheck、flowcheck 與各元件測試 |
| E | CSS：`sl-` 拆掉——聲音卡 `sound-`（狀態 `is-sound-*`／`has-sound*`）、音訊播放器 `audio-player-`／`audio-play-`、控制卡 `ctl-`、標記 `marker-`、身分選單 `identity-menu-`、確認對話框 `dialog-confirm-`；CSS 變數 `--sl-*` 改帶元件前綴（已完成） | 中高 | sheetcheck、motioncheck、iconcheck、layoutcheck、ctlheightcheck |
| F | 小元件前綴歸屬（`eb-`→`embed-`、`lbi-`→`lb-info-`、`hist-`／`edited-`／`byline-`／`del-`→`entry-…`、`pe-`→`photo-editor-`、`pt-`→`spot-editor-`、`foot-`→`ctl-foot-`、`loc-`→`location-`、`mapop-`→`map-control-`、`name-in`→`field-input`）；id 縮寫 `pCat`／`pSub`／`pTitle`→`panelCat`／`panelSub`／`panelTitle`、`ctlBody`→`controlsBody`、`trToggle`／`trItems`→`topRightToggle`／`topRightItems`、`idFields`／`idToggleBtn`→`identityFields`／`identityToggleBtn`（已完成） | 高 | 全套 |
| G | 紀錄欄位 `catLabel`→`cat_label`、`markerColor`→`marker_color`，附遷移腳本 `tools/migrate-record-fields.php`，`deploy.sh` 自動執行（已完成） | 最高 | checkall、全套、遷移腳本乾跑與套用 |

## 10. 例外

- MapLibre 的圖層與來源 id（`sl-base`、`sl-ov-*`、`sl-ln-*`）屬引擎內部 id，不是 CSS class，保留 `sl-` 前綴。
- 第三方樣式（`maplibregl-*`、`fa-*`）不受規範約束。

- 獨立示範頁與工具頁自己的區域 id（`tools/embed-demo.html`、`tools/pack-contrast-checker.html`、`api/manager.php` 的 `toAcct*`／`toPin*`、`api/newproject.php`、`api/exiffix.php`）不套用 id 縮寫規則。

- localStorage 既有鍵（`anonName`、`myName`、`theme`、`contrib_<專案>`、`uploadCode_<專案>`）維持原樣：它們存在使用者的瀏覽器裡，改名會讓使用者已儲存的投稿碼與暱稱失效。新增的鍵照第 2 節。
- 同樣維持原樣：`prefCcBy` 系列、`filterPerson_<專案>`、`souliong:layers:<專案>`、`souliong3d_<專案>`、`souliong.contentDraft.*`、`newSpotDraft:`。

## 11. 還沒涵蓋

- PHP 內部變數與 `pages/*.php` 模板的區域變數。
- JS 動態組合出來的 class 名稱（grep 抓不到）。
- chunghsingshashin 專案的命名（另一套）。

## 介面用語

- 中性、簡潔的書面語；不自創縮寫。
- 「建立」：產生獨立的物件，例如點位、專案、帳號、投稿者身分、邀請連結。
- 「新增」：在現有清單加一筆，例如投稿、文字、連結、分頁、投稿代碼、PIN。
- 必填欄位只標 `required`，標籤的星號由樣式帶出，不寫進文字。
