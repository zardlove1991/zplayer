# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## 命令

Monorepo（Turborepo + pnpm workspace，**从根目录跑**）：

```bash
pnpm dev          # H5 开发（turbo run dev --filter=@zplayer/mobile）
pnpm dev:app      # App 开发（需 HBuilderX / Android SDK）
pnpm dev:desktop  # Desktop 开发（Electron，需真机看 GUI）
pnpm dev:tv       # TV 开发（浏览器即遥控器：方向键/Enter/Esc，http://localhost:2001）
pnpm build:h5     # H5 生产构建
pnpm build:app    # App 构建
pnpm build:shared # 构建 @zplayer/shared（产 dist/，仅供类型校验；mobile/desktop 用 src 免预 build）
pnpm build:win    # Windows 安装包（electron-builder）
pnpm build:mac    # macOS dmg（electron-builder）
pnpm build:tv     # TV 前端构建（vite → dist；Android 壳另需 cd apps/tv && npx cap sync android）
pnpm lint         # ESLint 检查（turbo run lint）
pnpm lint:fix     # ESLint 自动修复
pnpm type-check   # vue-tsc --noEmit（turbo run typecheck）
pnpm test         # Vitest（turbo run test）+ 桌面平台边界防漂检查（verify:desktop-platform）
pnpm test:e2e     # Playwright E2E（独立管道，不进 pnpm test 默认门；两 project：desktop Electron 壳 + share-h5 chromium）
pnpm dev:desktop:tauri   # Tauri 核心壳 dev（端口 2011，P2 起；--config tauri.dev.json 注入 CDP 调试端口，发布构建零 CDP）
pnpm build:desktop:tauri # Tauri 核心壳 release 编译（--no-bundle，前端走 frontendDist + 生产 CSP）
pnpm verify:desktop-platform  # 桌面双壳平台边界防漂检查（UI/shared/app-core 禁 electronAPI/__TAURI__）
```

单包命令：

```bash
pnpm --filter @zplayer/mobile verify:ploader  # m3u8 三处一致性防漂测试（ploader-string vs @zplayer/m3u8-strip）
pnpm --filter @zplayer/m3u8-strip test        # m3u8-strip 单元测试（17 cases）
```

测试：mobile vitest（113 用例：cache-video/site-health/live-health）+ shared vitest（697 用例：sync/novel/music/video/live/comic/aggregate/weather/core…，见各模块 `__tests__`）+ m3u8-strip vitest + desktop-ui vitest（255 用例：20 个存量 node 级 + fake-platform 组件集成层——`test/fake-platform.ts` 产全桥桩，组件测试用文件级 `// @vitest-environment happy-dom` pragma + `@vue/test-utils` 挂载）。E2E（`apps/e2e`，`pnpm test:e2e` 独立管道不进默认门）：Playwright 双 project——`desktop` 用 `_electron.launch` 起真壳（`--user-data-dir` 临时 profile 避单实例锁，主窗按 URL 含 index.html 识别，跳过 boot.html 闪屏）种本地假 CMS 走「加源→详情→播放→进度落 history」；`share-h5` 纯 Node 起 share-server（注入 fetchUpstream 假桥喂流，上游门禁拒环回地址故分享 URL 用假 https 域名）开 chromium 验播放+续播。**E2E 纪律：零真实源**——假 CMS 端点契约对齐 t1 适配器（`site.url` 是完整 API 端点，种源必须带 `/vod` 路径），m3u8 必须带 `#EXT-X-ENDLIST`（VOD 语义）+ 提交的 seg1.ts 黑帧 fixture（`gen-fixture.mjs` 可重生成）；诊断脚本 `node apps/e2e/scripts/debug-search.mjs [detail|search]`（打印 CMS 请求/renderer fetch 视角/[ipc-fetch] 传输日志）。防漂测试 `pnpm --filter @zplayer/mobile verify:ploader`（ploader-string vs @zplayer/m3u8-strip 三处一致性）。全局管道：`pnpm lint` / `pnpm typecheck`（desktop/tv/shared；mobile 51 条存量类型债务见 `apps/mobile/typecheck-baseline.txt`，用 `pnpm typecheck:all` 查看）/ `pnpm test`。审核修复全记录见 `docs/AUDIT-REMEDIATION-PLAN-2026-09.md`。

## 架构

zplayer 是 **Turborepo + pnpm workspace monorepo**，包含：

- **`apps/mobile/`**（uni-app Vue 3 + Vite，H5/APP）— 移动端。源码在 `apps/mobile/src/`。
- **`apps/desktop/`**（Electron + Vue 3 + Vite + Naive UI + Tailwind v4）— 桌面端。源码在 `apps/desktop/src/`。
  - 桌面特有：Electron 主进程 IPC（缓存 IO/下载/按类型或整包导出、全局媒体快捷键、更新服务）、观影室、壁纸/天气。缓存导出必须走 `zplayer-cache:export`，由主进程做目录选择、路径边界校验与复制；启动自动更新只检查提醒，不自动下载。播放页 capture 簇（截图/GIF/录屏/分享面板/海报 + DPlayer 工具栏注入）唯一编排在 `composables/usePlayerCapture.ts`、时间轴七段管线（AB/OP·片尾/跳过/落盘节流）唯一编排 `composables/usePlaybackTimeline.ts`（见 GLOSSARY 词条与禁令）；新能力进 composable，勿回填 Player.vue。**一键去水印（2026-11-01，替代已删除的顶部裁剪 usePlayerCrop）**：框选任意烧录水印（台标/二维码/横幅/字幕组文字）区域，按 `watermarkPatchMode`（player store 全局偏好，进 sync）处理——**inpaint（默认）= 调和解逐帧擦除**（`inpaintFill` 纯函数核：内区迭代收敛到四邻平均的调和场、与边界 Dirichlet 连续——v1 delogo 一次性加权插值在结构化背景会拉竖条纹，2026-11-03 升级为调和场 + 降采样求解（≤320 网格 + 双线性回填）+ 边界环亮度匹配的确定性噪点（平缓背景自动零噪点）+ warm-start 逐帧（alpha 哨兵防欠收敛首帧），per-region canvas + `requestVideoFrameCallback` 逐帧管线）；**blur = `backdrop-filter` 模糊遮盖**（复杂运动背景兜底）；唯一编排 `composables/usePlayerWatermark.ts`（覆盖层必须插 DPlayer 树内 video 之后——全屏目标是 DPlayer container，换集整树重建后 initPlayer 重新 attach；框选层 z-index:2 压过 `.dplayer-mask` 的 z-index:1）+ 纯函数 `utils/watermark-geometry.ts`（区域归一化到 contain 后实际画面，含黑边换算；`applyWatermarkPatch` canvas 补丁 = 截图/GIF 与显示层同区域同 mode，inpaint 走内在分辨率 scratch 后 blit 内区，25 条单测含微缓冲退化/非数值防线/降采样求解/warm-start 收敛）；区域按站点记忆 `watermarkRegionsBySite`（shared player store，进 sync player 域）。迷你播放器（自建 video）、DLNA 投屏（电视拉裸流）不显示；观影室协议不传输区域，跟随端按其本地（经云同步的）store 渲染。
  - 漫画桌面能力：分类浏览、上下滚动/左右翻页阅读、章节缓存。直播 EPG 过去节目：源声明了 catchup 模板（`Channel.playback`）时走门控回看（`renderCatchupUrl` 渲染模板 → 校验上游返回 `#EXTM3U` → 热切换），无模板源仍提示「暂不支持时移」；任何时候禁止拿旧签名 URL 硬拼 catchup 参数。
  - 桌面壳减重（2026-10-02）：Settings.vue 只剩 SettingsNav + activeSection 分发（169 行），20 个 section 各为 `components/settings/<名字>Settings.vue`、own 自己的 store，跨 store 序列化走 `components/settings/config-transfer.ts`——**新增设置面板照此模式，不要往 Settings.vue 回填**。「哪个 host 要特殊对待」（渲染层 IPC 分流 / 主进程可选代理 / 逐 host UA·Referer）唯一事实源在 `packages/desktop-ui/src/platform/host-policy.js`（2026-11-05 P1 Task 3 起；主进程三处消费方经相对 import 引用，渲染层 `@/platform/host-policy.js`，相邻 `host-policy.d.ts` 加字段需同步），接新受管 host = 表里加一行 + 同步 d.ts；`zplayer:fetch` / `fetch-stream` 在 `electron/ipc-fetch-service.js`（生命周期照 pan-service 惯例，main.js 只留薄注册，23 条单测）。**主进程服务骨架两件套（2026-10-25 N5/N6）**：本地服务共用骨架（端口账本/试绑/并发去重/串行门/close 三态）唯一实现 `electron/local-service-kit.js`——**新增本地服务在 `LOCAL_SERVICE_PORTS` 领端口段 + 用 kit 原语，勿再手抄**（extension-bridge 在途暂未采用）；zplayer-cache 协议 + 16 个缓存 IPC 在 `electron/cache-protocol-service.js`（纯逻辑 `cache-fs.js` 24 条单测，resolveCachePath 穿越守卫测试直锁），main.js 只留三处薄注册。
  - 海报墙扫码多类型局域网分享（2026-10-03/04，视频/音乐/小说/漫画四 kind）：二维码双形态——默认「局域网选集页」，服务在 `electron/share-server.js`（端口窗口 29050-29069、token 鉴权、分享 LRU ≤8、kind 分级校验条目地址（`normalizeSharePayload`：video url 必填 http(s)；music url 可缺省（点播时渲染层解析流地址）、给了必须 http(s)；novel/comic url 可为章节页或**不透明 chapterId 原样透传**）`/stream` 代理带 `buildResourceHeaders` UA/Referer 注入 + m3u8 URI 逐行改写回代理（清单判定 = URL/头 + **首块内容嗅探 `#EXTM`**——ffzy `share/<hex>` 无后缀清单形态靠嗅探兜住，勿只信 URL/头） + 上游 host 门禁（环回/私有/保留地址与 localhost 名拒绝，域名 DNS 解析复查 + 重定向落点复查）、代理 URL 一律相对路径多网卡自适应、H5 页（watch/music/read 三页，`KIND_PAGE_PATH`）按服务端下发的 type（上游 url 判定，代理 url 尾字符不可靠——带 sign 的 m3u8 编码后不以 .m3u8 结尾）分流 hls.js/原生 video（mp4 直链不喂 hls.js，direct 原生失败补试 hls.js 兜无扩展名 m3u8）、hls.js 从 node_modules 供给+CDN（npmmirror/jsdelivr）兜底，**H5 视频体验对齐 mobile**（续播：位置按 shareId+集存 localStorage `zplayer:share-video-pos`、loadedmetadata 恢复且片尾 15s 内不续；双击左右半屏 ±10s（touchend 配对 + dblclick）；倍速芯片 1–2x 记忆 `zplayer:share-video-rate`（defaultPlaybackRate 防换集回落）；**长按 2× 临时倍速**（2026-11-11 MarcoMovie 借鉴 S11：600ms 触发、松手还原，touchmove 取消/拖动不算、touchcancel 兜底，临时层不写 localStorage 不动 rateIdx/defaultPlaybackRate——还原即回 applyRate 记忆档，双击配对不受影响）；连播开关记忆 `zplayer:share-video-autonext`；mediaSession 锁屏控制含 ±10s/上下集；Wake Lock 播放中屏幕常亮；选集高亮滚动跟随——原生 controls 保留，增强层全部 additive）；零 electron 导入，纯 node 可直测，66 条单测 + `node apps/desktop/scripts/share-smoke.mjs` 端到端冒烟（32 项））。**分享生命周期管理**：设置页「扫码分享」面板（`ShareSettings.vue` + `zplayer:share:list/revoke` IPC）列活跃分享/一键失效/复制链接；海报弹窗「刷新二维码」（同 entry 重新 prepare 挪 LRU 最新位）；`/api/shares`·`/api/shares/revoke`（GET+token）；四 H5 页带健康检测（10s 轮询 `/health`，失败显示顶部「电脑可能已休眠」横幅）+ PWA-lite（`/manifest.webmanifest`·`/icon.svg`，root 有分享 302 最新一条；SW 需 https 属已知边界，仅 manifest+主屏快捷方式）；漫画页预加载下一话图片列表（`state.preloaded` 缓存，翻话零等待）。渲染层唯一编排 = **全局分享桥 `composables/useSharePoster.ts`**（`resolveQrPayload`、弹窗四态、resolver 注册表都是桥的模块级单例，渲染层注册表 FIFO ≤16），四个入口共享同一弹窗：播放页（usePlayerCapture 委托：DPlayer 工具栏分享按钮/右键菜单）、首页卡片悬浮入口（app-core VideoCard → `platform.cardShare`，desktop `main.js` 注入 `openVideoCardShare`（详情拉取→拆集→openShare，收藏/历史页卡片同链、`opts.siteId` 按条目来源站解析），TV 不注入自然隐藏）、音乐四详情页（Album/Artist/Chart/PlaylistDetail，kind:'music'，条目可无 url，点播解析走 `useMusicPlayer.ts` 导出的 `resolveMusicForShare`——**与 playSong 同链：原源 → 跨源兜底（shared tryCrossSource 收编，并发搜索+优先级顺序选中），跳过本地缓存，歌词跟随实际出流的歌**（VIP/版权歌桌面是换源播的，分享解析必须同权，否则桌面能播手机不能；resolver 回 `{url, lyric}`，LRC 原文经 `/api/resolve` 下发、H5 页解析滚动歌词）+ Music.vue 歌单/榜单卡片悬浮分享 + **H5 播放器对齐 mobile**（大封面↔歌词面板、seek、顺序/单曲/随机、mediaSession 锁屏控制、自动连播，模式记忆 `zplayer:share-music-mode`））、小说（NovelDetail 页头 + Novel.vue 榜单/分类卡片悬浮，`openNovelBookShare`，resolved「已关联」态才给按钮；**分页书源详情接口只给首页 ~100 章——分享/缓存/导出前必须补齐完整目录**（`preloadNovelAllChapters`，同 NovelDetail::prepareFullChapters 口径），超 2000 章由服务端 MAX_EPISODES 截断（H5 页如实标注「仅收录前 N」）；**H5 阅读体验对齐 mobile 阅读器**：四主题色值取 `READER_THEMES` 同款、字号步进与主题均 localStorage 记忆（`zplayer:share-reader-*`）、点击分区翻章+中间沉浸模式、**翻页模式**（mobile turnPage 伪翻页：横向分栏每栏一屏 + 点击分区翻页、首/末屏边界切章，设置面板切换记忆 `zplayer:share-reader-turn`）、**滚动到底自动加载下一章**（mobile autoLoadNext 同款；护栏=内容可滚 max>300 + 本章已开始阅读 + 加载中不重入 + 最后一章不触发；设置面板开关记忆 `zplayer:share-novel-autonext`）、章内滚动进度条与断点续读，正文全程 textContent）、漫画四视图（Comic/Ranking/Category/Shelf 卡片悬浮，`openComicCardShare`，kind:'comic'；**H5 阅读页滚动到底自动连话**（同小说页三道护栏，到底阈值放宽 120 兜 lazy 图片渐长；开关记忆 `zplayer:share-comic-autonext`））。**手机遥控/进度回写/投屏（第二档）**：`/remote/:id` 遥控页（状态轮询 2.5s + 传输五键/音量/选集/DLNA 投屏）+ `/api/remote?cmd=` 统一命令路由（waitRendererCmd 与解析共用挂起表与并发上限；progress 命令 fire-and-forget 不等回执）→ 渲染层 `commandHandler` 执行器（usePlayerCapture deps，Player.vue 实现：操作本页播放器 + persistProgress 写回历史 + zplayer:dlna:* 投屏）；watch 页「遥控」芯片入口 + 手机观看进度 30s 节流/暂停/播完上报。生成海报经 `zplayer:share:prepare` 推整剧/整专辑/整书条目（**集数 url 必须经 `parseEpisodeUrl` 拆「第N集$url」复合串**；**非 http 集（本地/磁力混播）被滤掉后 currentIndex 必须用过滤后列表的位次**——usePlayerCapture 按 `shareEpisodes[].index`（原始位次）映射、映射不到给 undefined，服务端与 `rawPayloadOf` 对缺省统一夹取回退 0；resolver 的缓存 key（`playFlag#epIndex`）要用 index 原始位次，按过滤位次会撞错集的本地缓存），服务不可用回退裸播放地址并 toast 原因（回退可观察），弹窗内可切换两形态并重生成（localStorage 记忆偏好）。**原始集数地址可能是播放页 HTML（ffzy `share/<hex>` 形态），音乐流地址、小说正文与漫画图片一律点播时按需解析**——手机点播 video/music 走 `/api/resolve`、novel 走 `/api/content`（正文 512KB 字节截断）、comic 走 `/api/pages`（图片数组逐条代理化，内网/非 http 图片过滤）：share-server 经 `zplayer:share:resolve-request`（preload 专用受控桥 `onShareResolve`，payload `{reqId, shareId, epIndex}` 不带 rawUrl）转发渲染层，useSharePoster 按 shareId 查注册表分派 resolver，经 `zplayer:share:resolve-reply` 回传四形态 `{reqId,url}|{reqId,content}|{reqId,pages}|{reqId,error}`（video/music 回 url、novel 回 content、comic 回 pages；video 走 `resolvePlaybackSource` 链）；桌面必须停留在对应页面，否则回「播放页未就绪」类错误。**仅同 Wi-Fi 可用是设计边界**——异地扫码是死链属预期，不要给它加公网穿透。**同步副本**：`DIRECT_MEDIA_URL_RE`（share-server.js）↔ usePlaybackSource::DIRECT_MEDIA_URL、`isHttpUrl`（share-server.js，审计 3.10）↔ ipc-fetch-service 同名函数——语义必须同步，改一处必改两处。
  - **桌面首页 redesign（2026-11-08）**：共享 `app-core/views/Home.vue` 经 `AppPlatformConfig.home` 平台缝接变体——desktop 双壳（Electron/Tauri 的 `createDesktopApp.ts`）注入 `{variant:'redesign', hero: HomeHeroCarousel}`，TV/mobile 缺省 classic 零变化；**新增首页端差异走 platform.home 缝，不要在 Home.vue 写端判断**。Hero=豆瓣分类轮播（`desktop-ui/src/components/home/`，复用 shared discover client `fetchDoubanSubjects`——「查找片源」→ `/search?q=` 跨源搜索，豆瓣只发现片名不伪造播放地址；**配置面唯一 = `desktop-ui/src/stores/home-hero.ts`（2026-11-15 起：enabled 开关 + combos 豆瓣 type×tag 组合清单，canonical 顺序轮转、每组合取前 5 条 6s 一片，persist 本地不进 sync；Hero 组件无内联选类控件，组合增删/开关一律走设置→「首页」HomeSettings.vue chips，normalizeHeroCombos 防御非法/重复组合）**；轮转由 **Naive UI n-carousel（fade，用户拍板用组件库）** 承载——autoplay 计算属性只折叠悬停 + KeepAlive 失活两路暂停（`watchEffect(resetAutoplay)` 对 prop 翻转自会停/走，勿再手写 setInterval；**页面隐藏/聚焦/prefers-reduced-motion 刻意不暂停**——三路都是静默冻结：Windows 遮挡即 document.hidden=true、点圆点即 focusin、reduce 机器上直接不转，真机全都会被当成「没有自动轮播」bug（CDP 实证，旧手写版同病），后台节流由 Chromium 定时器兜底；reduce 只压动画，`:deep(*)`+!important 才压得到 n-carousel 内联过渡，scoped `.home-hero *` 压不到）；fade 全 slide 常驻 DOM → 大图按当前 ±1 环形窗口懒挂载，并行拉全部组合、单组合失败跳过该组、全部失败整块隐藏不影响 CMS 网格）。蓝紫主题 `blue-violet`：`shared/video/stores/setting.ts` 主题选项增可选 `secondary`（旧主题回退主色=纯色渐变零变化），`useThemeColor` 注入 `--accent-secondary`/`--accent-gradient`/`--accent-text`，tokens.css 补 `--rating`/`--space-1..7`/`--duration-*`/`--ease-out` 语义令牌。顶栏：首页路由 64px + `HomeSearchBox`（Ctrl/Cmd+K 任意路由回首页聚焦；**该框只搜视频，placeholder 勿再写多类型**）+ `TopBarHistory :expanded`（首页显「继续观看+真实条数」胶囊，仅展示层，恢复链路不动）；非首页保持 48px。侧栏 232px 展开宽 + 渐变选中态（`--accent-gradient`+`--on-primary`，左指示条已删）。设置 section 白名单唯一事实源 `views/settings-sections.ts`（2026-11-21 设置整合 26→13：`SETTINGS_HUBS` 7 hub 注册表 + `SECTION_ALIASES` 旧 id 永久别名 + tab 级 capability（hub 任一 tab 可用则显示）；hub 容器 `SettingsHub.vue`——`<component :is>` 必须显式 `:key` 绑 tab id，v-if 分支编译出静态 key:0 会撞 KeepAlive 缓存键；旧 `section=discover` 深链回退 appearance-home；DiscoverSettings.vue 已删除）。redesign 下 Home 三处 DiscoverRail 全 `!isRedesign` 门控（TV classic 保留）。顺手修复：Home.vue goHistoryPlay 原调 useSource().switchSite（从未导出，点续播必 TypeError）→ `siteStore.setCurrentSite`。spec：docs/superpowers/specs/2026-11-08-desktop-home-redesign-design.md；计划：docs/superpowers/plans/2026-11-08-desktop-home-redesign.md。
- **`apps/tv/`**（Vue 3 + Vite + Naive UI + Tailwind v4 + Capacitor WebView 壳）— Android TV 端，MVP=视频模块。详见 `apps/tv/README.md`。
  - 渲染层从 desktop 复制裁剪：Electron 依赖（`window.electronAPI`）全有空值守卫，TV 下自然禁用；砍掉缓存/观影室/弹幕/迷你播放器/TVBox/WebDAV/壁纸/宠物/音乐小说漫画。
  - 网络双态（`apps/tv/src/api/http.ts`）：浏览器 dev（含 cap live-reload）走 fetch + `/__proxy/`（vite 中间件，从 mobile 移植精简版）；Capacitor 原生态走 `CapacitorHttp`（替代 desktop `zplayer:fetch` IPC，免 CORS）。**不开** `CapacitorHttp.enabled` 全局 patch（会劫持 hls.js XHR）。
  - TV 焦点导航（`apps/tv/src/composables/useTvFocus.ts`）：`v-tv-focus` 指令 + 方向键几何最近邻 + Enter click + Esc back；hover 交互在 TV 视图里全部补 `.tv-focused` 等价态；播放页 `suspendTvNavigation()` 接管方向键做 seek/音量，菜单键（ContextMenu）呼出选集。
  - 播放 URL 交给 DPlayer/hls.js 前必须过 `proxyUrl()`（B 站 CDN Referer 校验：desktop 靠 Electron session 注入，TV dev 靠 /__proxy/；真机态为已知限制，见 README）。
  - 样式由 UnoCSS 接管（presetWind + `packages/app-core/uno.config.ts`；vite.config 显式指定 configFile），原 Tailwind v4 的 `@tailwindcss/vite` 插件与 devDeps 已移除。广告过滤 loader 与 desktop 同款、import `@zplayer/m3u8-strip` 包源码，算法无漂移。
