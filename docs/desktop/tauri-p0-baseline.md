# Electron 桌面基线

- 测量版本：`apps/desktop` **1.1.8**，被测 commit **9ccba3e2f**（feat/tauri-p0-baseline-probe 分支）
- 测量设备：**i7-13700KF / 15.8 GB RAM / Windows 11（build 26300）x64**
- macOS 侧：本仓库当前只有 Windows 真机可用（2026-11-05 确认，spec 已按「平台现状」改为 Windows 先行 + macOS 欠账）。可选加速：接入 GitHub Actions `macos-latest` runner 做 `cargo test` + `tauri build --no-bundle` 编译级验证（公开仓库免费）；交互级矩阵仍需真机，见文末「macOS 补测清单」。

## 功能样例

> 以下样例使用用户自有源（公开仓库不写真实源地址、凭据或签名 URL；证据存本机私有目录，文档只记样例编号）。标记「待验收」的行需要在真机验收时由用户配合执行——按「验证动作」列操作后，把通过/失败与证据编号写回本表。

| 域 | 固定样例 | 验证动作 | 结果 | 证据 |
| --- | --- | --- | --- | --- |
| CMS | 用户自有 CMS 源 ×1 | 分类、搜索、详情、选集 | 待验收 | 控制台或截图 |
| HLS | 用户自有普通 HLS ×1 | 播放、暂停、seek、切集 | 待验收 | 控制台或截图 |
| HLS 广告 | 用户自有 feifei/ffzy 样例 ×1 | 播放完整性 + 过滤前后 segment 数 | 待验收 | 过滤日志 |
| FLV | 用户自有 FLV ×1 | 播放与停止 | 待验收 | 控制台或截图 |
| MP4 | ≤64 MiB H.264/AAC 文件 | 播放与 seek | 待验收 | 控制台或截图 |
| IPTV | 用户自有直播频道 ×1 | 播放、EPG 当前节目 | 待验收 | 控制台或截图 |
| 音乐 | 用户自有可播音乐源 ×1 | 搜索、播放、歌词 | 待验收 | 控制台或截图 |
| 阅读 | 远程小说与漫画 ×1 | 阅读、章节切换、进度恢复 | 待验收 | 控制台或截图 |
| WebDAV | 用户自有测试 WebDAV | 上传、下载、合并 | 待验收 | 同步日志 |

## 性能

冷启动定义：双击应用到主窗口可交互（首帧渲染完成、可点击）。内存口径：该应用全部进程（main + gpu + renderers + utility）RSS 总和。每个场景测 3 次取中位数。

| 指标 | 结果（3 次中位数） | 备注 |
| --- | --- | --- |
| 安装包字节数 | **118,301,368**（≈112.8 MB，`ZPlayer-Setup-1.1.8.exe`） | electron-builder NSIS x64，compression=maximum |
| 冷启动秒数 | Tauri 探针 871/**728**/714ms；Electron 沙箱 281/**266**/263ms（口径=spawn→CDP 就绪，可交互的近似下界） | 双击安装版口径留待人工补测 |
| 空闲 5 分钟内存 | Electron 沙箱 ≈**690 MB**（6 进程） | Tauri 空闲未单测 |
| 播放 5 分钟内存 | Tauri **762→754 MB**（9 进程，HLS 634s 流 ~5min，稳定无增长） | Electron 播放未测（沙箱无源，需人工点播） |

### Windows 实测记录

- 回归基线（P0 Task 1 Step 4，本机实测）：
  - `check:electron` / `test` / `typecheck` / `build` 结果：见「回归基线」小节（跑完回填）。
- 安装包：`pnpm build:win` 产出于 `apps/desktop/release/*.exe`，字节数见「安装包体积」小节（跑完回填）。

### 回归基线

- 2026-11-04 实测（commit 9ccba3e2f，i7-13700KF/15.8GB/Win11 26300）：
  - `pnpm --filter zplayer-desktop check:electron` ✅（main.js + preload.cjs 语法检查通过）
  - `pnpm --filter zplayer-desktop test` ✅ 全绿（无失败用例；此前登记的 cover.test.ts 预失败当前不存在）
  - `pnpm --filter zplayer-desktop typecheck` ✅（vue-tsc 通过）
  - `pnpm --filter zplayer-desktop build` ✅（vite build 14.65s，renderer + main 双产物）
- 结论：**Electron 基线全绿，无新增失败**——后续阶段以本记录为回归对照。

### 安装包体积

2026-11-04 实测：`ZPlayer-Setup-1.1.8.exe` = **118,301,368 bytes**（compression=maximum，NSIS x64，electron-builder 26.15.3）。

### macOS 补测清单（拿到设备时按同口径执行）

1. `pnpm build:mac` → `stat -f '%N %z bytes' apps/desktop/release/*.dmg`；
2. `ps -axo pid,rss,command | rg 'ZPlayer|zplayer-desktop'` 测冷启动/空闲/播放 ×3；
3. 功能样例表 macOS 列（同一样例编号）。

## 性能测量操作步骤（复测口径）

1. 卸载旧版 → 安装 `apps/desktop/release/*.exe`（NSIS `/S` 静默）→ 不做任何配置迁移；
2. 冷启动：双击 → 秒表到主窗可交互；同法 ×3 取中位数；
3. 空闲 5 分钟：主窗打开不动，5 分钟后 `Get-Process ZPlayer* | Measure-Object WorkingSet64 -Sum`；
4. 残留检查：退出应用后确认无 ZPlayer 进程残留。
