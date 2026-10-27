# LibreTV 研究落地开发计划（2026-10）

- 依据：LibreTV（LibreSpark/LibreTV）两轮对标调研（2026-10-21，main 分支 clone 快照 + 官方 wiki 九页）。LibreTV 已从静态 HTML 旧版重构为 **Next.js 15 全栈应用**（ArtPlayer + hls.js），功能面整体是 zplayer 的子集，但工程细节层有多处真缺口/更深的做法。
- 节奏：backlog 队列驱动，**先做简单的**；每批完成 → 独立审核（换角度升级方法）→ 下一批
- 提交：混合工作区按批次清单选择性提交，`git add` 带目录前先核对归属
- 红线：
  - **mobile 已调通链路**：`crossSourceSearch` 是**三端 + 换源链共用**（desktop `Search.vue`、mobile `pages-sub/search`、TV `Search.vue:131`，且 `useSourceSwitch.ts:151` 换源候选发现内部复用）；详情默认线路 `activeFlagIndex=0` 两端同构。涉及批次 B/A2 必须**签名兼容 + 三端消费方逐一过 gate**；mobile 播放器（yingbing-video iframe）本计划零改动。
  - **新能力进 composable / settings 组件**，勿回填 Player.vue / Settings.vue（AGENTS 禁令）。
  - **`host-policy.js` 唯一事实源**：新增受管 host（douban/doubanio/60s）= 表加一行 + 同步 d.ts。
  - **source-health core 三工厂 + store id + novel source-gate 契约**是红线（gate 集成测试 9 例 = 验收面）；批次 E 只在 video 域加阶梯，novel/live/comic 不动。
  - **`SYNC_DOMAINS` 描述符驱动**：新增同步字段（频道收藏/音量）开工时先决定进不进 sync 域，进则加描述符，禁止 useSync.ts 回填。
  - **外部 API 契约一律 curl 实测落 fixtures**（60s 影视榜单、豆瓣 `j/search_subjects`），不得凭 README 写代码。
  - **`m3u8-strip` 三处一致性不动**：LibreTV 的广告启发式**不采纳**（zplayer 时长模式 + DISC 脊柱检测已是更强的领域实现），仅吸收两条校核项（见批次 D 注）。

## 总览

| 批次 | 内容 | 端 | 价值 | 风险 | Gate |
|---|---|---|---|---|---|
| A | 小件合集：EPG gz / 线路智能默认 / remarks 归一 / 音量记忆 | shared + desktop | 中 | 低（additive 纯函数为主） | 单测 + 桌面实测；mobile 零行为变化 |
| B | 跨源搜索质量三件套：逐源死线 + 流式上屏 / 相关性过滤 / 多页抓取 | shared + desktop | **高**（修「一慢全空」） | 中（三端 + 换源链共用函数） | 单测 + 桌面实测 + mobile/TV 搜索页一眼 + 换源候选不回归 |
| C | 换源面板：测速排序 + 画质徽标（一级） | shared + desktop | 高 | 低-中 | 纯函数单测 + 桌面实测 |
| D | 播放错误自动恢复链（含失败自动换源） | shared + app-core + desktop | **最高** | 中（播放路径） | 决策器单测 + 桌面四场景 + TV/观影室不回归 |
| E | 视频源健康阶梯自动停用接进搜索链 | core + shared + desktop | 中高 | 中（触碰三工厂契约） | 状态机单测 + 存量 health 全绿 + 桌面实测 |
| F | 直播：频道级探活升级 + 频道收藏 / 导出 M3U | shared + desktop | 中 | 低-中 | 解析单测 + 真实 IPTV 源实测 |
| G | 首页内容发现层（独立立项，可选）：影视热榜 / 豆瓣分类 | shared + desktop(+TV) | 中 | 中（新增外部依赖） | client 单测（fixtures）+ 桌面实测 + TV 焦点 |

推荐顺序 = A → B → C → D → E → F →（G 视 A-F 后的余力）。理由：先做低风险 additive 攒动量；D 价值最高但触碰播放路径，放在 B/C 把基础设施（相关性口径、画质数据）铺好之后。

**批次间依赖**：B 的逐源 outcome 结构是 E 的输入（先 B 后 E）；D 的「自动换源选候选」软依赖 C 的测速结果（无 C 时按匹配分取第一候选，不阻塞）；C 的候选行消费 A3 的 `compactRemarks`；G 消费 B 的聚合搜索；A1 的 parseXmltv 增强被 F 的 EPG 面板间接受益。

---

## 批次 A：小件合集（低风险 additive）

