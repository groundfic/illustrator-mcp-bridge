/*
  run_script 的實測（需要 Illustrator）。全部在自己新建的暫存文件上做，跑完不存檔關掉。
  1. 編碼：沒有 BOM 的測試 .jsx（中文字串、中文圖層名、中文參數）經 run_script 不亂碼；對照 $.evalFile 會亂碼
  2. 範圍隔離：指令碼頂層宣告 J、i、LEAK 不會弄壞引擎，也不會殘留在 $.global；設定全域變數跑完會還原
  3. 拒絕：登錄為 headless:false 的、沒登錄但有 alert 的、用 #include 的，都不會送進 Illustrator
  4. 現成指令碼：grid-guides、stamp-texture、glyph-parts、create-expanded-artboards 在暫存文件上跑（無介面模式），設定變數跑完清掉
  5. print-prepress 的 ai-cover-finish：用暫存設定檔在暫存封面上跑一次（複本與 PDF 寫在測試資料夾）
  測試檔與存檔都放在 AI_TEST_DIR（預設 $TMPDIR/illustrator-bridge-test/）。
*/
import fs from "fs";
import { runScript, readScriptSource, prepareSource, loadRegistry, expandHome } from "../src/scripts.js";
import { runJsx } from "../src/runner.js";
import { check, finish, raw, q, openTestDoc, restoreActive, closeTestDocs, scratchFile, SCRATCH_AI } from "./_testdoc.js";
import { makePng, makeCmykTiff } from "./_testimg.js";

fs.mkdirSync(SCRATCH_AI, { recursive: true });

// 沒有 BOM 的測試指令碼：頂層宣告 J、i、LEAK（故意撞引擎的名字），讀 $.global.AIB_TEST_CONFIG
const NOBOM = scratchFile("測試指令碼-無BOM.jsx");
const BODY = `#target illustrator
// 測試用：中文字串、中文圖層名、設定參數
var LEAK = "應該留在函式範圍";
function J(x) { return "使用者自己的 J：" + x; }
var cfg = $.global.AIB_TEST_CONFIG || {};
var doc = app.activeDocument;
var lay = doc.layers.add();
lay.name = "中文圖層（測試）" + (cfg.suffix || "");
var t = lay.textFrames.add();
t.contents = "繁體中文：臺灣、檔案、資料夾 — " + (cfg.word || "");
for (var i = 0; i < 3; i++) {}
J("回傳") + "｜" + lay.name + "｜i=" + i;
`;
fs.writeFileSync(NOBOM, BODY, "utf8");
const WITHBOM = scratchFile("測試指令碼-有BOM.jsx");
fs.writeFileSync(WITHBOM, "﻿" + BODY, "utf8");
// $.evalFile 對沒有 BOM 的檔是看開頭猜編碼：開頭就有中文會猜對，前面一大段都是 ASCII 就會當成非 UTF-8 → 亂碼
const PROBE_EARLY = scratchFile("evalfile-中文在前.jsx");
fs.writeFileSync(PROBE_EARLY, `"中文測試字串"`, "utf8");
const PROBE = scratchFile("evalfile-ASCII在前.jsx");
fs.writeFileSync(PROBE, "var a = 1;\n".repeat(200) + `"中文測試字串"`, "utf8");
const ALERTY = scratchFile("會開視窗.jsx");
fs.writeFileSync(ALERTY, `alert("嗨");\nvar w = new Window("dialog");`, "utf8");
const INCL = scratchFile("用include.jsx");
fs.writeFileSync(INCL, `#include "lib.jsx"\n1;`, "utf8");

const g = async (name) => raw(`String(typeof $.global[${q(name)}])`);

