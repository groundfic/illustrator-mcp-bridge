// 以真正的 MCP client 連上自己，驗證工具 schema 掛得起來
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({ command: "node", args: ["src/index.js"] });
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("工具數：", tools.length);
for (const t of tools) console.log(" -", t.name, "→", Object.keys(t.inputSchema.properties || {}).join(", ") || "(無參數)");

const r = await client.callTool({ name: "connection_status", arguments: {} });
console.log("\nconnection_status：\n" + r.content[0].text.slice(0, 400));
await client.close();
