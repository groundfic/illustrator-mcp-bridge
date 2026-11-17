#!/bin/bash
# illustrator-bridge 命令列入口：不經 MCP 直接跑指令碼或印前檢查，輸出 JSON。
# 用法：bash scripts/run.sh <登錄名稱|檔案.jsx|check|list> [參數.json] [逾時秒]
#   bash scripts/run.sh list
#   bash scripts/run.sh check
#   bash scripts/run.sh grid-guides grid.json
#   bash scripts/run.sh ~/某處/工具.jsx params.json 300
# 防護跟 MCP 工具一樣：有介面的指令碼拒絕執行、會改文件的先備份、逾時。
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
exec node "$DIR/cli.js" "$@"
