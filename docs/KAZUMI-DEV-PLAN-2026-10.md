# Kazumi 研究落地开发计划（2026-10）

- 依据：`docs/KAZUMI-COMPARATIVE-STUDY-2026-10.md`（第五轮定稿，9 条有效方向）
- 节奏：backlog 队列驱动，**先做简单的**；每批完成 → 独立审核（换角度升级方法，不重复套路）→ 下一批
- 提交：混合工作区按批次清单选择性提交，`git add` 带目录前先核对归属
- 红线：mobile 已调通链路（ploader / 下载）的改动必须真机 gate；`m3u8-strip` 三处一致性是硬约定

## 总览

| 批次 | 方向 | 内容 | 端 | 风险 | Gate |
|---|---|---|---|---|---|
| A | 3 | 断点续传 416 自愈 | shared + 两端 fs-adapter | 低（纯 additive） | 单测 + 桌面实测；mobile 真机清单 |
| B | 10 | 弹幕屏蔽规则 | shared + desktop | 低（additive，不动敏感链路） | 匹配器单测 + 桌面实测 |
| C | 2 | 广告过滤护栏版 | m3u8-strip + 三处同步 | **高**（播放路径 + ploader） | parity 全绿 + 真实 URL 复跑 + 真机四分支 |
| D | 4 | 规则解析 diagnostics | novel/comic 引擎 + UI | 中 | 引擎单测 + 调试面板实测 |
| E | 6 | 并发原语收编 | core/concurrency + 五个消费点 | 低（重构，测试锁定） | 存量测试全绿 + 行为等价 |
| F | 5 | 追番状态机 4 态 | updates store + UI | 中（**牵连 sync**） | v1 兼容读 + 迁移单测；做前重排 |
| 后置 | 7/8/9 | 计费降级 / 规则内核 / 别名匹配 | — | — | 7 等移动端窗口；8 随 D 后；9 推迟 |

---

## 批次 A：断点续传失败路径补齐（方向 3 收窄版，2026-10-10 已落地）

**开工即证伪原计划前提**：桌面主进程 `apps/desktop/electron/cache-downloader.js` 早已有完整
`.part` 断点续传 + Range 头 + 416 收尾 + 200-非-206 防拼接 + 正确的进度 total 口径
（2026-09 审计 3.7/3.8）。原计划的 `startByte` 签名扩展 / 队列层 416 捕获 / content-range
解析**全部不需要**。真实缺口只有一条：**非取消的网络失败会删 `.part`**（音乐签名 URL
轮换的保守防线）→ 视频任务失败重试从零开始。

**实际施工（keepPart opt-in，视频开音乐不开）**：

- `packages/shared/src/video-cache/platform.ts` — `fsIo.downloadBinary` 增第五参 `opts?: { keepPart?: boolean }`
- `packages/shared/src/video-cache/fs-core.ts` — 便捷封装透传
- `packages/shared/src/video-cache/queue.ts` — `DownloadJob.keepPart` → downloadOnce 传 `{ keepPart }`
- `packages/shared/src/video-cache/enqueue.ts` — `EnqueueOptions.keepPart` → job
- `packages/shared/src/video-cache/use-video-cache.ts` — 两处调用点（m3u8 段 / HTML 静态资源）`keepPart: true`
- `apps/desktop/src/utils/video-cache/fs-adapter.ts` — IPC payload 增 `keepPart`
- `apps/desktop/electron/main.js` — `zplayer-cache:download` 解构透传
- `apps/desktop/electron/cache-downloader.js` — `downloadWithFetch` 第六参；失败路径改
  `!aborted && !keepPart` 才删 .part
- `apps/mobile/src/utils/cache-video/fs-adapter.ts` — 签名兼容 opts，忽略（uni.downloadFile
  整下覆盖无追加语义；plus.android 分块追加属高风险原生桥改造，mobile 已调通链路不动）
- `packages/shared/src/video-cache/__tests__/queue.test.ts` — keepPart 透传用例 + 存量
  music 用例断言更新为 `{ keepPart: false }`

**验证**：shared 全量 1497 用例绿（video-cache 71/71）；shared + desktop typecheck 绿；
mobile eslint 0 errors、typecheck 无新增（baseline 之外零涉及）。**待桌面实测**：
弱网/断网中断下载 → 队列自动重试从断点续（主进程日志可见 `Range: bytes=N-`）；
音乐下载失败后重试仍整下（行为不变）。

