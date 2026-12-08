# illustrator-bridge：工具細節與內部行為

依據：`~/illustrator-bridge` 1.2.1 的 `src/`、`scripts/registry.json`、`tests/`（2026-11-15 讀取與實測，Illustrator 30.x；12-07 核對 `package.json` 與 `src/index.js` 的 `SERVER_VERSION` 都是 1.2.1）。以程式碼為準；數字是實測值。文中標「1.2.0」「1.1.0」的是該功能開始出現的版本。

## 架構

```
Claude Code ──stdio── src/index.js（MCP 殼）── src/runner.js（組暫存 jsx＋osascript）── Illustrator ── src/jsx/engine.jsx
                       src/check.js（印前檢查的連結分類、摘要）  src/scripts.js（指令碼登錄與執行）  scripts/cli.js（命令列）
```

- **刻意不走 UXP**：Illustrator UXP 的 artboard API 不完整；`tell application id "com.adobe.illustrator" → do javascript (POSIX file …)` 驅動 ExtendScript，DOM 功能全可用、零安裝。
- 註冊為 user scope MCP `illustrator-bridge`（見 README「安裝」）；以下路徑以 clone 在 `~/illustrator-bridge` 為例。
- 第一次用要開權限：系統設定 → 隱私權與安全性 → 自動化 → 終端機底下勾「Adobe Illustrator」；錯誤 -1743 就是這個（src/runner.js）。
- 改了 bridge、加了新工具之後要**重開對話**才叫得到新工具：MCP 殼在對話開始時載入；舊對話的殼仍可搭配新引擎跑既有工具（11-15 實測）。

## runner.js 做的事（改 bridge 時別拆掉）

- 暫存 jsx 開頭加 UTF-8 BOM；payload 以 `$.global.AI_PAYLOAD = …` 接在引擎前面，JSON 的非 ASCII 先轉 `\uXXXX`。所以 payload 裡的中文（含 run_script 送的整支指令碼）不會亂碼。
- 暫存檔在 `$TMPDIR/illustrator-bridge/`，跑完刪掉；`AI_BRIDGE_KEEP_TMP=1` 會留下來。多版本並存用 `AI_BRIDGE_APP_ID` 指定 bundle id。
- 送出前 `pgrep -x "Adobe Illustrator"`，沒開就直接報錯，不會自動啟動。
- `runWithBackup`：改動類動作先多一次 `docState` 來回（約 0.2 秒）問作用中文件存在哪，備份磁碟上的檔再執行（見「自動備份」）。
- 逾時：connection_status 30 秒、get_document_info 180、get_artboard_items 120、take_snapshot 30＋120、check_document 180、create_artboards 180、rename_artboards 60、card_scan 90、card_build 300、execute_jsx 預設 120（5～600）、run_script 照登錄（60～600，命令列最長 7200）。逾時訊息會提醒「指令有可能其實已經完成」，**不要重送**。
- `execute_jsx` 送出前 `src/guard.js` 去掉註解後偵測 `alert`／`confirm`／`prompt(`、`new Window(`、`openDialog`／`saveDialog`／`selectDialog` 等，命中就擋（字串裡的也擋）。

## engine.jsx 做的事

- 整支包在一個 IIFE，依 `P.action` 分派：`info`、`docState`、`artboardSize`、`snapshot`、`artboardItems`、`check`、`script`、`create`、`rename`、`cardScan`、`cardBuild`、`raw`。
- 執行期間 `app.userInteractionLevel` 設成 `DONTDISPLAYALERTS`，結束（含例外）還原；指令碼自己改了也會被改回（1.1.0）。擋不住 `app.executeMenuCommand()` 開的選單對話框（例如文件設定）。
- `raw`（execute_jsx）＝ `String(eval(P.code))`，在**引擎 IIFE 的函式範圍**裡 eval：
  - 程式碼的 `var`／`function` 會落在引擎範圍。宣告 `J`（回傳序列化）、`escStr` 會讓最後的 `return J(result)` 壞掉 → 報錯，但動作已經做完。**整段包 IIFE 就不會撞**。
  - 最後一個運算式被 `String()`；要回結構化資料自己組字串。錯誤回 `{ ok:false, error, line }`。
