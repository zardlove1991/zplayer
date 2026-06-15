# 视频缓存（m3u8 + iframe HTML）— 设计 Spec

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-06-15 |
| 状态 | 待用户审阅 |
| 平台范围 | APP-VUE only（`#ifdef APP-PLUS`） |
| 触发方式 | 纯手动（用户点"缓存"按钮） |
| 入口 | 「我的 → 视频缓存」新页面 + 详情页/播放页"缓存"按钮 |
| 存储策略 | 软上限提醒 + 手动清理（无 LRU） |

---

## 1. 背景与目标

### 1.1 背景

zplayer 是基于 uni-app (Vue 3 + Vite) 的 CMS 数据浏览客户端。视频模块通过 `ICmsAdapter` 拉取数据，播放层用 `yingbing-video`（HLS.js / FLV.js 封装）以及部分源的 iframe HTML 网页套壳。

目前在弱网/离线场景下用户无法继续观看；某些源的播放 URL 指向一个完整 HTML 页面（内嵌 HLS 播放器或外链 iframe），离线和重复打开都依赖在线。

### 1.2 目标

为 APP-VUE 端用户提供**离线可继续观看**已缓存剧集的能力，覆盖两类载体：

- **m3u8 直播点播（HLS）**：缓存分片到本地，生成改写后的本地 m3u8，播放时走本地
- **iframe HTML 页面**：抓取 HTML 及其直接引用的脚本/样式/图片/视频源/字体等资源，改写为自包含的本地副本

### 1.3 非目标

- ❌ H5 / 小程序 / 其它平台（H5 缺乏文件系统，浏览器缓存不可控；明确不在范围）
- ❌ LRU 自动清理、跨设备同步、缓存加密
- ❌ 加密 m3u8（AES-128 / SAMPLE-AES）、直播流（缺 `EXT-X-ENDLIST`）的缓存
- ❌ 缓存视频的转码、剪辑、分享、导出
- ❌ 替换或重写视频适配器层（缓存层在适配器之上，调用方不感知）

---

## 2. 架构

### 2.1 模块边界

```
┌──────────────────────────────────────────────────────────────────┐
│  页面层 (UI)                                                       │
│    详情页 / 播放页 ─ 注入「缓存」按钮                              │
│    我的 / 视频缓存  ─ 列表 + 删除 + 大小统计 + 软上限提示           │
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  协调层 (Composables)                                              │
│    useVideoCache()        ─ 缓存入口（按钮状态/进度/触发下载）    │
│    useCachedVideoPlayer() ─ 命中本地时的播放决策                   │
│    useCacheQuota()        ─ 容量统计 + 软上限提醒                  │
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  引擎层 (utils/cache-video)                                        │
│    m3u8.ts    ─ m3u8 解析、改写、分片下载                         │
│    html.ts    ─ HTML 抓取、资源扫描、递归下载、改写                │
│    paths.ts   ─ 路径生成 + plus.io 适配                           │
│    queue.ts   ─ 任务队列（并发限制 2，可取消/暂停/续传）          │
│    probe.ts   ─ HEAD 探测 Content-Type，判定 m3u8 / html / 其他  │
└──────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────────┐
│  持久化层                                                          │
│    video-cache Pinia store ─ 索引（不存文件本身）                  │
│    _doc/zplayer-cache-video/  ─ 实际文件（m3u8 分片 / HTML 资源） │
└──────────────────────────────────────────────────────────────────┘
```

> **命名说明**：`src/utils/cache.ts` 已存在（管理 `plus.cache` + storage 临时 key），与本模块无关但命名易混。本模块**使用独立子目录** `src/utils/cache-video/`，避免命名冲突。

### 2.2 关键边界决定

