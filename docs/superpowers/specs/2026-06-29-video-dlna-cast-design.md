# 视频播放投屏功能设计（DLNA 媒体推送）

- 日期：2026-06-29
- 状态：待实现（设计已与需求方确认）
- 涉及页面：`src/pages-sub/player/index.vue`（点播播放页）
- 插件：`lizhao-cast-screen`（DCloud 插件市场 id=28205，v1.0.10）

## 1. 背景与目标

给视频播放页增加「投屏」入口：在同一 Wi-Fi 下搜索智能电视/电视盒，把当前视频地址推送过去播放，手机端变成遥控器（播放/暂停、进度、音量、切集、停止）。

**目标体验**（=「标准遥控器」）：
- 搜设备（SSDP/DLNA DMR）
- 投屏当前视频 URL
- 播放/暂停、Seek、音量、停止
- App 内切换集数时，电视自动跟着播下一集

## 2. 技术现实

前端层（H5 / Webview）做不了真投屏：DLNA 需要 UDP 多播（SSDP 设备发现）+ SOAP/UPnP 控制，浏览器/Webview 没有原始 socket 能力。**安卓投屏只能走原生能力**。

结论：引入 UTS 原生插件 `lizhao-cast-screen`，开发与正式打包都必须用**自定义基座**。

## 3. 范围与非目标

### 范围
- 点播播放页 `player/index.vue` 增加投屏入口与完整遥控体验。

### 非目标（YAGNI，后续按需做）
- 直播页 `live-player/index.vue`：直播流无时长/进度/选集，遥控价值低；电视端对直播 HLS 兼容性不确定。**本期不做**。
- iOS AirPlay：插件支持，但本期需求只要安卓，暂不验证 iOS 路径（API 已跨端，将来免改代码即可用）。
- 投屏进度回写播放历史、设备掉线重连、投屏状态持久化等增强项。

## 4. 技术选型

**选定：`lizhao-cast-screen`（方案 A，用插件内置面板）**

理由：
- UTS 插件，符合 DCloud 当前主推方向，API 现代、类型完整（`interface.uts` 全公开）。
- 内置暗黑科技风投屏面板，**搜索/选设备/投屏/控制台/选集/清晰度全部现成**，本期几乎不写 UI。
- Android 9+ 的 cleartext/ATS 已在插件内配好 `network_security_config`，绕开项目反复踩的「明文 HTTP 被 APP 拦截」坑。
- 9.99 元普通授权版（先免费试用验证），作者实名且有其他成熟插件，v1.0.10 在持续维护。

备选（若试用发现设备兼容问题再切换）：
- `10423` 熊猫 DLNA（cling，控制能力全）
- `10076` 视频屏幕投屏 DLNA
- 社区开源 demo 封装（Gitee `lafengdad/uniapp_dlna_android`，免费可开源）

调用方式（从插件根目录导入，`index.uts` 虽加密但不影响）：
```ts
import * as CastScreen from '@/uni_modules/lizhao-cast-screen'
```

## 5. 架构设计

新增一个适配层 composable，把所有插件调用收敛进去；播放页只负责提供数据与回调。

```
src/composables/useDlna.ts        ← 新增：投屏适配层
src/pages-sub/player/index.vue    ← 改：投屏按钮 + 接入 useDlna + 数据适配 + 切集联动
```

### useDlna() 职责
- **懒初始化**：首次开面板时 `initCast({ debug })`，已初始化则跳过。
- **能力检测**：`getCastCapabilities()` → `supported`，H5/不支持平台优雅降级。
- **开面板**：`showCastPanel({ useBuiltinUI: true, theme, media, episodes, ... })`。
- **事件同步**：`onCastEvent('*', handler)`，处理：
  - `customAction` → `selectEpisode/previousEpisode/nextEpisode` → 回调业务切集 → 拿新 URL → `startCast`
  - `customAction` → `selectQuality`（本期 qualities 只放当前集，可忽略/留空）
  - `castStart`/`stateChange` → 维护 `casting` 状态 → 回调业务「投屏中」用于暂停本地播放
  - `disconnected`/`stopped` → `casting=false` → 回调业务恢复
