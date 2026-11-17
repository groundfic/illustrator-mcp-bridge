/*
  create_artboards 的預設單位（1.2.1）：沒給 unit 時看目標文件色彩模式，CMYK → mm、RGB → px。
  四種組合 × 有沒有給 unit：既有 CMYK／既有 RGB（附加到自己新建的暫存文件）、新建 CMYK／新建 RGB（target:new_document）。
  走真正的 MCP 通道（client → src/index.js → Illustrator），試算與實際建立都比對；實際建立後從 Illustrator 讀回尺寸。
  只動自己建的文件，跑完不存檔關掉、切回原本的作用中文件。
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { check, finish, raw, q, activeState, closeTestDocs, openTestDoc, restoreActive, assertActive } from "./_testdoc.js";

const MM = 2.83464566929134;
const near = (a, b) => Math.abs(a - b) < 0.02;
const transport = new StdioClientTransport({ command: "node", args: ["src/index.js"], stderr: "ignore" });
const client = new Client({ name: "create-units-test", version: "1.0.0" });
await client.connect(transport);
const call = async (args) => {
  const r = await client.callTool({ name: "create_artboards", arguments: args });
  return JSON.parse(r.content[0].text);
};
// 從 Illustrator 讀回作用中文件裡名字開頭是 prefix 的工作區域寬高（pt）
const sizes = async (prefix) => {
  const s = await raw(`
    var d = app.activeDocument, out = [];
    for (var i = 0; i < d.artboards.length; i++) {
      var a = d.artboards[i]; if (a.name.indexOf(${q(prefix)}) !== 0) continue;
      var r = a.artboardRect; out.push(Math.round((r[2] - r[0]) * 100) / 100 + "x" + Math.round((r[1] - r[3]) * 100) / 100);
    }
    out.join(",");`);
  return s ? s.split(",").map((x) => x.split("x").map(Number)) : [];
};
const rows = [];
const log = (label, r) => {
  rows.push(`${label.padEnd(24)} unitUsed=${r.unitUsed}　gapUnit=${r.gapUnit}${r.bleedUnit ? "　bleedUnit=" + r.bleedUnit : ""}　unitSource=${r.unitSource}`);
};

const before = await activeState();
try {
  // ---------------------------------------------------------- 既有 CMYK
  console.log("\n──── 既有 CMYK 文件（附加）");
  const TC = "__UNITS_CMYK__";
  await openTestDoc(TC);
  let d = await call({ target: "append", items: [{ name: "C-auto", width: 100, height: 50 }], dryRun: true });
  log("既有CMYK 沒給 unit(試算)", d);
  check("試算：mm、原因是文件 CMYK", d.unitUsed === "mm" && /文件是 CMYK/.test(d.unitSource) && d.preview[0].widthMM === 100, d.unitSource);
  await assertActive(TC);
  let r = await call({ target: "append", items: [{ name: "C-auto", width: 100, height: 50 }] });
  log("既有CMYK 沒給 unit", r);
  let s = await sizes("C-auto");
  check("實際：100×50mm", r.unitUsed === "mm" && near(s[0][0], 100 * MM) && near(s[0][1], 50 * MM), JSON.stringify(s));
  r = await call({ target: "append", unit: "px", items: [{ name: "C-px", width: 100, height: 50 }] });
  log("既有CMYK unit:px", r);
  s = await sizes("C-px");
  check("有給 unit:px：照給的（100pt）", r.unitUsed === "px" && r.unitSource === "有給 unit" && near(s[0][0], 100), JSON.stringify(s));
  await restoreActive(TC, before);

  // ---------------------------------------------------------- 既有 RGB
  console.log("\n──── 既有 RGB 文件（附加）");
  const TR = "__UNITS_RGB__";
  await openTestDoc(TR, { rgb: true, width: 1080, height: 1080 });
  d = await call({ target: "append", items: [{ name: "R-auto", width: 1080, height: 1350, count: 2 }], layout: { cols: 2, gutter: 40 }, dryRun: true });
  log("既有RGB 沒給 unit(試算)", d);
  check("試算：px、原因是文件 RGB", d.unitUsed === "px" && /文件是 RGB/.test(d.unitSource), d.unitSource);
  check("試算：gutter 40 跟著 px", d.gapUnit === "px" && near(d.preview[1].leftPt - d.preview[0].leftPt - 1080, 40), String(d.preview[1].leftPt - d.preview[0].leftPt));
  await assertActive(TR);
  r = await call({ target: "append", items: [{ name: "R-auto", width: 1080, height: 1350 }], bleed: 3 });
  log("既有RGB 沒給 unit＋bleed", r);
  s = await sizes("R-auto");
  check("實際：1080×1350px", r.unitUsed === "px" && near(s[0][0], 1080) && near(s[0][1], 1350), JSON.stringify(s));
  const bw = await raw(`var L = app.activeDocument.layers.getByName("出血參考"), p = L.pathItems[0], b = p.geometricBounds; Math.round((b[2] - b[0]) * 100) / 100`);
  check("bleed 3 跟著 px（出血框寬 1086pt）", r.bleedUnit === "px" && near(Number(bw), 1086), bw);
  r = await call({ target: "append", unit: "mm", items: [{ name: "R-mm", width: 100, height: 50 }] });
  log("既有RGB unit:mm", r);
  s = await sizes("R-mm");
  check("有給 unit:mm：照給的（100mm）", r.unitUsed === "mm" && r.unitSource === "有給 unit" && near(s[0][0], 100 * MM), JSON.stringify(s));
  const lay = await call({ target: "append", items: [{ name: "R-lay", width: 100, height: 100, count: 2 }], layout: { cols: 2, gutter: 10, unit: "mm" }, dryRun: true });
  check("layout.unit 仍優先（沒給 unit 的 RGB 文件，間距 10mm）", lay.unitUsed === "px" && lay.gapUnit === "mm" &&
        near(lay.preview[1].leftPt - lay.preview[0].leftPt - 100, 10 * MM));
  const own = await call({ target: "append", items: [{ name: "R-own", width: 50, height: 50, unit: "mm" }], dryRun: true });
  check("單項自己給 unit：照該項，並標 itemsWithOwnUnit", own.itemsWithOwnUnit === 1 && own.preview[0].widthMM === 50);
  await restoreActive(TR, before);

  // ---------------------------------------------------------- 新建 CMYK
  console.log("\n──── 新建 CMYK 文件");
  const TN = "__UNITS_NEW__";
  d = await call({ target: "new_document", items: [{ name: TN, width: 90, height: 54 }], dryRun: true });
  log("新建CMYK 沒給 unit(試算)", d);
  check("試算：mm、原因是新建 CMYK 預設", d.unitUsed === "mm" && /新建文件是 CMYK/.test(d.unitSource), d.unitSource);
  r = await call({ target: "new_document", items: [{ name: TN, width: 90, height: 54 }] });
  log("新建CMYK 沒給 unit", r);
  await assertActive(TN);
  s = await sizes(TN);
  check("實際：90×54mm、文件是 CMYK", near(s[0][0], 90 * MM) && near(s[0][1], 54 * MM) && r.document.colorSpace === "CMYK", JSON.stringify(s));
  await closeTestDocs(TN);
  r = await call({ target: "new_document", unit: "px", items: [{ name: TN, width: 300, height: 200 }] });
  log("新建CMYK unit:px", r);
  await assertActive(TN);
  s = await sizes(TN);
  check("有給 unit:px：300×200pt", r.unitUsed === "px" && r.unitSource === "有給 unit" && near(s[0][0], 300), JSON.stringify(s));
  await closeTestDocs(TN);

  // ---------------------------------------------------------- 新建 RGB
  console.log("\n──── 新建 RGB 文件");
  d = await call({ target: "new_document", documentColorSpace: "RGB", items: [{ name: TN, width: 1080, height: 1080 }], dryRun: true });
  log("新建RGB 沒給 unit(試算)", d);
  check("試算：px、原因是新建 RGB", d.unitUsed === "px" && /新建文件是 RGB/.test(d.unitSource), d.unitSource);
  r = await call({ target: "new_document", documentColorSpace: "RGB", items: [{ name: TN, width: 1080, height: 1080 }] });
  log("新建RGB 沒給 unit", r);
  await assertActive(TN);
  s = await sizes(TN);
  check("實際：1080×1080px、文件是 RGB", near(s[0][0], 1080) && r.document.colorSpace === "RGB", JSON.stringify(s));
  await closeTestDocs(TN);
  r = await call({ target: "new_document", documentColorSpace: "RGB", unit: "mm", items: [{ name: TN, width: 100, height: 100 }] });
  log("新建RGB unit:mm", r);
  await assertActive(TN);
  s = await sizes(TN);
  check("有給 unit:mm：100mm", r.unitUsed === "mm" && near(s[0][0], 100 * MM), JSON.stringify(s));
  await closeTestDocs(TN);
} finally {
  await client.close();
  for (const t of ["__UNITS_CMYK__", "__UNITS_RGB__", "__UNITS_NEW__"]) await closeTestDocs(t);
  const now = await restoreActive("__UNITS_NEW__", before);
  check("測試文件都關了、作用中文件切回原本那一份", (now && now.name) === (before && before.name) && (now ? now.count : 0) === (before ? before.count : 0));
}
console.log("\n" + rows.join("\n"));
finish();