### A1. EPG `.xml.gz` 支持
- **LibreTV 依据**：`src/lib/xmltv.ts:14-146`——`1f 8b` 魔数识别 gzip 手动解压（fetch 对 .gz 不自动解压）；正则单趟扫 `<programme/>` 与 `<programme>…</programme>` 双形态；畸形数字实体返回空串不抛 RangeError；结果按开播时间排序。
- **zplayer 现状**：`packages/shared/src/live/iptvParser.ts::parseXmltv` 不支持 gzip（grep 证实 shared/live 零 gunzip）。大量真实 EPG 源是 `.xml.gz`。
- **施工**：`parseXmltv` 接受 `string | Uint8Array`；解压用 **shared 既有依赖 `pako`**（`packages/shared/package.json` 已有 `pako` + `@types/pako`，零新依赖；LibreTV 用的 `node:zlib` 是服务端专属不可照搬；不搞 `DecompressionStream` 平台分叉——mobile APP 逻辑层没有该 API）；畸形实体安全解码补齐。
- **刻意不抄**：时间窗裁剪（LibreTV 只留未来 24h）——**zplayer 有 catchup 回看，必须保留过去节目**。
- **Gate**：xmltv-parser 测试补 gz 样例（真实 gz 字节落 fixture）+ 桌面配一条 .xml.gz 源实测；**mobile/TV 的 EPG 调用方不改**（维持 string 路径零变化），后续按需接。

### A2. 线路智能默认（优先含 m3u8 直链的线路）
- **LibreTV 依据**：`src/lib/cms-parser.ts:54-70`——量子/非凡第一条线路常是 `share/<hex>` 网页中转页不可播，优先选**包含 .m3u8 直链的线路**，均无则回退第一条。
- **zplayer 现状**：`packages/app-core/src/views/Detail.vue:34` `activeFlagIndex = ref(0)`、`:245` 重置为 0；`useSourceSwitch.loadSwitchTarget` 注释明示「当前恒取第 1 条线路」。注意 zplayer **并非播不了**中转页线路——shared 已有 `resolveMediaFromPlayPage`（`video/utils/play-page-resolve.ts:136`，播放页 HTML → 真实流地址，带公网守卫），所以本项的价值是**少一跳解析、少一类解析失败（解析链超时/改版）、详情/换源/历史恢复三处口径一致**，不是功能缺口。
- **施工**：`packages/shared/src/video/utils/pick-flag.ts` 纯函数 `pickPreferredFlagIndex(playUrls: string[][]): number`（存在含 `.m3u8`（大小写不敏感）直链的线路则取序号最小的那条，否则 0）；Detail.vue 默认值改走该函数（**历史记录的 flag 恢复仍优先**，保留 `:258` 逻辑）；`useSourceSwitch` flagIndex 同口径。mobile 接入列为可选（纯函数三端可用，mobile 详情页改不改由真机窗口定）。
- **注意**：代理包装后的 URL 不可做形态判定（sign 参数毁尾字符）——判定对象是**上游原始 playUrls**，符合 AGENTS「判定面留在上游原始 URL」惯例。
- **Gate**：单测（多线路/全中转/空）+ 桌面实测 ffzy 源详情默认线路。

### A3. vod_remarks 归一化
- **LibreTV 依据**：`src/lib/remarks.ts`——「全34集/第34集已完结/34集全/更新至12集」归一为 `全N集`/`更新至N集`/`已完结` 三态，幂等；「剧终」不单用「终」（防「终极版」误判）；`inferGroupRemarks` 组内推断（总集数 > 完结 > 进度，同一部剧各源备注打架时统一结论，原始标注留 tooltip）；`compactRemarks` 压宽度。
- **zplayer 现状**：`CmsVideo.note` 原样显示，跨源口径不一。
- **施工**：`packages/shared/src/video/utils/remarks.ts` 移植三函数 + 单测；消费点：app-core VideoCard / Detail 头部 / 批次 C 换源候选行。跨源聚合场景（同名卡片、后置项）吃到 `inferGroupRemarks`。
- **Gate**：单测（含幂等/「终极版」不误判）+ 桌面目检。

### A4. 音量记忆
- **zplayer 现状**：desktop `Player.vue:158-162` 只调 `video.volume`，不持久化（playerStore 无 volume 字段）。
- **施工**：playerStore（`packages/shared/src/video/stores/player.ts`，`defaultPlaybackRate` 同文件）增 `volume`（**默认 0.7，与 `createDPlayerLoader` baseOptions 现硬编码值一致**），Player 侧经 `opts.extendOptions` 覆盖 `baseOptions.volume` 注入、音量变更节流写回。**决策项**：不进 sync 域（音量属设备相关；若 player store 所在域是整体同步需显式排除并在 sync 审计表登记理由）。
- **Gate**：桌面重启音量保留。

