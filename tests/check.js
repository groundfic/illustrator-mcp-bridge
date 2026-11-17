/*
  check_document 的實測（需要 Illustrator）。全部在自己新建的暫存文件上做，跑完不存檔關掉。
  1. 刻意做壞的 CMYK 文件：每一類問題放一個，確認都抓得到、數量正確、隱藏／不列印的不誤報
  2. 乾淨的 CMYK 文件：零錯誤、零警告
  3. RGB 文件：只提醒 RGB 文件，不把 RGB 圖當錯
  4. 參數：only、limit、bleed、bleedStrict、minPPI、minStroke、maxItems（截斷）
  出血（1.2.1）：預設只報貼齊裁切線沒延伸出去的；出血不足要 bleedStrict:true；貼邊的點狀文字不報。
  5. 3000 個物件的大文件耗時
  測試圖檔與存檔都放在 AI_TEST_DIR（預設 $TMPDIR/illustrator-bridge-test/）。
*/
import fs from "fs";
import { checkDocument } from "../src/check.js";
import { check, finish, raw, q, openTestDoc, restoreActive, scratchFile, SCRATCH_AI } from "./_testdoc.js";
import { makePng, makeCmykTiff } from "./_testimg.js";

fs.mkdirSync(SCRATCH_AI, { recursive: true });
const LOW = makePng(scratchFile("check-low72.png"), 100, 100, 72);
const HI = makePng(scratchFile("check-hi300.png"), 600, 600, 300);
const GONE = makePng(scratchFile("check-gone.png"), 600, 600, 300);
const GONE_MOVED = scratchFile("check-gone-moved.png");
const CMYK = makeCmykTiff(HI, scratchFile("check-cmyk300.tif"));
const AI = scratchFile("check-bad.ai");
try { fs.unlinkSync(GONE_MOVED); } catch {}

// 測試文件裡共用的 jsx：以工作區域左上角為原點、mm 畫矩形
const HELPERS = `
  var MM = 2.83464566929134;
  function R0(i) { return app.activeDocument.artboards[i || 0].artboardRect; }
  function rect(layer, x, y, w, h, name, ab) {
    var R = R0(ab);
    var p = layer.pathItems.rectangle(R[1] - y * MM, R[0] + x * MM, w * MM, h * MM);
    p.name = name; p.stroked = false; p.filled = true;
    var c = new CMYKColor(); c.cyan = 20; c.magenta = 40; p.fillColor = c;
    return p;
  }
  function place(layer, file, x, y, name) {
    var R = R0(0), p = layer.placedItems.add(); p.file = new File(file); p.name = name;
    p.position = [R[0] + x * MM, R[1] - y * MM];
    return p;
  }
`;

const byKind = (r, k) => r.report[k] || { count: 0, items: [] };
const names = (r, k) => byKind(r, k).items.map((i) => i.name);

