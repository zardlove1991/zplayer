# 桌面极简构建 · 验证记录

> 对应计划：`docs/superpowers/plans/2026-12-01-desktop-minimal-build.md`（Task 1–7）
> 执行分支：`feat/desktop-minimal`
> 记录时间：2026-12-01
> 宿主：macOS (arm64)，Node v20.20.2，pnpm 9.9.0

## Task 7 Step 1：单元测试与类型检查

| 命令 | 结果 |
|---|---|
| `pnpm --filter @zplayer/desktop-ui test` | 63 files / 456 tests 全通过 |
| `pnpm --filter zplayer-desktop test` | 15 files / 229 tests 全通过 |
| `pnpm --filter @zplayer/desktop-ui typecheck` | 通过（无输出） |
| `pnpm --filter zplayer-desktop typecheck` | 通过（无输出） |
| `pnpm --filter zplayer-desktop-tauri typecheck` | 通过（无输出） |

Task 6 附带检查：`node --check electron/main.js` 通过；`cargo check`（src-tauri）通过（8m47s）。

## Task 7 Step 2：四矩阵构建

| 构建 | 结果 | 产物 html |
|---|---|---|
| `pnpm --filter zplayer-desktop build`（全量） | 成功（3m43s + 主进程 9.7s） | index / boot / pet / lyric |
| `VITE_APP_VARIANT=minimal ... zplayer-desktop build` | 成功（2m20s + 主进程 7.2s） | index / boot |
| `pnpm --filter zplayer-desktop-tauri build`（全量） | 成功（2m31s） | index / boot / pet / lyric |
| `VITE_APP_VARIANT=minimal ... zplayer-desktop-tauri build` | 成功（41s） | index / boot |

四者唯一的共同告警是既有的 `Unexpected "=" [css-syntax-error]`（改动前即存在）。

## Task 7 Step 3：全量产物对比

Task 1 Step 0 的 `/tmp/zplayer-full-baseline*.txt` 已被系统清理丢失，改为**在改动前的提交 `3bf93498` 上新建 worktree 重建基线**（`pnpm install --ignore-scripts` + `pnpm --filter zplayer-desktop build`）。

| 指标 | 基线（3bf93498） | 当前 HEAD 全量 | 差异 |
|---|---|---|---|
| `dist/assets` 文件数 | 221 | 221 | 0 |
| chunk 基础名集合（去掉 hash） | 221 | 221 | **完全一致（diff 为空）** |
| 主 JS `main-*.js` 体积 | 3,913,133 B | 3,913,285 B | +152 B（+0.0039%，阈值 ±2%） |
| 产物 html | index / boot / pet / lyric | index / boot / pet / lyric | 一致 |

结论：全量构建的 chunk 结构未变，主包体积差异远小于阈值，符合「全量行为与产物结构不得变化」。

## Task 7 Step 4：极简产物检查

- `dist/assets` 中被禁 chunk（musicplayer / novel / comic / live / audio / pansearch / magnet / watchroom / pet / lyric）：**无命中**（Electron 与 Tauri 均 `clean`）。
- `grep -RIl "zplayer-aggregate\|pluginEngine"`：仅命中 `main-*.js`，且内容为 settings store 的默认值常量 `{ enabled:false, filename:"zplayer-aggregate.js", ... }`；`pluginEngine` 出现 0 次 → 无插件引擎代码进包，接受。
- 极简产物 asset 数：Electron 21 个、Tauri 21 个，构成为：主壳（main / boot）+ 视频链路（Home / Detail / Player / Search / Library / Settings.minimal）+ 播放器（DPlayer.min）+ 平台适配（electron / tauri）+ 图标 chunk。
- 已知取舍（与计划自审备注一致）：`@zplayer/shared/video-cache` / `emby` / `watch-room` 因 Player 静态 import 仍随极简包存在，UI 入口已由 features 关闭。

## 未执行项

- **Task 7 Step 5–7（人工冒烟）**：需要真实 GUI 操作（导入源、播放、换源/线路/弹幕/倍速/跳片头尾、托盘、关于页、Tauri `mediaStreamUrl` 播放、全量回归），当前环境未执行，待人工验证。
- **Task 6 Step 8（Windows 安装包冒烟）**：宿主为 macOS，无法产出 exe，未执行。
- **Tauri 打包（`build:tauri:minimal` 全量 bundle）**：仅验证了渲染层构建与 `cargo check`，未跑完整 `tauri build` 出包。

## 结论

自动化验证范围内的全部检查通过；全量分支零回归（chunk 集合一致、体积差 0.0039%），极简分支产物干净且不含桌宠/歌词/音乐/小说/漫画/直播入口。剩余风险集中在人工冒烟与真机打包。