- **`apps/cli/`**（Node CLI，`@zard-player/cli`，2026-10-27 v1 源探针）— `zplayer probe`：与 App 同一套 shared 逻辑探测视频/直播源，输出可 diff JSON/表格报告（spec：docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md；ADR 0003；计划：docs/superpowers/plans/2026-10-27-zplayer-cli-probe.md）。**shared 消费面唯一入口 `@zplayer/shared/cli-kit`**（零 Vue/Pinia/uni 白名单子入口，`export type { Site }` 是唯一允许的 store 文件触点，type-only import 'pinia-plugin-persistedstate' 补 persist 类型增强）；门禁两层：`pnpm --filter @zplayer/shared verify:cli-kit`（纯 Node import 不抛错）+ `apps/cli/scripts/build.mjs` esbuild metafile 断言产物无 `vue`/`pinia`/`vue-demi`/`persist-migrations`/`abort-shim`（main.ts 启动首行 installNodePlatformHttp() 把 cli-kit 全图拉进 bundle，门禁才真正覆盖）——**往 cli-kit 加导出前先确认目标文件无 barrel/store/副作用 import，两道门禁红了不许绕**。9 adapter + tvbox/client + emby/client + emby/progress 的 core import 已直连单文件（勿改回 barrel）；emby adapter 凭据走 `emby/server-lookup.ts` 解析缝（三个 app main 入口已启动期 import '@zplayer/shared/emby' 注册绑定；CLI 无 store → emby 恒 skipped 'credentials-required'）。Provider 三态（builtin 构建期 `__BUILTIN_SOURCES__` define 注入、subscription 30min 缓存 + stale 兜底、webdav decryptRemoteContent 三态解密）→ merge.ts 优先级合并（webdav > subscription > builtin）→ 引擎 L0–L3（t4-drpys skipped/emby skipped/bilibili 钳 L1 失败降级、cleartext 标注 + --strict-mobile 降级、L3 先 parseEpisodeCompound 拆「第N集$url」复合串再 getPlayUrl——App Player.vue 同口径）→ judge.ts 纯函数四态（阈值集中地）→ report（summary 只统计 source 实体；--no-redact TTY 二次确认）。退出码 0/1/2/3（fail/strict-degraded/用法或全无供应方/全 provider 失败）。重试只认网络错误，4xx/5xx 永不重试；每主机并发闸 4。esbuild ESM 输出两坑已踩平：CJS 依赖需 banner 注入 createRequire shim；commander 类被打包改名后 err.name 不可靠，按 err.code 'commander.*' 前缀判。测试 `pnpm --filter @zard-player/cli test`（假 CMS/m3u/WebDAV 本地服务，零联网；测试文件直调 runCli 必须自行 installNodePlatformHttp；**vitest 串行** `fileParallelism:false`——本机并发会静默丢测试文件且不报失败，`cli.yml` 另有「测试文件数守卫」）。
  - **`zplayer-mcp`（0.2.0，2026-12-12，标准 stdio MCP 服务）**：第二个 bundle `dist/mcp.js`（入口 `src/mcp-main.ts`，bin `zplayer-mcp`）。背景：WorkBuddy 连接器只对企业开发者开放创建/更新，所以改走标准 stdio MCP + npm 分发（全部依赖打进 bundle，发布包零运行时依赖，顺带消掉 `workspace:*`），用户在 WorkBuddy 自定义 MCP / CC Switch / Claude Code 里加一条配置（README 有通用 JSON 与 Windows `cmd /c` 写法）。三个只读工具 `probe_video_source` / `probe_live_source` / `check_subscription`（分页：`offset/limit` → `nextOffset`）——定义与实现唯一在 `src/mcp/tools.ts`（不依赖 SDK），`src/mcp/server.ts` 只做 SDK v2（`@modelcontextprotocol/server`）适配与 `instructions`，`callTool` 是唯一调用入口（入参校验 → 并发闸 → 处理函数，抛出的异常文本一律收口成已脱敏的 error）。**结构性隔离**：MCP 进程里没有 commander、没有任何写 stdout 的代码（stdout 是协议信道；只有显式 `--help`/`--version` 才写），日志一律 stderr；`build.mjs` 门禁③断言 MCP 产物不含 commander / CLI 子命令 / builtin 供应方（内置源包是私有清单，不进 MCP 包）。**地址门禁只在 MCP 进程装**（`src/platform/host-gate.ts`，CLI 不装——局域网 / 本机源 CLI 照常可探）：装在传输层而不是只校验工具入参，因为探测会顺着上游返回的地址继续请求（详情页、播放地址、频道流），那些地址由外部站点控制。两层：请求级 undici interceptor（协议 + 主机名字面量，`new URL` 归一化后的奇形回环如 `http://2130706433/`、`http://[::ffff:127.0.0.1]/` 都落在这层）+ 连接级 gated lookup（解析出的全部地址里有一个不在公网就拒绝，挡 DNS rebinding；重定向每一跳都再过 interceptor）。IPv4 取全保留段并集，198.18.0.0/15 单列 fake-ip；IPv6 按「2000::/3 之外一律非公网」再加 2001::/23 / 2002::/16 / 3fff::/20，映射 / 兼容 / NAT64 按内嵌 IPv4 判。工具层预检 `checkUrl` 用 `activeClassifier()`——与已装门禁同一判定器，预检放行的和门禁放行的才是同一批。**调用级截止**（`core/deadline.ts`）：`runWithDeadline` 用 AsyncLocalStorage 把信号传到请求层，`abortSignalFor` 在 `node-fetch-client` 两处 fetch 并入单请求超时；预算默认 = 上限 25s（多数客户端超时 30s）；客户端取消信号在 `extra.mcpReq.signal`，**不是** `extra.signal`。**出参唯一出口** `core/safe-output.ts`（`redactDeep`）：固定参数名 + userinfo 脱敏 → **URL 查询串整体丢弃**（凭据参数名枚举不完）→ 控制字符压平 → 限长，敏感键名整值打码；MCP 出参必须过它。**响应体上限只在 MCP 进程设**（`setMaxBodyBytes`，按解压后计 16 MiB；CLI 不设、行为不变）：URL 由模型给出，清单 / 订阅 / 播放页都整包读进内存，没上限时一个超大文件就能吃光进程内存。**精确上限在 `node-fetch-client` 的读体层**——`request()` 经 `boundedFetch()` 给响应体套计数流，content-length 声明超限不读直接失败，声明值不可信（gzip 炸弹靠解压后的计数兜）；错误是 `HttpError` kind `'body-too-large'`（shared `http-error.ts` 新增，刻意不归 network——同一个地址再拉一次还是这么大，不能重试）。**绕过 HttpClient 直接 `fetch` 的整包读取必须包 `boundedFetch()`**（目前两处：`probe/video.ts` 的 `resolveMediaFromPlayPage` 走 `fetchImpl` 注入缝、`doh.ts`；`test/body-limit.test.ts` 的播放页用例盯 video.ts 这处接线，去掉即红）。门禁 Agent 另有传输层兜底 `maxResponseBytes` 64 MiB（undici `maxResponseSize`），**只能兜底、不能代替精确上限**：Node 的 fetch 把超限错误包成通用 `TypeError: terminated`（认不出来，Node 20/22 实测）、按线路字节计（不计解压后的体积）、HTTP/2 连接不生效；精确上限必须小于兜底（有断言），否则分块传输先撞兜底、模型只看到「连接中断」。**fake-IP**：本机代理 TUN 模式下所有域名解析到 198.18/15，门禁全拒并在错误里提示加 `--dns`；`--dns` = `createDohLookup` 作门禁的内层 lookup + **DoH 端点主机名豁免地址校验**（不豁免则 fake-ip 网络下 DoH 永远起不来；端点来自命令行参数而非模型）。并发上限 2（超出立即回 `busy`，不排队）；`check_subscription` 被硬截止打断时靠 `collectObservations` 的 `onObservation` 落账保住已探部分。Skill：`skills/zplayer-source-check/SKILL.md`（Agent Skills 格式，frontmatter 是 WorkBuddy required 字段的超集，随包发布；**version 与 package.json 同步，`test/skill.test.ts` 有断言**）。验证：`node apps/cli/scripts/mcp-smoke.mjs`（构建产物走真实 stdio，零联网，已接 `cli.yml`）；CI 是 Node 20，改动 MCP 相关代码后本机用 Node 20 再跑一遍（全套用例 + 冒烟）。**找片扩展（2026-12-12，`docs/superpowers/{specs,plans}/2026-12-12-zplayer-mcp-find-and-play-*`）**：MCP 五个只读工具（新增 `search_video` / `check_my_sources`），另两个 CLI 子命令 `zplayer search` / `zplayer doctor`。shared 拆出 `video/cross-search.ts`（显式片单 + adapter 工厂入参，App 的 `useFilm` 转发并 re-export 四个接口与 `CROSS_SEARCH_MAX_TOTAL`）、`video/match-score.ts` + `video/utils/tmdb-keyword.ts`（零 barrel/store，cli-kit 可纯净引用；`useSourceSwitch`/`tmdb.ts` 原位置 re-export）；`cli-kit.ts` 加四行导出、`verify-cli-kit.mts` 必需名单同步。**片单三态**（`src/core/site-list.ts`）：桌面端在线 → 缓存 → CLI 订阅，客户端访问桌面端桥走 `node:http` 直连固定 `127.0.0.1:29070–29089`（MCP 地址门禁拦环回，不能用全局 fetch；`service` 标识防误认），`listOrigin`/`listFetchedAt` 如实反映来源，按 emby/drpy/停用/非公网分类跳过；builtin 供应方不静态 import 进 MCP（门禁③），CLI 子命令可经 `cliProviders` 注入。`src/core/title-groups.ts` 同名合并（片名归一 + 季 + 年份，繁简映射 + NFKC），`src/core/handles.ts` 句柄表约 10 分钟过期（按片+源维度，集号必须按原始位次解析）。**出参不含播放地址**，深链 `zplayer://open?id=…&site=…` 交付；skill 三份（`zplayer-source-check` / `zplayer-find` / `zplayer-setup`），`test/skill.test.ts` 遍历整个 `skills/` 目录。**本机播放器（批次 C）**：`zplayer play --site --id [--ep] [--lan]` 在 CLI 进程里跑桌面端的 `share-server.js`（纯 Node，经相对路径 `../../../desktop/electron/share-server.js` 打进 bundle；其 `cache-downloader`/`local-service-kit` 传递依赖零 electron），`options.host` 默认 `0.0.0.0` 保持桌面端行为，CLI 传 `127.0.0.1`（`--lan` 才开 `0.0.0.0`）；`requestResolve` 换成 Node 适配器链 `src/play/resolve-bridge.ts`（详情→线路→集→`getPlayUrl`→`resolveMediaFromPlayPage`，与 `probePlay` 同口径，按 shareId 注册上下文）。顺序必须 `start()` → `prepare()`。**`play_locally` MCP 工具（唯一非只读）**：handle + 集号 → `spawn(process.execPath, [cli.js, 'play', ...], { detached:true })` + `unref()` 独立子进程，MCP 退出后播放页仍活；从 stdout 抓本机 H5 选集页链接，按平台用 `explorer`/`open`/`xdg-open` 参数数组开浏览器（不经 shell）；进度经 `requestCmd` 写回 `cacheDir()/playback-progress.json`。每工具 annotations 如实标注（`play_locally` 的 `readOnlyHint:false`，其余只读）。**直播（第 3 步）**：`src/core/live-find.ts` 找台/节目单/回看，片单来自 CLI 直播订阅（`createSubscriptionProvider` + `mergePacks().live`），解析全走 cli-kit（M3U/DIYP/XMLTV/pako）；cli-kit 对两个同名 `parseXmltv`/`parseXmltvTime` 用显式具名导出解决歧义（稳健版 `parseEpgXmltv`、`decodeEpgText`、`parseEpg`、`renderCatchupUrl` 进 cli-kit），频道句柄 `c1` 进程内 30 分钟过期，裸流地址只放 `zplayer://play?url=` 交付深链、不进结构化字段；`catchup` 只对声明 catchup 模板的源生效，无模板如实拒绝。skill `zplayer-live`。**追更（第 5 步）**：`config/store.ts` 的 `watchlist.json`（siteId+videoId 定位，无播放地址）与 `cacheDir()/playback-progress.json`；`track_title` 是追更数据的唯一写入面（只在用户明确要求时调用），`check_updates` 逐个取详情比对集数，`continue_watching` 读回本机播放器进度；skill `zplayer-watchlist`。**桌面端助手接口（第 4 步）**：`assistant-bridge-service.js` 用 local-service-kit 账新增段 `assistantBridge: 28930–28949`，只绑 127.0.0.1 + Host 校验 + token 门控（`/health` 与 `/pair/request` 免 token）；配对经 `dialog.showMessageBox` 同意后下发 token，CLI 存 `configDir()/assistant-token.json`（POSIX 0600），`zplayer assistant status/revoke` 查看撤销。渲染层 `assistant/commands.ts` 挂 `window.__zpAssistantApi`（sources/search/open/share/history，四类片单不含凭据），main.js 用 `executeJavaScript` 调它——**不新增 legacy 事件通道**（平台类型注释禁止）。MCP `open_in_app` / `create_share_link` 走 `platform/assistant-client.ts` 的 `node:http` 直连固定端口（不能用全局 fetch，地址门禁拦环回）。插件桥 `POST /api/play` / `/api/collection` 按 `content-type: application/json` 收紧，堵住 `text/plain` 简单请求绕过预检触发副作用。Tauri 对齐后补。**找歌（第 6 步）**：shared 新增 `music/adapters/cli-adapters.ts`（纯工厂 + `runMusicSearch` 显式入参内核，带单平台超时与 `onPlatformDone`）和 `music/adapters/netease-device.ts`（`core/storage` 的 52 位 deviceId，兼容旧 pinia persist key）；原 `factory.ts` 与 pinia store 改为转发、App 行为不变。5 个 adapter + `base.ts` 的 `@zplayer/shared/core` barrel import 改成相对精确模块（`../../core/http` / `wbi-sign` / `types`），否则 gate-2 会拦 `abort-shim` / `persist-migrations`；对应两个单测的 `vi.mock` 同步改指向 `../../core/http`。CLI 注入 `core/storage` 的文件实现（configDir/platform-storage.json）保证 deviceId 跨会话稳定；`search_music` 只回元数据（无 url / 歌词），skills/zplayer-music。**找书（第 7 步）**：shared 新增 `novel/adapters/cli-search.ts`（`createNovelAdapters` 显式规则 + `runNovelSearch` 跨源并发/超时/熔断/合并纯内核）并把 `useNovel.ts` 的 `mergeSourceBooks`/`finalizeMergedResults`/标题清洗下沉、原位置 re-export 保持 App 行为不变；gate 的超时+会话熔断拆到零 store 的 `novel/utils/novel-source-kernel.ts`，健康门控仍读 Pinia。`adapters/utils.ts` 的 `@zplayer/shared/core` barrel import 改精确 `../../core/http`（否则 gate-2 拦 abort-shim/persist-migrations）。CLI 新增 `core/novel-find.ts`、`config/store.ts` 的 `novel-rules.json`（POSIX 0600，按 origin+LWW 去重，出参不回规则全文/Cookie）与 `zplayer novel source import|list|remove`；`search_reading` 只回书名/作者/来源/书 id/状态/最新章节，无阅读地址与正文，comic 分支原本明示第 8 步支持中；skills/zplayer-reading。**找漫画（第 8 步，收尾）**：shared 新增 `comic/adapters/cli-search.ts`（`createComicAdapters` 内置站 copymanga+rela 镜像 + 规则源、`runComicSearch` 跨源并发/超时/熔断/合并，`includeBuiltin:false` 供纯规则测试），合并键按书名+作者、`mergeComicItems`/`finalizeComicResults` 不与 novel 重名；gate 复用 `novel-source-kernel` 的纯 Map；`comic/adapters/utils.ts` 与 `sites/copymanga.ts` 的 `@zplayer/shared/core` barrel import 改精确 `../../core/http` / `../../../core/http`（否则 gate-2 拦 abort-shim/persist-migrations）。CLI 新增 `core/comic-find.ts`、`config/store.ts` 的 `comic-rules.json`（POSIX 0600，按 origin+LWW 去重，出参不回规则全文/Cookie）与 `zplayer comic source import|list|remove`；`search_reading` 的 `domain:'comic'` 分支出参 `comics[]`（无 sourceUrl / 图片 / 正文），工具总数仍 16；skills/zplayer-reading 补漫画部分。
