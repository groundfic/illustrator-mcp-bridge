/*
  scripts.js — list_scripts／run_script：執行使用者現成的 .jsx（node 端）

  編碼：不用 $.evalFile。node 把 .jsx 讀成 UTF-8 字串（去掉 BOM），放進 payload；
  runner 送出前把 payload 的非 ASCII 全轉成 \uXXXX、暫存檔帶 BOM，引擎再 eval 這個字串。
  所以檔案有沒有 BOM 中文都不會亂碼（$.evalFile 讀沒有 BOM 的檔才會亂碼）。

  防護：
  - registry 標 headless:false 的一律拒絕（會開 ScriptUI 視窗或 alert，鎖死通道）
  - 沒登錄的檔案：原始碼有 alert／new Window 等就拒絕，除非呼叫端明講 assumeHeadless
  - 會改文件的先走 runWithBackup（改動前備份）；引擎的 userInteractionLevel 防護照常；逾時照 runner
  - 同一個行程同時只跑一支（Illustrator 會排隊，第二支常常卡到要強制結束）
*/

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { runJsx, runWithBackup } from "./runner.js";
import { findDialogCalls } from "./guard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REGISTRY_PATH = path.join(__dirname, "..", "scripts", "registry.json");
const TMP_DIR = path.join(os.tmpdir(), "illustrator-bridge");

export function expandHome(p) {
  if (!p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function loadRegistry(file = REGISTRY_PATH) {
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = {};
  for (const [name, e] of Object.entries(j.scripts || {})) out[name] = { name, ...e };
  return out;
}

/** 非 ASCII 全轉 \uXXXX 的 JSON：要放進「會被 eval 的程式碼」裡（U+2028 等在 ES3 字串裡是換行，會壞） */
function asciiJson(v) {
  return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/**
 * 讀 .jsx：處理 BOM、檢查是不是 UTF-8。回 { source, encoding } 或丟出說明清楚的錯誤。
 */
export function readScriptSource(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { source: buf.subarray(3).toString("utf8"), encoding: "UTF-8（有 BOM）" };
  }
  if (buf[0] === 0xff && buf[1] === 0xfe) return { source: buf.subarray(2).toString("utf16le"), encoding: "UTF-16LE（有 BOM）" };
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const sw = Buffer.from(buf.subarray(2));
    sw.swap16();
    return { source: sw.toString("utf16le"), encoding: "UTF-16BE（有 BOM）" };
  }
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return {
      source,
      encoding: "UTF-8（沒有 BOM）",
      encodingNote: "這支沒有 BOM：用 $.evalFile 或從選單跑時中文可能變亂碼；run_script 是讀進 node 再送，不受影響",
    };
  } catch {
    throw new Error(`${file} 不是 UTF-8 編碼（可能是 Big5 或 MacRoman），請先用文字編輯器另存成 UTF-8 再執行。`);
  }
}

/**
 * 送進引擎前的整理：#target／#targetengine 改成註解（eval 不認前置處理指令，行號保持不變）；
 * #include 不支援（相對路徑會對到暫存檔的位置）。回 { source, dialogHits, warnings, error }
 */
export function prepareSource(src) {
  const warnings = [];
  if (/^[ \t]*#include(path)?\b/m.test(src)) {
    return { error: "這支用了 #include／#includepath：run_script 是把原始碼讀進來送出，相對路徑會對不到。請改成無 #include 的版本，或請使用者從選單執行。" };
  }
  const targetEngine = /^[ \t]*#targetengine\b/m.test(src);
  const source = src.replace(/^([ \t]*)#(target|targetengine)\b/gm, "$1//#$2");
  if (/\$\.fileName\b/.test(src)) {
    warnings.push("這支用到 $.fileName：經 run_script 執行時它指向暫存檔，不是原檔位置；以它找旁邊檔案的部分會找不到。");
  }
  const dialogHits = findDialogCalls(source);
  if (targetEngine) dialogHits.push("#targetengine（常駐面板）");
  return { source, dialogHits, warnings };
}

function fileState(p) {
  const file = expandHome(p);
  try {
    const st = fs.statSync(file);
    return { path: file, exists: st.isFile(), size: st.size, mtime: new Date(st.mtimeMs).toISOString() };
  } catch {
    return { path: file, exists: false };
  }
}

function sameContent(a, b) {
  try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return null; }
}