// ------------------------------------------------------------ 1. 做壞的文件
console.log("\n──── 1. 刻意做壞的 CMYK 文件");
const TAG = "__CHECK_BAD__";
let before = await openTestDoc(TAG, {
  body: HELPERS + `
    var A = d.artboards[0].artboardRect;
    d.artboards.add([A[2] + 20 * MM, A[1], A[2] + 120 * MM, A[1] - 100 * MM]).name = "B面";
    var L = d.layers[0]; L.name = "內容";
    rect(L, 0, 0, 50, 30, "flushTL");                         // 貼齊左上、沒出血
    rect(L, 180, 50, 33, 20, "bledR");                        // 右邊出血 3mm → 正常
    rect(L, 20, 290, 30, 8, "shortB");                        // 下緣只超出 1mm → 出血不足（只有 bleedStrict 才報）
    var inner = rect(L, 60, 100, 40, 40, "inner"); inner.stroked = true; inner.strokeWidth = 0.5;
    var ln = L.pathItems.add(); ln.setEntirePath([[A[0] + 60 * MM, A[1] - 160 * MM], [A[0] + 120 * MM, A[1] - 160 * MM]]);
    ln.name = "thin"; ln.filled = false; ln.stroked = true; ln.strokeWidth = 0.1;
    var w = rect(L, 60, 180, 20, 20, "whiteop"); w.fillColor = new CMYKColor(); w.fillOverprint = true;
    var k = rect(L, 110, 180, 20, 20, "blackop"); var kc = new CMYKColor(); kc.black = 100; k.fillColor = kc; k.fillOverprint = true;
    place(L, ${q(LOW)}, 130, 60, "low");                      // 100px 原尺寸 = 72ppi
    var st = place(L, ${q(HI)}, 20, 200, "stretched"); st.resize(100, 80);   // 300ppi、縱向壓扁
    place(L, ${q(GONE)}, 150, 230, "gone");                   // 存檔後移走 → 遺失
    var sa = d.spots.add(); sa.name = "TEST SPOT A"; sa.colorType = ColorModel.SPOT; var ca = new CMYKColor(); ca.magenta = 100; sa.color = ca;
    var sb = d.spots.add(); sb.name = "UNUSED SPOT B"; sb.colorType = ColorModel.SPOT; var cb = new CMYKColor(); cb.cyan = 100; sb.color = cb;
    var sp = rect(L, 60, 230, 20, 20, "spotted"); var sc = new SpotColor(); sc.spot = sa; sc.tint = 100; sp.fillColor = sc;
    var t1 = L.textFrames.add(); t1.contents = "內文"; t1.position = [A[0] + 20 * MM, A[1] - 150 * MM]; t1.name = "live";
    var t2 = L.textFrames.add(); t2.contents = ""; t2.position = [A[0] + 20 * MM, A[1] - 170 * MM]; t2.name = "empty";
    // 貼齊左上角的點狀文字：1.2.1 起不報出血（量 visibleBounds 推到剛好貼齊）
    var t4 = L.textFrames.add(); t4.contents = "貼邊文字"; t4.name = "flushPointText";
    var vb4 = t4.visibleBounds; t4.translate(A[0] - vb4[0], A[1] - vb4[1]);
    var B = R0(1); var t3 = L.textFrames.add(); t3.contents = "B 面文字"; t3.position = [B[0] + 10 * MM, B[1] - 10 * MM]; t3.name = "liveB";
    rect(L, -3, -3, 106, 106, "bledB", 1);                    // B 面四邊都出血 3mm → 正常
    var pt = L.pathItems.add(); pt.setEntirePath([[A[0] + 100 * MM, A[1] - 270 * MM]]); pt.name = "stray";
    rect(L, -200, 0, 20, 20, "offboard");                     // 工作區域外
    var g = L.groupItems.add(); g.name = "groupFlushR";
    var g1 = g.pathItems.rectangle(A[1] - 120 * MM, A[0] + 190 * MM, 20 * MM, 10 * MM); g1.stroked = false;
    var g2 = g.pathItems.rectangle(A[1] - 125 * MM, A[0] + 170 * MM, 5 * MM, 5 * MM); g2.stroked = false;
    // 剪裁群組：底下的大矩形超出工作區域，但遮色片在裡面 → 不該報出血或工作區域外
    var cg = L.groupItems.add(); cg.name = "clipped";
    var big = cg.pathItems.rectangle(A[1] - 40 * MM, A[0] - 50 * MM, 120 * MM, 60 * MM); big.stroked = false;
    var mask = cg.pathItems.rectangle(A[1] - 60 * MM, A[0] + 20 * MM, 30 * MM, 30 * MM); mask.stroked = false;
    mask.move(cg, ElementPlacement.PLACEATBEGINNING); cg.clipped = true;
    var hid = L.pathItems.add(); hid.setEntirePath([[A[0] + 60 * MM, A[1] - 260 * MM], [A[0] + 90 * MM, A[1] - 260 * MM]]);
    hid.name = "hiddenThin"; hid.stroked = true; hid.strokeWidth = 0.05; hid.hidden = true;
    var LH = d.layers.add(); LH.name = "隱藏層";
    rect(LH, 0, 0, 30, 30, "hiddenFlush"); var hl = rect(LH, 50, 50, 10, 10, "hiddenOp"); hl.fillColor = new CMYKColor(); hl.fillOverprint = true;
    var LN = d.layers.add(); LN.name = "不列印";
    rect(LN, 0, 100, 30, 30, "noprintFlush");
    var LK = d.layers.add(); LK.name = "鎖定層";
    rect(LK, 80, 250, 10, 10, "lockedInner");
    d.activeLayer = L;
    LH.visible = false; LN.printable = false; LK.locked = true;
    d.saveAs(new File(${q(AI)}), new IllustratorSaveOptions());
  `,
});
fs.renameSync(GONE, GONE_MOVED);