- `script`（run_script）：在**獨立的函式** `evalUserScript` 裡先 eval `prelude`（vars、print-prepress 的 PARAMS／CONFIG／lib.jsx）再 eval 原始碼，所以指令碼頂層的 `var`／`function`（例如 `J`、`i`）不會蓋到引擎、也不會殘留在 `$.global`（實測）。指令碼看得到引擎的名字（`MM2PT` 等），但宣告同名的不影響引擎。
- 回傳的 JSON 由引擎自己的 `J()` 序列化，非 ASCII 一律 `\uXXXX`。
- **ExtendScript 是 ES3**：`short`、`int`、`char`、`float`、`final`、`native`、`boolean`、`class` 等是保留字，拿來當變數名整支引擎會語法錯誤（1.2.0 開發時踩過）。

## 自動備份（1.1.0）

- 誰會備份：`create_artboards`（附加到既有文件時；`dryRun`、`target:"new_document"` 不備份）、`rename_artboards`、`card_build`（非 dryRun）、`execute_jsx`（預設，`backup:false` 關掉）、`run_script`（登錄為會改文件的預設備份，`backup` 可覆寫；沒登錄的檔預設備份）。
- 備份的是作用中文件**磁碟上的檔**（上次存檔的狀態），複製到 `~/Library/Application Support/illustrator-bridge/backup/<本地時間>-<原檔名>`（例 `2026-11-15T14-03-22-客戶檔.ai`），回傳 `backup` 是路徑、`backupInfo` 說明。不用 `saveAs`，所以文件的存檔路徑不變。
- 改動前已有未存修改時回 warning：那些修改不在備份裡。沒存過檔的新文件不備份（`skipped:"unsaved"`）；超過 500MB 略過並回 warning；同一檔 10 分鐘內（或檔案沒變）沿用上一份；啟動時清掉 30 天以上的舊備份。位置可用 `AI_BRIDGE_BACKUP_DIR` 改。

## 各工具行為

### connection_status
輕量查詢：作用中文件的 `name`、`path`（從沒存過檔是 `null`）、`colorSpace`、`saved`、工作區域清單（超過 40 個截斷）。**不列其他開著的文件**。

### get_document_info（1.1.0 擴充）
- 固定回 `name`、`fullName`／`path`（沒存過是 `null`）、`saved`／`hasUnsavedChanges`、`colorSpace`、`rulerUnits`、`artboardCount`、`activeArtboard`。
- 預設**摘要**：`layers`（數量、最上層，含鎖定／隱藏與物件數）、`swatches`（類型：印刷色／特別色／整體印刷色／漸層／圖樣＋色值）、`spots`、`links`、`text`、`fonts`，每類數量＋前 5 筆。給 `sections`（`artboards layers swatches spots links fonts text`）與 `limit`（預設 200）取完整清單；沒列到的類只回數量、`fonts` 不掃描。
- 連結圖：`effectivePPI` 由置入縮放算出（`boundingBox` 是像素、`matrix` 是縮放）；連結檔色彩空間用 `sips` 讀（依路徑快取，最多 60 個檔）；遺失連結 DOM 讀不到路徑，從 XMP 連結清單比對出 `missingPaths`（只含上次存檔時就有的連結）。1.2.0 起有變形的圖多 `distortion`（`aspect`＝橫÷縱縮放、`skewDeg`）。
- 字型只從文件的文字讀，**絕不碰 `app.textFonts`**；`textRanges` 是逐字的，設探測預算，字多的框改抽樣，`fonts.scan.complete` 會標。
- 實測：1500 個文字框摘要約 0.7 秒；`sections:["fonts"]` 約 2.5 秒；`sections:["artboards"]` 約 0.26 秒。

### get_artboard_items（1.1.0）
- 幾何比對 `artboardRect` 與物件 bounds；輸出**工作區域左上角原點、Y 向下、mm** 的 `x,y,w,h`，可直接當 `take_snapshot` 的 `crop`。
- `mode:"intersect"`（預設，重疊才算，只貼齊邊緣不算）／`"contain"`；`partial:true`＝超出工作區域。剪裁群組用遮色片範圍。
- 只列最上層（順序：圖層由上到下、子圖層接在母圖層後）；`expandGroups:true` 展開一層。`includeLocked`／`includeHidden` 預設 true 並標示（含所在圖層狀態）。
- 每筆附 `uuid`，之後 `app.activeDocument.getPageItemFromUuid(uuid)` 抓同一個物件。最多掃 20000 個；3000 個物件約 0.3 秒、200 筆回傳約 28KB。

