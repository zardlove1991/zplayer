# 全局缓存模块设计（Global Cache Module）

**日期**：2026-08-10
**状态**：Draft（待评审）
**关联模块**：`apps/desktop/src/views/Cache.vue` / `views/Settings.vue` / `components/SettingsNav.vue` / `components/Sidebar.vue` / `stores/video-cache.ts` / `stores/music-download.ts` / `composables/useVideoCache.ts` / `composables/novel-book-cache.ts` / `composables/useNovelReader.ts` / `composables/useComicReader.ts` / `utils/video-cache/*` / `utils/music-download.ts` / `electron/main.js`

## 0. 结论（TL;DR）

赞同"全局化"的方向，但建议**三层统一**，而不是把视频缓存引擎整体抽成"一个超级缓存系统"：

1. **存储层统一**：所有缓存单元 = 一个目录 + 一个 `_meta.json`（含 `mediaType`），主进程 `scan-metas` 已能递归读取，**零主进程改动**即可全局重建索引。
2. **任务层统一**：复用 `downloadQueue`（并发 2 / 重试 / 暂停 / 按 key 取消），音乐、漫画、小说批量下载都走它；只做一次小泛化（job 支持自定义 `run()`）。
3. **UI 层统一**：设置页新增「缓存」分组 + 现有 `/cache` 路由复用同一个 `CacheManager.vue`，视频 / 音乐 / 小说 / 漫画四 tab + 存储总览。

**明确不做**：不把 `video-cache` 的 m3u8/HTML 下载引擎（master 解析、广告过滤、断点续传、封面、资源重写、reconcile）改造成通用引擎 —— 它与音乐/漫画"单文件/多图片下载"差异太大，强行抽象会产生 God class，风险高收益低。

## 1. 现状与痛点

### 1.1 桌面端 4 套缓存/下载系统现状

| 维度 | 视频 | 音乐 | 小说 | 漫画 |
| --- | --- | --- | --- | --- |
| 磁盘存储 | `zplayer-cache/<剧名> (<hash>)/EP##-<集>/` | `zplayer-cache/music/<歌手>/<歌名> (<hash>).ext` | 无（仅内存 Map 30min TTL 存详情/目录） | 无 |
| 元数据 | `_meta.json`（source of truth） | `<...>.meta.json` sidecar | 无 | 无 |
| 下载队列 | ✅ 全局并发 2、重试、暂停、取消 | ❌ 直下（无队列、无断点） | ❌ 无批量 | ❌ 无 |
| 断点续传 | ✅（m3u8 按 segment） | ❌ | N/A | N/A |
| 启动 reconcile | ✅ scan-metas 重建 | ❌ 依赖 Pinia persist | ❌ | ❌ |
| 管理入口 | ✅ `/cache` 页 | ⚠️ MusicMine「下载」tab（仅删除/播放） | ❌ | ❌ |
| 离线播放 | ✅ `zplayer-cache://` | ✅ `toFileUrl` | ❌ 每次翻章重新 fetch | ❌ 每章网络拉图 |

### 1.2 痛点

1. **入口割裂**：视频有 `/cache` 页，音乐藏在「我的音乐」，小说/漫画完全没有缓存入口。
2. **元数据不统一**：`_meta.json`（视频）vs `.meta.json` sidecar（音乐）vs 无（小说/漫画），`scan-metas` 只能扫到视频。
3. **下载能力不均衡**：视频有队列/断点/速率/磁盘预检，音乐直下，小说/漫画无批量下载。
4. **设置页分散**：`video-data` / `music` / `novel-data` 各有独立"清除"，没有全局总览与统一清理。

## 2. 设计目标

- **一个入口**：设置 → 缓存分组；`/cache` 路由复用同一组件，互不重复。
- **一套存储规范**：每种缓存单元 = 一个目录 + `_meta.json`（含 `mediaType`），一次扫描全局重建。
- **一个队列**：`downloadQueue` 承载音乐/漫画/小说批量任务，全局并发 2，支持暂停/取消。
- **一个总览**：总占用 / 磁盘剩余 / 按类型统计 / 清理。
- **离线可读**：小说章节正文、漫画章节图片缓存后离线阅读。
- **向后兼容**：旧视频目录零迁移；音乐布局一次性幂等迁移；store 持久化 schema bump。

## 3. 总体架构

