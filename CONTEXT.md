# 架构词汇表（CONTEXT）

> 本文件是 zplayer 的**架构语言来源**：给模块与 seam 命名、固化职责契约与不变量。
> 修改架构、做架构复审、或与 AI 讨论重构时，先对齐这里的词汇。
> 与 `CLAUDE.md` 互补：CLAUDE.md 记「怎么用」，CONTEXT.md 记「叫什么、边界在哪」。

## 1. 架构分层与职责契约

数据流自下而上，每层只对上一层暴露一个窄 interface。**跨层越权是债。**

| 层 | 代表模块 | 职责（interface 契约） | 禁止 |
|---|---|---|---|
| **api**（transport） | `HttpClient`、`proxyUrl`（`src/api/http.ts`） | transport seam：封装 `uni.request` + 平台代理 + 超时 + 错误 | 不含任何源特定逻辑 |
| **adapters** | `ICmsAdapter` / `IMusicAdapter` / `INovelAdapter` 及其实现 | 源特定逻辑：URL / headers / 签名 / 响应解析；**经 transport seam** 发请求 | 不直接调 `uni.request`、不自建 `proxyUrl` 副本 |
| **composables** | `useXxx()`（`src/composables/`） | 使用编排：跨切面（分页/缓存/历史/兜底/跨源协调） | 不做源特定逻辑（那是 adapter 的事） |
| **stores** | Pinia（`src/stores/`） | 持久化状态 + 去重/上限等纯数据不变量 | 不发请求（请求走 adapter/composable） |

## 2. 关键 Seam（可替换边界）

> seam = 不必原地改动就能替换行为的接口落点。

| Seam | 位置 | 谁满足它 | 当前状态 |
|---|---|---|---|
| **transport seam** | `HttpClient` + `MusicAdapterBase` | 所有 adapter 经此发请求 | ⚠️ 半统一：music 模块 4/6 adapter 绕过 |
| **adapter-factory seam** | `createAdapter` / `getMusicAdapter` / `getNovelAdapter` | 按 `Site.type` / `source` 分发实例 | ✅ 统一 |
| **source-selection seam** | factory 的 `getXxx(source)` 函数 | browse/search 层选源 | ⚠️ browse 层钉死单源，名实不符 |
| **rule-based seam**（小说） | `RuleBasedAdapter` 解释 JSON 规则 | 零代码添加书源 | ✅ 统一 |

## 3. 模块深度原则（deep vs shallow）

判断一个模块该不该存在 / 该不该深化，统一用这套语言：

- **deep module**：小 interface 背后藏大量行为 → 高 leverage + 高 locality。
  例：`HttpClient`（平台差异全藏背后）、`paginate()`（文本→分页的复杂计算）。
- **shallow module**：interface ≈ implementation 的 1:1 透传 → 低 leverage。
  例：纯转发的 `useFilm`（5 个方法 = adapter 方法的 null 守卫透传）。
- **半统一 seam**：interface 声称统一，但部分 adapter 绕过它自己实现 → transport 真相被复制，locality 丢失。这是债。
- **删除测试（deletion test）**：新增/保留一个 shallow module 前，先想象删掉它——复杂度是**消失**（pass-through，该删）还是**分散到 N 个调用方**（earning its keep，该留/该深化）？

## 4. 已记录的架构决策（ADR）

ADR 存放于 `docs/adr/`，记录「为什么不这么做」的 load-bearing 理由，避免未来架构复审反复重提。

- （待补）`docs/adr/0001-music-browse-source-strategy.md` — music 主页 browse 层的选源策略，见深化设计文档候选 2。

## 5. 本次深化（2026-06-29）引入的命名

- **transport seam** = `HttpClient` + `MusicAdapterBase`，统一 music adapter 的网络传输。
- **source-selection seam** = factory 的 `source` 参数 + browse 层的选源决策。
- **video-session**（概念，未落地）= 视频源使用编排（分页/历史恢复/继续播放/兜底）的候选落点；当前 `useFilm` 为该概念的死代码壳。

