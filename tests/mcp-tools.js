/*
  新工具走真正的 MCP 通道（client → src/index.js）的整合測試：
  take_snapshot 回 image content、get_artboard_items、get_document_info 的 sections、execute_jsx 的 backup 參數與 alert 擋下。
  在暫存文件上做，跑完關掉。
*/
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";
import { check, finish, openTestDoc, restoreActive, scratchFile, SCRATCH_AI } from "./_testdoc.js";

const TAG = "__MCP_TOOLS_TEST__";
const before = await openTestDoc(TAG, {
  body: `var r = d.layers[0].pathItems.rectangle(800, 50, 200, 100); r.name = "box"; d.layers[0].textFrames.add().contents = "MCP";`,
});

const transport = new StdioClientTransport({ command: "node", args: ["src/index.js"], stderr: "ignore" });
const client = new Client({ name: "mcp-tools-test", version: "1.0.0" });
await client.connect(transport);

try {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  check("工具清單含新工具", ["take_snapshot", "get_artboard_items", "check_document", "list_scripts", "run_script"].every((n) => names.includes(n)), names.join(", "));

  const t0 = Date.now();
  const snap = await client.callTool({ name: "take_snapshot", arguments: { maxSize: 600 } });
  const img = snap.content.find((c) => c.type === "image");
  const meta = JSON.parse(snap.content.find((c) => c.type === "text").text);
  check("take_snapshot 回 image content", !!img && img.mimeType === "image/jpeg" && img.data.length > 1000,
        `${Date.now() - t0}ms，base64 ${(img?.data.length / 1024).toFixed(0)}KB，${meta.px?.w}×${meta.px?.h}`);

  const items = JSON.parse((await client.callTool({ name: "get_artboard_items", arguments: {} })).content[0].text);
  check("get_artboard_items 找到 box", items.ok && items.items.some((i) => i.name === "box"), `total=${items.total}`);

  const info = JSON.parse((await client.callTool({ name: "get_document_info", arguments: { sections: ["fonts", "text"] } })).content[0].text);
  check("get_document_info sections", info.document.mode === "detail" && info.document.fonts.count >= 1 && info.document.text.liveText === 1);
  const sum = JSON.parse((await client.callTool({ name: "get_document_info", arguments: {} })).content[0].text);
  check("get_document_info 摘要含工作區域", sum.document.mode === "summary" && sum.document.artboards.length === 1);

  const ro = JSON.parse((await client.callTool({ name: "execute_jsx", arguments: { code: "app.activeDocument.name", backup: false } })).content[0].text);
  check("execute_jsx backup:false", ro.ok && ro.backup === null && ro.backupInfo.skipped === "disabled");
  const ck = JSON.parse((await client.callTool({ name: "check_document", arguments: { only: ["text", "stroke"], limit: 3 } })).content[0].text);
  check("check_document 走 MCP", ck.ok && ck.report.liveText && ck.report.liveText.count === 1 && ck.state.unchanged === true,
        `${ck.elapsedMs}ms ${JSON.stringify(ck.summary)}`);
  const ls = JSON.parse((await client.callTool({ name: "list_scripts", arguments: {} })).content[0].text);
  check("list_scripts", ls.ok && ls.scripts.some((x) => x.name === "grid-guides" && x.runnable) && ls.scripts.some((x) => x.name === "card-table" && !x.headless));
  const rf = await client.callTool({ name: "run_script", arguments: { name: "card-table" } });
  check("run_script 拒絕 card-table", rf.isError === true && JSON.parse(rf.content[0].text).refused === true);
  fs.mkdirSync(SCRATCH_AI, { recursive: true });
  const tj = scratchFile("mcp-run-script.jsx");
  fs.writeFileSync(tj, "var n = app.activeDocument.layers.length;\n\"圖層數＝\" + n + \"，參數＝\" + $.global.MCP_T.word;", "utf8");
  const rs = JSON.parse((await client.callTool({ name: "run_script", arguments: { path: tj, configGlobal: "MCP_T", params: { word: "中文" }, backup: false } })).content[0].text);
  check("run_script 走 MCP（中文參數與回傳）", rs.ok && rs.result === "圖層數＝1，參數＝中文" && rs.configCleared === true, rs.result || rs.error);
  const al = await client.callTool({ name: "execute_jsx", arguments: { code: "alert('x')" } });
  check("execute_jsx 擋下 alert", al.isError === true && /拒絕執行/.test(al.content[0].text));
} finally {
  await client.close();
  await restoreActive(TAG, before);
}
finish();