```mermaid
flowchart LR
  subgraph UI["UI 层"]
    A["设置页 · 缓存分组<br/>(Settings.vue + SettingsNav.vue)"]
    B["/cache 全局缓存页"]
    C["MusicMine · 下载 tab<br/>(情境入口，保留)"]
  end
  D["CacheManager.vue<br/>(唯一核心组件，A/B 共用)"]
  E["useGlobalCache()<br/>(聚合层：总览/清理/按类型列表)"]
  subgraph Domain["领域层（各模块保留语义）"]
    F["video-cache<br/>store + utils（现有）"]
    G["music-download<br/>store + utils（改造）"]
    H["novel-cache<br/>store + utils（新增）"]
    I["comic-cache<br/>store + utils（新增）"]
  end
  subgraph Infra["存储/任务层"]
    J["fs.ts IPC<br/>(zplayer-cache:*)"]
    K["downloadQueue<br/>(泛化后共用)"]
  end
  L["主进程 electron/main.js<br/>scan-metas / downloadWithFetch / 协议（基本不动）"]

  A --> D
  B --> D
  C --> G
  D --> E
  E --> F & G & H & I
  F & G & H & I --> J
  F & G & I --> K
  J --> L
  K --> J
```

**为什么保留领域 store 而不是合并成一个 `useCacheStore`**：
- 视频 store 与下载引擎深度耦合（批量、WiFi 暂停、磁盘预检、速率采样、reconcile），合并动辄几百行、牵一发动全身。
- 统一发生在"存储协议 + 索引 + 管理 UI"这一层，各领域 store 只负责本领域语义，改动可控、可单测。

## 4. 统一存储规范

### 4.1 目标目录结构

```
<userData>/zplayer-cache/
├── <剧名> (<hash>)/                      # video（现有，不动）
│   └── EP##-<集名>/
│       ├── manifest.m3u8 / index.html / segments/...
│       └── _meta.json
├── music/<歌手>/<歌名> (<hash>)/          # music（新布局，一次性迁移）
│   ├── song.<ext>
│   └── _meta.json
├── novel/<site>/<书名> (<hash>)/          # novel（新增）
│   ├── book.json                          # 详情 + 目录（缓存全书时写入）
│   └── chapters/<chapterId>/
│       ├── _meta.json                     # 章节元数据
│       └── content.txt                    # 正文（拼接完整章）
└── comic/<site>/<书名> (<hash>)/          # comic（新增）
    ├── book.json                          # 详情 + 目录
    └── chapters/<chapterId>/
        ├── _meta.json                     # pageCount / pageFiles / status
        └── pages/00001.jpg ...
```

要点：**每个缓存单元（一集 / 一首歌 / 一章小说 / 一章漫画）都是"目录 + `_meta.json`"**，现有 `scan-metas`（递归读 `_meta.json`）无需改动即可覆盖全部类型。

### 4.2 统一 `_meta.json` 基类

```ts
// apps/desktop/src/utils/cache/types.ts（新增）
export type CacheMediaType = 'video' | 'music' | 'novel' | 'comic'

export interface CacheMetaBase {
  mediaType: CacheMediaType
  schemaVersion: number
  status: 'downloading' | 'completed' | 'partial' | 'corrupted' | 'failed' | 'queued'
  totalBytes?: number
  cachedBytes?: number
  startedAt: number
  completedAt?: number
  updatedAt: number
  lastAccessedAt: number
  error?: string
  /** 展示名：剧名 / 歌名 / 书名 / 漫画名 */
  title: string
  /** 二级展示：集名 / 歌手 / 章节名 */
  subtitle?: string
  /** 封面：外网 URL 或本地 zplayer-cache:// */
  coverUrl?: string
}
```

各类型扩展：
- **video**：沿用现有 `EpisodeMeta` 全字段 + `mediaType: 'video'`；读取时缺省视为 video（向后兼容）。
- **music**：`source` / `songId` / `quality` / `fileName` / `fileSize`。
- **novel**：`site` / `bookId` / `chapterId` / `chapterTitle` / `chars`（正文字数）。
- **comic**：`site` / `bookId` / `chapterId` / `chapterTitle` / `pageCount` / `pageFiles: string[]`。

### 4.3 路径生成

