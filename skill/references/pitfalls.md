# Illustrator 常見錯誤對照表（完整版）

格式：症狀｜原因｜解法（出處）。出處是檔案路徑＋日期，年份都是 2026。SKILL.md 那份是這裡的高頻子集。

## 一、通道與編碼

| 症狀 | 原因 | 解法 |
|---|---|---|
| 送進去的 jsx 中文全變亂碼 | 暫存 jsx 沒帶 UTF-8 BOM | bridge 的 runner 已自動加 BOM，改 `src/runner.js` 時別拆掉 |
| 回傳的中文名稱被吃掉或亂碼 | AppleScript ↔ stdout 的編碼問題 | 引擎回傳時把非 ASCII 全轉 `\uXXXX`，別拆掉；自己比對名稱時用 `escape(name)`，避免回傳本身干擾判斷 |
| 外部 .jsx 的圖層名、字串變亂碼 | `$.evalFile` 對沒有 BOM 的檔是**看開頭猜編碼**：開頭就有中文會猜對，前段全是 ASCII 就不當 UTF-8 讀（11-15 實測，所以時好時壞） | 經 bridge 一律用 `run_script`（讀進 node 再送，不經 `$.evalFile`，有沒有 BOM 都對）。自己 eval 時三選一：檔頭補 BOM（grid-guides、StampTexture、GlyphParts、CardTable 都有 BOM，重寫後要補回）；`var f=new File(p); f.encoding="UTF-8"; f.open("r"); var s=f.read(); f.close(); eval(s);`（給沒有 BOM 的檔用）；或檔內中文寫 `\uXXXX` |
| 正則把文字寫成一個字一行 | 正則字面值裡有裸的 U+2028／U+2029（處理強制換行時很容易貼進去），舊引擎當成行終止符，`/\r\n\|\n\|<U+2028>\|<U+2029>/g` 變成含空分支的 `/\r\n\|\n\|\|/g`，匹配每個空字串位置 | 一律寫跳脫序列 `\u2028`、`\u2029`，或只處理 `\r\n` 和 `\n`；不會報語法錯，只會生出爆版結果。從別處複製範例時也要檢查有沒有夾帶裸字元（本表曾在這一格夾帶過一個）（~/illustrator-scripts/HANDOFF.md） |
| 寫進文字框的換行不對 | Illustrator 的段落分隔是 `\r` | 寫入前把 `\r\n`、`\n`、U+2028、U+2029 換成 `\r`（src/jsx/engine.jsx `actionCardBuild`） |
| 呼叫卡住，直到有人手動按掉 | `alert()`、`confirm()`、ScriptUI 視窗、Illustrator 自己的警告 | 通道內絕不開對話框；外部指令碼走 `run_script`（登錄為有介面的會拒絕執行）；1.1.0 起 Illustrator 自己的警告會被關掉；卡住時請使用者切過去按掉（README.md） |
| 報錯，但東西其實改好了 | execute_jsx 的程式碼宣告了 `J`，蓋掉引擎的回傳函式 | 整段包 IIFE；報錯後先讀回狀態，別重跑（src/jsx/engine.jsx） |
| Illustrator 無窮迴圈卡死 | eval 外部指令碼時外層迴圈用 `i`／`j`，跟指令碼頂層的迴圈變數撞名（`read-artboard.jsx` 沒包 IIFE） | 改用 `run_script`（`path`＋`vars` 補 `DOC`、`OUT` 那些變數；指令碼在獨立函式範圍 eval，不會撞外層變數）；自己 eval 時外層別用 `i`、`j`、外層也包 IIFE；讀 AI 向量優先用既有的 `_tools/*-src.json` |
| AppleEvent 逾時（-1712） | 指令碼還在跑：全量重建插畫要 3 分鐘以上、2300 多個物件逐一比對位置、存檔關檔 | 等輸出檔出現或讀狀態，不要重送；預先設 `timeoutSeconds: 600`（print-prepress/references/pitfalls.md） |
| 程式名稱找不到 | Illustrator 的程式名稱沒有年份，年份只在資料夾名（`/Applications/Adobe Illustrator 2026/Adobe Illustrator.app`） | AppleScript 用 bundle id `com.adobe.illustrator`（bridge 預設）或「Adobe Illustrator」（~/illustrator-scripts/README.md） |
| 巢狀三元運算子算錯（顏色全偏紫） | ExtendScript 舊引擎的問題 | 一律改成 if |
| 外部 .jsx 需要參數，但 `$.evalFile` 沒辦法帶 | `$.evalFile` 與 osascript 的 `do javascript` 都只吃一段字串 | 參數放進 `$.global.XXX_CONFIG` 再載入（grid-guides 的做法）；經 bridge 用 `run_script` 的 `params`（會在結束後還原全域變數）或 `vars` |
| 多支 .jsx 想共用函式庫，`#include` 不能用 | `run_script` 一律不支援 `#include`／`#includepath` | 用 shell 把共用檔＋主程式串成單一 IIFE 檔再交給 `run_script`（`references/patterns.md`「多張版面的建置模式」） |
| bridge 新加的工具在對話裡叫不到 | MCP 殼在對話開始時載入，工具清單不會熱更新 | 重開對話；舊對話的殼仍可搭配新引擎跑既有工具（11-15 實測） |
| 整支 jsx 語法錯誤「保留字 'short' 使用不合法」 | ES3 的保留字：`short`、`int`、`char`、`float`、`double`、`long`、`byte`、`final`、`native`、`boolean`、`class`、`enum`、`static`… 不能當變數名 | 換名字（1.2.0 開發 check_document 時踩過）。引擎一處語法錯誤會讓所有工具都失敗 |