try {
  // 選一個物件，確認檢查前後選取不變
  await raw(`app.activeDocument.selection = null; app.activeDocument.pageItems.getByName("inner").selected = true; app.activeDocument.saved = true; "ok"`);
  const savedBefore = await raw(`String(app.activeDocument.saved)`);
  const t0 = Date.now();
  const r = await checkDocument({});
  console.log(`  耗時 ${Date.now() - t0}ms（引擎內 ${r.engineMs}ms），走訪 ${r.scan.visited} 個`);
  console.log("  " + JSON.stringify(r.summary));
  for (const [k, v] of Object.entries(r.report)) console.log(`   ${v.level.padEnd(5)} ${k}: ${v.count}　${v.items.map((i) => i.name || i.file || i.layer || i.message || "").join(", ").slice(0, 160)}`);

  check("ok", r.ok === true);
  check("doc 欄位", r.doc.colorSpace === "CMYK" && r.doc.artboards === 2 && r.doc.fullName.endsWith("check-bad.ai"));
  const bl = byKind(r, "bleed");
  check("出血：預設只抓 2 筆貼齊（左上、群組右緣）", bl.count === 2, names(r, "bleed").join(","));
  const tl = bl.items.find((i) => i.name === "flushTL");
  check("出血：flushTL 貼齊「上左」", tl && tl.flushEdges === "上左" && tl.artboard === TAG, JSON.stringify(tl));
  check("出血：預設不報出血不足（shortB）", !names(r, "bleed").includes("shortB") && bl.items.every((i) => !i.shortBleed));
  check("出血：貼邊的點狀文字不報", !names(r, "bleed").includes("flushPointText"));
  check("出血：note 說明只報貼齊、bleedStrict 開回不足", /bleedStrict/.test(bl.note || "") && r.params.bleedStrict === false, bl.note);
  const gr = bl.items.find((i) => i.name === "groupFlushR");
  check("出血：群組以整體判斷（右）", gr && gr.flushEdges === "右" && gr.type === "GroupItem");
  check("出血：出血夠的（bledR、B 面）不報", !names(r, "bleed").some((n) => /bled/.test(n)));
  check("出血：剪裁群組照遮色片範圍，不報", !names(r, "bleed").includes("clipped"));
  check("出血：隱藏層、不列印層不報", !names(r, "bleed").some((n) => /hidden|noprint/.test(n)));
  check("出血項目有 mm 座標", tl && tl.x === 0 && tl.y === 0 && tl.w === 50 && tl.h === 30, tl && `${tl.x},${tl.y},${tl.w},${tl.h}`);

  check("細線：只抓到 thin 0.1pt（隱藏的不算）", byKind(r, "thinStroke").count === 1 && names(r, "thinStroke")[0] === "thin" &&
        byKind(r, "thinStroke").items[0].strokePt === 0.1, JSON.stringify(byKind(r, "thinStroke").items));
  check("白色疊印：error 1 筆（隱藏層那個不算）", byKind(r, "whiteOverprint").count === 1 && byKind(r, "whiteOverprint").level === "error" &&
        names(r, "whiteOverprint")[0] === "whiteop");
  check("疊印清單：K100 那個是 info", byKind(r, "overprint").count === 1 && byKind(r, "overprint").level === "info" &&
        names(r, "overprint")[0] === "blackop" && /CMYK 0\/0\/0\/100/.test(byKind(r, "overprint").items[0].fill));
  check("低解析：low 72ppi（stretched 300ppi 不算）", byKind(r, "lowRes").count === 1 && byKind(r, "lowRes").items[0].effectivePPI === 72 &&
        byKind(r, "lowRes").items[0].name === "low");
  const ds = byKind(r, "distorted");
  check("變形：stretched 是 error、aspect 1.25", ds.count === 1 && ds.level === "error" && ds.items[0].name === "stretched" && ds.items[0].aspect === 1.25,
        JSON.stringify(ds.items[0]));
  check("RGB 連結圖：low、stretched 兩張是 error", byKind(r, "rgbImages").count === 2 && byKind(r, "rgbImages").level === "error",
        names(r, "rgbImages").join(","));
  const ml = byKind(r, "missingLinks");
  check("遺失連結：error 1 筆，路徑從 XMP 找回", ml.count === 1 && ml.level === "error" && (ml.paths || []).some((p) => p.endsWith("check-gone.png")),
        JSON.stringify(ml.paths));
  check("連結清單：3 連結 0 嵌入", byKind(r, "linkList").count === 3 && byKind(r, "linkList").linked === 3);
  const spots = byKind(r, "spots");
  check("特別色：2 個，TEST SPOT A 用了 1 次", spots.count === 2 && spots.items.find((s) => s.name === "TEST SPOT A")?.uses === 1,
        JSON.stringify(spots.items));
  check("未使用特別色：UNUSED SPOT B", byKind(r, "unusedSpots").count === 1 && byKind(r, "unusedSpots").items[0].name === "UNUSED SPOT B");
  check("CMYK 文件沒有 RGB 填色（Illustrator 會自動轉）", byKind(r, "rgbObjects").count === 0);
  check("沒有 RGB 文件提醒", !r.report.rgbDocument);
  const lt = byKind(r, "liveText");
  check("未轉外框文字：3 框、依工作區域分開", lt.count === 3 && lt.level === "info" && lt.byArtboard.length === 2 &&
        lt.byArtboard.some((b) => b.artboard === "B面" && b.frames === 1), JSON.stringify(lt.byArtboard));
  check("空文字框 1", byKind(r, "emptyText").count === 1 && names(r, "emptyText")[0] === "empty");
  check("孤立錨點 1", byKind(r, "strayPoints").count === 1 && names(r, "strayPoints")[0] === "stray");
  check("工作區域外 1（剪裁群組不算）", byKind(r, "offArtboard").count === 1 && names(r, "offArtboard")[0] === "offboard", names(r, "offArtboard").join(","));
  const hl = r.report.hiddenLocked;
  check("隱藏／鎖定：隱藏層 2、鎖定層 1、不列印 1、自己隱藏的物件 1",
        hl && hl.hiddenLayerObjects === 2 && hl.lockedLayerObjects === 1 && hl.nonPrintingLayerObjects === 1 && hl.hiddenObjects === 1,
        JSON.stringify(hl && { ...hl, items: undefined }));
  check("摘要 errors＝白疊印1＋變形1＋RGB圖2＋遺失1＝5", r.summary.errors === 5, String(r.summary.errors));
  check("報告依嚴重度排序（error 在前）", Object.values(r.report)[0].level === "error");
  check("state.unchanged（存檔狀態、作用中工作區域、選取都沒變）", r.state.unchanged === true, JSON.stringify(r.state));
  check("檢查前是已存檔狀態", savedBefore === "true" && r.state.savedBefore === true);
  check("檢查前後 saved 不變", (await raw(`String(app.activeDocument.saved)`)) === savedBefore, savedBefore);
  check("選取還是 1 個", (await raw(`String(app.activeDocument.selection.length)`)) === "1");

  console.log("\n──── 4. 參數");
  const r2 = await checkDocument({ only: ["bleed"] });
  check("only:[bleed] 只有出血", Object.keys(r2.report).join(",") === "bleed", Object.keys(r2.report).join(","));
  const r3 = await checkDocument({ limit: 1 });
  check("limit:1 每類最多 1 筆、數量照算", byKind(r3, "bleed").items.length === 1 && byKind(r3, "bleed").count === 2);
  const rs = await checkDocument({ only: ["bleed"], bleedStrict: true });
  const sb = byKind(rs, "bleed").items.find((i) => i.name === "shortB");
  check("bleedStrict:true：3 筆，多了 shortB 下緣只有 1mm", byKind(rs, "bleed").count === 3 && sb && /下 1(\.0)?mm/.test(sb.shortBleed || ""), JSON.stringify(sb));
  check("bleedStrict:true：點狀文字仍不報", !names(rs, "bleed").includes("flushPointText"));
  const pt4 = await raw(`var t = app.activeDocument.pageItems.getByName("flushPointText"), b = t.visibleBounds, A = app.activeDocument.artboards[0].artboardRect; Math.round((b[0] - A[0]) * 1000) / 1000 + "," + Math.round((A[1] - b[1]) * 1000) / 1000 + "," + t.kind`);
  check("（前提）點狀文字確實貼齊左上", /^-?0,-?0,TextType\.POINTTEXT$/.test(pt4), pt4);
  const r4 = await checkDocument({ only: ["bleed"], bleed: 0 });
  check("bleed:0 不檢查出血", !r4.report.bleed);
  const r5 = await checkDocument({ only: ["bleed"], bleed: 5 });
  check("bleed:5、預設：3mm 出血不報（不是貼齊）", !names(r5, "bleed").some((n) => /bled/.test(n)) && byKind(r5, "bleed").count === 2, names(r5, "bleed").join(","));
  const r5s = await checkDocument({ only: ["bleed"], bleed: 5, bleedStrict: true });
  check("bleed:5＋bleedStrict：3mm 出血變成不足", names(r5s, "bleed").includes("bledR") && names(r5s, "bleed").includes("bledB"), names(r5s, "bleed").join(","));
  const r6 = await checkDocument({ only: ["links"], minPPI: 50 });
  check("minPPI:50 低解析消失", !r6.report.lowRes && !!r6.report.missingLinks);
  const r7 = await checkDocument({ only: ["stroke"], minStroke: 0.05 });
  check("minStroke:0.05 細線消失", !r7.report.thinStroke);
  const r8 = await checkDocument({ maxItems: 100 });
  check("物件數上限：沒超過就不標截斷", !r8.summary.truncated);
} finally {
  await restoreActive(TAG, before);
  try { fs.renameSync(GONE_MOVED, GONE); } catch {}
}

