/*
  get_document_info 擴充的實測（需要 Illustrator）。暫存文件，跑完關掉。
  內容：子圖層、特別色、連結圖（300ppi）、嵌入圖（縮 50% → 600ppi）、遺失連結、文字框。
  另做一份上千文字框的大文件量耗時。
*/
import fs from "fs";
import { runJsx } from "../src/runner.js";
import { enrichDocInfo } from "../src/docinfo.js";
import { check, finish, raw, q, openTestDoc, restoreActive, scratchFile, SCRATCH_AI } from "./_testdoc.js";

const TAG = "__INFO_TEST__";
const TAG2 = "__INFO_BIG__";
const AI = scratchFile("docinfo-test.ai");
fs.mkdirSync(SCRATCH_AI, { recursive: true });

// 測試用影像：800×800px、300ppi PNG（用 sips 從 Illustrator 匯出的白圖轉）
const IMG = scratchFile("info-300.png");
const GONE = scratchFile("info-gone.png");
const GONE_MOVED = scratchFile("info-gone-moved.png");
for (const f of [GONE_MOVED]) { try { fs.unlinkSync(f); } catch {} }

const info = async (extra = {}) => {
  const r = await runJsx({ action: "info", ...extra }, 180000);
  if (r.document) await enrichDocInfo(r.document);
  return r;
};

const before = await openTestDoc(TAG, {
  body: `
    var MM = 2.83464566929134;
    // 先在這份文件匯出一張 800×800px 圖給置入用（100% = 1pt→1px）
    var A = d.artboards[0].artboardRect;
    d.artboards.add([A[0], A[1], A[0] + 800, A[1] - 800]);
    d.artboards.setActiveArtboardIndex(1);
    var po = new ExportOptionsPNG24(); po.artBoardClipping = true; po.horizontalScale = 100; po.verticalScale = 100;
    d.exportFile(new File(${q(scratchFile("info-src.png"))}), ExportType.PNG24, po);
    d.artboards.remove(1);
    d.artboards.setActiveArtboardIndex(0);
    "ok";
  `,
});
const { execFileSync } = await import("child_process");
execFileSync("sips", ["-s", "dpiWidth", "300", "-s", "dpiHeight", "300", scratchFile("info-src.png"), "--out", IMG]);
fs.copyFileSync(IMG, GONE);

