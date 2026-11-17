/*
  兩個舊 bug 的回歸測試，走真正的 MCP 通道（client → src/index.js → Illustrator）：
  (a) 工作區域名稱裡的全形括號等字元要原樣保留
  (b) unit:"px" 時 layout.gutter／groupGap 跟著用 px
  用 target:new_document 另開新文件，跑完關掉；不碰使用者的文件。
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { check, finish, raw, q, activeState, closeTestDocs, restoreActive } from "./_testdoc.js";

const TAG = "活動圖框（公用模板）__NAMES_TEST__"; // 新文件的第一個工作區域名稱＝辨識用標籤
const transport = new StdioClientTransport({ command: "node", args: ["src/index.js"], stderr: "ignore" });
const client = new Client({ name: "names-units-test", version: "1.0.0" });
await client.connect(transport);
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse(r.content[0].text);
};

await closeTestDocs(TAG);
const before = await activeState();

try {
  console.log("\n──── (a) 名稱原樣保留");
  const names = [TAG, "活動圖框（公用模板）", "全形　空白", "斜線/冒號:名稱", "【主視覺】「A案」"];
  const r1 = await call("create_artboards", {
    target: "new_document",
    items: [
      { name: names[0], width: 100, height: 50 },
      { name: names[1], width: 100, height: 50, count: 2 },
      { name: names[2], width: 100, height: 50 },
      { name: names[3], width: 100, height: 50 },
      { name: "換行\n名稱", width: 100, height: 50 },
    ],
    layout: { cols: 3 },
  });
  const got = r1.document.artboards.map((a) => a.name);
  console.log("  ", got.join("｜"));
  check("全形括號保留，多件加 -01", got.includes("活動圖框（公用模板）-01") && got.includes("活動圖框（公用模板）-02"));
  check("全形空白保留", got.includes("全形　空白"));
  check("斜線與冒號保留", got.includes("斜線/冒號:名稱"));
  check("換行換成空白", got.includes("換行 名稱"));
  check("新文件沒有備份（不是改既有文件）", r1.backup === undefined || r1.backup === null);

  const r2 = await call("rename_artboards", { renames: [{ index: 4, name: names[4] }, { index: 5, name: "" }] });
  const got2 = r2.document.artboards.map((a) => a.name);
  check("rename：【】「」保留", got2[4] === names[4], got2[4]);
  check("rename：空名稱被拒絕並說明", r2.errors.length === 1 && /空的/.test(r2.errors[0]), r2.errors.join());
  check("rename：未存檔文件不備份、不報錯", r2.backup === null && r2.backupInfo && r2.backupInfo.skipped === "unsaved");
  const readBack = await raw(`var d = app.activeDocument; d.artboards[1].name + "|" + d.artboards[4].name`);
  check("直接從 Illustrator 讀回也一樣", readBack === "活動圖框（公用模板）-01|【主視覺】「A案」", readBack);

  console.log("\n──── (b) unit:px 時間距用 px");
  // 先清掉這份測試文件以外的影響：在同一份測試文件裡附加，用 originMode=absolute 從 (0,-2000) 起排
  const pxRun = await call("create_artboards", {
    target: "append",
    unit: "px",
    items: [{ name: "PX", width: 100, height: 100, count: 2 }],
    layout: { cols: 2, gutter: 40, groupBySize: false },
    dryRun: true,
  });
  const [p0, p1] = pxRun.preview;
  const gapPx = p1.leftPt - p0.leftPt - 100;
  check("gutter 40 → 40px（=40pt）", Math.abs(gapPx - 40) < 0.01, `${gapPx.toFixed(2)}pt`);

  const mmRun = await call("create_artboards", {
    target: "append",
    unit: "px",
    items: [{ name: "PX", width: 100, height: 100, count: 2 }],
    layout: { cols: 2, gutter: 10, unit: "mm" },
    dryRun: true,
  });
  const gapMM = mmRun.preview[1].leftPt - mmRun.preview[0].leftPt - 100;
  check("layout.unit:\"mm\" 可維持舊行為（10mm = 28.35pt）", Math.abs(gapMM - 28.35) < 0.02, `${gapMM.toFixed(2)}pt`);

  const defRun = await call("create_artboards", {
    target: "append",
    unit: "px",
    items: [{ name: "PX", width: 100, height: 100, count: 2 }],
    layout: { cols: 2 },
    dryRun: true,
  });
  const gapDef = defRun.preview[1].leftPt - defRun.preview[0].leftPt - 100;
  check("沒給 gutter：仍是 10mm", Math.abs(gapDef - 28.35) < 0.02, `${gapDef.toFixed(2)}pt`);

  // 實際建一次，讀回 Illustrator 的座標確認不是只有試算對
  await raw(`app.activeDocument.artboards[0].name`).then((n) => { if (n !== TAG) throw new Error("作用中文件不是測試檔，中止"); });
  const real = await call("create_artboards", {
    target: "append",
    unit: "px",
    items: [{ name: "PXREAL", width: 100, height: 100, count: 2 }],
    layout: { cols: 2, gutter: 40, groupBySize: false },
  });
  const ab = real.document.artboards.filter((a) => /^PXREAL/.test(a.name));
  const realGap = ab[1].leftPt - ab[0].leftPt - 100;
  check("實際建立後讀回：間距 40pt", ab.length === 2 && Math.abs(realGap - 40) < 0.01, `${realGap}pt`);
} finally {
  await client.close();
  const now = await restoreActive(TAG, before);
  check("測試文件已關閉、作用中文件切回原本那一份", (now && now.name) === (before && before.name));
}

finish();