**真机清单（mobile，本次仅签名兼容无行为变化——可选验一把下载/续下不回归即可）**。

## 批次 B：弹幕屏蔽规则 + 重复弹幕合并（方向 10，2026-10-12 已落地）

**实施实录**（与原计划两处偏差，均有先例依据）：
- 设置字段落在 **playerStore**（`danmakuShieldRules` / `danmakuMergeEnabled` 默认关 /
  `danmakuMergeWindowSeconds` 默认 10s）而非新开 danmaku store——弹幕设置既有先例
  `danmakuApi` 就在 playerStore（「desktop 消费，mobile 不读无副作用」同款注释），
  `persist: true` 自动持久化，避免同域双 store；
- 「即时生效」边界如实收窄：`read()` 在播放页构造时调用一次，规则/开关变更对
  **下一次 read（换集/下次进页）**生效，当前正在播的一集不回溯（DPlayer 无重灌弹幕
  API，实时回溯属深水区不做；设置面板 hint 已注明）。

**动文件**：
- `packages/shared/src/danmaku/shield.ts`（新增）— `DanmakuShieldRule`（text/regex/enabled）
  + `validateShieldPattern`（空规则/非法正则拦截）+ `createShieldMatcher`（预编译缓存、
  无生效规则返回 null 快路径、store 混入非法正则 warn 跳过不炸）+ `applyDanmakuShield`
- `packages/shared/src/danmaku/dedupe.ts`（新增）— Kazumi `mergeDuplicateDanmakus` 移植：
  归一化（全角→半角/去空白标点/叠字折叠到 3/小写）+ 相邻间隔时间窗聚类 +
  「第一条 x N」type=1 置顶；**与 Kazumi 刻意分歧**：纯标点/表情弹幕原样透传不互相合并
  （Kazumi 会把「。。。」和「！！」并进同一空 key 组）
- `packages/shared/src/danmaku/index.ts` — 导出两模块
- `packages/shared/src/video/stores/player.ts` — 三字段（见上）
- `apps/desktop/src/utils/danmaku-backend.ts` — `makeDPlayerBackend` 增可选 `transform`
  参数（不传 = 现行为零变化）
- `apps/desktop/src/views/Player.vue` — `danmakuGovernancePipeline`（**屏蔽 → 合并**顺序：
  被屏蔽内容不计入合并计数；console.log 治理统计可观察）挂到全部三个装配点
  （public / local / embedded）
- `apps/desktop/src/components/settings/PlaybackSettings.vue` — 弹幕区加「合并重复弹幕」
  开关 + 时间窗（1-120s）+ 屏蔽规则列表（增删/文本-正则切换/行内启停/失焦正则校验）
- `__tests__/shield.test.ts`（8 例）+ `__tests__/dedupe.test.ts`（11 例，含管道顺序集成例）

**不做**（与计划一致）：跨端同步（SYNC_DOMAINS 不动）；mobile/TV 不接；不发弹幕。

**验证**：shared 全量 1516 绿（弹幕域 27/27）；shared + desktop typecheck 绿。
**待桌面实测**：配一条屏蔽词 → 下次进播放页弹幕被滤（console 见 `[danmaku] 治理管道`）；
开合并 → 刷屏句显示「原文 x N」置顶；两开关互相独立。

**独立审核记录（2026-10-12，四线升级法）**：
1. 变异验证：叠字折叠 `$1$1$1` 改 `$1` → 测试红（1 failed）→ 还原复绿——测试真实锁死行为；
2. 性能冒烟（node 直跑管道）：5000 条 shield 1.7ms + merge 2.7ms；5000 字叠字单条 0.13ms 且
   与 4 叠字正确合并——无性能面问题；
3. **ReDoS 攻击面（真发现）**：用户自配嵌套量词正则（如 `(a+)+$`）× 他人长串弹幕 →
   `.test()` 指数回溯（实测 a×26+X 单次 622ms，量级每 +2 字符翻 4 倍），read 无超时、
   卡 DPlayer 构造。触发条件双要件（自写坏正则 + 恶意弹幕）、一次性卡顿不崩溃。
   **已做**：validateShieldPattern 长度上限 128 字符（启发式）+ 面板 hint 提示 + 本记录。
   **已知边界（后置）**：嵌套量词检测黑名单不精确不做；Worker+超时防护若真有用户中招再做；
