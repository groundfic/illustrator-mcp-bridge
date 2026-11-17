/*
  CardTable.jsx 的核心邏輯實測（不含 ScriptUI 對話框）。
  從 jsx 抽出函式段，在一份另開的測試文件上跑完整流程，跑完關掉。
*/
import { runJsx } from "../src/runner.js";
import fs from "fs";
import os from "os";
import path from "path";

// CardTable.jsx 沒有隨 repo 附上；用環境變數 CARDTABLE_JSX 指到你自己的那份
const JSX = process.env.CARDTABLE_JSX || path.join(os.homedir(), "illustrator-scripts", "CardTable.jsx");
const TAG = "__CT_TEST__";
const SEP = "@@";
let failed = 0;
const check = (t, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${t}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};

const src = fs.readFileSync(JSX, "utf8").replace(/^﻿/, "");
const start = src.indexOf("function trim(s)");
const end = src.indexOf("// ============================================================ 介面");
if (start < 0 || end < 0) throw new Error("切不出核心函式段");
const core = src.slice(start, end);
console.log(`抽出核心函式 ${core.split("\n").length} 行（去掉 ScriptUI 的部分）`);

const raw = async (code, ms = 120000) => {
  const r = await runJsx({ action: "raw", code }, ms);
  if (!r.ok) throw new Error(r.error);
  return r.result;
};

await raw(`
  for (var i = app.documents.length - 1; i >= 0; i--) {
    var d = app.documents[i];
    if (d.artboards.length && d.artboards[0].name === "${TAG}") d.close(SaveOptions.DONOTSAVECHANGES);
  }
  "ok";
`);

const out = await raw(`
(function () {
  var MM2PT = 2.83464566929134;
${core}

  var R = [];
  function say(k, v) { R.push(k + "=" + v); }

  // ---- 建測試卡片：90×54mm，三個文字框，故意不照閱讀順序建立 ----
  var doc = app.documents.add(DocumentColorSpace.CMYK, 255.12, 153.07);
  doc.artboards[0].name = "${TAG}";
  var L = doc.layers[0];
  var AB = doc.artboards[0].artboardRect, TOP = AB[1];
  function mk(txt, nm, left, top, size) {
    var t = L.textFrames.add();
    t.contents = txt;
    t.position = [left, top];
    t.textRange.characterAttributes.size = size;
    if (nm) t.name = nm;
    return t;
  }
  mk("0912-345-678", null, 20, TOP - 110, 9);
  mk("\\u738b\\u5c0f\\u660e", "\\u59d3\\u540d", 20, TOP - 40, 18);
  mk("\\u884c\\u92b7\\u4f01\\u5283", null, 20, TOP - 70, 10);
  doc.selection = null;

  // ---- 1. 掃描 ----
  var s = getSource(doc, "artboard", 0);
  if (s.error) { say("ERR", s.error); return R.join("${SEP}"); }
  var fields = scanFields(s.items);
  var keys = [];
  for (var i = 0; i < fields.length; i++) keys.push(fields[i].key);
  say("keys", keys.join(","));
  say("from", fields[0].from + "," + fields[1].from);
  say("cardMM", pt2mm(s.rect[2] - s.rect[0]) + "x" + pt2mm(s.rect[1] - s.rect[3]));

  // ---- 2. CSV 寫出 ----
  var header = [], sample = {};
  for (i = 0; i < fields.length; i++) { header.push(fields[i].key); sample[fields[i].key] = fields[i].value; }
  var csv = buildCsv(header, [sample]);
  say("csvLines", csv.split("\\r\\n").length - 1);
  say("csvHead", csv.split("\\r\\n")[0]);

  // ---- 3. 模擬 AI 補完後讀回（含逗號、留空）----
  var aiCsv = csv +
    "\\u674e\\u7f8e\\u83ef,\\u8a2d\\u8a08\\u7e3d\\u76e3,0987-654-321\\r\\n" +
    "\\u9673\\u5927\\u6587,\\"\\u696d\\u52d9,\\u7d93\\u7406\\",\\r\\n";
  var parsed = csvToRows(aiCsv);
  say("rowCount", parsed.rows.length);
  say("comma", parsed.rows[2][header[1]]);
  say("empty", "[" + parsed.rows[2][header[2]] + "]");

  var same = true;
  for (i = 0; i < header.length; i++) {
    if (trim(String(sample[header[i]])) !== trim(String(parsed.rows[0][header[i]]))) { same = false; break; }
  }
  say("firstRowIsOriginal", same);

  // ---- 4. 提示語 ----
  var pr = aiPrompt(header, sample, s.label);
  say("promptHasCsv", pr.indexOf(header.join(",")) >= 0);
  say("promptLen", pr.length > 300);

  // ---- 5. 生成（跳過第一筆，剩 2 筆）----
  var rows = parsed.rows.slice(1);
  var res = buildCards(doc, s, fields, rows, {
    cols: 2, gutter: 5, groupGap: 20,
    nameTemplate: "{" + header[0] + "}-{nn}",
    emptyKeep: false, groupEach: true
  });
  say("created", res.created);
  say("names", res.names.join(","));
  say("warnings", res.warnings.join(" / "));

  // ---- 6. 讀回驗證 ----
  var dump = [];
  for (i = 1; i < doc.artboards.length; i++) {
    doc.artboards.setActiveArtboardIndex(i);
    doc.selection = null;
    app.executeMenuCommand("selectallinartboard");
    var txt = [];
    for (var j = 0; j < doc.selection.length; j++) {
      var tfs = collectTextFrames([doc.selection[j]], []);
      for (var m = 0; m < tfs.length; m++) txt.push(tfs[m].contents);
    }
    txt.sort();
    dump.push(doc.artboards[i].name + ":" + txt.join("/"));
  }
  doc.selection = null;
  say("dump", dump.join(" | "));

  // debug：哪個文字框超出卡片、超出多少
  var ob = [];
  for (i = 1; i < doc.artboards.length; i++) {
    var rr = doc.artboards[i].artboardRect;
    doc.artboards.setActiveArtboardIndex(i);
    doc.selection = null;
    app.executeMenuCommand("selectallinartboard");
    for (var j2 = 0; j2 < doc.selection.length; j2++) {
      var tfs2 = collectTextFrames([doc.selection[j2]], []);
      for (var m2 = 0; m2 < tfs2.length; m2++) {
        var vb2 = tfs2[m2].visibleBounds, over = "";
        if (vb2[0] < rr[0] - 1) over += "L";
        if (vb2[2] > rr[2] + 1) over += "R";
        if (vb2[1] > rr[1] + 1) over += "T";
        if (vb2[3] < rr[3] - 1) over += "B";
        if (over) ob.push(doc.artboards[i].name + " [" + tfs2[m2].contents + "] " + over +
          " vb=" + vb2.join(",") + " ab=" + rr.join(","));
      }
    }
  }
  doc.selection = null;
  say("overflowDetail", ob.join(" ;; "));

  var gnames = [];
  for (i = 0; i < doc.groupItems.length; i++) gnames.push(doc.groupItems[i].name);
  say("groups", gnames.join(","));

  doc.artboards.setActiveArtboardIndex(0);
  doc.selection = null;
  app.executeMenuCommand("selectallinartboard");
  var o = [];
  for (i = 0; i < doc.selection.length; i++) {
    var t2 = collectTextFrames([doc.selection[i]], []);
    for (var n = 0; n < t2.length; n++) o.push(t2[n].contents);
  }
  o.sort();
  doc.selection = null;
  say("origin", o.join("/"));
  say("artboardCount", doc.artboards.length);

  doc.close(SaveOptions.DONOTSAVECHANGES);
  return R.join("${SEP}");
})()
`, 300000);

