# 現成指令碼：位置、呼叫方式、驗證狀態

年份都是 2026。「無介面模式」＝設定物件有值就跳過對話框與 alert 的模式。**經 bridge 一律用 `run_script`**（1.2.0）：`list_scripts` 看登錄的指令碼與現況，`run_script` 依名稱執行，參數放進約定的全域變數並在結束後還原、會改文件的先備份、有介面的拒絕執行；不要再用 execute_jsx 自己組 `$.evalFile`（中文可能亂碼、設定變數不會被清、裡面的 alert 不會被擋）。登錄檔是 `~/illustrator-bridge/scripts/registry.json`，命令列 `bash scripts/run.sh <名稱> 參數.json`。這些指令碼都作用在**作用中文件**（多半還是作用中的選取或工作區域），跑之前先確認作用中文件的 `fullName`。

## 通用指令碼（`~/illustrator-scripts/`，使用者那份在 `~/Documents/Illustrator-Scripts/`）

### grid-guides.jsx：網格參考線
- 用途：Müller-Brockmann 網格，在作用中工作區域產生版心、欄、網格場與基線網格；圖層「網格參考線」「基線網格」（可整層隱藏）。重跑會先刪同名舊圖層再重建。版心行數自動修正成「場數×每場行數＋場距空行」整除的值，並回報校正後的下邊距。
- 無介面：`run_script` 名稱 `grid-guides`，`params` 是 `{ mTop, mBottom, mIn, mOut, leading, leadingUnit:"H"|"pt"|"mm", cols, colGutter, rows, gutterLines, drawCols, drawFields, drawBaselines }`（邊距與欄距 mm；1H＝0.25mm）。指令碼本身在無介面模式**沒有預設值**（缺欄位算出 NaN），登錄檔補了對話框的預設值（上 20、下 32、內 12、外 20、16H、2 欄、欄距 5、4 場、場距 1 行），只給要改的就好。指令碼**不會自己清 `$.global.GRID_CONFIG`**，留著的話使用者下次從選單跑會跳過對話框 → run_script 會還原（grid-guides.jsx 第 283 行）。
- 狀態：07-05 在 Illustrator 30.6 實測通過；11-15 經 run_script 在暫存文件實測（`cols:3, rows:2` → 參考線 10 條、基線 61 條，0.36 秒）。檔案含 BOM，重寫後要補。
- 副本在 `~/Documents/Illustrator-Scripts/grid-guides.jsx`（2026-11-15 補上），修改時兩邊同步。登錄檔裡這支的 `menuCopy` 仍是 `null`（12-07 查），`list_scripts` 不會比對這份副本，改完自己 `cmp` 兩份。

### CardTable.jsx：卡片欄位表
- 用途：選工作區域或物件 → 文字抓成 CSV＋「給AI.txt」提示語 → AI 續列 → 讀回表格，每列生成一張卡片、各佔一個新工作區域。只換文字，原卡不動，最多 500 筆（~/illustrator-scripts/README.md）。
- **沒有無介面模式**（`run_script` 會拒絕）：`main()` 一開始就開 dialog，讀 CSV 用 `File.openDialog`，錯誤一律 alert，還有兩個 confirm。只能請使用者從選單跑。核心函式（`function trim` 到「介面」註解之間）可抽出來包 IIFE 經 bridge 測：`node ~/illustrator-bridge/tests/cardtable.js` 與 `tests/cardtable-fields.js`。
- 狀態：自動化測試全過，**真人還沒完整跑成功過一次**；09-02 生成時閃退，10-01 修掉單選按鈕不互斥（疑為主因），**閃退根因待使用者回答「當時選哪個工作區域、幾筆」才能結案**，結案前不加新功能（~/illustrator-scripts/HANDOFF.md）。
- 接手先讀 `~/illustrator-scripts/HANDOFF.md`。

