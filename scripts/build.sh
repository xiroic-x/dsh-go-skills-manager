#!/usr/bin/env bash
# 从裁剪源码重建内置精简 CLI（产物 = cli/dist，布局与 npm 包一致：cli.js 在根）
set -euo pipefail
cd "$(dirname "$0")/.."

command -v npx >/dev/null || { echo "需要 Node.js 20+ / npm"; exit 1; }

# 1) 编译依赖（仅构建期）
[ -d node_modules/typescript ] || npm install --no-save typescript @types/node

# 2) 编译 src/src/ → dist-build/（rootDir=src/src，入口 cli.js 落在根）
sed -e 's#"outDir": "dist"#"outDir": "dist-build"#' \
    -e 's#"rootDir": "src"#"rootDir": "src/src"#' \
    -e 's#"src/\*\*/\*\.ts"#"src/src/**/*.ts"#' scripts/tsconfig.json > tsconfig.build.json
npx tsc -p tsconfig.build.json

# 3) catalog 快照（tsc 不拷贝 JSON import 的源文件）
mkdir -p dist-build/core/catalog
cp src/src/core/catalog/agent-catalog.json dist-build/core/catalog/agent-catalog.json

# 4) 替换 cli/dist 并清理 sourceMap
rm -rf cli/dist
cp -r dist-build cli/dist
find cli/dist -name '*.map' -delete
rm -rf dist-build tsconfig.build.json

echo "✓ cli/dist 已重建（运行时依赖：commander + yaml，见 package.json）"
