# 内置 pansou 二进制（构建产物，不入 git）

本目录的二进制（`pansou-windows-amd64.exe` / `pansou-darwin-arm64` / `pansou-darwin-amd64`）
由 `node scripts/build-pansou.mjs` 构建（优先本机 Go 工具链，无则 Docker 交叉编译），
gitignore 只忽略 `pansou-*`，本 README 用于让目录随仓库存在（electron-builder extraResources
要求源目录必须存在）。

- 源码：https://github.com/fish2018/pansou （MIT），commit 锁定见构建脚本
- 运行时由 `apps/desktop/electron/pan-service.js` 按需拉起（127.0.0.1:28888-28909）
