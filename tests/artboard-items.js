/*
  get_artboard_items 實測（需要 Illustrator）。暫存文件，跑完關掉。
  工作區域 0：200×100mm；工作區域 1：在右邊隔 20mm，100×100mm。
*/
import { runJsx } from "../src/runner.js";
import { check, finish, raw, openTestDoc, restoreActive } from "./_testdoc.js";

const TAG = "__ITEMS_TEST__";
const MM = 2.83464566929134;

const before = await openTestDoc(TAG, {
  width: 200 * MM,
  height: 100 * MM,
  body: `
    var MM = 2.83464566929134, A = d.artboards[0].artboardRect;
    d.artboards.add([A[2] + 20*MM, A[1], A[2] + 120*MM, A[1] - 100*MM]);
    d.artboards[1].name = "右邊";
    d.artboards.setActiveArtboardIndex(0);
    // 以工作區域 0 左上角為原點、Y 向下、mm 的座標畫矩形
    function R(layer, x, y, w, h, nm) {
      var r = layer.pathItems.rectangle(A[1] - y*MM, A[0] + x*MM, w*MM, h*MM);
      if (nm) r.name = nm;
      return r;
    }
    var L = d.layers[0]; L.name = "主圖層";
    R(L, 10, 10, 30, 20, "inA");
    R(L, 190, 40, 20, 10, "crossEdge");            // 跨出 A 的右緣（但沒碰到 B）
    R(L, 200, 70, 15, 10, "touchOnly");            // 只貼齊 A 的右緣，在外面
    var g = L.groupItems.add(); g.name = "grp";
    R(g, 60, 10, 10, 10, "g1"); R(g, 75, 10, 10, 10, "g2");
    // 剪裁群組：遮色片在 A 內，被遮的大矩形一路延伸到 B
    var cg = L.groupItems.add(); cg.name = "clipGrp";
    R(cg, 50, 50, 250, 30, "bigHidden");
    var mask = R(cg, 50, 50, 20, 20, "mask");
    mask.move(cg, ElementPlacement.PLACEATBEGINNING);
    cg.clipped = true;
    var lk = R(L, 100, 10, 10, 10, "lockedOne"); lk.locked = true;
    var hd = R(L, 115, 10, 10, 10, "hiddenOne"); hd.hidden = true;
    var line = L.pathItems.add(); line.setEntirePath([[A[0] + 10*MM, A[1] - 90*MM], [A[0] + 60*MM, A[1] - 90*MM]]); line.name = "hline";
    var t = L.textFrames.add(); t.contents = "標題文字"; t.position = [A[0] + 130*MM, A[1] - 10*MM]; t.name = "title";
    R(L, 240, 10, 20, 20, "inB");
    // 子圖層與隱藏圖層
    var sub = L.layers.add(); sub.name = "子層";
    R(sub, 150, 60, 10, 10, "onSub");
    var HL = d.layers.add(); HL.name = "隱藏層";
    R(HL, 170, 60, 10, 10, "onHiddenLayer");
    HL.visible = false;
    d.activeLayer = L;
  `,
});

const items = (extra) => runJsx({ action: "artboardItems", ...extra }, 120000);
const byName = (r) => Object.fromEntries((r.items || []).map((i) => [i.name, i]));

