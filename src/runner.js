/*
  runner.js — 與 Illustrator 的實際通道
  組出暫存 jsx → osascript → 取回 JSON。與 MCP 無關，可獨立測試。
*/

import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { findDialogCalls, dialogCallError } from "./guard.js";
import { backupBeforeChange, BACKUP_NOTE } from "./backup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = path.join(__dirname, "jsx", "engine.jsx");

// 多版本並存時指定要用哪一版；預設交給 bundle id，會指到最後註冊的那一版
export const APP_ID = process.env.AI_BRIDGE_APP_ID || "com.adobe.illustrator";
const TMP_DIR = path.join(os.tmpdir(), "illustrator-bridge");
const KEEP_TMP = process.env.AI_BRIDGE_KEEP_TMP === "1";

let runCounter = 0;

export function log(msg) {
  // 一律走 stderr，stdout 是 MCP 的通道
  process.stderr.write(`[Illustrator Bridge] ${msg}\n`);
}

const execFileAsync = promisify(execFile);

/** 非 ASCII 全轉 \uXXXX：中文名稱在 AppleScript ↔ stdout 之間不會被吃掉 */
function asciiJson(obj) {
  return JSON.stringify(obj).replace(
    /[\u007f-\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
}

export async function illustratorRunning() {
  try {
    const { stdout } = await execFileAsync("pgrep", ["-x", "Adobe Illustrator"]);
    return stdout.trim().length > 0;
  } catch {
    return false; // pgrep 找不到就是 exit 1
  }
}

/**
 * 把 payload 與引擎組成一支暫存 jsx，丟進 Illustrator 執行，取回 JSON 結果。
 * 暫存檔一定要帶 UTF-8 BOM，否則 ExtendScript 會把中文讀成亂碼。
 */
export async function runJsx(payload, timeoutMs = 120000) {
  // 會開對話框的腳本一送進去就鎖死通道，在這裡就擋下（index.js 與測試都走這條路）
  if (payload && payload.action === "raw") {
    const hits = findDialogCalls(payload.code || "");
    if (hits.length) throw new Error(dialogCallError(hits));
  }
  if (!(await illustratorRunning())) {
    throw new Error(
      "Illustrator 沒有在執行。請先開啟 Adobe Illustrator（本伺服器不會自動啟動它，以免長時間卡住）。"
    );
  }

  const engine = fs.readFileSync(ENGINE_PATH, "utf8").replace(/^\uFEFF/, "");
  const script =
    "\uFEFF" + `$.global.AI_PAYLOAD = ${asciiJson(payload)};\n\n` + engine;

  fs.mkdirSync(TMP_DIR, { recursive: true });
  const file = path.join(TMP_DIR, `run-${process.pid}-${++runCounter}.jsx`);
  fs.writeFileSync(file, script, "utf8");

  const applescript = [
    `with timeout of ${Math.ceil(timeoutMs / 1000)} seconds`,
    `  tell application id "${APP_ID}"`,
    `    do javascript (POSIX file "${file.replace(/["\\]/g, "\\$&")}")`,
    `  end tell`,
    `end timeout`,
  ].join("\n");

  let stdout;
  try {
    const res = await execFileAsync("osascript", ["-e", applescript], {
      timeout: timeoutMs + 5000,
      maxBuffer: 8 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (err) {
    if (err.killed) {
      throw new Error(
        `執行逾時（${timeoutMs / 1000} 秒）。Illustrator 可能有對話框擋著，或檔案太大仍在處理 —— 請先切到 Illustrator 看一眼，指令有可能其實已經完成。`
      );
    }
    const detail = (err.stderr || err.message || "").trim();
    if (/-1743|not (been )?authori[sz]ed|Not authorized/i.test(detail)) {
      throw new Error(
        `沒有自動化權限。請到「系統設定 → 隱私權與安全性 → 自動化」，勾選你執行 Claude Code 的終端機下方的「Adobe Illustrator」。原始訊息：${detail}`
      );
    }
    throw new Error(`osascript 失敗：${detail}`);
  } finally {
    if (!KEEP_TMP) { try { fs.unlinkSync(file); } catch {} }
  }

  const raw = stdout.trim();
  if (!raw) throw new Error("Illustrator 沒有回傳任何結果（引擎可能中途中斷）。");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`無法解析 Illustrator 的回應：${raw.slice(0, 500)}`);
  }
}


/**
 * 會改動作用中文件的動作走這裡：先問 Illustrator 目前文件存在哪，
 * 把磁碟上的檔案複製一份到備份資料夾，再執行。多一次 osascript 來回（約 0.2～0.3 秒）。
 * 結果會加上：
 *   backup      備份檔路徑（沒備份時 null）
 *   backupInfo  { reused, skipped, note, warning }
 */
export async function runWithBackup(payload, timeoutMs, opts = {}) {
  let info = { backup: null, reused: false, skipped: "disabled" };
  let unsavedEdits = false;
  if (opts.enabled !== false) {
    const st = await runJsx({ action: "docState" }, 30000);
    if (!st.hasDocument) info = { backup: null, reused: false, skipped: "noDocument" };
    else {
      info = backupBeforeChange(st.fullName, opts.backupOptions);
      unsavedEdits = st.fullName ? st.saved === false : false;
    }
  }
  const r = await runJsx(payload, timeoutMs);
  const meta = { reused: !!info.reused };
  if (info.skipped) meta.skipped = info.skipped;
  if (info.reason) meta.reason = info.reason;
  if (info.backup) meta.note = BACKUP_NOTE;
  if (info.skipped === "unsaved") meta.note = "這份文件從沒存過檔，沒有可備份的檔案。";
  const warns = [];
  if (info.warning) warns.push(info.warning);
  if (info.backup && unsavedEdits) warns.push("改動前文件已有尚未存檔的修改，那些修改不在備份裡。");
  if (warns.length) meta.warning = warns.join(" ");
  if (r && typeof r === "object") { r.backup = info.backup; r.backupInfo = meta; }
  return r;
}