- **`apps/e2e/`**（Playwright E2E，`@zplayer/e2e`，2026-11-07）— 浏览器级端到端测试，**独立管道 `pnpm test:e2e` 不进 `pnpm test` 默认门**。双 project：`desktop`（`_electron.launch` 直起 apps/desktop 构建产物——preload/IPC/主进程服务全真，`--user-data-dir` 临时 profile 既隔离又避开 `requestSingleInstanceLock`，主窗按「URL 含 index.html」识别以跳过 boot.html 闪屏与 pet/lyric 杂窗）+ `share-h5`（chromium 直开 share-server H5 页）。**零真实源纪律**：假 CMS（`lib/fake-cms-server.mjs`，node:http，端点契约对齐 t1 适配器——**`site.url` 是完整 API 端点而非主机名，种源必须带 `/vod` 路径**；`vod_play_url` 给直链 m3u8 走 t1 getPlayUrl fast path 免二次请求）+ share-server 注入假桥（照抄 `share-smoke.mjs:56-68` 注入面：fetchUpstream/resolveHostname/requestResolve/requestCmd；**上游 host 门禁拒环回/私有地址，分享 URL 必须用假 https 域名**）。断言纪律：只断媒体行为（`video.currentTime` 推进带容差 + localStorage `history` 落盘 + share 页 reload 续播），不做像素/快照断言；autoplay 兜底 = 静音 + play()。fixture：`fixtures/seg1.ts`（ffmpeg-static 生成的 1s 黑帧 h264 TS，6.8KB 入库；`gen-fixture.mjs` 删后重跑可重生成）+ m3u8 必须带 `#EXT-X-ENDLIST`（VOD 语义，缺了 hls.js 按 live 处理不推进）。关键缝：种源经 `executeJavaScript` 拿 `#app.__vue_app__...$pinia._s.get('site').importSites([...])`；进度断言读 `localStorage['history']`（Player.vue 直写无 IPC）。诊断脚本 `scripts/debug-search.mjs [detail|search]`（CMS 请求 + [ipc-fetch] 传输日志 + 页面状态三视图——排查 E2E 断言失败先跑它）。搜索 UI 状态机刻意不走 E2E（单/聚模式分支不可控，由 L2 组件测试 + shared 会话单测覆盖），黄金路径直连 `#/detail/<id>?site=<siteId>`。
- **`packages/shared/`**（mobile + desktop + tv 共享业务）— `core`（HTTP 抽象 + `setPlatformHttp` 注入点 + WBI 签名 + 通用工具）+ `video`（10 adapter + 5 store + 2 composable）+ `novel` / `comic` / `music` / `audio` / `live` / `sync` / `aggregate-plugin` / `weather` / `watch-room` / `danmaku` / `ai` / `pan` 等跨端模块（exports 全部指向 src 源码，三端直编免构建）。music/novel 旧记录「暂留 mobile」已过时——均已迁入 shared。
  - **`sync`（跨端云同步，2026-10 C14 收编）**：pull→merge→push 编排（`useSync.ts` 只留编排：push 哈希跳过/目录确认/串行队列/防抖，v2 快照格式不变）。**23 个同步域唯一事实源 = `domains.ts::SYNC_DOMAINS`**（16 集合 + 3 字符串数组 + 4 标量三类描述符），六处消费（快照导出/key 收集/标量时间戳/标量记录/增量合并/全量恢复）全部描述符驱动——**新增同步域 = SYNC_DOMAINS 加一条描述符，禁止在 useSync.ts 回填枚举**；标量 export 与 record 同源生成，adStripEnabled 漏记 recordSyncedScalars 导致「本地设置被远端静默回滚」的活 bug 已修（LWW 传播回归锁死）；site/novel-source 手写臂收编进 `mergeCollectionDetailed`（统计口径统一为墓碑过滤前写 key 计数）。**隐私红线唯一声明表 `SYNC_PRIVACY_EXCLUSIONS`**（emby/tvbox/torrent-search-history/pan；磁力源配置 2026-11-14 用户拍板进同步域，仅搜索历史仍排除），`__tests__/privacy-exclusion.test.ts` 三层断言（useSync 词面 / domains import 行 / 运行时域名单）——新敏感模块（凭据/订阅不出本机）在表里加一行即可，不要再散落 grep。
  - `pan`（网盘聚合搜索，pansou 协议）：client + store + usePanSearch，业务层三端可用、当前仅 desktop（`/pan` 路由 + 设置 pan 面板）引用。**契约以源码核对 + 实例实测为准**（2026-09-19）：/api/search 与 /api/check/links 成功响应是 `{code:0, message:"success", data:{...}}` 信封（README 扁平示例已过时）；`results` 带 omitempty（0 结果字段缺失须视为空数组）；异步插件模式首响应可能 results 空而 merged_by_type 已有链接（client 已做合成兜底）；/api/auth/login 成功响应是**扁平** `{token,...}`（不套信封）；鉴权 401 是 `{error, code:"AUTH_..."}` 形态；AUTH_ENABLED 随部署变化，一律以 /api/health 的 auth_enabled 探测为准。诊断脚本：`npx tsx packages/shared/scripts/pan-smoke.mts <baseURL>`。
  - **失效链接两级判定**（2026-09-20）：检测接口的 `uncertain` 是大杂烩（百度 need verify、123 响应解析失败、通用检测失败都算），**取消/过期的分享常落 uncertain 而非 bad**（实测：quark/uc/aliyun 的死链正确给 bad，百度给 uncertain 空 summary 或 need verify）。因此检测后做二级补判：① summary 含死亡关键词（取消/过期/不存在/失效/违规/删除/not found/deleted）直接判 bad；② 其余 uncertain 抓分享页 HTML 嗅探死亡标记（`sniffSharePageDead`，页面是服务端渲染的，百度取消的分享跳「页面不存在」错误页；存活标记优先防误杀），分批 5 并发渐进写 checkedStates，视图层据 bad 过滤展示。判不出保持 uncertain 照常展示（不误杀）。
  - **桌面端内置 pansou 服务**（开箱即用）：pansou 静态二进制（MIT）打进安装包 extraResources（`apps/desktop/resources/pansou/`，**二进制不入 git**（目录靠 README.md 占位保存在仓库），用 `node scripts/build-pansou.mjs [--all]` 构建——本机 Go ≥1.24 直编，无则 Docker golang:1.24 交叉编译（Docker 路径 GOPROXY 必须走 goproxy.cn，直连 proxy.golang.org 国内不通）；源码锁**完整** commit 6f4e09f5dd6b…（git fetch 不认短 SHA）；release CI 已在 `release.yml` 的 mac/win job 加 setup-go + 构建步骤，runner 无 Docker）。主进程 `electron/pan-service.js`：按需拉起（`zplayer:pan:ensure`，无入参），端口窗口 127.0.0.1:28888-28909 探测，**孤儿收养**（端口被占但 /api/health 健康则复用，应对崩溃残留）；`zplayer:pan:restart` 内部完成 stop → 等旧实例退出（收养实例无句柄，按端口 netstat/lsof 找 PID 终止）→ ensure 全流程；exit 监听带归属校验（旧进程迟到 exit 不清新实例状态）；will-quit 清理；渲染层 PanSearch 挂载时未配置或已是内置地址段则自动 ensure 刷新。execFile 起子进程（无 shell、无用户输入参与路径/端口）。
  - **`emby`（Emby/Jellyfin 客户端，2026-09-29 M1+M2）**：`src/emby` 四件套（types/client/store/composable）+ `video/adapters/emby.ts`（type `'emby'` Site，site.url=baseUrl、ext={serverId} 引用凭据）。认证双兼容（AuthenticateByName 双发 Pw/Password——Emby/Jellyfin 通吃）；**凭据（accessToken/userId）仅存本机 emby store、不进 useSync（隐私红线，测试有防回归断言），site 同步到别的设备后需在彼端自配服务器**；进度回传 `emby/progress.ts`（Playing/Progress 10s 节流/Stopped，会话凭据经 store resolver 重查），Player saveProgress/onUnmounted 按 site.type==='emby' 接线；PlaybackInfo 带 DeviceProfile（Electron video 支持面白名单，无 profile 则转码守卫永不触发）；DirectStream only（需转码明确报错）。契约基于官方文档形态（spec：docs/superpowers/specs/2026-09-29-emby-client-design.md），**待真实服务器实测校准**。源管理编辑对话框对 emby 源锁定 type/ext（设置→Emby 是唯一凭据管理入口）。
  - **`tvbox`（TVBox 配置导入）**：parse 映射器（纯函数）+ client + 订阅 store + useTvboxConfig，点播落 `site.importSites()`、直播落 `iptv.importSources()`（都按 id upsert，重复同步幂等），业务层三端可用、当前仅 desktop（设置页 `tvbox` 分区）引用。**契约以真实配置实测为准**（2026-09-27，qist/tvbox 两份真实配置）：type 3 drpy 源（api=`drpy*.min.js`+ext=脚本）是客户端引擎模式，**经本地引擎网关（`@/electron/drpy-gateway.js`，见下 drpy 条目）翻译 mac-JSON 后映射 t4-drpys**（`mapSiteToSite` 第 4 参 drpyGatewayUrl 就绪时：url=网关基址含 token、ext=脚本绝对地址——adapter 以 params.extend 回传，零改动）；网关未就绪时跳过并标注；`csp_` 前缀依赖远程 jar 引擎、嗅探类 type 3、type 4 一律跳过并标注原因（不引入任意代码执行）；t1/t0 采集源真实可用（量子/非凡实测十万级片库）；api/ext 字符串带 `;md5;<32hex>` 后缀须剥除；相对路径相对配置 URL 所在目录解析；lives 的 `epg` 含 `{name}` 模板不导入（与 x-tvg-url 语义不同）；多仓 = 顶层 `urls:[{url,name}]`。同步只增改不删（防误删用户源），映射收紧后的旧死源用「清源」按钮按 `tvbox_<订阅id>_` 前缀清理；订阅列表仅存本机不进 useSync（测试有防回归断言）。诊断脚本：`npx tsx packages/shared/scripts/tvbox-smoke.mts <配置文件|URL>`。
  - **`torrent-search` 网页源（纸鸢磁力规则引擎，2026-11-14）**：新增源 kind `'web'`——按 [kiteyuan/magnet-search（纸鸢磁力）](https://github.com/kiteyuan/magnet-search)规则抓取磁力站。引擎 `shared/torrent-search/web-rule.ts`：`%SearchKey%/%Page%` 模板 + GET/POST/payloadTemplate + headers 缺省补 Chrome UA；html（node-html-parser，listPointer CSS + itemFields src/action text/attr:*，相对 href 自动拼 baseURL）与 json（listPointer 点路径 + value）双解析；字段 `template` 后处理（`%value%` 原值 / `%btih%` 提取 infohash——32 位 hex 形态实为 base32，`base32ToHex` 还原）；两跳 nextStep 走 `resolveWebMagnet` **懒解析**（复制/下载时才抓详情页，不进搜索主链；MagnetSearch.vue 行卡 onCopy/onDownload 编排，resolvingKeys 行内 loading）。**规则清单不进公开仓库**：私有插件 zplayer-plugin `src/data/torrent/`（纸鸢磁力 2026-08-03 样本 31 条，原始 stepConfig 保真 + 包装 {id,name,enabled}）构建进 zplayer-aggregate.js → WebDAV → `applyAggregatePlugin` 的 `sources.torrent` 通道（toValidTorrentSource 校验 → `torrent-search store.importWebSources` 按 id upsert + **LWW（清单 builtAt vs 本地 updatedAt）**——插件重拉不回滚用户本地编辑/开关）。插件重发布 = 域名轮换的正解；手动导入走设置页「导入规则包」（parseRegularsJson，Date.now() 盖章）。源管理页重做为 Sources.vue 卡片家族（统计行 + 卡片网格 + 编辑对话框含规则 JSON 编辑 + 导入 modal）。**云同步**：`sync/domains.ts` 新 collection 域 `'torrent-search'`（listField 'sources'，只同步源配置；历史仍在排除表，module 改名 'torrent-search-history' pattern /searchHistory/）。中文资源结构性不足是已知边界（相关 folding 只兜零命中；关键词堆砌 spam 会通过，来源徽标可归属）。实测存活的中文源契约（2026-11-14）：磁力口袋 kd705.site（JSON：data.list[].hashInfo/torrentSize/createTime，`magnet:?xt=urn:btih:%value%` 拼装）、U9A9 u9a9.bond（HTML 列表直出磁力带 tr= tracker）；磁力狗 429 反爬、Seed8/BTFox 等域名死——死源靠设置页测试连接/错误 chip 如实暴露，改 baseURL 或插件更新应对。**已知边界（2026-11-14 审核登记）**：① headers 缺省 Chrome UA 在 Electron 渲染层 fetch 是静默 no-op（Chromium 丢弃 fetch 的 UA 头，crbug 571722；仅 Tauri 臂 http_fetch / host-policy ipc 域生效）——需要精确 UA 的规则将来走 ipc 通道，勿宣称已生效；② 「删源未及 push 同步 + 插件重拉同 id」窗口内删除会被插件复活（墓碑 push 时才推导；与 importSites 既有边界一致）；③ 域名轮换 = 新 id（slug 含域名）→ importWebSources 只增不删，旧域名死源会淤积，长期需类似 tvbox「清源」的前缀清理（未做）。
  - **`video/local-tvbox.ts`（本地 drpy 脚本扫描）**：`buildLocalTvboxSites` 的 `drpyGatewayUrl` 选项传入时 .js 脚本映射网关形态（ext=本地 tvbox-server URL）——2026-09-28 随 drpy 网关 M3 复活；旧形态（远程引擎+本地脚本）系客户端引擎模式错映射，从未出过数据，仅作网关不可用时的占位退路。
- **`packages/app-core/`**（desktop + tv 共享渲染层）— views（Home/Detail/Favorites/Live/LivePlayer）、components（VideoCard/SearchInput/TabBar/ToastHost…）、composables（useAudioEngine/useThemeColor/useThemeMode/useThemeOverrides）、uni-shim（nav/storage/ui 平台桥）、createDPlayerLoader、styles/tokens.css。exports 指向 src 源码；tv 的 vite 显式指定 `app-core/uno.config.ts`（UnoCSS 默认向上查找不进 packages/）。
- **`packages/m3u8-strip/`**（纯算法零依赖）— m3u8 广告过滤（stripM3u8Ads/defaultRewriteUri/extractHostname 等）。
- **`packages/desktop-ui/`**（desktop + tauri 双壳共享渲染层，2026-11-05 P1）— desktop 专属页面/组件/bootstrap（`createDesktopApp(platform)` 应用工厂 + `runDesktopBootstrap` 注入顺序红线：platform→http→storage）与强类型平台契约（`platform/types.ts` 的 DesktopPlatform：network/stream/window/novel/boot/updater/shortcuts/videoCache/legacy 九桥 + capabilities）。**边界（`pnpm verify:desktop-platform` 强制，已接根 test 管道）**：desktop-ui/shared/app-core 三条根禁止 `window.electronAPI` 与 `@tauri-apps/*`（测试与注释豁免）；唯一生产豁免 `apps/desktop/src/platform/electron.ts`（Electron 适配器，包装现有 IPC 通道与 payload 零改动 + IPC 错误映射 DesktopPlatformError）；legacy 通道面（`legacy.invoke/on` 通道白名单联合类型）仅承接 P1 存量高级服务，**新功能禁加 legacy 通道**（streamFetch→platform.stream、Edge TTS→`setEdgeTtsBridge` 显式注入、天气定位→shared HttpClient）。渲染层四入口（main/pet/lyric/boot）缩为薄启动文件，pet/lyric/boot 经 `startPetApp/startLyricApp/startBootApp(platform)` 显式平台入口。ADR 0004/0005。
- **`apps/desktop-tauri/`**（Tauri 核心壳，2026-11-06 P2；spec《Tauri 与 Electron 长期并存》§5）— 从 P0 探针壳升级为真实应用壳：`createDesktopApp(createTauriPlatform())` 消费同一份 desktop-ui。**TauriPlatform**（`src/platform/tauri.ts`）九桥齐：network→Rust `http_fetch`（etag/date 露出、arraybuffer→base64 与 ipc-fetch 语义对齐、64MiB 上限、全局 LazyLock Client）、window→自写 Rust 命令（maximize=toggle 与 Electron 对齐）+ Resized 去重事件、novel→appData/local-novels（bookId=16 位 hex 与 Electron LOCAL_NOVEL_ID_RE 对齐）、credentialStore→config-store JSON（原子写）、boot→no-op；updater/stream capability 关闭（P5/P6 对齐），shortcuts（P4 tauri-plugin-global-shortcut）/videoCache（P4 Rust cache_cmd.rs）已接线打开，**legacy 桩 invoke 必须 async reject**（sync throw 会绕过调用方 .catch 变未捕获异常——实测踩过）、on 对真实服务的事件源（global-shortcut:action/zplayer-cache:*）真订阅 listen、其余 no-op 订阅+warn。**forceNetworkBridge capability**（`capabilities.forceNetworkBridge`）：Tauri 无 ACAO 注入，http 层全量分流到平台网络桥（Electron 缺省 false 靠 session.webRequest）。**CSP 按 ADR 0004**（media-src blob: 等）；`decorations:false` + 顶栏 `data-tauri-drag-region`（Electron 侧惰性属性）对齐无边框形态。**CDP 调试端口只在 dev**：`tauri.dev.json` overlay + `tauri dev --config`（**与 tauri.conf.json 是手工同步对**，`--config` 对 windows 数组整体替换，改窗口属性两份必同改；发布构建零 CDP——ADR 0004 第 8 条）。发布门槛（ADR 0004 第 9 条，P4 已落地）：config_store 凭据 DPAPI 加密信封 `{v:1,enc:true,data}`（app_cmds.rs seal/unseal，明文旧档兼容、解密失败返「无配置」不崩、非 Windows 明文降级）、http 响应体上限窄化（HttpRequestOptions.maxBodyBytes：Rust 缺省 8MiB/硬顶 64MiB，EPG gz 显式 opt-in）、SettingsNav 死 section 按 capability 过滤（2026-11-21 设置整合后为 **tab 级**：SECTION_REQUIRES 只管独立项 shortcuts→globalShortcuts/cache→videoCache，hub 依赖在各 tab.requires 且 hub 任一 tab 可用则显示，SECTION_ALIASES 旧 id 永久解析到 hub+tab；唯一事实源在 views/settings-sections.ts）。`channel_speed_test` Rust 命令（DNS 判 IP 族 + Range 0-1 首字节延迟）对齐 Electron 测速语义。**P3 媒体资源桥（2026-11-07）**：Rust `zplayerstream` 流式协议（`src-tauri/src/stream_protocol.rs`，Windows 形态 `http://zplayerstream.localhost`；Range 透传/策略 Referer+UA 经查询参数注入（**JS 侧 host-policy 单一事实源**，Rust 不建第二份表）/64MiB 上限/m3u8 相对 URI 代理侧绝对化——**三重判定**（mpegurl CT / 路径级 .m3u8 大小写不敏感 / 首块 #EXTM3U 嗅探兜无后缀清单）且 **base=重定向后最终 URL**（签名 URL 302 常态）、改写过的清单不透传上游 Content-Length/Range（防 WebView2 按声明截断）；**UA 缺省补 Chrome UA**（reqwest 不发 UA 头，m.lrts.me 500 教训同源））；`media-bridge.ts::buildStreamProxyUrl`（幂等守卫 + host-policy 查 Referer/UA）→ `AppPlatformConfig.mediaStreamUrl`（**forceNetworkBridge 壳限定注入**，Electron/TV 缺省 undefined=纯 no-op）；app-core createDPlayerLoader 动态子类包 `load()` 三处覆盖（loader/fLoader/**pLoader**——广告过滤原样在链上）+ **hls config loader 三键条件展开**（显式 `undefined` 键会被 hls.js mergeConfig 逐键覆盖默认 loader——Electron/TV 主链首分片 `new undefined()` 崩，P3 审计抓到的 P0）；LivePlayer/MiniVideoPlayer 同缝过桥；**P4 探测下沉**：DesktopNetworkBridge.probeFetch 唯一缝（Electron 臂=渲染层 fetch readPrefix（utils/probe-fetch.ts，三处 readPrefix 实现收编）、Tauri 臂=http_fetch `max_read_bytes` 前缀模式 + `cancel_key`（tokio Notify 竞速，http_fetch_cancel 命令）+ final_url/bytes_read 回传），channel-probe-transport/quality-probe 双壳统一经 createDesktopApp 注入（Tauri 解锁 Live 探活/H.265 徽标/画质徽标）；AI streamRequest 按 legacyServices 门控注入（「未注入」shared/ai 才自动降级非流式，「注入后返回 undefined」是硬失败）。**P4 videoCache 桥（2026-11-10）**：Rust cache_cmd/cache_fs/cache_protocol 三件套（16 通道：fs 原子写/穿越守卫/scan-metas/export staging/磁盘/下载器 .part 断点续传+空闲超时+SSRF 拒绝+256KB 进度+token 取消/mp4 导出 ffmpeg exe→PATH 定位+rfd 对话框；zplayercache 协议 Windows 形态 `http://zplayercache.localhost`：Range 206+MIME+ACAO+64MiB）；tauri.ts legacy 桥部分实现（zplayer-cache:* 16 通道映射 + download-progress/mp4:* 事件 listen，其余通道仍 reject）；fs-adapter headContentType 改 probeFetch（Tauri CORS 死结解除）、downloadBinary 注入 host-policy 补头（**buildResourceHeaders 收编 host-policy.js 唯一实现**，cache-downloader.js 改 import——Rust 不建第二份表红线）、toFileUrl 双形态（Electron `zplayer-cache://local/` / Tauri `http://zplayercache.localhost/`，消费面 4 处自动获得对应形态）；createDesktopApp 缓存入口门控改判 videoCache capability（不再搭车 legacyServices）。**P5.1 多窗口域（2026-11-11）**：Rust `multiwindow_cmd.rs`（pet/lyric/reader 三窗按需管理对齐 main.js + pet-state.json 位置持久化 + 托盘 TrayIconBuilder + Boss Key Alt+` 独立注册 + boot 双条件状态机 mainReady×splashDone+8s watchdog + pet-bridge eval_with_callback 单跳直拿 Promise 结果——主窗渲染层零改动）+ single-instance（deep-link feature，**Builder 链最前**）+ deep-link 插件（schemes `zplayer-tauri://` spec L99 红线，dev 态运行时 register，macOS 打包后测欠账）+ `RunEvent::ExitRequested` pet 保活常驻；capability 加 **multiWindow 位**（P5 门控翻转策略=每批一专用位，`legacyServices||multiWindow` 双条件），App.vue/createDesktopApp/lyric 链四处门控扩位。**三条真机实证红线**：①WebView2 同进程所有窗共享 environment options——`additionalBrowserArgs` 逐窗必须完全一致（dev=main/boot/运行期三处 + `multiwindow_cmd.rs DEV_BROWSER_ARGS` 常量「与 tauri.dev.json 手工同步」第三处，缺一处即 0x8007139F）；②Tauri 2.12 同步命令在主线程 IPC handler 内联执行——**建窗命令必须 `#[tauri::command(async)]`**（否则 WebviewWindowBuilder::build 死锁在自己的事件循环上）；③shortcuts_cmd 刻意不用 unregister_all（Boss Key 同插件共存，管理集逐键 unregister）。验收 8/8 探针全过（探针脚本在仓库外 `D:\wlsk\.zp-tauri-verify\p51-acceptance-probe.mjs`，P5.2 前补验 music-state 跨窗 storage 事件与 pet-bridge eval 真链两盲区）；人工项：托盘菜单；登记项：pet 首建位置不落盘（set_position 先于 Moved hook）、Boss Key 无 mute API（视频不静音，pauseAll 兜底）、深链 macOS/生产 registration 待打包方案、reader target=_blank 静默拒绝（外开走 open_external 管线）、Boss Key 注册失败两壳均静默（spec L222 残留面，P5.3 冲突治理）。
- **desktop → 浏览器插件源同步桥**（`apps/desktop/electron/extension-bridge-service.js`，2026-10-24）：zplayer 浏览器插件（apps/extension）「一键同步桌面源」的本机通道。**推送缓存模型**——渲染层 watch site store（deep）+ 启动即推 `zplayer:ext-bridge:sites:set`（main.js 顶层同步注册 handler，先落缓存不丢推送；HTTP ensure 在 app ready），主进程缓存快照经只读 GET `/health`（带 `service:'zplayer-ext-bridge'` 标识，插件探测认别面）+ `/api/sites` 吐出。端口窗口 29070-29089（pan 28888-28909 / drpy 28910-28929 / local-media 29010-29029 / webdav 29030-29049 / share 29050-29069 之后），只绑 127.0.0.1，刻意无 token。**PNA 同意头是硬前提（2026-10-24 真链路验证）**：扩展 SW fetch `http://127.0.0.1` 要过浏览器本机访问检查——服务必须对 OPTIONS 预检与 GET 响应回 `Access-Control-Allow-Private-Network/-Local-Network-Access: true`（ACAO 只回显 chrome-extension:// origin，普通网站拿不到 ACAO 读不走数据），无头服务会被拦在门外。真浏览器验证工具 `npx tsx apps/extension/scripts/win-cdp-sync-probe.mts [chromePath]`（CDP 开真 options 页跑真消息链路；**坑：profile 里有 Chrome 内置扩展的 thunk.js/background.js SW，必须按 `service-worker-loader.js` 脚本名认目标，抓错扩展会得出整套假结论——2026-10-24 实际发生过**）；Chrome for Testing 缓存在 D:\wlsk\.zp-ext-smoke\chrome。剪贴板兜底（桌面「设置→浏览器插件→复制源清单」→ 插件 JSON 导入粘贴，parsePastedJson 现成管线）覆盖个别浏览器版本仍拦的场景。插件侧两层存储不变：本地层 `zplayer:sites`（options 编辑面唯一写入面）+ 桌面层 `zplayer:desktop-sites`（同步整层替换），`loadSites()` 合并（本地优先）；**options 编辑面只用 `loadLocalSites`，绝不把合并列表写回本地层**（测试有断言）。同步过滤面（`mapDesktopSitesPayload`）：emby 跳过（凭据只在桌面端）/桌面停用跳过/非 http(s)/未知 type；t4-drpys 收但依赖桌面网关在线。插件两入口共用 SW 消息 `{type:'sync-desktop-sites'}`（options section + 接管覆盖层候选 0 空态按钮——同步成功后 `wireTakeoverPort()` 原地重连重跑，绝不走 destroy/onDestroyed 链）；失败文案如实指引剪贴板兜底。**后补行为（2026-10-25）**：① `/api/sites` 双保险——优先按需拉渲染层（`window.__zpSitesProvider`（src/main.js 注册）← executeJavaScript，3s 超时），推送缓存降级兜底（`isLoading()` 被子资源污染、渲染层会话早于推送代码等形态都不再致命）；② `mergeSites` 双键去重（id + `url|type` 尾斜杠归一）——粘贴/TVBox/桌面同步三路来源会把同一端点带成 2-3 份不同 id 条目，只按 id 去重会让搜索端点翻倍；③ 聚合搜索**逐源 5s 死线**（超时只丢该源保其余；全局超时全弃的旧语义在 32 真源下把快源结果清零，爱奇艺真页复现）+ 接管**渐进式选优**（autoSelect 不再等全量搜索：逐源落定立刻打分广播候选，精确命中立即开试、非精确给 700ms 宽限窗让快源一起到位，尝试与搜索并行、后到结果实时补进候选列表——首播从 ~9s 压到 ~3s）；④ **zplayer:// 冷启动深链拉模型**——Windows 首实例 argv 的 URL 主进程只暂存（`pendingDeepLinkUrl`），渲染层 App.vue onMounted 主动 `invoke('zplayer:deep-link:take')` 拉取（推模型在冷启动 did-finish-load 时序下丢消息），second-instance 热路径按主框是否加载完成（`isLoadingMainFrame`，`ensureMainWindow` 已修）决定直推或转暂存；`registerDeepLink` dev 态必须 `path.resolve(argv[1])`（相对路径 `.` 在协议唤起时 CWD=system32 → "Unable to find Electron app"）。
- **desktop drpy 本地引擎网关**（`apps/desktop/electron/drpy-gateway.js` + `drpy-sandbox.cjs` + `drpy-shell.cjs`，2026-09-28 M1-M3）：drpy 客户端引擎源的本地执行器——每源脚本一个 utilityProcess 沙箱（node 测试路径走 spawn+ipc），主进程 HTTP 网关把 T4DrpysAdapter 的 mac-JSON 请求翻译成引擎调用（端口窗口 28910-28929；**token+端口双持久化**于 cacheDir/drpy-engine/gateway-{token,port}.txt——site.url 内嵌两者跨重启稳定，扫描优先试持久化端口；in-process server 无孤儿，pendingEnsure 并发去重照 pan-service）。壳子注入面（实测锁定）：`req`（同步 curl，GET 重试×3）/`fetch`（**必须覆盖 Node 异步全局**）/`pdfh/pdfa/pd`（cheerio 实现 && 链规则，末段=提取键）/`urljoin`；其余 log/print/模板/加密引擎自带勿重复注入。安全：token 鉴权（timingSafeEqual，`/health` 豁免）/会话池 LRU6/调用 20s 超时击杀/engine 参数 https 白名单；引擎缓存 sha256 键目录 + 相对 import 兄弟文件自动补拉（下载用异步 curl——Node fetch undici 走 IPv6 优先撞坏 IPv6）。`.cjs` 沙箱文件靠 vite copyPreloadPlugin 进 dist-electron（不进 Rollup bundle）。adapter 侧：T4DrpysAdapter 全请求走 45s 超时（冷启动首请求要下载引擎+起沙箱）+ 403 转语义化错误（否则静默空源）。验收：`node apps/desktop/scripts/drpy-gateway-test.mjs`（15 断言）+ `npx tsx apps/desktop/scripts/drpy-m3-e2e.mjs`（9 断言端到端）。M1-M3 全记录见 `docs/superpowers/specs/2026-09-27-drpy-engine-executor-design.md` §10-14。

无后端，无预置数据源；公开仓库不包含源清单，源由用户手动添加或由私有聚合插件导入。

### 数据流

```
Site（Pinia store, @zplayer/shared/video）
  → createAdapter(site) → ICmsAdapter
  → HttpClient（@zplayer/shared/core 接口）
  → setPlatformHttp 注入的实现（mobile UniHttpClient / desktop FetchHttpClient / tv TvHttpClient）
  → CMS API
```

- **`packages/shared/src/video/stores/site.ts`** — 管理 `Site[]`（id、name、url、type、enabled、ext）。启动时 `sites` 为空，公开仓库不内置默认源；源由用户手动添加或由私有 `zplayer-plugin` 写入。`currentSite` 计算属性驱动全局数据加载。
- **`packages/shared/src/video/adapters/factory.ts`** — 根据 `site.type` 分发创建适配器实例（`t0`~`t4` + `bilibili` 共 8 种）。所有适配器实现 `ICmsAdapter` 接口（`getCategories`、`getVideoList`、`getVideoDetail`、`getPlayUrl`、`search`）。
- **`packages/shared/src/core/http.ts`** — `HttpClient` **接口** + `setPlatformHttp(impl)` 注入点 + 兼容旧 API（`useHttpClient`/`http`/`proxyUrl`/`proxyResourceUrl`）。adapter 进 shared 后不改业务逻辑，通过注入的 impl 访问各端传输层。
- **`apps/mobile/src/api/http.ts`** — mobile 端 HttpClient 实现：`UniHttpClient`（`uni.request` 包装，implements shared 接口）+ `proxyUrl`（H5 走 `/__proxy/` 代理绕 CORS，APP 原样返回）。`apps/mobile/src/main.ts` 模块顶层调 `setPlatformHttp({ client: new UniHttpClient(), proxyUrl, proxyResourceUrl })` 注入。
- **`apps/desktop/src/api/http.ts`** — desktop 端 HttpClient 实现：`FetchHttpClient`（fetch 包装，Electron 完整 Chromium 无 CORS/ATS 直连）+ `proxyUrl`（原样返回）。`apps/desktop/src/main.js` 模块顶层调 `setPlatformHttp(...)` 注入。
- 所有适配器必须用 `proxyUrl`（从 `@zplayer/shared/core` 或各端 `@/api/http` re-export 导入），不得自建本地副本。
- **HTTP `responseType`（2026-10-23 LibreTV 批次 A1）**：`HttpRequestOptions.responseType?: 'text' | 'arraybuffer'`（默认 text 走既有 JSON/文本嗅探）。arraybuffer 时各端 data 形态不同——mobile `uni.request`/plusXhr 回 ArrayBuffer、desktop 渲染层 fetch 与 TV 浏览器 dev 回 `new Uint8Array(arrayBuffer())`、desktop IPC 与 TV CapacitorHttp 原生层回 base64（两端各自 `base64ToBytes` 还原成 Uint8Array）——**调用方一律经 `decodeEpgText`（shared/live/xmltvParser）统一解码**，不要自己 sniff。唯一消费方是 EPG `.xml.gz`（epg store 按 `/\.gz([?#]|$)/` 判断走二进制）；普通 XML 保留文本路径（desktop IPC 的 GBK 探测在文本路径里）。mobile H5 dev 的 `/__proxy/` 对非 m3u8 响应流式透传原始字节，gz 不会被破坏。
- **EPG gzip（2026-10-23 批次 A1）**：`xmltvParser.ts::decodeEpgText(input: string | ArrayBuffer | Uint8Array)` 是 EPG 载荷唯一解码入口——`1f 8b` 魔数 → pako `ungzip`（shared 既有依赖，node:zlib/DecompressionStream 是服务端/平台专属不采用），坏 gz 按明文兜底不抛；非 gz 字节按 UTF-8 解码（TextDecoder 缺失时手写兜底）。`parseXmltv`/`parseEpg`/`parseEpgChannelNames` 全部吃 `EpgPayload`。同一份 store 拉取请**先 `decodeEpgText` 一次再喂两个解析器**（几十 MB 的 gz 不解两遍）。实体解码补齐：数字实体（`&#123;`/`&#x1F;`，畸形码点丢成空串不抛 RangeError）+ CDATA 标题。刻意不抄 LibreTV 的「只留未来 24h」——zplayer 有 catchup 回看要保留过去节目。
- **线路智能默认 + 备注归一（2026-10-23 批次 A2/A3）**：`video/utils/pick-flag.ts::pickPreferredFlagIndex(playUrls)` 唯一口径——优先含 `.m3u8` 直链（大小写不敏感、判 query/hash 边界、只看上游原始 URL 不看代理包装）的线路，否则 0。消费方 = app-core Detail 默认线路 + `useSourceSwitch.loadSwitchTarget` 的 flagIndex（历史/?flag= 显式线路仍优先）。**flagIndex 消费方三端各自对齐**（审查修复）：desktop/mobile Player 直接 `playUrls[flagIndex]`；TV routes 契约按 flag 名 `findIndex` 定位线路再钳位集号（`apps/tv/src/views/Player.vue` 换源段）——集数对齐的线路 ≠ 播放线路会在多线路源错集，勿改回硬编码 0。`useSharePoster.ts:382` 仍是「第一条非空」（范围外，待批次 C/D 对齐）。`video/utils/remarks.ts::formatRemarks/compactRemarks/inferGroupRemarks` 三函数——vod_remarks 三态归一（全N集/更新至N集/已完结，幂等，「剧终」不单认「终」防「终极版」误判）；消费方 = VideoCard 角标 + Detail 头部 pill + 批次 C 换源候选行；非集数备注（HD国语/日期/大小）原样返回。与 title-normalize / cleanTmdbKeyword 刻意不合并（搜索清洗 vs 展示归一，用途不同）。
- **音量记忆（2026-10-23 批次 A4，desktop）**：playerStore `volume`（默认 0.7 = createDPlayerLoader baseOptions 硬编码值）是唯一事实源。**DPlayer 1.27.1 恢复坑（min.js 实证）**：构造时 Settings.init 读 `localStorage['dplayer-volume']` 且存在即**覆盖 `options.volume`**；方向键/遥控改 `video.volume` 又不经过 DPlayer 的持久化路径——所以 Player.vue 在 extendOptions 里先 `seedDPlayerVolume()`（老 key 有值 → 采纳进 store 一次性迁移；无值 → 用 store 播种）再注入 option，`onMetadata` 挂 `volumechange` 节流双写（store + 镜像 DPlayer key，MiniVideoPlayer 切窗交接也读该 key）。**防抖竞态**（审查修复）：400ms 防抖未落时切集/换源/卸载会丢本集音量——`destroyPlayer` 首行 `flushVolumePersist()`（必须在尾部 `videoEl.value = null` 之前）。**刻意不进 SYNC_DOMAINS**（音量设备相关，domains.ts 有登记注释）；TV 走 loader 默认值不接。
- **收藏海报自愈链 + 字节快照（2026-11-21）**：收藏/历史 pic 是收藏/播放时刻的 URL 快照，非凡系图床整域轮换（`core/pic-host-fix.ts` 渲染期改写只救域名级）或清文件（路径级过期）后必然碎图。三层防线：**L1 自愈链** `video/poster-heal.ts::healVideoPic(siteId, vodId)`（决策层唯一编排，不碰 store/桥——写回由调用方做）：single-flight（`core/concurrency.ts::createSingleFlight`）+ 条目负缓存 10min + **站点级负缓存 5min**（防死站点 N 卡各打一次详情）+ 8s 死线 + 并发闸 4；**L2 字节快照** `desktop-ui/utils/poster-snapshot.ts::createPosterSnapshotBridge`（AppPlatformConfig.poster 缝，`capabilities.videoCache` 门控；TV/mobile 不注入 → 自愈链退化为纯网络 heal）：路径 `zplayer-cache/posters/<fnv1a64(siteId:vodId)>/poster.jpg`（dir-per-key 走现成 removeDirRecursively、固定文件名免索引文件；MIME 声明 image/jpeg 对 png/webp 字节无害——Chromium img 按魔数解码），全部经 `getVideoCachePlatform().fsIo` 16 通道复用**零新增 IPC/零主进程代码**，save 走 `downloadBinary`（fixVodPicHost 归一化 + host-policy 头 + SSRF 防护内建）；**L3 域名改写**已有（pic-host-fix）。展示优先级 = 快照 → 网络（imageUrl 含 fixVodPicHost）→ heal 换新 → 占位图；捕获点 = 收藏/历史卡 `@load`（网络图加载成功即快照，越用越免疫）+ Detail.vue loadDetail 后被动回写（updateFavoritePic/updateHistoryPic + save）；**background-image 没有 @error 通路**，Favorites.vue 海报已改 `<img>`（object-fit cover 视觉等价）。`updateFavoritePic` **不动 addedAt**（sync 域 ts=addedAt，纯 pic 更新不引发 LWW 竞争，两端短暂不一致由自愈链收敛）。**红线**：cache-fs.js `CACHE_EXPORT_SCOPES.video.excludeDirs` 与 cache_fs.rs ExportScope 镜像表都含 `'posters'`（导出视频缓存不携带海报快照，两侧必同改）；resolveSnapshot 未命中**不写负缓存**（会挡住 @load 的 save 补快照——负缓存只归 save 失败）。mobile 收藏页同病但独立页面，本批未接（shared 逻辑就绪，后续加 @error handler 即可）。测试：poster-heal 7 + store patch 4 + poster-snapshot 6 + 两壳 export scope 排除断言。
- **跨源聚合搜索引擎（2026-10-23 批次 B 重写，`video/composables/useFilm.ts`）**：`crossSourceSearch(kw, opts?)` 签名兼容（不传 opts 的 mobile/TV 行为变化 = 不再一慢全空）。单源流程 = 第一页读 pageCount → 并行抓 `min(pageCount, 3)` 页（单页失败只丢该页，**死线触发保留已完成页的部分结果**——`ok:false, timedOut:true, list:到手多少给多少`，不整源连坐）→ 源内去重 → 相关性过滤（site.type 白名单 `RELEVANCE_FILTER_TYPES`：仅 t0/t1/t3-appys-v2/t4-*；bilibili/emby/t3-alist 不过滤防误杀）→ 每源截 60；逐源 `Promise.race` 死线默认 10s（`SourceSearchOutcome.timedOut` 区分慢≠失败）；聚合 = 精确优先排序（`sortSearchResults`）→ 截断 `CROSS_SEARCH_MAX_TOTAL=300`。**single-flight 红线**（`inflightRounds` 手写，不用 createSingleFlight；**flight key = `kw::relevance`**，同词不同口径不打同一轮）：① `onSource`/`onSummary` 回调**只归当轮发起方**（runRound 只认发起方 opts，跟随者无入口传回调）；② `signal`/提前返回**不进网络轮次**（发起方 abort 只结束自己的等待、拿已完成并集快照返回，轮次跑完全程供跟随者；跟随者自带更宽兜底超时防搭上僵尸轮次挂死）；③ `perSourceTimeoutMs` 是网络轮次固有参数跟发起方走（跟随者的不生效）。**换源链必须传 `relevance: 'off'`**（useSourceSwitch.searchAlternatives 已接线）：搜索侧「宁空勿错」会滤掉带季数/年份后缀的候选，换源宁滥勿缺靠打分器兜底。**搜索页编排唯一实现 = 跨源搜索会话 `video/composables/use-cross-search-session.ts`**（N1 收编，2026-10-25）：onSource 驱动 merge+重排、状态条 X/Y 就绪+失败源 ↻ 重试（不走 flight）、`AbortController` 兼代际 token（旧轮 onSource/await 续体/finally 三处校验，session 自守卫不依赖引擎 signal 门控——B1/R2）、重试成果在主轮终值到达时按源保护（R1）、300 截断提示；三端搜索页（desktop/mobile/TV）只留渲染 + 视图关注点（searched 标记、B2 单源列表遮蔽清理、单/聚 loading 合流 isLoading），mobile/TV 旧换词 seq 守卫已删、随会话免费获得渐进上屏；engine 注入缝供单测换桩（10 用例锁 B1/R1/R2/abort/reset）。相关性纯函数唯一实现 `video/utils/search-relevance.ts`（normalizeSearchTitle/parseSeasonSuffix 两侧不对称：查询侧「庆余年2」无空格认季、标题侧须有空格防「电影2」误判；数字完整命中防第 2 季配 12；多词 AND）——与 title-normalize/cleanTmdbKeyword 刻意不合并（AGENTS 已登记）。已知备忘：300 截断发生在换源打分之前（极端满页可挤掉高分候选，净影响为增）；bilibili pageCount 可 >1，多页会每次多打 2 个 wbi 签名请求。
- **换源测速 + 画质徽标（2026-10-23 批次 C）**：`useSourceSwitch.measureCandidates(candidates, {concurrency=4, signal})`（并发 `parallelWithLimit`；计时口径 = `getVideoDetail` 耗时，LibreTV 同款）产出 `{ok, ms, episodes, playUrl}`（playUrl = 智能默认线路首集地址，供画质探测复用不重复拉详情）；`sortCandidatesBySpeed` 纯函数排序：ok 按 ms 升序 → 失败有集数垫底（仍可切）→ 其余最后。画质纯函数唯一实现 `video/quality.ts`：`parseBestHeight`（master STREAM-INF **按短边**取值——采集站常宽高写反；只有 BANDWIDTH 按码率分层反推 `inferHeightFromBitrate`）/ `qualityLabel`（15% 容差，1040/960 算 1080P）/ `mergeQualityEntries` 三规则（**play>probe、play 间取 max（防 ABR 起播低档低估）、明确档位不被测不出/失败抹掉**）/ 双 TTL（成功与「未知」30 天、失败 2 分钟——「测不出」是要缓存的结论）/ LRU 上限 400 / `describeQualityBadge` 徽标四态（数值/探测中/未知灰不可点/未测到琥珀可点重试，失败原因短标签）。缓存 store `video/stores/video-quality.ts`（键 `siteId:vodId`，**刻意不进 SYNC_DOMAINS**——设备无关流信息，domains.ts 有登记）。**探测器在渲染层** `apps/desktop/src/utils/quality-probe.ts`：m3u8 头 64KB 原生 fetch（`Range` + body reader 读够即 cancel，与 hls.js loader 同连接形态，**不经 shared HttpClient 整包抽象**——拿不到分片前缀语义）；`#EXTM3U` 内容嗅探（share/<hex> 播放页 HTML 判 error）+ BOM 剥离；直链短路判「未知」不发请求；8s 死线；防盗链 403 如实上报（走 ipc-fetch 注 UA/Referer 留实测评估）。TV 接入时下沉 app-core 同一实现。播放实测回写 `bindPlaybackQuality`（loadedmetadata + resize → videoHeight → `from:'play'`；换源后 ctx 动态取 currentSiteId）。**面板编排唯一实现** `apps/desktop/src/composables/useSourceSwitchPanel.ts`（searching→testing→done 三阶段、只对测速 ok 的候选补探画质、单源重测/徽标重试、**dispose/重搜统一中止主轮 + retest/retryQuality 的局部 controller**（`extraAborts` 集合，审查 R1——dispose 契约不能只管主轮）、失败条目（2 分钟短 TTL）允许重探而成功/未知长结论不白探（审查 S1）），`SourceSwitchModal.vue` 纯渲染（选中态绑 `candidateKey` 稳定 key，勿绑下标——测速重排会指错）。**year 打分链路**（审查 R2，批次 A 遗留死代码激活）：Detail.goPlay → Player `?year=` query → 面板 `:year` → scoreVideoMatch 年份 +15；换源后 filmYear 跟 target.detail 更新；历史页/小窗等入口无 year 时缺省不加分。三端候选行备注统一 `compactRemarks(c.video.last || c.video.note)`（**adapter 从不填 note，只填 last**——旧代码显示 note 恒空是存量 bug）。SPS 分片下沉解析（单码率源挖分辨率）二级后置，单码率如实「未知」。
- **播放错误自动恢复链（2026-10-23 批次 D）**：决策器唯一实现 `video/playback-recovery.ts`（`PlaybackRecovery` 类，**只做决策不碰 hls 实例**——网络错误指数退避 800ms×2 上限 8s 最多 3 次后 startLoad；mediaError 第 1 次 recoverMediaError 第 2 次追加 swapAudioCodec 最多 2 次；硬失败表 `manifestParsingError/manifestIncompatibleCodecsError/levelEmptyError` 直换源，**manifestLoadError/TimeOut 不在表内**——网络抖动值得退避；`markHealthy`（FRAG_LOADED）清零计数但动作后 3s 静默窗内的成功不算；`schedule` 统一管定时器、`dispose` 全取消；`describeHlsError` 人话文案表）。`createDPlayerLoader` 扩展注入（`onFatalError` 原签名保留给非 hls 路径）：`onHlsError(detail, actions)`——`actions = {startLoad(delayMs), recoverMedia(swapAudio)}` **hls 实例不外泄**、内部沿用过期会话守卫（destroyed/实例已替换的迟到动作静默丢弃）；`onHealthy(kind)`——`frag-loaded`（取回，清计数）与 `frag-buffered`（**真正进 MSE buffer，「黑屏有声」假死判愈的唯一信号**，playing 不算数）区分。编排层 `app-core/composables/usePlaybackRecovery.ts`（desktop/TV 共用，exports 已注册）：retry/recover-media 直接执行 + hint（过程性提示）；switch-source = **自动换源只一次**（防风暴）——起播阶段失败走终态遮罩、播放已开始走 `deps.autoSwitchSource`（换过仍失败回终态）；阻断态（**观影室跟随房主 / DLNA 投屏 `castActiveControl` 非空——投屏换的是本地播放器电视不跟随**）提示原因后回终态。desktop Player：`autoSwitchSource` 取匹配分第一候选（批次 C 测速结果随面板生命周期，自动链等不起）、成败按「currentSiteId 是否真切换」判定（handleSwitchSource 失败不 throw）；TV 只接 retry/recover-media（switch-source 落 `handlePlaybackFailure` 自动切线路 = TV 的换源形态）。**生命周期**：zplayer 换集/换源重建 loader，`bindSession()`（initPlayer 成功后）= 旧定时器作废 + 计数归零 + 换源额度重置，`dispose()` 在 destroyPlayer。m3u8-strip 校核（红线内只核对）：stripM3u8Ads 只删 EXTINF+URL 行对（KEY/MAP tag 保留）、DISC 只删随广告块失效的区间内标记（正常内容边界保留）——LibreTV 两条教训 zplayer 均已满足，算法零改动。
- **搜索自动停用阶梯（2026-10-27 批次 E）**：纯函数唯一实现 `core/source-health.ts`——`applySearchOutcome(record, ok, now)`（不 mutate、泛型保留域字段）/ `isSourceSearchDisabled`（懒判定：停用到期或 >7 天未参与搜索连惩罚一并作废——含长期停用，永久停用源靠这个拿回重新证明机会）/ `describeSourceDisable`（恢复文案）。语义（LibreTV store.ts 同款）：连续失败 ≥2（SOURCE_SEARCH_FAIL_THRESHOLD）→ 停用；阶梯 [30min, 24h]，第 3 次 SOURCE_SEARCH_DISABLED_PERMANENT（=Number.MAX_SAFE_INTEGER，JSON 持久化安全）；**成功一次降一级而非清零**；停用期到期后失败从 1 重计（打断连续性）；不改 site.enabled（勾选意图保留，只做搜索参与过滤）。阶梯字段（failStreak/disableLevel/disabledUntil/lastOutcomeAt）直接挂在 `SiteHealth` 上（同记录不同字段，老记录缺字段=未记录，三端 store id 零迁移）。**接线全部在 desktop**：`crossSourceSearch`/`searchAlternatives` 增可选 `recordHealth`（轮次收尾一次性交付全部 outcomes，只归发起方）与 `siteFilter`（**进 flight key**——kw::relevance[::filtered]，带过滤轮次与全量轮次结果集不同不能搭车）；mobile/TV 不传两参数行为零变化（红线）。`createSiteHealthChecker` 增 opts.mergeRecord（写入前与旧记录合并，desktop 传保阶梯字段的实现——能力探测否则会整体覆盖把阶梯抹掉；其余域不传=原行为）。桌面编排在 `composables/useSiteHealth.ts`（recordSearchOutcomes 返回本次新停用源供分级 toast / restoreSource=清记录）。UI：Search.vue 状态条「N 源已自动停用」+ **N1 收编后接线走 `use-cross-search-session` 的 siteFilter/recordHealth/listSites 三注入缝**（desktop 传、mobile/TV 缺省零变化；recordHealth 也吃 retrySource 的单源重试 outcome）+ recordHealth toast；Sources.vue 徽章「已自动停用（恢复文案）」+ 一键恢复；换源面板 useSourceSwitchPanel.run 与 Player.vue autoSwitchSource（批次 D 自动链，审查 #2 补）同样过滤+落库；状态条 ↻ 手动重试的 outcome 也落库（审查 #3 补——重试成功清 failStreak，防「重试明明成功、下次失败仍按连败升级」）。健康/停用记录不进 sync（沿 C13 惯例）。
- **频道级探活 + 频道收藏/导出 M3U（2026-10-27 批次 F）**：纯函数与编排器唯一实现 `live/channel-probe.ts`——三级判定（入口 manifest → master 穿透第一个 variant → media **最后一个**分片：滑动窗口末位，取第一个会撞过期 404）+ **manifest 请求不带 Range**（严格截断把 m3u8 回成 2 字节）+ 分片 Range bytes=0-1 + 剥 BOM 的 #EXTM3U 前缀校验 + content-type 拒 HTML/JSON + **占位资源判定仅限发生重定向时**（isPlaceholderUrl(finalUrl, requested)：/error_*.mp4 等 token 失效 302，同路径不重定向不误伤）+ 吞吐采样（128KB/2.5s，<1Mbps 判 slow「限速」）+ CODECS hvc1/hev1 → H.265 徽章。预算 manifest 10s/variant 5s/segment 4s，超时抛 ChannelProbeTimeoutError（与用户 AbortError 区分）→ dead+timedOut。**HostGate** 同 host 并发 3、令牌直传式排队（等待不占超时预算——定时器在拿到名额后才启动）。**传输层注入** setChannelProbeTransport（core setPlatformHttp 同模式；shared HttpClient 的 HttpResponse 没有 headers/finalUrl/前缀语义故不走该线）：desktop `utils/channel-probe-transport.ts`（渲染层 fetch，body reader 读前缀即 cancel，2026-09 审计 3.6 同款防拉整段）；mobile/TV 暂不注入 → isChannelProbeAvailable()=false，Live 页测活入口/chip 全隐藏。UI 编排 `live/composables/useChannelProbe.ts`（probeOne 多线路逐条兜底前 3 条、probeMany 并发 6 批量+进度+取消、TTL 成功 30min/失败 2min 经 isChannelProbeFresh 懒过滤）；结果 store `stores/channel-probe.ts`（id 'live-channel-probe'，键 Channel.id，不进 sync）。Live 页：频道行探活 chip（正常/限速/失效/超时/吞吐 M 数，点击重测）+ H.265 徽标 + 收藏星 + 头部「全部/收藏/最近」三视图（收藏/最近为扁平列表无分组栏）+ 批量测活进度/取消 + 导出 M3U（serializeM3u：tvg-* 属性重建、属性值引号转义、多线路每条一个条目，Blob 下载）。**频道收藏** `stores/live-favorite.ts`（URL 主键 + name/group/iptvSourceId **软回退匹配**——URL 轮换源重 sync 后收藏不丢；同源同名同组视为同一台；上限 500）**进 SYNC_DOMAINS**（'live-favorite' collection 域，域总数 18→19）；最近观看（URL 去重、上限 20）设备本地不进 sync。LivePlayer：Backspace 上一台（单槽互换记忆，desktop nativeControls 态 + 输入框/观影室跟随态排除）+ 切台 OSD 2.5s + pushRecent 落最近观看。**刻意不与 quality-probe / video/quality.ts 合并 m3u8 解析**（审查 #9 登记：三套嗅探/STREAM-INF 解析并存，合并属跨批次重构——quality-probe 在批次 C 已登记「TV 接入时下沉 app-core 同实现」，届时一起收编到 channel-probe 或独立 parser 模块，勿在此前手抄对齐）。
- **首页发现层（discover，2026-10-27 批次 G）**：外部榜单内容层唯一实现 `video/discover/`——**契约全部 curl 实测落 fixtures**（`__tests__/fixtures/`，AGENTS 契约纪律）：60s 影视榜 `/v2/douban/weekly/{movie|tv_chinese|tv_global|show_chinese|show_global}` + `/v2/baidu/teleplay`（信封 `{code:200,data:[…]}`，周榜 10 条/榜；**路径下划线**——weekly-tv-chinese→tv_chinese，连字符是 404；maoyan/realtime 实测 500 弃用；60s 条目带 `cover_proxy` 豆瓣图代理供无 webRequest 端兜底）；豆瓣分类 `movie.douban.com/j/search_subjects`（头三件套缺一 400：URL 编码 tag + 豆瓣域 Referer + Chrome UA；type×tag 组合实测 200 白名单在 `DISCOVER_DOUBAN_TAGS`，**勿凭空加词先 curl**）。client：解析纯函数（脏数据丢弃：无 title/rank 丢）+ `fetchDiscoverBoard`（主备实例 `60s.viki.moe`→`60s-api.viki.moe` 回退）+ `fetchDoubanSubjects` + 内存 TTL 缓存（热榜 1h / 豆瓣 10min，`clearDiscoverCache` 清）；**零 host-policy 改动**（douban/doubanio 行短评批次已有，走 video/douban.ts 同一条 needsIpc 链）。store `video-discover`（source 三选一 v1 落 hotlist/douban 两源——bangumi 趋势需另立契约，枚举位后补；touched 标记=用户选择优先；**刻意不进 SYNC_DOMAINS** 设备本地浏览偏好）。UI：`app-core/components/DiscoverRail.vue`（六榜/豆瓣 type+tag tab + 横向海报墙 + rank 徽标 + 评分/热度 pill + 封面 @error 回退 coverProxy；**失败静默隐藏**整块不渲染，无重试风暴）挂 Home 两处——正常态分类栏上方 + **未配源空态当首屏内容**（批次 H onboarding 协同：点条目→/search?q= 片名走批次 B 聚合）；`DiscoverSettings.vue`（desktop 设置「首页发现」section：推荐源/开关/清缓存）。注意 app-core package.json exports 是白名单制，新组件必须登记 `./components/X.vue`（TV build 会因缺 specifier 失败）。**审查 8 项修（2026-10-27）**：① HTTP 200 但信封 code≠200/HTML 拦截页解析为空 = **按失败处理**——进主备回退循环且空结果绝不缓存（否则「成功的空榜」把空列表钉死 1h 无路重试），单测锁死；② rail 失败（展开态、无条目）**整块不渲染含 header**（此前空 header 常驻）；③ **配源用户默认收起**（store.collapsed；二轮反馈「入口再隐蔽一点」后收起态**正文零渲染**——入口只活在 Home.vue PageHeader 右侧 ghost 小字按钮「发现 ▾」，展开后 rail 头部带「收起 ▴」；收起态零网络，展开才 load；未配源空态 variant=empty 恒展开当首屏）；④ 封面回退两级真通（原图→60s 代理→占位），失败标记按 **cover URL** 键控（同名不同剧不串台）且 items 变更即重置；⑤ 「换源」深链 desktop 专属（electronAPI 探测，Home onboardSecondaryLinks 同款先例——TV Settings 无 discover section，TV 端隐藏该按钮）；⑥ TV dev `/__proxy/` 增 `movie.douban.com/j/search_subjects` 补头分支（此前只覆盖 m.douban.com，TV dev 豆瓣分类必 400 且症状只在 dev 出现极易误诊）；⑦ TabBar v-model 经 computed 收窄字面量联合（emits string 直写会在模板类型检查爆）；⑧ keepItem 只查 title（rank 恒有 index 兜底，旧 rank 判断是死代码，测试语义同步修正）。

### Music 适配器

> **Phase 2 待搬**：music 模块暂留 `apps/mobile/src/adapters/music/`，Phase 2 将迁至 `packages/shared/src/music/`（mobile + desktop 共享）。当前 `base.ts` 的 `HttpClient` 类型已从 `@zplayer/shared/core` import（接口），`useHttpClient` 走 shared 注入点。

音乐模块采用两层架构：

- **`apps/mobile/src/adapters/music/base.ts`** — `MusicAdapterBase` 抽象基类，提供 `protected http: HttpClient`（`@zplayer/shared/core` 接口，`useHttpClient` 走 shared 注入点）和 `get<T>` / `post<T>` 便利方法。新适配器应继承此基类。
- **`src/adapters/music/factory.ts`** — 注册中心，`getMusicAdapter(source)` 按源名取适配器。`getAllMusicPlatforms()` 返回源列表。
- **已迁移到基类的适配器**：`migu`、`qianqian`（通过 `this.http.get/post` 发请求）。
- **未迁移的适配器**：`kugou`、`qq`、`kuwo`、`netease`（有自定义 `request` 方法直接调 `uni.request`，需显式 `import { proxyUrl } from '@/api/http'`）。`bilibili` 使用 WBI 签名 + `http()` 函数。
- **2026-06-15 主页 3 tab 重构**：`netease` 实现了 `getHotPlaylists`（推荐 tab 歌单源）；`kuwo` 实现了 `getHotArtists` / `getArtistHotSongs` / `getPlaylistSongs`（歌手/榜单/歌单 tab 数据源，榜单数据从 bangId 拉取）。两个适配器都只暴露「能用的」方法，其他 adapter 暂不实现。
- **2026-11 mygo 对齐批次**：`netease.ts` 新增可选扩展 `getStreamInfo`（url + gain/peak/level，eapi 通道；`freeTrialInfo` 试听片段判不可播）；eapi header 走 `buildEapiHeader()`（PC 客户端伪装 + `netease-device` store 持久化 52 位 deviceId，**不得再硬编码**）。音量三因子（user²×均衡×fade）由 `createVolumeController` 统一合成，三端接线于各自 useMusicPlayer（desktop/tv 走 `lastAppliedVolume` 守卫防反向回写塌缩）；逐字歌词 `word-lyrics.ts`（YRC 优先/行级推算降级/翻译 1.5s 就近挂载且只填空行），`setLyric` 三参（text, translation, yrc）；搜索联想 `useSearchSuggest`（220ms 防抖 + gen 守卫），mobile/desktop 搜索页已接。

### 小说模块

独立的适配器系统，与视频/音乐模块解耦：

- **`packages/shared/src/novel/adapters/types.ts`** — `INovelAdapter` 接口（所有方法可选，通过 `capabilities` 声明支持的能力）+ 排行榜类型。
- **`packages/shared/src/novel/adapters/factory.ts`** — 注册中心。`getNovelAdapter(key)`、`getSearchableNovelAdapters()`、`getRankableNovelAdapters()` 等查询方法。规则书源通过 `ensureRuleAdapters()` 懒注册。
- **`packages/shared/src/novel/adapters/utils.ts`** — 共享 HTML 解析工具。适配器应从此处导入，不要自建本地副本。
- **`packages/shared/src/novel/adapters/rule-types.ts`** — `NovelSourceRule` 类型定义，复用 eReader 的 JSON schema。
- **`packages/shared/src/novel/adapters/sites/rule-based.ts`** — `RuleBasedAdapter` 类，用 cheerio 解释 JSON 规则，零代码添加书源。每个规则书源注册为独立的 adapter 实例。
- **`packages/shared/src/novel/stores/novel-source.ts`** — 只保存已导入规则；内置清单不存在，私有 `zplayer-plugin` 导入后也会落到 `customRules`。
- **`packages/shared/src/novel/composables/useNovel.ts`** — 页面层封装：`aggregatedSearch`（跨源搜索合并）、`getNovelBookDetail`、`getNovelChapterContent`。
- **`packages/shared/src/novel/composables/useNovelRanking.ts`** — 排行榜协调层：`loadRanking(gender, rank)` 拉榜 + 并发解析可读源（带缓存 + 并发限流）。
- **`packages/shared/src/novel/composables/book-handoff.ts`** — 书籍跨页交接（2026-10 收编）：列表页跳详情前 `setBookHandoff(book)` 交接整本书对象，详情页 `peekBookHandoff`（非破坏可重复读）/`takeBookHandoff`（读后即清）按 `novelMergeKey(title, author)` 读取。内存 Map（FIFO 50、零平台依赖）取代旧「useNovel 单槽全局变量 + 移动端 `__novel_rank_entry__` storage 通道」双通道——移动搜索→详情换源列表静默隐藏与陈旧槽位误带由此根除。**新交接入口一律走这里，不要再开通道**。
- **`packages/shared/src/novel/utils/novel-source-gate.ts`** — 源可用性 gate（2026-10 收编）：单源超时 8s / 会话熔断（请求层失败一次跳 10 分钟）/ 健康门控（源管理检测 fail 1h 内跳过）的唯一实现。引擎 A（resolveBookSources 渐进解析）与引擎 B（aggregatedSearch 全源并行）共用：执行形态允许两个，**策略只许一个**——任何一端探测到源死，另一端 10 分钟内不再白打。**给换源链加新调用点禁止绕过 gate 直连 adapter**；resolve 缓存的负缓存写入条件（errorCount===0 才落）由 `resolve-negative-cache.test.ts` 锁定，不许弱化。

### Composables 层

页面应通过 composables 访问适配器，而非直接调用：

- **`useSource()`**（`packages/shared/src/video/composables/useSource.ts`）— 返回 `currentAdapter`（基于当前选中站点计算的 computed）和 `getAdapter(siteId?)` 方法。
- **`useFilm()`**（`packages/shared/src/video/composables/useFilm.ts`）— 基于 `useSource()` 的上层封装，暴露类型化的适配器方法。
- **`useTheme()`** — 管理主题色选择弹窗状态 + 8 种预设颜色选项。
- **`useMusicBrowse()`** — 音乐主页 3 tab + 3 个子详情页的数据加载入口；返回 `loadTabContent(tab)` / `loadChartDetail(bangId)` / `loadPlaylistDetail(id)` / `loadArtistDetail(id)`。每个方法内部对子请求失败做 try/catch 兜底，确保单点失败不阻塞整页。
- **`useMusic().crossSourceSearch(keyword)`** — 跨所有注册音乐源并发搜索同一关键词，每源限 20 条，结果扁平合并。供音乐搜索页（`pages-sub/music/search/index`）使用。

### 布局系统

页面通过 `definePage({ layout })` 宏声明所属布局：

- **`tabbar.vue`** — 包裹 `<wd-config-provider>` + `<wd-tabbar>`（4 个 Tab：首页、收藏、直播、我的）。APP-PLUS 端调用 `uni.hideTabBar()` 隐藏原生 tabBar。通过 `getCurrentPages()` 路由在 `onShow` 时检测当前激活 Tab。
- **`default.vue`** — 纯 `<slot />` 透传。

两个布局均设置 `options: { addGlobalClass: true, virtualHost: true, styleIsolation: 'shared' }` 以确保 uni-app 样式兼容。

### 路由

- 主包页面在 `src/pages/`，子包在 `src/pages-sub/`，由 `@uni-helper/vite-plugin-uni-pages` 根据 `pages.config.ts` 自动生成路由。
- 每个页面使用 `definePage()` 宏定义路由元信息（layout、navigationStyle、navigationBarTitleText）。
- TabBar 页面声明 `layout: 'tabbar'` + `navigationStyle: 'custom'`（无原生导航栏）。
- 子包页面通过 `uni.navigateTo({ url: '/pages-sub/.../index?params' })` 跳转。

### Pinia Stores（全部持久化）

> video / novel / comic / music plugin 相关跨端 store 位于 `packages/shared/src/**/stores/`；端专属 store 位于对应 app 的 `src/stores/`。

| Store | 核心状态 | 说明 |
|-------|---------|------|
| `site` | `sites[]`, `currentSiteId` | `packages/shared/src/video/stores/site.ts`；启动为空；源由手动添加或私有插件写入；`Site.id` 为自定义字符串 |
| `history` | `history[]` | 上限 500 条。`episodeProgressMap` 按集存储进度。按 `(id, siteId, playFlag)` upsert |
| `favorite` | `favorites[]` | 按 `(id, siteId)` 切换收藏 |
| `player` | `defaultPlaybackRate`, `autoPlayNext`, `skipHeadSeconds`, `skipEndSeconds` | 播放器设置 |
| `setting` | `themeColorValue` | 8 种预设主题色之一，驱动 `App.vue` 中的 CSS 变量更新 |
| `novel-bookshelf` | `books[]` | 书架：按 `(site, bookId)` 添加/移除 |
| `novel-history` | `history[]` | 阅读历史：记录 `chapterIndex` / `chapterTitle` / `updatedAt` |
| `novel-setting` | `fontSize`, `theme` | 阅读器设置：字号（`FONT_SIZE_OPTIONS`）+ 主题（`READER_THEMES`） |
| `novel-source` | `customRules[]` | 规则书源：用户或私有插件导入的 JSON 规则，支持导入/导出 |
| `comic-setting` | `readerBackground`, `readingMode`, `currentSite` | 漫画阅读背景、上下/左右阅读模式与当前漫画源 |
| `comic-history` | `history[]` | 漫画历史：`chapterProgressMap` 分章节记录 `progress`、`scrollTop`、`scrollLeft` |
| `pan` | `baseURL`, `token`, `cloudTypes`, `searchHistory` | 网盘搜索（pansou）配置：服务地址 / Token / 盘类型过滤 / 搜索历史上限 20（`packages/shared/src/pan/stores/pan.ts`） |

## 关键约定

### 条件编译

uni-app 使用 `#ifdef` / `#endif` 进行平台条件编译：

```js
// #ifdef H5
/* 仅 H5 */
// #endif

// #ifdef APP-VUE
/* 仅 App */
// #endif
```

模板中：`<!-- #ifdef H5 -->` … `<!-- #endif -->`。

主要差异：
- H5 的 yb-video 需要 `render-type="web"`。
- H5 通过 `/__proxy/` 代理绕 CORS；APP 直接请求。
- APP 需调用 `uni.hideTabBar()` 隐藏原生 tabBar 容器。

### 主题系统

CSS 变量驱动。`App.vue` **没有 `<template>`**，只有 `<script setup>` + `<style>`。

- `:root` / `page` 定义默认变量：`--zy-bg`、`--zy-text`、`--zy-accent`、`--zy-bg-card` 等。
- `settingStore.themeColorValue` 的 watcher 调用 `syncAccentColor()`，在 `document.documentElement` 和所有 `<page>` 元素上设置 `--zy-accent`、`--wot-color-theme` 及其 RGB/dark 变体。
- wot-design-uni 主题：设置 `--wot-color-theme` 和 `--wot-color-theme-rgb` 匹配强调色。tabbar 布局中 `wd-config-provider` 传入 `themeVars`。

### 播放器（yingbing-video）

- 通过 iframe 加载内部 HTML 播放器，封装 HLS.js / FLV.js / 原生 HTML5。
- `type` 属性：`hls` | `flv` | `video` | `auto`。播放页会先探测 URL 扩展名 + HEAD 请求 `content-type` 来判定类型，避免使用 `auto` 产生音频杂音。
- **禁止用 `v-if` 切换视频源** — 会导致 iframe 内 video 元素叠加、音频残留。保持组件挂载，通过更新 `:src` 触发内部 watcher 的 `unload() → reloadVideo()` 流程。
- HLS 流初始静音（`hlsMuted`），500ms 后取消静音，规避浏览器自动播放策略限制。
- `timeupdate` 事件直接发射 `number`（currentTime），不是对象。
- `loadedmetadata` 事件发射 `{ duration, videoWidth, videoHeight, type }`。

### z-paging 使用

所有使用 z-paging 的页面均设置 `fixed: false`（内部滚动模式）。需要：

1. 通过 `uni.createSelectorQuery()` 测量 header 元素高度。
2. 高度**直接用 px** 传：`:paging-style="{ height: 'NNNpx' }"`（`windowHeight` / 实测 header 都是 px，相减即精确值）。
3. **不要把高度换算成 rpx 再传**——平板上 rpx 已封顶 480 基准（见「平板适配」），px→rpx→px 往返会算错基准（>960px 设备上偏差可达 25%）。手机上两种写法数值等价。

### 平板适配（rpx 封顶 + 内容铺满 + 网格自适应）

手机（≤480px 宽）行为与封顶前完全一致；平板上**控件不放大、内容区铺满全宽**，网格列数随宽度自动增加。

- **rpx 封顶**：`pages.config.ts` globalStyle `rpxCalcMaxDeviceWidth` / `rpxCalcBaseDeviceWidth` = 480。设备宽 >480 一律按 480 基准渲染 rpx —— 按钮/字号/悬浮球保持手机尺寸，这是铺满后不失控的关键。
- **网格禁止写死列数**：列表网格一律 `repeat(auto-fill, minmax(200rpx, 1fr))`（海报/封面 3 列起）或 `minmax(300rpx, 1fr)`（MV/宽卡 2 列起），手机上列数与写死时代完全一致；**禁止 `repeat(3, 1fr)`**——平板上会变巨型海报。
- **两处数值必须一致**（改封顶宽度时同步）：`pages.config.ts` globalStyle、`apps/mobile/src/utils/tablet.ts::SHELL_MAX_DEVICE_WIDTH`、`App.vue :root --app-shell-max`。
- **JS 侧 rpx 换算一律走 `@/utils/tablet`**（`rpx2px` / `getShellWidth` / `getShellLeft`），**禁止 `xx * windowWidth / 750` 手算**——平板上 windowWidth 是全屏宽而 CSS rpx 按 480 基准渲染，直算必然与视觉不一致（MiniPlayer/AudioMiniPlayer 球径、VideoMiniPlayerHost 缩进都因此用 rpx2px）。
- **限宽例外**（不适 合拉宽的沉浸页/弹层，保持 480 居中）：
  - 小说阅读器：根容器 + 顶/底栏加 `app-shell-fixed` 类（书页式居中），分页宽度用 `getShellWidth()`、点击分区偏移用 `getShellLeft()`；
  - 全屏遮罩内的底部弹层加 `app-shell-dock` 类；`wd-popup--bottom/--top` 由 App.vue 全局规则限宽。
- **详情页等 fixed 工具条不要加 `app-shell-fixed`**——铺满形态下顶栏/底栏/批量栏应该通栏。
- **wd-tabs sticky 踩坑记录**：`.wd-tabs__nav--sticky` 源码硬编码 `width: 100vw`。铺满形态下 100vw 恰好正确；但若将来重新引入居中限宽壳，它在收缩包裹传感器里会把整个 tabs 撑到视口宽，且不能用 100% 救（absolute 收缩包裹下解析成内容宽，8 个 tab max-content ≈ 2570px）。
- 验证方式：H5 起服务后用浏览器 375×812（手机回归：列数/控件逐像素不变）+ 820×1180 竖屏 + 1180×820 横屏，扫描文档 scrollWidth 不超视口、`.film-grid` 第一行列数（375→3 列 / 820→5 列 / 1180→8 列）。APP 真机平板待验证。

### 自动导入

在 `vite.config.ts` 中通过 `unplugin-auto-import` 配置：

- **Vue API**：`ref`、`computed`、`watch`、`onMounted`、`onUnmounted`、`onLoad`、`onShow`、`nextTick` 等 — 无需手动 import。
- **VueUse**：所有 `@vueuse/core` 函数。
- **Pinia**：`defineStore`、`storeToRefs`。
- **uni-app**：`uni`、uni 生命周期钩子。
- **wot-design-uni**：`useToast`、`useMessage`、`useNotify`。
- **自动扫描目录**：`src/composables/`、`src/stores/`、`src/utils/`、`src/api/`。
- **组件**：`src/components/` 自动注册（WotResolver + easycom）。

### UnoCSS

在 `uno.config.ts` 中使用 `presetUni` 配置。attributify 模式需 `uno-` 前缀（如 `<view uno-text-red />`）。启用 `transformerDirectives` + `transformerVariantGroup`。

### FilmCard 图片渲染

使用 CSS `background-image` 而非 uni-app `<image>`，强制走 webview 渲染路径，确保 APP-VUE 和 H5 行为一致（APP 端 `<image>` 走原生渲染，行为不同）。

### 播放历史进度

`HistoryItem.episodeProgressMap` 按集存储 `{ progress, duration }`。从详情页进入播放器时，通过 `historyEpIndex` 计算上次观看集数，显示"继续播放"按钮。播放器每 5 秒通过 `timeupdate` 保存进度，`onUnmounted` 时也会保存。

## 排查经验

### APP 端 "H5 正常 / APP 失败" 类网络问题

**最高频根因**：adapter 里残留 `http://` 明文端点。**先 grep 再下结论**。

- iOS 默认开启 ATS（App Transport Security），Android 9+ (API 28+) 默认 `usesCleartextTraffic="false"`，**明文 HTTP 会被系统静默拦截**
- 拦截错误被 `uni.request` 包装成模糊的 `errMsg: "request:fail"`，**没有具体原因**
- H5 走 `vite.config.ts` 的 `/__proxy/` 中间件（Node 服务端转发，**不受 ATS / cleartext 限制**），所以同样 URL 在 H5 正常
- `apps/mobile/src/api/http.ts` 的 `proxyUrl()` 在 APP 端**原样返回 URL**（检测 `process.env.UNI_PLATFORM !== 'h5'`，APP 端不走 `/__proxy/`），不走代理

**诊断顺序**：

1. `grep -n "http://" src/adapters/**/*.ts` — 看端点是不是明文 HTTP
   - 修复：全部改 `https://`（已验证网易 4/4 HTTPS 端点正常返回 200）
   - 注意区分：Referer header 值是字符串（如 `REFERER = 'http://music.163.com/'`），**不要改**
2. CORS 只影响浏览器，APP 端 `uni.request` 不做 CORS 检查
3. 真要排查：`curl` 模拟 APP 端（无代理）调一次，看 status code + body

**示例 case**（2026-06-17）：`src/adapters/music/netease.ts` 3 个端点用 `http://`（line 6/7/78），导致 netease tab 在 APP 端全部不可用。改 `https://` 后即修复。

### IPTV 直播 "一个都看不了" 类问题

**症状**：用户报所有直播频道都加载不出，H5 控制台看到 hls.js 反复请求 `http://localhost:5173/__proxy/<encoded upstream>.ts?msisdn=...&timestamp=...&SecurityKey=...`，全部返回 403 Forbidden。

**根因（90% 情况）**：**migu_video 等上游 CDN 的 URL 签名是时间绑定的**，URL 里的 `timestamp` / `SecurityKey` / `client_ip` 几分钟到十几分钟就过期。错误页 `<hr><center>nginx</center>` 是 **migu_video 自己的 nginx** 返回的，不是我们启的服务。

**为什么容易被误判成"我的代码改坏了"**：

1. vite proxy 忠实地把请求转发给上游；上游 403 会被原样透传，**proxy 代码没参与拒绝**
2. v-if swap（`playUrl.value = ''` → nextTick 重新赋值）在重构前/后**行为完全一致**，重构只抽了 `loadStream()` 函数 + 加了 `playProgramAt` EPG 跳转，**没有改变 yb-video 卸载/挂载时序**
3. `vite.config.ts` 加的 master query merge 逻辑（WHATWG URL 不继承 base query 的修复）**只在 master m3u8 自带 `?` 时才进入**，对普通直播流 master 无 `?` 的场景**完全没副作用**
4. `manifest.json` 删 iOS ATS 异常只影响 **iOS 真机**，H5 跑在 `localhost:5173` 不受 ATS 限制

**诊断顺序**：

1. 直接 `curl "http://localhost:5173/__proxy/<encoded master.m3u8 URL>"` 模拟一次上游请求
   - 如果上游返回 403 + `<center>nginx</center>` HTML → **上游拒绝，proxy 没问题**
   - 如果上游返回 200 + m3u8 文本 → proxy 正常，问题在客户端
2. 看 URL 里的 `timestamp=YYYYMMDDhhmmss` / `SecurityKey=` / `client_ip=`
   - 现在时间 - timestamp > 10 分钟 → 签名过期，让用户重新 sync 源
   - client_ip 与本机 IP 不一致 → IP 绑定过期，需要从新网络重签
3. 拿 URL 里的 m3u8 文件 mtime / 用户 sync 源的时间戳对比，**别只看 m3u8 内容**
4. `scripts/test-proxy-m3u8-rewrite.mjs` 是**回归测试**，不是现场诊断工具 —— 起 fake CDN 验证 rewriter 行为，不能证明上游有响应

**修复方向**（**不在这次改**）：

- IPTV 源 store 加 `lastSyncedAt` 字段，sync 超过 N 分钟自动重新拉源
- 或者改用不需要签名的源（比如自建反代）
- 如果是 catchup URL 过期（`playbackbegin` / `playbackend` 跨午夜），是节目单数据陈旧问题，不是直播流

**示例 case**（2026-06-27）：用户贴的 CCTV1HD .ts URL 里 `timestamp=20260627093935` 是早上 9:39 签的；用户下午回来测，全 403。代码改完了 master query merge / EPG tap-jump 都是对的，**不要回退这些 commit**。

### 节目单 tap-jump 跳到过去节目不生效

**症状**：用户点 EPG 列表里过去节目 → 播放器仍停在直播（或播放报错 403），并没有跳到该节目时间段。

**为什么 MoonTV 不能参考**：MoonTV（samqin123/MoonTV，Next.js 14 + ArtPlayer）是**纯 VOD 影视聚合**（豆瓣 API + 多源搜索 + 收藏 + 播放记录），代码里**没有任何 IPTV / 直播 / EPG / m3u / catchup / 时移**相关实现。它的 `src/lib/` 是 `douban.client.ts` / `fetchVideoDetail.ts` / `downstream.ts`，API 路由是 `search` / `detail` / `favorites` / `playrecords` —— 全是点播场景。**不要照搬它的播放器配置**。

**根因（2026-06-27 现状）**：`src/pages-sub/live-player/index.vue::buildCatchupUrl` 把 `playbackbegin` / `playbackend` **直接追加到当前直播 URL 后面**：

```js
function buildCatchupUrl(baseUrl, bMs, eMs) {
  const queryPart = `playbackbegin=${...}&playbackend=${...}`
  return baseUrl + (baseUrl.includes('?') ? '&' : '?') + queryPart
}
```

问题：migu_video 的 `timestamp` / `SecurityKey` / `encrypt` / `ProgramID` 是一组**时间绑定的签名**（用 client_ip + 当前 timestamp 算的）。把"过去的 playbackbegin/playbackend"拼到"为当前直播签的 URL"上 → **上游用旧 timestamp 校验新 playback 时间窗口，签名不匹配 → 403**。

**为什么 HLS.js 不能自己解决 catchup**：

- HLS.js 文档里有 `startPosition` / `loadSource` / `startLoad` 这些 API，**但它们是 seek / 控制加载用**，不是 catchup
- 真正的 catchup 流程依赖 m3u8 头里的 `catchup-source` 模板（HLS RFC 8216 §4.3.4.1），HLS.js 看到模板后**会按模板生成新 URL 请求上游**，**前提是上游愿意按模板重新签发 m3u8**
- 我们的 `src/utils/iptvParser.ts::parseM3uSource` **只解析 `x-tvg-url`，没解析 `catchup-source`**。注释里明说："后续要支持别的源，把这条规则换成从 m3u #EXTM3U 头解析 catchup-source 模板就行" —— 现在就是简化版

**正确的修复方向**（**不在这次改**）：

1. **先看上游 master m3u8 的 #EXTM3U 头长什么样**
   - 用 `curl http://host/playlist.m3u8?msisdn=...`（用新鲜签名的 URL）抓原始 m3u8
   - 看 `#EXTM3U` 这一行有没有 `catchup="append"` + `catchup-source="?playbackbegin=...&playbackend=...&ProgramID=..."`
   - **如果上游根本没声明 catchup-source**：m3u 协议层面不支持时移，**客户端做不了**，要找支持时移的源

2. **如果上游声明了 catchup-source**（最常见 migu_video 模式）：
   - `parseM3uSource` 加 catchup-source 字段解析（regex 抓 `catchup="(\w+)"` 和 `catchup-source="([^"]+)"`）
   - `playProgramAt` 改成：抓原始 master m3u8 → 拿 catchup-source 模板 → 替换 `${(b)yyyyMMddHHmmss}` 和 `${(e)yyyyMMddHHmmss}` 占位符 → 拼到 base URL 上 → 用这个新 URL **请求上游** → 上游**返回带新签名的 master m3u8** → 喂给 yb-video
   - **关键**：不是直接喂给 yb-video，是**先请求上游拿到新签名的 m3u8 文本**，再喂

3. **如果上游没声明 catchup-source 但有 catchup API 端点**（migu_video 有内部 API，路径不公开）：
   - 抓包 migu_video 客户端 / HLS smart TV app，看 `?playbackbegin=...&playbackend=...&ProgramID=...` 这个请求打到哪里
   - 拿到 endpoint 后调它拿新签名的 m3u8 URL
   - 这是**最 robust 但最脏**的方案，因为 endpoint 不保证稳定

4. **降级方案（最务实）**：
   - `playProgramAt` 检测到 baseUrl 是 migu_video 域时直接 `uni.showToast({ title: '暂不支持时移，仅显示当前/未来节目', icon: 'none' })`
   - 把过去节目从 EPG 列表里**置灰不可点**
   - 这是正确反映 m3u 协议能力的兜底，不要为了"看起来能用"硬上 catchup URL

**示例 case**（2026-06-27）：用户反馈节目单跳转不生效。代码层面 `buildCatchupUrl` 拼出来的 URL 格式正确，但上游 migu_video 会用现 URL 的 `timestamp` / `SecurityKey` 校验新 `playbackbegin` 时间窗口，旧签名对不上新窗口 → 403。所以"跳转没生效"和"直播全 403"是**同一个根因在不同 click 路径上的表现**。

### 参考实现调研：zyfun (Hiram-Wong/zyfun) 怎么做的

**zyfun 是 desktop 端跨平台视频播放器**（Vite + Tauri + Vue 3 + ArtPlayer + TypeScript），T1-T4 全类型 + 直播 tab 都做完整了，是真正能参考的项目。

**关键文件**（5 个看完就够）：

| 文件 | 作用 |
|---|---|
| `src/main/services/FastifyService/routes/v1/live/utils/channel.ts` | m3u 解析器（**含 catchup 解析**） |
| `src/main/services/FastifyService/routes/v1/live/utils/epg.ts` | EPG 节目单解析（XMLTV / diyp JSON 两种） |
| `src/main/services/FastifyService/routes/v1/live/channel.ts` | 频道路由（Fastify） |
| `src/renderer/src/pages/player/components/AsideLive.vue` | 直播侧栏 UI + EPG 渲染 |
| `src/renderer/src/config/player.ts` | 播放器 store 类型 |

**zyfun 怎么处理 catchup**（**最关键的发现**）：

```ts
// channel.ts m3uToStandard 里的 resolveCatchup
const resolveCatchup = (url: string): string => {
  if (url.includes('PLTV') || url.includes('TVOD')) {
    return `append-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}`;
  }
  if (currentCatchup.mode) {
    return `${currentCatchup.mode}-${currentCatchup.source}`;
  }
  if (globalCatchup.mode) {
    return `${globalCatchup.mode}-${globalCatchup.source}`;
  }
  return '';
};
```

