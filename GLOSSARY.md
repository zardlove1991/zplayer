# GLOSSARY

zplayer 领域词汇表。架构讨论、提交信息、报告用这里的词，不要另造同义词。新概念落地时在此登记。

## 小说 / 换源链

- **换源（source switch）**：同一本书在多个书源间切换阅读；候选来自跨源搜索合并。
- **书籍交接（book handoff）**：列表页（搜索/榜单/分类/作者）跳详情前，把整本书对象（元数据 + 跨源候选 sources）交给详情页的机制。唯一实现 `packages/shared/src/novel/composables/book-handoff.ts`，键 = novelMergeKey；peek 非破坏、take 读后即清。2026-10-02 收编前的三通道（useNovel 单槽全局变量 / 移动端 `__novel_rank_entry__` storage / URL query）已删——新交接入口一律走这里，不要再开通道。
- **novelMergeKey**：书名+作者的归一化合并键（`novel/adapters/match.ts`），聚合搜索分组、书籍交接、pickBestMatch 共用同一算法。
- **候选引擎**：为换源拉「这本书还有哪些源有」的两个执行形态——**引擎 A** `resolveBookSources`（逐源双查 + 并发限流 + 7 天解析缓存，服务榜单/分类渐进批量解析）与**引擎 B** `aggregatedSearch`（全源并行 + 合并 + 会话 memo，服务详情/搜索/hover 预热）。执行形态允许两个并存，**策略只许一个**。
- **源可用性 gate（novel-source-gate）**：超时（8s）/ 会话熔断（请求层失败一次跳 10 分钟）/ 健康门控（源管理检测结果 fail 1h 内跳过）的唯一实现（`novel/utils/novel-source-gate.ts`）。引擎 A/B 都过同一 gate；**任何打书源请求的新路径禁止绕过 gate 直连 adapter**。
- **负缓存策略**：resolve 解析结果「全部失败不落盘、瘦结果不冻结」（errorCount===0 才落缓存）的写入条件，`resolve-negative-cache.test.ts` 锁定，属硬资产不许弱化。
- **分声**：听书多角色换声（旁白/对话按性别/年龄分音色），`novel/tts/speaker-split.ts` 纯函数（deep module 标杆）。

## 桌面