/** list_scripts：登錄的指令碼與現況（檔案在不在、選單那份跟原始版是否一致） */
export function listScripts(reg = loadRegistry()) {
  return Object.values(reg).map((e) => {
    const main = fileState(e.path);
    const o = {
      name: e.name, title: e.title, purpose: e.purpose,
      headless: e.headless, runnable: e.headless === true && main.exists,
      path: main.path, exists: main.exists,
      target: e.target, requires: e.requires, modifiesDocument: e.modifiesDocument, effects: e.effects, status: e.status,
    };
    if (e.headless) {
      o.how = e.runner === "print-prepress"
        ? "params＝PARAMS（照 print-prepress 的 run_adobe.sh 組 PARAMS＋CONFIG＋lib.jsx），結果讀它寫出的 JSON"
        : `params 會放進 $.global.${e.configGlobal}（與 defaults 合併），結束後還原`;
      o.params = e.params;
      if (e.defaults && Object.keys(e.defaults).length) o.defaults = e.defaults;
      if (e.defaultsSource) o.defaultsSource = e.defaultsSource;
    } else {
      o.refuseReason = e.refuseReason;
      o.menuHint = e.menuHint;
    }
    if (e.headlessEvidence) o.evidence = e.headlessEvidence;
    if (e.menuCopy) {
      const c = fileState(e.menuCopy);
      o.menuCopy = { path: c.path, exists: c.exists, sameAsMain: main.exists && c.exists && c.path !== main.path ? sameContent(main.path, c.path) : (c.path === main.path ? true : null) };
    }
    if (!main.exists) o.problem = `找不到檔案：${main.path}`;
    if (e.notes) o.notes = e.notes;
    return o;
  });
}

/** 依名稱或路徑找到要跑的檔與登錄項目（路徑若是某個登錄項目的原始版或選單副本，也算登錄過） */
export function resolveScript({ name, path: p }, reg = loadRegistry()) {
  if (name) {
    const e = reg[name];
    if (!e) return { error: `沒有登錄這個名稱：${name}。可用的有：${Object.keys(reg).join("、")}（或直接給 path）` };
    return { entry: e, file: expandHome(e.path) };
  }
  if (!p) return { error: "要給 name（登錄名稱）或 path（.jsx 的絕對路徑）" };
  const file = path.resolve(expandHome(p));
  if (!path.isAbsolute(expandHome(p))) return { error: `path 要是絕對路徑（或 ~ 開頭）：${p}` };
  for (const e of Object.values(reg)) {
    for (const cand of [e.path, e.menuCopy]) if (cand && path.resolve(expandHome(cand)) === file) return { entry: e, file };
  }
  return { entry: null, file };
}

let busy = null;

/**
 * 執行一支指令碼。
 * args: { name | path, params, vars, timeoutSeconds, backup, assumeHeadless, configGlobal, prepressConfig }
 * opts: { maxTimeoutSeconds, run, runBackup }（測試與命令列用）
 */