- **深拷贝兜底**：UTS 原生返回对象不能进 Vue 响应式，统一用 `clone(x) = JSON.parse(JSON.stringify(x))` 处理设备列表/会话状态。
- **清理**：`offCastEvent('*', handler)`，在页面 `onUnload` 调用。

### useDlna() 接口（草案，plan 阶段细化签名）
```ts
interface UseDlnaOptions {
  getMedia: () => CastMediaSource              // 当前集的真实可投屏媒体
  getEpisodes: () => CastPanelMediaItem[]      // 选集列表（仅当前集带 url，其余留空）
  onEpisodeChange: (index: number) => Promise<CastMediaSource>  // 面板内点集 → 业务切集(解析+本地加载)并返回新集 media
  onCastingChange?: (casting: boolean) => void  // 投屏状态变化（暂停/恢复本地播放器）
}
function useDlna(opts: UseDlnaOptions): {
  supported: Ref<boolean>
  casting: Ref<boolean>
  openPanel: () => void
  startCastCurrent: (media?: CastMediaSource) => void
  dispose: () => void
}
```

## 6. 数据适配

播放页现有数据 → 插件数据结构：

| 播放页 | 插件字段 | 说明 |
|---|---|---|
| `playUrl`（已解析真实 URL） | `media.url` | 当前集带 URL，面板「投屏当前媒体」直接生效 |
| `filmName + getEpisodeName(currentIndex)` | `media.title` | |
| `videoType`（hls/flv/video） | `media.mimeType` | 按 videoType 给合理值（HLS 投屏电视端兼容性以实测为准） |
| `playUrls` + `playUrlNames` | `episodes[]` | **仅当前集带 url**，其余 `url` 留空 |
| `currentIndex` | `currentEpisodeIndex` | |

**关键约束**：CMS 播放地址是切集时实时解析（`resolveAndPlay`），带时效 token，**不能预填所有集 URL**。插件设计正好支持「空 URL 的集只派发 `customAction` 事件、不伪造投屏」，据此实现切集联动。

> 注：`getEpisodeName` 对 `集名$真实url` 格式取 `split('$')[0]`；真实 URL 在 `split('$')[1]`（若存在）。但投屏用的是**解析后**的 `playUrl`，不是 `playUrls[i]` 原始串，避免拿到未解析地址。

## 7. 交互流程（切集联动时序）

```
用户点「投屏」按钮
  → useDlna.openPanel()
  → ensureInit()（首次 initCast）
  → showCastPanel({ media: 当前集, episodes: 列表, currentEpisodeIndex })
  → 插件展示内置面板：搜索设备 → 选设备 → connectDevice → 投当前集
  → castStart 事件 → casting=true → 本地播放器暂停/静音

[面板内点「第 N 集」]
  → 插件 customAction: selectEpisode { index: N }
  → useDlna 调 opts.onEpisodeChange(N)（业务返回 Promise<新集 media>）
  → 播放页 switchEpisode(N)
       → resolveAndPlay 解析第 N 集真实 URL（playUrl 更新）
       → 本地播放器加载第 N 集（投屏中保持暂停）
       → 返回新集 media → useDlna 内部 startCast → 电视播第 N 集
  → 上一集/下一集同理（previousEpisode/nextEpisode 事件）

[停止/断开]
  → disconnected/stopped 事件 → casting=false → 本地播放器恢复
```

## 8. 平台差异

- 投屏入口按钮用 `#ifdef APP-PLUS` 包裹，H5 不显示（符合「支持安卓就行」）。
- `useDlna` 内 `getCastCapabilities()` 兜底：`supported=false` 时入口禁用/隐藏。