const kv = {};
for (const pair of String(out).split(SEP)) {
  const i = pair.indexOf("=");
  kv[pair.slice(0, i)] = pair.slice(i + 1);
}
console.log("\n── 引擎回報 ──");
for (const k in kv) console.log(`  ${k}: ${kv[k]}`);
console.log("\n── debug ──");
console.log("  dump 原始值:", JSON.stringify(kv.dump));
console.log("  溢出細節:", kv.overflowDetail || "（無）");
console.log("\n── 驗證 ──");

check("欄位順序照版面由上而下", kv.keys === "姓名,行銷企劃,0912-345-678", kv.keys);
check("有命名的用物件名稱、沒命名的用文字內容", kv.from === "物件名稱,文字內容", kv.from);
check("卡片尺寸讀對 90×54mm", kv.cardMM === "90x54", kv.cardMM);
check("CSV 表頭正確", kv.csvHead === "姓名,行銷企劃,0912-345-678", kv.csvHead);
check("CSV 只寫一列範例", kv.csvLines === "2", kv.csvLines + " 行");
check("讀回 3 筆", kv.rowCount === "3");
check("值裡的逗號沒被切斷", kv.comma === "業務,經理", kv.comma);
check("留空的格子讀成空字串", kv.empty === "[]", kv.empty);
check("認得出第一筆就是原卡片", kv.firstRowIsOriginal === "true");
check("提示語含表格內容", kv.promptHasCsv === "true" && kv.promptLen === "true");
check("生成 2 張", kv.created === "2");
check("工作區域用欄位值命名", kv.names === "李美華-01,陳大文-02", kv.names);
check("沒有非預期的警告", kv.warnings === "", kv.warnings || "（無）");
check("文字沒有被拆成一字一行", !/\r/.test(kv.dump), kv.dump.indexOf("\r") >= 0 ? "有 \\r" : "乾淨");
check("第 2 張換成李美華的資料", /李美華/.test(kv.dump) && /設計總監/.test(kv.dump) && /0987-654-321/.test(kv.dump));
check("第 3 張換成陳大文的資料", /陳大文/.test(kv.dump) && /業務,經理/.test(kv.dump));
check("留空的欄位被清空", (kv.dump.match(/0912-345-678/g) || []).length === 0);
check("每張卡片各自群組並命名", kv.groups.split(",").sort().join(",") === "李美華-01,陳大文-02", kv.groups);
check("原卡片沒被改動", kv.origin.split("/").sort().join("/") === ["0912-345-678","王小明","行銷企劃"].sort().join("/"), kv.origin);
check("共 3 個工作區域（原 1 + 新 2）", kv.artboardCount === "3");

const now = await runJsx({ action: "info" });
console.log("\n目前作用中文件：", now.document?.name || "（無）");
check("測試文件已關閉", now.document?.artboards?.[0]?.name !== TAG);

console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
process.exit(failed === 0 ? 0 : 1);
