/*
  對話框鎖死防護的實測（需要 Illustrator 正在執行；不開、不改任何文件）
  1. 執行期間 userInteractionLevel 是 DONTDISPLAYALERTS
  2. 結束後還原成原值——正常結束、腳本丟例外、腳本自己亂改都一樣
  3. 含 alert( 的程式碼根本不會送進 Illustrator
*/
import { runJsx } from "../src/runner.js";
import { execFile } from "child_process";
import { promisify } from "util";

let failed = 0;
const check = (t, cond, extra = "") => {
  console.log(`${cond ? "  ✅" : "  ❌"} ${t}${extra ? "　" + extra : ""}`);
  if (!cond) failed++;
};
const uil = async () => (await runJsx({ action: "raw", code: "String(app.userInteractionLevel)" })).result;

console.log("\n──── 1. 執行期間");
const during = await uil();
check("執行期間是 DONTDISPLAYALERTS", during === "UserInteractionLevel.DONTDISPLAYALERTS", during);

console.log("\n──── 2. 結束後還原");
// 引擎一跑就會改 UIL，所以「結束後」的值要繞過引擎、直接用 AppleScript 問 Illustrator
const exec = promisify(execFile);
const outside = async () => {
  const { stdout } = await exec("osascript", ["-e", 'tell application id "com.adobe.illustrator" to get user interaction level']);
  return stdout.trim();
};
const base = await outside();
console.log("  原值（AppleScript 讀到）：", base);

const r1 = await runJsx({ action: "raw", code: "1+1" });
check("正常結束", r1.ok && r1.result === "2");
check("正常結束後還原", (await outside()) === base, await outside());

const r2 = await runJsx({ action: "raw", code: 'throw new Error("故意丟例外")' });
check("腳本丟例外 → 回 ok:false", r2.ok === false && /故意丟例外/.test(r2.error), r2.error);
check("丟例外後仍還原", (await outside()) === base, await outside());

const r3 = await runJsx({ action: "raw", code: "app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; 'x'" });
check("腳本自己改 UIL 也會被改回", r3.ok && (await outside()) === base, await outside());

const r4 = await runJsx({ action: "raw", code: "undefinedFunctionXYZ()" });
check("語法／參照錯誤 → ok:false 且還原", r4.ok === false && (await outside()) === base, r4.error);

console.log("\n──── 3. alert 偵測（不會送進 Illustrator）");
for (const code of ['alert("hi")', "confirm ('x')", "var w = new Window('dialog'); w.show();", "File.openDialog()"]) {
  let blocked = false, msg = "";
  try { await runJsx({ action: "raw", code }); } catch (e) { blocked = /拒絕執行/.test(e.message); msg = e.message; }
  check(`擋下 ${code}`, blocked, msg.slice(0, 40));
}
const r5 = await runJsx({ action: "raw", code: "// 不要用 alert() 喔\n'註解裡的不算'" });
check("註解裡提到 alert( 不擋", r5.ok && r5.result === "註解裡的不算");

console.log(failed === 0 ? "\n全部通過 ✅\n" : `\n有 ${failed} 項失敗 ❌\n`);
process.exit(failed === 0 ? 0 : 1);
