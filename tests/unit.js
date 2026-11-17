/*
  node 端邏輯的單元測試：不需要 Illustrator，隨時可跑。
    node tests/unit.js
  涵蓋：對話框偵測、備份去重與清理、截圖裁切參數換算、名稱清洗。
  暫存檔一律放在系統暫存資料夾下本測試自己建立的資料夾裡，逐一以明確路徑刪除。
*/
import fs from "fs";
import os from "os";
import path from "path";
import { findDialogCalls, stripComments } from "../src/guard.js";
import { backupBeforeChange, cleanupOldBackups, stampOf, parseStamp } from "../src/backup.js";
import { cropPixels, planScale } from "../src/snapshot.js";
import { classifyLinks, summarize } from "../src/check.js";
import { readScriptSource, prepareSource, resolveScript, listScripts, loadRegistry, runScript, expandHome } from "../src/scripts.js";

let failed = 0;
const check = (t, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${t}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ 對話框偵測
console.log("\n──── 對話框偵測");
const blocked = [
  ['alert("x")', "alert()"],
  ["confirm ('x')", "confirm()"],
  ["var s = prompt('名稱', '')", "prompt()"],
  ["$.global.alert(1)", "alert()"],
  ["var w = new Window('dialog');", "new Window()（ScriptUI 視窗）"],
  ["var f = File.openDialog('選檔');", "openDialog()（檔案選擇對話框）"],
  ["Folder.selectDialog()", "selectDialog()（檔案選擇對話框）"],
  ["var c = 'alert(1)'; eval(c)", "alert()"], // 字串裡的也擋
  ["/* 註解 */ alert(1)", "alert()"],
];
for (const [code, label] of blocked) {
  const hits = findDialogCalls(code);
  check(`擋下：${code}`, hits.includes(label), hits.join("、"));
}
const allowed = [
  "// 不要用 alert()\n1+1",
  "/* confirm(x) 會鎖死 */ app.activeDocument.name",
  "var alerted = true; var prompter = 1;",
  "var s = 'http://example.com'; s", // 字串裡的 // 不是註解
  "doc.artboards[0].name",
  "var myWindow = 1; myWindow",
];
for (const code of allowed) check(`放行：${code.replace(/\n/g, "⏎")}`, findDialogCalls(code).length === 0, findDialogCalls(code).join("、"));
check("字串裡的 // 之後還是會檢查", findDialogCalls("var u = 'http://x'; alert(u)").includes("alert()"));
check("stripComments 保留換行數", stripComments("a\n/* x\ny */\nb").split("\n").length === 4);

// ------------------------------------------------------------ 備份
console.log("\n──── 備份去重與清理");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "aib-unit-"));
const made = []; // 本測試建立的所有檔案，最後逐一刪除
const BK = path.join(root, "backup");
const SRC = path.join(root, "客戶檔（定稿）.ai");
fs.writeFileSync(SRC, "AI-1"); made.push(SRC);

const T0 = new Date(2026, 10, 15, 14, 3, 22).getTime();
check("時間戳記格式", stampOf(T0) === "2026-11-15T14-03-22", stampOf(T0));
check("戳記可解析回同一時間", parseStamp(stampOf(T0) + "-x.ai") === T0);
check("非本模組檔名不解析", parseStamp("index.json") === null && parseStamp("2026-11-15-x.ai") === null);

const b1 = backupBeforeChange(SRC, { dir: BK, now: T0 });
check("第一次備份", !!b1.backup && fs.existsSync(b1.backup) && !b1.reused, path.basename(b1.backup || ""));
check("備份檔名保留全形括號原檔名", path.basename(b1.backup) === "2026-11-15T14-03-22-客戶檔（定稿）.ai");
check("備份內容正確", fs.readFileSync(b1.backup, "utf8") === "AI-1");

fs.writeFileSync(SRC, "AI-2-changed");
const b2 = backupBeforeChange(SRC, { dir: BK, now: T0 + 5 * 60e3 });
check("10 分鐘內：即使檔案變了也沿用", b2.reused && b2.backup === b1.backup, b2.reason);

const b3 = backupBeforeChange(SRC, { dir: BK, now: T0 + 11 * 60e3 });
check("超過 10 分鐘且檔案有變：重新備份", !b3.reused && b3.backup !== b1.backup && fs.readFileSync(b3.backup, "utf8") === "AI-2-changed");