存到 `channel.playback` 字段的是 **`"mode-template"` 字符串**（如 `"append-?playbackbegin=${(b)...}&playbackend=${(e)...}"`），**不是真的 URL**。

**这是 zyfun 的设计哲学**：
- m3u parser 只负责**解析** catchup 模板并**存起来**
- 播放器层（ArtPlayer）**用模板拼 URL** —— ArtPlayer 的 `customType` / `hls.js config` 支持 catchup-source 模板渲染
- **不在客户端代码里手动拼 playbackbegin/playbackend**

**zyfun 怎么用 EPG**（**第二个关键发现**）：

`AsideLive.vue` 渲染 EPG list 时的代码：

```html
<t-list-item
  v-for="(item, index) in epgList"
  :key="index"
  class="item-wrap"
  :class="[formatEpgStatus(item.start, item.end) ? 'is-active' : '']"
>
  <div class="list-item">
    <div class="time">{{ item.start }}</div>
    <div class="title txthide txthide1">{{ item.title }}</div>
  </div>
</t-list-item>
```

**没有 `@click` 处理器**！点过去节目**根本没绑事件**！formatEpgStatus 只判断是不是"当前正在播"（用于加 active 样式），**不响应点击**。

**所以 zyfun 的 EPG 是"只读"的**：
- 显示当前在播节目（active 高亮）
- 显示节目单列表（不响应点击）
- 想要看过去节目 = **用 ArtPlayer 自己的进度条 seek**（live 流没法 seek，VOD/回看场景可以）
- **不做"点节目单 item 跳到过去时段"功能**

