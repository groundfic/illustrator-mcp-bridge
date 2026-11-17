/*
  docinfo.js — get_document_info 的 node 端補充
  - 連結圖檔的色彩空間：DOM 只給嵌入影像的色彩空間，連結檔用 macOS 內建 sips 讀檔頭
  - 遺失連結的路徑：DOM 讀不到，從 XMP 連結清單裡找「磁碟上已不存在」的路徑
*/

import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";

const execFileAsync = promisify(execFile);
const RASTER_EXT = /\.(jpe?g|png|tiff?|psd|psb|gif|bmp|heic|webp|jp2)$/i;
const MAX_SIPS = 60;

export const SECTION_NAMES = ["artboards", "layers", "swatches", "spots", "links", "fonts", "text"];

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, "&");
}

/** XMP 裡的 stRef:filePath 可能是 POSIX 路徑或 file:// URL */
export function manifestToPath(p) {
  let s = decodeXml(p).trim();
  if (/^file:\/\//i.test(s)) {
    try { s = decodeURIComponent(new URL(s).pathname); } catch {}
  }
  return s;
}

export async function colorSpaceOf(file) {
  try {
    const { stdout } = await execFileAsync("sips", ["-g", "space", file], { timeout: 10000 });
    const m = /space:\s*(\S+)/.exec(stdout);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** 就地補充 engine 回傳的 document 物件 */
export async function enrichDocInfo(doc) {
  if (!doc || !doc.links) return doc;
  const items = doc.links.items || [];
  const cache = new Map(); // 同一張圖置入多次只讀一次
  for (const it of items) {
    if (it.kind !== "連結" || it.missing || !it.path || !RASTER_EXT.test(it.path)) continue;
    if (!cache.has(it.path)) {
      if (cache.size >= MAX_SIPS) { doc.links.colorSpaceNote = `只讀了前 ${MAX_SIPS} 個連結檔的色彩空間`; break; }
      cache.set(it.path, await colorSpaceOf(it.path));
    }
    it.colorSpace = cache.get(it.path);
  }
  if (doc.links.manifestPaths) {
    const seen = new Set();
    const missing = [];
    for (const raw of doc.links.manifestPaths) {
      const p = manifestToPath(raw);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      if (!fs.existsSync(p)) missing.push(p);
    }
    delete doc.links.manifestPaths;
    doc.links.missingPaths = missing;
    doc.links.missingNote =
      "遺失的連結 Illustrator 讀不到路徑；missingPaths 是從檔案上次存檔時記下的連結清單比對出「磁碟上已不存在」的路徑，未存檔的新連結不在其中。";
  }
  return doc;
}
