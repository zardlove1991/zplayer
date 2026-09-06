# 2026-09 全量审核修复计划（带验收标准）

> 来源：2026-09-06 两轮全量代码审核（范围覆盖 packages/shared、apps/mobile、apps/desktop、apps/tv、工程配置）+ mimosa 深度安全扫描交叉验证。
> 本文档是修复的唯一执行清单。每条含：问题 / 方案 / 涉及文件 / 验收标准。按批次执行，每批次完成后跑「全局验收门」再进下一批。
> 约定：标注【单测】的验收项要求新增/修改 vitest 用例；标注【手测】的要求对应端实际跑通；标注【评审】的要求 diff 评审确认。

## 批次 0：工程基线（让验证手段先可用）

后续所有批次的验收都依赖 lint / typecheck / test 三条管道，先修管道。

### 0.1 ESLint flat config 缺失
- 问题：全仓无 `eslint.config.*`，`pnpm lint` 报错；desktop/tv/shared/app-core 无 lint/typecheck script。
- 方案：mobile 补 `@uni-helper/eslint-config` flat config；desktop/tv 补 `typecheck: vue-tsc --noEmit`（desktop devDeps 补 `typescript`），可选 `lint` 用共享配置。
- 文件：`apps/mobile/eslint.config.*`（新）、`apps/desktop/package.json`、`apps/tv/package.json`、`packages/shared/package.json`。
- 验收：
  - [ ] `pnpm lint` 退出码 0（存量告警可白名单收敛，但不允许 config 加载失败）。
  - [ ] `pnpm type-check` 覆盖 mobile + desktop + tv 三包且退出码 0。

### 0.2 turbo test 管道
- 问题：mobile `"test": "vitest"` watch 模式挂起 turbo；desktop 无测试文件 vitest 退出码 1。
- 方案：mobile 拆 `test: vitest run` + `test:watch`，turbo 指向 `test`；desktop 加 `--passWithNoTests`。
- 文件：`apps/mobile/package.json`、`apps/desktop/package.json`、`turbo.json`。
- 验收：
  - [ ] `pnpm test` 在 CI 语义下（非 TTY）限时完成且退出码 0。

### 0.3 cover.test.ts 7 用例永久红
- 问题：mock `../fs` 不全导致永久红，淹没真回归信号。
- 方案：补全 fs mock（`existsSync`/`readFileSync`/`writeFileSync`/`mkdirSync` 按被测代码面）；不许删用例（保护的是并发去重回归行为）。修不动就 `describe.skip` + 注释挂 backlog 链接，二选一，优先修 mock。
- 文件：`apps/mobile/src/utils/cache-video/__tests__/cover.test.ts`。
- 验收：
  - [ ] `pnpm --filter @zplayer/mobile test` 中 cover 套件全绿（或 skip 且仓库内无任何非 skip 失败）。

### 0.4 杂项清理
- 删除陈旧 `apps/desktop/pnpm-lock.yaml`（workspace 只认根 lockfile）。
- `.claude/worktrees/agent-ad7030e912fcbfd17/` 完整仓库副本清理（加 .gitignore 或删除）。
- `packages/shared` / `packages/m3u8-strip` 的 build 改 `tsc --noEmit`，消除无人消费的 `dist/` 死产物。
- 验收：
  - [ ] `pnpm install` 正常；仓库内 glob 不到 `apps/desktop/pnpm-lock.yaml` 与 `packages/*/dist`。
  - [ ] `pnpm build:shared` 仍承担类型校验职责（tsc 报错时失败）。

### 0.5 依赖统一（pnpm catalog）
- 问题：unocss 0.62/0.65 并存、pinia-plugin-persistedstate 3.2.1/3.2.3 混用、typescript ~/^ 漂移。
- 方案：`pnpm-workspace.yaml` 建 catalog，三处版本对齐；tv 死依赖 `@tailwindcss/vite`/`tailwindcss` 删除；tv vite.config 缺失的 `@unocss/vite` 声明补进 tv devDeps。
- 验收：
  - [ ] `pnpm install` 后 lockfile 中 unocss / pinia-plugin-persistedstate / typescript 各只有一个解析版本。
  - [ ] `pnpm dev:tv`、`pnpm dev:desktop`、`pnpm dev` 三条 dev 链路启动正常【手测】。

## 批次 1：P0 安全与核心功能