console.log("\n──── 1～2. 編碼與範圍隔離（暫存文件）");
const TAG = "__SCRIPT_TEST__";
let before = await openTestDoc(TAG);
try {
  const expectName = "中文圖層（測試）甲";
  const r = await runScript({ path: NOBOM, configGlobal: "AIB_TEST_CONFIG", params: { suffix: "甲", word: "參數傳進來了" } });
  console.log("  " + JSON.stringify({ ok: r.ok, result: r.result, encoding: r.encoding, ms: r.elapsedMs, error: r.error }));
  check("沒 BOM 的檔：回傳中文正確", r.ok && r.result === `使用者自己的 J：回傳｜${expectName}｜i=3`, r.result);
  check("編碼標示「沒有 BOM」並附說明", /沒有 BOM/.test(r.encoding) && !!r.encodingNote);
  const back = await raw(`(function(){ var d = app.activeDocument; return escape(d.layers[0].name) + "|" + escape(d.layers[0].textFrames[0].contents); })()`);
  const [ln, tc] = back.split("|").map((s) => unescape(s));
  check("Illustrator 裡的圖層名是正確中文", ln === expectName, ln);
  check("文字框內容是正確中文（含參數）", tc === "繁體中文：臺灣、檔案、資料夾 — 參數傳進來了", tc);
  check("設定變數跑完已還原", r.configCleared === true && (await g("AIB_TEST_CONFIG")) === "undefined");
  check("頂層 var LEAK 沒有留在 $.global", (await g("LEAK")) === "undefined");
  check("頂層 function J 沒有弄壞引擎（之後的呼叫正常）", (await raw(`"engine ok"`)) === "engine ok");
  check("未存檔的暫存文件不備份", r.backup === null && r.backupInfo.skipped === "unsaved", JSON.stringify(r.backupInfo));

  const r2 = await runScript({ path: WITHBOM, configGlobal: "AIB_TEST_CONFIG", params: { suffix: "乙" } });
  check("有 BOM 的檔：結果一樣正確", r2.ok && r2.result.includes("中文圖層（測試）乙") && /有 BOM/.test(r2.encoding), r2.result);

  // 對照組：$.evalFile 直接讀沒有 BOM 的檔
  const ev0 = await raw(`$.evalFile(new File(${q(PROBE_EARLY)}))`);
  const ev = await raw(`$.evalFile(new File(${q(PROBE)}))`);
  console.log(`  對照：$.evalFile 中文在開頭 → ${JSON.stringify(ev0)}；前 200 行都是 ASCII → ${JSON.stringify(ev)}`);
  check("對照：$.evalFile 讀「前段全 ASCII、沒 BOM」的檔中文會亂碼（所以 run_script 不用它）", ev !== "中文測試字串");
  const viaRun = await runScript({ path: PROBE, backup: false });
  check("同一個檔經 run_script 正確", viaRun.ok && viaRun.result === "中文測試字串", viaRun.result);

  const VARS = scratchFile("用頂層變數.jsx");
  fs.writeFileSync(VARS, "// 仿專案 _tools：前面補 var OUT, DOC 再跑\nOUT + \"｜\" + DOC.n + \"｜\" + typeof __aibPrelude;", "utf8");
  const rv = await runScript({ path: VARS, vars: { OUT: "/輸出/資料夾", DOC: { n: 3 } }, backup: false });
  check("vars：指令碼讀得到補上的變數", rv.ok && rv.result.startsWith("/輸出/資料夾｜3｜"), rv.result || rv.error);
  check("vars 沒有留在 $.global", (await g("OUT")) === "undefined");
  const badVar = await runScript({ path: VARS, vars: { "a-b": 1 } });
  check("vars 名稱不合法 → 擋下", !badVar.ok && /不是合法/.test(badVar.error));

  console.log("\n──── 3. 拒絕（不送進 Illustrator）");
  const a = await runScript({ path: ALERTY });
  check("沒登錄、有 alert／new Window → 拒絕", !a.ok && a.refused && /alert\(\)/.test(a.error) && /new Window/.test(a.error), a.error);
  const inc = await runScript({ path: INCL });
  check("#include → 拒絕", !inc.ok && inc.refused && /#include/.test(inc.error));
  for (const n of ["card-table"]) {
    const x = await runScript({ name: n });
    check(`${n}（headless:false）→ 拒絕並附選單路徑`, !x.ok && x.refused && /其他指令碼/.test(x.hint), x.hint);
  }
  const ct = await runScript({ path: "~/Documents/Illustrator-Scripts/CardTable.jsx" });
  check("用路徑指到選單副本也認得是登錄過的 → 拒絕", !ct.ok && ct.refused && ct.name === "card-table");
  const nf = await runScript({ path: scratchFile("不存在.jsx") });
  check("檔案不存在 → 清楚的錯誤", !nf.ok && /找不到檔案/.test(nf.error), nf.error);
  const nn = await runScript({ name: "沒有這支" });
  check("名稱沒登錄 → 列出可用名稱", !nn.ok && /grid-guides/.test(nn.error));
} finally {
  await restoreActive(TAG, before);
}

console.log("\n──── 4a. grid-guides");
before = await openTestDoc(TAG);
try {
  const r = await runScript({ name: "grid-guides", params: { cols: 3, rows: 2 } });
  console.log("  " + JSON.stringify({ ok: r.ok, result: r.result, ms: r.elapsedMs, error: r.error }));
  check("grid-guides 成功", r.ok && /已產生：網格參考線 \d+ 條、基線 \d+ 條/.test(r.result), r.error || "");
  check("參數合併：defaults＋cols:3", r.configSent.cols === 3 && r.configSent.mTop === 20);
  const layers = await raw(`(function(){ var d = app.activeDocument, o = []; for (var i = 0; i < d.layers.length; i++) o.push(escape(d.layers[i].name)); return o.join(","); })()`);
  const ls = layers.split(",").map(unescape);
  check("建出「網格參考線」「基線網格」圖層", ls.includes("網格參考線") && ls.includes("基線網格"), ls.join("、"));
  check("GRID_CONFIG 跑完已清掉（下次從選單跑會開對話框）", (await g("GRID_CONFIG")) === "undefined");
  const bad = await runScript({ name: "grid-guides", params: { mTop: 200, mBottom: 200 } });
  check("指令碼回 error: → ok:false", !bad.ok && /邊距過大/.test(bad.error), bad.error);
} finally {
  await restoreActive(TAG, before);
}

console.log("\n──── 4b. stamp-texture");
before = await openTestDoc(TAG, {
  body: `var r = d.layers[0].pathItems.rectangle(700, 100, 150, 100); r.name = "色塊"; r.stroked = false; d.selection = null; r.selected = true;`,
});
try {
  const r = await runScript({ name: "stamp-texture", params: { preset: 0, seed: 3 } });
  console.log("  " + JSON.stringify({ ok: r.ok, result: r.result, ms: r.elapsedMs, error: r.error }));
  check("stamp-texture 成功", r.ok && !/^error/.test(r.result || ""), r.error || r.result);
  // 處理後的複本沿用原名，是複合路徑；原件留在原位、隱藏
  const st = await raw(`(function(){ var L = app.activeDocument.layers[0], o = []; for (var i = 0; i < L.pageItems.length; i++) o.push(L.pageItems[i].typename + ":" + L.pageItems[i].hidden); return o.join(","); })()`);
  check("原件隱藏、上面多了處理後的複合路徑", st === "CompoundPathItem:false,PathItem:true", st);
  check("STAMP_CONFIG 已清掉", (await g("STAMP_CONFIG")) === "undefined");
  await raw(`app.activeDocument.selection = null; "ok"`);
  const none = await runScript({ name: "stamp-texture" });
  check("沒選取 → ok:false 並說明", !none.ok && /請先選取/.test(none.error), none.error);
} finally {
  await restoreActive(TAG, before);
}

console.log("\n──── 4c. glyph-parts");
before = await openTestDoc(TAG, {
  body: `
    var t = d.layers[0].textFrames.add(); t.contents = "口H"; t.textRange.characterAttributes.size = 120;
    t.position = [100, 700];
    var g = t.createOutline(); d.selection = null; g.selected = true;`,
});
try {
  const r = await runScript({ name: "glyph-parts", params: { style: "color", serifs: false } });
  console.log("  " + JSON.stringify({ ok: r.ok, result: (r.result || "").slice(0, 120), ms: r.elapsedMs, error: r.error }));
  check("glyph-parts 成功（glyphs=2）", r.ok && /^glyphs=2 parts=\d+/.test(r.result || ""), r.error || r.result);
  check("GLYPH_PARTS_CONFIG 已清掉", r.configCleared === true && (await g("GLYPH_PARTS_CONFIG")) === "undefined");
  await raw(`app.activeDocument.selection = null; "ok"`);
  const none = await runScript({ name: "glyph-parts" });
  check("沒選取 → 指令碼丟例外，回 ok:false", !none.ok && /請先選取/.test(none.error), none.error);
} finally {
  await restoreActive(TAG, before);
}

console.log("\n──── 4d. create-expanded-artboards");
{
  const MM = 2.83464566929134;
  const FILE = expandHome(loadRegistry()["create-expanded-artboards"].path);
  const near = (a, b) => Math.abs(a - b) < 0.02;
  // 甲：40×30mm 沒有筆畫；乙：群組（兩個矩形，整體 60×20mm）
  before = await openTestDoc(TAG, {
    body: `
      var MM = ${MM}, A = d.artboards[0].artboardRect, L = d.layers[0];
      var a = L.pathItems.rectangle(A[1] - 20 * MM, A[0] + 20 * MM, 40 * MM, 30 * MM); a.name = "甲方塊（測試）"; a.stroked = false;
      var g = L.groupItems.add(); g.name = "群組乙";
      var g1 = g.pathItems.rectangle(A[1] - 100 * MM, A[0] + 20 * MM, 20 * MM, 20 * MM); g1.stroked = false;
      var g2 = g.pathItems.rectangle(A[1] - 110 * MM, A[0] + 60 * MM, 20 * MM, 10 * MM); g2.stroked = false;
      d.selection = null;`,
  });
  // 讀回新工作區域：名稱（escape 過）、寬高 pt、與對應物件 visibleBounds 的四邊差 pt
  const boards = async () => {
    const s = await raw(`(function(){ var d = app.activeDocument, o = [];
      for (var i = 1; i < d.artboards.length; i++) { var r = d.artboards[i].artboardRect;
        o.push(escape(d.artboards[i].name) + "~" + [r[0], r[1], r[2], r[3]].join("~")); }
      return o.join("|"); })()`);
    return s ? s.split("|").map((x) => { const p = x.split("~"); return { name: unescape(p[0]), r: p.slice(1).map(Number) }; }) : [];
  };
  const vb = async (name) => (await raw(`app.activeDocument.pageItems.getByName(${q(name)}).visibleBounds.join("~")`)).split("~").map(Number);
  const select = (names) => raw(`(function(){ var d = app.activeDocument; d.selection = null;
      var n = ${JSON.stringify(names).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))};
      for (var i = 0; i < n.length; i++) d.pageItems.getByName(n[i]).selected = true; return String(d.selection.length); })()`);
  try {
    // (1) 先用最直接的方式送（prelude 設全域變數，不經 run_script 的還原），確認指令碼自己會清掉設定；沒選取 → 丟例外
    const src = prepareSource(readScriptSource(FILE).source).source;
    const r0 = await runJsx({ action: "script", prelude: `$.global.EXPAND_AB_CONFIG = { unit: "mm", distance: 5 };`, source: src }, 30000);
    check("沒選取：丟例外、訊息是正確中文（不開視窗）", !r0.ok && /請先在畫布上選取至少一個物件！/.test(r0.error || ""), r0.error);
    check("指令碼讀完自己清掉 EXPAND_AB_CONFIG", (await g("EXPAND_AB_CONFIG")) === "undefined");
    check("檔案開頭有 UTF-8 BOM", fs.readFileSync(FILE).subarray(0, 3).toString("hex") === "efbbbf");
    // (2) 像從選單跑一樣用 $.evalFile 讀檔（看 BOM 決定編碼）：中文錯誤訊息不亂碼
    const ev = await raw(`(function(){ app.activeDocument.selection = null; $.global.EXPAND_AB_CONFIG = { unit: "mm", distance: 5 };
      try { $.evalFile(File(${q(FILE)})); return "沒有丟例外"; } catch (e) { return escape(e.message); } })()`);
    check("$.evalFile 讀檔：中文訊息正確（BOM 生效）", unescape(ev) === "請先在畫布上選取至少一個物件！", unescape(ev));
    check("$.evalFile 之後設定也清掉了", (await g("EXPAND_AB_CONFIG")) === "undefined");
    // (3) run_script：沒選取 → ok:false、清楚的錯誤
    const none = await runScript({ name: "create-expanded-artboards", params: { unit: "mm", distance: 5 } });
    check("run_script 沒選取 → ok:false 並說明", !none.ok && /請先在畫布上選取/.test(none.error || ""), none.error);
    // (4) mm、個別設定：甲＋群組乙
    check("（前提）選了 2 個", (await select(["甲方塊（測試）", "群組乙"])) === "2");
    const r1 = await runScript({ name: "create-expanded-artboards", params: { unit: "mm", top: 5, right: 10, bottom: 15, left: 20 } });
    console.log("  " + JSON.stringify({ ok: r1.ok, result: r1.result, ms: r1.elapsedMs, error: r1.error }));
    check("mm 個別設定：成功、建 2 個", r1.ok && /已建立 2 個工作區域/.test(r1.result || ""), r1.error || r1.result);
    let b = await boards();
    const va = await vb("甲方塊（測試）"), vg = await vb("群組乙");
    const ba = b.find((x) => x.name === "甲方塊（測試）"), bg = b.find((x) => x.name === "群組乙");
    check("工作區域以物件中文名稱命名", !!ba && !!bg, b.map((x) => x.name).join("、"));
    const wmm = (x) => Math.round((x.r[2] - x.r[0]) / MM * 100) / 100, hmm = (x) => Math.round((x.r[1] - x.r[3]) / MM * 100) / 100;
    console.log(`  甲：${wmm(ba)}×${hmm(ba)}mm（物件 40×30）　群組乙：${wmm(bg)}×${hmm(bg)}mm（物件 60×20）`);
    check("甲：70×50mm＝物件 40×30＋左右 20/10、上下 5/15", near(wmm(ba), 70) && near(hmm(ba), 50));
    check("甲：四邊各自對齊（左 −20、上 +5、右 +10、下 −15 mm）",
          near(ba.r[0], va[0] - 20 * MM) && near(ba.r[1], va[1] + 5 * MM) && near(ba.r[2], va[2] + 10 * MM) && near(ba.r[3], va[3] - 15 * MM), JSON.stringify(ba.r));
    check("群組乙：以群組整體算 90×40mm", near(wmm(bg), 90) && near(hmm(bg), 40) && near(bg.r[0], vg[0] - 20 * MM));
    check("run_script 的設定也還原了", r1.configCleared === true && (await g("EXPAND_AB_CONFIG")) === "undefined");
    // (5) px、四邊均等：只選甲
    await select(["甲方塊（測試）"]);
    const r2 = await runScript({ name: "create-expanded-artboards", params: { unit: "px", distance: 12, nameArtboards: true } });
    check("px 均等：成功、建 1 個", r2.ok && /已建立 1 個工作區域/.test(r2.result || ""), r2.error || r2.result);
    b = await boards();
    const bp = b[b.length - 1];
    console.log(`  甲（px）：${Math.round((bp.r[2] - bp.r[0]) * 100) / 100}×${Math.round((bp.r[1] - bp.r[3]) * 100) / 100}pt（物件 ${Math.round((va[2] - va[0]) * 100) / 100}×${Math.round((va[1] - va[3]) * 100) / 100}pt）`);
    check("甲：寬高＝物件＋24px（四邊各 12px）", near(bp.r[2] - bp.r[0], va[2] - va[0] + 24) && near(bp.r[1] - bp.r[3], va[1] - va[3] + 24) && near(bp.r[0], va[0] - 12));
    // (6) 沒給 unit → 錯誤、不建
    const n0 = b.length;
    const r3 = await runScript({ name: "create-expanded-artboards", params: { distance: 5 } });
    check("沒給 unit → ok:false、說明可用單位", !r3.ok && /unit 要是 px／mm／cm／in／pt／pica/.test(r3.error || ""), r3.error);
    const r4 = await runScript({ name: "create-expanded-artboards", params: { unit: "mm", top: 5 } });
    check("個別設定少給邊 → ok:false「右方」", !r4.ok && /「右方」請輸入 0 或正數/.test(r4.error || ""), r4.error);
    check("錯誤時沒有多建工作區域", (await boards()).length === n0);
    check("最後 EXPAND_AB_CONFIG 是 undefined（下次從選單跑會開對話框）", (await g("EXPAND_AB_CONFIG")) === "undefined");
  } finally {
    await restoreActive(TAG, before);
  }
}

console.log("\n──── 5. ai-cover-finish（print-prepress，暫存設定檔）");
const TAG5 = "__SCRIPT_COVER__";
const COVER = scratchFile("cover-src.ai");
const OUT = scratchFile("cover-out");
const CONF = scratchFile("prepress-config.json");
const TIF = makeCmykTiff(makePng(scratchFile("cover-img.png"), 300, 300, 300), scratchFile("cover-img.tif"));
fs.writeFileSync(CONF, JSON.stringify({
  files: { coverImages: "embed", autoSave: false },
  cover: { bleedMM: 3, pdfPreset: "", marks: "japanese", outlineText: true },
}));
for (const f of [OUT + ".ai", OUT + ".pdf"]) { try { fs.unlinkSync(f); } catch {} }
before = await openTestDoc(TAG5, {
  body: `
    var t = d.layers[0].textFrames.add(); t.contents = "封面標題"; t.position = [100, 700];
    var p = d.layers[0].placedItems.add(); p.file = new File(${q(TIF)}); p.position = [100, 500];
    d.saveAs(new File(${q(COVER)}), new IllustratorSaveOptions());`,
});
try {
  const r = await runScript({ name: "ai-cover-finish", prepressConfig: CONF, params: { source: COVER, out: OUT } });
  console.log("  " + JSON.stringify({ ok: r.ok, result: r.result, ms: r.elapsedMs, error: r.error }));
  check("ai-cover-finish 成功", r.ok && r.result && r.result.ok === true, r.error || "");
  check("文字轉外框 1、嵌入 1、沒有殘留連結", r.result && r.result.outlinedText === 1 && r.result.embedded === 1 && r.result.stillLinked === 0);
  check("出血進位成整數 pt（3mm → 3.18mm）", r.result && r.result.bleedMM === 3.18, r.result && String(r.result.bleedMM));
  check("PDF 與 .ai 複本都寫出來", fs.existsSync(OUT + ".pdf") && fs.existsSync(OUT + ".ai"));
  check("不改作用中文件所以預設不備份", r.backupInfo && r.backupInfo.skipped === "disabled");
  const noConf = await runScript({ name: "ai-cover-finish", prepressConfig: scratchFile("沒有這個.json"), params: {} });
  check("沒有設定檔 → 清楚的錯誤", !noConf.ok && /setup_server\.py/.test(noConf.error));
} finally {
  // 指令碼會把複本留著開著、變成作用中文件：複本的第一個工作區域也叫 TAG5，一起關掉
  await closeTestDocs(TAG5);
  await restoreActive(TAG5, before);
}

finish();