export async function runScript(args = {}, opts = {}) {
  const reg = opts.registry || loadRegistry();
  const res = resolveScript(args, reg);
  if (res.error) return { ok: false, error: res.error };
  const { entry, file } = res;
  const label = entry ? entry.name : file;

  if (entry && entry.headless === false) {
    return {
      ok: false, refused: true, name: entry.name, path: file,
      error: `「${entry.title}」沒有無介面模式，已拒絕執行（沒有送進 Illustrator）。${entry.refuseReason || ""}`,
      hint: entry.menuHint || "請使用者從 Illustrator「檔案 → 指令碼 → 其他指令碼…」自己執行。",
    };
  }
  if (!fs.existsSync(file)) {
    return { ok: false, error: `找不到檔案：${file}${entry ? `（登錄名稱 ${entry.name} 的路徑 ${entry.path}）` : ""}` };
  }

  let read;
  try { read = readScriptSource(file); } catch (e) { return { ok: false, error: e.message }; }
  const prep = prepareSource(read.source);
  if (prep.error) return { ok: false, refused: true, path: file, error: prep.error };
  if (!entry && prep.dialogHits.length && !args.assumeHeadless) {
    return {
      ok: false, refused: true, path: file,
      error: `這支沒有登錄，原始碼裡有會開視窗的呼叫：${prep.dialogHits.join("、")}，已拒絕執行。` +
        "若你讀過程式碼、確認在給定的設定下一定走無介面路徑（例如設了某個 CONFIG 全域變數就跳過對話框），" +
        "請帶 configGlobal 與 assumeHeadless:true 再跑；否則請使用者從 Illustrator 選單執行。",
    };
  }

  // ---- 組 payload ----
  const payload = { action: "script" };
  const warnings = [...prep.warnings];
  let resultFile = null;
  if (entry && entry.runner === "print-prepress") {
    const root = expandHome(entry.prepressRoot);
    const confPath = expandHome(args.prepressConfig || process.env.PRINT_PREPRESS_CONFIG || path.join(root, "config.json"));
    if (!fs.existsSync(confPath)) {
      return { ok: false, error: `print-prepress 還沒有設定檔（${confPath}）。請使用者先執行：python3 "${path.join(root, "scripts", "setup_server.py")}"` };
    }
    let config, lib;
    try { config = JSON.parse(fs.readFileSync(confPath, "utf8")); } catch (e) { return { ok: false, error: `設定檔讀不起來：${confPath}：${e.message}` }; }
    try { lib = readScriptSource(path.join(root, "scripts", "lib.jsx")).source; } catch (e) { return { ok: false, error: `讀不到 lib.jsx：${e.message}` }; }
    fs.mkdirSync(TMP_DIR, { recursive: true });
    resultFile = path.join(TMP_DIR, `prepress-result-${process.pid}-${Date.now()}.json`);
    payload.prelude =
      `var PARAMS = ${asciiJson(args.params || {})};\nvar CONFIG = ${asciiJson(config)};\nvar RESULT_PATH = ${asciiJson(resultFile)};\n` + lib;
    // 同 run_adobe.sh：整支包 try，錯誤也走 fail() 寫結果
    payload.source = `try {\n${prep.source}\n} catch (e) { fail(e.message + "（第 " + e.line + " 行）"); }`;
  } else {
    const g = entry ? entry.configGlobal : args.configGlobal;
    if (g) {
      if (!/^[A-Za-z_$][\w$]*$/.test(g)) return { ok: false, error: `configGlobal 不是合法的變數名稱：${g}` };
      payload.configGlobal = g;
      payload.config = { ...((entry && entry.defaults) || {}), ...(args.params || {}) };
    } else if (args.params && Object.keys(args.params).length) {
      warnings.push("給了 params 但這支沒有 configGlobal，參數沒有傳進去。");
    }
    payload.source = prep.source;
    // 專案 _tools 那類「前面補 var OUT, DOC 再跑」的指令碼：在同一個函式範圍先宣告這些變數
    if (args.vars && Object.keys(args.vars).length) {
      const bad = Object.keys(args.vars).filter((k) => !/^[A-Za-z_$][\w$]*$/.test(k) || /^__aib/.test(k));
      if (bad.length) return { ok: false, error: `vars 的名稱不是合法的變數名稱：${bad.join("、")}` };
      payload.prelude = Object.entries(args.vars).map(([k, v]) => `var ${k} = ${asciiJson(v)};`).join("\n");
    }
  }

  const maxT = opts.maxTimeoutSeconds || 600;
  const timeoutS = Math.min(maxT, Math.max(5, args.timeoutSeconds || (entry && entry.timeoutSeconds) || 120));
  const modifies = entry ? entry.modifiesDocument !== false : true;
  const wantBackup = args.backup === undefined ? modifies : args.backup !== false;

  if (busy) return { ok: false, error: `上一支指令碼（${busy}）還沒回來，先等它結束再送（Illustrator 會排隊，重送常常卡死）。` };
  busy = label;
  const t0 = Date.now();
  let r;
  try {
    const run = opts.runBackup || runWithBackup;
    r = await run(payload, timeoutS * 1000, { enabled: wantBackup });
  } catch (e) {
    return { ok: false, name: entry?.name, path: file, error: e.message };
  } finally {
    busy = null;
  }

  const out = {
    ok: !!r.ok, name: entry ? entry.name : null, path: file, registered: !!entry,
    elapsedMs: Date.now() - t0, scriptMs: r.ms, encoding: read.encoding,
  };
  if (read.encodingNote) out.encodingNote = read.encodingNote;
  if (r.ok) out.result = r.result; else { out.error = r.error; if (r.line) out.line = r.line; }
  if (payload.configGlobal) { out.configGlobal = payload.configGlobal; out.configSent = payload.config; out.configCleared = r.configCleared; }
  if (resultFile) {
    try {
      out.result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
      out.ok = out.ok && out.result.ok !== false;
      if (out.result.ok === false) out.error = out.result.error;
    } catch {
      out.ok = false;
      out.error = out.error || "指令碼沒有寫出結果檔（可能中途出錯或還在跑）；先看輸出檔有沒有出現，不要重送。";
    }
    try { fs.unlinkSync(resultFile); } catch {}
  } else if (out.ok && entry && entry.failPattern && typeof out.result === "string" && new RegExp(entry.failPattern).test(out.result)) {
    out.ok = false;
    out.error = `指令碼回報失敗：${out.result}`;
  }
  if (r.activeDocument !== undefined) out.activeDocument = r.activeDocument;
  if (r.backup !== undefined) { out.backup = r.backup; out.backupInfo = r.backupInfo; }
  if (warnings.length) out.warnings = warnings;
  return out;
}

export { runJsx };