### 1.1 desktop preload 收敛 IPC 面（上轮 P0）
- 问题：`preload.cjs:65-74` 的 `send`/`on`/`invoke` 无 channel 白名单，渲染层被注入即可调用全部主进程能力。
- 方案：显式 channel allowlist（从 main.js handler 清单反推）；`src/` 无调用方，直接删三个通用透传。同步修 `removeListener` 失效问题（wrapper 与原回调不相等）——无调用方则一并删除。
- 文件：`apps/desktop/electron/preload.cjs`。
- 验收：
  - [ ] grep preload.cjs 无不限通道的 `ipcRenderer.send/on/invoke` 透传【评审】。
  - [ ] 【手测】desktop 全功能回归：视频播放、缓存下载/导出、观影室、宠物、壁纸、更新检查、boss key、TV 配对。

### 1.2 desktop 加 CSP
- 问题：`apps/desktop/index.html` 无任何 CSP，与 1.1 组合是完整提权链。
- 方案：meta CSP `default-src 'self'; script-src 'self'; connect-src *; img-src * data: blob:; media-src * blob:; style-src 'self' 'unsafe-inline'`（按实际资源面放宽 worker/frame，先最小再迭代）。
- 验收：
  - [ ] 【手测】播放（hls/flv/原生）、封面图、弹幕、壁纸、TTS 播放无 CSP violation 阻断；devtools console 无功能性报错。

### 1.3 OAuth Device Flow 轮询容错
- 问题：`github-oauth.ts:143` 轮询无瞬时错误容错，一次断网即终止；`:163` default 分支把未知错误体判为致命。
- 方案：网络异常/5xx/未知错误 → 记 warning 继续 pending（受 deadline 约束，连续 N≥5 次硬失败才终止）；仅 `access_denied`/`expired_token` 立即终止。
- 文件：`packages/shared/src/sync/github-oauth.ts`、`packages/shared/src/sync/__tests__/github-oauth.test.ts`。
- 验收：
  - [ ] 【单测】连续 3 次网络异常后第 4 次成功 → 最终拿到 token。
  - [ ] 【单测】`access_denied` / `expired_token` 立即终止且错误码正确。
  - [ ] 【单测】超过 deadline 后退出且状态为超时而非网络错误。

### 1.4 TV dev 代理同步 mobile 的 `#EXT-X-` 嗅探（上轮 P0）
- 问题：`apps/tv/vite.config.ts:94-104` 对所有 mpegurl 无条件改写 URI，IPTV 频道清单解析 0 频道（mobile 已修，TV 手抄副本漏同步）。
- 方案：把 mobile `vite.config.ts:336-352` 的 `#EXT-X-` 嗅探 + `resp.url` baseUrl 逻辑同步到 TV `corsProxyPlugin`；顺带核对 `useLiveHealth` 2xx 前置检查在 TV 链路是否一致。
- 验收：
  - [ ] 【手测】`pnpm dev:tv` 下添加 zbds 源（`https://live.zbds.top/tv/iptv4.m3u`）→ 频道列表非 0，curl 确认频道 URL 保持原始 `http://`。
  - [ ] 【手测】test-streams.mux.dev 真 HLS master 仍被改写（直播播放不回归）。

### 1.5 mobile 四个 tab 页底部遮挡（本轮 P0）
- 问题：`layouts/tabbar.vue:67-73` `wd-tabbar` fixed 未开 placeholder；首页 `pages/index/index.vue:230-233` z-paging 高度未减 header/tabbar；`:219` `calcTabBarHeight()` 死代码。
- 方案：paging 高度 = `windowHeight - headerHeight - tabBarHeight`（px，走 `@/utils/tablet` 换算约定）；四个 tab 页逐一核对同款算法；接上 `calcTabBarHeight` 或删除死代码。
- 验收：
  - [ ] 【手测】375×812 与 820×1180 下首页/收藏/直播/我的四页：最后一张卡片可见可点、load-more 可触达、无底部内容被 tabbar 覆盖。
  - [ ] 【手测】平板铺满形态（>960px）无回归（对照 AGENTS.md 平板验证法）。

