---
name: illustrator
description: 操作 Adobe Illustrator 前呼叫：改 .ai 工作檔、工作區域、刀模、封面、名片、黑稿與特別色完稿、寫或跑 .jsx 指令碼（illustrator-bridge、execute_jsx）、影像描圖、輸出 JPG／PNG、長圖切片、多張版面建置。含本機踩坑、工作守則、現成指令碼與範本、印刷判斷。
---

# Illustrator 工作手冊（本地知識）

> 這份只寫本機踩過的坑與使用者的規矩，Illustrator 工作以這份為準。**ExtendScript API 細節（物件模型、單位、色彩、文字、匯出選項）查 `adobe-illustrator-scripting` skill**，但它有三個缺口要回來查這份：沒有中文編碼與 UTF-8 BOM、工作區域只有 `artboards.add()` 十幾行（批次建立、命名、排列看 `create_artboards`）、沒有 `selectObjectsOnActiveArtboard` 與「把工作區域當單位」的做法（`references/bridge.md` 末節）；它的範例 jsx 含 alert，不能直接丟進 execute_jsx。交印流程（封面完稿、轉外框、出 PDF、驗收）走另一套 print-prepress 工具（沒有隨這個 repo 附上）。括號內是出處（檔案＋日期，年份都是 2026）。

## 快速上手（照順序）

1. `connection_status`：確認 Illustrator 有開、通道通。bridge 不會自動開 Illustrator（src/runner.js）。
2. **確認目標文件**：`get_document_info` 只回「作用中文件」，要看回傳的 `path`（fullName），不能只看 `name`：兩個案子都有 `設計.ai`，曾差點改錯檔。開了好幾份時，用 execute_jsx 列出每份 `app.documents[i].fullName.fsName` 再挑。
3. **指令碼裡用名稱或路徑抓文件，不要靠 `activeDocument`**：使用者會在途中切檔、關檔，另一個對話也可能同時在操作 Illustrator。抓到後 `activate()`，再讀回作用中文件確認。
4. **動手前先讀當下狀態**：使用者常邊講邊手改；他若停在隔離或分離模式，`doc.layers` 只看得到分離的圖層、其他物件改不了 → 請他按 Esc。
5. 改完**不要代存檔**，除非使用者要求；要存之前先確認他有沒有沒存的手改。

## 工具總覽（src/index.js，1.2.1）

| 工具 | 何時用 | 成本／限制 |
|---|---|---|
| `connection_status` | 一開始、出錯時：程式、通道、作用中文件 | 輕量；不列其他開著的文件 |
| `get_document_info` | 看作用中文件：`fullName`、`saved`、色彩模式、工作區域；圖層／色票／特別色／連結／字型／文字預設是摘要，`sections` 取完整清單 | 摘要 1 秒內；`sections:["fonts"]` 大檔數秒；只要工作區域給 `sections:["artboards"]` |
| `get_artboard_items` | 改某塊板子前找目標：類型、名稱、圖層、鎖定／隱藏、mm 座標、`uuid` | 3000 物件約 0.3 秒；只列最上層（`expandGroups` 展開一層） |
| `take_snapshot` | 改完目視確認；`crop`（mm）放大局部 | A4 約 0.5 秒；看版面 `maxSize` 1200 就夠 |
| `check_document` | 交印前、收到別人的檔、改完一輪：一鍵問題清單 | 唯讀；3000 物件約 0.4 秒；error 只給明確問題；出血預設只報貼齊裁切線沒延伸出去的（`bleedStrict:true` 才報出血不足，1.2.1） |
| `create_artboards` | 批次建命名好的工作區域，先 `dryRun` | 預設**附加進作用中文件**；**沒給 `unit` 時 CMYK→mm、RGB→px**（1.2.1，看回傳 `unitUsed`／`unitSource`）；不檢查畫布範圍 |
| `rename_artboards` | 依索引（0 起算）改名 | 先讀索引；空名稱會被拒絕 |
| `card_scan`／`card_build` | 卡片→CSV→批次複製 | 只認作用中文件；使用者最後選了獨立的 CardTable.jsx |
| `list_scripts`／`run_script` | 跑現成 .jsx（grid-guides、StampTexture、GlyphParts、封面完稿） | 有介面的一律拒絕；作用在作用中文件的選取或工作區域 |
| `execute_jsx` | 逃生門：上面都做不到才用 | 見下一節 |