### A5.（核对项）续播边界
- **LibreTV 依据**：`player-shell.tsx:115-118`——恢复条件 `saved > 10 && saved < duration - 2`（片尾 2s 内不续）；duration 晚到时挂 loadedmetadata/durationchange/canplay 三事件补续 + `restoreInFlight` 防并发。
- **施工**：核对 `usePlaybackTimeline::resolveStartAt` 现有口径（分享 H5 已有「片尾 15s 内不续」，desktop 侧待核）；缺则补同款规则 + 锁序单测。仅核对/补齐，不重构。

---

## 批次 B：跨源搜索质量三件套

### 现状与动机（zplayer 侧真问题）
`useFilm.crossSourceSearchRun`（packages/shared/src/video/composables/useFilm.ts）现状：
1. `Promise.race([Promise.all(所有源), 8s 整体超时])`，**超时返回全空**——一个慢源（冷启动 WBI / 慢 alist）拖过 8s，快源已到的结果一并丢弃（注释称「确定性语义」，审计 5.7 的选择，但对用户是最差结果）；
2. 每源只搜第 1 页、限 20 条——长尾资源搜不到（源站分页里）；
3. 无相关性过滤——源站分词 OR 模糊搜索时返回一堆无关片名（「搜摔跤吧！爸爸返回爸爸XXX」）。

### LibreTV 对标依据
- 逐源死线：`src/app/api/search/route.ts:75-149`——每源独立 AbortController 总死线（默认 10s，可配），到点中断并产出 `{timedOut:true}`（源可能只是慢 ≠ 失败，展示区分）；
- NDJSON 流式：`:191-275`——逐源结算即推，**中间结果与最终结果共用同一过滤管道**（无关条目不闪现）；缓存命中也回一条 done（解析单一）；
- 多页抓取：`:30-34,105-124`——第一页读源站 `pagecount`，实际抓 `min(pagecount, 上限5)` 页并行，单页失败只丢该页；
- 相关性：`src/lib/cms-parser.ts:174-285`——`normalizeTitle`（去空白/全部标点/转小写，Unicode 属性类）、季数别名两侧不对称（查询侧「庆余年2」无空格也认、标题侧必须有空格防「电影2」误判；中文数字含「两」；数字完整命中防第 2 季误配 12）、`filterRelevantResults`（多词 AND、**宁空勿错**——全不相关就返回空，绝不回退源站原始目录）；
- 聚合排序：精确命中（normalizeTitle 相等）优先 → 名称 → 源名，稳定可复现。

### 施工清单
- **影响面先行**：`crossSourceSearch` 有四个消费方（desktop Search / mobile search / TV Search / `useSourceSwitch.searchAlternatives` 换源候选）。本批全部改动对它们同时生效，逐一核对：
  - **换源链不能「宁空勿错」**：换源场景宁滥勿缺（候选还有打分器兜底），`useSourceSwitch` 调用处传 `opts.relevance: 'off'`（或 'loose'），**相关性过滤默认只在搜索侧开启**；
  - **single-flight 陷阱**：`crossSourceSearchFlight` 按关键词 key 共享航班、`fn` 闭包只捕获 kw（`concurrency.ts:36-43`）——`opts` **不得进 flight 闭包**，否则同关键词后来者共享别人的逐源回调。约定：flight 只去重网络轮次，`onSource`/`recordHealth` 等回调**仅当轮发起方生效**，同词后来者共享聚合结果（useFilm 内注释写明该语义）。
- `packages/shared/src/video/utils/search-relevance.ts`（新）：`normalizeTitle` / `parseSeasonSuffix` / `filterRelevantResults` / 精确优先排序。纯函数 + 单测。
  - **口径边界**：与 `title-normalize.ts::normalizeTitle`（intro-skip 链，中文噪声词无边界剥离）和 `tmdb.ts::cleanTmdbKeyword` **不合并**——三者用途不同，AGENTS 已记录这是刻意差异；本批新增文件命名避免撞名混淆。
  - **按 site.type 白名单启用过滤**：仅 CMS 类（t0-t4）过滤；bilibili（相关视频标题常不含关键词）/ emby / alist 搜索本来就精确，**不过滤防误杀**。
- `useFilm.crossSourceSearch` 扩展（**签名兼容**）：新增可选第二参 `opts?: { onSource?, perSourceTimeoutMs?, signal? }`：
  - 内部改逐源 `Promise.race` 死线（默认 10s），每源产出 `{siteId, ok, list, error?, timedOut, ms}`；
  - 不传 opts（mobile/TV 及现有调用方）：返回值改为「所有已完成源的并集」（**行为变化：不再一慢全空**——修 bug 性质的变更，波及三端搜索页与换源候选，需逐一过 gate）；决策项：若用户保守，可给旧调用方保留「全空」语义开关。
  - desktop 传 opts：Search.vue 渐进渲染（各源到一批上一批）+ 状态条「已就绪 X/Y 源 · N 超时」+ 失败源可点重试（`onSource` 携带 outcome）。