4. 语义面复核全过：persist 深度 watch 嵌套规则持久化 ✓、danmaku 包消费面仅本次三文件
   （export * 无外溢）✓、embedded entries 过管道 ✓、默认全关存量零变化 ✓、
   变异还原后 28/28（含新增长度上限用例）✓。

**回滚**：transform 参数可选、默认关 + 空规则快路径，revert 即净。

## 批次 C：广告过滤护栏版（方向 2，2026-10-12 已落地）

**实施实录**（两条范围决策，均比原计划更保守）：
1. **通用层只覆盖非白名单域**——白名单域（ffzy/feifei/量子）的签名/脊柱/量子/帧率链
   字节不动（`stripM3u8Ads` 白名单路径未改），通用层不对其保下的正片二次判决；
   「play9 样例零回归」由构造保证（parity + 单测双重锁定）。
2. **主导性守卫取严格过半（>50%）而非 ≥50%**——单测抓到恰好 50/50 两组时 `≥` 会放行
   「末组 <30s」删掉一半内容；严格过半 = 真主导才判定（两等块/均匀分段全跳过）。

**动文件**：
- `packages/m3u8-strip/src/index.ts` — `StripOptions.genericGroups`（默认 false）+
  `stripAdGroupsByDiscontinuity`（Kazumi 三阈值 + 主导性守卫，导出供测试/parity）+
  `stripM3u8AdsGeneric`（非白名单域独立路径：分组统计 → strip → 失效 DISC 清理 → 重写）
- `packages/m3u8-strip/src/__tests__/index.test.ts` — +7 用例（默认关零变化/贴片正删/
  **均匀 52-DISC 零误删第一红线**/中插 SSAI 不判定/白名单构造性零回归/50/50 与单组 no-op）
- `scripts/verify-ploader-parity.mjs` — +6 样例（generic: true 走 PLoaderGeneric 变体），
  22/22 绿；**施工中自查修掉一个脚本 bug**：mock 函数体 `new PLoader({})` 写死没跟随
  新增的类参数（首跑 1 fail 的根因，探针证明 IIFE 本身无问题后定位）
- `packages/app-core/src/utils/ad-strip-loader.ts`（desktop/TV 共用）— `readAdStripGenericEnabled()`
  （store → localStorage 兜底，照 readAdStripEnabled 模式）+ `genericGroups` 透传
  （仅 adStripEnabled 开时才进 stripM3u8Ads，总开关优先）
- `packages/shared/src/video/stores/player.ts` — `adStripGenericEnabled`（默认 false，
  desktop 消费同 danmaku 字段模式）
- `apps/desktop/src/components/settings/PlaybackSettings.vue` — 「实验性：通用广告过滤
  （未知源）」开关（总开关开启才显示）+ 语义 hint
- `apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts` — `buildPLoaderString` 第三参
  `genericGroups`（**默认 false 休眠**，两个调用方零改动）+ IIFE 内联副本（零反引号，
  与包实现算法一致；真机 gate 通过前不进 pLoader 默认链，mobile 也无设置入口）

**语义边界（守卫的代价，如实记录）**：中插式 SSAI（内容被广告切成多个可比块、无过半
主导块）不判定——防误删优先；该形态在白名单域由签名/脊柱层管，通用域由残留哨兵留档。

**验证**：m3u8-strip 46/46、parity 22/22（16 存量样例零变化）、shared 1517、
shared/desktop/TV typecheck 绿、mobile 基线 27 错误不含 ploader 且 eslint 干净。
**待桌面实测**：总开关+实验开关双开 → 未知源贴片被滤（console 见 `generic DISC-group
layer removed`）；ffzy play9 播放不变；双关任一关闭行为与当前完全一致。**mobile 真机
四分支清单**（若将来接设置入口再验）。

**独立审核记录（2026-10-13，四线升级法）**：
1. **全文字节比对**（parity 原来只比段数——URI 重写两侧设计不同所致；失效 DISC 清理的
   双端分歧在段数上不可见但对 hls.js 解码有害）：对齐重写函数后比全文 3 形态
   （贴片/三贴片中夹/守卫跳过）全部一致 ✓；