- **改動前自動備份**（1.1.0）：`create_artboards`（附加時）、`rename_artboards`、`card_build`、`execute_jsx`、`run_script`（會改文件的）執行前，把作用中文件**磁碟上的檔**複製到 `~/Library/Application Support/illustrator-bridge/backup/`，回傳 `backup` 是路徑。只有上次存檔的內容，未存的手改救不回；沒存過檔的新文件不備份；10 分鐘內同一檔只備份一次。純讀的 `execute_jsx` 給 `backup:false`。
- **對話框防護**（1.1.0）：執行期間 `userInteractionLevel` 關掉 Illustrator 自己的警告、結束還原；`execute_jsx` 含 `alert(` 等送出前就擋。

工具細節、引擎內部行為、各工具實測數字：`references/bridge.md`。

## execute_jsx 的寫法

- **整段包成 IIFE、最後 return 字串**：`(function(){ …; return "…"; })()`。程式碼在引擎函式裡 `eval`，最後一個運算式被 `String()`，物件會變 `[object Object]`；沒有 JSON，自己組字串（src/jsx/engine.jsx）。
- **不包 IIFE 會撞名**：宣告 `J` 會蓋掉引擎的回傳函式 → 報錯，但動作其實已經做完，**別重跑**。eval 外部指令碼時外層迴圈用 `i`／`j`，曾跟指令碼裡的迴圈撞名，形成無窮迴圈把 Illustrator 卡死。
- **對話框會鎖死整條通道**：`alert`／`confirm`／`prompt`、ScriptUI 視窗、檔案選擇對話框，送出前就會被擋（1.1.0）。但 **在 execute_jsx 裡 `$.evalFile` 載入的外部檔不會被檢查**，裡面有 alert 照樣卡死 → 外部指令碼改用 `run_script`（會查有沒有介面、參數放進 `$.global.XXX_CONFIG` 並在結束後還原）。通用 skill 的範例 jsx 含 alert，不能直接丟進來。
- **逾時不等於失敗**：預設 120 秒，最長 600。逾時只是 osascript 不等了，Illustrator 還在跑（AppleEvent -1712）→ 先讀狀態或等輸出檔出現，**不要重送**。重運算直接設 `timeoutSeconds: 600`。
- **中文**：code 參數裡直接寫中文沒問題（runner 已轉 `\uXXXX`、暫存檔帶 BOM）。外部 .jsx 走 `run_script` 就不會亂碼（見對照表第 1 列）。

## 常見錯誤對照表（高頻；完整版 `references/pitfalls.md`）

