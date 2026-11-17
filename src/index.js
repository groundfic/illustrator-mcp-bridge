#!/usr/bin/env node
/*
  illustrator-bridge — Adobe Illustrator 的 MCP 伺服器

  路徑：Claude Code ──stdio── 本伺服器 ──osascript/AppleScript── Illustrator ──ExtendScript
  不需要安裝任何 Illustrator 外掛；用的是 Illustrator 內建的 `do javascript`。
*/

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runJsx, runWithBackup, illustratorRunning, log, APP_ID } from "./runner.js";
import { cleanupOldBackups, DEFAULT_BACKUP_DIR } from "./backup.js";
import { takeSnapshot } from "./snapshot.js";
import { enrichDocInfo, SECTION_NAMES } from "./docinfo.js";
import { checkDocument, CHECK_CATEGORIES } from "./check.js";
import { listScripts, runScript, REGISTRY_PATH } from "./scripts.js";
import { findDialogCalls, dialogCallError } from "./guard.js";
import { readCsvFile, writeCsvFile, toCsv } from "./csv.js";
import fs from "fs";
import path from "path";

const SERVER_VERSION = "1.2.1";

// 改動類工具共用的備份說明（給 Claude 讀）
const BACKUP_DOC =
  `改動前會自動把「磁碟上的檔案」備份到 ${DEFAULT_BACKUP_DIR}（回傳的 backup 欄位是路徑）。` +
  "備份的是上次存檔時的狀態，Illustrator 裡還沒存檔的修改救不回來；從沒存過檔的新文件不備份。" +
  "同一個檔 10 分鐘內只備份一次、超過 500MB 略過、30 天以上的舊備份自動清掉。";

/** 回傳前壓縮工作區域清單，避免上百個 artboard 灌爆 context */
function trimDoc(doc, limit = 40) {
  if (!doc || !doc.artboards) return doc;
  if (doc.artboards.length <= limit) return doc;
  const shown = doc.artboards.slice(0, limit);
  return {
    ...doc,
    artboards: shown,
    artboardsOmitted: `另有 ${doc.artboards.length - limit} 個工作區域未列出（共 ${doc.artboards.length} 個）`,
  };
}

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}
function fail(message) {
  return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: message }, null, 2) }], isError: true };
}

// ---------------------------------------------------------------- MCP 工具

const mcp = new McpServer({ name: "illustrator-bridge", version: SERVER_VERSION });