try {
  const saved0 = await raw(`String(app.activeDocument.saved) + "|" + app.activeDocument.pageItems.length`);

  console.log("\n──── 1. 預設（intersect、群組不展開）");
  const r1 = await items({ artboardIndex: 0 });
  console.log("  ", r1.items.map((i) => `${i.name}(${i.type}${i.locked ? ",鎖" : ""}${i.hidden ? ",隱" : ""}${i.partial ? ",跨出" : ""})`).join("  "));
  const m1 = byName(r1);
  check("成功", r1.ok);
  check("座標換算：inA = (10,10) 30×20mm", m1.inA && m1.inA.x === 10 && m1.inA.y === 10 && m1.inA.w === 30 && m1.inA.h === 20,
        JSON.stringify(m1.inA && [m1.inA.x, m1.inA.y, m1.inA.w, m1.inA.h]));
  check("跨出右緣的有列、標 partial", m1.crossEdge && m1.crossEdge.partial === true);
  check("只貼齊邊緣的不算", !m1.touchOnly);
  check("群組不展開：只列 grp、children=2", m1.grp && m1.grp.children === 2 && !m1.g1);
  check("剪裁群組用遮色片範圍（20×20、不算跨出）", m1.clipGrp && m1.clipGrp.w === 20 && m1.clipGrp.h === 20 && m1.clipGrp.clipped && !m1.clipGrp.partial,
        JSON.stringify(m1.clipGrp && [m1.clipGrp.w, m1.clipGrp.h]));
  check("鎖定物件列出並標示", m1.lockedOne && m1.lockedOne.locked === true);
  check("隱藏物件列出並標示", m1.hiddenOne && m1.hiddenOne.hidden === true);
  check("隱藏圖層上的物件標 hidden", m1.onHiddenLayer && m1.onHiddenLayer.hidden === true && m1.onHiddenLayer.layer === "隱藏層");
  check("子圖層物件有圖層路徑", m1.onSub && m1.onSub.layer === "主圖層/子層", m1.onSub && m1.onSub.layer);
  check("高度 0 的水平線也算", m1.hline && m1.hline.h === 0 && m1.hline.y === 90);
  check("文字框附內容", m1.title && m1.title.type === "TextFrame" && m1.title.text === "標題文字");
  check("B 上的物件不在 A", !m1.inB);
  check("有 uuid", !!(m1.inA && m1.inA.uuid));

  console.log("\n──── 2. contain");
  const m2 = byName(await items({ artboardIndex: 0, mode: "contain" }));
  check("contain：跨出的不列", !m2.crossEdge && !!m2.inA);

  console.log("\n──── 3. 篩掉鎖定／隱藏");
  const r3 = await items({ artboardIndex: 0, includeLocked: false, includeHidden: false });
  const m3 = byName(r3);
  check("鎖定的不列", !m3.lockedOne && r3.skippedLocked === 1, String(r3.skippedLocked));
  check("隱藏的（含隱藏圖層）不列", !m3.hiddenOne && !m3.onHiddenLayer && r3.skippedHidden === 2, String(r3.skippedHidden));

  console.log("\n──── 4. expandGroups");
  const m4 = byName(await items({ artboardIndex: 0, expandGroups: true }));
  check("群組展開一層：列出 g1、g2，附 parentGroup", m4.g1 && m4.g2 && m4.g1.parentGroup === "grp" && !m4.grp);
  check("剪裁群組展開後可看到遮色片", m4.mask && m4.mask.clipping === true);

  console.log("\n──── 5. 工作區域 1 與 limit");
  const r5 = await items({ artboardIndex: 1 });
  const m5 = byName(r5);
  check("B：inB 座標 (20,10)", m5.inB && m5.inB.x === 20 && m5.inB.y === 10, JSON.stringify(m5.inB && [m5.inB.x, m5.inB.y]));
  check("B：被遮掉的大矩形不算（剪裁群組只看遮色片）", !m5.clipGrp);
  const r6 = await items({ artboardIndex: 0, limit: 3 });
  check("limit=3：只回 3 個、total 是全部", r6.returned === 3 && r6.total > 3 && /未列出/.test(r6.omitted), `${r6.returned}/${r6.total}`);
  const r7 = await items({ artboardIndex: 5 });
  check("索引超出範圍回錯誤", r7.ok === false);

  check("唯讀：saved 與物件數沒變", (await raw(`String(app.activeDocument.saved) + "|" + app.activeDocument.pageItems.length`)) === saved0, saved0);

  console.log("\n──── 6. 耗時：3000 個物件");
  await raw(`
    var d = app.activeDocument, L = d.layers.getByName("主圖層"), A = d.artboards[0].artboardRect;
    for (var i = 0; i < 3000; i++) L.pathItems.rectangle(A[1] - (i % 50) * 5, A[0] + Math.floor(i / 50) * 5, 3, 3);
    "ok";`, 300000);
  const t0 = Date.now();
  const r8 = await items({ artboardIndex: 0 });
  console.log(`  ${Date.now() - t0}ms，掃描 ${r8.scanned}，符合 ${r8.total}，回傳 ${(JSON.stringify(r8).length / 1024).toFixed(0)}KB`);
  check("大量物件可完成", r8.ok && r8.returned === 200);
} finally {
  await restoreActive(TAG, before);
}

finish();
