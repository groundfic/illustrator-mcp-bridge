# 更新紀錄

## 1.2.1（2026-11-15）

### 行為改變（請留意）
- **`create_artboards` 沒給 `unit` 時的預設單位改看目標文件的色彩模式：CMYK → mm、RGB → px**（舊版一律 mm）。
  附加到既有文件看該文件的 `documentColorSpace`；新建文件看這次的 `documentColorSpace`（沒給是 CMYK）。
  尺寸、`gutter`、`groupGap`、`bleed` 都跟著這個單位；`layout.unit` 有給時間距仍以它為準（1.1.0 的優先序不變）；
  有給 `unit` 時照給的。**印刷案在 RGB 文件裡工作時要明確給 `unit:"mm"`。**
- `create_artboards` 的 `bleed` 單位改跟著最外層 `unit`（舊版不論 `unit` 一律 mm）：`unit:"mm"` 或沒給 unit 的 CMYK 文件不受影響，
  `unit:"px"`／`"pt"` 時 `bleed` 也是 px／pt。
- **`check_document` 的出血檢查收窄：預設只報「貼齊裁切線（±0.1mm）卻沒延伸出去」**（`flushEdges`）。
  超出裁切線但不到 `bleed` 的（`shortBleed`）預設不報，給 `bleedStrict:true` 才報；貼邊的點狀文字一律不報。
  同一份做壞的測試文件：1.2.0 報 5 筆（物件貼齊 1、群組貼齊 1、出血不足 1、點狀文字 2）→ 1.2.1 預設 2 筆、`bleedStrict` 3 筆。

### 新增
- `create_artboards` 的回傳（`dryRun` 也是）開頭多了 `unitUsed`、`unitSource`（例 `"文件是 RGB（沒給 unit：RGB 用 px）"`）、`gapUnit`，
  有出血時加 `bleedUnit`，單項自己給了不同 `unit` 時加 `itemsWithOwnUnit`，讓 Claude 在執行前發現單位猜錯。
- `get_document_info`／`get_artboard_items`／`check_document` 的回傳單位不變（mm）。
- `check_document` 新參數 `bleedStrict`（預設 false）：true 時才報「超出裁切線但不到出血值」（`shortBleed`）。
- **`CreateExpandedArtboards.jsx` 可以無介面執行**（`run_script` 名稱 `create-expanded-artboards`，登錄改成 `headless:true`）。
  指令碼開頭讀 `$.global.EXPAND_AB_CONFIG`、讀完立刻清掉；有值就跳過對話框，欄位 `unit`（必填：px／mm／cm／in／pt／pica）、
  `distance`（四邊均等）或 `top`／`right`／`bottom`／`left`（個別設定）、`mode`、`useVisibleBounds`、`nameArtboards`。
  無介面時錯誤丟例外、完成訊息改回傳字串，不開任何視窗；沒有設定時從選單跑的對話框流程不變。檔案補上 UTF-8 BOM。
  作用在作用中文件的選取（沒選取回清楚的錯誤）。

### 測試
- 新增 `tests/create-units.js`：既有／新建 × CMYK／RGB × 有沒有給 unit，試算與實際建立都比對，實際建立後從 Illustrator 讀回尺寸。
- `unit.js` 加預設單位判斷（引擎的 `createUnit`）。
- `scripts.js` 加 create-expanded-artboards 實跑：mm 個別設定、px 均等、群組、中文名稱、沒選取、沒給 unit、少給邊、
  指令碼自己清掉設定、`$.evalFile` 讀檔（BOM）中文正確。
- `check.js`：做壞的文件加一個貼齊左上的點狀文字；出血預期改成預設 2 筆、`bleedStrict` 3 筆；`bleed:5` 的出血不足改成只在 `bleedStrict` 時報。

## 1.2.0（2026-11-15）

### 新增
- **`check_document`**：一鍵印前檢查（唯讀）。回 `{doc, elapsedMs, summary, report}`，每類 `level`／`count`／前 `limit` 筆。
  色彩（CMYK 裡的 RGB 填色／筆畫、RGB 文件、特別色用量、未使用特別色）、未轉外框文字（依工作區域計數，只列不判）、
  連結圖（遺失、低解析、RGB 點陣圖、非等比縮放、清單）、出血（貼齊裁切線／出血不足）、細線、疊印（白色疊印）、
  雜物（工作區域外、孤立錨點、空文字框、隱藏／鎖定／不列印圖層）。只有遺失連結、RGB 混入 CMYK、白色疊印、圖被拉變形是 error。
  參數 `only`、`limit`、`bleed`、`minPPI`、`minStroke`。不改文件（`state.unchanged`）；50000 個物件或 90 秒上限。