- 多页抓取：第一页读 `res.pageCount`（adapter 接口已有该字段，t1/t0/t3 均透传 `pg: page`）→ 后续页并行 `min(pageCount, 3)`；**`pageCount` 缺失/0 视为 1 页**（t3-alist 未就绪时返回 `pageCount: 0`，实测在案）；每源条数上限 20 → 60；**聚合总量设上限（如 300 条）截断并提示**——mobile z-paging 网格一次性渲染 60×N 源会卡。
- 整体 8s 兜底超时保留为最外层保险（逐源死线正常时不再触发）。

### 刻意不抄
- 服务端聚合/NDJSON 协议/短缓存——desktop 渲染层直连无 CORS 问题，渐进回调即可。

### Gate
- 单测：死线中断 / timedOut 标记 / 季数两侧不对称 / AND 过滤 / 宁空勿错 / 排序稳定 / 多页 pageCount 钳位（含 0/缺失）/ flight 回调只归发起方；
- 桌面实测：混入一个慢源看快源先上屏；长尾词多页命中；bilibili 结果不被误过滤；**换源面板候选数不回归**（过滤 off 生效）；
- **三端消费方逐一眼**：mobile 搜索页 + **TV 搜索页**（共用函数行为变化点：部分结果聚合替代一慢全空）+ TV 换源入口（若 TV 已接 useSourceSwitch）。

---

## 批次 C：换源面板——测速排序 + 画质徽标（一级）

### LibreTV 对标依据
- 换源面板：`src/components/switch-source.tsx`——跨源搜同名（完全同名或标题开头，**不兜底取第一条**）→ 并发测速（详情接口耗时）→ 按速度排序（当前源置顶）→ **只对测速成功的候选补探画质**；失败源可单独重测；选中态绑稳定 key 不绑下标（测速重排不指错）；关闭面板 abort 全部在途；
- 画质探测一级：`src/lib/quality-probe.ts:54-80`——master `RESOLUTION` 按**短边**取值（采集站常宽高写反）；只给 BANDWIDTH 时按码率分层反推高度表（`quality.ts:245-259`）；缓存键 `sourceKey:vodId`（同一源不同剧画质不同）、成功 30 天/失败 2 分钟双 TTL、「测不出」也是要缓存的结论、实测（play）> 探测（probe）、实测间取 max（ABR 起播先低后高）；
- 徽标四态：`quality-badge.tsx`——loading / 数值（≥1080 强调色）/ 未知（灰 chip 不可点）/ 未测到（琥珀 + 原因短标签，**渲染为可点击的重试按钮**）；文案避免否定结论（「本次没测到，点击可重试」）。

### zplayer 现状
`useSourceSwitch.searchAlternatives` 按片名匹配分排序，无速度/画质维度；Player.vue 换源区块（:1205-1290）直接消费候选。desktop 播放实测 `videoHeight` 现成可得（DPlayer video 事件）。

### 施工清单
- `useSourceSwitch` 增 `measureCandidates(candidates, {concurrency=4, signal})`：并发 `getVideoDetail` 计时 → `{ok, ms, episodes, error}`；排序：当前源置顶 → ok 按 ms 升序 → 失败有集数垫底（仍可切，提示「测速未通过，仍可尝试」）。
- `packages/shared/src/video/quality.ts`（新）：`parseBestHeight(masterText)`（短边）/ `inferHeightFromBitrate` 表 / `qualityTier(height)` / 结果合并（play>probe、play 取 max、已有明确档位不被「测不出」抹掉）/ 双 TTL 存储（Pinia 持久化或并入既有 store，键 `siteId:vodId`）。**探测拉 m3u8 头 64KB 用渲染层原生 fetch**（`Range: bytes=0-N` 或 body reader 读够即 `reader.cancel()`，与 hls.js loader 同一连接形态；**不经 shared HttpClient 整包抽象**——请求/响应语义拿不到分片前缀）；防盗链源 403 如实标「未测到」，是否要走 `ipc-fetch-service` 注 UA/Referer 留实测后评估。**画质缓存不进 SYNC_DOMAINS**（设备无关流信息，进 sync 只膨胀快照）。
- 播放实测回写：Player 经 composable 挂 loadedmetadata/resize → `video.videoHeight` → store（`from:'play'`）。
- UI：换源面板抽 `components/player/SourceSwitchPanel.vue` + `composables/useSourceSwitchPanel.ts`（AGENTS：勿回填 Player.vue）；候选行 = 源名 / 画质徽标 / `compactRemarks`（A3）/ 测速 ms；关闭 abort。
- **SPS 分片下沉解析（二级）列后置**：H.264 SPS/MP4 VisualSampleEntry 自研解析工作量大（LibreTV `codec-parse.ts` 400+ 行），先用 master RESOLUTION + 码率推断 + 播放实测覆盖大头，单码率源如实显示「未知」。

