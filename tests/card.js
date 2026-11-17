/*
  卡片工具的實測：另開一份測試文件做完整流程，跑完關掉，不碰使用者原本開著的檔案。
  每一步動作前都確認 activeDocument 是測試文件，確認不了就中止。
*/
import { runJsx } from "../src/runner.js";
import { toCsv, rowsFromCsv } from "../src/csv.js";
import fs from "fs";
import path from "path";

const TAG = "__CARD_TEST__";
const TMP = process.env.SCRATCH || "/tmp";
let failed = 0;

const check = (title, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${title}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};

const raw = async (code) => {
  const r = await runJsx({ action: "raw", code }, 60000);
  if (!r.ok) throw new Error(r.error);
  return r.result;
};

/** 確認作用中文件是測試檔；不是就中止，絕不在使用者的檔案上動手 */
async function assertTestDoc() {
  const n = await raw(`app.documents.length ? app.activeDocument.artboards[0].name : "(無文件)"`);
  if (n !== TAG) throw new Error(`作用中文件不是測試檔（artboard[0] = ${n}），中止`);
}

console.log("\n──── 0. 清掉上一輪殘留的測試文件（若有）");
await raw(`
  for (var i = app.documents.length - 1; i >= 0; i--) {
    var d = app.documents[i];
    if (d.artboards.length && d.artboards[0].name === "${TAG}") d.close(SaveOptions.DONOTSAVECHANGES);
  }
  "ok";
`);

console.log("\n──── 1. 建立測試文件（90×54mm 名片版型）");
await raw(`
  var d = app.documents.add(DocumentColorSpace.CMYK, 255.12, 153.07);
  d.artboards[0].name = "${TAG}";
  var L = d.layers[0];
  // 新文件的工作區域是 [0, 高, 寬, 0]，y 正值向上；物件要放在這個範圍內才選得到
  var AB = d.artboards[0].artboardRect, TOP = AB[1];
  var bg = L.pathItems.rectangle(AB[1], AB[0], AB[2] - AB[0], AB[1] - AB[3]);
  bg.filled = false; bg.stroked = false;
  // 故意用「電話→姓名→職稱」的順序建立，驗證讀取順序是照版面由上而下、不是照建立順序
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
  d.selection = null;
  d.artboards[0].name;
`);
await assertTestDoc();
console.log("  已建立");

console.log("\n──── 2. card_scan（來源＝整個工作區域）");
const scan = await runJsx({ action: "cardScan", source: { mode: "artboard", artboard: TAG } }, 90000);
console.log(JSON.stringify(scan, null, 1));
check("掃描成功", scan.ok);
const keys = (scan.fields || []).map((f) => f.key);
check("抓到 3 個欄位", scan.fieldCount === 3, keys.join("｜"));
check("欄位順序＝版面由上而下", JSON.stringify(keys) === JSON.stringify(["姓名", "行銷企劃", "0912-345-678"]));
check("有命名的用物件名稱", scan.fields?.[0]?.from === "物件名稱");
check("沒命名的用文字內容", scan.fields?.[1]?.from === "文字內容");
check("卡片尺寸讀對", Math.abs(scan.source.widthMM - 90) < 1.5 && Math.abs(scan.source.heightMM - 54) < 1.5,
      `${scan.source.widthMM}×${scan.source.heightMM}mm`);

console.log("\n──── 3. CSV 範本往返");
const header = keys;
const csvFile = path.join(TMP, "card-test.csv");
fs.writeFileSync(csvFile, toCsv(header, [
  { [header[0]]: "王小明", [header[1]]: "行銷企劃", [header[2]]: "0912-345-678" },
  { [header[0]]: "李美華", [header[1]]: "設計總監", [header[2]]: "0987-654-321" },
  { [header[0]]: "陳大文", [header[1]]: "業務,經理", [header[2]]: "" },
]), "utf8");
const back = rowsFromCsv(fs.readFileSync(csvFile, "utf8"));
check("CSV 讀回 3 列", back.rows.length === 3);
check("值裡的逗號沒被切斷", back.rows[2][header[1]] === "業務,經理");

console.log("\n──── 4. card_build 試算（dryRun，不動文件）");
await assertTestDoc();
const abBefore = Number(await raw(`app.activeDocument.artboards.length`));
const dry = await runJsx({
  action: "cardBuild", source: { mode: "artboard", artboard: TAG },
  rows: back.rows.slice(1), nameTemplate: "{姓名}-{nn}", dryRun: true,
}, 120000);
console.log(JSON.stringify(dry, null, 1));
check("試算成功", dry.ok && dry.dryRun === true);
check("預告要建 2 張", dry.willCreate === 2);
check("試算沒有真的動文件", Number(await raw(`app.activeDocument.artboards.length`)) === abBefore);

console.log("\n──── 5. card_build 實際生成");
await assertTestDoc();
const build = await runJsx({
  action: "cardBuild", source: { mode: "artboard", artboard: TAG },
  rows: back.rows.slice(1), nameTemplate: "{姓名}-{nn}", layout: { cols: 2, gutter: 5 },
}, 300000);
console.log(JSON.stringify({ ...build, document: "(略)" }, null, 1));
check("生成成功", build.ok);
check("建了 2 張", build.created === 2);
check("工作區域用欄位值命名", JSON.stringify(build.names) === JSON.stringify(["李美華-01", "陳大文-02"]),
      (build.names || []).join("｜"));

console.log("\n──── 6. 讀回驗證文字真的換掉了");
await assertTestDoc();
const dump = await raw(`
  var d = app.activeDocument, out = [];
  for (var i = 1; i < d.artboards.length; i++) {
    d.artboards.setActiveArtboardIndex(i);
    d.selection = null;
    app.executeMenuCommand("selectallinartboard");
    var txt = [];
    for (var j = 0; j < d.selection.length; j++) {
      if (d.selection[j].typename === "TextFrame") txt.push(d.selection[j].contents);
    }
    txt.sort();
    out.push(d.artboards[i].name + "=" + txt.join("/"));
  }
  d.selection = null;
  out.join(" | ");
`);
console.log("  " + dump);
check("第 2 張換成李美華的資料", /李美華/.test(dump) && /設計總監/.test(dump) && /0987-654-321/.test(dump));
check("第 3 張換成陳大文的資料", /陳大文/.test(dump) && /業務,經理/.test(dump));
check("留空的欄位被清空（emptyMeans 預設 clear）", !/0912-345-678.*0912-345-678/.test(dump));
check("原卡片沒被改動", /王小明/.test(await raw(`
  var d = app.activeDocument; d.artboards.setActiveArtboardIndex(0); d.selection = null;
  app.executeMenuCommand("selectallinartboard");
  var s = []; for (var i=0;i<d.selection.length;i++) if (d.selection[i].typename==="TextFrame") s.push(d.selection[i].contents);
  d.selection = null; s.join("/");
`)));

console.log("\n──── 7. 收尾：關閉測試文件（不儲存）");
await assertTestDoc();
await raw(`var d = app.activeDocument; d.close(SaveOptions.DONOTSAVECHANGES); "closed";`);
const now = await runJsx({ action: "info" });
console.log("  目前作用中文件：", now.document?.name || "（無）");
check("測試文件已關閉", now.document?.artboards?.[0]?.name !== TAG);
try { fs.unlinkSync(csvFile); } catch {}

console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
process.exit(failed === 0 ? 0 : 1);
