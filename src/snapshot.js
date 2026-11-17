/*
  snapshot.js — take_snapshot 的 node 端：叫 Illustrator 匯出工作區域、用 sips 裁切／縮圖、
  讀成 base64 交給 MCP，最後刪掉自己建立的暫存檔（只刪明確路徑，用 fs.unlinkSync）。
*/

import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import os from "os";
import path from "path";
import { runJsx } from "./runner.js";

const execFileAsync = promisify(execFile);
const MM2PT = 2.83464566929134;
const SNAP_DIR = path.join(os.tmpdir(), "illustrator-bridge", "snap");
let counter = 0;

/**
 * 裁切範圍（mm，工作區域左上角起算、Y 向下）換算成匯出圖的像素範圍。
 * 超出工作區域的部分會被夾掉；完全落在外面回 error。
 *   crop    { x, y, w, h }（mm）
 *   abW/abH 工作區域寬高（mm）
 *   imgW/imgH 實際匯出的像素尺寸
 */
export function cropPixels(crop, abW, abH, imgW, imgH) {
  const n = (v) => Number(v);
  let { x, y, w, h } = { x: n(crop.x), y: n(crop.y), w: n(crop.w), h: n(crop.h) };
  if (![x, y, w, h, abW, abH, imgW, imgH].every(Number.isFinite)) return { error: "裁切參數不是數字" };
  if (!(w > 0 && h > 0)) return { error: "裁切的寬高要大於 0" };
  // 夾到工作區域內
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  const x1 = Math.min(abW, x + w), y1 = Math.min(abH, y + h);
  if (!(x1 > x0 && y1 > y0)) return { error: `裁切範圍完全在工作區域（${abW}×${abH}mm）外面` };
  const sx = imgW / abW, sy = imgH / abH; // 每 mm 幾像素（實測值，不用理論倍率，避免取整誤差）
  const px = Math.floor(x0 * sx), py = Math.floor(y0 * sy);
  const pw = Math.max(1, Math.min(imgW - px, Math.round((x1 - x0) * sx)));
  const ph = Math.max(1, Math.min(imgH - py, Math.round((y1 - y0) * sy)));
  return {
    x: px, y: py, w: pw, h: ph,
    clamped: x0 !== x || y0 !== y || x1 !== x + w || y1 !== y + h,
    mm: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
  };
}

/**
 * 決定匯出倍率（%，100% = 1pt → 1px）：讓「要看的範圍」長邊等於 maxSize。
 * 有裁切時看裁切範圍；但整張匯出的長邊不超過 maxExportPx，倍率也不超過 Illustrator 上限 776%。
 */
export function planScale({ abWmm, abHmm, maxSize, crop, maxExportPx = 8000 }) {
  const abLongPt = Math.max(abWmm, abHmm) * MM2PT;
  const focusLongPt = crop
    ? Math.max(Math.min(crop.w, abWmm), Math.min(crop.h, abHmm)) * MM2PT
    : abLongPt;
  // maxSize 是「上限」：Illustrator 把匯出範圍對齊像素格，結果可能少 1px，不硬補
  // （補上去再用 sips 縮回會多一次重新取樣，變糊又慢 0.1 秒）
  let scale = (maxSize / focusLongPt) * 100;
  const limits = [];
  if (scale > 776) { scale = 776; limits.push("Illustrator 匯出倍率上限 776%"); }
  if ((abLongPt * scale) / 100 > maxExportPx) {
    scale = (maxExportPx / abLongPt) * 100;
    limits.push(`整張匯出長邊上限 ${maxExportPx}px`);
  }
  return { scale, limits };
}

async function pixelSize(file) {
  const { stdout } = await execFileAsync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
  const w = /pixelWidth:\s*(\d+)/.exec(stdout), h = /pixelHeight:\s*(\d+)/.exec(stdout);
  return { w: w ? +w[1] : 0, h: h ? +h[1] : 0 };
}

function unlinkQuiet(file) {
  try { fs.unlinkSync(file); } catch {}
}

/**
 * 截圖主流程。回傳 { ok, data(base64), mimeType, meta } 或 { ok:false, error }。
 */
export async function takeSnapshot({ artboardIndex, maxSize = 1200, crop, format = "jpg" } = {}) {
  const t0 = Date.now();
  maxSize = Math.max(16, Math.min(4000, Math.round(Number(maxSize) || 1200)));
  format = format === "png" ? "png" : "jpg";

  // 先問工作區域尺寸，才算得出倍率（多一次來回，但匯出本身不用試錯）
  const ab = await runJsx({ action: "artboardSize", artboardIndex }, 30000);
  if (!ab.ok) return ab;
  const plan = planScale({ abWmm: ab.widthMM, abHmm: ab.heightMM, maxSize, crop });

  fs.mkdirSync(SNAP_DIR, { recursive: true });
  const base = path.join(SNAP_DIR, `snap-${process.pid}-${Date.now()}-${++counter}`);
  const out = `${base}.${format}`;
  const cropped = `${base}-crop.${format}`;
  const made = [out, cropped];
  try {
    const r = await runJsx(
      { action: "snapshot", artboardIndex: ab.index, scale: plan.scale, format, outPath: out },
      120000
    );
    if (!r.ok) return r;
    if (!fs.existsSync(out)) return { ok: false, error: `Illustrator 回報匯出完成，但找不到輸出檔：${out}` };

    let file = out;
    let size = await pixelSize(out);
    const meta = {
      artboardIndex: ab.index,
      artboardName: ab.name,
      artboardMM: { w: ab.widthMM, h: ab.heightMM },
      exportScalePct: Math.round(plan.scale * 100) / 100,
      exportedPx: { ...size },
    };
    if (plan.limits.length) meta.scaleLimitedBy = plan.limits;

    if (crop) {
      const c = cropPixels(crop, ab.widthMM, ab.heightMM, size.w, size.h);
      if (c.error) return { ok: false, error: c.error };
      await execFileAsync("sips", ["-c", String(c.h), String(c.w), "--cropOffset", String(c.y), String(c.x), out, "--out", cropped]);
      file = cropped;
      meta.cropMM = c.mm;
      meta.cropPx = { x: c.x, y: c.y, w: c.w, h: c.h };
      if (c.clamped) meta.cropNote = "裁切範圍超出工作區域，已夾到工作區域內";
    }

    size = await pixelSize(file);
    if (Math.max(size.w, size.h) > maxSize) {
      // 取整誤差或整張匯出時偶爾多 1px：統一縮到上限內
      await execFileAsync("sips", ["-Z", String(maxSize), file]);
      size = await pixelSize(file);
    }

    const buf = fs.readFileSync(file);
    meta.px = size;
    meta.bytes = buf.length;
    meta.ms = Date.now() - t0;
    meta.documentSavedUnchanged = r.savedBefore === r.savedAfter;
    if (r.activeArtboardRestored === false) meta.warning = "作用中的工作區域沒能切回原本那個";
    return { ok: true, data: buf.toString("base64"), mimeType: format === "png" ? "image/png" : "image/jpeg", meta };
  } finally {
    for (const f of made) unlinkQuiet(f);
  }
}
