/*
  測試共用：在自己新建的暫存文件上做事，做完關掉（不儲存），作用中文件切回原本那一份。
  暫存文件一律以 artboards[0].name === TAG 辨識；動手前先 assertActive，確認不了就中止，
  絕不碰使用者開著的檔案。
*/
import { runJsx } from "../src/runner.js";
import os from "os";
import path from "path";

// 需要「已存檔文件」的測試把檔案存在這裡（不會存到使用者的資料夾）
export const SCRATCH_AI = process.env.AI_TEST_DIR || path.join(os.tmpdir(), "illustrator-bridge-test");

let failed = 0;
export const check = (t, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${t}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};
export const failures = () => failed;
export const finish = () => {
  console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
  process.exit(failed === 0 ? 0 : 1);
};

export const raw = async (code, ms = 60000) => {
  const r = await runJsx({ action: "raw", code }, ms);
  if (!r.ok) throw new Error(r.error + (r.line ? `（第 ${r.line} 行）` : ""));
  return r.result;
};

export const q = (s) => JSON.stringify(String(s)).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

/** 目前作用中文件的名稱與 saved 狀態，給事後比對用（沒有文件回 null） */
export async function activeState() {
  const s = await raw(`app.documents.length ? app.activeDocument.name + "\\u0001" + app.activeDocument.saved + "\\u0001" + app.documents.length : ""`);
  if (!s) return null;
  const [name, saved, count] = s.split("\u0001");
  return { name, saved: saved === "true", count: Number(count) };
}

/** 關掉上一輪殘留的同標籤測試文件 */
export async function closeTestDocs(tag) {
  return raw(`
    var n = 0;
    for (var i = app.documents.length - 1; i >= 0; i--) {
      var d = app.documents[i];
      if (d.artboards.length && d.artboards[0].name === ${q(tag)}) { d.close(SaveOptions.DONOTSAVECHANGES); n++; }
    }
    n;`);
}

/**
 * 新建測試文件。body 是在新文件建立後執行的 ExtendScript（變數 d = 新文件）。
 * 回傳原本作用中的文件名稱（沒有則 null），收尾時交給 restoreActive。
 */
export async function openTestDoc(tag, { width = 595.28, height = 841.89, rgb = false, body = "" } = {}) {
  await closeTestDocs(tag);
  const before = await activeState();
  await raw(`
    var d = app.documents.add(DocumentColorSpace.${rgb ? "RGB" : "CMYK"}, ${width}, ${height});
    d.artboards[0].name = ${q(tag)};
    ${body}
    "ok";`, 120000);
  await assertActive(tag);
  return before;
}

export async function assertActive(tag) {
  const n = await raw(`app.documents.length ? app.activeDocument.artboards[0].name : "(無文件)"`);
  if (n !== tag) throw new Error(`作用中文件不是測試檔（artboard[0] = ${n}），中止`);
}

/** 關掉測試文件並把作用中文件切回原本那一份 */
export async function restoreActive(tag, before) {
  await closeTestDocs(tag);
  if (before && before.name) {
    await raw(`
      for (var i = 0; i < app.documents.length; i++) {
        if (app.documents[i].name === ${q(before.name)}) { app.documents[i].activate(); break; }
      }
      "ok";`);
  }
  const now = await activeState();
  return now;
}

export const scratchFile = (name) => path.join(SCRATCH_AI, name);