const b4 = backupBeforeChange(SRC, { dir: BK, now: T0 + 60 * 60e3 });
check("超過 10 分鐘但檔案沒變：沿用", b4.reused && b4.backup === b3.backup, b4.reason);

const OTHER = path.join(root, "另一個.ai");
fs.writeFileSync(OTHER, "B"); made.push(OTHER);
const b5 = backupBeforeChange(OTHER, { dir: BK, now: T0 + 60 * 60e3 });
check("不同檔案各自備份", !b5.reused && !!b5.backup);

const big = backupBeforeChange(SRC, { dir: BK, now: T0 + 2 * 3600e3, maxBytes: 4 });
check("超過大小上限：略過並給 warning", big.backup === null && big.skipped === "tooLarge" && /超過自動備份上限/.test(big.warning));

check("沒存過檔：不備份、不報錯", eq(backupBeforeChange(null, { dir: BK }), { backup: null, reused: false, skipped: "unsaved" }));
const miss = backupBeforeChange(path.join(root, "不存在.ai"), { dir: BK });
check("路徑不存在：warning 不丟例外", miss.backup === null && miss.skipped === "missing" && !!miss.warning);

// 清理：做一個 31 天前的假備份與一個不認得格式的檔案
const OLD = path.join(BK, stampOf(T0 - 31 * 86400e3) + "-舊.ai");
const STRANGER = path.join(BK, "使用者自己放的.ai");
fs.writeFileSync(OLD, "old");
fs.writeFileSync(STRANGER, "keep");
const removed = cleanupOldBackups({ dir: BK, now: T0 + 60 * 60e3 });
check("清掉 30 天以上的舊備份", removed.length === 1 && !fs.existsSync(OLD), removed.join("、"));
check("近期備份留著", fs.existsSync(b1.backup) && fs.existsSync(b3.backup));
check("不是本模組格式的檔案不動", fs.existsSync(STRANGER));
const removed2 = cleanupOldBackups({ dir: BK, now: T0 + 40 * 86400e3 });
check("40 天後近期那批也清掉", removed2.length === 3 && !fs.existsSync(b1.backup), removed2.length + " 個");
const idx = JSON.parse(fs.readFileSync(path.join(BK, "index.json"), "utf8"));
check("索引裡失效的紀錄被拿掉", Object.keys(idx).length === 0);
const b6 = backupBeforeChange(SRC, { dir: BK, now: T0 + 40 * 86400e3 });
check("舊備份被清掉後會重新備份", !b6.reused && fs.existsSync(b6.backup));
check("不存在的資料夾清理不報錯", eq(cleanupOldBackups({ dir: path.join(root, "nope") }), []));

// ------------------------------------------------------------ 截圖換算
console.log("\n──── 截圖裁切與倍率換算");
// A4 匯出成 848×1200
const c1 = cropPixels({ x: 20, y: 30, w: 40, h: 40 }, 210, 297, 848, 1200);
check("mm → px 換算", c1.x === Math.floor(20 * 848 / 210) && c1.y === Math.floor(30 * 1200 / 297) && c1.w === Math.round(40 * 848 / 210),
      JSON.stringify(c1));
check("沒超出不標 clamped", c1.clamped === false);
const c2 = cropPixels({ x: -10, y: 280, w: 50, h: 100 }, 210, 297, 848, 1200);
check("超出左緣與下緣會被夾住", c2.clamped && c2.x === 0 && c2.mm.w === 40 && c2.mm.h === 17 && c2.y + c2.h <= 1200, JSON.stringify(c2));
check("完全在外面回 error", !!cropPixels({ x: 300, y: 0, w: 10, h: 10 }, 210, 297, 848, 1200).error);
check("寬高 0 回 error", !!cropPixels({ x: 0, y: 0, w: 0, h: 10 }, 210, 297, 848, 1200).error);
check("非數字回 error", !!cropPixels({ x: "a", y: 0, w: 1, h: 1 }, 210, 297, 848, 1200).error);
const full = cropPixels({ x: 0, y: 0, w: 210, h: 297 }, 210, 297, 848, 1200);
check("整張裁切＝整張", full.x === 0 && full.y === 0 && full.w === 848 && full.h === 1200);