- 保留 `utils/video-cache/paths.ts` 全部现有函数（不动）。
- 新增 `utils/cache/paths.ts`：`musicDir/musicFile/musicMeta`、`novelBookDir/novelChapterDir/novelChapterMeta/novelChapterContentPath`、`comicChapterDir/comicPagePath/comicChapterMeta`。
- 复用现有 `sanitizeFilename` / `shortTag`（从 `video-cache/paths` 导出或上移为共享工具，建议上移避免副本）。

## 5. 分类型设计

### 5.1 视频（改动最小）

- `EpisodeMeta` 增加 `mediaType?: 'video'`，新写入带 `mediaType: 'video'`；扫描/读取时缺省补 `'video'`。
- `video-cache` store `schemaVersion` 1 → 2：启动扫描时对旧 meta 补 `mediaType`（可选回写）。
- 磁盘零迁移。
- `/cache` 页改为由 `CacheManager.vue` 渲染"视频 tab"，现有 `CacheShowCard` / `useVideoCache` 全部复用。

### 5.2 音乐（统一队列 + 布局迁移）

**下载流程改造**（`utils/music-download.ts`）：
1. 保留现有"取流地址（原源 → 跨源兜底）"逻辑不变。
2. 取到 `streamUrl` 后不再直接 `await downloadBinary`，改为：
   ```ts
   downloadQueue.enqueue({
     episodeKey: `music:${song.source}:${song.id}`,
     url: streamUrl,
     destPath: musicFile(song, ext),
     onDone: (bytes) => { /* 写 _meta.json + store.completeDownload */ },
     onError: (err) => { /* store.failDownload + 清理空文件 */ },
   })
   ```
3. 取消：`downloadQueue.cancel('music:...')`（现有按 episodeKey 整键取消）。
4. 进度：job 内 `downloadBinary(url, dest, timeout, token)` 已发 `zplayer-cache:download-progress`，按 `music:` 前缀过滤更新 store。

**布局迁移** `migrateMusicLayout()`（启动时执行，幂等）：
- 扫描 `zplayer-cache/music/**/*.meta.json`（旧 sidecar）→ 读 meta → 建 `music/<歌手>/<歌名> (<hash>)/` → move 音频文件 → 写 `_meta.json` → 删 sidecar。
- 失败不影响启动（catch 后降级，下次再迁）。

**store 改造**（`stores/music-download.ts`）：
- `downloads` 持久化保留（key 仍为 `source:id`，不受布局迁移影响）。
- 新增 `schemaVersion` + `reconcile()`：启动 scan-metas 过滤 `mediaType === 'music'` 重建 `downloads`，避免 persist 丢失时 UI 空。
- `active` 保持不持久化。

### 5.3 小说（新增正文缓存）

新增 `utils/novel-cache.ts` + `stores/novel-cache.ts`。

**读穿 / 写穿**（`useNovelReader.ts` 的 `openChapter`）：
- 内容获取改为 `getCachedChapter(site, bookId, chapterId)`：
  - 命中（`_meta.json` status=completed 且 `content.txt` 存在）→ 读本地文本返回。
  - 未命中 → `getNovelChapterContent` → 写 `chapters/<id>/_meta.json` + `content.txt` → 返回。
- 分页源（biquge1 等）：整章由多页拼接后整章写穿；`loadNextChapterPage` 的后续页继续走网络（后续可把分页也落盘）。

**书籍详情/目录**：`novel-book-cache.ts` 升级为可选磁盘持久化 `book.json`（内存 30min 优先），「缓存全书」时写入，供离线打开历史书用。

**「缓存全书」批量** `cacheNovelBook(site, bookId)`：
- 取详情 → 预加载全目录 → 逐章入队（job 自定义 `run()` = fetch 正文 + 写盘，详见 §6），支持取消/进度（章节粒度）。

**UI**：
- 阅读器顶部「缓存本章 / 缓存全书」按钮。
- CacheManager 小说 tab：按书聚合（书名 / 已缓存章节数 / 总章节 / 占用 / 最后访问），支持删单章 / 删书 / 续缓存。

### 5.4 漫画（新增图片缓存）

新增 `utils/comic-cache.ts` + `stores/comic-cache.ts`。