- **host 策略表（host-policy）**：「哪个 host 要特殊对待」的唯一事实源 `apps/desktop/electron/host-policy.js`——逐 host 一行（pattern × needsIpc × needsProxy × ua × referer × reason）。渲染层 IPC 分流（`api/http.ts`）、主进程可选代理探测、缓存下载器头注入（`cache-downloader.js`）都消费它；类型在相邻 `host-policy.d.ts`（tsconfig 未开 allowJs），加字段需同步维护。
- **ipc-fetch-service**：`zplayer:fetch` / `fetch-stream:start/abort` 的主进程服务（`electron/ipc-fetch-service.js`），main.js 只留薄注册。
- **缓存协议服务（cache-protocol-service）**：zplayer-cache:// 协议 + 16 个 `zplayer-cache:*` IPC（文件 IO/下载/磁盘/目录导出/mp4 remux）的唯一实现 `electron/cache-protocol-service.js`（2026-10-25 N6 拆自 main.js，main.js -299 行只留三处薄注册：模块顶层 scheme 特权 / ready 里 protocol.handle / 加载段 IPC）。纯逻辑在 `electron/cache-fs.js`（createCachePathResolver 目录穿越守卫 / scanCacheMetas 顶层黑名单 / exportCacheScope staging 导出 / parseRangeHeader，单测直锁）。**已知环境边界（裸 Electron 对照实证，非本仓代码问题）**：Electron 40 下 file:// 页面的 fetch/XHR（CORS 模式）跨源打自定义 scheme 在渲染层即被丢弃、handler 不命中；`<video>`/`<script>`/iframe（no-cors 子资源）与自源 fetch 正常。
- **服务模块惯例**：主进程可测能力抽成 `electron/<name>-service.js` + 薄注册（先例：pan-service / drpy-gateway / update-service / shortcuts-service / torrent-service / tts-service / ipc-fetch-service / cache-protocol-service）。
- **本地服务骨架套件（local-service-kit）**：六个本地 HTTP/子进程服务共用骨架的唯一实现 `electron/local-service-kit.js`（2026-10-25 N5 收编）——端口窗口账本 `LOCAL_SERVICE_PORTS`（pan 28888-28909 / drpy 28910-28929 / localMedia 29010-29029 / webdav 29030-29049 / share 29050-29069 / extBridge 29070-29089 / driveMedia 29090-29109，**新增本地服务来这里领段**，integrity 测试锁不重叠）、`isPortFree` 探测、`bindFirstFree`（试绑即保留，preferred 优先——drpy 持久化端口语义）、`createPendingEnsure`（并发去重）、`createSerialGate`（串行门——参数可能不同的生命周期操作用它，tvbox start 防双绑泄漏）、`closeServer`（close 三态）。**收形状不收时序**：孤儿收养/健康轮询/exit 归属校验/按端口补刀仍归各服务。extension-bridge 在途未采用（账本先占位）。
- **Settings section 模块**：`components/settings/<名字>Settings.vue`，own 自己的 store；Settings.vue 只剩 SettingsNav + activeSection 分发（169 行）。新增设置面板照此模式，不往 Settings.vue 回填。
- **capture 簇**：桌面播放页截图/GIF/录屏/微信分享面板/海报分享 + DPlayer 工具栏按钮注入（clone 截图按钮换监听，cache 先 poster 后）的唯一编排 `composables/usePlayerCapture.ts`；「utils 五叶子（gif-encode/gif-recorder/video-recorder/share-poster/gif-encode.worker）零改动」是 2026-10-03 出壳重构的**验收基准**（非永久禁令）——gif-recorder 自 2026-10-12 起承载抓帧期画面处理（现为去水印逐帧补丁，见「一键去水印」词条），video-recorder 同日被录屏掉帧修复（501ef8f5e）动过；gif-encode/share-poster/gif-encode.worker 自出壳零改动。禁令：新 capture 能力进 usePlayerCapture，勿回填 Player.vue；gif-encode.ts 的 import 尾缀 `?worker&inline` 是 file:// 打包生存条件（运行时 Blob URL 优先、data: URL 兜底），禁改写为 `new Worker(new URL(..., import.meta.url))` 形态（dev http 正常、打包 file:// 才炸）。2026-10-03 落地（候选 7）。
- **一键去水印（watermark removal）**：框选烧录水印（台标/二维码/横幅/字幕组文字）区域，按处理方式（`watermarkPatchMode`，player store 全局偏好、进 sync）遮盖/擦除——**inpaint（默认）**：调和场边界插值（`inpaintFill`：内区 Gauss-Seidel 收敛到四邻平均、边界 Dirichlet 连续，降采样求解 + 双线性回填 + 边界环亮度匹配噪点 + warm-start 逐帧；v1 delogo 一次性加权插值在结构化背景拉竖条纹，2026-11-03 升级），文字被抠掉而非糊住；**blur**：`backdrop-filter` 高斯模糊，复杂背景兜底。截图/GIF 走 `applyWatermarkPatch` 消费同一份归一化区域 + 同一 mode（gif-recorder 逐帧补丁唯一入口）。几何纯函数 `apps/desktop/src/utils/watermark-geometry.ts`（区域归一化到 contain 后实际画面，含黑边换算）；编排 `composables/usePlayerWatermark.ts`（覆盖层必须在 DPlayer 树内 video 之后——全屏目标是 DPlayer container；框选层 z-index:2）；区域按站点记忆 `watermarkRegionsBySite`（shared player store，进 sync player 域）。2026-11-01 落地（v2 擦除 2026-11-02、调和场升级 2026-11-03），替代已删除的顶部裁剪（usePlayerCrop）。
- **时间轴管线**：桌面播放页 timeupdate 七段顺序敏感链（AB 回跳 → 字幕 tick → 快跳隐藏 → 片尾提示 → resume-wait → autoSkipOutro → OP 自动跳 → 5s 节流落盘）+ AB 循环/OP·片尾两级降级计划，唯一实现 `composables/usePlaybackTimeline.ts`（resolveStartAt 纯函数锁起播点，含片尾 2s 内不续播口径——续播点 ≥ duration-2 从 0 起播，防一进页触发 ended 连环跳集，2026-10-23 批次 A5 补）。禁令：七段顺序与 early-return 即契约勿重排；outroStartTime 保持普通 let（热路径非响应式）、lastSaveTime 不随换集复位、skipSession 经 deps.session() 注入快照，三处现状语义勿「修」。2026-10-03 落地（候选 7）。