### Gate
- 纯函数单测：排序 / 短边 / 码率表 / 合并优先级 / TTL；
- 桌面实测：多源同片打开面板看排序与徽标；播放一集后徽标被实测修正。

---

## 批次 D：播放错误自动恢复链（含失败自动换源）

### LibreTV 对标依据（全仓库最值得移植的模块）
- `src/lib/playback-recovery.ts`（含完整单测）——**只做决策不碰 hls 实例**：
  - 网络错误：指数退避重试（800ms 起 ×2、上限 8s、最多 3 次）；
  - mediaError：第 1 次 `recoverMediaError`、第 2 次追加 `swapAudioCodec`（hls.js 官方推荐链），最多 2 次；
  - 硬失败直换源：`manifestParsingError / manifestIncompatibleCodecsError / levelEmptyError`（重试无意义；**manifestLoadError/TimeOut 不在内**——网络抖动值得退避）；
  - 健康清零：`FRAG_LOADED` 即清零，但动作后 3s 静默窗内的成功不算（防重试成功瞬间噪声）；
- 「黑屏有声」假死检测：`player-shell.tsx:108-111,421-428`——以 **`FRAG_BUFFERED`**（分片真正进 MSE buffer）为恢复/清遮罩信号，`video:playing` 不算数；
- 提示三级：hint 浮层（过程性：退避第 N 次/代理回退/续播提示，2.5s 自消）vs 终态遮罩（起播失败）vs 播放中致命失败**引导换源面板**而非刷新；`describeHlsError` 人话文案表。

### zplayer 现状
`createDPlayerLoader.ts` **已有错误上报注入点** `opts.onFatalError?.(message)`——hls ERROR hook（fatal + 过期会话守卫 `!data.fatal || destroyed || hlsInstance !== instance`）与非 HLS 环境（不支持 HLS/格式不识别）都走它，但**只传一个人话字符串**，不带 type/details、拿不到 hls 实例；Player.vue 有 `retryPlayback`（续播位置兜底）与手动换源链（searchAlternatives → loadSwitchTarget → initPlayer，含观影室跟随禁换、playerEpisodeIndex 守卫、作废旧 in-flight 解析），DLNA 投屏态 `castActiveControl`（Player.vue:294）已存在。**缺**：自动退避重试、媒体恢复链、恢复超限自动换源、黑屏有声守卫。

### 施工清单
- `packages/shared/src/video/playback-recovery.ts`（新，纯逻辑）：移植决策器（policy 默认值 / `RecoveryDecision` 四动作 / 硬失败表 / 静默窗 / dispose 定时器管理）+ 单测（静默窗、硬失败直换、计数超限、dispose）。
- `createDPlayerLoader.ts`：**扩展现有 `onFatalError` 注入而非新建**——增可选 `opts.onHlsError(detail, actions)`（`detail` 含 `{ type, details, message }`；`actions` 由 loader 封装 `{ startLoad(delayMs), recoverMedia(swapAudio) }`，**hls 实例不外泄**，动作内部沿用同一过期会话守卫）；`onFatalError` 原签名保留（非 hls 路径与非注入方兼容）；增 `Hls.Events.FRAG_BUFFERED` → `opts.onHealthy?.()`；暴露 `mediaHealthy` 守卫信号（`playing` 事件仅在 healthy 时才允许端上清错误遮罩）。
- `apps/desktop/src/composables/usePlaybackRecovery.ts`（新，页面编排）：决策执行——retry → 经 loader 暴露的 `actions.startLoad(delayMs)` 延时重载（**不重建实例**）；recover-media → `actions.recoverMedia(swapAudio)`；switch-source → **自动一次**：`searchAlternatives` → 取第一个非当前候选（有批次 C 时按测速 ok 优先，无则按匹配分）→ `loadSwitchTarget` → 走既有切换链（**观影室跟随态、DLNA 投屏态 `castActiveControl` 非空**均跳过自动换源只 toast——投屏中换的是本地播放器，电视不跟随；无候选回错误遮罩终态）；全部过程走 hint 文案（`describeHlsError` 移植），终态仍用现有错误遮罩。
- TV：app-core loader 层生效；Player/TV 端只接 retry/recover-media（TV 无 useSourceSwitch 接线，switch-source 退化为提示）——符合 AGENTS「TV 后续接入复用同一套」。