### StampTexture.jsx：拓印／印章質感
- 用途：選取的色塊（路徑、複合路徑、群組、文字）邊緣重新佈節點隨機位移＋內部鏤空小洞。文字自動外框；原件預設隱藏保留。三種風格：蓋印（預設）／拓印／輕微磨損（~/illustrator-scripts/README.md）。
- 無介面：`run_script` 名稱 `stamp-texture`，`params` 是 `{ preset:0|1|2, unit:"mm"|"pt", spacing, amp, inset, smooth, bites, keepCorners, coverage, sizeMin, sizeMax, round, cluster, irregular, elong, angle, maxCount, mode:"hole"|"overlay", seed, keepOriginal, chips, crumbs }`（全部可省略；`chips` 邊緣破碎、`crumbs` 邊緣碎屑，0–100、預設 0，三種風格的預設值不變）；作用在作用中文件的**選取**，所以要先選好物件（沒選取回 `error: 請先選取…`）。指令碼讀完會自己把 `STAMP_CONFIG` 清成 undefined（StampTexture.jsx 檔頭與第 61–63 行）。處理後的複合路徑沿用原名，原件隱藏在下面（11-15 實測）。
- 狀態：09-30 使用者實際用過說「現在效果蠻好的」→ **三種風格的預設值沒被要求就不要動**。無介面四種風格、文字外框、巢狀群組、複合路徑等已實測；對話框版面與拖滑桿手感沒驗過。
- 單次運算超過 30 秒會自己停下來並還原（README.md）。
- 改外觀先用 `node ~/illustrator-scripts/tests/stamp-harness.js '[{"name":"out","which":"ref","cfg":{"preset":0}}]'`（假 DOM 輸出 SVG，`qlmanage -t` 轉 PNG 看），不用動 Illustrator；**效能一定要進 Illustrator 實測**。
- 使用者要的外觀：保留形狀、圓滑低頻起伏、轉角留尖、只有「些許」豆子形鏤空且有聚集；他不喜歡顆粒又多又均勻、形狀粗笨有稜角，拓印的密集小圓點他說「密集恐懼」。
- 匯出到網頁時：小洞與外形繞行方向相同，在 AI 裡看起來實心；要轉成一條 `fill-rule=evenodd` 的 path 才會鏤空。

### stroke-split/GlyphParts.jsx：外框字拆部件
- 用途：選取轉外框的字（歐文＋繁中）→ 拆成主幹＋襯角（純幾何，不靠筆順資料）；原字隱藏，上面多「部件」群組。另有重拆、沿線切開、合併、彩色外框線、爆炸圖、橫豎粗細 %（stroke-split/HANDOFF.md 09-27）。
- 無介面：`run_script` 名稱 `glyph-parts`，`params` 是 `{ style:'fill'|'color'|'outline', serifs:true|false, explode:0, hScale:100, vScale:100, debugLabels:false }`。指令碼用 `typeof GLYPH_PARTS_CONFIG` 讀全域變數，run_script 放在 `$.global.GLYPH_PARTS_CONFIG`（11-15 實測可行：「口H」→ glyphs=2 parts=9）。沒給 `style`＝fill、沒給 `serifs`＝無襯線（對話框預設是有襯線＋彩色並會記住上次設定，無介面模式不讀不寫那份設定）。指令碼**不會自己清這個變數** → run_script 會還原。無介面時錯誤改丟例外（回 `ok:false`）。`debugLabels:true` 看每段外框歸屬（GlyphParts.jsx 第 17–26 行）。
- 使用者定調：轉角切開（「口」＝2 豎 2 橫）；粗的筆畫贏得轉角、不要斜切；T 形交會平切、不往對方身體裡延伸；無襯線完全不切襯角；**不做布林運算、只重新分組原外框線段**（曲線才會原樣保留）。
- 測試：工具在 `stroke-split/tests/`（含基準指紋，看 `tests/README.md`），大改前先在 `versions/` 存一份；**只在自己新開的檔測**，測試字重新打字＋`createOutline()`；指令出現 `MRAP`／`TNAC`／`Target layer cannot be modified` 就停手。
- 狀態：新版對話方塊只驗過建得起來，使用者還沒實際看過畫面；已知弱點 Times「E」、Helvetica-Bold「n」「S」。舊版 `StrokeSplit.jsx`＋`stroke-data/`＋`raw/`（35MB）已棄用、待使用者確認刪除（stroke-split/HANDOFF.md）。
- 接手先讀 `stroke-split/HANDOFF.md`（進度、待辦、測法），演算法在 `README.md`。