### 1.6 t3-alist 适配器初始化断裂（本轮 P0）
- 问题：`t3-alist.ts:13-122` `init()` 全仓库无调用方，`initialized` 恒 false，该源类型完全不可用。
- 方案：初始化并入构造函数或 factory 创建时 await 初始化；保留 `Not initialized` 防御分支作为兜底。
- 文件：`packages/shared/src/video/adapters/t3-alist.ts`、`factory.ts`。
- 验收：
  - [ ] 【单测】factory 创建 t3-alist 实例后直接调 `getCategories/getVideoList/getVideoDetail` 不再返回空/抛 Not initialized（mock HTTP）。
  - [ ] 【手测】真实 alist 源四链路（分类/列表/详情/播放）至少跑通分类+列表。

## 批次 2：数据正确性（P1，影响面大且多为小修）

### 2.1 XMLTV EPG 解析兼容
- 问题：`live/iptvParser.ts:209-243` 正则硬编码属性顺序、强制时区后缀（`+08:00` 冒号 NaN、无时区不匹配），主流源整单解析 0 条。
- 方案：先抓 `<programme` 开标签再逐属性独立提取；tz 缺省按 `+0800` 兜底、`+HH:MM` 容错。
- 验收：
  - [ ] 【单测】新增样例：属性乱序、无时区、`+08:00`、标准 `+0800` 四种全部解析出节目且时间正确。
  - [ ] 【单测】既有解析样例零回归。

### 2.2 novel 跨源负缓存防污染
- 问题：`useNovelRanking.ts:124-159` 全源失败仍写 7 天负缓存（AGENTS.md AniSkip 教训重演）。
- 方案：有效结果为 0（全 null/异常）不落缓存；或负缓存短 TTL（10 分钟）。
- 验收：
  - [ ] 【单测】全部源 reject → 缓存未写入；部分成功 → 正常写。
  - [ ] 【单测】既有 ranking 测试零回归。

### 2.3 适配器三连（数据丢失类）
- 2.3.1 `t3-appys-v2.ts:34,123,152` `parseApis` 跨实例丢失 → 提升为按 API base 键控的模块级 Map。验收：【单测】新建实例 getDetail 后新建另一实例 getPlayUrl 能取到 parseApis；【手测】带 parse_api 的源播放出直链。
- 2.3.2 `aggregate-plugin/index.ts:110` string ext 被剥 → `typeof s.ext === 'string'` 原样放行。验收：【单测】string/object ext 均保留、脏数据仍被挡。
- 2.3.3 `t0-xml.ts:106-111` / `t1-json.ts:89-95` 死 catch → 改 `resp?.url || playUrl` 删 try/catch。验收：【单测】resp 无 url 字段时返回原 playUrl。
- 2.3.4 `hot.ts:95` 豆瓣把 `rating.count` 当分数 → 只用 `rating.value`。验收：【单测】样例数据分数正确。
- 2.3.5 两端集名 `$` 分割统一：desktop `usePlaybackSource.ts:38-47` 与 mobile `player/index.vue:574` 统一为第一个 `$`；`bilibili.ts:163` 对 `p.part` 内 `$`/`:` 过滤。验收：【单测】含 `$` 集名两端解析一致；【手测】bilibili 多 P 播放选集正确。

### 2.4 同步三件套（sync 新功能修正）
- 2.4.1 merge 后截断：`useSync.ts:502-682` 四类 history merge 后 `.slice(0, MAX)` 按最新取。验收：【单测】超过上限的远端快照 merge 后长度等于各 MAX。
- 2.4.2 gistId 指纹：`useSync.ts:924-927` 上传成功后用回填 gistId 重算 `lastPushedTarget`。验收：【单测】首次 push 后第二次 push 不再触发全量上传（transport.upload 参数断言）。
- 2.4.3 密码不进第二 store：`lastPushedTarget` 改存指纹（存在性/长度/哈希）。验收：【单测】persist 序列化快照中不含明文 `syncPassword`。
- 2.4.4 desktop 凭据加密：`main.js:637,669` 的 WebDAV 密码/GitHub token 走 `safeStorage.encryptString`，不可用时降级明文并 console.warn。验收：【手测】userData 下两个 json 非明文；旧明文文件首启迁移；【评审】降级路径存在。
- 2.4.5 OAuth token 落盘评估：`setting.ts:143` 的 `githubConfig.token` desktop 端并入 2.4.4 的 safeStorage 通道（mobile 端保持 persist 但在设置页注释明示风险）。