### 校核项（m3u8-strip 红线内，只核对不改算法）
LibreTV 两条实测教训对照 zplayer 现状：①「删除广告段但保留段内 `EXT-X-KEY`/`EXT-X-MAP`」（正片复用解密配置时误删会无法解密）——核对 `stripM3u8Ads` 是否只删 EXTINF+URL 行（预期已满足，确认即可）；②「删 DISCONTINUITY 标记会让 hls.js 按连续时间轴处理 → 丢帧音画错位」——zplayer 从不删 DISC，无此问题。

### Gate
- 决策器单测全绿；
- 桌面实测四场景：断网 30s 恢复（退避重试成功清零）/ 坏 m3u8（硬失败→自动换源或遮罩）/ 403 分片（重试 3 次后换源）/ 故意喂解码错误源（recover→swap→换源）；
- TV 播放不回归；观影室跟随态不自动换源；
- 用 desktop-gui-smoke 配方（hash 直进播放页 + mock 源）可做半自动冒烟；IAB 注意后台面板 rAF 冻结假阴性。

---

## 批次 E：视频源健康阶梯自动停用接进搜索链（2026-10-27 已落地）

### LibreTV 对标依据
`src/lib/store.ts:140-176,654-713`——**搜索时自动记录**各源成败（手动探活与搜索共用同一份记录、同一套规则）；连续失败 ≥2 触发自动停用，时长按「第几次被停用」阶梯加重 **30min → 24h → 长期（仅手动恢复）**；**每成功一次降一级而非清零**（偶发抽风的源自己降回来，从未成功的死源才升顶）；停用期到期 failStreak 从 1 重计（「停用+恢复」打断连续性）；>7 天未参与搜索的记录连惩罚一并作废；**不改用户勾选**（参与搜索与否由 `isSourceDisabled` 过滤，勾选意图保留）；到期自动恢复是懒实现（无定时器）。

### zplayer 现状
`core/source-health.ts` 三工厂（C13 收编）+ stale 1h/过期 24h + 桌面/TV/mobile 手动探测；**搜索链路不消费健康度**（useFilm/Search.vue grep 零命中）；自动停用阶梯不存在（novel 的 source-gate 有会话熔断 10 分钟，但那是 novel 域私有策略）。

### 施工清单
- `core/source-health.ts` 增纯函数：`applySearchOutcome(record, ok, now)`（threshold=2 / ladder `[30m,24h]` / 第 3 次 permanent / 成功降一级 / 到期重计 / 7 天作废）+ `isSourceDisabled(record, now)` + 单测（阶梯升/降/打断/作废全路径）。
- video 接线（**desktop 侧注入，不在 shared 默认路径**）：`crossSourceSearch` 增 `opts.recordHealth?: (outcomes) => void`，由 desktop Search.vue / 换源链传入回调落 store——**shared `useFilm` 默认零记录**，mobile/TV 搜索行为完全不变（否则自动停用会经共用函数静默泄漏到三端）；desktop 搜索前 `isSourceDisabled` 过滤启用站（**不动 `site.enabled`**）；结果状态条透出「N 源已自动停用」。健康/停用记录**不进 sync**（沿 C13 惯例，设备本地）。
- 数据形状：搜索健康与能力探测**同 store 不同字段**（阶梯字段可缺省），老记录缺字段=未记录，工厂数据形状向后兼容（mobile/desktop/TV 三份 health store id 不动）。
- UI：Sources.vue（及源诊断面板）徽章「已自动停用（30 分钟/24 小时/长期）」+ 一键恢复（清记录）；新停用事件分级 toast。**开工前先核对 Kazumi 源诊断面板二轮样式（memory：暂存待落库）是否已进 main**——同文件撞车要在开工时合并基准上做。
- **红线**：store id 不变；三工厂 API 向后兼容（阶梯仅 video 域 opt-in，live/novel/comic 域不受影响）；novel source-gate 契约零接触（gate 集成测试 9 例照跑当回归面）；手动探测结果与搜索 outcome 落同一记录（防「两套数据源两套结论」）。

### Gate
- 状态机单测 + 存量 source-health 测试全绿（三域）；
- 桌面实测：手动断一个源 → 搜索两次 → 出现停用徽章且搜索跳过 → 手动恢复 → 成功一次看降级。

---

## 批次 F：直播——频道级探活升级 + 频道收藏 / 导出 M3U（2026-10-27 已落地）