### take_snapshot（1.1.0）
- `artboardIndex`（預設作用中）、`maxSize`（預設 1200、最大 4000）、`crop`（mm）、`format`（`jpg` 預設／`png`）。裁切時以裁切範圍長邊＝`maxSize` 放大匯出（倍率上限 776%、整張匯出長邊上限 8000px），再用 `sips` 裁；暫存檔讀成 base64 後刪掉。
- 不改文件：`exportFile` 只認作用中工作區域，切過去後切回；`exportFile` 會把文件標成已修改，匯出前若已存檔就把 `saved` 設回 true。只匯出看得到的（隱藏圖層不出現）。
- 實測簡單 A4：jpg 1200px 約 0.45 秒、23KB；2400px 約 0.6 秒、70KB。長邊可能比 `maxSize` 少 1px（對齊像素格）。

### check_document（1.2.0，唯讀）
- 回 `{ok, doc, elapsedMs, engineMs, params, summary, report, scan, state}`。`report` 依嚴重度排序，每類 `label`、`level`、`count`、前 `limit`（預設 10、最多 200）筆；項目欄位沿用 get_artboard_items（type／name／layer／uuid／x,y,w,h mm／partial）＋`artboard` 名稱。`summary` 有 `errors`／`warnings`／`infos`（筆數）、`byKind`、一句話 `verdict`。
- **error（明確問題）**：`missingLinks`（附從 XMP 找回的 `paths`）、`rgbImages`（CMYK 文件裡的 RGB／Indexed 點陣圖，連結檔用 sips 讀）、`rgbObjects`（CMYK 文件裡的 RGB 填色／筆畫、以 RGB 定義的整體印刷色、漸層裡的 RGB）、`whiteOverprint`、`distorted`（兩軸縮放差 >0.5% 或傾斜 >0.5°）。
- **warn**：`lowRes`（< `minPPI`，預設 300）、`bleed`、`thinStroke`（< `minStroke`，預設 0.25pt；含文字筆畫）、`strayPoints`、`emptyText`（內容只有空白）、`rgbDocument`。
- **info**：`overprint`（白色以外的疊印；特別色疊印在這）、`spots`（特別色與 `uses`＝填色／筆畫／漸層色標用到的物件數）、`unusedSpots`、`liveText`（未轉外框文字，`byArtboard` 計數；只列不判）、`linkList`、`offArtboard`（最上層物件不碰任何工作區域）、`hiddenLocked`（隱藏／鎖定／不列印圖層的物件數與圖層清單，另計自己被隱藏／鎖定的物件）。
- **出血**：只看最上層物件（群組整體；剪裁群組看遮色片；含筆畫寬度的 visibleBounds）。對每個相交的工作區域四邊：外緣離裁切線 ±0.1mm 內＝`flushEdges`（貼齊沒出血）。**1.2.1 起預設只報這一種**：超出但不到 `bleed`（預設 3mm）的 `shortBleed` 要 `bleedStrict:true` 才報；貼邊的點狀文字（`TextType.POINTTEXT`）一律不報。離邊緣更遠的不管；`bleed:0` 不查；圖層「出血參考」不查。`report.bleed.note` 會寫明目前的模式。
- **白色**：C0M0Y0K0、灰階 0、RGB 白、色值×濃度是白的整體印刷色；特別色（白墨、MATTE）不算白。
- 隱藏、不列印的物件不查色彩、筆畫、疊印、出血、解析度、變形；遺失連結照報；特別色用量含隱藏物件。
- 不檢查：符號、外掛物件（即時效果）、網格、圖表的內部（`summary.notCheckedTypes`）；文字只讀整框字元屬性（一框混色時是 Illustrator 回的那一種）；筆刷、圖樣、效果、置入檔裡的特別色不算用量。
- Illustrator 會把 CMYK 文件裡指定的 RGB 填色、RGB 定義的特別色／整體色、嵌入的 RGB 圖自動轉 CMYK（實測），所以 `rgbObjects` 很少出現，實務上 RGB 來自連結圖。
- 不改文件：不碰選取、不切工作區域；`state` 回檢查前後的 `saved` 與 `unchanged`（存檔狀態、作用中工作區域、選取數都沒變）。
- 上限：走訪 50000 個物件或 90 秒，超過 `summary.truncated`；連結事實最多 2000 筆。實測 28 個物件 0.2 秒；3000 個物件 0.4 秒（引擎內 0.2 秒）、回傳 6KB。