### 2.5 novel / TTS 修正
- 2.5.1 GBK 书源 APP 端乱码：`rule-based.ts:427-429` 声明 `charset:'gbk'` 时 mobile 走 arraybuffer + `TextDecoder`（不支持时明确报错文案）。验收：【手测】APP 真机 GBK 源目录/正文不乱码；不支持平台有明确提示。
- 2.5.2 阅读器缓存键补 `lineHeight`：`novel-reader-engine.ts:212,418-481` 失效比较纳入 lineHeight（顺带 pGap/titleGap）。验收：【单测】改 lineHeight 后 paginate 结果重算；【手测】调行距后页边界/总页数正确。
- 2.5.3 Edge TTS 中断语义：`edge-tts-engine.ts:583` `fail(..., true)` 改 `!started`。验收：【单测】已收帧后 onerror 不触发整段重试。

## 批次 3：desktop 健壮性

- 3.1 音乐下载进度死通道：`main.js:800-807` counter transform 按 256KB 阈值 `event.sender.send('zplayer-cache:download-progress', {token, received, total})`（sender/token 需透传进 downloadWithFetch）。验收：【手测】音乐下载 UI 进度持续增长到 100%。
- 3.2 deep-link play 断裂：`App.vue:225-230` 补 `deep-link:play` 监听 → 跳播放器；同时 `main.js:1710-1712` 限 scheme 为 http/https。验收：【手测】`start zplayer://play?url=https://...` 打开即播；`file://`/`javascript:` 被拒。
- 3.3 AI SSE 空闲超时：`main.js:528` 每 chunk 重置 timer；abort 走总闸。验收：【手测】推理模型长回答 >2min 不中断；空闲 120s 仍会超时。
- 3.4 下载队列取消泄漏：`queue.ts:65-76` cancel 时把非 running 的 cancelled job 从 `jobs`/`pendingEpisodeKeys` 移除。验收：【单测或手测】批量下载+取消 ×20 后队列长度收敛为 0。
- 3.5 续下段列表比对：`useVideoCache.ts:303` `status==='downloading'` 时同样比对 `prevMeta.segmentUris`，不一致删目录重下。验收：【手测】中断后上游换段列表 → 重下产物完整可播。
- 3.6 频道测速释放连接：`main.js:1514-1526` 取完 status 后 `resp.body?.cancel()`；catch 分支补 `clearTimeout`。验收：【评审】+【手测】几百频道批量测速无连接池耗尽/带宽长占。
- 3.7 downloadWithFetch 增强：支持 `Range: bytes=<.part>-` 断点续传 + 空闲超时（每 chunk 重置）；失败保留 `.part` 供续传（保留次数上限）。验收：【手测】大文件慢网断网恢复后续传不回退。
- 3.8 `zplayer-cache:write-text` 原子写：`main.js:825-829` 改 tmp + rename（复用 downloadWithFetch 模式）。验收：【评审】+ scan-metas 对损坏 `_meta.json` 的容忍行为不变。
- 3.9 dialog(mainWindow) null ×5：`main.js:963,1009,1020,1038,1058` 统一 `BrowserWindow.getFocusedWindow() ?? undefined` 或空守卫。验收：【手测】关主窗（托盘常驻）后触发壁纸下载与三种小说导出不抛错。
- 3.10 `zplayer:fetch`/`fetch-stream:start` 校验 scheme：`main.js:395,518` 入口强制 `^https?://`。验收：【评审】+ 渲染层播放/封面/TMDB/AniList 链路无回归【手测】。

## 批次 4：mobile / TV 体验与健壮性

