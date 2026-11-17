/*
  backup.js — 改動文件前的自動備份（node 端）

  備份的是「磁碟上那個檔案」，也就是使用者上次存檔時的狀態；
  Illustrator 裡還沒存檔的修改不在備份裡，救不回來。
  刻意不在 ExtendScript 裡 saveAs：那會把文件的存檔路徑改到備份檔上。

  規則：
  - 同一個檔 10 分鐘內備份過就不再備份（大檔案避免洗版）；
    檔案自上次備份後沒變過（大小與修改時間相同）也沿用舊備份
  - 單檔超過 500MB 略過，回傳 warning
  - 啟動時清掉 30 天以上的舊備份（只認本模組產生的檔名格式）
*/

import fs from "fs";
import os from "os";
import path from "path";

export const DEFAULT_BACKUP_DIR =
  process.env.AI_BRIDGE_BACKUP_DIR ||
  path.join(os.homedir(), "Library", "Application Support", "illustrator-bridge", "backup");

export const DEDUPE_MS = 10 * 60 * 1000;
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_BYTES = 500 * 1024 * 1024;

const INDEX_FILE = "index.json";
// 2026-11-15T14-03-22-<原檔名>：ISO 時間（本地時間），冒號換成連字號（Finder 會把冒號顯示成斜線）
const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:\.\d+)?-/;

export const BACKUP_NOTE =
  "備份的是磁碟上那個檔案（上次存檔時的狀態）；Illustrator 裡尚未存檔的修改不在備份裡。";

const pad = (n) => String(n).padStart(2, "0");

/** 本地時間的 ISO 樣式戳記，可安全當檔名 */
export function stampOf(date) {
  const d = new Date(date);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
  );
}

/** 從備份檔名解析出建立時間（本地時間）；不是本模組的檔名回 null */
export function parseStamp(fileName) {
  const m = STAMP_RE.exec(fileName);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(t) ? t : null;
}

function readIndex(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, INDEX_FILE), "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

function writeIndex(dir, index) {
  const file = path.join(dir, INDEX_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 1), "utf8");
  fs.renameSync(tmp, file); // 多個 MCP 行程同時寫時，至少不會寫出半個 JSON
}

/**
 * 改動前備份。回傳：
 *   { backup: 路徑|null, reused: bool, skipped: 原因|undefined, warning: 文字|undefined }
 * 不會丟例外（備份失敗不該擋住正事），失敗時以 warning 回報。
 */
export function backupBeforeChange(fullPath, opts = {}) {
  const dir = opts.dir || DEFAULT_BACKUP_DIR;
  const now = opts.now === undefined ? Date.now() : opts.now;
  const dedupeMs = opts.dedupeMs === undefined ? DEDUPE_MS : opts.dedupeMs;
  const maxBytes = opts.maxBytes === undefined ? MAX_BYTES : opts.maxBytes;

  if (!fullPath) return { backup: null, reused: false, skipped: "unsaved" };

  let st;
  try {
    st = fs.statSync(fullPath);
  } catch {
    return { backup: null, reused: false, skipped: "missing",
             warning: `文件的存檔路徑在磁碟上找不到（${fullPath}），沒有備份。` };
  }
  if (!st.isFile()) return { backup: null, reused: false, skipped: "notFile", warning: `不是一般檔案，沒有備份：${fullPath}` };
  if (st.size > maxBytes) {
    return {
      backup: null, reused: false, skipped: "tooLarge",
      warning: `檔案 ${(st.size / 1048576).toFixed(0)}MB，超過自動備份上限 ${(maxBytes / 1048576).toFixed(0)}MB，這次沒有備份。要保險請先手動另存一份。`,
    };
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
    const index = readIndex(dir);
    const prev = index[fullPath];
    if (prev && prev.backup && fs.existsSync(prev.backup)) {
      const recent = now - prev.at < dedupeMs;
      const unchanged = prev.size === st.size && prev.mtimeMs === st.mtimeMs;
      if (recent || unchanged) {
        return { backup: prev.backup, reused: true, backedUpAt: new Date(prev.at).toISOString(),
                 reason: recent ? "10 分鐘內已備份過" : "檔案自上次備份後沒有變動" };
      }
    }

    const base = path.basename(fullPath);
    let target = path.join(dir, `${stampOf(now)}-${base}`);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${stampOf(now)}.${n}-${base}`);
    fs.copyFileSync(fullPath, target, fs.constants.COPYFILE_EXCL);

    index[fullPath] = { at: now, backup: target, size: st.size, mtimeMs: st.mtimeMs };
    writeIndex(dir, index);
    return { backup: target, reused: false };
  } catch (e) {
    return { backup: null, reused: false, skipped: "error", warning: `備份失敗（${e.message}），改動照常進行。` };
  }
}

/**
 * 清掉 maxAge 以上的舊備份。只刪「本模組檔名格式」的一般檔案，逐一以明確路徑刪除。
 * 回傳刪掉的檔名清單。
 */
export function cleanupOldBackups(opts = {}) {
  const dir = opts.dir || DEFAULT_BACKUP_DIR;
  const now = opts.now === undefined ? Date.now() : opts.now;
  const maxAge = opts.maxAgeMs === undefined ? MAX_AGE_MS : opts.maxAgeMs;
  const removed = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed; // 資料夾還不存在
  }
  for (const name of names) {
    const t = parseStamp(name);
    if (t === null || now - t <= maxAge) continue;
    const file = path.join(dir, name);
    try {
      if (!fs.lstatSync(file).isFile()) continue;
      fs.unlinkSync(file);
      removed.push(name);
    } catch {}
  }
  // 索引裡指向已不存在檔案的紀錄一併拿掉
  const index = readIndex(dir);
  let dirty = false;
  for (const k of Object.keys(index)) {
    if (!index[k] || !index[k].backup || !fs.existsSync(index[k].backup)) { delete index[k]; dirty = true; }
  }
  if (dirty) { try { writeIndex(dir, index); } catch {} }
  return removed;
}