### LibreTV 对标依据
- 分片级探活：`src/app/api/live/probe/route.ts`——三级（入口 → master 穿透第一个 variant → media → **最后一个**分片直播滑动窗口取末位防过期 404）；分片 `Range: bytes=0-1`、**manifest 不带 Range**（严格 Range 截断会把 m3u8 回成 2 字节造成误判）；`^#EXTM3U` 剥 BOM 前缀校验；content-type 拒 HTML/JSON 错误页；**错误占位资源识别**（token 失效 302 到 `error_*.mp4` 等 200 合法媒体，按最终 URL 路径特征正则判死，仅发生重定向时判定防误伤）；**吞吐采样**（Range 128KB/2.5s 估 kbps，识别「可达但 <1Mbps 永远缓冲不起来」的绿点播不了主因）；CODECS `hvc1/hev1` → H.265 徽章；预算 10s/5s/4s + timedOut 标记；
- 结果缓存成功 30min/失败 2min、NDJSON 流式、per-host 并发闸门（`host-gate.ts`——同 host 并发 3，**排队等待不占超时预算**）；
- 换台交互：`live/page.tsx:120-195`——Backspace 切回上一频道（单槽记忆）、切台 OSD 2.5s、最近观看（上限 20 按 url 去重）；
- 导出 M3U：`api/live/playlist` `format=m3u`——tvg-* 属性重建、`"` 转义，供 PotPlayer/VLC。

### zplayer 现状
`useLiveHealth.ts` 是**源级**探活（list + 抽测代表线路：m3u8 校验 manifest 内容、其他只测可达性）；Live.vue 有频道测速但无分片级验证/吞吐/占位识别；无频道收藏、无导出 M3U、无上一台；EPG/catchup/源同步 zplayer 领先。

### 施工清单
- `packages/shared/src/live/channel-probe.ts`（新）：分片级探活纯函数（三级判定 + Range 策略 + 占位正则 + 吞吐采样 + h265 CODECS 提取），并发用 core/concurrency（Kazumi E 批原语）加 host 维度计数；结果 TTL 成功 30min/失败 2min 持久化（沿用 C13 health store 形态或独立轻量 store，**store id 契约不碰**）；Live 页频道行绿/黄/灰点 + 「限速」标注 + 批量测活进度/取消。
- 频道收藏：live store 增 `favoriteChannelIds`（按 url）；Live 页「全部/收藏/最近」三视图 + Backspace 上一台 + 切台 OSD。**决策项**：收藏进 `SYNC_DOMAINS`（集合域描述符一条）——建议进（换设备不丢收藏）。
- 导出 M3U：`serializeM3u(channels)` 纯函数 + 单测；Live 页按钮走渲染层 Blob 下载（Electron 无 handler 拦截时 `a[download]` 落默认流程=原生保存对话框；main.js:1272-1295 的 `will-download` handler 按 URL 精确匹配特定 IPC 下载且用后即摘，不冲突）。

### Gate
- 探活/序列化单测（fixture：带占位重定向的样本、gz、h265 CODECS 样本）；
- 桌面实测：真实 IPTV 源跑一轮批量探活（对照已知死频道）、收藏换台、导出文件 VLC 打开可播。

---

## 批次 G（独立立项，可选）：首页内容发现层（2026-10-27 已落地）

### LibreTV 对标依据
- 三选一推荐源（douban / bangumi / hot-list），用户选择优先于部署者默认（touched 标记）；`src/lib/douban.ts`——服务端直连 `movie.douban.com/j/search_subjects` + 豆瓣 Referer + Chrome UA、失败降级公共代理、缓存 10min；`douban-weekly.ts`——60s API 影视榜单（豆瓣周榜 + 百度热播），六榜单 id 白名单、脏数据丢弃、主备实例回退、缓存 1h。

### zplayer 现状
首页完全依赖当前源分类；`douban.ts` 只有详情页短评；**60s client 已有**（`packages/shared/src/news/client.ts`，契约实测落档，但只接了 news/hotlist 渠道）；Bangumi 日历已有（TopBarCalendar）；豆瓣封面防盗链机制已有（pic-host-fix + proxyResourceUrl + host-policy）。

### 施工清单
- 60s client 增影视榜单端点（**先 curl 实测落 fixtures**，AGENTS 契约纪律）；脏数据丢弃 + 主备实例回退 + 缓存 1h。
- 豆瓣分类浏览 client（`j/search_subjects`）；**host-policy.js 加 douban/doubanio 行**（Referer `https://movie.douban.com/` + Chrome UA，d.ts 同步）。**风险注记**：该端点非官方，存在频控/改版风险——desktop 单用户直连的封禁压力远低于 LibreTV 共享服务端（它才需要公共代理兜底），客户端缓存 10min + 失败静默隐藏区块即可，不做重试风暴。
- Home.vue 增「发现」区块（推荐源设置三选一；`components/settings/DiscoverSettings.vue` 新面板按 Settings 模式）；点击条目 → 跨源搜索页（复用批次 B 的聚合 + 相关性）。**与 Kazumi H 批 onboarding 空态的协同**：发现层不依赖任何源即可展示——「还没配源」的空态页直接把发现区块当首屏内容（点条目引导去配源），比现在的「导入 TVBox/聚合插件」两个按钮更有内容感；施工时与空态引导一起排。
- TV 焦点适配（v-tv-focus；desktop/TV 共享 app-core 视图）。
- **安全注记**：desktop 渲染层直连；若未来改经主进程/share-server 代理，出网必须过既有 host gate（DNS 复查 + 重定向落点复查，Mimosa 约束同源）。