**章节缓存** `cacheComicChapter(site, bookId, chapterId)`：
1. `getComicChapterContent` → `pages[]`。
2. 建 `comic/<site>/<书名> (<hash>)/chapters/<chapterId>/pages/`。
3. 每页 `downloadQueue.enqueue({ episodeKey: 'comic:...', url: p.url, destPath: pages/00001.jpg, ... })`。
4. 全部完成 → `_meta.json` status=completed；中途取消/失败 → `partial`，已下图片保留，可续传（只重下缺失页）。
5. 防盗链：主进程 `downloadWithFetch` 已用 `buildResourceHeaders(url)` 带 Referer，复用即可。

**读穿**（`useComicReader.ts` 的 `openChapter`）：
- completed → `pages` 映射为 `toFileUrl(comicPagePath(...))`，零网络。
- partial → 已缓存页本地、缺失页网络（或提示"缓存不完整，可继续缓存"）。
- 未缓存 → 网络 + 可选自动写穿（设置项"阅读时自动缓存本章"，**默认关**，图片量大）。

**「缓存全本」批量**：逐章入队（先目录后章节），支持取消、进度（章 + 页粒度）。

## 6. 下载队列统一（P0 小改）

`utils/video-cache/queue.ts` 的 `DownloadQueueImpl` 只做一处泛化：

```ts
export interface DownloadJob {
  episodeKey: string
  url?: string            // 缺省时走自定义 run
  destPath?: string
  run?: () => Promise<number>   // 自定义任务（小说正文 fetch+写盘等）
  onDone: (bytes: number) => void
  onError: (err: Error) => void
}
```

- `runOne`：有 `run` 用 `run()`，否则走现有 `downloadBinary`（URL 下载 + token 取消）。
- episodeKey 命名空间：`video:<现有 episodeKey>`（保持兼容）/ `music:<source>:<id>` / `novel:<site>:<bookId>:<chapterId>` / `comic:<...>`。
- 全局暂停/恢复继续作用于所有类型；视频现有 WiFi 暂停逻辑保留。

## 7. UI 设计

### 7.1 设置页

- `SettingsNav.vue` 新增分组「缓存」：
  - `cache` → 「缓存管理」（icon: FolderOpenOutline）
  - `cache-policy` → 「缓存策略」（icon: SettingsOutline）：小说/漫画自动缓存开关、缓存保留期（永久 / 7 天 / 30 天）、仅 WiFi 下载（复用视频 wifi-only 设置）。
- `Settings.vue` 新增 `v-else-if="activeSection === 'cache'"` 面板，渲染 `<CacheManager />`。
- 迁移旧按钮：`video-data` 的「视频缓存 · 清除全部」行移除或改为"跳转缓存管理"；`novel-data` / `music` 数据管理保留历史/收藏/搜索历史清除，缓存相关统一并入缓存页。

### 7.2 全局缓存页（/cache 复用）

- 新增 `views/cache/CacheManager.vue`（唯一核心组件，设置面板与 `/cache` 路由共用）。
- `/cache` 路由改为渲染 CacheManager + 页头（现有 `Cache.vue` 变为薄壳或删除）。
- 结构：
  - 顶部存储总览卡：已占用 / 磁盘剩余 / 总容量 / 进度条 / 「打开目录」。
  - `n-tabs`：视频 / 音乐 / 小说 / 漫画（无缓存类型显示空态 + 引导）。
  - 视频 tab：复用现有 shows 聚合列表（`CacheShowCard`）+ 进行中 / 已缓存分组。
  - 音乐 tab：按歌聚合（封面 / 标题 / 歌手 / 大小 / 音质 / 下载时间），支持播放 / 删除。
  - 小说 tab：按书聚合（书名 / 作者 / 已缓存章节 / 占用 / 最后访问），支持删除书 / 清空。
  - 漫画 tab：按书聚合（封面 / 已缓存章节 / 占用），支持删除 / 续缓存。
  - 每个 tab 右上角：清理该类型；顶部另有「全部清理」。

### 7.3 侧边栏与既有入口

- `Sidebar.vue` 缓存项保留路由 `/cache`，文案/副文案改为覆盖四类（如 "视频 · 音乐 · 小说 · 漫画 离线缓存"）。
- `MusicMine`「下载」tab 保留为情境入口（播放/删除单曲），完整管理引导到缓存页，避免重复实现。

## 8. 清理策略与配额