// ------------------------------------------------------------ 2. 乾淨文件
console.log("\n──── 2. 乾淨的 CMYK 文件");
const TAG2 = "__CHECK_CLEAN__";
before = await openTestDoc(TAG2, {
  body: HELPERS + `
    var L = d.layers[0];
    rect(L, -3, -3, 216, 303, "bg");                                   // 滿版底色，四邊出血 3mm
    var r = rect(L, 30, 30, 50, 50, "box"); r.stroked = true; r.strokeWidth = 0.5;
    place(L, ${q(CMYK)}, 100, 100, "cmyk");                            // CMYK、300ppi、100%
    var sa = d.spots.add(); sa.name = "CLEAN SPOT"; sa.colorType = ColorModel.SPOT; var ca = new CMYKColor(); ca.yellow = 100; sa.color = ca;
    var s = rect(L, 30, 200, 20, 20, "spot"); var sc = new SpotColor(); sc.spot = sa; s.fillColor = sc; s.fillOverprint = true;
    var t = L.textFrames.add(); t.contents = "標題"; t.position = [R0()[0] + 30 * 2.83464566929134, R0()[1] - 150 * 2.83464566929134];
  `,
});
try {
  const r = await checkDocument({});
  console.log("  " + JSON.stringify(r.summary));
  for (const [k, v] of Object.entries(r.report)) console.log(`   ${v.level.padEnd(5)} ${k}: ${v.count}`);
  check("零錯誤", r.summary.errors === 0, JSON.stringify(r.summary.byKind));
  check("零警告", r.summary.warnings === 0, JSON.stringify(r.summary.byKind));
  check("特別色疊印不算白色疊印、列在疊印清單", !r.report.whiteOverprint && byKind(r, "overprint").count === 1);
  check("CMYK 連結圖色彩空間讀到 CMYK、不報 RGB", byKind(r, "linkList").items[0]?.colorSpace === "CMYK" && !r.report.rgbImages);
  check("verdict", r.summary.verdict === "沒有找到錯誤或警告", r.summary.verdict);
} finally {
  await restoreActive(TAG2, before);
}