## 二、文件與狀態

| 症狀 | 原因 | 解法 |
|---|---|---|
| 改錯檔 | 不同案子有同名檔（兩個案子都有 `設計.ai`） | 看 `fullName`，不要只看 `name` |
| 指令碼改到別份文件 | 使用者途中切檔，或另一個對話同時在操作 Illustrator | `app.documents.getByName()` 或比對 fullName 抓文件，`activate()` 後讀回確認作用中文件 |
| 切換文件後讀到的東西不對 | 畫面與狀態還沒跟上 | 切換後 `app.redraw()`，稍等再動 |
| `doc.layers` 少了很多圖層 | 使用者在分離模式，只看得到分離的圖層 | 動手前先讀當下狀態，請使用者退出 |
| 隔離群組外的物件改不了、隱藏圖層改不了 | 隔離模式會鎖住其他物件；隱藏圖層不可修改 | 請使用者按 Esc，或暫時顯示圖層、改完再藏回 |
| `doc.saved` 說已存，其實沒存（或相反） | 對非作用中文件不可信 | 看硬碟上的檔案修改時間 |
| 匯出完檔案變成「未存檔」 | 為了匯出切了圖層顯示又切回 | 回報裡講明；不要因此代存檔 |
| 線稿、物件「不見了」 | 使用者存檔前自己刪掉或改了 | 不要假設上次畫的東西還在，先讀現況 |
| 使用者原本的手改被蓋掉 | 重跑整包產生指令碼，或照自己上一版的認知覆寫 | 只動這次要改的物件；寫回前比對節點是否跟剛讀的一樣（使用者常同時手調，先 diff 節點再動） |
| 建置指令碼重跑，整塊手改消失 | 「先清掉同名圖層／群組再重畫」的建置指令碼（`build_*.jsx` 類）不知道使用者後來手改過 | 使用者說他直接改了某塊，那塊就以 .ai 為準，**不再跑會清掉重畫的指令碼**，只從 .ai 往下游輸出；要再改用原位更新的寫法（12-07：包裝圖稿差點被 `build_package.jsx` 蓋掉） |

## 三、工作區域與座標