try {
  await raw(`
    var d = app.activeDocument;
    var L0 = d.layers[0]; L0.name = "底圖";
    var L1 = d.layers.add(); L1.name = "文字";
    var sub = L1.layers.add(); sub.name = "子圖層A";
    var L2 = d.layers.add(); L2.name = "鎖定隱藏";
    L2.pathItems.rectangle(100, 100, 10, 10);
    // 特別色（英文名，中文名在同一段設定會亂碼，這裡不測）
    var sp = d.spots.add(); sp.name = "TEST SPOT 485"; sp.colorType = ColorModel.SPOT;
    var cc = new CMYKColor(); cc.magenta = 95; cc.yellow = 100; sp.color = cc;
    // 連結 300ppi、嵌入縮 50%、待會兒要讓它遺失的連結
    var a = L0.placedItems.add(); a.file = new File(${q(IMG)}); a.name = "連結300";
    var b = L0.placedItems.add(); b.file = new File(${q(IMG)}); b.resize(50, 50); b.embed();
    var g = L0.placedItems.add(); g.file = new File(${q(GONE)}); g.name = "會遺失";
    // 文字：兩個有字、一個空的
    var t1 = L1.textFrames.add(); t1.contents = "標題文字";
    var t2 = sub.textFrames.add(); t2.contents = "內文";
    var t3 = L1.textFrames.add(); t3.contents = "";
    d.activeLayer = L0;
    L2.visible = false; L2.locked = true;   // 最後才鎖：鎖住的圖層若是作用中圖層，之後置入會失敗
    d.saveAs(new File(${q(AI)}), new IllustratorSaveOptions());
    "ok";`, 120000);
  fs.renameSync(GONE, GONE_MOVED); // 存檔後把連結檔移走 → 遺失

  const savedBefore = await raw(`String(app.activeDocument.saved)`);

  console.log("\n──── 1. 摘要模式（預設）");
  const t0 = Date.now();
  const s = await info();
  const d = s.document;
  console.log(`  耗時 ${Date.now() - t0}ms（引擎內 ${d.ms}ms）`);
  console.log(JSON.stringify(d, null, 1).slice(0, 3000));
  check("mode = summary", d.mode === "summary");
  check("fullName 是存檔路徑", d.fullName && d.fullName.endsWith("docinfo-test.ai"), d.fullName);
  check("色彩模式 CMYK、尺規單位有值", d.colorSpace === "CMYK" && !!d.rulerUnits, d.rulerUnits);
  check("saved 與 hasUnsavedChanges 一致", d.saved === !d.hasUnsavedChanges);
  check("圖層數含子圖層 = 4", d.layers.count === 4, String(d.layers.count));
  check("摘要不展開子圖層", d.layers.items.every((l) => !l.sublayers));
  const locked = d.layers.items.find((l) => l.name === "鎖定隱藏");
  check("鎖定隱藏圖層標示正確", locked && locked.locked === true && locked.visible === false && locked.items === 1);
  check("色票摘要只列 5 筆", d.swatches.count > 5 && d.swatches.items.length === 5);
  check("特別色 1 個", d.spots.count === 1 && d.spots.items[0].name === "TEST SPOT 485", JSON.stringify(d.spots.items));
  check("特別色色值", d.spots.items[0].values && d.spots.items[0].values.m === 95);
  check("連結 2、嵌入 1、遺失 1", d.links.linked === 2 && d.links.embedded === 1 && d.links.missing === 1,
        `${d.links.linked}/${d.links.embedded}/${d.links.missing}`);
  const l300 = d.links.items.find((x) => x.kind === "連結" && !x.missing);
  check("連結圖 300ppi、800×800px", l300 && l300.effectivePPI === 300 && l300.pixels.w === 800, JSON.stringify(l300));
  check("連結圖色彩空間由 sips 讀到", l300 && l300.colorSpace === "RGB", l300 && l300.colorSpace);
  const emb = d.links.items.find((x) => x.kind === "嵌入");
  check("嵌入圖縮 50% → 600ppi", emb && emb.effectivePPI === 600, JSON.stringify(emb));
  check("嵌入圖有色彩空間", emb && !!emb.colorSpace, emb && emb.colorSpace);
  const miss = d.links.items.find((x) => x.missing);
  check("遺失連結標示 missing", !!miss && miss.path === null);
  check("遺失連結路徑從 XMP 找回", (d.links.missingPaths || []).some((p) => p.endsWith("info-gone.png")), JSON.stringify(d.links.missingPaths));
  check("文字框 3、未轉外框 2", d.text.textFrames === 3 && d.text.liveText === 2, JSON.stringify(d.text));
  check("字型至少 1 個且有 frames 數", d.fonts.count >= 1 && d.fonts.items[0].frames >= 1, JSON.stringify(d.fonts.items));
  check("字型掃描完整", d.fonts.scan.complete === true);

  console.log("\n──── 2. sections 詳細模式");
  const s2 = await info({ sections: ["layers", "swatches", "links"], limit: 500 });
  const d2 = s2.document;
  check("mode = detail", d2.mode === "detail");
  check("色票全列", d2.swatches.items.length === d2.swatches.count, `${d2.swatches.items.length}/${d2.swatches.count}`);
  const txt = d2.layers.items.find((l) => l.name === "文字");
  check("子圖層樹展開", txt && txt.sublayers && txt.sublayers[0].name === "子圖層A");
  check("沒指定的 spots 只回數量", d2.spots.count === 1 && d2.spots.items === undefined);
  check("沒指定 fonts 就不掃描", d2.fonts.count === null);
  check("沒指定 artboards 就不列", d2.artboards === undefined);
  const types = new Set(d2.swatches.items.map((x) => x.type));
  check("色票類型涵蓋 印刷色／特別色／漸層／圖樣", ["印刷色", "特別色", "漸層", "圖樣"].every((t) => types.has(t)), [...types].join("、"));

  console.log("\n──── 3. lite（connection_status 用）");
  const s3 = await runJsx({ action: "info", lite: true });
  check("lite 只有工作區域等基本欄位", s3.document.artboards && s3.document.layers === undefined);

  check("讀取前後 saved 狀態不變", (await raw(`String(app.activeDocument.saved)`)) === savedBefore, savedBefore);
} finally {
  await restoreActive(TAG, before);
  try { fs.renameSync(GONE_MOVED, GONE); } catch {}
}

console.log("\n──── 4. 大文件：1500 個文字框（其中 20 個長文）");
const b2 = await openTestDoc(TAG2, {
  body: `
    var L = d.layers[0], longText = "";
    for (var k = 0; k < 300; k++) longText += "很長的內文段落測試字串\\r";
    for (var i = 0; i < 1500; i++) {
      var t = L.textFrames.add(); t.contents = i < 20 ? longText : ("短文字" + i);
      t.position = [ (i % 40) * 14, -Math.floor(i / 40) * 14 ];
    }
  `,
});
try {
  for (const opt of [{}, { sections: ["fonts"] }, { sections: ["artboards"] }]) {
    const t0 = Date.now();
    const r = await info(opt);
    const d = r.document;
    console.log(`  ${JSON.stringify(opt)}：${Date.now() - t0}ms（引擎內 ${d.ms}ms），fonts=${d.fonts.count}，掃描=${JSON.stringify(d.fonts.scan || null)}，回傳 ${(JSON.stringify(r).length / 1024).toFixed(1)}KB`);
  }
  const r = await info();
  check("大文件文字框數正確", r.document.text.textFrames === 1500);
} finally {
  await restoreActive(TAG2, b2);
}

finish();