## 听书 / TTS

- **EdgeTransport**：Edge TTS 传输哑管道 interface（`novel/tts/edge-transport.ts`），三实现：Bridge（桌面 IPC 帧桥）/ UniSocket（APP）/ BrowserWs（浏览器，H5 dev 分流同实现）。协议状态机唯一实现在 `edge-session.ts`（EdgeSynthesisSession）；主进程 tts-service.js 只做 TLS + 伪造头握手 + WS 帧编解码 + 帧透传。2026-10-02 落地。
- **TTS 编排 reducer**：`novel/tts/../composables/novel-tts-reducer.ts` 纯状态机（reduce(state, event) → { state, commands }），useNovelTts.ts 是薄绑定；翻章续播策略「失败不续播」经 goNextChapter 注入归一。2026-10-02 落地。

## 音乐 / 播放链

- **跨源兜底（tryCrossSource）**：原源取不到播放地址（VIP/版权）时按 FALLBACK_PRIORITY 到其他源搜同名歌接力的唯一实现 `packages/shared/src/music/cross-source.ts`（并发搜索 + 优先级顺序选中，B 站宽松匹配）。三端播放链 + 桌面下载链/分享解析共用；调用方负责 toast 与歌词跟随实际出流的歌。2026-10-07 落地（C9，desktop/TV 竞速漂移版删除）。
- **歌曲身份键（isSameSong）**：id+source 双字段相等的唯一比较口径（`music/match.ts`），队列定位/当前曲高亮/去重一律经它；持久化字符串键（下载记录 `${source}:${id}`）是存储格式，不在此收编范围。2026-10-07 落地（C9）。
- **队列算术（pickNext）**：播放模式→下一首的纯计算，唯一实现在 shared `music/stores/music.ts`（repeat-one 仅 auto 重复当前曲、shuffle 过滤当前曲、顺序到边界返回 null 不环绕）；播放副作用（playSong/loadAndPlay）在端侧 composable。desktop/TV 的平行漂移版已删（C9 修随机重摇当前曲、repeat-one 手动切歌原地踏步两 bug）。

## 视频 / CMS 展示口径

