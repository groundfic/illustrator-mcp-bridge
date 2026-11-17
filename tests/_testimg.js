/*
  測試用圖檔：純色 PNG（指定像素與 DPI），CMYK TIFF 用 macOS 內建 sips 從 PNG 轉。
  不依賴 Illustrator 匯出，檔案寫到呼叫端指定的路徑。
*/
import zlib from "zlib";
import fs from "fs";
import { execFileSync } from "child_process";

function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** RGB PNG，w×h 像素、dpi 寫進 pHYs */
export function makePng(file, w, h, dpi = 72, rgb = [200, 60, 40]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  const ppm = Math.round(dpi / 0.0254);
  const phys = Buffer.alloc(9); phys.writeUInt32BE(ppm, 0); phys.writeUInt32BE(ppm, 4); phys[8] = 1;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("pHYs", phys),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]));
  return file;
}

/** 從 PNG 轉 CMYK TIFF（sips + 系統內建 Generic CMYK 描述檔） */
export function makeCmykTiff(pngFile, out) {
  execFileSync("sips", ["-s", "format", "tiff", "--matchTo", "/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc", pngFile, "--out", out], { stdio: "ignore" });
  return out;
}