**这是 zyfun 整个项目对 catchup 的取舍**：
- ✅ 支持 m3u 头里的 `catchup-source` 模板解析（存到 playback 字段）
- ✅ 移动 IPTV（PLTV/TVOD URL 自动用 playseek 模板）—— 这种源 URL 自带模板，ArtPlayer 知道怎么处理
- ❌ **不做客户端手动拼 catchup URL**（避免我们项目里这种"旧签名校验新时间窗口"问题）
- ❌ **不做"点 EPG item 跳过去节目"**（避免下游拿不到正确的时移签名）

**对我们的启示**（**不在这次改**）：

1. **`parseM3uSource` 补 catchup-source 解析**：存到 `Channel.playback` 字段（`'mode-template'` 字符串），不立刻拼 URL
   - 这是**纯解析**，不改播放器行为
   - 给后续 catchup 留接口
2. **`playProgramAt` 砍掉过去节目的跳转逻辑**（最务实的修复）：
   - 过去节目：toast 提示"暂不支持时移" + 不绑 @click / 绑 @click 但只显示 tooltip
   - 当前节目：保持现有"回到直播流"行为
   - 未来节目：保持现有"未开播"提示
3. **如果要真做时移**：需要走 ArtPlayer 的 catchup-source 路径（在播放器 config 里传 `url: liveUrl` + `customHlsConfig: { ... }`），让 hls.js 看到 m3u 头里的 `catchup-source` 后**自己处理**。前提是 migu_video 的 master m3u8 头里**确实有** `catchup-source` 模板（**没看到过 migu_video 的 m3u 实样，要先用 curl 抓一次**）
4. **如果 migu_video m3u 头里没有 catchup-source**：时移在 m3u 协议层面就**不支持**，客户端做不了任何事，得换源或自建反代