2. **阈值边界探测**：30% 精确边界正确（恰 30% 留、略小删，严格 `<` 生效）；探针自身两处
   设计错误（漏 `!`、未隔离规则——主导 ≥100s 时 30% 规则先于边缘规则兜住）如实记录，
   非实现问题；
3. **变异验证 → 抓到 parity 真盲区**：`SHORT_RATIO` 0.3→0.4 变异后 parity 仍全绿——
   存量样例都离阈值很远，**阈值漂移不会被 parity 抓住**。修复：+2 阈值邻接样例
   （130s 组 vs 420s 主导=30% 邻接；25s 贴片 vs 80s 主导=边缘规则唯一独立作用域，
   主导 ≥100s 时 30% 规则会先兜住故用短 clip），回环验证两个阈值分别变异 → 各自精准
   红 → 还原全绿。parity 现 24/24；
4. **设置链路复核**：readAdStripGenericEnabled 的 localStorage 兜底 key 'player' 与
   persistedstate 默认（store $id）一致，照 2026-08 起在产的 readAdStripEnabled 同款 ✓。

**审核产出**：parity +2 变异灵敏样例（scripts/verify-ploader-parity.mjs）；实现层零改动。

**回滚**：全链默认关（store 字段 false / opts undefined / IIFE 参数 false），任何一层
revert 即净。

## 批次 D：规则解析 diagnostics（方向 4，2026-10-14 已落地）

**实施实录**（UX 按 Miru 日志窗口定稿落地；与原计划一处偏差：独立 danmaku filter store 未开——
弹幕设置落在 playerStore 是批次 B 已定先例，同理诊断事件流是模块级单例非 store）：

**动文件**：
- `packages/shared/src/core/rule-diagnostics.ts`（新增，core index 导出）——环形 300 条事件流
  （net/summary/error 三类）+ engine 侧 session 聚合（未命中按 key 计数 top6，防一次搜索
  上百条目刷穿环形）+ 订阅。内存会话级，不持久化不进 sync
- `packages/shared/src/novel/adapters/sites/rule-based.ts` —— withDiag 包装 7 个公开操作
  （search/detail/content×2/rank/category/catalog-preload）+ `text()` 网络扼点（无 session
  零开销直通）+ extract 三助手未命中计数 + idRegex/pageCountPattern 正则未匹配
- `packages/shared/src/comic/adapters/sites/rule-based.ts` —— 同款 6 操作（search/detail/
  chapters/content/rank/home）+ **新增 `this.text()` 扼点替换 11 处裸 fetchText**（novel
  本就有扼点，comic 是补齐）+ extract 未命中
- `packages/shared/src/novel/utils/novel-source-gate.ts` —— `listGatedSources`（breaker/health
  分因 + 剩余时间）/`clearSourceBreaker`/`clearAllSourceBreakers`；novel index 补 gate 导出
- `packages/shared/src/novel/adapters/factory.ts` —— `ruleKeyFromOrigin` 转导出（面板映射 origin→gate key）
- `apps/desktop/src/components/settings/RuleDebugSettings.vue`（新增）——「源诊断」面板：
  被门控书源列表（breaker 可解除/health 提示去源管理重检）+「重载规则源」（novel/comic
  syncCustomRuleAdapters + 清全部熔断——改规则立即生效本就是 registry 访问时 sync 的既有
  语义，按钮是其显式入口）+ 事件流（kind 过滤/实时订阅/清空）
- `apps/desktop/src/views/Settings.vue` + `SettingsNav.vue` —— `rule-debug` 区段接入（资源组）

**验证**：shared 全量 1527（+10：core 环 5 / gate 可见性 2 / novel 引擎集成 3——含
wrapContainer 全空=反爬页形态与网络失败形态）；shared/desktop/TV typecheck 绿；
mobile 27 基线不变。**施工中两个坑如实记录**：①「重载」编辑曾漏发（计划了没提交，
desktop typecheck 立刻暴露——类型检查抓住自己的漏）;②全量测试在仓库根裸跑 vitest
触发 aggregate-plugin 假失败（已知坑复发，换 shared 目录跑即绿）。
**待桌面实测**：设置→源诊断：门控列表与解除；触发一次小说/漫画搜索看事件流
（NET 逐请求 + summary 未命中计数）。