1. **HTML / m3u8 改写是离线前一次性完成的**：下载时把外部 URL 改成本地相对路径，存盘时就是"自包含"。**播放时不再做改写**。
2. **Pinia store 只存索引**：不存文件内容；启动时通过文件系统反向核对，识别孤儿/缺失。
3. **下载引擎独立于播放器**：缓存下载完并不意味着能离线播放，还要看分片/资源是否完整。store 的 `status` 区分 `downloading` / `completed` / `partial` / `corrupted` / `failed`。
4. **UI 按钮只暴露两个动作**："缓存此集"、"删除缓存"。其他状态（下载中/失败/部分完成）只在"我的 → 视频缓存"里看。
5. **跨设备同步、LQU 自动清理、加密 m3u8、跨域 iframe HTML 不做**（详见 §7 风险与限制）。

---

## 3. 存储层

### 3.1 目录结构

`plus.io` 沙盒根目录选择 `_doc/zplayer-cache-video/`（**注意与已有的 `zplayer-cache` 区分**，避免被未来 cache.ts 的 `clearCache` 误清）：

```
_doc/zplayer-cache-video/
├── m3u8/
│   └── {siteId}/
│       └── {videoId}/
│           └── {episodeKey}/
│               ├── manifest.m3u8            # 改写后的本地 m3u8
│               ├── segments/
│               │   ├── 00000.ts
│               │   ├── 00001.ts
│               │   └── ...
│               └── meta.json                # 原始 m3u8 URL、段数、创建时间
└── html/
    └── {siteId}/
        └── {videoId}/
            └── {episodeKey}/
                ├── index.html               # 改写后的入口 HTML
                ├── _assets/                 # 改写后的本地资源
                │   ├── a1b2.js
                │   ├── c3d4.png
                │   └── e5f6.css
                └── meta.json                # 原始 URL、引用清单
```

### 3.2 `episodeKey` 推导

按以下优先级取第一个非空值（缺失则降级）：

1. 详情/集列表返回的 `id` 字段（部分 CMS 适配器有 `episodeId`）
2. `playFlag`（部分源用集标识字符串）
3. `${epIndex}` 字符串化（兜底）

不稳定的兜底会**用 meta.json 同时记录 `playFlag` + 原始 URL** 供删除校验。

### 3.3 Pinia store schema — `src/stores/video-cache.ts`

参照项目已有 store（如 `music-favorite.ts`）的 setup 风格 + `persist: true`：

```ts
export type CacheStatus =
  | 'downloading'   // 下载中
  | 'completed'     // 全部分片/资源已下载且校验通过
  | 'partial'       // 部分下载（被取消/失败/用户退出）
  | 'corrupted'     // 启动时扫描发现文件缺失或大小不符
  | 'failed'        // 启动任务即失败（URL 不可达、解析失败等）

export interface CachedEpisode {
  key: string               // path 用的 episodeKey
  siteId: string
  videoId: string
  videoName: string         // 列表展示用
  epIndex: number
  epName: string
  type: 'm3u8' | 'html'
  status: CacheStatus
  totalBytes: number        // 下载完成时已知的总体积
  cachedBytes: number       // 实时统计（用于显示进度）
  segmentCount?: number     // m3u8: 段数
  downloadedSegments?: number // m3u8: 已下载段数
  startedAt: number         // ms timestamp
  updatedAt: number
  lastAccessedAt: number    // 软上限清理排序用
  error?: string            // failed 时记录原因
}

export interface VideoCacheState {
  // 主键: `${siteId}::${videoId}::${episodeKey}`
  entries: Record<string, CachedEpisode>
  softLimitBytes: number    // 默认 1 GiB；设置页可改
  showLimitWarning: boolean // 总缓存 > softLimitBytes 时置 true
  removedKeys: string[]      // 7 天内删除过的 key，避免孤儿文件复活
}
```

### 3.4 持久化与启动一致性

- 用 `pinia-plugin-persistedstate` 写 `localStorage`（已存在）
- store 只存索引；元数据由 `meta.json` 兜底
- 启动时（`App.vue` 的 `onLaunch` 异步执行，不阻塞启动）双向核对：
  - 读 store → 对每条 `completed` 记录检查文件存在性 → 不存在则标 `corrupted`
  - 文件存在但 store 无记录 → 视为孤儿，**自动纳入索引**（除非在 `removedKeys` 里）
