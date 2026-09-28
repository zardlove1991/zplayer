# ArtPlayer 多核播放器评估报告

日期：2026-09-29
性质：技术评估（第二档「多核播放器切换」的立项依据）
结论：**可行，推荐「双核按场景分治」而非替换 DPlayer**——ArtPlayer 轻核服务直连场景（Emby/WebDAV/本地），DPlayer 核继续服务 CMS m3u8 场景（弹幕+广告过滤强耦合）

---

## 1. 库信息（npm 实测 2026-09-29）

| 项 | 值 |
|---|---|
| 版本 | artplayer 5.4.0（活跃维护） |
| 许可证 | **MIT** ✓ |
| 体积 | dist/artplayer.mjs 208KB → **gzip ≈ 44KB**（对比：hls.js gzip ≈ 120KB） |
| 运行依赖 | 仅 option-validator（零重依赖） |
| 产物 | ESM（.mjs）/ CJS / legacy / i18n 多形态 |

## 2. 三缺口在 ArtPlayer 的解法对照

| 缺口 | ArtPlayer 解法 | 结论 |
|---|---|---|
| **多码率清晰度 UI** | 内建 `quality` 选项（controls 自动出现清晰度菜单）——配合 hls.js `LEVEL_SWITCHED` 把 level 列表喂入即可 | ✅ **最直接收益** |
| **内嵌字幕轨** | `option.subtitle`（srt/vtt 原生；ass 需 libass 扩展）+ 运行时 `art.subtitle = {...}` 切换；mkv 内封字幕轨依赖容器能力（受限） | ⚠️ 外挂字幕轨 ✅ / 容器内封受限 |
| **音轨切换** | `audioTracks` 仅 1 处引用（弱）——HTMLVideoElement.audioTracks 在 Chromium 已移除，流内多音轨本质需 MSE 层（hls.js `audioTracks` 可桥接） | ⚠️ hls.js 流可桥 / 容器内封受限 |
| 额外白赚 | `aspectRatio` 画面比例、内建 PiP/screenshot/热键（`art.hotkey`）、事件系统完整（`art.on`） | 对 Emby/WebDAV/本地场景即开即用 |

## 3. 集成面分析（现状约束）

- 现有加载抽象：`packages/app-core/src/utils/createDPlayerLoader.ts`（跨端 DPlayer 装载器）
- **Player.vue 是红区**（desktop/tv 差异率 44%，TV-DESKTOP-MERGE-PLAN 明确不合并）——弹幕注入、字幕 overlay、quickSkip、广告过滤 loader 全部与 DPlayer options 深耦合。**替换 DPlayer = 高危大改，不做**
- 双核切换的正确切面：抽 `PlayerCore` 最小接口（mount(container, url, opts) / destroy / events：timeUpdate/ended/error / 方法：play/pause/setCurrentTime/getCurrentTime）→ DPlayer 核与 ArtPlayer 核各自实现 → **按源类型选核**

## 4. 推荐落地路径（分期）

1. **P1（低成本高收益）**：ArtPlayer 轻核 + 「直连场景」专用——Emby/WebDAV/本地播放三种非 m3u8 源（mp4/webm 直链，无弹幕无广告过滤需求）切 ArtPlayer 核，白赚 quality/PiP/截图/aspectRatio/内建热键。改动面：这三个场景的播放载体（LocalPlay 内联 video → ArtPlayer；Emby/WebDAV 走 Detail→Player 或各自轻播放器），**不碰 Player.vue**
2. **P2**：m3u8 场景的「多核切换」用户选项（DPlayer 默认 / ArtPlayer 实验选项，Settings 播放设置加切换）——需要 PlayerCore 抽象先行，量大另立项
3. **P3（可选）**：mkv 内封字幕/音轨的转码方案（服务端配合）——依赖服务器侧，非客户端可解

## 5. 风险

- ArtPlayer 单核与 hls.js 的组合需自接（ArtPlayer 不内建 hls——`customType` 形态自己 new Hls 挂 video，与 DPlayer 的 loader-factory 同模式，团队已有经验）
- 弹幕：ArtPlayer 有 artplayer-plugin-danmuku（MIT）——若未来直连场景需要弹幕可评估；v1 不做
- 双核并存的维护成本：PlayerCore 接口收敛后每核独立演进，可接受