| 症狀 | 原因 | 解法 |
|---|---|---|
| 找不到工作區域上的物件 | 工作區域只是一個矩形座標範圍，不擁有物件（跟 InDesign 的 page 不同） | 用 `get_artboard_items`（1.1.0，幾何比對、mm 座標、uuid）；或 `setActiveArtboardIndex(i)`＋`selectObjectsOnActiveArtboard()` 讀 `doc.selection`（會動到使用者的選取），或自己拿 `artboardRect` 跟 `geometricBounds` 比 |
| 包含、相交判斷全錯 | Y 軸向上為正，`artboardRect` 是 `[left, top, right, bottom]`，`top > bottom` | 往下排是把 y 減下去（src/jsx/engine.jsx 檔頭） |
| `CoOA`（超出畫布）或閃退 | 畫布約 227 英寸見方，中心約在第一塊工作區域中心、±8191pt；排到外面會閃退 | 自己算座標並先檢查範圍；`create_artboards` 只檢查單邊上限 16383pt，一次 70 個 1920px 就丟過 CoOA |
| （**1.1.0 已修正**）工作區域名稱被改掉 | 08-24 「活動圖框（公用模板）」建出來是 `活動圖框-公用模板-01`；1.1.0 改成原樣保留（全形括號、全形空白、符號、emoji 都照收，Illustrator 30.8 實測） | 不必再繞路；只有換行／tab 會換成空白（CHANGELOG 1.1.0） |
| （**1.1.0 已修正**）`unit:"px"` 時間距吃 mm | 舊版 `layout.gutter`／`groupGap` 一律 mm；1.1.0 起跟著 `layout.unit`＞`unit`＞mm | 直接給同單位的數值；要舊的 mm 行為設 `layout.unit:"mm"`（CHANGELOG 1.1.0） |
| 印刷尺寸在 RGB 文件裡建成 px | 1.2.1 起 `create_artboards` 沒給 `unit` 時看目標文件色彩模式：CMYK→mm、RGB→px（尺寸、間距、出血都跟著） | 印刷案明確給 `unit:"mm"`；`dryRun` 先看 `unitUsed`／`unitSource`（CHANGELOG 1.2.1） |
| 使用者新增的工作區域沒被匯出 | 匯出指令碼只認 `NN-` 前綴；使用者新增的常沒有前綴、或叫「複本」「other」 | 匯出前先列名稱檢查；不改使用者取的名字時，用指令碼的 ALIAS 對應 |

## 四、物件操作

| 症狀 | 原因 | 解法 |
|---|---|---|
| Illustrator 卡死 | 跨文件 duplicate 直接進別份文件的群組 | 先 duplicate 到圖層，再 move 進群組 |
| 跨文件複製時 `getPageItemFromUuid` 報 `MRAP` | 新文件變成作用中之後，再對來源文件用 uuid 抓物件 | 先把來源文件設為作用中、抓好物件參照，再 duplicate 到新文件 |
| 影像描圖後 QR、Logo 的鏤空被填實 | Illustrator 影像描圖會把小的內部鏤空吃掉，QR 尤其明顯 | QR 改用自己寫的描輪廓腳本（點陣讀格子→重建成複合路徑），或直接用向量來源重做；描完一定看渲染畫面比對 |
| 混合物件（Blend）處理不了 | 混合物件不是一般路徑 | 用選單指令 `app.executeMenuCommand("Path Blend Expand")` 展開後再處理 |
| 複製過去位置偏了 | 跨文件 duplicate 會自動平移；貼進新文件也會位移 | 複製後量 `visibleBounds`，再 `translate` 校正 |
| 複製過去的回收標誌不顯示 | 舊檔裡它是遮色片點陣圖 | 換成向量版或重做 |
| 改 `fillColor` 沒反應 | 矩形帶疊加外觀 | 換一個新矩形 |
| 指令碼設漸層角度沒效果 | 指令碼設角度無效 | 用 `rotate(-90,false,false,true,false)` 只轉漸層 |
| `group.clipped = true` 失敗 | 指令碼不接受複合路徑當遮色片 | 選取複合路徑＋內容後 `app.executeMenuCommand("makeMask")` |
| Live Pathfinder 只套到其中一塊 | 直接對兩塊以上的選取套用，會各自套在自己身上 | 先包進群組再套（Subtract、Add 都是）；之後 `expandStyle`，再 `app.redraw()` 才讀得到選取（否則 MRAP）（stroke-split/HANDOFF.md 09-27） |
| `setEntirePath` 丟 Illegal Argument | 一次最多 1000 點 | 分段建立 |
| 改字後要重排 | 檔案裡的文字多數已轉外框 | 改字要自己重排；文字搜尋看不到外框字，要看渲染畫面才算數 |
| PluginItem（例：封面上的立體方塊面）處理不了 | 擴充會跳對話框；單獨的 PluginItem `translate` 不動 | 能不動就不動：11-03 改用兩個四邊形手補（頂點取自旁邊的面）。「包進群組」安全與否素材有衝突，動之前先存備份（print-prepress/scripts/ai_cover_assemble.jsx 11-04） |
| `embed()` 後混合模式、不透明度不見 | `placedItem.embed()` 會清掉 | 嵌入前記下 bounds、`blendingMode`、`opacity`，嵌入後照 bounds 補回（print-prepress/references/pitfalls.md 11-04） |
| `doc.saveAs(PDF)` 之後 `save()` 寫到 PDF | 存 PDF 後文件就變成那個 PDF | 先存 PDF，最後再 `saveAs` 存 .ai（print-prepress/references/pitfalls.md） |
| 匯入 SVG 後群組名多了「 數字」 | Illustrator 匯入時加的 | 用 `[ _]\d+$` 清掉 |

