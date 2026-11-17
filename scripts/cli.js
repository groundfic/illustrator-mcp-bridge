#!/usr/bin/env node
/*
  cli.js — 不經 MCP 直接跑：bash scripts/run.sh <登錄名稱|檔案.jsx|check|list> [參數.json] [逾時秒]
  輸出 JSON 到 stdout；ok:false 時 exit 1，用法錯誤 exit 2。
  走的是跟 MCP 工具同一套程式（src/scripts.js、src/check.js），防護一樣：拒絕有介面的指令碼、改動前備份、逾時。
*/
import fs from "fs";
import path from "path";
import { runScript, listScripts } from "../src/scripts.js";
import { checkDocument } from "../src/check.js";

const USAGE = `用法：
  bash scripts/run.sh list                         列出登錄的指令碼
  bash scripts/run.sh check [參數.json] [逾時秒]   印前檢查（參數：only／limit／bleed／minPPI／minStroke）
  bash scripts/run.sh <登錄名稱> [參數.json] [逾時秒]
  bash scripts/run.sh <檔案.jsx> [參數.json] [逾時秒]
參數.json 是設定物件；另可放 "_run": { "backup": false, "configGlobal": "XXX_CONFIG", "vars": { "OUT": "…" }, "assumeHeadless": true, "prepressConfig": "…" }
逾時預設照登錄（命令列最長 7200 秒）。`;

const [target, paramFile, timeoutArg] = process.argv.slice(2);
const print = (o) => process.stdout.write(JSON.stringify(o, null, 1) + "\n");

if (!target || target === "-h" || target === "--help") {
  process.stderr.write(USAGE + "\n");
  process.exit(2);
}

let params = {};
if (paramFile) {
  try {
    params = JSON.parse(fs.readFileSync(paramFile, "utf8"));
  } catch (e) {
    print({ ok: false, error: `參數檔讀不起來：${paramFile}：${e.message}` });
    process.exit(2);
  }
}
const timeout = timeoutArg ? Number(timeoutArg) : undefined;
if (timeoutArg && !(timeout > 0)) {
  print({ ok: false, error: `逾時秒數不是正數：${timeoutArg}` });
  process.exit(2);
}

let r;
try {
  if (target === "list") {
    r = { ok: true, scripts: listScripts() };
  } else if (target === "check") {
    r = await checkDocument(params, timeout ? { timeoutMs: timeout * 1000 } : {});
  } else {
    const run = params._run || {};
    delete params._run;
    const isPath = /\.jsx(inc)?$/i.test(target) || target.includes("/");
    r = await runScript(
      { ...(isPath ? { path: path.resolve(target.replace(/^~(?=\/)/, process.env.HOME)) } : { name: target }), params, timeoutSeconds: timeout, ...run },
      { maxTimeoutSeconds: 7200 }
    );
  }
} catch (e) {
  r = { ok: false, error: e.message };
}
print(r);
process.exit(r && r.ok ? 0 : 1);