- `meta.json` 加 `schemaVersion: 1`；启动时识别不匹配 → 整集标 `corrupted`，不自动迁移

### 3.5 大小计算

- m3u8：完成时 `cachedBytes` = 所有 `.ts` 文件 size 求和（`plus.io.File` 的 `getFileMetadata`）
- html：完成时 `cachedBytes` = `index.html` + `_assets/` 下所有文件 size 求和
- 实时进度：下载中每段/每资源完成后增量更新 store

### 3.6 删除语义

- 删单集：删目录 + 删 store 条目 + key 加入 `removedKeys`（带 7 天 TTL）
- 清空全部：删 `m3u8/` 和 `html/` 两个根目录 + 清空 `store.entries` + 清空 `removedKeys`
- 单条中途取消：删目录中**已下载的文件**（避免半残）+ 删 store 条目
- `removedKeys` 7 天 TTL 清理时机：`reconcileOnBoot` 末尾过滤 `now - removedAt > 7d` 的条目
- 所有删除动作**带二次确认**（参照 `music-mine` 已有的删除 UX 模式）
- 「清空全部」二次确认文案需明确"将删除 X GiB 缓存"

---

## 4. m3u8 缓存流程

### 4.1 流程图

```
[用户点"缓存此集"]
        │
        ▼
[1] 解析远端 m3u8
    GET 原始 URL → 文本解析 → 提取：
      - 段列表（EXTINF 关联的 URI）
      - 加密 key（EXT-X-KEY）
      - 直播标记（EXT-X-ENDLIST 是否存在）
        │
        ▼
[2] 可缓存性闸门（任一不通过则直接 failed）
    ✓ 存在 #EXT-X-ENDLIST
    ✓ 不存在 EXT-X-KEY，或 METHOD=NONE
    ✓ 段数 > 0 且 < 5000
        │
        ▼
[3] 创建本地目录 + meta.json（status=downloading）
        │
        ▼
[4] 并发下载分片（concurrency=2）
    for segment in segments:
      uni.downloadFile(URL) → 写 _doc/.../segments/{i:05d}.ts
      onProgress → 更新 store.cachedBytes / downloadedSegments
    可取消：cancelling 后停止派发新任务，触发清理
        │
        ▼
[5] 校验：所有段存在且 size > 0
    失败 → status=partial，保留已完成段（断点续传下次）
    成功 → 继续
        │
        ▼
[6] 生成改写后的本地 m3u8（manifest.m3u8）
    原 URI  →  segments/00000.ts  （相对路径）
    原 EXT-X-VERSION / EXT-X-TARGETDURATION / EXT-X-MEDIA-SEQUENCE / #EXT-X-ENDLIST 全部保留
    不写入 EXT-X-KEY
        │
        ▼
[7] 写最终 meta.json + 更新 store.status=completed
```

### 4.2 解析器（`utils/cache-video/m3u8.ts`）

按 m3u8 RFC 8216 写的**纯函数解析器**（不依赖第三方库），关键 API：

```ts
export interface ParsedM3U8 {
  isVOD: boolean                  // 有 EXT-X-ENDLIST
  version?: number
  targetDuration: number
  mediaSequence: number
  segments: Array<{
    index: number
    duration: number
    uri: string                   // 原始 URL
    hasKey: boolean               // 该段是否被加密
    keyMethod?: string            // 'AES-128' | 'SAMPLE-AES' | 'NONE'
  }>
}

export function parseM3U8(text: string, baseUrl: string): ParsedM3U8
export function rewriteM3U8(parsed: ParsedM3U8, baseUrl: string, segmentRelPath: (i: number) => string): string
```

**baseUrl 解析**：m3u8 段 URL 可能是相对路径，必须用原始 m3u8 URL 作为 base。`new URL(seg.uri, m3u8Url)`。

**拒绝加密段**：扫描所有段的 `EXT-X-KEY`。**任一段非 NONE 即整集拒绝**（混合加密改写复杂度高，且解密需要 key 文件，key 文件本身可能又要缓存，链路太长）。