## 五、匯出與讀取

| 症狀 | 原因 | 解法 |
|---|---|---|
| 匯出的是別份文件的內容 | `doc.exportFile` 對非作用中文件會匯出作用中文件 | 用 `exportForScreens`（不會切換使用者的文件與工作區域），或複製到暫存文件再匯出 |
| 經 bridge `exportFile` SVG 一律 "operation was cancelled" | 未查明 | 改讀 `pathPoints`（anchor／leftDirection／rightDirection）自己組 SVG；寬度描述檔的線條要先外框化再讀 |
| 讀出來的 SVG 前後層顛倒 | `layers`／`pageItems` 是上層在前，SVG 是後畫的在上 | 由下往上輸出（`read-artboard.jsx` 已這樣做） |
| AI 裡實心，匯出 SVG 小洞沒挖空（或反過來） | StampTexture 的小洞與外形繞行方向相同 | 轉成一條 `fill-rule=evenodd` 的 path |
| 讀出的填色有白有黑、不可靠（Logo） | 未查明 | 單色 Logo 一律指定顏色 |
| `imageCapture` 圖糊 | 解析度太低 | 解析度 ≥72 |
| pdftoppm／PyMuPDF 讀 .ai 只讀到警告文字 | 存 .ai 時沒勾「建立 PDF 相容檔案」 | 請 Illustrator 打開另存 PDF 再讀 |
| 想讀向量又怕卡住 Illustrator | 經 Illustrator 讀大量路徑慢，也會撞到使用者 | 使用者存檔後用 PyMuPDF 直接讀 .ai 的 PDF 頁 |
| 用 PyMuPDF 讀 .ai 出的圖，字形跟 Illustrator 畫面不一樣 | 上一列的做法適合**已轉外框的 Logo、色塊、幾何形狀**；檔裡還有**活文字、尤其明體類字形**時，PyMuPDF 算出來的字形與排列會跟 Illustrator 不同（實際發生過提案圖的上下排因此排錯） | 有活文字的檔要出圖就用 Illustrator 的 `imageCapture`（解析度 ≥72）或 `exportForScreens`；只取外框資料才用 PyMuPDF |
| 只要拿 .ai 裡的外框做成 SVG，不想開 Illustrator | — | `pdftocairo -svg 檔.ai 輸出.svg`（.ai 要有 PDF 相容內容）。同樣只適合已轉外框的內容 |
| 預覽圖把上光／燙銀層蓋成黑色 | 加工圖層跟著輸出 | 輸出預覽前暫時隱藏「標示（不印）」、上光範圍、燙銀黑稿、完成範圍等圖層 |
| PNG24 透明區在檢視器裡是黑的 | 檢視器顯示方式 | 比對前先疊在白底上（print-prepress/references/verify.md） |
| `saveMultipleArtboards` 存完，主檔沒有更新 | 這個選項只寫出各工作區域的分檔，不寫主檔 | 分檔存完再另外存一次主檔 |
| 灰階 PNG 置入後不是只走 K 版 | 灰階 PNG 置入 Illustrator 會變成 Indexed，色版分配不可靠 | 只要 K 版的點陣（顆粒、線稿）做成 CMYK TIFF、C=M=Y=0，再用色彩增值疊上（`references/patterns.md` 六） |
| 用 PIL 讀 PSD，顏色錯位或線稿不對 | PSD 內的合成預覽（merged image）可能是過期的；5 色版 CMYK 也會被讀錯（出現青色錯位） | 不用 PIL 直接開 PSD：讀可見圖層的色版與透明度（`references/patterns.md` 的 PSD 工具），讀完跟 Photoshop 畫面比對一次 |

