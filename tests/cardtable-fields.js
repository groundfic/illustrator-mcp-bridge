/*
  測「掃描視窗可以改欄名、選欄位」這條路的後續行為：
  改名寫回 → 下次掃描認得新名字 → 沒選的欄位生成時保留版型原字。
  ScriptUI 對話框本身測不到，測的是它按下確定之後跑的那些核心函式。
*/
import { runJsx } from "../src/runner.js";
import fs from "fs";
import os from "os";
import path from "path";

// CardTable.jsx 沒有隨 repo 附上；用環境變數 CARDTABLE_JSX 指到你自己的那份
const JSX = process.env.CARDTABLE_JSX || path.join(os.homedir(), "illustrator-scripts", "CardTable.jsx");
const TAG = "__CT_FIELDS__";
const SEP = "@@";
let failed = 0;
const check = (t, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${t}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};

const src = fs.readFileSync(JSX, "utf8").replace(/^﻿/, "");
const core = src.slice(src.indexOf("function trim(s)"),
                       src.indexOf("// ============================================================ 介面"));

const raw = async (code, ms = 180000) => {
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

  var doc = app.documents.add(DocumentColorSpace.CMYK, 255.12, 153.07);
  doc.artboards[0].name = "${TAG}";
  var L = doc.layers[0];
  var TOP = doc.artboards[0].artboardRect[1];
  function mk(txt, nm, left, top, size) {
    var t = L.textFrames.add();
    t.contents = txt; t.position = [left, top];
    t.textRange.characterAttributes.size = size;
    if (nm) t.name = nm;
    return t;
  }
  mk("0912-345-678", null, 20, TOP - 110, 9);
  mk("\\u738b\\u5c0f\\u660e", "\\u59d3\\u540d", 20, TOP - 40, 18);
  mk("\\u884c\\u92b7\\u4f01\\u5283", null, 20, TOP - 70, 10);
  doc.selection = null;

  // ---- 掃描 ----
  var s = getSource(doc, "artboard", 0);
  var fields = scanFields(s.items);
  var k0 = [];
  for (var i = 0; i < fields.length; i++) k0.push(fields[i].key);
  say("before", k0.join(","));

  // ---- 模擬使用者在視窗裡：欄 0 改名、欄 1 改名、欄 2 取消勾選 ----
  var picked = [
    { index: fields[0].index, rawIndex: fields[0].rawIndex, key: "\\u54e1\\u5de5\\u59d3\\u540d" },
    { index: fields[1].index, rawIndex: fields[1].rawIndex, key: "\\u8077\\u7a31" }
  ];
  var renamed = writeBackNames(s.items, picked);
  say("renamed", renamed);

  // ---- 重新掃描：新欄名應該被認出來 ----
  var s2 = getSource(doc, "artboard", 0);
  var f2 = scanFields(s2.items);
  var k1 = [], from1 = [];
  for (i = 0; i < f2.length; i++) { k1.push(f2[i].key); from1.push(f2[i].from); }
  say("after", k1.join(","));
  say("afterFrom", from1.join(","));

  // ---- 只帶兩欄的 CSV 生成：沒選的第三欄應該保留版型原字 ----
  var header = ["\\u54e1\\u5de5\\u59d3\\u540d", "\\u8077\\u7a31"];
  var csv = header.join(",") + "\\r\\n" +
            "\\u674e\\u7f8e\\u83ef,\\u8a2d\\u8a08\\u7e3d\\u76e3\\r\\n" +
            "\\u9673\\u5927\\u6587,\\u696d\\u52d9\\r\\n";
  var parsed = csvToRows(csv);
  say("rows", parsed.rows.length);

  var res = buildCards(doc, s2, f2, parsed.rows, {
    cols: 2, gutter: 5, groupGap: 20,
    nameTemplate: "{" + header[0] + "}-{nn}",
    emptyKeep: false, groupEach: true
  });
  say("created", res.created);
  say("names", res.names.join(","));
  say("warnings", res.warnings.join(" / "));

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

  // 匯出用的表頭只會有選中的欄位
  // 畫布防護：把距離拉到範圍外，應該要被擋下來，而不是讓 Illustrator 閃退
  var far = buildCards(doc, s2, f2, parsed.rows, {
    cols: 1, gutter: 5, groupGap: 100000,
    nameTemplate: "x-{nn}", emptyKeep: false, groupEach: false
  });
  say("canvasGuard", far.error ? "\u64cb\u4e0b" : "\u6c92\u64cb");
  say("canvasCreated", far.created);
  say("artboardsAfterGuard", doc.artboards.length);

  var sample = {};
  for (i = 0; i < picked.length; i++) sample[picked[i].key] = "";
  say("csvHead", buildCsv(header, [sample]).split("\\r\\n")[0]);

  doc.close(SaveOptions.DONOTSAVECHANGES);
  return R.join("${SEP}");
})()
`);

const kv = {};
for (const pair of String(out).split(SEP)) {
  const i = pair.indexOf("=");
  kv[pair.slice(0, i)] = pair.slice(i + 1);
}
console.log("\n── 引擎回報 ──");
for (const k in kv) console.log(`  ${k}: ${kv[k]}`);
console.log("\n── 驗證 ──");

check("改名前的欄位", kv.before === "姓名,行銷企劃,0912-345-678", kv.before);
check("寫回了 2 個名稱", kv.renamed === "2");
check("重新掃描認得新欄名", kv.after === "員工姓名,職稱,0912-345-678", kv.after);
check("改過的兩欄改用物件名稱、沒動的仍用文字內容",
      kv.afterFrom === "物件名稱,物件名稱,文字內容", kv.afterFrom);
check("CSV 表頭只有選中的欄位", kv.csvHead === "員工姓名,職稱", kv.csvHead);
check("生成 2 張", kv.created === "2");
check("命名用改過的欄名", kv.names === "李美華-01,陳大文-02", kv.names);
check("沒有非預期的警告", kv.warnings === "", kv.warnings || "（無）");
check("選中的欄位有換掉", /李美華/.test(kv.dump) && /設計總監/.test(kv.dump) && /陳大文/.test(kv.dump));
check("沒選的欄位保留版型原字（兩張都還在）",
      (kv.dump.match(/0912-345-678/g) || []).length === 2,
      (kv.dump.match(/0912-345-678/g) || []).length + " 次");
check("文字沒有被拆成一字一行", !/\r/.test(kv.dump));
check("排到畫布外會被擋下", kv.canvasGuard === "擋下", kv.canvasGuard);
check("被擋下時一張都沒建", kv.canvasCreated === "0" && kv.artboardsAfterGuard === "3",
      kv.canvasCreated + " 張，共 " + kv.artboardsAfterGuard + " 個工作區域");

const now = await runJsx({ action: "info" });
check("測試文件已關閉", now.document?.artboards?.[0]?.name !== TAG, now.document?.name || "（無）");

console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
process.exit(failed === 0 ? 0 : 1);