### 4.3 改写规则示例

输入：
```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
https://cdn.example.com/path/seg0.ts
#EXTINF:9.009,
https://cdn.example.com/path/seg1.ts
#EXT-X-ENDLIST
```

输出（写到 `manifest.m3u8`）：
```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
segments/00000.ts
#EXTINF:9.009,
segments/00001.ts
#EXT-X-ENDLIST
```

### 4.4 播放命中

```ts
const cache = useVideoCacheStore()
const entry = cache.lookup(siteId, videoId, epKey)

if (entry?.status === 'completed') {
  // 走本地播放
  const localPath = plus.io.convertLocalFileSystemURL(
    `_doc/zplayer-cache-video/m3u8/${siteId}/${videoId}/${epKey}/manifest.m3u8`
  )
  return { type: 'hls', url: localPath, source: 'cache' }
}
// 否则走原 URL 在线播放
```

- 本地 m3u8 通过 `plus.io.convertLocalFileSystemURL` 转成 `file://` 协议，yb-video 的 HLS.js 走这个 URL 能正常拉本地 `.ts`（前提是 HLS.js 同源策略不拦 `file://` — 实测 OK；若不行，回退到把 `manifest.m3u8` 内容作为 blob URL 喂进去）
- 命中时**不计入**网络请求，避免"已缓存但仍在走 CDN"的浪费
- `lastAccessedAt` 在命中时更新（软上限手动清理的排序依据）

### 4.5 取消 / 失败 / 重试

| 场景 | 行为 |
|------|------|
| 用户主动取消 | 停止派发新分片 → 删目录中已下载文件 → 删 store 条目 |
| 单段下载失败 | 指数退避重试 3 次（1s / 2s / 4s）→ 仍失败则整集 `failed`，保留已完成段（下次点"重试"从断点续传） |
| 整集完成校验失败 | `partial` 状态；可"删除"或"重试缺失段" |
| 启动时扫描发现 `completed` 条目文件缺失 | 标 `corrupted`，不自动删（用户手动） |

---

## 5. iframe HTML 缓存流程

### 5.1 与 m3u8 流程的关键差异

| 维度 | m3u8 | iframe HTML |
|------|------|-------------|
| 输入 | 远端 m3u8 文本 | 远端 HTML 文本 |
| 资源 | 已知：EXTINF 段 | 未知：需扫描 DOM |
| 递归 | 段是叶子，无递归 | 资源可能引用资源，深度上限 2 |
| 加密 | 拒绝整集 | 一般不加密 |
| 同源策略 | 不适用（HLS.js 自己处理） | 改写后无跨域；递归抓取时 `uni.downloadFile` 不受 CORS 限制（走 HTTP 层） |
| 播放容器 | `<yb-video>` 喂本地 m3u8 | `<web-view>` 喂本地 HTML |

### 5.2 整体流程

```
[用户点"缓存此集"（type=html）]
        │
        ▼
[1] 抓取远端 HTML
    GET playUrl → 文本（注意：不是 JSON，不是 m3u8）
    ⚠ 多数 CMS 详情页返回的是 HTML 字符串，适配器层已用 proxyUrl
        │
        ▼
[2] 扫描资源引用（cheerio 解析 DOM）
    提取候选 URL 列表（含 baseUrl 解析）
        │
        ▼
[3] 可缓存性闸门
    ✓ 文档头 Content-Type 包含 text/html
    ✓ 文档大小 < 5 MiB
    ✓ 直接引用的资源数 < 200
        │
        ▼
[4] 创建本地目录 + meta.json（status=downloading）
        │
        ▼
[5] 递归抓取资源（广度优先，深度上限=2）
    用通用资源下载器（与 m3u8 共用 queue）
    URL → _doc/.../_assets/{hash}.{ext}
    跳过：javascript: / data: / #anchor / mailto:
    跳过：已抓过（URL 规范化后去重）
        │
        ▼
[6] 改写 HTML
    扫描到的 URL → 相对路径 ./_assets/{hash}.{ext}
    抓取失败的 URL → 保留原样（运行时回退到在线）
    未被识别的 URL → 保持原样
        │
        ▼
[7] 写 index.html + meta.json + status=completed
```