- **备注三态归一（formatRemarks）**：CMS `vod_remarks`（「全34集 / 34集全 / 第34集已完结」说的是同一件事）归一为 `全N集 / 更新至N集 / 已完结` 三态的唯一实现 `packages/shared/src/video/utils/remarks.ts`（幂等；「剧终」不单认「终」防「终极版」误判；非集数备注原样返回）。`compactRemarks` 供换源候选行压宽度、`inferGroupRemarks` 供跨源聚合组内推断（总集数 > 完结 > 进度）。2026-10-23 落地（LibreTV 批次 A3）。
- **线路智能默认（pickPreferredFlagIndex）**：默认选线路优先含 `.m3u8` 直链的那条（采集源第一条常是 `share/<hex>` 网页中转页，少一跳解析少一类失败面），均无回退 0，唯一实现 `packages/shared/src/video/utils/pick-flag.ts`。判定面留在上游原始 URL（代理包装后 sign 参数会毁尾字符）。消费方：app-core Detail + useSourceSwitch（历史/?flag= 显式线路仍优先）。2026-10-23 落地（批次 A2）。
- **搜索相关性口径（search-relevance）**：跨源搜索「宁空勿错」过滤的唯一实现 `packages/shared/src/video/utils/search-relevance.ts`——`normalizeSearchTitle`（去空白/标点/符号+小写，与 intro-skip 的 title-normalize、TMDB 的 cleanTmdbKeyword 刻意不合并）、`parseSeasonSuffix` 两侧不对称（查询侧「庆余年2」无空格也认季、标题侧必须有空格防「电影2」误判）、数字完整命中（防第 2 季配 12）、多词 AND、`sortSearchResults` 精确优先排序（名称→源名，稳定）。**换源链禁用**（useSourceSwitch 传 `relevance: 'off'`，宁滥勿缺靠打分器）。2026-10-23 落地（批次 B）。
- **crossSourceSearch flight 语义**：同关键词并发只打一轮网络（`useFilm.ts` 的 `inflightRounds`，手写不用 createSingleFlight；flight key = `kw::relevance`，同词不同口径不打同一轮）。三条约定：**回调只归发起方**（onSource/onSummary 跟随者收不到）；**signal 不进网络轮次**（发起方 abort 拿已完成并集返回，轮次跑完供跟随者，跟随者自带更宽兜底）；**轮次参数跟发起方走**（perSourceTimeoutMs，跟随者的不生效）。2026-10-23 落地（批次 B）。
- **跨源搜索会话（cross-search session）**：搜索页「发起方一侧」编排的唯一实现 `video/composables/use-cross-search-session.ts`（2026-10-25 N1 收编）——换词代际（AbortController 兼 token，onSource 闭包/await 续体/finally 三处校验，**session 自守卫不依赖引擎 signal 门控**）、渐进 merge+重排、失败源重试（R1 成果保护 + R2 换词丢弃）、截断标记、chips 启用源快照。三端搜索页只留渲染 + 视图关注点（searched 标记、B2 单源列表遮蔽清理、单/聚 loading 合流）；mobile/TV 随会话获得渐进上屏。engine 注入缝（`deps.engine`，生产默认 useFilm）供单测换桩。引擎 flight 三条约定不动——session 永远以发起方身份调引擎。
- **画质档位（quality）**：跨源换源面板「哪个源更清楚」的唯一口径 `packages/shared/src/video/quality.ts`——高度一律按**短边**（采集站常宽高写反）；档位标签 15% 容差（1040/960 算 1080P）；来源分**探测**（probe，拉 master m3u8 解析 STREAM-INF）与**实测**（play，播放器 videoHeight），合并规则 play>probe、play 间取 max（防 ABR 起播低档低估）、明确档位不被「测不出/失败」抹掉；双 TTL（成功与「未知」30 天 / 失败 2 分钟——「测不出」也是要缓存的结论）；缓存键 `siteId:vodId` 不进 sync。探测器在渲染层（desktop `utils/quality-probe.ts`，m3u8 头 64KB 原生 fetch 不经 HttpClient）；徽标四态（数值/探测中/未知灰/未测到琥珀可重试）由 `describeQualityBadge` 纯函数驱动。2026-10-23 落地（批次 C）。
- **播放恢复链（playback-recovery）**：hls 致命错误的自动处置决策器 `packages/shared/src/video/playback-recovery.ts`（只决策不碰 hls 实例）——网络退避（800ms×2 上限 8s ≤3 次）/ 媒体恢复链（recover → +swapAudioCodec ≤2 次）/ 硬失败直换源（manifest 解析/编码不兼容/level 空；manifestLoadError 走退避）/ FRAG_LOADED 清零 + 3s 静默窗。执行编排 `app-core/composables/usePlaybackRecovery.ts`（desktop 自动换源一次；TV 落切线路）；「黑屏有声」判愈只认 **FRAG_BUFFERED**（分片进 MSE buffer），playing 不算。2026-10-23 落地（批次 D）。

## 网盘 / 文件源