**回滚**：诊断是纯 additive 观测面（无 session 零开销、不改任何返回值）；面板 revert 即净。

**方向 8（共享规则内核）挂在本批之后**：诊断通道稳定运行一轮后，三处 selector 求值收口时接口一次到位。

## 批次 E：并发原语收编（方向 6，2026-10-14 已落地）

**实施实录**（与原计划一处修正）：池原语**已存在**——`novel/utils/concurrency.ts::parallelWithLimit`
（novel 域路径但通用形态，novel 三处已在用）。故不另起 `core/concurrency/` 目录从零写，
而是**晋升 + 补齐**：实现挪到 `core/concurrency.ts`（唯一事实源），novel 原路径留 re-export
垫片（三个既有 import 方零改动）。

**动文件**：
- `packages/shared/src/core/concurrency.ts`（新）——`parallelWithLimit`（+可选 `shouldContinue`
  拉取门：false 后不再派发新任务、in-flight 自然完成——批量下载 cancel 语义靠它精确保持）+
  `createSingleFlight`（同 key 共享 in-flight Promise，settle 清理，错误共享）+
  `createRateLimiter`（相邻启动间隔 ≥ period，串行排队；**当前无消费方**，预置原语+测试锁
  语义，后续按需接入——如实记录）；core index 导出
- `packages/shared/src/novel/utils/concurrency.ts` —— 改 re-export 垫片
- `video/composables/useFilm.ts` —— 模块级 singleFlight 包 crossSourceSearch：**同关键词
  连点/多组件并发只打一轮**（共享结果数组按引用，消费方只读）；8s race 语义不动
- `torrent-search/composables/useTorrentSearch.ts` —— 裸 `Promise.all` → `parallelWithLimit`
  上限 6（**有意的行为变化**：源 >6 时防突发；结果渐进更新语义不变，如实记录）
- `video/site-probe.ts` —— 手写游标池 → parallelWithLimit 逐项判定：break/排空语义映射为
  「条件不满足记 skipped」（attempts 内容不变、顺序可能不同——只做 UI 展示与聚合无顺序语义）
- `comic/stores/comic-updates.ts` —— 手写池 → parallelWithLimit（COMIC_REFRESH_CONCURRENCY=2
  不变，逐项语义逐字保留）
- `video-cache/use-video-cache.ts` —— 批量下载池 → parallelWithLimit + `shouldContinue:
  !ctrl.cancelled`（取消后不再派发新集、in-flight 自然完成 = 原 while 语义）；**结果序从完成序
  变输入位序**——已核两端消费方（CacheAllButton / mobile detail）只做 `filter(r=>r.ok).length`
  计数，无顺序依赖
- `core/__tests__/concurrency.test.ts` —— +7 用例（singleFlight 去重/错误共享/再起飞、
  rateLimiter 间隔/失败不堵队列、shouldContinue 拉取门、limit=1 保序回归）

**验证**：shared 全量 1534（+7）；shared/desktop/TV typecheck 绿；mobile 27 基线不变。
novel 既有 concurrency.test.ts 经垫片照常绿。**待实测（轻）**：搜索页连点同一关键词
观察网络面板只出一轮请求；批量缓存取消行为不变。

**独立审核记录（2026-10-14，抓到一个真 bug 并修复）**：
1. **稀疏数组洞 bug（审核主线发现）**：`shouldContinue` 早停后 `parallelWithLimit` 返回
   带洞的稀疏数组——use-video-cache 取消路径 `for...of` 遍历结果（数组迭代器**不跳洞**，
   yield undefined）→ 第 727 行 `r.ok` 直接 TypeError 崩溃；且 `results.length` 把未派发项
   算进失败数（toast 误报「N 集暂不支持缓存」）。**修复**：池结果 `.filter(r => r !== undefined)`
   归一回「仅已执行项」+ 原语契约测试锁定（洞语义显式断言，消费方必须过滤）；
2. **singleFlight 共享引用隔离**：并发调用方共享同一结果数组引用（原语义各自独立）——
   useFilm 出口加 shallow copy per caller，排序/过滤互不干扰；
3. **变异验证**：去掉 singleFlight 的 settle 清理 → 「再起飞」用例 ×2 精准红 → 还原绿；
4. **等价性证据**：site-probe.test.ts / use-video-cache.test.ts（存量）经收敛后照常绿；
   cursor 无残留；comic-updates 逐项语义逐字比对无漂移；