### 5.3 资源扫描器（`utils/cache-video/html.ts`）

```ts
export type ResourceRef = {
  attr: 'src' | 'href' | 'srcset' | 'poster' | 'inline-url'
  rawUrl: string                // 原始字符串
  absoluteUrl: string           // 解析 baseUrl 之后
  kind: 'script' | 'style' | 'image' | 'media' | 'iframe' | 'font' | 'other'
}

export function extractResourceRefs(html: string, baseUrl: string): ResourceRef[]
```

**实现选择**：用 **cheerio**。本项目 `package.json` 当前无 `cheerio` 依赖，**实施计划需新增** `cheerio` 依赖（≤ 1 MiB bundle 影响 — Node-only 用法，APP 端走 hermes/JS 引擎，但 cheerio 用 cheerio-select 等可选；推荐只引 `cheerio` 主包，按需 `import { load } from 'cheerio'`）。

**为什么不全用正则**：srcset 解析、CSS `url("...")` 提取、HTML entity 解码后处理，正则容易漏。

### 5.4 通用资源下载器（`utils/cache-video/queue.ts`）

与 m3u8 分片下载共用同一个任务队列：

```ts
export interface DownloadJob {
  id: string                    // `${episodeKey}::${relativePath}`
  url: string
  destPath: string              // plus.io 绝对路径
  onProgress?: (bytes: number) => void
  onDone: (bytes: number) => void
  onError: (err: Error) => void
}

export class DownloadQueue {
  enqueue(job: DownloadJob, priority?: number): void
  cancel(episodeKey: string): void   // 取消整集
  pause(): void
  resume(): void
  // 内部：concurrency=2, FIFO + 可选优先级
}
```

**统一用 `uni.downloadFile`**：
- 不受 CORS 限制（走 HTTP 层）
- 返回 `tempFilePath`，再用 `plus.io` 移到 `destPath`（`File.moveTo` 或读 buffer 重写）
- 超时：30s 单文件，可重试 3 次（指数退避 1s/2s/4s）

### 5.5 改写规则

只改写第 5.3 步扫描到的资源。**未识别的不动**：

```html
<!-- 输入 -->
<script src="https://cdn.example.com/player.js"></script>
<link rel="stylesheet" href="https://cdn.example.com/style.css">
<img src="https://img.example.com/poster.jpg" />
<video src="https://cdn.example.com/master.m3u8" poster="https://img.example.com/p.jpg" />
<iframe src="https://embed.other.com/x?id=1"></iframe>

<!-- 输出 -->
<script src="./_assets/3a1f.js"></script>
<link rel="stylesheet" href="./_assets/7b2e.css">
<img src="./_assets/9c4d.jpg" />
<video src="https://cdn.example.com/master.m3u8" poster="./_assets/2e1a.jpg" />
<iframe src="https://embed.other.com/x?id=1"></iframe>   <!-- 跨域 iframe 保留原样 -->
```

**跨域 iframe 不抓**：抓下来也没用（同源策略 + 第三方 cookie）。但**跨域 CSS/JS/图片**仍然抓（改写后已无跨域问题）。

### 5.6 播放命中

```ts
if (entry?.status === 'completed' && entry.type === 'html') {
  const localPath = plus.io.convertLocalFileSystemURL(
    `_doc/zplayer-cache-video/html/${siteId}/${videoId}/${epKey}/index.html`
  )
  return { type: 'webview', url: localPath, source: 'cache' }
}
```

**UI 切换**：在播放页顶层用 `v-if`（不是 `:src`）切换 `<yb-video>` 和 `<web-view>`，因为这是完全不同的组件类型（**不违反** CLAUDE.md 里"不要用 v-if 切换视频源"的规则，那条是同一组件的源切换）。

### 5.7 取消 / 失败语义

