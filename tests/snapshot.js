/*
  take_snapshot 實測（需要 Illustrator）。在暫存文件上做，跑完關掉。
  驗證：尺寸上限、裁切、PNG、切換工作區域後切回、doc.saved 前後一致、存檔路徑不變、暫存檔刪乾淨。
  SNAP_KEEP=1 時把截到的圖另存到 scratchpad 方便目視。
*/
import fs from "fs";
import os from "os";
import path from "path";
import { takeSnapshot } from "../src/snapshot.js";
import { check, finish, raw, q, openTestDoc, assertActive, restoreActive, scratchFile, SCRATCH_AI } from "./_testdoc.js";

const TAG = "__SNAP_TEST__";
const AI = scratchFile("snapshot-test.ai");
const SNAP_DIR = path.join(os.tmpdir(), "illustrator-bridge", "snap");
fs.mkdirSync(SCRATCH_AI, { recursive: true });
const keep = (name, r) => {
  if (process.env.SNAP_KEEP === "1") fs.writeFileSync(scratchFile(name), Buffer.from(r.data, "base64"));
};
const mine = () => (fs.existsSync(SNAP_DIR) ? fs.readdirSync(SNAP_DIR).filter((f) => f.startsWith(`snap-${process.pid}-`)) : []);

// A4 直式（工作區域 0）＋ 右邊一塊 100×50mm（工作區域 1）。
// 工作區域 0 左上角起算 (20mm, 30mm) 放一個 40×40mm 洋紅方塊，給裁切測試用。
const before = await openTestDoc(TAG, {
  body: `
    var MM = 2.83464566929134;
    var A = d.artboards[0].artboardRect;
    d.artboards.add([A[2] + 20*MM, A[1], A[2] + 120*MM, A[1] - 50*MM]);
    d.artboards[1].name = "第二塊（測試）";
    d.artboards.setActiveArtboardIndex(0);
    var c = new CMYKColor(); c.magenta = 100;
    var r = d.layers[0].pathItems.rectangle(A[1] - 30*MM, A[0] + 20*MM, 40*MM, 40*MM);
    r.fillColor = c; r.stroked = false;
    var t = d.layers[0].textFrames.add(); t.contents = "SNAPSHOT"; t.position = [A[0] + 20*MM, A[1] - 100*MM];
    t.textRange.characterAttributes.size = 48;
    d.saveAs(new File(${q(AI)}), new IllustratorSaveOptions());
  `,
});

const state = async () => {
  const s = await raw(`var d = app.activeDocument; d.saved + "|" + d.artboards.getActiveArtboardIndex() + "|" + d.fullName.fsName`);
  const [saved, active, full] = s.split("|");
  return { saved: saved === "true", active: Number(active), full };
};

try {
  const s0 = await state();
  console.log("起始狀態：", s0);
  check("起始是已存檔", s0.saved === true);

  console.log("\n──── 1. 預設：作用中工作區域、jpg、長邊 1200");
  await assertActive(TAG);
  const r1 = await takeSnapshot({});
  console.log("  ", JSON.stringify(r1.meta));
  check("成功", r1.ok && r1.mimeType === "image/jpeg");
  check("長邊 = 1200（容許少 1px）", [1199, 1200].includes(Math.max(r1.meta.px.w, r1.meta.px.h)), `${r1.meta.px.w}×${r1.meta.px.h}`);
  check("比例跟 A4 一樣", Math.abs(r1.meta.px.w / r1.meta.px.h - 210 / 297) < 0.01);
  const s1 = await state();
  check("doc.saved 前後一致（true → true）", s1.saved === s0.saved && r1.meta.documentSavedUnchanged);
  check("存檔路徑沒變", s1.full === s0.full);
  keep("snap-1-default.jpg", r1);

  console.log("\n──── 2. 非作用中的工作區域 1、png、maxSize 600");
  const r2 = await takeSnapshot({ artboardIndex: 1, maxSize: 600, format: "png" });
  console.log("  ", JSON.stringify(r2.meta));
  check("成功且是 png", r2.ok && r2.mimeType === "image/png");
  check("長邊 ≤ 600 且只差 1px 內、比例 2:1", r2.meta.px.w >= 599 && r2.meta.px.w <= 600 && Math.abs(r2.meta.px.h - 300) <= 1, `${r2.meta.px.w}×${r2.meta.px.h}`);
  check("中文工作區域名稱讀對", r2.meta.artboardName === "第二塊（測試）", r2.meta.artboardName);
  const s2 = await state();
  check("作用中工作區域切回 0", s2.active === 0, String(s2.active));
  check("doc.saved 仍為 true", s2.saved === true);
  keep("snap-2-ab1.png", r2);

  console.log("\n──── 3. 裁切：方塊所在的 (20,30) 40×40mm，長邊 800");
  const r3 = await takeSnapshot({ crop: { x: 20, y: 30, w: 40, h: 40 }, maxSize: 800 });
  console.log("  ", JSON.stringify(r3.meta));
  check("裁切成功、正方形", r3.ok && Math.abs(r3.meta.px.w - r3.meta.px.h) <= 1, `${r3.meta.px.w}×${r3.meta.px.h}`);
  check("局部放大到接近 800", r3.meta.px.w >= 795 && r3.meta.px.w <= 800);
  check("doc.saved 仍為 true", (await state()).saved === true);
  keep("snap-3-crop.jpg", r3);

  console.log("\n──── 4. 裁切超出工作區域會被夾住；完全在外面要報錯");
  const r4 = await takeSnapshot({ crop: { x: 180, y: 280, w: 100, h: 100 }, maxSize: 400 });
  check("部分超出：成功並註明", r4.ok && !!r4.meta.cropNote, JSON.stringify(r4.meta.cropMM));
  const r5 = await takeSnapshot({ crop: { x: 500, y: 0, w: 10, h: 10 } });
  check("完全在外：回錯誤", r5.ok === false && /外面/.test(r5.error), r5.error);

  console.log("\n──── 5. 有未存檔修改的文件：維持 saved=false");
  await raw(`app.activeDocument.layers[0].pathItems.rectangle(100, 100, 10, 10); "ok"`);
  check("前置：saved=false", (await state()).saved === false);
  const r6 = await takeSnapshot({ maxSize: 300 });
  check("截圖後仍是 saved=false", r6.ok && (await state()).saved === false);

  console.log("\n──── 6. 錯誤處理與暫存檔");
  const r7 = await takeSnapshot({ artboardIndex: 9 });
  check("索引超出範圍回錯誤", r7.ok === false && /超出範圍/.test(r7.error), r7.error);
  check("暫存資料夾裡沒有留下本行程的檔案", mine().length === 0, mine().join(","));

  console.log("\n──── 7. 耗時與大小（A4，連跑 3 次）");
  for (const opt of [{}, { maxSize: 2400 }, { format: "png" }]) {
    const ts = [];
    let last;
    for (let i = 0; i < 3; i++) { last = await takeSnapshot(opt); ts.push(last.meta.ms); }
    console.log(`  ${JSON.stringify(opt)}：${ts.join("／")} ms，${last.meta.px.w}×${last.meta.px.h}，${(last.meta.bytes / 1024).toFixed(0)}KB`);
  }
} finally {
  const now = await restoreActive(TAG, before);
  check("作用中文件已切回原本那一份", (now && now.name) === (before && before.name));
  if (before) check("原本文件的 saved 狀態沒變", now.saved === before.saved);
}

finish();