| 症狀 | 原因 | 解法 |
|---|---|---|
| 外部 .jsx 的中文（圖層名、字串）變亂碼 | 檔案沒有 UTF-8 BOM：`$.evalFile` 看開頭猜編碼，前段全是 ASCII 就不當 UTF-8 讀（11-15 實測；開頭就有中文反而猜對，所以時好時壞） | 用 `run_script`（讀進 node 再送，不經 `$.evalFile`）；自己 eval 時補 BOM（`head -c3 檔案 \| xxd` 要是 `efbbbf`）或 `File.encoding="UTF-8"` 讀進來再 eval |
| 特別色名稱變亂碼 | `spots.add()` 後同一段設中文名；中文特別色名輸出 PDF 也會亂碼 | 特別色一律取英文名（`MATTE`、`PANTONE 2270 C`）。真要改名就另跑一次，先把 spots 抓成陣列（改名後清單會重排），讀回用 `escape(name)` 比對 |
| 呼叫卡住不回 | 有對話框擋著（指令碼開的或 Illustrator 自己的） | 請使用者切過去按掉，別再送；存檔那步卡住時檔案常常其實已經寫出（README.md） |
| 拿不到「某工作區域上的物件」 | 工作區域不是容器，物件全掛在圖層下 | 用 `get_artboard_items`（mm 座標＋uuid）；自己寫時拿 `artboardRect` 跟 `geometricBounds` 比，**Y 軸向上，`top > bottom`** |
| `CoOA` 或 Illustrator 閃退 | 工作區域排到畫布外（畫布約 227 英寸見方、中心約 ±8191pt） | 自己算座標、先檢查範圍（一次建 70 個 1920px 就超出過） |
| Illustrator 凍住十幾分鐘 | 上萬元素的一維陣列（讀寫是線性搜尋）；或逐一讀幾萬個物件 | 用陣列的陣列；先放時間上限；讀大量物件改抽樣＋`imageCapture` |
| 跨文件複製卡死／位置偏掉／`MRAP` | 直接 duplicate 進別份文件的群組會卡死；跨文件 duplicate、貼進新文件都會位移；新文件變成作用中後再對來源用 `getPageItemFromUuid` 會 MRAP | 先 duplicate 到圖層再 move 進群組；複製後量 `visibleBounds` 再 `translate`；先把來源設為作用中、抓好參照再複製 |
| 影像描圖後 QR、Logo 鏤空被填實 | 影像描圖會吃掉小的內部鏤空 | QR 用自寫的描輪廓腳本重建成複合路徑，或改用向量來源；描完看渲染畫面 |
| 目標圖層沒鎖，`pathItems.rectangle` 仍報 `Target layer cannot be modified` | 作用中圖層（`activeLayer`）是鎖定的那層，新物件會先經過它 | 先 `doc.activeLayer = 目標圖層` 再建立，做完切回原本那層 |
| `MRAP`／`TNAC`／`Target layer cannot be modified` | 物件狀態異常、圖層鎖定或隱藏、隔離模式 | 立刻停手，請使用者處理；Live Pathfinder 之後要 `app.redraw()` 才讀得到選取（stroke-split/HANDOFF.md 09-27） |
| `exportFile` 匯出的是別份文件 | 對非作用中文件 exportFile，輸出的是作用中文件 | 改用 `exportForScreens`（不切換使用者的文件），或複製到暫存文件再匯出 |
| RGB 素材跑進 CMYK 印刷檔 | `create_artboards` 預設附加到作用中文件 | `target:"new_document"`＋`documentColorSpace:"RGB"` |
| 名片 90×54 建成 90×54px | 1.2.1 起 `create_artboards` 沒給 `unit` 時看目標文件：RGB 文件預設 px（CMYK 才是 mm），間距、出血一起變 | 印刷尺寸一律明確給 `unit:"mm"`；送出前看 `dryRun` 回的 `unitUsed`／`unitSource`（CHANGELOG 1.2.1） |
| `doc.saved` 跟實際不符 | 對非作用中文件不可信 | 看檔案修改時間 |
| （舊坑，**1.1.0 已修正**）工作區域名的全形括號被改掉、`unit:"px"` 時間距仍吃 mm | 1.1.0 起名稱原樣保留；`gutter`／`groupGap` 跟著 `layout.unit`＞`unit`＞mm | 不必再繞路；要舊的 mm 間距設 `layout.unit:"mm"`（CHANGELOG 1.1.0） |
| 指令碼找不到 Illustrator | 程式名稱沒有年份（「Adobe Illustrator」），年份只在資料夾名 | 用 bundle id `com.adobe.illustrator` 或不帶年份的名稱 |

## 核心規則

- **實驗與測試一律另開新文件**，跑完 `close(SaveOptions.DONOTSAVECHANGES)`，切回使用者原本的文件，全部包在同一次呼叫。
- **不在使用者開著的檔建除錯物件**：他按復原會一起撤掉。測試字重新打字＋`createOutline()`，不要跨檔複製舊物件（複本狀態異常，硬操作會當機）。
- **沒實測過的重運算**：先跑最小案例，指令碼裡放時間上限（`new Date().getTime()` 超過就 throw），Node 假 DOM 測不出速度問題。
- **只要看畫面就不要逐一讀物件**：用 `take_snapshot`，或指令碼裡 `imageCapture`（解析度 ≥72）／`exportForScreens`；要向量又不想動 Illustrator，等使用者存檔後用 PyMuPDF 讀 .ai 的 PDF 頁。
- **黑、加工版、外框字要看渲染結果**：K100 不代表印出來黑，外框字搜尋不到 → 輸出 PNG 讀像素或看畫面。
- **使用者手改過的部分，不再跑會「清掉重畫」的建置指令碼**：它不知道有手改，會整塊蓋掉；那塊改以 .ai 為準，只往下游輸出。

