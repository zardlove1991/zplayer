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

## 批次 D：规则解析 diagnostics（方向 4，UX 参照 Miru 日志窗口——第八轮补充）

**范围**：novel/comic rule-based 引擎加 `diagnostics: string[]` 通道（选择器未命中 / attr 为空 / 正则未匹配 / 图片 URL 被过滤），规则调试面板展示。

**动文件**：`packages/shared/src/novel/adapters/sites/rule-based.ts`、`packages/shared/src/comic/adapters/sites/rule-based.ts`（通道加在现有 extractText/extractAttr 旁，**不做内核合并**）、设置/源管理处加调试面板。

**调试面板 UX（照 Miru 扩展日志窗口形态，第八轮定稿）**：
1. 双通道日志：规则步骤日志（每步选择器命中/未命中 + 原因）+ 网络请求日志（URL/状态/耗时），按请求配对展示；
2. 熔断可见性：列出当前被 novel-source-gate 熔断的源 + 原因 + 「解除熔断」按钮（现在 gate 静默跳过，用户不知道源为什么没数据）；
3. 「重载此源」按钮（重新 ensureRuleAdapters），改完规则立刻可测（Miru 目录热重载的等价物）；
4. 错误一律进 diagnostics 通道而非吞掉（Miru `runExtension` 统一包装互证）。

**验收**：引擎单测（正常规则零诊断；坏选择器产出可读诊断）；真实规则站实测——失效源能看出「哪一步没命中」；被熔断源在面板可见且可解除。

**方向 8（共享规则内核）挂在本批之后**：诊断通道稳定运行一轮后，三处 selector 求值收口时接口一次到位。

## 批次 E：并发原语收编（方向 6，可在任意两批间穿插）

**范围**：`packages/shared/src/core/concurrency/` 新增 `singleFlight` / `workerPool` / `rateLimiter` 三原语（各 ~30 行纯函数 + 单测），替换/收敛五个消费点：
- `useFilm.ts` 跨源搜索加 singleFlight（同关键词并发去重）
- `useTorrentSearch.ts:197` 裸 `Promise.all` 收敛
- `site-probe.ts:250` / `comic-updates.ts:236` / `use-video-cache.ts:712` 三处手写 worker pool 换统一实现（**并发语义逐一对齐**：COMIC_REFRESH_CONCURRENCY、集级 concurrency 默认 3 等）

**验收**：`pnpm test` 全绿；三处收敛点行为等价（并发上限、取消语义不变）；useFilm 同关键词连点只发一轮请求。

## 批次 F：追番状态机 4 态（方向 5，做前重排）

**范围**：`TrackedItem.status` 挂 `'want' | 'watching' | 'done' | 'dropped'` + `UPDATES_SCHEMA_VERSION` 1→2 迁移 + 合并视图 composable（参考 TopBarCalendar 的 `siteId::id` 归并，先例已在）。

**风险与约束**：updates store 进 sync 域——**v2 快照格式只增不改**，v1 数据必须兼容读（旧记录缺 status 默认 `'watching'`）；`FavoriteItem`/`TrackedItem` 合并视图是纯派生层，不动存储。

**决策点**：A-E 落地后按剩余人力决定做不做；不做也不阻塞任何批次。

## 可选批次 G：trace.moe 截图识番（方向 11，待拍板）

**范围**：桌面截图分享面板加「识番」——截图 PNG 字节 POST trace.moe `/search`，结果小弹层（番名/集数/相似度）+「搜索本片」按钮喂现有跨源搜索。

**前置**：实施前 curl 实测 API 契约（文档站 JS 渲染抓不到；无 token 速率限制待实测，超限则加 token 或降频）。**动文件**：`apps/desktop/src/composables/usePlayerCapture.ts`（面板按钮）+ 新增 `apps/desktop/src/utils/anime-trace.ts`（API 客户端）。

**回滚**：纯 additive 单按钮，revert 即净。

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