**参考教训**：zyfun 这种"成熟项目"都**不做**"点 EPG 跳过去节目"，**是有原因的** —— 上游鉴权 + 签名 + 时移窗口对齐是协议外的脏活，硬上只会出现我们遇到的 403 死循环。**承认协议边界**比"看起来能用"重要。

### 参考实现调研：LunaTV (MoonTechLab/LunaTV) 跟 zyfun 取舍完全一样

**跟 MoonTV 不一样**：LunaTV 是 MoonTechLab 维护的协议分支（CC BY-NC-SA），代码里**真的加了完整 IPTV 直播 + EPG + m3u8 代理**。关键文件：

| 文件 | 作用 |
|---|---|
| `src/lib/live.ts` | m3u parser + **流式 XMLTV 解析**（按 tvgId 过滤，节省内存）|
| `src/components/EpgScrollableRow.tsx` | EPG 横向滚动组件 |
| `src/app/api/live/epg/route.ts` | 节目单 API |
| `src/app/api/proxy/m3u8/route.ts` | **m3u8 代理**（segment / key 分不同 endpoint）|
| `src/app/live/page.tsx` | 直播主页面（ArtPlayer + Hls.js）|

**LunaTV 怎么渲染 EPG**（**注意：整个 EpgScrollableRow 组件 0 个 onClick**）：

```tsx
{programs.map((program, index) => {
  const isPlaying = index === currentPlayingIndex;
  const isFinishedProgram = index < currentPlayingIndex;
  const isUpcomingProgram = index > currentPlayingIndex;

  return (
    <div
      key={index}
      className={...isPlaying ? '绿' : isFinishedProgram ? '灰' : isUpcomingProgram ? '蓝' : '白'}
    >
      <span>{formatTime(program.start)}</span>
      <div>{program.title}</div>
      {isPlaying && <span>正在播放</span>}
      {/* 没有 onClick、没有 cursor-pointer、没有 "tap to play" 提示 */}
    </div>
  );
})}
```

**LunaTV 的 EPG 行为**：
- ✅ 自动 `scrollIntoView` 滚动到当前在播节目
- ✅ 当前在播用绿色 + 动画脉冲点
- ✅ 过去节目用灰色，未来节目用蓝色（视觉区分，不响应交互）
- ✅ 60 秒定时刷新当前节目 index
- ❌ **不响应点击**
- ❌ **不解析 m3u 头里的 catchup-source**（parseM3U 函数只抓 tvg-id/tvg-name/tvg-logo/group-title）

**3 个参考项目对比**：

| 项目 | XMLTV EPG 解析 | catchup-source 解析 | 点 EPG 跳过去节目 |
|---|---|---|---|
| MoonTV (samqin123) | ❌ 没有 | ❌ 没有 | ❌ 没有 |
| zyfun (Hiram-Wong) | ✅ xmlToStandard | ✅ 存到 `playback` 字段（模板） | ❌ 没有 |
| LunaTV (MoonTechLab) | ✅ 流式 parseEpg | ❌ 没有 | ❌ 没有 |
| **zplayer（我们）** | ✅ parseXmltv | ❌ 注释说"以后再补" | ⚠️ 有但坏（403）|

**结论**：3 个成熟的 IPTV 项目**全部都不做**"点 EPG item 跳到过去节目"功能，**理由都一样**：
1. m3u 标准没有 catchup 客户端协议（HLS RFC 8216 §4.3.4.1 定义的 `catchup-source` 模板需要**上游签发**配合）
2. 上游鉴权机制差异极大（migu_video 用 timestamp+SecurityKey+encrypt+client_ip，移动 IPTV 用 PLTV/TVOD 模板）
3. 客户端硬拼 catchup URL → **旧签名校验新时间窗口 → 403 死循环**（我们已经踩过）

**LunaTV 还有个值得参考的点**（m3u8 代理细粒度拆分）：

```ts
// proxy/m3u8/route.ts
const proxyUrl = allowCORS ? resolvedUrl : `${proxyBase}/segment?url=${...}`;
// 不同类型走不同 endpoint：
//   /api/proxy/m3u8?url=...  ← 嵌套 m3u8
//   /api/proxy/segment?url=... ← ts 切片
//   /api/proxy/key?url=...  ← EXT-X-KEY 加密 key
```

我们的 vite proxy 把所有东西都走 `/__proxy/...` 一个 endpoint，**对 m3u8 切片转发够用**，但**不支持对加密 key 单独走代理**（极少数情况 migu_video .ts 是 AES-128 加密）。如果以后撞到这个场景，可以参考 LunaTV 的拆分。

**最终建议**（按可行性排序）：

1. **【强烈建议】下掉 `playProgramAt` 过去节目分支**：toast 提示"暂不支持时移"，不调 `loadStream`。当前/未来节目分支保持不变。这跟 3 个参考项目一致。
2. **【建议】`parseM3uSource` 补 `catchup` / `catchup-source` 解析**：存到 `Channel.playback` 字段（`"mode-template"` 字符串），不主动拼 URL。零运行时影响，给未来换源（比如自建反代 + 支持 catchup 的源）留接口。
3. **【可选】IPTV 源 store 加 `lastSyncedAt`**：sync 超 30 分钟提示重新 sync。解决"今天 9:39 签的 URL 下午就 403"这种客户端无能为力的过期问题。
4. **【不推荐】抓 migu_video 私有签发 API / 反代 m3u 端点**：dirty work，endpoint 不保证稳定，会污染 commit 历史。
5. **【不推荐】给 m3u parser 加重签名逻辑**：复杂度爆炸，没通用性。

**示例 case**（2026-06-27）：用户连续参考 3 个项目（MoonTV / zyfun / LunaTV）后，确认"点 EPG 跳过去节目"在 IPTV 圈是**普遍不做**的功能。下掉 `playProgramAt` 过去分支 + 补 catchup-source 解析是最务实的修复路径。

### 用户反驳："为啥之前我确实看到过"——我之前结论太绝对了

**事实查证**：
- `playProgramAt` / `buildCatchupUrl` / `epg-item-clickable` 是**当前 uncommitted 改动**才加的，之前 commit 里**没有**（HEAD 是 dffcee7，commit 22f1a64 消息是"节目单 tab + scrollIntoView 当前节目"，**只做显示不做跳转**）
- 所以**项目历史里没有"点 EPG 跳过去节目"这个功能**

**用户说"之前确实看到过"，最可能是什么**：

| 场景 | 实现机制 | 跟我们的关系 |
|---|---|---|
| **TV Box / 影视仓 / OK 影视 / 猫影视**（Android APK）| **源插件层**实现 catchup URL 签发，**不是 m3u 协议层** | 跟我们项目架构不同（他们是 Java/Kotlin + 源插件，我们 uni-app + m3u）|
| **移动 IPTV 盒子**（电信/移动/联通 ITV）| 运营商私有协议 + 模板写死在配置里 | 跟 migu_video 的 m3u URL 完全不是一回事 |
| **支持 catchup-source 模板的 m3u 源**（如某些自建反代）| m3u 头里**主动声明** `catchup="append" catchup-source="?playbackbegin=...&playbackend=...&ProgramID=..."`，**上游会按模板重新签发** | **这个我们真能做** —— 前提是先验证用户 m3u 源头里有没有这个 |
| **KODI + IPTV Simple Client**（桌面端）| 配合 m3u 头 catchup-source 模板 + 上游重新签发 | 同上，**前提是源支持** |
| **Web 直播平台"回放切片"**（虎牙/斗鱼/B 站）| 平台私有 VOD 接口 + 跟 IPTV 不是一回事 | 不适用 |

**我之前给"3 个项目都不做 = 协议普遍不支持"是过度概括**。**正确表述是**：
> "zyfun / LunaTV / MoonTV 这 3 个**特定项目**的**通用 m3u 客户端代码**不做这个功能；但**支持 catchup-source 模板的 m3u 源**配合 hls.js 客户端是能做的，这是 m3u 协议本身就支持的标准流程。"

**所以不要急着下掉 `playProgramAt`**。先验证用户的源是否真的不支持：

**诊断步骤**（让用户跑）：

```bash
# 1. 拿用户 m3u 源文本（不要用 m3u 源 URL 直接抓，会撞 CORS）
#    先登录用户的 IPTV 源管理页面 / 直接用 curl 抓 m3u 源 url
#    假设抓到 /tmp/myiptv.m3u

head -3 /tmp/myiptv.m3u
# 看 #EXTM3U 这一行：
#   有没有 catchup="append"
#   有没有 catchup-source="?playbackbegin=..."

grep -E "EXTM3U|catchup" /tmp/myiptv.m3u | head -5

# 2. 拿用户 XMLTV 文本（你本地 server）
curl -s "http://192.168.9.101:1234/playback.xml" -o /tmp/playback.xml
head -50 /tmp/playback.xml
# 看 <programme> 节点里有没有 catchup-url / catchup / playback-url 之类的自定义字段
# 标准 XMLTV 没有这些字段，但自建工具（diyp / tvmao / XmltvGraber）会扩展

grep -E "catchup|playback" /tmp/playback.xml | head -5
```

**3 种可能结果 + 对应方案**：

| 结果 | 方案 |
|---|---|
| m3u 头有 `catchup-source` 模板 | **真能做**。改 `playProgramAt`：请求 master m3u8 → 拿模板 → 替换占位符 → **请求上游拿新签名 m3u8** → 喂播放器。**不要在客户端硬拼 URL**。 |
| XMLTV 有自定义 catchup URL 字段 | **真能做**。改 `playXmltv` 解析器读扩展字段 + 改 `playProgramAt` 直接用 XMLTV 提供的 catchup URL，**完全绕开 migu_video 签名** |
| 两者都没有 | **承认协议边界**。下掉 `playProgramAt` 过去分支（toast "暂不支持时移"），**承认做不到** |

**示例 case**（2026-06-27）：用户反驳"之前确实看到过"。查证后是当前 uncommitted 改动才加的 `playProgramAt`，项目历史里没有。但**TV Box 类 APP** 确实普遍支持回看，**支持 catchup-source 的 m3u 源**确实能配合 hls.js 做到。**我之前给绝对结论太快**，应该先让用户验证 m3u 头和 XMLTV，再下结论。

**最重要的提醒**：**不要在没看到 m3u 头和 XMLTV 内容前下掉 `playProgramAt` 过去分支**。先跑上面的诊断命令，看到底能不能做。

**2026-09-19 更新**：桌面/TV（app-core LivePlayer）已落地本节预言的「catchup-source 声明了就能做」分支——**模板门控回看**。`parseM3uSource` 解析 catchup/catchup-source/PLTV 自动 playseek 存入 `Channel.playback`（zyfun 式只存模板不拼 URL），源声明了模板时过去节目可点：`renderCatchupUrl`（`packages/shared/src/live/catchup.ts`）渲染模板 → fetch 校验（10s 超时、响应必须 `#EXTM3U` 开头，403 HTML 不喂 hls.js）→ 热切换；失败/无模板仍提示「暂不支持时移」。仅支持 append/default 两种模式（其余模式返回 null），渲染时钟固定 +08:00（与 parseXmltvTime 缺省时区一致）。mobile 播放页（pages-sub/live-player）2026-09-19 起同一门控策略（uni.request 校验 + proxyUrl），三端行为一致。**本节上文「下掉过去分支」的建议仅适用于无模板源，不要把门控回看拆掉。**

### APP m3u8 ad-strip pLoader：5 个连锁 bug 叠加让广告永远过滤不掉（2026-07-21）

**症状**：H5 端 feifei/ffzy 系 CDN 广告能过滤（playUrl 走 prep 路径：fetch + strip + Blob URL）。APP 端同样 URL 广告照播，且 console 只有 `[m3u8][app pass-through]` 一行，没有 `[app-pLoader]` 任何日志。

**修复链路**：`src/pages-sub/player/index.vue::APP_PLOADER_STRING`（hls.js 0.7.6 custom pLoader，IIFE 字符串经 renderjs `new Function('return '+str)()` 求值后实例化）。

**5 个 bug，按发现顺序**：

1. **`window.__zplayerM3u8Tools` 永远拿不到**
   - `<script setup>` 跑在 uni-app **逻辑层**（JSCore/V8 isolate，**无 `window`**），`ensureM3u8ToolsShared()` 在 APP 端 `typeof window === 'undefined'` 直接 return。
   - pLoader 跑在 **renderjs webview**，读 `window.__zplayerM3u8Tools` 永远是 `undefined` → 走 `super.load()` 默认 XHR loader → ad-strip 失效。
   - **修复**：把 `stripM3u8Ads` / `resolveRelativeUrl` / `defaultRewriteUri` / `isAdCdn` / `extractHostname` 全部内联进 IIFE 字符串，pLoader 完全自给自足。

2. **`encodeUtf16` 返回 ArrayBuffer，hls.js 0.7.6 要 string**
   - 0.7.6 `loadsuccess` 直接 `e.data.indexOf("#EXTM3U")` + `parseLevelPlaylist(string)`。ArrayBuffer 没 indexOf → TypeError → `.catch` → `onError` → `hls.js startLoad()` 重试 → 静默回退默认 XHR loader → 视频能放但广告照播。
   - **修复**：`callbacks.onSuccess({ url, data: stripped }, ...)` 直接传 string，删 `encodeUtf16`。

3. **`class extends Hls.DefaultConfig.loader` 在 renderjs `new Function` 作用域里 Hls 可能未定义**
   - renderjs 是 ES Module（`type="module"`），`new Function('return ' + str)()` 创建的 classic 函数作用域对 `Hls` 裸标识符的解析跟 `window.Hls` 不一定一致（不同 JS 引擎 / webview 版本边界条件微妙）。如果 `Hls` 解析失败，parseHlsConfig throw 被 evalJS 链路吞掉，`config.pLoader` 一直是字符串 → hls.js 走 default loader。
   - **修复**：grep hls.js 0.7.6 源码确认 loader 实例只被调用 `load()` + `abort()` 两个方法（`loader.prototype` 0 次，无 instanceof 检查）→ 改用普通 `class { ... }`，不继承。段请求（`responseType==='arraybuffer'`）走 `new DefaultLoader(cfg).load(...)` 兜底。

4. **`responseType !== 'text'` 把所有 playlist 错认为段**
   - 以为 playlist 是 `'text'`，实际 hls.js 0.7.6 给 playlist 传的 `responseType = ""`（空字符串），片段才是 `'arraybuffer'`。源码：`t.responseType = ""` 在 playlist load 路径。
   - **症状**：pLoader 跑起来后日志全是 `[app-pLoader] non-playlist passthrough: .../index.m3u8` / `.../mixed.m3u8`，fetch 一次都不发起。
   - **修复**：判断条件从 `!== 'text'` 改成 `=== 'arraybuffer'`，只把 arraybuffer 当段请求。

5. **fetch 在 APP 老 webview 不存在 → 死循环卡住**
   - H5 prep 用 `fetch` 是 OK 的（H5 真 Chrome），APP renderjs 的 webview（尤其 Android 5/6 系统 webview、国产 ROM 自带 webview）**不一定有 `fetch`**。`fetch(url)` 直接抛 ReferenceError → `.catch` → `onError` → `hls.js startLoad()` 重试同一个 pLoader → 死循环。
   - **症状**：console 出现 `[app-pLoader] load playlist: <url>` 后卡着不动，无后续日志，无 error toast。
   - **修复**：改用 **XMLHttpRequest**（APP webview 100% 有）。`xhr.open` / `xhr.send` 都包 try/catch，任何失败转 onError，绝不抛。

6. **`callbacks.onSuccess(event, stats, context)` 第三个参数传 null → "type of null"**
   - hls.js 0.7.6 `loadsuccess(e, t, r)` 第三参数是 loader context（`a = r.frag; this.loaders[a.type] = void 0`）。我之前传 `null` → `a = null.frag` → `a.type` 抛 "Cannot read property 'type' of null"。XhrLoader 调的也是 `callbacks.onSuccess(d, i, a)`。
   - **症状**：`[app-pLoader] parse err: Cannot read property 'type' of null`。
   - **修复**：所有 8 处 callback 调用改成 `(event, {}, context)`。stats 传空对象（hls.js 不强依赖字段），context 必传。

7. **IIFE 字符串内注释里的反引号会把模板字面量提前闭合**
   - 在 template literal 里写 `// hls.js 调 \`new a.pLoader(a)\`` 这种代码格式标记，反引号会闭合外层 template literal → 构建出来的字符串被截断 → parseHlsConfig 收到的是半截字符串 → 求值失败。
   - **修复**：所有 IIFE 字符串内的注释去掉反引号。验证方法：`awk 'NR==242,/^\/\/ #endif/' 文件 | grep -c '\`'` 必须正好 2（开 + 闭）。

**核心教训（这一类问题的通用排查顺序）**：

1. **真机 console 必须加诊断日志**（`[app-pLoader] load playlist: <url>`），跑出 log 才能区分"pLoader 没实例化" vs "pLoader 跑起来了但行为不对"。本文 6 个 bug，前 4 个是"pLoader 没跑"，第 5 个是"跑了但卡死"，第 6 个是"跑了但 throw"，第 7 个是"IIFE 求值就失败"——每种症状对应不同修复点。
2. **断言 simulator 能复现但不能盲信**。node 端 mock Hls + XHR 的测试通过 ≠ APP webview 实际行为（fetch 存在性、module/classic scope、`new Function` 闭包等都有差异）。**最后一道防线是真机 console 日志**，必须把所有分支都打日志。
3. **hls.js 0.7.6 几个反直觉点必须查源码确认**：
   - `loader` / `fLoader` / `pLoader` 三字段并存，pLoader 优先级最高，但只有它被定义时用。
   - playlist load 用 `t.responseType = ""`，**不是** `'text'`。
   - `callbacks.onSuccess(d, i, a)` 三参数是 `(event, stats, context)`，context 必传。
   - hls.js 0.7.6 playlist data **必须是 string**（`e.data.indexOf("#EXTM3U")`），不能用 ArrayBuffer + TextDecoder（那是 1.x+ 路径）。

**诊断命令**（下次再怀疑时跑）：

```bash
# 1. 确认 hls.js 版本 + 关键源码片段
node -e "const s=require('fs').readFileSync('src/uni_modules/yingbing-video/static/html/js/hls.min.js','utf8'); console.log('version:', s.match(/\d+\.\d+\.\d+/)[0]); console.log('pLoader refs:', (s.match(/pLoader/g)||[]).length); console.log('DefaultConfig.loader prototype refs:', (s.match(/loader\.prototype/g)||[]).length);"

# 2. 找 playlist load 路径里 responseType 实际值
node -e "const s=require('fs').readFileSync('src/uni_modules/yingbing-video/static/html/js/hls.min.js','utf8'); const idx=s.indexOf('t.responseType'); console.log(s.slice(idx, idx+100));"

# 3. 找 onSuccess 的真实调用签名
node -e "const s=require('fs').readFileSync('src/uni_modules/yingbing-video/static/html/js/hls.min.js','utf8'); const idx=s.indexOf('callbacks.onSuccess(d'); console.log(s.slice(idx, idx+100));"

# 4. 验证 IIFE 模板字面量内没有多余反引号
awk 'NR==242,/^\/\/ #endif/' src/pages-sub/player/index.vue | grep -c '`'  # 必须正好 2
```

**示例 case**（2026-07-21）：用户报 APP 端 feifei/ffzy 广告过滤失效。最初的"修复"只调对了 string 类型 + 把工具函数内联，但漏了 5 个隐性 bug。每次修一个用户都同步一次真机验证（同步耗时 1-2 分钟），靠 console 日志精确定位下一个 bug。**如果一开始就把所有诊断日志加齐（`load playlist` / `non-playlist passthrough` / `parse err` / `xhr open failed` / `HTTP <status>` 等），可以一次把所有路径都验完，省 4-5 轮往返**。

### ffzy m3u8 广告误删正常 segment：DISC 是均匀分段不是成对广告（2026-07-23）

**症状**：H5 ffzy 源改造（双端 pLoader 统一）后，`[vite proxy] removed 188/130/93 ad segments` 日志热闹，但视频变短（"干到片尾曲"）+ 快进 404 + removed 日志刷屏。

**根因（反直觉）**：ffzy variant 的 `#EXT-X-DISCONTINUITY` 是**均匀分段标记**（每 ~5 段一个），**不是成对包夹广告**。AGENTS.md 早期"成对 DISC 包夹广告"假设（见上例 + `vite.config.ts::rewriteM3U8Text` 旧注释）只适用 feifei-kan 系，ffzy 不适用。实测 52 个 DISC 的奇偶区间（算法认定的"广告区" vs "正常区"）段数/时长/3.333 占比完全无法区分（21% vs 19%），按奇偶配对 strip 误删一半正常 segment。

**连环踩坑**（改造期间）：① unpaired 分支回滚全部（末尾孤立 DISC 导致全部白费）→ 改按条件处理末尾；② unpaired strip 连 `#EXT-X-ENDLIST` 一起删 → hls.js 失去 VOD 标记当 live 反复刷新 variant（removed 日志刷屏）→ ENDLIST 不入广告区；③ **DISC 配对模型本身错** → 改时长匹配。

**最终修复**：放弃 DISC 配对，改用**时长模式匹配**。广告注入器时长组合 `4.87 / 3.33 / 6.37 / 1.73 / 3.33`（~20s，5 段）。扫描连续 5 段 EXTINF，时长匹配（容差 0.15s）才 strip（EXTINF + 紧跟 URL 行），DISC / ENDLIST / 正常 segment 全保留。三处一致：`utils/m3u8-ad-strip/index.ts::stripM3u8Ads` + `ploader-string.ts` + `vite.config.ts::rewriteM3U8Text`，`AD_PATTERN = [4.87, 3.33, 6.37, 1.73, 3.33]`，`isAdCdn = /feifei|ffzy/`。

**关键教训**：
1. 验证广告识别要看 **segment URL 域分布**（全相对 URL = 全同域 = 无外部广告注入）+ 实际播放确认，**不能只看 `removed N` 日志**——DISC 配对会"删得很热闹"但删的是正常 segment。
2. 改算法后必须 **curl 真实 variant + node 跑算法看 segment 数变化 + ENDLIST/DISC 保留**，不能只 esbuild 语法验证。
3. `#EXT-X-DISCONTINUITY` 语义因源而异：feifei-kan 是成对广告包夹，ffzy 是均匀分段。不能假设所有"广告注入器"源都用同一种 DISC 模式。

**诊断命令**：

```bash
# curl variant 看 DISC 数量 (ffzy ~52 个均匀分段, feifei 成对广告)
curl -s "<variant url>" -o /tmp/v.m3u8
grep -c "#EXT-X-DISCONTINUITY" /tmp/v.m3u8
# 找广告时长组合 4.87/3.33/6.37/1.73/3.33
node -e 'const s=require("fs").readFileSync("/tmp/v.m3u8","utf-8").split("\n").filter(l=>/^#EXTINF:/.test(l.trim())).map(l=>parseFloat(l.trim().match(/#EXTINF:([0-9.]+)/)[1]));for(let i=0;i<=s.length-5;i++){const d=s.slice(i,i+5);if(Math.abs(d[0]-4.87)<.15&&Math.abs(d[2]-6.37)<.15)console.log("广告 seg#"+i+": "+d.join("/"))}'
```

**示例 case**（2026-07-23）：用户报改造后 ffzy 广告"删多了 + 快进 404"。curl variant 发现 52 个 DISC，奇偶区间段数分布几乎相同（都 5 段为主），证明 DISC 是分段不是广告。定位唯一真广告（seg#89-93，时长 4.87/3.33/6.37/1.73/3.33，6 分钟处）。改时长匹配后精确 strip 5 段，视频完整。详见 `docs/PLAYER-ADSTRIP-UNIFY-SPEC.md` §12 + memory `project-m3u8-adstrip-duration-pattern`。

### ffzy 广告块尾部跨域漂移：前 3 段签名稳、后 2 段漂，只用前 3 段做判据（2026-08-01）

**症状**：用户贴某广告 CDN 域名下的 `mixed.m3u8`，报"广告过滤完全失效 / 广告去多了"。直觉怀疑是 commit `227b1b9`（2026-07-29 量子资源适配）改坏了 ffzy 的过滤逻辑。

**真因（不是 commit 改坏了）**：这条 URL 广告块 seg#89–93 实测时长 `4.867/3.333/6.367/2.100/2.967`。前 3 段与上面 2026-07-23 记录的旧 pattern `[4.87,3.33,6.37,1.73,3.33]` **完全一致**，但**第 4/5 段漂移**：旧 `1.73/3.33` → 新 `2.10/2.97`，差 0.36 > 容差 0.15 → 旧 5 段 `pattern.every(... < tolerance)` 直接 0 命中 → 广告照播。