### Gate
- client 单测（fixtures）+ 桌面实测（封面防盗链、榜单刷新）+ TV 焦点走查。

---

## 后置（记录不立项）

- **边看边缓存**（LibreTV `video-prefetcher.ts` 前向预取：循环体不读播放状态故暂停/切后台继续缓存；暂停=黄金窗口 horizon=0 铺满；卡顿 setThrottled 让带宽；缓存命中合成 hls.js loading stats 的 `costMs` 防 ABR 误判拉高码率；quota→两轮 LRU→重试一次；BYTERANGE 明确不可缓存）：牵动 ad-strip-loader 读缓存与 C11 缓存机的边界（zplayer 现状=下载型缓存、播放链不读），桌面带宽好收益中；做前先与 C11 定稿对齐。
- **换集不重建播放器实例**（LibreTV：换集只 `hls.destroy()`+`loadSource`，保网页全屏上下文；整实例重建触发黑屏有声竞态）：zplayer 换集走 `initPlayer`→`playerLoader.destroy()` 重建（重试链刻意设计）。**先核实** zplayer 换集是否真的丢全屏/闪黑，不丢则不做；要做属重构级，单独评估 DPlayer `switchVideo` 路径。
- **下载失败分类学**（LibreTV `m3u8-downloader.ts`：5xx/408/429 可重试、其余 4xx=源站确定性缺失立即失败并提示「建议更换来源」；无显式 IV 时 IV=media sequence 大端 128 位——恒零向量会导致首片对后续全错）：zplayer `cache-downloader.js` 现为泛化 `HTTP ${status}`；AES 现状=拒绝缓存（既有后置记录）。随下次下载相关批次搭车。
- **撤销式删除分级**（轻操作=toast+撤销 6s；清空才确认弹窗并显示 N 条；删除源撤销需「key 已被重新占用即放弃」一致性检查）：Favorites.vue 已有单删；属 UI 批，做时过 design-taste 审。
- **跨源同名聚合卡片**（normalizeTitle+年份分桶、展开按画质降序、并列最高只强调第一行、集数一致提到表头）：依赖 B2+C2 落地后评估。
- **分享 H5 watch 页长按 3 倍速**（500ms 触发、松开恢复；防呆三件套：第二指忽略/控件区长按排除/长按中禁 contextmenu+touchmove）：mobile 原生播放器 iframe 不动，仅 H5 分享页。
- **画质探测二级（SPS 下沉）**：H.264 SPS / TS PAT-PMT / MP4 VisualSampleEntry 自研解析（LibreTV `codec-parse.ts` 400+ 行，「宁可未知不要错误」哲学），批次 C 一级不够时再立项。
- **不做**：公网粘贴板发布源列表（隐私姿态冲突，config-transfer + LAN 分享已覆盖）；成人源 isAdult 过滤（无内置源，按需再议）；部署级密码/PWA/Docker（形态不适用）。

## 每批管道约定

1. `pnpm lint` / `pnpm type-check` / `pnpm test`（根管道；mobile 存量类型债务以 `typecheck-baseline.txt` 为界不看新增）；
2. 本计划不触碰 `m3u8-strip`；若任何批次波及 m3u8 文本处理，`node apps/mobile/scripts/verify-ploader-parity.mjs` 必跑；
3. 独立审核：每批完成后换角度审一轮（语义 diff / 变异验证 / 未注册探针按批次性质选），审出问题修复后回归；
4. 真机 gate 清单在批次开工时先列给用户，改完一次验完；
5. 涉及批次 B/D/E 的三端共用面（crossSourceSearch / shared 纯函数 / app-core loader），mobile/TV 侧验证=「搜索出结果、播放正常」一眼级，不动两端渲染代码；
6. **AGENTS.md 同步义务**：每批落地新模块/store/约定时同步 AGENTS.md 词条与 GLOSSARY（仓库唯一事实源文档，漏更会在下一批排查时误导）；
7. **UI 面过 design-taste 审**：C 换源面板、F 频道列表徽章/筛选、G 发现区块属新 UI 面，按用户惯例带设计理念过审（desktop 用 `--accent` 系变量，不是 mobile 的 `--zy-*`）。