- **文件源（drive）**：网盘/SMB/WebDAV 的文件语义层，唯一实现 `packages/shared/src/drive/`。与视频域的「站点 → 影片 → 线路 → 集」刻意分离，是「账号 → 盘 → 目录 → 文件」。见 ADR-0007。
- **DriveProvider**：单个网盘的协议实现，接口为 `list` / `get` / `search` / `resolveStream`；凭据由调用方以 `DriveAccount.credential` 注入，本层不持久化。新增盘 = `providers/<id>.ts` + registry 登记 + `DriveProviderId` 联合类型加一项。
- **直链与必需头（DriveStream）**：`resolveStream` 的返回值是 `{ url, headers }` 整体，不是裸 URL。夸克的 headers 必须含 Cookie / UA / Origin / Referer / `x-urlp`；播放、缓存下载、字幕取回都必须原样携带，禁止只传 URL。
- **凭据边界**：CLI 走 `--cookie` / 环境变量不落盘；桌面走 `safeStorage`；禁止 localStorage 明文（`LocalPlay` 的 `__webdav_media_accounts__` 是反面样板）。Cookie 不得拼进媒体 URL query。
- **网盘媒体代理（drive-media-service）**：桌面端 127.0.0.1 本地代理，把 `DriveStream.headers` 注入到 `<video>` / hls.js 的请求上（浏览器禁止设置 Cookie/Referer）。地址形态 `/drive?token=&acc=&u=<base64url>&s=<HMAC>`：`token` 是会话校验值，`s = HMAC-SHA256(secret, accId + url)` 而 `secret` 只留主进程、**不进 URL**（拿到一条播放地址无法伪造别的 URL）；m3u8 子 URI 会被重写成同格式地址，分片才能继续带 Cookie。Cookie/Authorization 只发给与注册直链同注册域的主机，播放列表或 302 指向第三方域时剥离。token/secret 随服务拉起随机生成，应用退出即失效。
- **网盘账号（桌面持久化）**：`{ id, provider, name, credential }`，由主进程 `drive-account-store` 用 safeStorage 加密写 `userData/drive-accounts.json`；系统密钥链不可用时**拒绝保存**（不降级明文）；文件损坏时读取报错而非当空列表，避免下一次保存把原文件覆盖；渲染层只在运行时拿到原值，凭据不进媒体 URL、不进日志。

## 源健康（C13）

- **源健康内核（source-health）**：四域（video/live/novel/comic）源健康检测骨架的唯一实现 `packages/shared/src/core/source-health.ts` 三工厂——`createSourceHealthStore`（results/isChecking + persist ['results']，**store id 由域传原值**，persist 键零迁移）、`createSourceHealthChecker`（runCheck / checkOne in-flight 短路 / checkAllInBackground CONCURRENCY=2）、`createSourceHealthFormat`（isStale/dotClassFor/formatRelativeTime/summarize/pruneOrphans，1h/24h）。差异全经注入：probe（域能力探测，**契约不向骨架抛错**）、buildRecord（字段名差异）、fillStaleOnly（novel 特有后台只补缺失/超 1h）。**红线**：各域 store id 与记录字段名不许变（persist 兼容 + novel gate 门控契约押在其上）。
- **源健康 probe 契约**：probe 自行捕获全部可预期失败（含「能力都不支持」的总体失败），不向骨架抛错；错误由骨架统一拼「能力名: 」前缀、extraErrors 在前能力错误按 key 序在后，`error = errors.join(' | ')`。worker pool 对 probe 违约有单源兜底（不阻塞队列），但那属 bug 信号不是语义。

## 押后概念（见 docs/backlog.md「架构深挖押后项」「第二轮候选」）

- **播放仲裁（playback arbiter）**：第二轮候选 8 的目标概念——「谁能出声」的注册表 + requestFocus + pauseOthers，收编 9 处两两互斥私约。✅ 2026-10-03 落地（desktop media-session.ts，YIELD_RULES 规则表唯一事实源）。

## 浏览器插件（apps/extension）