5. 复验：shared 1535（+1 契约用例）、shared/desktop/TV typecheck 0 错、mobile typecheck
   0 错（低于 27 基线——存量债务向好，非本批引入）。

**回滚**：五消费点各自独立可 revert；垫片保证 novel 侧永不感知。

## 批次 F：追番状态机 4 态（方向 5，2026-10-14 已落地）

**实施实录**（开工前提修正，利好）：`video-updates` **不在 SYNC_DOMAINS 云同步域**——
原计划最担心的「v2 快照只增不改/v1 兼容读」红线实际不牵连云同步，status 是端本地字段
（store 头注释「WebDAV 同步」说法过时，已修正）。防御性设计仍按红线标准做：字段可选 +
`normalizeWatchStatus` 读取归一（将来若进 sync 域即满足「只增」）。

**动文件**：
- `video/stores/updates.ts` —— `WatchStatus` 四态（want/watching/done/dropped；不做搁置/
  抛弃全集，聚合播放器无社区场景）+ `TrackedItem.status?` + `UPDATES_SCHEMA_VERSION` 1→2
  （ensureSchema 低版本迁移补默认 'watching'，高版本弃读守卫不变）+ `setStatus`/`cycleStatus`
  + syncTracking 新建项显式落 'watching'/保留项不动 + **refreshUpdates 过滤 dropped**（弃番
  不拉详情不占刷新预算，事件与基线保留切回即在；done 仍刷新——续季提醒值得留）+
  **顺手收敛 refreshUpdates 的手写游标池**（批次 E 清单外的同款第 6 池 → parallelWithLimit）
- `core/persist-migrations.ts` —— 信封登记抬 v2（0→2/1→2 恒等，真迁移在 ensureSchema，
  沿既有设计注记）
- `video/composables/useTrackedBoard.ts`（新，video index 导出）——**合并视图纯派生层**：
  收藏∪历史∪跟踪按 `siteId::id` 归一（TopBarCalendar 视图级归并的通用化下沉），
  `mergeTrackedBoard` 纯函数 + `useTrackedBoard` 组合式（含 byStatus 分组）——给将来
  追番面板/移动端复用，不动存储
- `apps/desktop/src/components/TopBarCalendar.vue` —— 更新动态行加状态徽标（单击循环
  想/在/完/弃，四态配色，弃=红+删除线），`@click.stop` 不触发打开详情

**验证**：shared 全量 1542（+7：迁移归一/setStatus+cycle+syncTracking 保留/dropped 零请求/
合并视图 4 例含跨源不误并与脏值归中）；四端 typecheck 基线内。**待桌面实测**：日历更新动态
行点状态徽标循环切换；弃番后打开日历不再刷新该剧。
**决策点兑现**：「按剩余人力决定」→ 用户拍板做。移动端状态入口未接（合并在
useTrackedBoard 就绪，UI 后续按需）。

## 可选批次 G：trace.moe 截图识番（方向 11，2026-10-15 已落地并扩展为多提供方识图）

**用户诉求升级**：不只 anime，「识别的更多比较好」+ 可扩展。调研（2026-10-15）：
anime 免费公开 API 唯 trace.moe；影视/剧集无主流免费 API（VidScio/WMIT/traceclips 均消费级
App 无公开 API）；程序化通用方案 = **Google Cloud Vision WEB_DETECTION**（用户自带 key，
与 OpenSubtitles/ASSRT key 同模式）。trace.moe 契约已 curl 实测锁定（multipart image=@file →
result[]{anilist/filename/episode/from/to/similarity/video/image}，HTTP 200 带 error 字段的业务
失败路径）；Vision 契约按 v1 REST 稳定形态实现、**待用户带 key 实测校准**。

**架构（可扩展注册表）**：
- `apps/desktop/src/identify/index.ts` —— `FrameIdentifyProvider` 接口（available/identify）+
  `runFrameIdentify`（并行 allSettled 语义 + 30s 超时，单方失败不拖垮）+ `bytesToBase64`。
  **新提供方 = 实现接口 + registry 加一行**（SerpApi Google Lens / SauceNAO 将来按此接入）