- 用户取消：调用 `queue.cancel(episodeKey)` → 删目录中已下载文件 → 删 store 条目
- 抓 HTML 失败（5xx/超时）：整集 `failed`，不创建目录
- 抓 HTML 成功但部分资源失败：仍 `completed`（运行时回退在线），但 `meta.json` 记录 `partialResources: string[]`，UI 提示"X 个资源缺失"
- 启动时扫描发现 HTML 主文件缺失：标 `corrupted`

---

## 6. 错误处理与边界

### 6.1 入口判定：playUrl 怎么知道是 m3u8 还是 HTML

`useVideoCache().download()` 拿到的 URL 不能直接猜类型，按以下顺序判定：

```ts
export type DetectedType = 'm3u8' | 'html' | 'unsupported'

export async function detectCacheType(playUrl: string, contentType?: string): Promise<DetectedType> {
  if (playUrl.endsWith('.m3u8') || contentType === 'application/vnd.apple.mpegurl') return 'm3u8'
  if (contentType?.startsWith('text/html')) return 'html'
  return headProbe(playUrl)  // 'm3u8' | 'html' | 'unsupported'
}
```

`unsupported` 时按钮置灰，tooltip 提示"当前源不支持缓存"。

### 6.2 拒绝清单（任一命中即整集 `failed`，不创建目录）

| 条件 | 处理 |
|------|------|
| m3u8 缺 `EXT-X-ENDLIST`（直播） | 拒绝 |
| 任一 `EXT-X-KEY` METHOD ≠ `NONE` | 拒绝 |
| m3u8 段数 < 1 或 > 5000 | 拒绝 |
| HTML Content-Length > 5 MiB | 拒绝 |
| HTML 直接引用资源数 > 200 | 拒绝 |
| HTTP 4xx（401/403/404） | 整集 `failed`，store.error 记录状态码 |
| HTTP 5xx 整集 | 重试 1 次，失败则 `failed` |

### 6.3 启动时一致性扫描（每次 APP 冷启动一次）

```ts
async function reconcileOnBoot() {
  const store = useVideoCacheStore()
  for (const entry of Object.values(store.entries)) {
    const dirExists = await plus.io.directoryExists(dirOf(entry))
    if (!dirExists && entry.status === 'completed') {
      entry.status = 'corrupted'
      continue
    }
    if (dirExists && entry.status === 'completed') {
      const corrupted = await spotCheck(entry)
      if (corrupted) entry.status = 'corrupted'
      else entry.lastAccessedAt = Date.now()   // 已缓存视为访问
    }
  }
  await adoptOrphans()  // 加入 store（除非在 removedKeys 里）
  store.showLimitWarning = totalBytes > store.softLimitBytes
}
```

`reconcileOnBoot` 在 `App.vue` 的 `onLaunch` 触发，**异步执行，不阻塞启动**。

### 6.4 软上限警告触发

- 每次新下载完成、`reconcileOnBoot` 后、用户进入「我的 → 视频缓存」时重算
- 警告触发条件：所有 `entries[*].cachedBytes` 总和 > `softLimitBytes`
- 警告状态存 store，但**UI 弹窗**只在「我的 → 视频缓存」页顶部展示（不打扰正在看片的人）
- 警告不阻止继续下载，也不自动清理

### 6.5 并发与状态机边界

- **同一集不能并发下载两次**：进入下载前检查 `status === 'downloading'`，已在下载则直接 toast "下载中"
- **不同集可以并发**：queue 全局 concurrency=2，跨集共享
- **用户在 A 集下载中切到 B 集点缓存**：A 继续在后台
- **APP 切后台超过 5 分钟**：queue 自动 pause；回前台时 resume（如系统已杀进程，按"启动扫描"流程恢复，部分下载的标 `partial`）
- **同一集从 `partial` 重新点缓存**：走"补齐缺失段"流程，**不删已下载的**（节省带宽）

### 6.6 平台差异