## 六、效能與閃退

| 症狀 | 原因 | 解法 |
|---|---|---|
| Illustrator 凍住 11 分鐘，外面無法取消 | 40 萬格的一維陣列：元素上萬後每次索引讀寫與 push 都是線性搜尋 | 用「陣列的陣列」（每個小陣列幾百個以內）；先放時間上限再從小案例試 |
| 讀既有物件極慢 | 7.5 萬個散開物件的圖層，`layer.pageItems[i]` 每個 13ms（全讀 17 分鐘） | 抽樣讀幾百個拿規格與用色，`doc.imageCapture()` 看版面，需要的部分自己重新生成 |
| 速度參考 | 純迴圈約每秒 40 萬次；DOM 呼叫反而快（加 1000 條子路徑約 17ms）；`Date` 計時以約 50ms 為單位跳動，短於這個的量測不準 | 時間花在陣列與逐一讀取，不在建立物件（stroke-split/HANDOFF.md 09-27） |
| 生成時 Illustrator 直接閃退 | 物件數 × 筆數上萬（選到整版大圖當卡片）；`zOrderPosition` 放進 sort 比較函式（每次比較一次 DOM 查詢）；事後 `move` 上千個物件進群組 | 先讀一次 `zOrderPosition` 存陣列再排；複製時直接 `duplicate(群組, ElementPlacement.PLACEATEND)`；生成前預告物件數，超過 2000 要確認、超過 30000 擋下 |
| 重算結果必然一樣卻每次重算 | 每張複本都重讀 `geometricBounds` 排序 | 掃描時記下索引，生成時直接索引 |
| 單一字出錯中斷整批、留下半成品 | 沒有逐項錯誤保護 | 每項各自 try，失敗的刪掉半成品、恢復原狀，最後一次列出（stroke-split/HANDOFF.md 09-27） |

## 七、ScriptUI（獨立 jsx 的對話框）

| 症狀 | 原因 | 解法 |
|---|---|---|
| 單選按鈕不互斥（選了 A，B 還是勾著） | 兩顆中間夾了別的控制項，ScriptUI 當成不同組 | 單選按鈕要緊鄰，或手動互斥 |
| 生成時 UI 凍住像當機 | 長運算沒有進度回饋 | 用 palette＋`w.update()` 做進度視窗 |
| 想自動測對話框 | ScriptUI 沒辦法真的點 | 把原始碼讀進來，`win.onShow` 換成自動操作＋`btnOk.notify('onClick')` 再 eval，並把 `alert(` 換掉；checkbox 的 `notify('onClick')` 會自己切換勾選，別先手動設 value。版面長相與拖曳手感仍要請使用者實跑 |
| 獨立 jsx 裡能不能用 alert | 從選單執行的獨立 jsx 可以用 | 但同一支要給 bridge 跑時，無介面模式必須跳過所有 alert（~/illustrator-scripts/HANDOFF.md） |
