#!/bin/bash
# 印前檢查（唯讀）：bash scripts/check.sh [參數.json] [逾時秒]
# 參數.json 例：{ "only": ["links","bleed"], "bleed": 3, "minPPI": 300, "limit": 20 }
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
exec node "$DIR/cli.js" check "$@"