- 整个模块用 `// #ifdef APP-PLUS` 包裹入口
- `useVideoCache` composable 在非 APP-PLUS 环境下返回"不支持"状态，按钮置灰
- 页面级用 `wd-config-provider` 不影响（纯 UI 部分跨平台可用，但入口功能禁用）

### 6.7 数据迁移

- 旧版本没有这个模块，无需迁移
- 未来如果改路径 schema，`meta.json` 加 `schemaVersion: 1`，启动时识别到不匹配则**整集标 corrupted**（不自动迁移，避免静默数据丢失）

---

## 7. UI 入口

### 7.1 详情页（`src/pages-sub/detail/index.vue`）

- 集列表项右侧加 `<wd-icon name="download" />`
- 三态：未缓存（普通）/ 下载中（带进度环）/ 已缓存（打勾）
- 点击：未缓存 → 触发下载；下载中 → 弹"取消/查看进度"；已缓存 → 弹"删除/查看"

### 7.2 播放页（`src/pages-sub/player/index.vue`）

- 顶栏右侧「⋯」菜单里加「缓存此集」（与"投屏""画质"同一级）
- 仅在能识别为 m3u8 / html 类型时显示

### 7.3 「我的 → 视频缓存」页面

- **路径**：`src/pages-sub/my-video-cache/index.vue`（参照 `music-mine` 的分包模式）
- 顶部：总大小 / 当前软上限（可点开设置：1 GiB / 2 GiB / 5 GiB / 自定义，wot Stepper 组件） / 警告条（仅当超限时显示）
- 中间：列表（按 `lastAccessedAt` 倒序），每项显示：剧名 / 集名 / 大小 / 类型标签 / 状态 / 删除按钮
- 底部：「清空全部」按钮（二次确认）

### 7.4 「我的」页面

- 在 `src/pages/my/index.vue` 的入口列表里新增「视频缓存」项（与已有「默认源」「主题色」同一级）
- 点击 → `uni.navigateTo({ url: '/pages-sub/my-video-cache/index' })`

---

## 8. 测试策略

### 8.1 单测（Vitest）

> 项目当前**未配置测试运行器**（见 CLAUDE.md）。本 spec **不要求**为整个项目加 Vitest；实施计划需先配置 Vitest（仅针对本模块的 utils 层做最小化引入），不强制全项目覆盖。

| 模块 | 测试点 |
|------|--------|
| `m3u8.ts::parseM3U8` | VOD/直播判定、相对 URL 解析、段数、加密 key 解析、UTF-8 BOM、CRLF |
| `m3u8.ts::rewriteM3U8` | 段 URI 改写、header 保留、加密 key 不写入 |
| `html.ts::extractResourceRefs` | script/link/img/srcset/video poster/inline-style url、URL 规范化 |
| `paths.ts` | 各种 siteId/videoId/episodeKey 边界（特殊字符、超长、空值） |
| `store::reconcileOnBoot` | 文件缺失 → corrupted；孤儿文件 → adopt；removedKeys 不复活 |
| `store::deleteOne` / `clearAll` | 文件 + 索引原子性（store 先标，文件异步删） |
| `queue.ts` | 并发上限、取消幂等、超时重试 |

**Mock 策略**：
- `uni.downloadFile` / `uni.request` 用 vitest mock 拦截，返回 fixture
- `plus.io.*` mock 临时目录树（用 `memfs` 或 in-memory map）
- 不依赖真实文件系统，CI 跑得起来

### 8.2 不写单测的部分

- UI 组件（按钮状态、列表渲染）：纯模板 + 简单 if，手动测
- 启动扫描的真正调度：太集成化，单测 mock 反而失真
- `cheerio` 自身：依赖库，不测

### 8.3 手动测 checklist