const MM = 2.83464566929134;
const p1 = planScale({ abWmm: 210, abHmm: 297, maxSize: 1200 });
check("整張：長邊 = maxSize", Math.abs(297 * MM * p1.scale / 100 - 1200) < 0.01 && p1.limits.length === 0, p1.scale.toFixed(2) + "%");
const p2 = planScale({ abWmm: 210, abHmm: 297, maxSize: 800, crop: { x: 20, y: 30, w: 40, h: 40 } });
check("裁切：以裁切範圍長邊放大", Math.abs(40 * MM * p2.scale / 100 - 800) < 0.01, p2.scale.toFixed(2) + "%");
const p3 = planScale({ abWmm: 210, abHmm: 297, maxSize: 4000, crop: { x: 0, y: 0, w: 2, h: 2 } });
check("倍率上限 776%", p3.scale <= 776 && p3.limits.length > 0, p3.limits.join("、"));
const p4 = planScale({ abWmm: 1000, abHmm: 1000, maxSize: 4000, crop: { x: 0, y: 0, w: 50, h: 50 } });
check("整張匯出長邊不超過 8000px", 1000 * MM * p4.scale / 100 <= 8000.01 && p4.limits.some((l) => /8000/.test(l)));

// ------------------------------------------------------------ 引擎裡的純函式（從 engine.jsx 切出來在 node 跑）
console.log("\n──── 名稱清洗與間距單位（engine.jsx 的純函式）");
const engineSrc = fs.readFileSync(new URL("../src/jsx/engine.jsx", import.meta.url), "utf8");
const grab = (name) => {
  const start = engineSrc.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`engine.jsx 裡找不到 ${name}`);
  let depth = 0, i = engineSrc.indexOf("{", start);
  for (; i < engineSrc.length; i++) {
    if (engineSrc[i] === "{") depth++;
    else if (engineSrc[i] === "}" && --depth === 0) break;
  }
  return engineSrc.slice(start, i + 1);
};
const fns = new Function(
  `var MM2PT = 2.83464566929134;\n${grab("toPt")}\n${grab("cleanName")}\n${grab("gapToPt")}\n${grab("createUnit")}\nreturn { toPt, cleanName, gapToPt, createUnit };`
)();
for (const n of ["活動圖框（公用模板）", "全形　空白", "斜線/冒號:名稱", "【主視覺】「A案」", "表情😀", "  前後空白  "]) {
  check(`名稱原樣：${n}`, fns.cleanName(n) === n);
}
check("換行／tab 換成一個空白", fns.cleanName("a\r\nb\tc") === "a b c", JSON.stringify(fns.cleanName("a\r\nb\tc")));
check("NUL 等控制字元移除", fns.cleanName("a\u0000b\u0007c") === "abc");
check("gutter 跟著 px", fns.gapToPt(40, "px", 10) === 40);
check("gutter 跟著 mm", Math.abs(fns.gapToPt(10, "mm", 10) - 28.3465) < 0.001);
check("沒給 gutter：預設 mm", Math.abs(fns.gapToPt(undefined, "px", 10) - 28.3465) < 0.001);
// 1.2.1：沒給 unit 時看目標文件色彩模式
const cu = (P, isNew, cs) => fns.createUnit(P, isNew, cs).unit;
check("有給 unit：照給的（RGB 文件也是）", cu({ unit: "mm" }, false, "DocumentColorSpace.RGB") === "mm" && fns.createUnit({ unit: "px" }, false, "DocumentColorSpace.CMYK").source === "有給 unit");
check("既有 CMYK → mm", cu({}, false, "DocumentColorSpace.CMYK") === "mm");
check("既有 RGB → px", cu({}, false, "DocumentColorSpace.RGB") === "px" && /文件是 RGB/.test(fns.createUnit({}, false, "DocumentColorSpace.RGB").source));
check("新建、沒給色彩模式 → CMYK → mm", cu({}, true, null) === "mm" && /CMYK（documentColorSpace 預設）/.test(fns.createUnit({}, true, null).source));
check("新建 RGB → px（不看作用中文件）", cu({ documentColorSpace: "RGB" }, true, "DocumentColorSpace.CMYK") === "px");
check("新建 CMYK → mm（不看作用中的 RGB 文件）", cu({ documentColorSpace: "CMYK" }, true, "DocumentColorSpace.RGB") === "mm");