- **手动**：单条目 / 单类型 / 全部（复用各领域现有删除 + `removeDirRecursively`）。
- **自动（缓存策略设置）**：
  - 小说 / 漫画 TTL：默认 30 天未访问自动清理（后台扫描，仅 completed）。
  - 可选容量上限：超过后按 `lastAccessedAt` LRU 清理小说 / 漫画（**不动视频**，尊重用户主动下载）。
- **启动 reconcile**：`scan-metas` 全量重建各 store；孤儿目录（无 `_meta.json` 或损坏）汇总为「异常缓存」提示，可一键删除。

## 9. 兼容与迁移

| 项 | 处理 |
| --- | --- |
| 视频磁盘 | 零迁移；meta 读时缺省 `mediaType='video'` |
| 视频 store | `schemaVersion` 1→2，启动扫描补 mediaType |
| 音乐磁盘 | `migrateMusicLayout()` 一次性幂等迁移（.meta.json sidecar → 目录 + `_meta.json`） |
| 音乐 store | key 不变（`source:id`），persist 兼容 |
| 小说 / 漫画 | 全新，无历史数据 |
| 主进程 | `scan-metas` / `downloadWithFetch` / `zplayer-cache://` 协议均无需改动 |

## 10. 分期实施计划

### Phase 1：底座 + 音乐 + UI 壳（建议 1–2 天）
1. `utils/cache/types.ts` + `utils/cache/paths.ts`（sanitize/shortTag 上移复用）。
2. `queue.ts` 泛化（job 支持自定义 `run()`）。
3. 音乐：布局迁移 + 入队改造 + store `reconcile()`。
4. `CacheManager.vue` + Settings「缓存」分组 + `/cache` 复用 + 侧边栏文案 + 旧按钮迁移。

### Phase 2：小说（约 1 天）
5. `novel-cache` 读穿/写穿 + 「缓存本章 / 缓存全书」+ 小说 tab。

### Phase 3：漫画（约 1–2 天）
6. `comic-cache` 章节/全本下载（队列）+ 读穿 + 漫画 tab。

### Phase 4（可选）
7. TTL / LRU 配额策略；移动端对齐（mobile 有独立 `cache-video`，后续按统一 `_meta.json` 规范迁移）。

## 11. 风险与开放问题

### 风险
- **音乐布局迁移中断**：迁移幂等 + catch 降级，不阻塞启动；音频文件用 move 而非复制，避免双份占用。
- **漫画图片量大**：并发 2 + 单章取消 + 断点续传（partial 只重下缺失页）；默认不自动缓存。
- **scan-metas 全量解析**：meta 文件体积小，书多时内存可接受；如超量再考虑按 mediaType 分批扫描。

### 开放问题
1. 小说/漫画离线阅读采用"本地优先"（命中缓存即不访问网络）——默认建议开启，是否要开关？
2. 「缓存全书 / 缓存全本」是否默认仅 WiFi（复用视频 wifi-only 设置）？
3. 是否需要"导出缓存到用户指定目录"？（小说已有导出功能，视频/音乐暂不做）
4. 移动端是否同步本期不做，仅预留统一规范？

## 附录：关键文件映射

| 模块 | 现有文件 | 变更 |
| --- | --- | --- |
| 统一类型 | — | 新增 `apps/desktop/src/utils/cache/types.ts` |
| 统一路径 | `utils/video-cache/paths.ts` | 上移 sanitize/shortTag；新增 `utils/cache/paths.ts` |
| 队列 | `utils/video-cache/queue.ts` | job 支持 `run()`，episodeKey 命名空间 |
| 音乐 | `utils/music-download.ts` / `stores/music-download.ts` | 入队改造 + 布局迁移 + reconcile |
| 小说 | `composables/useNovelReader.ts` / `novel-book-cache.ts` | 读穿/写穿 + 缓存全书；新增 `utils/novel-cache.ts` + `stores/novel-cache.ts` |
| 漫画 | `composables/useComicReader.ts` | 读穿 + 章节/全本缓存；新增 `utils/comic-cache.ts` + `stores/comic-cache.ts` |
| 聚合 | — | 新增 `composables/useGlobalCache.ts` |
| UI | `views/Cache.vue` / `views/Settings.vue` / `components/SettingsNav.vue` / `components/Sidebar.vue` | 新增 `views/cache/CacheManager.vue`；设置新增「缓存」分组；/cache 复用 |
| 主进程 | `electron/main.js` | 基本不动 |