- [ ] 详情页点"缓存此集"（m3u8 类型）→ 进度条 → 完成 → 杀进程冷启动 → 重新进入仍命中本地
- [ ] 同一集在「我的 → 视频缓存」里删除 → 二次确认 → 重新点缓存能正常下载
- [ ] 软上限超过 → 「我的 → 视频缓存」顶部警告条出现
- [ ] 加密 m3u8 源 → 按钮置灰 + tooltip
- [ ] 直播流源 → 按钮置灰 + tooltip
- [ ] iframe HTML 类型 → 下载完成后杀进程 → 离线（飞行模式）打开 → 主框架可见，跨域 iframe 显示空白（已知）
- [ ] 下载中切后台 → 回前台 → 进度继续
- [ ] H5 端详情页 → 按钮不显示
- [ ] iOS / Android 真机（至少 2 个 API 等级）

---

## 9. 风险与限制

| 风险 | 说明 | 缓解 |
|------|------|------|
| 跨域 iframe | 抓下来也无法同源播放 | 跨域 iframe 主动放弃，保留原样 |
| 加密 m3u8 | key 文件本身需要缓存且复杂 | 整集拒绝，UI 提示 |
| 直播流 | 段列表动态增长，无终止 | 整集拒绝，UI 提示 |
| iframe 动态注入 | JS 运行时加载的资源 | spec 明确已知限制（白屏） |
| 第三方 SDK DRM token | 缓存的是过期 token | spec 明确"缓存是一次性快照" |
| HLS.js `file://` 同源 | 部分版本可能拒绝 | 回退 blob URL（实施时验证） |
| 磁盘满 | 写文件失败 | `plus.io` 抛错 → 整集 `failed`，UI 提示 |
| 删除孤儿复活 | 启动扫描误把删除的文件加回来 | `removedKeys` 7 天 TTL |

---

## 10. 实施要点（待 plan 阶段细化）

以下不在本 spec 详细展开，由 `writing-plans` 技能生成的实施计划覆盖：

1. **依赖新增**：`cheerio`（用于 HTML 资源扫描）
2. **新增文件清单**（预估）：
   - `src/utils/cache-video/paths.ts`
   - `src/utils/cache-video/queue.ts`
   - `src/utils/cache-video/probe.ts`
   - `src/utils/cache-video/m3u8.ts`
   - `src/utils/cache-video/html.ts`
   - `src/utils/cache-video/index.ts`（公共导出）
   - `src/stores/video-cache.ts`
   - `src/composables/useVideoCache.ts`
   - `src/composables/useCachedVideoPlayer.ts`
   - `src/composables/useCacheQuota.ts`
   - `src/pages-sub/my-video-cache/index.vue`
   - `src/pages-sub/my-video-cache/components/CacheItem.vue`（参照 `music-mine/components/`）
   - `vitest.config.ts`（最小化 Vitest 配置，仅本模块需要）
3. **修改文件清单**（预估）：
   - `src/pages/my/index.vue`（加入口）
   - `src/pages-sub/detail/index.vue`（加缓存按钮）
   - `src/pages-sub/player/index.vue`（加缓存菜单项）
   - `src/App.vue`（onLaunch 触发 reconcileOnBoot）
   - `src/auto-imports.d.ts`（新 composable 自动注册）
   - `package.json`（加 cheerio + vitest）

---

## 11. 决策摘要（ADR 风格）

| 决策 | 选择 | 备选 | 理由 |
|------|------|------|------|
| 平台 | APP-VUE only | 全平台 | 用户明确；H5 无文件能力 |
| 触发 | 纯手动 | 自动预取 | 用户明确；避免隐式流量 |
| 入口 | 「我的 → 视频缓存」 | 复用 music-mine | 用户明确；模块边界清晰 |
| 存储 | 软上限 + 手动清理 | LRU 自动 | 用户明确；控制复杂度 |
| 改写时机 | 下载时一次性 | 播放时实时 | 简化播放路径，避免运行时改写 |
| 加密 m3u8 | 拒绝缓存 | 缓存 + key | 避免 key 缓存链复杂度 |
| HTML 解析 | cheerio | 正则 | 覆盖 srcset、CSS url 等边界 |
| 资源抓取 | uni.downloadFile | uni.request | 不受 CORS 限制 |
| 跨域 iframe | 不抓 | 抓但播放失败 | 明确失败 vs 误导用户 |