// ------------------------------------------------------------ 印前檢查：連結圖分類與摘要
console.log("\n──── check_document 的連結分類與摘要");
const L = (o) => ({ kind: "連結", prints: true, missing: false, ...o });
const links = [
  L({ name: "遺失", missing: true }),
  L({ name: "低解析", effectivePPI: 150, colorSpace: "CMYK" }),
  L({ name: "RGB", effectivePPI: 300, colorSpace: "RGB" }),
  L({ name: "變形", effectivePPI: 300, colorSpace: "CMYK", distortion: { aspect: 1.25, skewDeg: 0 } }),
  L({ name: "隱藏的低解析RGB", effectivePPI: 72, colorSpace: "RGB", prints: false }),
  { kind: "嵌入", name: "嵌入Indexed", prints: true, effectivePPI: 400, colorSpace: "Indexed" },
];
const cl = classifyLinks(links, { isCMYK: true, minPPI: 300, limit: 10, wantLinks: true, wantColor: true, missingPaths: ["/x/a.png"] });
check("遺失 1（隱藏的也算）", cl.missingLinks.count === 1 && cl.missingLinks.level === "error" && cl.missingLinks.paths[0] === "/x/a.png");
check("低解析只算會印的", cl.lowRes.count === 1 && cl.lowRes.items[0].name === "低解析");
check("RGB 圖：RGB＋Indexed，隱藏的不算", cl.rgbImages.count === 2 && cl.rgbImages.level === "error");
check("變形 1", cl.distorted.count === 1 && cl.distorted.items[0].aspect === 1.25);
check("連結清單 5 連結 1 嵌入", cl.linkList.count === 6 && cl.linkList.linked === 5 && cl.linkList.embedded === 1);
const rgbDoc = classifyLinks(links, { isCMYK: false, minPPI: 300, limit: 10, wantLinks: true, wantColor: true });
check("RGB 文件不報 RGB 圖", !rgbDoc.rgbImages);
const onlyColor = classifyLinks(links, { isCMYK: true, minPPI: 300, limit: 10, wantLinks: false, wantColor: true });
check("only:[color] 只留 RGB 圖", Object.keys(onlyColor).join() === "rgbImages");
const lim = classifyLinks(links, { isCMYK: true, minPPI: 300, limit: 1, wantLinks: true, wantColor: true });
check("limit 只限制筆數、不限制 count", lim.rgbImages.items.length === 1 && lim.rgbImages.count === 2);
const sm = summarize({ liveText: { level: "info", count: 3, items: [] }, bleed: { level: "warn", count: 2, items: [] }, ...cl });
check("摘要依嚴重度排序", Object.keys(sm.report)[0] === "missingLinks" && Object.keys(sm.report).indexOf("bleed") < Object.keys(sm.report).indexOf("liveText"));
check("摘要計數", sm.summary.errors === 4 && sm.summary.warnings === 3 && sm.summary.byKind.liveText === 3, JSON.stringify(sm.summary));
check("每類有中文 label", sm.report.bleed.label === "貼齊裁切線卻沒延伸到出血");
check("沒有錯誤時的 verdict", summarize({ liveText: { level: "info", count: 1, items: [] } }).summary.verdict === "沒有找到錯誤或警告");

// ------------------------------------------------------------ run_script 的 node 端
console.log("\n──── run_script：編碼、前置處理、登錄");
const J1 = path.join(root, "有BOM.jsx"), J2 = path.join(root, "沒BOM.jsx"), J3 = path.join(root, "utf16.jsx"), J4 = path.join(root, "big5.jsx");
fs.writeFileSync(J1, "\uFEFF\"中文\""); made.push(J1);
fs.writeFileSync(J2, "\"中文\""); made.push(J2);
fs.writeFileSync(J3, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("\"中文\"", "utf16le")])); made.push(J3);
fs.writeFileSync(J4, Buffer.from([0x22, 0xa4, 0xa4, 0xa4, 0xe5, 0x22])); made.push(J4); // Big5 的「中文」
check("有 BOM：去掉 BOM", readScriptSource(J1).source === "\"中文\"" && /有 BOM/.test(readScriptSource(J1).encoding));
check("沒 BOM：照 UTF-8 讀並附說明", readScriptSource(J2).source === "\"中文\"" && !!readScriptSource(J2).encodingNote);
check("UTF-16LE（有 BOM）", readScriptSource(J3).source === "\"中文\"");
let big5Err = "";
try { readScriptSource(J4); } catch (e) { big5Err = e.message; }
check("不是 UTF-8 → 清楚的錯誤", /不是 UTF-8/.test(big5Err), big5Err);
const pre1 = prepareSource("#target illustrator\n#targetengine main\nvar x = 1;");
check("#target／#targetengine 改成註解、行數不變", pre1.source.split("\n")[0] === "//#target illustrator" && pre1.source.split("\n").length === 3);
check("#targetengine 視同有介面", pre1.dialogHits.some((h) => /targetengine/.test(h)));
check("#include → error", !!prepareSource('#include "a.jsx"\n1').error && !!prepareSource('  #includepath "x"\n1').error);
check("偵測 alert／new Window", prepareSource("alert(1); var w = new Window('dialog');").dialogHits.length === 2);
check("$.fileName → 警告", prepareSource("var f = File($.fileName);").warnings.length === 1);
check("~ 展開", expandHome("~/a.jsx") === path.join(os.homedir(), "a.jsx"));