mcp.tool(
  "connection_status",
  "檢查 Illustrator 是否正在執行、AppleScript 通道是否暢通、目前開著哪份文件。任何操作出錯時先呼叫這個工具確認環境。",
  {},
  async () => {
    const running = await illustratorRunning();
    if (!running) {
      return ok({
        ok: false,
        running: false,
        hint: "Illustrator 未執行。請開啟 Adobe Illustrator 後再試。",
      });
    }
    try {
      const r = await runJsx({ action: "info", lite: true }, 30000);
      if (r.document) r.document = trimDoc(r.document);
      return ok({ ok: true, running: true, appId: APP_ID, serverVersion: SERVER_VERSION, ...r });
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "get_document_info",
  [
    "讀取作用中 Illustrator 文件的狀態（唯讀，不改文件）。建立工作區域前、交件檢查、或想知道檔案裡有什麼時先呼叫。",
    "固定回：檔名、fullName（存檔路徑，從沒存過檔為 null）、saved／hasUnsavedChanges、色彩模式（CMYK／RGB）、尺規單位、工作區域清單。",
    "另有六類，預設是摘要（每類的數量＋前 5 筆）：",
    "  layers 圖層（名稱、可見、鎖定、物件數；detail 時含子圖層樹）",
    "  swatches 色票（名稱、類型：印刷色／特別色／整體印刷色／漸層／圖樣、色值）",
    "  spots 特別色清單（只列真正的特別色）",
    "  links 連結與嵌入圖（檔名、路徑、是否遺失、色彩空間、有效解析度 effectivePPI、像素）",
    "  fonts 文件裡用到的字型（只從文件的文字讀；字數太多的文字框會抽樣，scan.complete 會說明）",
    "  text 文字框數量與 liveText（還沒轉外框的文字框數）",
    "要某幾類的完整清單就給 sections（例如 [\"links\",\"fonts\"]）與 limit；給了 sections 時沒列到的類別只回數量（fonts 不掃描）。",
    "成本：一般文件 1 秒內（實測 1500 個文字框的摘要約 1 秒）；sections 含 fonts 時大檔可能 5 秒以上。只要工作區域時用 sections:[\"artboards\"] 最快。",
  ].join("\n"),
  {
    sections: z
      .array(z.enum(SECTION_NAMES))
      .optional()
      .describe("要完整列出的類別；省略＝全部摘要（各類前 5 筆）"),
    limit: z.number().int().min(1).max(2000).optional().describe("sections 指定的類別每類最多列幾筆，預設 200"),
  },
  async ({ sections, limit }) => {
    try {
      const r = await runJsx({ action: "info", sections, limit }, 180000);
      if (r.document) {
        await enrichDocInfo(r.document);
        const abLimit = sections && sections.includes("artboards") ? limit || 200 : 40;
        r.document = trimDoc(r.document, abLimit);
      }
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "get_artboard_items",
  [
    "列出某個工作區域上的物件（唯讀）：類型、名稱、圖層路徑、鎖定／隱藏、位置與大小。要改某塊板子上的東西前先用它找目標。",
    "座標換算好了：以該工作區域左上角為原點、Y 向下、單位 mm 的 x,y,w,h（可直接當 take_snapshot 的 crop）。",
    "Illustrator 的工作區域不是容器，這裡是用幾何比對：mode=intersect（預設，重疊就算，只貼齊邊緣不算）／contain（完全在內）。partial=true 表示物件超出工作區域。",
    "只列最上層物件（群組不展開，children 是子物件數）；expandGroups=true 改列群組的直接子物件（一層）。剪裁群組用剪裁路徑的範圍計算。",
    "每筆附 uuid，之後在 execute_jsx 可用 app.activeDocument.getPageItemFromUuid(uuid) 精準抓到同一個物件。",
    "順序：圖層由上到下、同一層由上到下，子圖層的物件接在母圖層之後。最多掃 20000 個物件；實測 3000 個物件約 0.3 秒，200 筆回傳約 28KB，物件多時善用 limit 與 mode=contain。",
  ].join("\n"),
  {
    artboardIndex: z.number().int().min(0).optional().describe("工作區域索引（0 起算），預設目前作用中的那個"),
    mode: z.enum(["intersect", "contain"]).optional().describe("intersect（預設）＝相交即算；contain＝完全在工作區域內才算"),
    includeLocked: z.boolean().optional().describe("是否列出鎖定的物件（含所在圖層被鎖），預設 true，會以 locked 標示"),
    includeHidden: z.boolean().optional().describe("是否列出隱藏的物件（含所在圖層被隱藏），預設 true，會以 hidden 標示"),
    expandGroups: z.boolean().optional().describe("true＝群組展開一層，列出群組的直接子物件；預設 false"),
    limit: z.number().int().min(1).max(2000).optional().describe("最多列幾個，預設 200；total 會告訴你實際符合幾個"),
  },
  async (args) => {
    try {
      return ok(await runJsx({ action: "artboardItems", ...args }, 120000));
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "check_document",
  [
    "一鍵印前檢查（唯讀，不改文件）：對作用中文件回「問題清單」{doc, elapsedMs, summary, report}。交印前、收到別人的檔、改完一輪後用。",
    "report 每類有 level（error／warn／info）、count、前 limit 筆 items（工作區域名稱、圖層、物件名稱或類型、以工作區域左上角為原點的 mm 座標、uuid）。依嚴重度排序。",
    "只有明確的問題標 error：遺失連結 missingLinks、CMYK 文件裡的 RGB 圖 rgbImages／RGB 填色 rgbObjects、白色物件疊印 whiteOverprint、圖被拉變形 distorted。",
    "warn（要人判斷）：低解析 lowRes、貼齊裁切線卻沒出血 bleed、細線 thinStroke、孤立錨點 strayPoints、空文字框 emptyText、RGB 文件 rgbDocument。",
    "info（清單）：疊印物件 overprint、特別色與用量 spots、未使用特別色 unusedSpots、未轉外框文字 liveText（依工作區域計數；只列不判對錯，封面等特定檔才轉外框）、連結清單 linkList、工作區域外 offArtboard、隱藏／鎖定／不列印圖層 hiddenLocked。",
    "隱藏與不列印的物件不查色彩、筆畫、疊印、出血。出血以最上層物件（群組整體、剪裁群組看遮色片）的外緣判斷，1.2.1 起預設只報「離裁切線 0.1mm 內卻沒延伸出去」（flushEdges）；",
    "  超出裁切線但不到 bleed 的（shortBleed）預設不報，要看就給 bleedStrict:true；貼邊的點狀文字不報。",
    "成本：實測 3000 個物件約 0.4 秒、回傳約 6KB；最多走 50000 個物件或 90 秒，超過會在 summary.truncated 標示。符號、外掛物件（即時效果）、網格、圖表內部不檢查（summary.notCheckedTypes）。",
  ].join("\n"),
  {
    only: z.array(z.enum(CHECK_CATEGORIES)).optional().describe("只跑這幾類：color text links bleed stroke overprint clutter；省略＝全部"),
    limit: z.number().int().min(1).max(200).optional().describe("每類最多列幾筆，預設 10（count 一律是全部的數量）"),
    bleed: z.number().min(0).max(50).optional().describe("出血（mm），預設 3；0＝不檢查出血。預設只報貼齊，這個值在 bleedStrict:true 時是「出血不足」的門檻"),
    bleedStrict: z.boolean().optional().describe("true＝也報「超出裁切線但不到 bleed」的出血不足（shortBleed）；預設 false 只報貼齊裁切線沒延伸出去的"),
    minPPI: z.number().min(1).max(2400).optional().describe("有效解析度門檻，預設 300"),
    minStroke: z.number().min(0).max(10).optional().describe("細線門檻（pt），細於這個列為 thinStroke，預設 0.25"),
  },
  async (args) => {
    try {
      const r = await checkDocument(args);
      if (!r.ok) return fail(r.error || "檢查失敗");
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "take_snapshot",
  [
    "把某個工作區域匯出成圖片直接給你看（JPEG／PNG）。改完版面後用來目視確認，或使用者問「現在長怎樣」時用。",
    "成本：簡單的 A4 約 0.5 秒、jpg 約 20～70KB（實測）；圖多、效果多的檔案會慢到數秒。日常看版面 maxSize 1200 就夠，要看細節用 crop 放大局部，不要調高 maxSize。",
    "crop 是以工作區域左上角為原點、Y 向下、單位 mm 的範圍，可以用 get_artboard_items 回傳的 x,y,w,h 直接框物件；局部會以 maxSize 為長邊放大輸出（倍率上限 776%）。",
    "只會匯出工作區域範圍內看得到的東西（隱藏圖層不出現）。不改文件：作用中的工作區域會切回原本那個，已存檔狀態不會變成未存檔，存檔路徑不變。",
  ].join("\n"),
  {
    artboardIndex: z.number().int().min(0).optional().describe("工作區域索引（0 起算），預設目前作用中的那個"),
    maxSize: z.number().int().min(16).max(4000).optional().describe("輸出圖長邊像素上限，預設 1200，上限 4000"),
    crop: z
      .object({
        x: z.number().describe("左（mm，工作區域左緣起算）"),
        y: z.number().describe("上（mm，工作區域上緣起算，往下為正）"),
        w: z.number().positive().describe("寬（mm）"),
        h: z.number().positive().describe("高（mm）"),
      })
      .optional()
      .describe("只看局部；省略則整個工作區域"),
    format: z.enum(["jpg", "png"]).optional().describe("jpg（預設，檔案小）／png（細線與文字邊緣較銳利，檔案大）"),
  },
  async (args) => {
    try {
      const r = await takeSnapshot(args);
      if (!r.ok) return fail(r.error);
      return {
        content: [
          { type: "image", data: r.data, mimeType: r.mimeType },
          { type: "text", text: JSON.stringify({ ok: true, ...r.meta }, null, 2) },
        ],
      };
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "create_artboards",
  [
    "依規格批次建立命名好的工作區域，網格排列（同尺寸自動排成一組，換尺寸另起一區）。",
    "典型用法：使用者丟一張需求表單／截圖，你判讀出「要做哪些格式、各幾件」，整理成 items 一次送出。",
    "務必先用 dryRun=true 試算並把結果講給使用者確認，再實際執行。",
    "單位（1.2.1 起）：有給 unit 就照給的；沒給 unit 時看目標文件的色彩模式——CMYK 用 mm、RGB 用 px。",
    "  附加到既有文件看那份文件；新建文件看這次的 documentColorSpace（沒給是 CMYK）。尺寸、gutter、groupGap、bleed 都跟著這個單位（layout.unit 有給時間距仍以它為準）。",
    "  回傳（含 dryRun）一定有 unitUsed 與 unitSource（例如 \"文件是 RGB（沒給 unit：RGB 用 px）\"），以及 gapUnit／bleedUnit：執行前先看單位對不對。",
    "  印刷案在 RGB 文件裡工作、或尺寸是 mm 但不確定目標文件色彩模式時，一定明確給 unit:\"mm\"，不然 90×54 會變成 90×54px。",
    "台灣印刷常見（mm）：名片 90×54、A4 210×297、A3 297×420、明信片 148×100。沒給間距時預設是 10mm／20mm（不論單位）。",
    "沒有開啟文件時會自動新建（預設 CMYK）；已有文件則接在現有工作區域下方，不會覆蓋既有內容。",
    "附加到既有文件時：" + BACKUP_DOC,
  ].join("\n"),
  {
    items: z
      .array(
        z.object({
          name: z.string().describe("工作區域名稱，原樣保留：中文、全形括號（）、全形空白、/ : 等都可以（只有換行與 tab 會換成空白）"),
          width: z.number().positive().describe("寬"),
          height: z.number().positive().describe("高"),
          unit: z.enum(["mm", "cm", "pt", "px", "in", "q"]).optional().describe("此項的單位，省略時用最外層 unit（再省略就看文件色彩模式：CMYK→mm、RGB→px）"),
          count: z.number().int().min(1).max(500).optional().describe("同規格要幾個，預設 1；大於 1 時名稱自動加序號"),
          nameTemplate: z.string().optional().describe("此項的命名樣板，可用 {name}、{n}、{nn}（補零）。多件時預設 {name}-{nn}"),
          group: z.string().optional().describe("分組名（例如展場的區域：倉庫／通道／五地景）。同組的排成一列，換組換列；只要有任一項填了 group，就改用分組排列而不看尺寸"),
        })
      )
      .min(1)
      .describe("要建立的規格清單，順序即排列順序"),
    unit: z.enum(["mm", "cm", "pt", "px", "in", "q"]).optional().describe("尺寸、間距、出血的單位。省略時看目標文件色彩模式：CMYK→mm、RGB→px（回傳 unitUsed／unitSource 會寫明）。印刷尺寸請明確給 \"mm\""),
    dryRun: z.boolean().optional().describe("true = 只試算並回報排版結果，完全不動 Illustrator。建議先跑一次給使用者確認"),
    target: z.enum(["auto", "append", "new_document"]).optional().describe("auto（預設）＝有文件就附加、沒有就新建；append＝一定附加；new_document＝一定另開新文件"),
    documentColorSpace: z.enum(["CMYK", "RGB"]).optional().describe("新建文件時的色彩模式，預設 CMYK（印刷用）；沒給 unit 時也決定預設單位（RGB→px）"),
    bleed: z.number().min(0).optional().describe("出血，單位跟著最外層 unit（省略 unit 時 CMYK→mm、RGB→px；回傳 bleedUnit）。大於 0 時會在鎖定圖層「出血參考」畫出血框，預設 0 不畫"),
    dedupeNames: z.boolean().optional().describe("名稱重複時自動加 (2)(3) 區隔，預設 true"),
    layout: z
      .object({
        cols: z.number().int().min(1).optional().describe("每列幾個；省略時自動排成接近正方形（上限 8 欄）"),
        gutter: z.number().min(0).optional().describe("工作區域之間的間距，單位跟著 layout.unit ＞ 最外層 unit ＞ 文件色彩模式的預設單位（回傳 gapUnit）。省略時 10mm"),
        groupGap: z.number().min(0).optional().describe("不同尺寸群組之間的垂直間距，單位同 gutter。省略時 20mm"),
        unit: z.enum(["mm", "cm", "pt", "px", "in", "q"]).optional().describe("gutter／groupGap 的單位；省略時用最外層 unit（再省略就看文件色彩模式：CMYK→mm、RGB→px）。例如尺寸用 px、間距想用 mm 時設 \"mm\""),
        groupBySize: z.boolean().optional().describe("相同尺寸排在一起，預設 true；設 false 則全部連續排"),
      })
      .optional(),
  },
  async (args) => {
    try {
      // 只有「附加到既有文件」才會改到使用者的檔案；試算與另開新文件不需要備份
      const touchesExisting = !args.dryRun && args.target !== "new_document";
      const r = await runWithBackup({ action: "create", ...args }, 180000, { enabled: touchesExisting });
      if (r.document) r.document = trimDoc(r.document);
      if (r.preview && r.preview.length > 60) {
        r.previewOmitted = `另有 ${r.preview.length - 60} 個未列出`;
        r.preview = r.preview.slice(0, 60);
      }
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "rename_artboards",
  "依索引（0-based）重新命名既有工作區域。先用 get_document_info 取得目前索引與名稱，再送出要改的項目。\n" + BACKUP_DOC,
  {
    renames: z
      .array(
        z.object({
          index: z.number().int().min(0).describe("工作區域索引，0-based"),
          name: z.string().describe("新名稱，原樣保留（全形字元、符號都可以；換行與 tab 換成空白；空字串會被拒絕）"),
        })
      )
      .min(1),
  },
  async ({ renames }) => {
    try {
      const r = await runWithBackup({ action: "rename", renames }, 60000);
      if (r.document) r.document = trimDoc(r.document);
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "card_scan",
  [
    "解析一張既有卡片的欄位結構，做成可以填的表格（CSV）。",
    "來源預設是「使用者在 Illustrator 選取的物件」；也可以用 source.mode=\"artboard\" 指定某個工作區域整區。",
    "欄名的來源：物件在圖層面板有取名就用那個名字，沒有就用它現在的文字，都沒有才給 text_01 這種流水號。",
    "回傳的 fields 就是欄位清單；給 csvPath 會順便把範本寫成檔案，使用者填完再交給 card_build。",
  ].join("\n"),
  {
    source: z
      .object({
        mode: z.enum(["selection", "artboard"]).optional().describe("selection（預設）＝目前選取的物件；artboard＝某個工作區域裡的全部物件"),
        artboard: z.union([z.number().int().min(0), z.string()]).optional().describe("mode=artboard 時指定索引（0-based）或工作區域名稱；省略則用目前作用中的那個"),
      })
      .optional(),
    csvPath: z.string().optional().describe("要把範本 CSV 寫到哪（絕對路徑）。省略則只回傳欄位結構，不寫檔"),
    blankRows: z.number().int().min(0).max(200).optional().describe("範本要附幾列空白列給使用者填，預設 3。第一列一定是原卡片的內容"),
  },
  async ({ source, csvPath, blankRows }) => {
    try {
      const r = await runJsx({ action: "cardScan", source }, 90000);
      if (!r.ok) return ok(r);

      const header = r.fields.map((f) => f.key);
      const sample = {};
      for (const f of r.fields) sample[f.key] = f.value;
      const rows = [sample];
      for (let i = 0; i < (blankRows === undefined ? 3 : blankRows); i++) {
        const blank = {};
        for (const h of header) blank[h] = "";
        rows.push(blank);
      }

      r.csvHeader = header;
      if (csvPath) {
        const file = path.resolve(csvPath);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeCsvFile(file, header, rows);
        r.csvPath = file;
        r.csvHint = "第一列是原卡片的內容，當範例；使用者往下填新的資料列，填完把這個路徑交給 card_build。";
      } else {
        r.csvPreview = toCsv(header, rows).replace(/^﻿/, "");
      }
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "card_build",
  [
    "拿一張既有卡片當版型，照表格資料批次複製出多張，每張各自佔一個新工作區域，接在現有工作區域下方。",
    "資料來源二選一：csvPath（card_scan 產生的表格，使用者填好的）或直接給 rows。",
    "欄名必須跟 card_scan 掃出來的一致；對不上的欄會被忽略並列在 warnings。",
    "務必先 dryRun=true 把要生成幾張、叫什麼名字講給使用者確認，再實際執行。",
    "只換文字，圖片與圖形照原樣複製。一個文字框內混了多種字級時，改寫後會統一成第一個字的格式。",
    "實際執行（非 dryRun）時：" + BACKUP_DOC,
  ].join("\n"),
  {
    source: z
      .object({
        mode: z.enum(["selection", "artboard"]).optional().describe("selection（預設）＝目前選取的物件；artboard＝某個工作區域裡的全部物件"),
        artboard: z.union([z.number().int().min(0), z.string()]).optional().describe("mode=artboard 時的索引或名稱"),
      })
      .optional(),
    csvPath: z.string().optional().describe("填好的 CSV 路徑。第一列是表頭（欄名）"),
    rows: z
      .array(z.record(z.string()))
      .optional()
      .describe("直接給資料列，每列是 { 欄名: 值 }。與 csvPath 二選一；兩個都給時以 csvPath 為準"),
    skipFirstRow: z.boolean().optional().describe("CSV 第一列資料是原卡片內容（card_scan 的範例列）時設 true 跳過它，預設 false"),
    nameTemplate: z
      .string()
      .optional()
      .describe("工作區域命名樣板，可用 {欄名}、{n}、{nn}（補零）。預設用第一個欄位的值"),
    emptyMeans: z
      .enum(["clear", "keep"])
      .optional()
      .describe("CSV 裡留空的格子怎麼處理：clear（預設）＝把該欄文字清空；keep＝保留版型上的原字"),
    layout: z
      .object({
        cols: z.number().int().min(1).optional().describe("每列排幾張；省略時自動排成接近正方形（上限 8 欄）"),
        gutter: z.number().min(0).optional().describe("卡片之間的間距（mm），預設 10"),
        groupGap: z.number().min(0).optional().describe("與現有工作區域之間留多少（mm），預設 20"),
      })
      .optional(),
    dryRun: z.boolean().optional().describe("true = 只試算並回報，完全不動 Illustrator。建議先跑一次"),
  },
  async ({ source, csvPath, rows, skipFirstRow, nameTemplate, emptyMeans, layout, dryRun }) => {
    let data = rows || [];
    if (csvPath) {
      const file = path.resolve(csvPath);
      if (!fs.existsSync(file)) return fail(`找不到 CSV：${file}`);
      try {
        const parsed = readCsvFile(file);
        if (parsed.rows.length === 0) return fail(`${file} 裡只有表頭，沒有資料列`);
        data = parsed.rows;
      } catch (e) {
        return fail(`CSV 讀不起來：${e.message}`);
      }
    }
    if (skipFirstRow) data = data.slice(1);
    if (data.length === 0) return fail("沒有資料列可以生成");
    if (data.length > 500) return fail(`一次最多 500 列（收到 ${data.length} 列）。請分批。`);

    try {
      const r = await runWithBackup(
        { action: "cardBuild", source, rows: data, nameTemplate, emptyMeans, layout, dryRun },
        300000,
        { enabled: !dryRun }
      );
      if (r.document) r.document = trimDoc(r.document);
      for (const k of ["preview", "names"]) {
        if (r[k] && r[k].length > 60) {
          r[`${k}Omitted`] = `另有 ${r[k].length - 60} 個未列出`;
          r[k] = r[k].slice(0, 60);
        }
      }
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "list_scripts",
  [
    "列出使用者現成的 Illustrator 指令碼（登錄在 scripts/registry.json）：用途、能不能無介面執行、參數、會不會改文件、作用對象、驗證狀態、檔案在不在、選單那份副本是否跟原始版一致。",
    "要跑 grid-guides、StampTexture、GlyphParts、CreateExpandedArtboards 這類現成工具前先看這個，不要自己重組 $.evalFile 指令。唯讀、不經 Illustrator。",
  ].join("\n"),
  {},
  async () => {
    try {
      return ok({ ok: true, registry: REGISTRY_PATH, scripts: listScripts() });
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "run_script",
  [
    "執行一支現成的 .jsx：給 name（list_scripts 的登錄名稱）或 path（絕對路徑），參數給 params。",
    "登錄過的：params 與 defaults 合併後放進指令碼約定的全域變數（例如 $.global.GRID_CONFIG），跑完一定還原，使用者之後從選單跑仍會開對話框。",
    "headless:false 的（CardTable）一律拒絕：只有 ScriptUI 視窗，送進去會鎖死通道 → 請使用者從「檔案 → 指令碼 → 其他指令碼…」自己跑（回傳 hint 有路徑）。",
    "create-expanded-artboards（1.2.1 起可無介面）：先選好物件，params 給 unit（必填）＋distance 或 top/right/bottom/left，每個選取物件建一塊四邊外擴的工作區域。",
    "沒登錄的檔：原始碼有 alert／new Window 等就拒絕；確定有無介面模式時帶 configGlobal＋assumeHeadless:true。要「前面補 var OUT, DOC 再跑」的指令碼用 vars。",
    "指令碼多半作用在作用中文件的選取或作用中工作區域：先確認作用中文件（看 fullName）、選好物件。",
    "編碼：檔案讀進 node 再送，有沒有 BOM 中文都正確。會改文件的預設先備份：" + BACKUP_DOC,
    "逾時預設照登錄（多半 60～300 秒），最長 600；逾時不等於失敗，指令碼可能還在跑，先讀狀態不要重送。同時只能跑一支。",
  ].join("\n"),
  {
    name: z.string().optional().describe("登錄名稱（list_scripts 的 name），例如 grid-guides、stamp-texture、glyph-parts、create-expanded-artboards"),
    path: z.string().optional().describe("沒登錄的 .jsx 絕對路徑（~ 開頭也可以）；與 name 二選一"),
    params: z.record(z.any()).optional().describe("設定物件；登錄過的指令碼看 list_scripts 的 params／defaults"),
    timeoutSeconds: z.number().int().min(5).max(600).optional().describe("逾時秒數，預設照登錄，最長 600"),
    backup: z.boolean().optional().describe("執行前備份作用中文件；預設：會改文件的指令碼 true"),
    configGlobal: z.string().optional().describe("沒登錄的指令碼：params 要放進哪個全域變數（例如 XXX_CONFIG）"),
    vars: z.record(z.any()).optional().describe("指令碼執行前先宣告的變數，例如 { OUT: \"/路徑\", DOC: \"logo.ai\" }；給專案 _tools 那類「前面補 var 再跑」的指令碼用"),
    assumeHeadless: z.boolean().optional().describe("沒登錄、原始碼裡有對話框呼叫，但你已讀過程式碼、確認在給定設定下不會開任何視窗時才設 true"),
    prepressConfig: z.string().optional().describe("print-prepress 類指令碼用的 config.json 路徑，預設 print-prepress 資料夾裡的 config.json"),
  },
  async (args) => {
    try {
      const r = await runScript(args);
      return r.ok ? ok(r) : { ...ok(r), isError: true };
    } catch (e) {
      return fail(e.message);
    }
  }
);

mcp.tool(
  "execute_jsx",
  [
    "逃生門：在 Illustrator 執行任意 ExtendScript（Illustrator 版 JavaScript，非 UXP）。",
    "上面的工具做不到的事才用；程式碼最後一個運算式會被轉成字串回傳。",
    "注意：ExtendScript 沒有原生 JSON 物件，要回結構化資料請自己組字串。",
    "不可以呼叫 alert()／confirm()／prompt()、new Window()、openDialog() 這類會開視窗的函式：",
    "對話框會擋住整條通道直到有人手動關閉，所以送出前就會被拒絕（註解裡寫到不算）。",
    "執行期間 Illustrator 自己的警告視窗會被關掉（userInteractionLevel），結束後自動還原。",
    "預設會先備份作用中文件（只備份作用中那一份）：" + BACKUP_DOC + "純讀取的腳本請傳 backup:false。",
  ].join("\n"),
  {
    code: z.string().describe("要執行的 ExtendScript 程式碼"),
    timeoutSeconds: z.number().int().min(5).max(600).optional().describe("逾時秒數，預設 120"),
    backup: z
      .boolean()
      .optional()
      .describe("執行前先備份作用中文件，預設 true。純讀取、不改文件的腳本請設 false，省一次來回與磁碟空間"),
  },
  async ({ code, timeoutSeconds, backup }) => {
    const hits = findDialogCalls(code);
    if (hits.length) return fail(dialogCallError(hits));
    try {
      const r = await runWithBackup({ action: "raw", code }, (timeoutSeconds || 120) * 1000, {
        enabled: backup !== false,
      });
      return ok(r);
    } catch (e) {
      return fail(e.message);
    }
  }
);

// ---------------------------------------------------------------- 啟動

try {
  const removed = cleanupOldBackups();
  if (removed.length) log(`已清掉 ${removed.length} 個 30 天以上的舊備份`);
} catch (e) {
  log(`清理舊備份失敗：${e.message}`);
}

const transport = new StdioServerTransport();
await mcp.connect(transport);
log(`已啟動 v${SERVER_VERSION}（目標 app：${APP_ID}）`);