### create_artboards
- 排列：由左上往右，滿一列往下；同尺寸成一組，換尺寸另起一區（`groupBySize` 預設開）；任一項給了 `group` 就改成「同組一列」，一組超過 6 件才換行。欄數 `layout.cols`，不給就近正方形、上限 8 欄。
- **單位（1.2.1）**：有給 `unit` 照給的；沒給看目標文件色彩模式：**CMYK→mm、RGB→px**。附加看作用中文件的 `documentColorSpace`；新建（沒有文件或 `target:"new_document"`）看這次的 `documentColorSpace`（沒給＝CMYK）。尺寸、`gutter`、`groupGap`、`bleed` 都跟著；`layout.unit` 有給時間距仍以它為準；`items[].unit` 只管該項尺寸（回 `itemsWithOwnUnit`）。回傳（含 `dryRun`）開頭是 `unitUsed`、`unitSource`（例 `"文件是 RGB（沒給 unit：RGB 用 px）"`）、`gapUnit`，有出血時加 `bleedUnit`。**印刷案在 RGB 文件裡工作時明確給 `unit:"mm"`**。讀取類工具（get_document_info、get_artboard_items、check_document）回傳仍是 mm。
- 間距：`gutter` 沒給 10mm、`groupGap` 沒給 20mm（不論單位）。有給數值時單位 `layout.unit`＞`unit`＞上面的預設單位（1.1.0 起；舊版一律 mm）；要固定 mm 設 `layout.unit:"mm"`。
- 接在哪：有文件就接在現有工作區域最下緣再往下 `groupGap`；沒文件就新建（預設 CMYK，新文件自帶的第一塊拿來當第一個）。`target:"new_document"` 一定另開。
- 命名：`count > 1` 預設 `{name}-{nn}`；重名加 ` (2)`、` (3)`。**名稱原樣保留**（1.1.0）：全形括號、全形空白、`/ : \ * ? " < > |`、emoji 都照收，只有換行／tab 換成空白、控制字元移除。08-24「全形括號被改成半形連字號」已修正；130 字照收，沒有 100 字上限。
- `bleed`：只是在鎖定圖層「出血參考」畫洋紅 0.25pt 參考框，**不是文件的出血設定**。單位跟著最外層 `unit`（沒給＝預設單位；1.2.0 以前一律 mm）。
- 檢查：單邊 > 16383pt 或 < 1pt 的項目跳過並列在 warnings；總數超過 1000 整批擋下。**不檢查畫布範圍**（大量大尺寸會丟 CoOA，見 pitfalls.md）。
- 建完 `setActiveArtboardIndex(0)` 並 `fitall`，使用者的視圖會跟著變。附加到既有文件時先備份。

### rename_artboards
依索引（0 起算）改名，名稱原樣保留；空名稱拒絕（Illustrator 會改回預設名）。先用 get_document_info 拿索引。先備份。

### card_scan／card_build
- 來源：`selection`（預設）或 `artboard`。artboard 模式會**改作用中工作區域、清掉選取、執行 `selectallinartboard`**，等於動到使用者的狀態。
- 欄名：圖層面板的名字 ＞ 目前文字（前 20 字）＞ `text_01`；同名加 `_2`。順序照版面由上而下、由左至右（8pt 內視為同一列），靠走訪順序對回複本。
- card_build 逐一 duplicate 來源物件並平移，每列一個新工作區域，接在現有工作區域下方；只換文字。一框混了多種字級／字體時換字後統一成第一個字的格式。鎖定或隱藏的來源直接擋下。最多 500 列。文字撐出卡片範圍列在 warnings。
- 使用者最後選的是獨立的 `CardTable.jsx`，這兩個工具留著沒刪（~/illustrator-scripts/HANDOFF.md）。