## 工作守則（使用者明確要求）

1. **改 .ai 工作檔一律原位更新**，不要每輪另存 v2、v3：版本一多他得一直換檔。寫成「依名稱找舊物件→原位替換、找不到就新增」的增量指令碼，只動這次要改的物件。他要單一工作檔，不是不要備份：改前把要換掉的物件留在隱藏圖層（例「舊標籤（改版前）」），或備份到案件的 `舊版備份/`。
2. **做好的 .jsx 複製一份到 `~/Documents/Illustrator-Scripts/`，之後兩邊同步**：他從「檔案 → 指令碼 → 其他指令碼」開那份執行，那份變舊就等於沒改。別放桌面根目錄。交付時在回報講明。
3. **不要用指令碼搶滑鼠鍵盤**：他在同一台 Mac 上工作，點擊、按鍵、切視窗會打斷他。要操作 GUI 才能驗的（ScriptUI 版面、拖滑桿手感），請他自己操作，我在背景讀結果。
4. **需求明確就整批做完再回報**：一步一問來回成本高。只有不可逆的破壞性操作、設計方向還沒定，才先問。建新文件不破壞任何東西，可直接跑；附加進他的工作檔前才先 `dryRun`。
5. **刪檔前先列清單，等他明確同意**；不要自己刪（~/.claude/CLAUDE.md、print-prepress SKILL.md）。
6. **同一份 .ai 同時只能一個人下指令**：bridge 一次跑一支、作用中文件會互搶。用多個子代理分工時，平行的是寫各張圖的版面程式、核對文案、找檔；執行與截圖排隊，或由主對話統一跑與驗收。

## 現成指令碼（`list_scripts` 看現況、`run_script` 執行；細節 `references/scripts.md`）

| `run_script` 名稱 | 指令碼 | 無介面 |
|---|---|---|
| `grid-guides` | `~/illustrator-scripts/grid-guides.jsx`：網格參考線（作用中工作區域） | ✅ `GRID_CONFIG` |
| `stamp-texture` | `~/illustrator-scripts/StampTexture.jsx`：蓋印／拓印質感（選取） | ✅ `STAMP_CONFIG` |
| `glyph-parts` | `~/illustrator-scripts/stroke-split/GlyphParts.jsx`：外框字拆部件（選取） | ✅ `GLYPH_PARTS_CONFIG` |
| `ai-cover-finish` | `print-prepress/scripts/ai_cover_finish.jsx`：封面複本嵌入、轉外框、出 PDF | ✅ 要 print-prepress 的 config.json |
| `card-table` | `~/illustrator-scripts/CardTable.jsx`：卡片→CSV→批次生成 | ❌ 請使用者從選單跑 |
| `create-expanded-artboards` | `~/Documents/Illustrator-Scripts/CreateExpandedArtboards.jsx`：每個選取物件建四邊外擴的工作區域（選取） | ✅ `EXPAND_AB_CONFIG`（1.2.1；`unit` 必填） |
| `ai-cover-assemble` | `print-prepress/scripts/ai_cover_assemble.jsx`：單一書籍案的特例封面拼版，不是通用流程 | ✅ 同上 |
| （沒登錄，給 `path`） | 專案 `_tools/*.jsx` | 「前面補 `var OUT, DOC`」改給 `vars` |

可照抄的範本（多張版面建置、長圖切片、原位更新、Logo 交付包、PSD 轉灰階 TIFF、K 版顆粒）：`references/patterns.md`。

## 參考資料

- `references/pitfalls.md`：完整錯誤對照表（含 ScriptUI、匯出讀取、閃退）
- `references/bridge.md`：MCP 工具細節（含 check_document 每類的判定、run_script 的防護）、引擎內部行為、工作區域座標
- `references/scripts.md`：每支指令碼的位置、呼叫方式、驗證狀態、測試方法、寫新 jsx 的規矩
- `references/print.md`：特別色、白墨、黑、出血、轉外框時機、刀模與完稿、不印圖層（交印流程本身見另一套 print-prepress 工具，沒有隨這個 repo 附上）
- `references/patterns.md`：可重複使用的模式與範本位置、同一份 .ai 的分工