### CreateExpandedArtboards.jsx（只在 `~/Documents/Illustrator-Scripts/`）
- 用途：針對選取的物件或群組，建立向外擴充的工作區域，四邊均等或個別設定距離（檔頭註解）。
- **1.2.1（11-15）起可無介面**：`run_script` 名稱 `create-expanded-artboards`，`params` 是 `{ unit:"px"|"mm"|"cm"|"in"|"pt"|"pica"（必填）, distance }`（四邊均等）或 `{ unit, top, right, bottom, left }`（個別設定，四邊都要給；有給任一邊就是個別模式，也可明講 `mode:"uniform"|"custom"`），另有 `useVisibleBounds`、`nameArtboards`（預設都 true）。欄位對應對話框的選項。
- 作用在作用中文件的**選取**：每個選取的最上層物件或群組各建一塊，範圍＝物件邊界四邊各加距離，預設以物件名稱命名（沒名稱用 `類型_序號`）。沒選取回 `ok:false`「請先在畫布上選取至少一個物件！」；沒給 `unit`、距離不是 0 或正數也回錯誤，不建任何東西。成功回傳「完成！已建立 N 個工作區域。」。
- 機制：開頭讀 `$.global.EXPAND_AB_CONFIG`，讀完立刻清成 undefined 並 delete（下次從選單跑照常開對話框）；有值時用設定扮成對話框欄位、不建 `Window`，`alert` 改走 `fail()`（無介面丟例外），完成訊息改 return。**沒有設定時走原本的對話框流程，程式碼沒動**（只有 alert 換成會呼叫 alert 的 `fail()`）。檔案已補 UTF-8 BOM。
- 實測（11-15，暫存文件）：40×30mm 方塊給 mm 上 5／右 10／下 15／左 20 → 70×50mm、四邊各自對齊；群組以整體算；px 均等 12 → 寬高各＋24pt；中文物件名當工作區域名不亂碼；`$.evalFile` 讀檔中文訊息正確；設定用完已清。從選單跑的對話框**沒有實際點過**（只做語法檢查）。
- 原本對話框的單位預選（`guessDefaultUnitIndex`）用數字對應 `rulerUnits`，實際永遠落到 px：這是原本的行為，沒改。

## 印刷完稿（`~/print-prepress/`，沒有隨這個 repo 附上）

- 原本走 `bash scripts/run_adobe.sh illustrator <指令碼.jsx> <參數.json>`：合成 BOM＋PARAMS＋CONFIG＋lib.jsx，結果寫成 JSON 印出來；等待 7200 秒（scripts/run_adobe.sh）。同一支沒回來前不要再送（SKILL.md）。
- 1.2.0 起 Illustrator 那兩支也登錄在 run_script（`ai-cover-finish`、`ai-cover-assemble`），照同樣方式組 PARAMS＋CONFIG＋lib.jsx。**還沒有 `config.json`**（只有 `config.example.json`）：先請使用者跑 `python3 ~/print-prepress/scripts/setup_server.py`，或用 `prepressConfig` 指定一份。
- `ai_cover_finish.jsx`：參數 `{ source, out, artboards }`；原檔有未存修改就停；複製原檔 → 開複本 → 嵌入圖片（補回混合模式）→ 文字轉外框 → 出 PDF（出血無條件進位成整數 pt）→ 存回複本 .ai。回報看 `stillLinked`、`rgbImages`、`outlinedText`、`fonts`（references/cover.md）。**實測紀錄裡沒有這支**：11-04 已實測的清單只有 `ai_cover_assemble`，`ai_cover_finish` 是使用者質疑「為什麼要拼版」之後改寫的分享版，第一次用要當成未驗證、在複本上看結果。11-15 經 run_script 在暫存封面（1 個文字框＋1 張 CMYK 連結圖）跑過一次：轉外框 1、嵌入 1、出血 3.18mm、PDF 與 .ai 複本都寫出來；**複本會留在 Illustrator 開著並變成作用中文件**（指令碼不關它），之後的工具會作用在複本上。
- `ai_cover_assemble.jsx`：封面／書背／封底拼成一張完稿，是單一書籍案的特例，**待使用者確認刪除**。實測過：對該案封面重跑＝與手工完稿位置一致。
- 列 Illustrator 的 PDF 預設集：`app.PDFPresetsList`（print-prepress SKILL.md）。

## 專案裡可重用的指令碼