**为什么不是 commit `227b1b9` 回归**（`git show 227b1b9 -- src/utils/m3u8-ad-strip/index.ts` 验过）：
- 那次 diff **纯新增**了量子资源的 `run-length + transition` 动态检测段（放在 ffzy `AD_PATTERNS[0]` 扫描之后独立跑），对 ffzy pattern `[4.87,3.33,6.37,1.73,3.33]` 一字没改。
- `ploader-string.ts` 同样只新增、不动旧块。
- 在这条 URL 上把 `227b1b9^`（旧）和 `227b1b9`（新）的 ffzy 算法都跑一遍，**两版 0 命中结果完全相同**。是这个具体源的尾部恰好漂到 pattern 外了，看起来像"刚改完就失效"。

**DISC 语义又变了**（本例跟 2026-07-23 相反）：这条 URL 全文件只有 3 个 DISC，seg#88 后、seg#93 后正好包夹广告块 seg#89–93 → **本例 DISC 是成对包夹广告**。但仍然**不能靠 DISC 配对**判广告——不同 ffzy 源 DISC 语义不同（feifei-kan 成对包夹 / ffzy 此处均匀分段 / 这里又成对），按时长模式匹配仍是唯一可移植判据。

**修复**：把"是否广告"的判据从"5 段全中"改成"**前 3 段签名命中**（`4.87/3.33/6.37`，跨 ffzy 域稳定）+ 命中后 strip 整块 5 段"。`blockLen` 与"是否命中"分离：

```ts
// src/utils/m3u8-ad-strip/index.ts :: AD_PATTERNS[0]
const AD_PATTERNS = [
  // 匹配只用前 3 段时长签名, 实际 strip 整块 blockLen=5 段 (ffzy 广告块 ~5 段 / ~20s)
  { pattern: [4.87, 3.33, 6.37], tolerance: 0.15, blockLen: 5 },
]
// 主循环: 命中后 end = Math.min(i + blockLen, extinfIdx.length), strip [i, end), i = end - 1
```

**三处必须同步改**（AGENTS.md 反复强调的约定，monorepo 后路径）：
- `packages/m3u8-strip/src/index.ts`（`@zplayer/m3u8-strip` 包，算法真相源）—— pattern + 主循环 + 注释
- `apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts` —— IIFE 内联副本（不 import 包，hls.js pLoader 跑在 renderjs webview 看不到父模块），算法必须手抄一致
- `apps/mobile/vite.config.ts::rewriteM3U8Text` —— **不需要改**，它 `import { stripM3u8Ads } from '../../packages/m3u8-strip/src'`（相对路径源码，绕过 externalize-deps ESM 冲突，Task 3 Gap 8）复用算法源
- `apps/desktop/src/utils/m3u8-ad-strip/ad-strip-loader.ts` —— desktop hls.js custom loader，`import { stripM3u8Ads } from '@zplayer/m3u8-strip'`（应用代码走 vite serve，Task 7）
- 防漂：`scripts/verify-ploader-parity.mjs`（`pnpm --filter @zplayer/mobile verify:ploader`）回归样例锁死

**验证流程**（改完必跑）：
1. curl 你那条 variant → 确认拿到的 m3u8 是真广告源
2. node 跑算法：`extinf 274 → 269`（删正好 5 段）、`DISC 3 全保留`、`ENDLIST 保留`、总时长 `1097s → 1078s`（-19.6s ≈ 一个广告块）
3. `npx tsx` eval `buildPLoaderString('/__proxy/')` IIFE + 桩 XHR：日志 `[pLoader] removed 5 ad segments from mixed.m3u8` + `extinf 269 / DISC 3 / ENDLIST true`
4. **只看 `removed N` 日志不够**——DISC 配对误删也会"删得很热闹"但删的是正常 segment。必须对 ts URL 域分布 + 实际播放确认。

**诊断命令**（贴新 ffzy 域失效时跑）：

```bash
# 1. curl variant 拿真 m3u8
curl -s "<variant url>" -o /tmp/v.m3u8
# 2. 看广告块前 3 段签名是不是仍是 4.87/3.33/6.37；后 2 段漂到哪
node -e 'const s=require("fs").readFileSync("/tmp/v.m3u8","utf-8").split("\n").filter(l=>/^#EXTINF:/.test(l.trim())).map(l=>parseFloat(l.trim().match(/#EXTINF:([0-9.]+)/)[1]));for(let i=0;i<=s.length-5;i++){const d=s.slice(i,i+5);if(Math.abs(d[0]-4.87)<.15&&Math.abs(d[1]-3.33)<.15&&Math.abs(d[2]-6.37)<.15)console.log("广告候选 seg#"+i+": "+d.map(x=>+x.toFixed(3)).join("/"))}'
# 3. 直接调 stripM3u8Ads 看 strip 数
node -e 'import("./src/utils/m3u8-ad-strip/index.ts").then(({stripM3u8Ads})=>{const t=require("fs").readFileSync("/tmp/v.m3u8","utf-8");const o=stripM3u8Ads(t,{baseUrl:"https://cdn.example.com/x/mixed.m3u8",hostname:"cdn.example.com",rewriteUri:l=>l});console.log("extinf", (t.match(/^#EXTINF:/gm)||[]).length, "->", (o.match(/^#EXTINF:/gm)||[]).length, "DISC", (o.match(/#EXT-X-DISCONTINUITY/g)||[]).length, "ENDLIST", /#EXT-X-ENDLIST/.test(o))})'
```

**示例 case**（2026-08-01）：用户贴 `cdn.example.com/20230104/32915_2fb357b7/2000k/hls/mixed.m3u8?sign=...`，报广告过滤失效 + 怀疑量子 commit。curl 发现广告块 seg#89–93 时长 `4.867/3.333/6.367/2.100/2.967`：前 3 段与老 pattern 一致、后 2 段从 `1.73/3.33` 漂到 `2.10/2.97`（差 0.36 > 容差），老 5 段 pattern 0 命中。改"前 3 段签名 + blockLen=5 strip 整块"后，命中 seg#89、strip 正好 5 段、DISC 3 全保留、ENDLIST 保留、总时长 -19.6s。详见 memory `ffzy-ad-tail-drift`。

**关键教训**：
1. ffzy 广告注入器**跨域不共享尾部时长**——前 3 段（4.87/3.33/6.37）是注入器固有的切片结构特征稳定，第 4/5 段是内容相关时长会漂。判据只用前 3 段，尾部靠 `blockLen` 吞整块。
2. 一遇 ffzy 某域"过滤失效"先 `git show` 怀疑的 commit 看到底改没改 ffzy pattern，再 curl variant 看尾部漂到哪——别先怀疑代码、先怀疑数据。
3. 三处一致性（`index.ts` + `ploader-string.ts` + vite 复用）是硬约定，改一处漏另一处必出双端行为不一致的 phantom bug。

**会复发 + 预防（2026-08-01 补）**：尾部漂移会持续发生（注入器会按地区/时段换广告素材，尾部时长跟着变），但**算法层已免疫**——判据只认前 3 段 bumper，不再依赖会漂的尾部。再加两道防线防"再次失效时排查跑空"：

1. **回归样例双向锁死**（`scripts/verify-ploader-parity.mjs`）：旧尾部 `1.73/3.33` + play9 实测漂移尾部 `2.10/2.97` 两个样本都进回归，将来改算法时若任一尾部失配 → 一致性脚本立刻 fail（`pnpm` 无脚本别名，直接 `node scripts/verify-ploader-parity.mjs` 跑）。还有一条"漂移尾部 + 跨 DISC"样例防 `blockLen` 越界 `end=` 兜底回归。

2. **0-命中现场留档**（`index.ts::recordStripMiss` + `ploader-string.ts` IIFE 内同名逻辑）：白名单域跑出 0 段 = 大概率又漂了。自动把 `{baseUrl, hostname, extinfDurs}` 环形存 20 条进 storage（`utils/index.ts` 走 `uni.setStorageSync`、pLoader 走裸 `localStorage` 因为 webview 看不到 `uni`）。下次同源失效直接 `readStripMissLog()` 看哪几段时长变了，不用等用户贴 URL。失败一律 `try/catch` 静默——留档是诊断辅助，绝不影响播放。
   - 注意 ploader-string 的留档块**全用字符串拼接、零反引号**（IIFE 在外层 template literal 内，反引号会闭合外层，见上面 7-bug #6 坑），且不能 import（webview 看不见父模块），一切自包含。

### ffzy online6 4 段 pod 漂移+旋转漏网 + 量子检测误删正片：DISC 脊柱检测 + 量子门控（2026-09-06）

**症状**：desktop 播 ffzy play9 源（`vip.ffzy-play9.com/.../mixed.m3u8`），日志先报 `0 segments matched AD_PATTERNS ... possible pattern drift`，随后 `removed 122 ad segments from mixed.m3u8`；但播放到 1:35:52 仍看到广告。

**根因**（三层，全部 curl + node 实测）：

1. **master 清单 0-命中警告是误报**：警告发生在 `onManifestLoading`（处理 index.m3u8），master 清单没有 `#EXTINF` 分段，0 命中是必然。还把 master 空现场写进 `recordStripMiss` 白占 20 条诊断环形配额。
2. **4 段 online6 pod 顺序签名被绕过**（用户看到的广告，位于原始时间轴 1:35:50-1:36:06；0:28:16 处 pod2 同样漏）：实测中段从 3.76/2.80 漂到 4.00/2.56（各差 0.24 > 容差 0.15），且出现**旋转起始**形态 `2.920/6.960/4.000/2.560`。注入点固定（正片 ~6/28/60/95min 各一个 pod），但**广告素材时长每次请求会换**——同一 URL 三次抓取，pod4 一次旋转形态一次漂移形态，而段数/DISC 稳定（2168/9）。
3. **量子 run-length 检测在 ffzy 误删 112 段正片（最重）**：`removed 122` = 112 误删正片 + 10 真广告（2×5 段 pod）。ffzy-play9 正片有 7 处 ≥5 段连续 4.000s run（片中 6 处 + 片尾 62 段 ≈4.1 分钟），判据：这些段码率 1167~2293kbps 与正片分布 1117~3024 重合（pod 广告段 2732±534 明显更高）、不在 DISC 包夹内、片尾 4 分钟不可能是广告。"正片 4.000s run 最长 4 段"的不变量只在 cdnlz 域族实测过，对 ffzy 不成立。

**修复**（`packages/m3u8-strip/src/index.ts` + `ploader-string.ts` 内联副本同步 + parity 回归锁死）：

1. **DISC 小块脊柱检测**：DISC 双侧包夹的**内部块**（首尾块跳过——半包夹时正片与广告同块，整块判定会误删同块正片）、≤6 段、块内任意连续三段命中脊柱 `[6.96±0.15, 4.0±0.35, 2.7±0.35]`、块总时长 10~25s → 整块判广告。顺序无关（旋转免疫）、中段漂移容忍到 0.35。均匀 ~4.17s 分段形态的正片小块（feifei-kan 2026-07-23）不含 6.96 脊柱，不误伤。
2. **量子检测门控**：只对 `/cdnlz|lz-cdn/` hostname 跑。feifei/ffzy 只走 AD_PATTERNS + 脊柱检测。
3. **master 0-命中跳过**：`extinfIdx.length === 0` 时不警告不留档。
4. **残留哨兵（同日补，主动发现层）**：strip 后幸存的 DISC 内部小块（混合块结构判据 `findResidualSuspectBlocks`：存在 ≥20 段内容巨块时，巨块间包夹的 3~10 段小块；均匀分段形态不判；OP/ED 块 ≥20 段天然不命中）自动 `console.warn` + 留档 `readResidualSuspectLog()`（key `__m3u8_residual_ad_suspect_log__`，环形 20 条，与 recordStripMiss 同 storage 通道）。新形态广告出现第一次就会被记录，不再依赖肉眼。**开发期诊断脚本**：`node scripts/analyze-m3u8.mjs <url|文件> [--at=HH:MM:SS]` 一条命令输出 ad-CDN 判定 / 块结构表 / strip 结果 / 残留可疑块 / 时间戳到块的定位（用户报"几点几分看到广告"直接用）。

**验证**：`node scripts/verify-ploader-parity.mjs`（14 样例：漂移/旋转/完整 4 pod=18/量子门控正反样例/均匀 4.2 不误伤/半包夹不误删）+ `pnpm --filter @zplayer/m3u8-strip test`（33 用例）+ 真实 URL 复跑：2168→2150（恰好删 4 个 pod = 18 段），DISC 9→1，ENDLIST 保留，被删时长序列与 4 个 pod 完全吻合。

**关键教训**：
1. `removed N` 日志大 ≠ 删得对——122 里有 112 段是正片。验证必须看被删段的码率分布 / DISC 上下文 / 时间位置合理性，不能只看日志。
2. 域族检测器跨域族复用前必须重验前提不变量（量子检测的 4.000s run 不变量在 ffzy 不成立）。
3. 枚举式顺序时长签名对会变形的注入器是猫鼠游戏；块级结构特征（DISC 包夹 + 时长脊柱、顺序无关）抗漂移。
4. 帧率指纹对帧对齐的广告 pod 天然失效（pod 四段全部 50fps 对齐），不能当万能兜底。

### desktop AniSkip 自动跳过：解析链全跳失败的 4 个独立根因（2026-08-29）

**症状**：`186b077` 上线的 AniSkip OP/ED 自动跳过从不生效。console：`[intro-skip] 解析链 15s 超时，放弃` + `→ 403 graphql.anilist.co` + `片名解析失败（静默降级）: 名侦探柯南国语`。三级降级 / 超时兜底 / store / Player.vue 集成本身全对，日志里的 warn 是设计中静默降级在正常工作——**错在解析链每一跳的具体外部契约**。

**4 个根因（全部 curl/node 实测验证）**：

1. **AniList 403 = desktop 自己注入的 Chrome UA**。`apps/desktop/electron/main.js::buildResourceHeaders` 给所有 `zplayer:fetch` 兜底注入 Chrome UA；AniList 的 Cloudflare 检测「UA 自称浏览器但 TLS 指纹不是」直接 403（响应体 ~6KB CF 错误页）。实测矩阵：node fetch 默认头 → 200；+Chrome UA → 403；curl 默认 UA → 200；curl + Chrome UA → 403。**该网络下 AniList 直连本来就是通的**。修复：`NO_BROWSER_SPOOF_HOST_PATTERNS`（anilist.co / aniskip.com）跳过 UA/Referer 注入。
2. **AniSkip 路径 404**：`buildAniskipUrl` 拼 `/api/v2/skip-times/...`，官方端点是 **`/v2/`**（spec 从设计时就写错，一路带进代码——文档里的 API 契约要用 curl 验过才能信）。
3. **AniSkip 必填参数 `episodeLength`**：不带 → 400（"episodeLength must not be less than 0"）。**必须传 0（=不过滤）**：传真实时长会被严格过滤（与库内时长差 ~3% 即 found:false，实测 FMA:B ep1 库内 1469s、传 1420 就没了），CMS 流时长与 AniSkip 库内值差几十秒是常态。修复后 `/v2/skip-times/5114/1?types=op&types=ed&episodeLength=0` 返回完整 OP/ED。
4. **「国语」连写后缀没剥**：`title-normalize.ts` 的噪声剥离要求空格边界，`名侦探柯南国语` 剥不掉 → AniList 搜「名侦探柯南国语」0 命中，搜「名侦探柯南」→ MAL 235。而 `tmdb.ts::cleanTmdbKeyword` 无边界要求会剥——两处行为不一致。修复：normalizeTitle 中文噪声词改无边界剥离（与 cleanTmdbKeyword 同策略），英文词保留 `\b`。

**连带修复**：

- **解析链顺序**：原「TMDB → AniList」串行把被墙的 TMDB 放第一跳（最多 4 请求 × 10s），烧光 15s 安全网后能成功的 AniList 根本轮不到跑。改为 **AniList 直查优先（中文别名常命中且直连可达）→ 失败走 TMDB 增强**。
- **垃圾响应不落档**：原实现把 AniSkip 的任何响应（含 Cloudflare 403 HTML）都落档为空区间 `{ fetchedAt }`，一次网络抖动该集就**跨会话永久静默失败**。改 `isAniskipNoDataResponse`：只有 `found:false` 的 JSON（官方 404 体）才落档。
- **代理分发**：main.js 原来只对 themoviedb.org 走本地代理探测（`isTmdbHost`），http.ts 注释声称的「anilist/aniskip 跟随本地代理」没实现。改 `isProxyOptionalHost` 三域名统一。

**现状注记（2026-09-08）**：AniSkip 在线解析链此后已整体移除（改为纯本地手动标记 + 全局默认两级降级），本节的 `NO_BROWSER_SPOOF_HOST_PATTERNS` / AniSkip 契约细节仅存于历史记录，代码中已无对应实现；但「buildResourceHeaders 对所有 URL 兜底注入 Chrome UA + Referer，接入 Cloudflare 防护的海外 API 前先 curl 验 UA 敏感性」的教训仍然有效。

**诊断命令**（怀疑「跳过不生效」时先跑，区分网络/契约/数据三层）：

```bash
# 1. AniList 连通性 + UA 矩阵（200=通；Chrome UA 403=CF 拦 UA，不是网络问题）
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://graphql.anilist.co -H "Content-Type: application/json" -d '{"query":"{Media(id:16498){id}}"}'
curl -s -o /dev/null -w "%{http_code}\n" -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145" -X POST https://graphql.anilist.co -H "Content-Type: application/json" -d '{"query":"{Media(id:16498){id}}"}'
# 2. AniSkip 契约（found:true → 端点/参数对；404 JSON = 该集无数据；HTML = 被拦）
curl -s "https://api.aniskip.com/v2/skip-times/5114/1?types=op&types=ed&episodeLength=0"
# 3. AniList 中文别名直查是否命中（连写后缀剥干净没）
node -e "fetch('https://graphql.anilist.co',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'query(\$s:String){Media(search:\$s,type:ANIME){id idMal title{native}}}',variables:{s:'名侦探柯南'}})}).then(r=>r.json()).then(j=>console.log(j.data))"
```

**关键教训**：
1. **「解析链超时」≠ 下一跳死了**。15s 安全网 fire 之前 TMDB 可能还在挂起占坑；看 `[ipc-fetch]` 日志要配对看「请求行」和「响应行」——只有请求没有响应 = 挂起（被墙），403 + 大响应体 = Cloudflare 拦截而非上游业务拒绝。
2. **注入浏览器 UA 是双刃剑**：对验 UA 的国内 CDN（bilivideo/夸克）必需，对 Cloudflare 站的 API 是自杀（TLS 指纹对不上）。**新接入海外 API 时先 curl 验 UA 敏感性**再决定 header 策略。
3. **spec/plan 里的 API 契约不经过 curl 验证就会以讹传讹**（本次 `/api/v2` 从 spec 一路带进代码 + 测试）。外部 API 的路径/参数/响应形态要拿真实 curl 输出写进 spec（含 404/400 的真实 body）。
4. **「落档空区间」必须区分权威无数据和网络垃圾**——持久化缓存的负向结果一旦写错，比不缓存还糟（永久静默失败）。

### mobile H5 `/__proxy/` 不跟随系统代理 + ghproxy 镜像已死：直播模块空数据（2026-08-29）

**症状**：mobile H5 直播模块加载不出数据，console 里 `/__proxy/` 请求成片 502（body 是 `fetch failed`）；desktop 端一切正常。这种「desktop 好 / H5 挂」的不对称，先怀疑 **mobile 的 vite dev 代理不走系统代理**。

**根因（两层，都要看）**：

1. **代码层**：`apps/mobile/vite.config.ts` 的 `/__proxy/` 中间件用 Node fetch 转发上游请求，**Node fetch 不跟随 Windows 系统代理**（也不读 `HTTP_PROXY` env，除非启动 dev server 时显式带）；被墙上游（GitHub raw/镜像、TMDB 等）Node 直连必挂 → 中间件 catch 返回 502 `fetch failed`。desktop 端 Electron 跟随系统代理（Chromium），所以同一条 URL 桌面能通。
   修复：探测本机本地代理（7890/7897 等常见端口 + env + Windows 注册表，端口表与 desktop main.js `TMDB_PROXY_PORTS` 保持一致），探测到后所有**公网** http(s) 上游统一走 undici `ProxyAgent`（原来只对 themoviedb.org 生效，现推广到全部公网上游，与 desktop 行为对齐）；`localhost`/私网目标（LAN IPTV 源 192.168.x.x、本地 LLM localhost:11434）仍直连不走隧道。
2. **数据层**：这条直播源 URL 用的 `ghproxy.net` 镜像**已经死了**——TCP 能连上但 TLS 握手直接被掐，走代理也一样 000。ghproxy 系镜像（ghproxy.com → mirror.ghproxy.com → ghproxy.net → …）轮换烧掉是常态，**源 URL 挂了先换镜像再怀疑代码**。实测可用替代（同一份 best-fan/iptv-sources 内容）：`https://ghfast.top/<原URL>`、`https://gh-proxy.com/<原URL>`、`https://cdn.jsdelivr.net/gh/best-fan/iptv-sources@master/cn_cctv.m3u8`。

**顺带结论**（同一份 console log 里的其它报错，都不是直播模块的问题）：
- `zy.jinchancaiji.com` 502：DNS 级失败（0.02s 即断），走代理也不通 → **域名已死**，视频源健康检查失败属预期，删源。
- `m3u8.apiyhzy.com` 403：上游 WAF 拦非 Chromium 的 TLS 指纹（curl 带 Chrome UA 也 403）。desktop 真 Chromium 渲染层 fetch 能过，H5 经 Node 中间件转发过不了，代理层无解。
- 坚果云 WebDAV 403：**不是密码错**（错密码返回 401，实测），也不是代理丢认证头（mobile 端 `Authorization` 有透传）；403 = 认证被接受但资源访问被拒 → 查 mobile 端同步设置里存的坚果云账号/应用密码是否与 desktop 一致、账号是否被限流。

**诊断命令**（下次「H5 某模块数据加载不出」先跑这三步，区分上游死/被墙/代码三层）：

```bash
# 1. 上游到底死没死：curl 直连（不过系统代理，和 Node fetch 同路径）。000=直连挂，403/502=上游拒绝
curl -s -o /dev/null -w "%{http_code}\n" -m 15 "https://ghproxy.net/"
# 2. 本机有没有活的代理隧道（desktop 端走的就是它；204=隧道通）
for p in 7890 7897 10809; do curl -s -o /dev/null -w "port $p -> %{http_code}\n" -m 5 -x "http://127.0.0.1:$p" "https://www.gstatic.com/generate_204"; done
# 3. 回放 /__proxy/ 看真实报错体（`fetch failed` = Node 连不上上游；403/502 透传 = 上游自己拒的）
curl -s -m 20 "http://localhost:9423/__proxy/<encoded-url>"
```

**补全（2026-08-30，真正的根因）**：上面只修到网络层，直播模块「0 频道」的**主因**在中间件的 m3u8 改写：

- **现象升级**：修完代理后仍 0 频道，健康检查报「列表为空或格式无法解析」（不是 HTTP 错误文案）→ 说明 fetch 有响应但解析出 0 条。且用户当前源根本不是 ghproxy 那条，而是聚合插件导入的 `builtin_zbds`（`https://live.zbds.top/tv/iptv4.m3u`，直连完全正常）。
- **真因**：`/__proxy/` 对所有 `mpegurl` 响应无条件做 URI 改写（为 hls.js 防 CORS 设计）。IPTV **频道清单 m3u** 也走这条路径 → 每个频道 URL 被包成 `/__proxy/http%3A%2F...` 相对路径 → `parseM3uSource` 只认 `http` 开头的 URL 行 → 全部丢弃 → 0 频道。桌面端 `proxyUrl` 原样返回不走中间件，所以只有 H5 坏。
- **修复**：改写前嗅探 body —— 含 `#EXT-X-` 标签才改写（HLS master 必有 `#EXT-X-STREAM-INF`，media 必有 `#EXT-X-TARGETDURATION` 等；频道清单一个都没有，zbds/cn_cctv 实测 0 个）。同时 `useLiveHealth.runCheck` / 直播页 `syncSource` 补 2xx 状态码检查（502 错误页 body 之前被当列表解析，把 HTTP 失败伪装成「格式问题」）+ 失败 toast 带上真实错误。
- **验证**：curl `/__proxy/` 后频道 URL 保持原始 `http://`、字节数与直连一致；真 HLS master（test-streams.mux.dev）仍被改写；浏览器实测 zbds 源 488 频道渲染 + CCTV1 播放页正常拉起。

**关键教训**：
1. `502 fetch failed` 是 vite 中间件 catch 出来的，**意思是「Node 直连上游失败」**，不一定是上游死了——上游可能只是被墙，而 desktop 走系统代理所以通。先 curl 直连（步骤 1）+ curl 走代理（步骤 2）做二维分类。
2. ghproxy 系 GitHub 镜像会轮换烧掉，源 URL 里出现 ghproxy 字样且 000 时，先试 ghfast.top / gh-proxy.com / jsdelivr 换镜像。
3. 中间件响应码语义：400=URL 没带对，502=Node fetch 抛异常（catch），其余状态码全部是上游原样透传（含 403）。
4. **「fetch 成功但解析 0 条」和「fetch 失败」是两类故障**。健康检查/同步必须先查状态码再解析，否则 502 错误页被当内容解析，错误文案把网络故障伪装成「格式问题」，排查方向直接跑偏。
5. **「desktop 好 / H5 坏」的第三种模式**：除了「Node fetch 不跟随系统代理」，还有「`/__proxy/` 会改写响应体」——desktop 拿原始字节、H5 拿改写后的文本。凡是代理改写响应内容，都要想清楚下游有没有把它当**数据**（而不是播放流）解析的路径；内容改写必须有可靠的内容形态判别，不能只看 Content-Type。
6. **排查别停在第一层**：昨天 curl 验证 ghproxy 死了就下了结论，没查用户当前源其实是另一条（zbds）。console 报错的 URL ≠ 用户正在用的 URL——先看 store 里 `currentSourceId` 指向谁。