## 9. 投屏期间本地播放器行为

监听 `castStart` → 本地 `yb-video` 暂停 + 静音（避免手机/电视两个声音）；`disconnected`/`stopped` → 恢复。

> ⚠️ **唯一不确定项**：`yb-video` 是 iframe/renderjs 封装，需确认它是否对外暴露 `pause`/`mute`/`play` 方法。CLAUDE.md 未明确。**实现时第一步先验证**：
> - 若有暴露 → 直接调用。
> - 若无 → 给 `yb-video` 增加一个 `pause()`/`mute()` 控制方法（通过内部 postMessage 或 renderjs），或用「投屏期间隐藏本地播放器/盖遮罩 + 重新挂载时跳过 autoplay」兜底。

## 10. 错误处理与诊断

- 插件 API 全部带 `success/fail/complete` 回调，失败统一 `useToast` 提示中文错误（按错误码表：9030004 搜索失败、9030007 媒体不可投、9030008 投屏失败等）。
- 排障时可用 `getCastDiagnostics()` / `exportCastSupportBundle()` 导出诊断信息（开发期 log）。

## 11. 构建与部署

1. **自定义基座**：HBuilderX 制作包含 `lizhao-cast-screen` 的自定义基座（运行 → 运行到手机 → 制作自定义调试基座）。每次改动插件原生代码需重打基座；纯改业务页面可直接热更新。
2. **ATS/cleartext**：插件已自带 `network_security_config`，无需额外配 manifest。
3. **付费插件不入库**（建议）：`lizhao-cast-screen` 是加密二进制 + 授权绑定账号，加进 `.gitignore`：
   ```
   # 付费 UTS 插件（授权绑定账号，不入公开仓库）
   src/uni_modules/lizhao-cast-screen/
   ```
   README/文档里注明「投屏功能需自行从 DCloud 市场安装该插件」。
4. **授权**：先用免费试用跑通真机验证，再决定是否购 9.99 元普通授权版。

## 12. 文件清单

| 文件 | 动作 | 内容 |
|---|---|---|
| `src/composables/useDlna.ts` | 新增 | 投屏适配层 composable |
| `src/pages-sub/player/index.vue` | 改 | 投屏入口按钮 + 引入 useDlna + 数据适配 + 切集联动 + 投屏期间本地暂停 |
| `.gitignore` | 改 | 忽略付费插件目录（建议） |

## 13. 风险与不确定项

| 项 | 风险 | 应对 |
|---|---|---|
| yb-video 控制 API | 未知是否暴露 pause/mute | 实现第一步验证，必要时给组件加控制方法 |
| UTS 返回对象响应式 | 进 Vue 响应式会报错 | 统一 JSON 深拷贝（示例已验证） |
| 电视 DLNA 兼容性 | 部分电视搜不到/投不上 | 先免费试用验证；备选插件；inspectCastMediaSource 预检 URL |
| TS 类型（type-check） | index.uts 加密，type-check 可能报错 | 本期功能开发期间跳过 type-check（已约定），收尾再处理 |
| mimeType / HLS 电视支持 | 电视端对 m3u8 兼容不一 | 以实测为准，必要时插件/电视侧排查 |

## 14. 验收标准

- APP 端点播播放页出现「投屏」入口（H5 不出现）。
- 点击 → 内置面板 → 能搜到同 Wi-Fi 下的电视 → 投当前集成功播放。
- 面板内播放/暂停/Seek/音量/停止生效。
- 面板内切集（上/下一集、点列表）→ 电视跟随播放新集，手机列表高亮同步。
- 投屏期间手机端本地播放暂停/静音；停止后恢复。
- 退出页面不泄漏事件监听。

## 15. 后续（不在本期）

- 直播页 `live-player` 投屏（直播流特殊处理）。
- 投屏进度回写播放历史。
- iOS AirPlay 实测。
- 设备掉线重连、投屏状态持久化。