沒登錄在 registry；經 `run_script` 給 `path`，「前面補 `var OUT, DOC`」改給 `vars: { OUT, DOC }`（在指令碼的同一個函式範圍宣告，不會撞外層變數）。原始碼裡有 alert 等會被拒絕。

| 指令碼類型 | 用途 | 呼叫方式 | 注意 |
|---|---|---|---|
| `export-ai.jsx` | 把 `NN-子項[-說明]` 工作區域用 `exportForScreens` 匯出透明 PNG＋`list.txt` | `vars: { OUT, DOC }` | 不會切換使用者的文件與工作區域；沒有 `NN-` 前綴的不匯出，可用 `ALIAS` 對應使用者自己取的名稱 |
| `read-artboard.jsx` | 讀一個工作區域的可見形狀 → JSON（左上原點、y 向下、由下往上輸出） | `vars: { DOC, AB, OUT }` | 沒包 IIFE、頂層用 `i` 的版本：外層別用 i／j；讀出的 Logo 填色不可靠，一律指定顏色 |
| `update-ai.jsx` | 在既有 .ai 裡依名稱原位替換／新增素材 | `run_script` 給 `path`＋`vars: { ROOT, DOCNAME, NAMES }`（node 讀檔，沒有 BOM 也不亂碼）；舊做法是 UTF-8 讀檔再 eval | **原位更新的範本寫法**，拆解見 `references/patterns.md` |
| `build-ai.jsx` | SVG 匯入新檔、換成全域色票、一個素材一個工作區域 | 定義 `ROOT` 等變數，UTF-8 讀檔再 eval | 重跑會另開新檔並覆寫同名 .ai，違反原位更新守則，改用 update 類；全量重建 3 分鐘以上，設 timeoutSeconds 600 |

## Glyphs → Illustrator 的做法（字型案常用）

- 外框改不了粗細：要改就從 Glyphs 重匯。
- Glyphs 直接 ⌘C 只會帶中心線（筆畫字變細線）→ 在 Glyphs 內 flatten 後寫 PDF 放進剪貼簿 `com.adobe.pdf`，或另存 PDF／SVG。
- 用指令碼寫進 AI：`copyDecomposedLayer()`＋`flattenOutlines()`＋`removeOverlap()` 展開成外框 → 轉成 JSON → execute_jsx 建複合路徑（K100、無線條、套用字距），放在新圖層、全檔最上方，不覆蓋使用者已排進版面的舊版。
- 從 AI 抽變數字型實例的外框：從使用者選取的文字框複製 → 橫排 100pt → `createOutline()` → 讀 `pathPoints` → 刪複本。

## 寫新 .jsx 的規矩

1. 存檔帶 UTF-8 BOM：使用者從選單或 `$.evalFile` 執行時，沒有 BOM 的檔中文可能亂碼。
2. 一開始就做無介面模式：`$.global.XXX_CONFIG` 有值就跳過對話框與所有 alert，錯誤改 return 或 throw（grid-guides、StampTexture、GlyphParts 都是這樣）。`$.evalFile` 沒辦法帶參數，全域設定物件是唯一的傳參方式；讀完就清掉，免得使用者下次從選單跑時跳過對話框。
3. 抓文件用 `app.documents.getByName()`，不要靠 `activeDocument`；要用 `exportFile` 時先 `activate()` 那份文件（`exportFile` 只認作用中文件）。
4. 多支共用函式時寫成「共用檔＋各張主程式」，用 shell 串成單一 IIFE 再跑（`run_script` 不支援 `#include`）；重跑先清掉自己上一輪產生的子圖層。範本見 `references/patterns.md`。
5. 版型一致、只換文字或圖片的大量物件（例：同版型 5 張選書介紹圖），先考慮 Illustrator 的 Variables／Datasets 用 CSV 灌，用法查 `adobe-illustrator-scripting` 技能；需要排版判斷的才自己寫建置程式。
6. 重運算放時間上限，超過就停下並還原（StampTexture 30 秒）；資料用陣列的陣列。
7. 交付時複製到 `~/Documents/Illustrator-Scripts/`，之後兩邊同步。
8. 大改前在 `versions/` 存一份；`HANDOFF.md` 記進度與測法。
9. 要附到 Notion：Notion 不收 `.jsx`，壓成 zip；改版後附件不會自己更新。