- 4.1 source-edit 原生监听器泄漏：`pages-sub/source-edit/index.vue:218-249` 模块级只注册一次 activityResult 监听（或参照 `novel-source/index.vue:161-164` APP 端回退粘贴导入）。验收：【手测】APP 端连续导入 5 次，第 5 次选文件只触发 1 次导入。
- 4.2 live-player 错误处理：`pages-sub/live-player/index.vue:7-39` 补 `@error` → loading=false + 错误提示 + 重试入口。验收：【手测】过期签名源播放失败显示错误而非永久转圈；TV `Player.vue:438-441` loader 失败走 `handlePlaybackFailure` 同款验收。
- 4.3 TV 焦点环清理：`useTvFocus.ts:405-408` afterEach 先移除旧元素 `.tv-focused` 再置空。验收：【手测】TV 上 Sidebar 导航后旧焦点环不残留、无双环。
- 4.4 MiniPlayer 下界重复减 safe-area：`components/MiniPlayer.vue:55-64` 去重复扣减。验收：【手测】带 home-indicator 设备球可拖到页面底缘。
- 4.5 H5 生产构建代理前缀：`apps/mobile/src/api/http.ts:24,30-35` 区分 dev/prod（prod 不拼 `/__proxy/`），播放探测/资源路径过 `skipProxy` 或等价处理。验收：【手测】`pnpm build:h5` 产物起静态服务后：视频播放、封面图、类型探测全部不请求 `/__proxy/`。
- 4.6 detectVideoType APP 端 fetch 不存在：`player/index.vue:263` 改走 UniHttpClient（或直接跳过探测走扩展名+试播）。验收：【手测】APP 端无扩展名 URL 播放不再静默落 'video' 且无 ReferenceError。
- 4.7 直链分支 loading 兜底：`player/index.vue:335-365` 直链 return 前 finally 清 loading + 加载失败超时兜底。验收：【手测】直链 404 时遮罩消失并提示。
- 4.8 剧集 URL 改走 store/eventChannel：`player/index.vue:284-295` 不再走路由 query。验收：【手测】300+ 集剧集进播放器列表完整。
- 4.9 cover 两处：`cache-video/cover.ts:52` in-flight 占位提前到 ensureDir 前；`:66` H5 分支 noop（与 `:186-188` 兜底一致）。验收：【单测】并发同 key 只触发一次下载；H5 构建无 ReferenceError warn。
- 4.10 首页切源竞态：`pages/index/index.vue:264-282` queryList 捕获 currentSiteId 快照、回包不一致丢弃。验收：【手测】快速连切两个源，列表始终为后选源数据。
- 4.11 config-import 先验证再同步：`config-import.ts:60` 导入 WebDAV 后先 `testConnection` 失败不 scheduleDataSync。验收：【手测】填错密码导入不触发远端覆盖本地。
- 4.12 webdav 日志脱敏：`apps/mobile/src/utils/webdav.ts:71,85` 只打 filename 不打 fullUrl。验收：【评审】。

## 批次 5：性能优化

- 5.1 sync 解密链：`crypto.ts:326-328`+`useSync.ts:978` 三次 JSON.parse → 前缀嗅探判定加密/压缩；`crypto.ts:81` base64 反查表预构建 256 长度表。验收：【单测】v1/v2/明文三信封解密零回归；【手测】1MB 快照解密耗时明显下降（可选量化）。
- 5.2 适配器公共 helper 收敛：`parsePlayInfo`×4、`parseList`×6、分类 map/dedupe×6 沉到 `adapters/types.ts` 同层公共实现，顺带统一 `pageCount` 兜底（catvod/drpys 的 `|| (list.length?1:0)` 补齐到 t0/t1/drpyjs0）。验收：【单测】既有 adapter 测试零回归；`pnpm build:shared` 类型检查过；pageCount 样例对齐。
- 5.3 WBI 缓存：`core/wbi-sign.ts:74-95` in-flight promise 去重 + 签名被拒（-403/-412）清缓存重取一次。验收：【单测】并发首调只发一次 /nav；拒绝后重取成功样例。
- 5.4 EPG/频道存储瘦身：`live/stores/epg.ts:22,62` shallowRef + 按频道裁剪缓存/写失败降级；`live/stores/channel.ts:42-44` 精简持久化字段或阈值截断。验收：【手测】zbds 488 频道源 H5 无配额报错、EPG tick 无卡顿；重启后缓存仍生效。
- 5.5 novel resolve 缓存：`novel-resolve-cache.ts:30-57` 内存 map 常驻 + 批量写回 + FIFO 上限。验收：【单测】上限淘汰生效；30 条榜单加载只写一次 storage（可 mock 计数）。
- 5.6 章节去重 O(n²)→Set 贯穿：`rule-based.ts:664,268`。验收：【单测】万级章节样例去重结果一致（性能不回退即可）。
- 5.7 crossSourceSearch 超时：`useFilm.ts:40-57` 加整体超时（AbortSignal/Promise.race）。验收：【单测】慢源 mock 不拖垮整页搜索。
- 5.8 LWW 字段单一真相源：`store.ts:14` + `useSync.ts:104-135` 用 `keyof` 派生映射表收敛三处手抄清单。验收：加字段只改一处 + 类型报错兜底【评审】；同步往返测试零回归。

## 批次 6：安全强化收尾 + 文档同步