### list_scripts／run_script（1.2.0）
- 登錄檔 `scripts/registry.json`：路徑（`~` 開頭，執行時展開）、`menuCopy`（使用者從選單跑的那份）、用途、`headless`＋`headlessEvidence`（原始碼行號）、`configGlobal`、`defaults`、`params`、作用對象、`modifiesDocument`、`failPattern`、逾時、驗證狀態。`list_scripts` 另回檔案在不在、選單副本跟原始版內容是否一致（`menuCopy.sameAsMain`）。
- 執行：給 `name` 或 `path`（絕對路徑；指到登錄項目的原始版或選單副本也算登錄過）。
  - `headless:false`（card-table）一律拒絕，沒送進 Illustrator，回 `hint`（選單路徑與替代工具）。create-expanded-artboards 1.2.1 起可無介面（`EXPAND_AB_CONFIG`）。
  - 沒登錄的檔：原始碼有對話框呼叫或 `#targetengine` 就拒絕；確定有無介面模式時帶 `configGlobal`＋`assumeHeadless:true`。`#include`／`#includepath` 一律不支援。
  - 參數：`params`（與 `defaults` 合併）放進 `$.global[configGlobal]`，**結束（含例外）還原成原值**，`configCleared` 回報。`vars`：在同一個函式範圍先宣告的變數，給「前面補 `var OUT, DOC` 再跑」的專案 `_tools`。
  - print-prepress 類（`runner:"print-prepress"`）：照 `run_adobe.sh` 組 `PARAMS`＋`CONFIG`（`config.json`，可用 `prepressConfig` 指定）＋`RESULT_PATH`＋`lib.jsx`，整支包 try／`fail()`；結果讀它寫出的 JSON 檔。`config.json` 不存在時回錯誤並指向 `setup_server.py`。
  - 指令碼回傳字串符合 `failPattern`（例 `^error:`）、或指令碼丟例外 → `ok:false`。
- 編碼：node 讀檔（UTF-8 有／無 BOM、UTF-16 有 BOM；不是 UTF-8 就報錯）→ payload → 引擎 eval。不經 `$.evalFile`。`#target` 行改成註解（行號不變）；用到 `$.fileName` 會警告（它指向暫存檔）。
- 會改文件的先備份；同一個行程同時只跑一支（第二支直接回錯誤）。逾時照登錄、最長 600 秒（命令列 7200）。
- 實測（暫存文件）：grid-guides 0.36 秒、stamp-texture 0.5 秒、glyph-parts（「口H」）0.43 秒、ai-cover-finish 0.96 秒。

### execute_jsx
跑任意 ExtendScript，寫法見 SKILL.md「execute_jsx 的寫法」。預設先備份，純讀取給 `backup:false`。對話框呼叫送出前就擋，但 `$.evalFile` 載入的檔不會被檢查 → 外部 .jsx 改用 run_script。

## 命令列（不經 MCP）

`bash scripts/run.sh <登錄名稱|檔案.jsx|check|list> [參數.json] [逾時秒]`、`bash scripts/check.sh [參數.json]`。走跟 MCP 相同的 `src/scripts.js`／`src/check.js`，輸出 JSON，`ok:false` 時 exit 1。參數檔可放 `"_run": { configGlobal, vars, assumeHeadless, backup, prepressConfig }`。作用對象一樣是作用中文件。

## 測試（不碰使用者的檔）

`~/illustrator-bridge/tests/`：`unit.js`（不需要 Illustrator）、`smoke.js`、`dialog-guard.js`、`backup.js`、`snapshot.js`、`docinfo.js`、`artboard-items.js`、`names-units.js`、`check.js`、`scripts.js`、`mcp-tools.js`、`card.js`、`cardtable.js`、`cardtable-fields.js`、`mcp-handshake.js`。共用 `tests/_testdoc.js`：自己 `app.documents.add()` 的暫存文件以 `artboards[0].name === TAG` 辨識，動手前 `assertActive`，跑完 `close(DONOTSAVECHANGES)` 並切回原本的作用中文件。需要已存檔文件的測試存到 `AI_TEST_DIR`。

## 工作區域知識（通用 skill 沒有的部分）

- 工作區域只是矩形座標範圍，不擁有物件；取板上物件用 get_artboard_items，或 `selectObjectsOnActiveArtboard()`／自己比 bounds。
- `artboardRect` = `[left, top, right, bottom]`，單位 pt，Y 軸向上，`top > bottom`。
- 畫布約 227 英寸見方，中心約在第一塊工作區域中心、±8191pt；超出會 CoOA 或閃退。
- 一份文件最多 1000 個工作區域、單邊 1～16383pt（src/jsx/engine.jsx）；名稱 130 字實測照收。
- `doc.pageItems`、`doc.pathItems` 是**攤平的**（含群組與複合路徑裡的子物件）；`layer.pageItems` 只有該圖層的最上層物件（不含子圖層）（1.2.0 開發時實測）。
- 「把工作區域當單位」的命名慣例：`NN-子項[-說明]`，同子項多張加 `-1`、`-2` 或「複本」，匯出指令碼照名稱歸頁。