### Edge TTS 听书 mobile 端连接失败：Origin/UA 校验 + 每 IP 握手节流（2026-09-05）

**症状**：mobile 端小说听书报 `[tts] 引擎错误: Edge TTS 连接失败`，console 见 `wss://speech.platform.bing.com/... WebSocket connection failed`。desktop 端正常。

**根因（两层叠加）**：

1. **服务端校验 Origin/UA（实锤）**：2026-09 起 Edge TTS 端点要求 Edge 系头。同刻 A/B 实测——无 Origin/UA → 403；浏览器真实头（localhost Origin + Chrome UA）→ 403；`Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold` + UA 含 `Edg/<版本>`（与 Sec-MS-GEC-Version 对应）→ 101。引擎注释「浏览器仅靠查询参数即可（lobe-tts 方案）」已过时。desktop 没坏是因为走 Electron 主进程桥伪造了头。
2. **每 IP 握手节流（叠加）**：带正确伪造头也会间歇 403，与请求方法/头顺序/TLS 指纹无关（raw 复刻 ws-lib 头顺序照样 403，而 ws-lib 同时段拿过 101），只与静默时长相关——反突发限流，静默数分钟后恢复。**诊断时连续打握手会把配额打光**：测出一次 403 就停，等 5 分钟以上再测单次。

**修复（`packages/shared/src/novel/tts/edge-tts-engine.ts` + `apps/mobile/vite.config.ts`）**：

- **APP**：`uni.connectSocket({ url, header: EDGE_FORGED_HEADERS, multiple: true })` + SocketTask→WebSocket 形状适配（`createUniEdgeSocket`；回调参数传普通对象，APP 逻辑层无 DOM Event；二进制帧原生给 ArrayBuffer 与 `binaryType='arraybuffer'` 路径一致）。检测条件：`typeof WebSocket === 'undefined' && uni.connectSocket 存在`（H5 两者都有故天然排除）。
- **H5 dev**：vite dev server 加 `/__ws-proxy/` upgrade 处理（`server.httpServer.on('upgrade')`）——浏览器握手透传，仅替换 Origin/UA 两行（保留 Sec-WebSocket-Key/Version/Extensions），之后纯字节管道转发到上游 TLS，不依赖 ws 包。引擎 H5 侧 `h5ProxyWsUrl()` 换同源代理 URL（`process.env.UNI_PLATFORM === 'h5'` 编译期替换判定）。
- **H5 prod**：无 dev server 无法伪造头，听书不可用（已知限制）；iOS 上 `User-Agent` 自定义头可能被原生层忽略（Android 为主要目标）。

**关键教训**：
1. 外部端点的「过时认知」要用**同刻 A/B 实测**推翻——第一轮三变体（无头/浏览器头/Edge 头）对照一次定性，避免在单一变体上反复试探。
2. 间歇性 403 先怀疑节流再怀疑方法：连续重试只会让节流更热，把「方法 A/B」做成「时间噪声」，两头都测不准。正确姿势是每个变体单发、间隔 >5 分钟。
3. 时钟偏差检查（对照 HTTP Date 头）是 GEC 类时间令牌 403 的标准排除项——本机偏差仅 1.3s，排除。

### APP 听书 "TextEncoder is not defined"：APP 逻辑层整条浏览器播放链都不可用（2026-09-06）

**症状**：H5 听书正常，安卓 APP 报 `听书失败:TextEncoder is not defined（可在听书条切换本地语音）`。上一条（2026-09-05）修的 uni.connectSocket 连接方案**从未真正跑通过**——TextEncoder 挡在合成第一步（token 生成 / SSML 切分都在建连之前），后续链路全是未经验证的假设。

**根因**：`edge-tts-engine.ts` 的合成→播放链路按浏览器环境写，APP-VUE 逻辑层是**独立 V8 isolate（无 DOM/BOM）**，链路上共 7 个 API 缺失，修掉一个只会撞出下一个：

| API | 用途 | 降级方案 |
|---|---|---|
| `TextEncoder`（77/209 行） | GEC 令牌 / SSML 按字节切分 | 手写 UTF-8 编码（`utf8Encode`，sync/crypto.ts 同款） |
| `TextDecoder`（223/288 行） | 切分回读 / **每帧音频 header 解析** | 手写 UTF-8 解码（`utf8Decode`） |
| `crypto.subtle` | GEC 令牌 SHA-256 | `@noble/hashes/sha256` 纯 JS（shared 已有依赖，sync 模块已验证） |
| `Audio` / `URL.createObjectURL` / `Blob` | 合成结果播放 | **临时文件 + `uni.createInnerAudioContext`**（`app-audio.ts`） |

**修复**（`packages/shared/src/novel/tts/edge-tts-engine.ts` + 新增 `app-audio.ts`）：

1. **编解码/哈希降级**：`utf8Encode`/`utf8Decode` 优先原生、降级手写（含代理对）；`sha256HexUpper` 优先 WebCrypto、降级 noble（顺带修好 H5 非 https 局域网访问时 crypto.subtle 不存在的潜在问题）。
2. **播放双路径**：合成结果统一为 `Uint8Array`，`playBytes()` 分流——`canUseBrowserAudio()`（H5/desktop 渲染层）维持 Blob→objectURL→`<audio>`；APP 逻辑层走 `createUniAudioPlayer()`。
3. **APP 音频播放**（`app-audio.ts`，运行时能力检测不用 #ifdef，shared 源码同时进两端构建）：MP3 字节 → 手写 base64 → **plus.android `java.io.FileOutputStream` + `android.util.Base64.decode` 同步直写**（`novel-export.ts::writeBinaryViaAndroidIO` 同款已验证模式；cache-video/fs.ts 实测 plus.io FileWriter.onwrite 有 race、`uni.getFileSystemManager` App 端不支持）→ `innerAudioContext.src = file://绝对路径` 播放；iOS 降级 plus.io FileWriter+Blob（带 10s 超时）。临时文件 `_doc/.tts_<ts>_<rand>.mp3` 每次一个新文件（避免覆盖正在播的文件），destroy 时 fire-and-forget 删除。
4. **`uniSocketAvailable()` 加固**：判定改为「非浏览器（无 window/document）+ uni.connectSocket 存在」——即使未来 uni-app 在逻辑层塞了全局 WebSocket polyfill 也优先 uni socket（浏览器 ws 无法伪造 Origin/UA 头必 403）。
5. **`createUniEdgeSocket` 必须带空回调调用 `uni.connectSocket`**（第二层坑，真机 20:50 实测 `task.onOpen is not a function`）：uni runtime（`@dcloudio/uni-app-plus/dist/uni.runtime.esm.js::promisify`）的约定——**参数不带 success/fail/complete 时返回 Promise（内部 `resolve()` 无值，SocketTask 根本没交给调用方）**；带任一回调时 `invokeApi` 才透传内部 `createSocketTask` 建的 SocketTask（`onOpen/onMessage/onError/onClose/send/close`，二进制帧经 `base64ToArrayBuffer` 还原成 ArrayBuffer）。`multiple: true` 在该 runtime 里根本不被解构（并发本就是 socketTasks 数组内建），属无效参数。已加防御：返回值缺 `onOpen/onMessage` 直接抛语义化错误。
6. **诊断日志齐备**（AGENTS 教训：一次验完所有分支）：`app 播放: N bytes → 临时文件` / `app 临时音频已写盘: <path>` / `app audio onError: <errMsg>`。

**段间停顿优化（2026-09-06 同日，真机确认能出声后用户报「一句话一句话之间停顿很久」）**：每段朗读完毕才从头合成下一段（新建 WebSocket → TLS 握手 → 等服务器合成 → 写文件 → 起播 ≈ 1~4s），段落越短停顿越明显；深度 1 的预取治标不治本——对话体小说一句一段（音频 1~3s），消费比生产快，预取永远追不上。最终方案 = **播放期预取 + 常驻合成会话**：

- **协议前提实测**（`apps/mobile/scripts/test-edge-session.mjs`，node + ws 包带伪造头连真实端点）：① 服务器在 turn.end 后**不主动断开**连接；② 同一连接 turn.end 后立刻发下一条 ssml 正常出结果，**第二段合成仅 ~0.3s**（无第二次握手）；③ 两条 ssml 预先连发服务器按序排队（pipelining 可行，实现仍逐条发送保守处理）。实验脚本可复跑，连续握手注意每 IP 节流。
- **`EdgeSynthesisSession`**（edge-tts-engine.ts 导出，MockWebSocket 单测覆盖）：整场听书共用一条 WebSocket；`request(messages, priority)` 排队顺序合成；请求完成**不关连接**；连接失败/断开/30s 超时 → 当前+排队请求全部以 `EdgeConnectError` 拒绝（调用方决定重试），下次 request 自动重连（新 token）；**不自动重连**（防网络不可用热循环）。`priority` 请求（播放路径缓存未命中）：清掉未开始的预取 + 掐断在途预取（关连接重连），保证直播请求不被排队阻塞。
- **预取**：`NovelTtsEngine.prefetch?(text)` 可选接口；控制器 `speakFrom`/`handleUtteranceEnded` 在 speak(第 N 段) 的同时 prefetch(第 N+1 段)，预取请求排在常驻连接队列里（合成吞吐 ~10x 实时播放，必然在消费前完成）；缓存按**段落全文**为 key（上限 3 条）并记录语速/语音——`setRate`/`setVoice` 时清空（防止 restartCurrent 吃到旧参数音频）+ 消费时校验双保险。预取失败（reject）→ 消费方返回 null → 现场合成（priority 插队）兜底，不跳段。
- **desktop 桥路径**：~~bridge 是一次性 IPC，无会话概念，保持每段一次合成 + 预取 promise 缓存~~（**2026-10-02 已退役**：桌面桥收编为 EdgeTransport 常驻会话，见文末「TTS 传输缝 + 控制器收编」）；预取不接管 `bridgeAbort`（否则 speak 开头的 abortBridge 会误杀在途预取）。
- **实测数据**：握手 ~0.8s + 单段合成 ~0.3s → 常驻会话下除第一段外全部零等待命中，段间只剩写临时文件+起播（~0.1-0.3s）。第一段/seek 后仍需一次完整连接+合成（~1-2s），协议固有成本。
- **取消语义**：播放路径看 `gen`（每次 speak()/stop() 递增，isStale 闭包）；预取请求靠 session 队列生命周期（stop → session.reset 统一拒绝），speak() 换段**不**重置 session（连接跨段落存活是零握手的前提）。
- **回归**：`npx vitest run src/novel/tts/`（31 用例：session 4 个 MockWebSocket 用例——同连接顺序合成/失败重连/priority 插队/多分片，+ 预取命中/作废 2 个桥接 stub 用例）。
- **坑：`failConnection` 必须同时拒绝排队请求**——连接在握手阶段失败时 `current` 还没建立，只拒 current 会让排队请求的 promise 永远挂起（单测超时暴露）。
- **真机首跑日志定位的两个真问题（2026-09-06 深夜，用户贴回日志后修复）**：
  1. **写盘才是段间停顿的大头**：plus.android bridge 传 base64 大字符串实测仅 ~18KB/s（26640B/1878ms、61776B/3458ms，与字节数成正比），合成只要 0.5~0.8s，写盘占 2~3.5s。修法 = **预写盘**：APP 端预取合成完成后立即 `writeTempMp3File`（写盘耗时 ≈ 音频时长的 1/3，藏进上一段播放时间），播放走 `createUniAudioPlayerFromFile` 零写盘等待；现场合成路径维持播放前写盘。写盘已加分段计时（`写盘分段: base64 Xms + bridge 写 Yms`），下次可定位 18KB/s 慢在 JS 转换还是 bridge 序列化。
  2. **priority 插队清队列 = 预取从未生效**：`speakFrom` 里 `engine.speak()`（请求经 synthesizeAndPlay 微任务入队，**晚于**同步入队的 prefetch）→ priority request 把刚排队的预取 2 条全部「丢弃排队预取」，下一段 speak 又「掐断在途预取」多付一次重连握手——整场退化成合成→写盘→播的串行慢路径。修法 = priority **只 unshift 队头**，不清队列、不掐在途（预取段排在直播段后面继续合成，正好都是马上要播的；跳章后残留预取 ≤3 条由 cap 自然淘汰）。
  3. 诊断日志判读：`命中预取缓存 (等 Xms, 文件已预写盘)` 连续出现 = 架构正常；`session connect #N` 频繁递增 = 连接被反复掐断（看 `closed by server`）；`session open (Xms)` X 大 = 手机到微软端点网络慢。

**验证**：`npx vitest run src/novel/tts/`（25 用例，新增 4 个「stub 掉 TextEncoder/TextDecoder/crypto 模拟 APP 逻辑层」的降级用例，锁死手写 UTF-8 + noble SHA-256 与原生同向量）；shared tsc 通过（iptv.test.ts 的报错来自同期 live 模块未提交改动，与 TTS 无关）。真机验证要点：console 依次出现 `[tts:edge] uni-socket connect` → `ws open` → `合成完成 N bytes` → `app 临时音频已写盘`；若卡在某一步即对应上表某行降级未生效。

**关键教训**：
1. **「修好第一个报错」≠「功能修好」**——APP 逻辑层缺的是整层 Web API，排查时要沿调用链把所有 DOM/BOM 依赖一次列全（TextEncoder/TextDecoder/crypto/Audio/Blob/URL），降级方案一次做齐，否则每轮真机验证只前进一个报错。
2. **曾经"修过"的端到端链路可能从未真正跑通过**——上一条 2026-09-05 的连接修复被 TextEncoder 挡在前面，等于从未上过真机。验证"某链路已修好"要以"用户侧端到端成功"为准，不是"编译过了/单测过了"。
3. APP 二进制写盘的可靠路径在本仓库已有定论（`fs.ts`/`novel-export.ts`）：Android 走 plus.android Java bridge 同步写，不要碰 plus.io FileWriter（onwrite race）和 uni.getFileSystemManager（App 不支持）；新增写盘需求先 grep 这两个文件。
4. `vi.stubGlobal('TextEncoder', undefined)` 可以在 Node 单测里模拟 APP 逻辑层的 API 缺失，给降级路径上"同向量"断言——跨端降级代码必须用这种用例锁死，否则降级分支永远是零覆盖。

### 听书多角色分声（多音色，2026-10-01）

**功能**：旁白/对话分声朗读——旁白用主语音（ttsVoiceId），引号内对话按说话人性别/年龄自动分男/女/童声。仅 Edge 引擎生效（Web Speech 本地语音无此能力），三端共用（shared 引擎层 + 桥/会话天然透传）。

**实现要点**：

- **引擎协议本来支持**：每条 SSML 帧自带 `<voice name>`（`buildSsmlRequest` 逐请求参数），`EdgeSynthesisSession.request(messages)` 一请求多帧顺序合成按序拼接。多角色只是 `buildMessages` 的帧内容变化，传输层（bridge/uni-socket/ws-proxy）与播放层（拼接 MP3 流）零改动。实测一条连接内连续换 3 种音色全部出音频（单帧 0.4~0.8s）。
- **说话人分段**：`tts/speaker-split.ts`（纯函数 + 单测）。引号定位对话（「」『』“”，嵌套异型随外层，不成对按普通字符）→ 动词模式提取人名（惰性捕获 + 尾部动作词剥离防「萧炎冷笑道」拆错；人名与动词间允许 ≤2 标点覆盖「萧炎点点头，道」）→ 词表定档（童 includes 优先，男/女 endsWith 短前缀逐级回退，名内代词兜底）→ 他/她代词 → unknown。overrides（角色名子串匹配，store.ttsSpeakerOverrides）优先级最高。
- **unknown 档音色解析**（`resolveRunVoice`）：提取到人名默认男声；无名（「什么？」「你说呢？」互文式）取旁白对立声部（`edgeVoiceIsFemale` 按内置标签判旁白性别），保证至少与旁白可区分。
- **预取缓存签名**：entry 从记 `{rate, voice}` 改记 `voiceSig()`（JSON of rate/主语音/plan），方案变更即弃用旧预取；`setSpeakerPlan` 同时清缓存。
- **接线**：控制器 `setMultiVoice` / `setSpeakerVoice(kind, id)`（暂停期改设置走 settingsDirty 脏位，与 setVoice 同语义）；store 新字段 `ttsMultiVoice / ttsVoiceMale / ttsVoiceFemale / ttsVoiceChild / ttsSpeakerOverrides`（音色默认 云希/晓伊/晓悠；`ttsMultiVoice` **默认开启**——分声就是听书的预期形态）。引擎在 createEngine 与 switchEngine 后均 syncSpeakerPlan。
- **引号形态覆盖**：`「」『』“”` 直收；段内完全没有弯引号时降级把 `"` 也当对话引号（部分书源清洗会打直弯引号），有弯引号的段落里直引号仍是普通字符（防英文引语误判）。
- **诊断**：「分声没效果」先看 console 的 `[tts:edge] 多角色分段: N run / M 帧`——run=1 说明该段没识别出对话（多半是书源引号形态没覆盖，把书源给我）；按钮不亮/没有按钮 = 构建没更新。
- **性别判定三层链**（2026-10-02 追加，回应「分声了但男女不分」）：① **自动性别学习** `inferSpeakerGenders(chapterText)`——章节加载/换章时全文扫「名字…她/他」指代共现投票（名字后 14 字窗内首个代词，总票≥2 且 多方≥2×少方 才判定，停用名过滤，上限 64 个），结果并入 plan.overrides；② **女性名尾字词表**（`FEMALE_NAME_CHARS`：儿/嫣/雪/菲…纯名字命名惯例兜底）；③ **手动指定 UI**（mobile 设置面板「分声角色」标签点选循环 男→女→童→移除 + uni.showModal editable 输入；desktop 分声 popover 角色指定区）。优先级：手动指定 > 自动学习 > 称谓词表 > 女性尾字 > 代词 > unknown 默认链。
- **句首主语 vs 动词近旁宾语**（2026-10-02 三修「宫装美妇判成男声」）：「宫装美妇…望着那盘坐的少年，道」里动词「道」近旁 6 字捕获到的是「望着」的**宾语**「床榻上的少年」（→男声），真主语在句首够不到。规则：句首主语（首逗号小节前缀过词表）有明确档位时优先于动词捕获——仅当动词捕获档位来自**描述性称谓**（`DESCRIPTIVE_NOUNS`：少年/老者/男子…「望着X」的典型宾语）或动词捕获无档位；动词所在小节自带新主语（`lastSection.startsWith(byVerb.name)`，「云山冷声道」）则仍归动词侧。词表补 妇/男子/女子；NAME_HEAD 补 前后左右中外里旁边。
- **学习器候选两路 + 前缀回缩**（2026-10-02 二修「还是男女不分」）：动词路 `VERB_NAME_RE`（萧炎沉声道）在**主语隔小节**时会从「她」重起匹配丢主语（「萧薰儿望着场中，她低声道」捕获到的是「她」）——补句首主语路 `SENTENCE_SUBJECT_PRONOUN_RE`（句首 2~4 字 + 本句内 ≤24 字桥 + 她/他）；惰性桥会把小节尾字带进捕获（「萧薰儿站」），**回缩到全文出现 ≥2 次的最短前缀**剥掉——overrides 是子串匹配，「萧薰」照样命中「萧薰儿」的归属窗。诊断日志：`[tts] 本章角色性别: 萧炎=男、纳兰=女…`（重学时）+ `多角色分段: N run / M 帧: narration→Yunxi | female(纳兰)→Xiaoyi …`（逐 run 档位(角色名)→音色）。
- **UI 入口**：mobile 阅读器 TTS dock 展开态「分声」按钮（仅 edge 引擎显示，开启金色高亮 + mini 态 `·分声` 角标）；desktop FooterPlayer「分声」popover（开关 + 男/女/童三个音色下拉，仅 edge 引擎显示）。
- **已知边界**：① 错判代价只是声音不对，不丢内容；② 段内多 run 是整段合成完才播，超长对话段起播略慢（真机已有深度 2 预取 + APP 预写盘盖住稳态）；③ H5 prod 听书本就不可用（存量限制），分声不改变边界；④ 角色名手动映射已开放（mobile 设置面板 + desktop popover）；⑤ 指代稀疏的新角色首章可能学不出，手动指定即可。

**「卡住没声音」根因（2026-10-02 真机，desktop 桥失败路径自始坏）**：`synthesizeViaBridge` 的 invoke `.then` 处理器在进入成功/失败分支**之前**就置 `settled = true`，而 `fail()` 第一行 `if (settled) return` —— 主进程返回 `{ok:false}`（握手被拒/超时/没收到音频）时 **reject 永远不执行，渲染层 promise 永久挂起**，console 表现就是「bridge connect 后无下文」无限卡死。abortFn / IPC catch 路径是自己直接 reject 的所以从未暴露。修法：`settled = true` 移进成功分支，失败一律经 `fail()` 落定。连带加固：① 超时/没收到音频/意外关闭升级为瞬时错误（新连接重试一次，此前只认连接阶段失败）；② `synthesizeText` 失败改抛错——返回 null 会被播放路径误当「本段读完」静默跳过；③ 播放路径 75s 硬超时（`withDeadline` + abortBridge）防 IPC 层挂起；④ desktop 预取深度限 1（播放+双预取=每段 3 次突发握手，触发 Edge 反突发限流让预取静默失败）；⑤ 预取失败必打 warn（原来静默 delete，无日志可查）；⑥ 主进程 `tts-service.js` 兜底计时器提前到 `tls.connect` 之前武装（`tls.connect` 无默认超时，TCP 黑洞时原实现连 30s 超时都不会启动 = 无限挂起）。**教训：`settled` 守卫模式里，先置位再调「带同款守卫的落定函数」= 静默吞掉落定——写完 promise 落定路径要逐条验证真的会 settle。**（本条所述 synthesizeViaBridge / withDeadline / desktop 预取深度限 1 已随下方传输缝收编退役，教训仍有效。）

### TTS 传输缝 + 控制器收编（2026-10-02 第二批架构深挖，真机已验证）

- **EdgeTransport 三传输归一**（`novel/tts/edge-transport.ts`）：Bridge（桌面）/ UniSocket（APP，回调契约红线原样收编）/ BrowserWs（H5 dev 按 UNI_PLATFORM 分流 /__ws-proxy/ 同实现）。**Edge 协议状态机唯一实现在 `edge-session.ts`**（EdgeSynthesisSession 自 edge-tts-engine.ts 迁出独立文件，MockWebSocket 用例随迁）；主进程 `tts-service.js` 只做 TLS + 伪造头握手 + WS 帧编解码 + 协议无关帧透传——旧「主进程数 turn.partIndex」的平行实现随一次性 `zplayer:tts:synthesize` 通道退役。桌面从「每段一次 TLS 握手」升级为常驻会话（跨段落零重握手，与移动端同款）；**`priority 只 unshift 队头不清队列不掐在途`红线保持**；desktop 预取深度限 1 特例随一次性桥退役。
- **IPC 形态**：`zplayer:tts:open`（invoke，主进程握手成功返回 channelId）+ `zplayer:tts:frame`（webContents.send 帧推送，audio 走 base64）+ `zplayer:tts:send` / `zplayer:tts:close`；渲染层销毁（webContents destroyed）清名下通道防泄漏；主进程只兜握手超时，协议级 30s 无进展归 Session（连接阶段也覆盖）。**踩坑（真机首跑即翻）**：open handler 通道表漏存 `sendText`，首帧 send 即 TypeError 被渲染层笼统上报「Edge TTS 连接失败」——门禁四道照不进 main.js 装配层，已加源码 tripwire（tts-service.test.js 末尾）。**诊断配方**：构建产物 + `--remote-debugging-port` + CDP 直驱 `electronAPI.invoke('zplayer:tts:open'…)` + `onTtsFrame` 收帧，对真实 Edge 服务出真音频即全链路通（本次 5 分钟定位靠它）；send 失败必须把真实原因打进日志再上报「连接失败」（吞 reason 会把接线 bug 伪装成网络问题）；主进程返回 ok:false 也要 failConnection（否则静默挂满 30s 超时）。
- **控制器收编**：编排抽纯 reducer `novel-tts-reducer.ts`（reduce(state, event) → { state, commands }，34 用例，零 pinia / 零引擎 / 零真网），`useNovelTts.ts` 退薄绑定（store 绑定层取、引擎绑定层造、执行 reducer 命令），对外 API 不变并新增 `navigateChapter`。两端 reader 重复的章末 advance / wasListening 续播块删除，**翻章续播统一「失败不续播」**（goNextChapter resolve true 才续播，桌面旧「失败也续播」废除，用户拍板 2026-10-02）；挂起期用户越权后迟到裁决作废、新章落地不自动重启朗读（消除旧 watcher 晚于 play 从第 0 段重启的竞态）。
- **验证**：shared tts 88 用例 + 全仓门禁四道 ×2 全绿 + 真壳 E2E（真握手 101 → 30 帧 24KB 真 MP3）+ 真机听书恢复。