- 6.1 lrts 动态执行收敛：`audio/adapters/lrts.ts:230-242` 优先静态提取 `__NUXT__` data 对象（正则/JSON 解析）；确实不可行则保留 Function 但限域白名单 + 注释明示信任模型。验收：【手测】lrts 详情/目录/播放不回归；【评审】信任模型注释。
- 6.2 插件沙箱信任模型文档化：`music/pluginEngine/sandbox.ts` 头部注释明示「require 白名单 ≠ realm 隔离，插件代码可触达全局对象，仅导入可信插件」。验收：【评审】。不改行为（MusicFree 兼容取舍）。
- 6.3 `/__proxy/` 威胁模型注释：`apps/mobile/vite.config.ts` 中间件头部注明 dev-only 开放代理 + `ACAO:*` 的风险边界；可选 Host 本地校验。验收：【评审】。
- 6.4 依赖漏洞落实：跑 `pnpm audit`，对离线库命中的 7 包 45 条逐条 upgrade / pin / ignore（写明理由）。验收：`pnpm audit` 输出无 high/critical 未处理项（处理=升级或有记录的豁免）。
- 6.5 AGENTS.md 同步：补 `packages/app-core` 架构节；测试覆盖描述更新（shared 42 个测试文件）；TV Tailwind 描述更正（已是 UnoCSS，devDeps 死依赖批次 0 已删）；`NO_BROWSER_SPOOF_HOST_PATTERNS` 记录与现状对齐（AniSkip 链已移除，UA 注入行为仍在）；补本文档链接。验收：【评审】。

## 明确不做 / 延后（避免范围膨胀）

| 项 | 决定 | 理由 |
|---|---|---|
| netease `EAPI_KEY` 硬编码 | 不改 | 逆向公开常量，非真实泄密 |
| `/__proxy/` 开放代理改为白名单 | 仅注释（6.3） | LAN IPTV 是有意支持，dev-only |
| catchup / 点 EPG 跳过去节目 | 维持现状 | AGENTS.md 已有结论：不客户端硬拼 |
| `comic-reader` 写死 `repeat(3` | 确认后决定 | 阅读器翻页网格疑似有意，执行时确认意图 |
| `VideoMiniPlayerHost` 只挂 tabbar 布局 | 确认后决定 | 与注释矛盾，执行 4.x 时先确认产品意图再改挂载或改注释 |
| hls.js 0.7.6 / yb-video 内部 | 不动 | 第三方 vendored，改动风险大于收益 |
| 大文件拆分（novel-reader 2109 行等） | 延后 | 纯重构，不与 bug 修复混批 |
| TV 打包 bundle / dist-electron 的扫描噪声 | 忽略 | 压缩产物静态误报 |
| `zplayer-cache:download-progress` 之外的孤儿事件 `pet-window:toggle` | 保留 | 无害死 handler，留作 API |

## 全局验收门（每批次完成后 + 收尾）

1. `pnpm lint` / `pnpm type-check` / `pnpm test` 全绿（批次 0 完成后才有意义）。
2. `pnpm --filter @zplayer/mobile verify:ploader` 通过——批次 5.2 动算法副本时必须跑；若 pLoader 补 AI 兜底（上轮 P1-1，见下），先加 parity 样例再改。
3. `pnpm build:shared`（tsc 类型校验）过。
4. 手测矩阵：H5 375×812 + 820×1180（平板回归照 AGENTS.md）、APP 真机（Android 优先）、desktop、TV dev。
5. 涉及 sync 批次的改动必须跑 `packages/shared/src/sync/__tests__` 全套 + 真机一次双向同步。

## 遗留跟踪项（本轮计划不含，记录备查）

- pLoader 内联副本缺 AI 兜底去广告（上轮 P1-1）：与 5.2 同属算法一致性工作，执行时先在 `verify-ploader-parity.mjs` 加「0 签名命中 + 大量同前缀段」样例，再决定补齐兜底或显式声明副本范围（加注释）。
- 移动端 rpx/平板专项、IPTV lastSyncedAt、EPG catchup 等历史 backlog 维持原状。

---

执行约定：每批一个（或少数几个）commit，commit message 带 `audit#批次.序号` 引用本文档条目；验收项在 PR 描述里逐条勾选。顺序建议 0 → 1 → 2 → 3 → 4 → 5 → 6，其中 2.4（同步）与 5.8 有依赖需同批验证；1.x 与 2.x 之间无阻塞可穿插。
