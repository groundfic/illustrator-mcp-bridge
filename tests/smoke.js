// 逐段驗證：連線 → 試算 → 實際建立 → 讀回驗證 → 關掉自己開的新文件
import { runJsx } from "../src/runner.js";
import { activeState, closeTestDocs, restoreActive } from "./_testdoc.js";

const TAG = "名片-正"; // 新文件第一個工作區域的名稱，收尾時靠它找到測試文件
const before = await activeState();

const step = async (title, payload) => {
  process.stdout.write(`\n──── ${title}\n`);
  const r = await runJsx(payload);
  console.log(JSON.stringify(r, null, 1).slice(0, 2000));
  return r;
};

const 表單 = [
  { name: "名片-正", width: 90, height: 54 },
  { name: "名片-反", width: 90, height: 54 },
  { name: "A4傳單", width: 210, height: 297, count: 2 },
  { name: "IG貼文", width: 1080, height: 1080, unit: "px", count: 3 },
];

await step("1. 讀取現況", { action: "info" });
await step("2. 試算（不動文件）", { action: "create", items: 表單, dryRun: true });

const r3 = await step("3. 實際建立（另開新文件）", {
  action: "create", items: 表單, target: "new_document", documentColorSpace: "CMYK", bleed: 3,
});

// 建完立刻重讀，不採信建立當下的回報
const r4 = await step("4. 重新讀回驗證", { action: "info" });
const names = (r4.document?.artboards || []).map((a) => `${a.name} ${a.widthMM}×${a.heightMM}`);
console.log("\n實際工作區域：", names.length, "個");
names.forEach((n) => console.log("  ", n));

// 收尾：關掉這支測試另開的新文件（不儲存），作用中文件切回原本那一份
await restoreActive(TAG, before);
const now = await activeState();
console.log("\n收尾後作用中文件：", now ? now.name : "（無）");