const reg = loadRegistry();
for (const e of Object.values(reg)) {
  const okShape = e.headless === true
    ? (!!e.configGlobal || e.runner === "print-prepress") && !!e.params && !!e.headlessEvidence
    : e.headless === false && !!e.refuseReason && !!e.menuHint && !!e.headlessEvidence;
  check(`登錄 ${e.name}：欄位齊全`, okShape);
}
const listed = listScripts(reg);
// 登錄的 .jsx 沒有隨 repo 附上：檔案不在就略過，不算失敗
for (const s2 of listed) {
  if (s2.exists) check(`登錄 ${s2.name}：檔案存在`, true, s2.path);
  else console.log(`  ⏭️ 登錄 ${s2.name}：檔案不在，略過　${s2.path}`);
}
const st2 = listed.find((x) => x.name === "stamp-texture");
if (st2.exists && st2.menuCopy && st2.menuCopy.exists) check("list_scripts 比對選單副本是否一致", typeof st2.menuCopy.sameAsMain === "boolean", JSON.stringify(st2.menuCopy));
else console.log("  ⏭️ list_scripts 比對選單副本：檔案不在，略過");
check("路徑指到選單副本 → 認得登錄項目", resolveScript({ path: "~/Documents/Illustrator-Scripts/GlyphParts.jsx" }, reg).entry?.name === "glyph-parts");
check("相對路徑 → error", !!resolveScript({ path: "a.jsx" }, reg).error);
const refused = await runScript({ name: "card-table" }, { registry: reg, runBackup: async () => { throw new Error("不該送出"); } });
check("headless:false 不送出", refused.refused === true);

// 同時只跑一支：第一支卡住時第二支直接被擋
let release;
const slow = (payload) => new Promise((res) => { release = () => res({ ok: true, result: "done", ms: 1 }); });
const first = runScript({ path: J2, backup: false }, { registry: reg, runBackup: slow });
await new Promise((r) => setTimeout(r, 20));
const second = await runScript({ path: J2, backup: false }, { registry: reg, runBackup: slow });
check("同時第二支被擋下", !second.ok && /還沒回來/.test(second.error), second.error);
release();
const firstR = await first;
check("第一支照常完成", firstR.ok && firstR.result === "done");
let sent = null;
await runScript({ name: "grid-guides", params: { cols: 3 } }, { registry: reg, runBackup: async (pl, ms, o) => { sent = { pl, ms, o }; return { ok: true, result: "x", ms: 1 }; } });
check("送出的 payload：action script、設定與 defaults 合併、逾時照登錄、要備份",
      sent.pl.action === "script" && sent.pl.configGlobal === "GRID_CONFIG" && sent.pl.config.cols === 3 && sent.pl.config.mTop === 20 &&
      sent.ms === 60000 && sent.o.enabled === true);
check("送出的原始碼沒有 BOM", sent.pl.source.charCodeAt(0) !== 0xfeff);

// 收尾：逐一刪除本測試建立的檔案與資料夾
for (const f of fs.readdirSync(BK)) made.push(path.join(BK, f));
for (const f of made) { try { fs.unlinkSync(f); } catch {} }
try { fs.rmdirSync(BK); fs.rmdirSync(root); } catch (e) { console.log("  （暫存資料夾沒清乾淨：" + e.message + "）"); }

console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
process.exit(failed === 0 ? 0 : 1);