- `identify/trace-moe.ts` —— 动画提供方（免 key 恒可用）+ `parseTraceMoeResponse`/
  `cleanTraceMoeTitle`（`[组] 标题 - 03v2 (720p) [hash]` 清洗；裸数字尾巴不剥——「Ocean's 12」
  是片名）纯函数
- `identify/google-vision.ts` —— 通用提供方（bestGuessLabels 优先 + webEntities ≥0.5 去重 +
  匹配页面 title 缺省用 host）+ 解析纯函数
- `composables/useFrameIdentify.ts` —— UI 编排唯一处（AGENTS 禁令遵守）
- `Player.vue` 截图分享面板加「识图」按钮（仅 image 态）+ 结果分组区（命中帧缩略图/标题/
  集数·时间·相似度，「搜索」喂 `/search?q=`、「打开」webUrl）；换集/关面板 reset
- `playerStore.identifyVisionApiKey` + PlaybackSettings key 输入（不填则只识别动画）
- `identify/__tests__/identify.test.ts` —— 5 用例，trace.moe fixture 用 curl 实测真实形状

**验证**：desktop 全量 321（含识片 5）、shared 1542、四端 typecheck 基线内。
**顺手修一个批次 A 漏网**：desktop fs-adapter 契约测试断言 IPC payload 未含 keepPart——
批次 A 只跑了 shared 套件没跑 desktop 的，该测试自批次 A 起就该红（如实记录：批次验证
管道补「desktop 套件也要跑」）。
**待实测**：截图 → 面板「识图」→ 动画结果（免 key 立即可验）；Vision 带配 key 后验通用画面。

**独立审核记录（2026-10-15，三线）**：
1. **真实 API 全链路冒烟**（provider 代码 esbuild 编译后真跑，非 curl）：FormData 构建 →
   trace.moe 实测响应 → 解析/清洗/subtitle 全过；**抓到真缺陷**——日式全括号命名
   （`[DmzJ][Kuragehime][02][x264_AAC]`）清洗为空触发回退返回满屏括号原文，修复为
   「取最长括号内容段当标题」（冒烟复验 Kuragehime/Naruto Shippuuden 正确取出，hash 段/
   纯数字段过滤防误选）+ 4 个真实形态清洗用例；
2. **变异验证**：相似度阈值 0.6→0.95 → fixture 测试精准红 → 还原绿（阈值锁死）；
3. **注册表测试补盲**（审核发现 runFrameIdentify 无测试）：未配置方不参与/失败方 error
   回报不 reject 整体/永挂方被 30s 预算打断（假定时器）+2 用例。vision 契约仍待用户带 key
   实测（代码内标注保留）。desktop 全量 323（+2）、typecheck 0 错。

## 后置

- **方向 7（计费网络降级）**：等移动端有空档；`uni.getNetworkType` 探测 + hls.js `maxBufferLength` 降档，网络切换时的播放器状态处理要单独设计
- **方向 9（别名跨源匹配）**：推迟；方向 F 落地且验证价值后再评估
- **AES-128 加密集缓存**（第六轮记录，无批次）：现状 = 拒绝缓存（`video-cache/m3u8.ts:5`）。撞到真实加密源且需要离线时再做——方案 = key 文件随集下载 + 清单 key URI 改写为本地相对路径 + 按 DISC 组轮换编号（Kazumi `download_manager` 蓝本）
- **规则分享链接**（第六轮记录，无批次）：点对点 `zplayer://<base64 规则 JSON>` 形态，锦上添花
- **legado 书源导入**（第七轮评估，明确推迟）：schema 不兼容（zplayer = eReader+so-novel 纯 CSS 树；legado = JSONPath/JS 混合规则），转换器只覆盖子集且是持续维护负担。除非小说模块手动加源成为真实痛点，否则不做

## 每批管道约定

1. `pnpm lint` / `pnpm type-check` / `pnpm test`（根管道；mobile 存量类型债务以 `typecheck-baseline.txt` 为界不看新增）
2. 涉及 C 批：`node apps/mobile/scripts/verify-ploader-parity.mjs` 必跑
3. 独立审核：每批完成后换角度审一轮（语义 diff / 未注册探针 / 变异验证按批次性质选），审出的问题修复后回归
4. 真机 gate 清单在批次开工时先列给用户，改完一次验完