- **接管（takeover）**：在宿主站剧集页用插件覆盖层原地替换站内播放器的动作。入口三个：浮条按钮 / popup「接管当前页」/ 覆盖层空态重试；编排唯一入口 `content/overlay.ts::mountTakeoverOverlay`，选优编排在 `background/index.ts::autoSelect`。
- **换源候选（candidates）**：跨源搜索命中并打分（scoreVideoMatch > 0）后的按分数降序列表，每站每片去重；覆盖层侧栏与 popup 共用同一消费口径。
- **逐源死线（per-source deadline）**：聚合搜索/选优的超时语义——每个源独立 race 死线（搜索 5s），超时只丢该源、保留其余源已完成结果；**禁止回退为「全局超时全弃」**（32 真源下会把快源结果清零，爱奇艺真页复现）。
- **渐进式选优（progressive select）**：autoSelect 不等全量搜索——逐源落定立刻打分广播候选，精确命中（满分）立即开试，非精确给 700ms 宽限窗让快源一起到位；尝试与搜索并行、后到结果实时补进候选列表。
- **源桥（extension-bridge）**：桌面端暴露源清单给插件的 localhost 只读通道（`electron/extension-bridge-service.js`，端口窗 29070-29089，推送缓存 + executeJavaScript 按需拉双保险）；插件侧探测/拉取在 `shared/desktop-sync.ts`。契约常量单一事实源 `packages/shared/src/extension-bridge/contracts.ts`。
- **深链接力（deep link relay）**：覆盖层「桌面端」按钮把当前流经 `zplayer://play?url=` 交给桌面端继续播。冷启动 = 主进程暂存 argv URL、渲染层 onMounted 主动拉取（`zplayer:deep-link:take`）；热启动 = second-instance 按主框加载状态直推或转暂存。
- **双层源存储（two-layer sites）**：插件 chrome.storage 的本地层 `zplayer:sites`（编辑唯一写入面）+ 桌面层 `zplayer:desktop-sites`（同步整层替换）；`loadSites()` 合并（id + url|type 双键去重、本地优先）。红线：options 编辑面绝不把合并列表写回本地层。

- **搜索自动停用（source-search-health）**：搜索链路对源「连续失败自动停用」的唯一口径 `core/source-health.ts`——`applySearchOutcome`（连续失败 ≥2 停用；阶梯 30min→24h→长期；成功降一级不清零；到期后失败从 1 重计；>7 天未参与连惩罚作废含长期）+ `isSourceSearchDisabled`（懒判定）+ `describeSourceDisable`。阶梯字段挂 `SiteHealth` 上（同记录不同字段），desktop 侧经 `crossSourceSearch`/`searchAlternatives` 的 `recordHealth`/`siteFilter`（siteFilter 进 flight key）接线，mobile/TV 零感知。2026-10-27 落地（LibreTV 批次 E）。
- **频道级探活（channel-probe）**：直播「这台现在能不能放」的三级分片探活唯一实现 `live/channel-probe.ts`——入口→master 第一 variant→media **最后**分片（滑动窗口末位）；manifest 不带 Range、分片 Range 1B；BOM+#EXTM3U 校验、content-type 拒错误页、重定向占位资源判死、吞吐 128KB/2.5s 估速（<1Mbps=限速）、CODECS 提 H.265；HostGate 同 host 并发 3。传输层注入（desktop 渲染层 fetch；TV/mobile 不注入入口隐藏），结果 TTL 成功 30min/失败 2min（store 'live-channel-probe'，键 Channel.id，不进 sync）。2026-10-27 落地（LibreTV 批次 F）。
- **频道收藏（live-favorite）**：URL 主键 + name/group/iptvSourceId 软回退匹配（URL 轮换源重 sync 后收藏不丢）的收藏 store 'live-favorite'（上限 500，**进 SYNC_DOMAINS**）；最近观看（URL 去重 20 条）设备本地不进 sync。导出 `serializeM3u`（tvg-* 重建 + 引号转义 + 多线路逐条）。2026-10-27 落地（LibreTV 批次 F）。
- **首页发现层（discover）**：不依赖配置源的外部榜单内容层唯一实现 `packages/shared/src/video/discover/`（批次 G）——60s 影视榜（六榜：豆瓣周榜 ×5 + 百度热播剧，主备实例回退，缓存 1h）与豆瓣分类（j/search_subjects 头三件套，缓存 10min，非官方端点失败静默隐藏）。契约 curl 实测落 fixtures；渲染唯一实现 app-core `DiscoverRail.vue`（点条目 → 跨源搜索），偏好 store 'video-discover' 不进 sync。2026-10-27 落地（LibreTV 批次 G）。