## 6. 视频缓存深化（2026-07-24）

- **disk-probe module** = `utils/cache-video/disk.ts::readDiskInfo()`。把 Android `StatFs` / iOS `getMetadata` / H5 无能力 的平台差异集中到一个 deep module，store 不再内联磁盘 IO。
- **quota composable** = `useCacheQuota`，把「缓存占比 / 磁盘余量 / 警告色调（percent / tone / labels）」沉到 composable；`QuotaBar` 只消费算好的值，不重复计算、不直接摸 store。
- **移除 softLimit 概念链**：UI 取消「调整上限」后，store 的 `softLimitBytes / autoSoftLimit / effectiveSoftLimit / setSoftLimit / showLimitWarning` 全是死代码，整链删除。磁盘约束只留「磁盘总量（配额分母）+ `diskCriticalBytes`（200MB 硬阈值）」。
- **访问路径统一**：页面经 `useVideoCache`（entries + 操作）+ `useCacheQuota`（配额 + 刷新）访问缓存，不直接 `useVideoCacheStore`（mock 测试夹具例外，临时）。
- **未彻底项**：`store.refreshDiskInfo` 保留为 `readDiskInfo` 的 thin wrapper（store 仍是触发点，但 IO 逻辑在 utils）——彻底把触发移到 composable 收益边际，未做。

## 7. 音频源词汇（2026-08-26 LRTS 改造引入）

- **AudioSource** = 任何可被订阅的音频节目集合。**避**：AudioFeed / AudioChannel。
- **AudioSourceKind** = 音频源的类型枚举。`rss`（手写 RSS feed）/`itunes`（Apple Podcasts 发现层，不持久化订阅）/`lrts`（懒人听书 API，封闭）。
- **AudioShow** = 节目（podcast show / audiobook series）。id 在全局跨 sourceKind 唯一。
- **AudioEpisode** = 单集。showId 引用 AudioShow.id（非 feedUrl）。
- **AudioSource.id 模型** = `kind:sourceId` 字符串。`rss:<feedUrl>` / `lrts:<bookId>` / `itunes:<collectionId>`。store 去重键 = id（不是 feedUrl）。**避**：把 feedUrl 当 store key（LRTS 没有 feedUrl）。
- **adapter 形态** = 两种合法形态：
  - **hardcoded adapter** = shared 仓写死的 TS adapter 类（`RssAdapter` / `ITunesDiscoveryAdapter` / `LrtsAdapter`）。`HttpClient` 注入走 transport seam。
  - **MusicFree 插件 adapter** = plugin 仓携带的 JS 代码字符串，App 端沙箱执行（audio 模块当前未启用此模式，仅 music 用）。
- **audioBuiltins** = 内置硬编码 adapter 的启用开关数组。plugin 在 `sources.audioBuiltins` 里推 `{ key: 'lrts' }`，App 端 `enableBuiltinKey` 注册到 audio factory。**复用 musicBuiltins 模式**。**避**：把 audioBuiltins 直接写死在 shared 仓（plugin 才是开关来源）。
- **feedUrl 字段** = 可选。RSS/iTunes 节目有，LRTS 没有（LRTS 走 adapter 内部路由拿单集）。`AudioShow.feedUrl` 类型从必填改为可选。
- **LRTS 原站体验** = AudioHome 顶部塞 LRTS 首页（轮播+分类tab+编辑推荐），搜索走 `/audio/search` 独立页。**避**：把 LRTS 当 iTunes Search 那种"轻量发现层"（LRTS 是主入口，不是补充）。

## 8. ADR 索引

- `docs/adr/0001-audio-source-unified-id.md` — 音频源统一 id 模型（kind:sourceId），全量升级路径。
- `docs/adr/0002-audio-builtin-adapter-pattern.md` — 硬编码 adapter + plugin 推 key，复用 musicBuiltins 模式。
