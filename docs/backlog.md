# 视频缓存模块待开发功能 backlog

> 2026-07-27 讨论的 3 个待开发功能。明天继续开发。

## 状态

- **WiFi-only 下载**:brainstorming 已开始(scope 决策完成),明天继续 → spec → plan → 执行
- **多集批量下载**:待开始 brainstorming
- **整片导出 .ts → .mp4**:待开始 brainstorming(需先调研 ffmpeg 集成方案)

## 推荐实施顺序

**1 → 3 → 7**(WiFi-only → 多集批量 → 整片导出)

理由:
- **1 最小改动**(~80 行),先做完共享下载调度层
- **3 与 1 共享基础设施**(1 完成后,3 的批量下载自动受 WiFi 约束)
- **7 大工程**(~600+ 行,ffmpeg 集成),放最后(需调研)

---

## 1. WiFi-only 下载(流量保护)

**痛点**:用户在 4G/5G 下几个 G,流量炸。

**实现思路**:
- `setting` store 加 `wifiOnlyDownload` 开关(默认 false)
- `App.vue` `onLaunch` 启动 `uni.onNetworkStatusChange` 监听
- 网络变化 + 开关 ON → 复用已存在的 `downloadQueue.pause()` / `resume()`(天然 hook)
- `useVideoCache.download()` 入口加 WiFi 检查(开关 ON + 非 WiFi → 返回错误 `reason: '仅 WiFi 下载已开启'``)
- UI:设置页 `wd-switch` 开关 + 缓存页 toast 提示

**复杂度**:小(~80 行)

**已确定的 scope 决策**:
- ✅ **A:下载前检查**(用户点下载,非 WiFi 拒绝)
- ✅ **B:下载中切换**(网络切到移动,`queue.pause()`)
- ❌ **C:恢复 WiFi 自动续**(跟"恢复下载" scope A 手动续下冲突,YAGNI)

**现状代码线索**(今日 brainstorming 探索发现):
- `setting` store 当前只有 `themeColorValue`,无网络相关字段
- `downloadQueue` 已有 `pause()` / `resume()`(`src/utils/cache-video/queue.ts:103-106`)
- 全项目无 `onNetworkStatusChange` / `getNetworkType` 用法(全新功能)
- `useVideoCache.download()` 入口有多个 early return(`isSupported` / `diskBlock` / `existing` / `detected`),WiFi 检查作为新 early return

**明天继续**:完成 brainstorming(scope 已定,推进到方案 + 设计 + spec)

---

## 3. 多集批量下载

**痛点**:一部剧几十集,一集一集点"下载"麻烦。

**实现思路**:
- 剧级别"全部下载"按钮(`ShowCard` / 剧详情页)
- 批量入队:遍历剧集列表调 `useVideoCache().download()`(`downloadQueue` 自动排队 concurrency=2)
- UI:批量按钮 + 整剧进度汇总(`ShowCard` 显示"X/Y 集已缓存"状态)

**复杂度**:中等(~150 行,主要是 UI + 批量入队逻辑)

**待 brainstorm 决策**:
- **线路选择**:一部剧多线路,批量下哪条?(默认第一条?用户选?)
- **清晰度选择**:下载前选?(m3u8 master 选 variant)还是默认最高?
- **选集下载**:是否需要 checkbox 多选(YAGNI 可后续)?
- **进度聚合**:ShowCard 怎么显示整剧状态(全部完成 / 部分完成 / 失败)?
- **跟 1 的协同**:批量下时受 WiFi-only 约束(开关 ON + 非 WiFi → 整个批量拒绝)

---

## 7. 整片导出 .ts → .mp4

**痛点**:缓存分散成 .ts 段 + manifest.m3u8,不能拷贝到其它设备或用其它播放器打开。

**实现思路**:
- **APP 端**:plus.android bridge 调 native ffmpeg(remux .ts 段到 .mp4)
- **H5**:ffmpeg.wasm(`@ffmpeg/ffmpeg`)
- **输出路径**:应用沙盒(用户手动拷)或 `MANAGE_EXTERNAL_STORAGE`(直接到 `Download/`,需权限)
- **UI**:`CacheItem` 加"导出 mp4"按钮 + 进度 + 文件管理器跳转

**复杂度**:大(~600+ 行,ffmpeg 集成是大头)

**待 brainstorm 决策**(技术调研优先):
- **APP ffmpeg 集成方案**:
  - 选项 A:Android native lib(ffmpeg-kit / 自带静态库,APK +~20MB,功能全)
  - 选项 B:Java `MediaMuxer` remux(限 H.264/AAC,无 ffmpeg,APK 不增肥,但功能受限)
  - 选项 C:H.264 软编(完全无依赖,慢但通用)
- **APK 体积接受度**:+~20MB 是否可接受?(可考虑 ABI splits / 按需下载)
- **H5 端 ffmpeg.wasm 加载策略**(~30MB wasm):延迟加载 / 流式 / 提示用户下载
- **输出路径策略**:
  - 沙盒内:用户手动拷(零权限,体验差)
  - `MANAGE_EXTERNAL_STORAGE`:直接到 `Download/`,Google Play 高风险权限
  - SAF(Android 13+):用户选目录,无 `MANAGE_EXTERNAL_STORAGE`

**风险**:
- ffmpeg 集成跨平台差异大,需充分测试
- 导出权限(尤其 Android 13+ scoped storage)
- 大文件导出进度反馈 UX(几 GB 视频)

---

## 上下文:本次会话已完成功能

| 功能 | 状态 | 文档 |
|---|---|---|
| 基本缓存 + 续下(m3u8/HTML) | ✅ 已实现 | - |
| 恢复下载(状态机 + 启动校准 + UI) | ✅ 已实现,待真机验证 | `docs/superpowers/specs/2026-07-27-video-cache-resume-design.md` + `docs/superpowers/plans/2026-07-27-video-cache-resume.md` |
| 广告过滤(stripM3u8Ads 下载时过滤) | ✅ 已实现,待真机验证 | `docs/superpowers/plans/2026-07-27-cache-ad-filter.md` |
| Android 10+ 路径修复(`_doc/` 沙盒) + 段名 bug 修复 | ✅ 已实现 | - |
| 投屏 DLNA | ✅ 代码完成,待真机验证 | `docs/superpowers/plans/2026-06-29-video-dlna-cast.md` |

## 备注

- 用户偏好:**不 commit,统一提交**(每个 task 不 commit,最后用户自己组织)
- 真机撞问题:贴 log 给我,我帮定位