// ------------------------------------------------------------ 3. RGB 文件
console.log("\n──── 3. RGB 文件");
const TAG3 = "__CHECK_RGB__";
before = await openTestDoc(TAG3, {
  rgb: true,
  body: HELPERS.replace("var c = new CMYKColor(); c.cyan = 20; c.magenta = 40; p.fillColor = c;", "") + `
    var L = d.layers[0]; rect(L, -3, -3, 216, 303, "bg"); place(L, ${q(HI)}, 20, 20, "rgbimg");
  `,
});
try {
  const r = await checkDocument({});
  console.log("  " + JSON.stringify(r.summary));
  check("RGB 文件：rgbDocument 是 warn", r.report.rgbDocument && r.report.rgbDocument.level === "warn");
  check("RGB 文件：RGB 圖不當錯誤", !r.report.rgbImages && r.summary.errors === 0, JSON.stringify(r.summary.byKind));
  check("沒有特別色時不列 spots", !r.report.spots);
} finally {
  await restoreActive(TAG3, before);
}

// ------------------------------------------------------------ 5. 大文件
console.log("\n──── 5. 3000 個物件的大文件");
const TAG4 = "__CHECK_BIG__";
before = await openTestDoc(TAG4, {
  body: `
    var MM = 2.83464566929134, L = d.layers[0], A = d.artboards[0].artboardRect;
    for (var i = 0; i < 2000; i++) {
      var p = L.pathItems.rectangle(A[1] - (5 + Math.floor(i / 40) * 5) * MM, A[0] + (5 + (i % 40) * 5) * MM, 4 * MM, 4 * MM);
      p.strokeWidth = (i % 100 === 0) ? 0.1 : 0.5;
    }
    for (var g = 0; g < 100; g++) {
      var gr = L.groupItems.add();
      for (var k = 0; k < 4; k++) gr.pathItems.rectangle(A[1] - (260 + k) * MM, A[0] + (5 + g * 2) * MM, 1 * MM, 1 * MM);
    }
    for (var t = 0; t < 500; t++) { var tf = L.textFrames.add(); tf.contents = "文字" + t; tf.position = [A[0] + (t % 50) * 4 * MM, A[1] - (280 + Math.floor(t / 50)) * MM]; }
  `,
});
try {
  const n = await raw(`String(app.activeDocument.pageItems.length)`);
  const t0 = Date.now();
  const r = await checkDocument({});
  const ms = Date.now() - t0;
  console.log(`  物件 ${n} 個：${ms}ms（引擎內 ${r.engineMs}ms），走訪 ${r.scan.visited}，回傳 ${(JSON.stringify(r).length / 1024).toFixed(1)}KB`);
  console.log("  " + JSON.stringify(r.summary));
  check("大文件物件數 ≥ 3000", Number(n) >= 3000, n);
  check("細線 20 條", byKind(r, "thinStroke").count === 20, String(byKind(r, "thinStroke").count));
  check("未轉外框 500 框", byKind(r, "liveText").count === 500);
  check("每類最多 10 筆", Object.values(r.report).every((k) => !k.items || k.items.length <= 10));
  check("大文件 30 秒內", ms < 30000, `${ms}ms`);
  const r2 = await checkDocument({ maxItems: 500 });
  check("maxItems:500 → 標示已截斷", !!r2.summary.truncated && r2.scan.visited === 500, r2.summary.truncated);
} finally {
  await restoreActive(TAG4, before);
}

finish();
