/*
  改動前自動備份的實測（需要 Illustrator）。
  在暫存文件上做：存檔到 scratchpad → 改名（應備份）→ 再改名（10 分鐘內，沿用）→
  raw backup:false（不備份）→ 未存檔新文件（不備份、不報錯）。
  備份寫到 scratchpad 底下的獨立資料夾，不碰正式的備份資料夾。
*/
import fs from "fs";
import path from "path";
import { runWithBackup } from "../src/runner.js";
import { check, finish, raw, q, openTestDoc, assertActive, restoreActive, scratchFile, SCRATCH_AI } from "./_testdoc.js";

const TAG = "__BACKUP_TEST__";
const TAG2 = "__BACKUP_TEST_UNSAVED__";
const BK = path.join(SCRATCH_AI, `backup-test-${Date.now()}`); // 每輪獨立，避免上一輪的去重紀錄干擾
const AI = scratchFile("backup-test.ai");
fs.mkdirSync(SCRATCH_AI, { recursive: true });
fs.mkdirSync(BK, { recursive: true });
const opts = { backupOptions: { dir: BK } };

const before = await openTestDoc(TAG);
console.log("原本作用中文件：", before ? `${before.name}（saved=${before.saved}）` : "（無）");

try {
  console.log("\n──── 1. 存到 scratchpad");
  await raw(`
    var d = app.activeDocument;
    d.layers[0].pathItems.rectangle(500, 50, 100, 100);
    d.saveAs(new File(${q(AI)}), new IllustratorSaveOptions());
    d.fullName.fsName;`, 120000);
  check("已存檔", fs.existsSync(AI), `${fs.statSync(AI).size} bytes`);

  console.log("\n──── 2. rename（應備份）");
  await assertActive(TAG);
  const r1 = await runWithBackup({ action: "rename", renames: [{ index: 0, name: TAG }] }, 60000, opts);
  console.log("  backup:", r1.backup, JSON.stringify(r1.backupInfo));
  check("回傳帶 backup 路徑", !!r1.backup && fs.existsSync(r1.backup));
  check("備份檔名＝時間-原檔名", /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-backup-test\.ai$/.test(path.basename(r1.backup || "")));
  check("備份內容與磁碟原檔大小相同", r1.backup && fs.statSync(r1.backup).size === fs.statSync(AI).size);
  check("備份說明有講未存檔修改救不回", /尚未存檔/.test(r1.backupInfo.note || ""));
  const full = await raw(`app.activeDocument.fullName.fsName`);
  check("文件的存檔路徑沒被改掉", path.resolve(full) === path.resolve(fs.realpathSync(AI)) || full === AI, full);

  console.log("\n──── 3. 10 分鐘內再改一次（應沿用，不重複備份）");
  const n0 = fs.readdirSync(BK).length;
  // 先讓文件有未存檔修改，驗證 warning
  await raw(`app.activeDocument.layers[0].pathItems.rectangle(300, 50, 20, 20); "ok"`);
  const r2 = await runWithBackup({ action: "rename", renames: [{ index: 0, name: TAG }] }, 60000, opts);
  console.log("  backup:", r2.backup, JSON.stringify(r2.backupInfo));
  check("沿用上一次的備份", r2.backupInfo.reused === true && r2.backup === r1.backup);
  check("沒有多出備份檔", fs.readdirSync(BK).length === n0);
  check("有未存檔修改時加 warning", /尚未存檔/.test(r2.backupInfo.warning || ""));

  console.log("\n──── 4. raw backup:false");
  const r3 = await runWithBackup({ action: "raw", code: "app.activeDocument.name" }, 60000, { ...opts, enabled: false });
  check("backup:false 不備份", r3.ok && r3.backup === null && r3.backupInfo.skipped === "disabled");

  console.log("\n──── 5. 未存檔過的新文件");
  const b2 = await openTestDoc(TAG2);
  try {
    const r4 = await runWithBackup({ action: "rename", renames: [{ index: 0, name: TAG2 }] }, 60000, opts);
    console.log("  ", JSON.stringify({ ok: r4.ok, backup: r4.backup, info: r4.backupInfo }));
    check("未存檔文件不備份、不報錯", r4.ok && r4.backup === null && r4.backupInfo.skipped === "unsaved" && !r4.backupInfo.warning);
  } finally {
    await restoreActive(TAG2, b2);
  }
} finally {
  const now = await restoreActive(TAG, before);
  console.log("\n收尾後作用中文件：", now ? `${now.name}（saved=${now.saved}）` : "（無）");
  check("作用中文件已切回原本那一份", (now && now.name) === (before && before.name));
  if (before) check("原本文件的 saved 狀態沒變", now.saved === before.saved);
  // 本輪自己建立的備份資料夾：逐一刪檔再移除空資料夾
  for (const f of fs.readdirSync(BK)) { try { fs.unlinkSync(path.join(BK, f)); } catch {} }
  try { fs.rmdirSync(BK); } catch {}
}

finish();