- **`list_scripts`／`run_script`**：登錄檔 `scripts/registry.json` 收使用者現成的 .jsx。
  無介面的（grid-guides、StampTexture、GlyphParts、print-prepress 的 ai_cover_finish／ai_cover_assemble）可直接跑，
  只有 ScriptUI 的（CardTable、CreateExpandedArtboards）拒絕並請使用者從選單執行。
  設定全域變數跑完一定還原；會改文件的先備份；同時只跑一支。`vars` 給「前面補 var 再跑」的專案指令碼。
- **命令列**：`scripts/run.sh <登錄名稱|檔案.jsx|check|list> [參數.json] [逾時秒]`、`scripts/check.sh`，輸出 JSON。

### 修正
- 外部 .jsx 的中文亂碼：`run_script` 不經 `$.evalFile`，讀進 node 再送，有沒有 BOM 都正確。
  實測 `$.evalFile` 對沒有 BOM 的檔是看開頭猜編碼，前段全是 ASCII 的檔中文會亂碼。
- 連結檔色彩空間依路徑快取，同一張圖置入多次只跑一次 `sips`。

### 行為改變（請留意）
- `get_document_info` 的連結項目多了 `distortion`（圖被非等比縮放或傾斜時才有）。

### 測試
- 新增 `tests/check.js`、`tests/scripts.js`；`unit.js` 加檢查分類、指令碼編碼與登錄；`mcp-tools.js` 加三個新工具。

## 1.1.0（2026-11-15）

### 新增
- **`take_snapshot`**：把工作區域匯出成圖片直接回傳給 Claude（MCP image）。可指定工作區域、長邊上限（預設 1200、最大 4000）、
  以 mm 裁切局部、jpg／png。不改文件狀態：作用中的工作區域切回原本那個、`saved` 前後一致、存檔路徑不變。
- **`get_artboard_items`**：列出工作區域上的物件（類型、名稱、圖層路徑、鎖定／隱藏、uuid），
  座標換成工作區域左上角原點、Y 向下、mm。支援 `intersect`／`contain`、展開群組一層、篩掉鎖定／隱藏、`limit`。
- **`get_document_info` 擴充**：存檔路徑（未存檔為 null）、是否有未存修改、尺規單位；
  圖層（含子圖層樹）、色票（類型與色值）、特別色、連結圖（遺失、嵌入、色彩空間、有效解析度）、
  使用到的字型、文字框數與未轉外框文字數。預設回摘要，`sections`／`limit` 取完整清單。
- **改動前自動備份**：`create_artboards`（附加到既有文件）、`rename_artboards`、`card_build`、`execute_jsx`
  執行前把磁碟上的檔案複製到 `~/Library/Application Support/illustrator-bridge/backup/`。
  10 分鐘去重、500MB 上限、啟動時清 30 天以上的舊備份。`execute_jsx` 可用 `backup:false` 關掉。
  備份的是上次存檔的狀態，未存檔的修改不在裡面。
- **對話框鎖死防護**：執行期間 `userInteractionLevel` 設為 `DONTDISPLAYALERTS`，結束（含例外）還原；
  `execute_jsx` 偵測 `alert(`／`confirm(`／`prompt(`／`new Window(`／檔案對話框，送出前拒絕（註解裡的不算）。

### 修正
- 工作區域名稱原樣保留全形括號等字元。實測 Illustrator 30.8 全部接受，只把換行／tab 換成空白、移除控制字元。
- 拿掉錯誤的「名稱上限 100 字」截斷（實測 130 字照收）。`rename_artboards` 遇到空名稱改為回報錯誤。
- `connection_status` 改用輕量查詢；回傳的 `path` 對從沒存過檔的文件改為 `null`（舊版回假路徑 `/未命名-1`）。

### 行為改變（請留意）
- `create_artboards` 的 `layout.gutter`／`layout.groupGap` 單位改為跟著 `layout.unit` ＞ 最外層 `unit` ＞ mm。
  `unit:"px"` 時間距也是 px（舊版一律 mm）。沒給間距時預設仍是 10mm／20mm；要維持舊行為設 `layout.unit:"mm"`。

### 測試
- 新增 `tests/unit.js`（不需要 Illustrator）與 `dialog-guard`、`backup`、`snapshot`、`docinfo`、`artboard-items`、
  `names-units`、`mcp-tools` 實測；`smoke.js` 跑完會關掉自己開的新文件。

## 1.0.0
- 初版：`connection_status`、`get_document_info`、`create_artboards`、`rename_artboards`、`card_scan`、`card_build`、`execute_jsx`。
