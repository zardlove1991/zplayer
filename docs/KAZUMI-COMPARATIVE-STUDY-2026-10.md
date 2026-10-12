# Kazumi 对照研究：zplayer 优化方向（完整版）

- 日期：2026-10-10（同日第四轮双向核对 + 第五轮开放探索后修订）
- 研究对象：https://github.com/Predidit/Kazumi（v2.3.8+20308，Flutter/Dart，番剧采集与在线观看）
- 对照项目：zplayer monorepo（Turborepo + pnpm workspace；810 个 ts/vue 文件、其中测试 146 个，git ls-files 口径）
- 研究轮次：八轮递进（规则引擎 → 番剧领域层 → 基础设施层 → 本地 × 上游逐条核对 → 未覆盖层开放探索 → utils 尾料 + 设置页功能面反向挖缺 → README 功能面 + 邻近生态探测 → 跨项目横向研究：Miru 对照 + legado 生态事件）
- 落地计划：`docs/KAZUMI-DEV-PLAN-2026-10.md`（批次 A-F + 后置，照单施工）

---

## 摘要：一页看完

| # | 方向 | 性质 | 成本 | 建议 |
|---|---|---|---|---|
| ~~1~~ | ~~每周放送排期 UI 接线~~ | ~~激活死代码~~ | — | **已上线**（2026-09-12 TopBarCalendar；原判定系 grep 漏检，见 §二/§十三） |
| 2 | m3u8 广告识别通用化 | 策略升级 | 中 | **高优**（通用层须加主导性护栏 + 播放路径默认关，见 §三） |
| 3 | 断点续传 416 自愈 | ~~补缺口~~ | — | **原判定大半错误**（桌面早有 .part 续传/416；真缺口=失败路径删 .part，已以 keepPart 补齐，见 §四） |
| 4 | 规则解析 diagnostics | 体验 | 中 | 高 |
| 5 | 追番状态机（4 态） | 能力补齐 | 中 | 中 |
| 6 | 并发原语收编 | 基础设施 | 低 | 中 |
| 7 | 计费网络降级策略 | 体验 | 中 | 中（移动端）|
| 8 | 共享规则内核 | 重构 | 高 | 低（后置）|
| 9 | 别名跨源匹配 | 架构 | 高 | 推迟 |
| 10 | 弹幕屏蔽规则 + 重复弹幕合并 | 能力补齐 | 中低 | **高**（桌面弹幕；第五轮新增、第六轮扩充，见 §十四/§十五） |
| 11 | trace.moe 截图识番 | 桌面小增强 | 低 | 可选（第七轮新增，见 §十六） |

**核心判断**：Kazumi 是**垂直番剧播放器**，zplayer 是**横向聚合播放器**。
不该照搬它的产品形态，但它的**基础设施层有 4 处值得吸收**（方向 2 广告过滤护栏版 /
方向 3 断点续传自愈 / 方向 7 计费降级 / 方向 10 弹幕屏蔽蓝本）。
第五轮确认可吸收面基本挖尽：当前有效建议 9 条，最优先 = 方向 2（带护栏）+ 方向 10。

---

## 一、Kazumi 是什么

基于 Flutter 的番剧采集 APP，核心能力：

| 能力 | 说明 |
|---|---|
| 自定义规则 | 最多五行 XPath 选择器定义站点，支持导入与分享 |
| 双解析策略 | XPath（HTML）+ API（JSON），`RuleEngine` 按 mode 分派 |
| 反爬对抗 | 识别 Cloudflare challenge，WebView 人工过验证码后复用 cookie |
| 番剧领域层 | bangumi-data 元数据 + 6 态收藏 + 每周放送日历 |
| 弹幕 | 弹弹play（dandanplay）|
| 实时超分 | Anime4K GLSL shader（MPV 管线）|
| 播放器 | media_kit（Win/Linux/macOS + Android）|

---

## 二、方向 1：每周放送排期 UI 接线（❌ 复核证伪：已上线）

### 第四轮核对结论：功能已上线，原「零调用方」是 grep 漏检

- `apps/desktop/src/components/TopBarCalendar.vue` 自 `697466c`（**2026-09-12**，「追剧日历新增每周放送——bangumi-data 排期匹配收藏剧集」）起调用 `loadWeeklySchedule` / `matchSchedule`，`abc3859`（2026-09-13）追加小说/漫画速递；
- 组件挂在 desktop 顶栏（`App.vue:367` 的 `<TopBarCalendar />`）；
- 实现方式与本节原建议**一字不差**：`updatesStore.tracked ∩ matchSchedule(name)`、按周几分组（今天起始）、`siteId::id` 跨站同名去重——原「通过标准」已全部达成。

**根因**：原实测命令 `grep -rn 'loadWeeklySchedule|matchSchedule|bangumi-schedule'` 没加 `-E`——BRE 模式下 `|` 是字面量，该命令对任何代码库都返回零命中（教训 3 详见 §十三）。

### 残余机会（低优先）

mobile/H5 端没有任何放送/日历入口（2026-10-10 复核 grep 无命中）。日历 UI 复用同一 shared 模块即可移植，待有产品诉求再做。

### 模块本体结论仍成立（供后续消费方参考）

`packages/shared/src/video/bangumi-schedule.ts`（240 行）已完整实现、经测试、且已有一个生产消费方（TopBarCalendar）：

| 能力 | 实现 |
|---|---|
| 数据源 | bangumi-data@0.3，jsdelivr CDN（免 key 免登录），7MB 全量懒加载 |
| 排期解析 | `parseWeeklyBroadcast` 解析 `R/<ISO>/P<N>D` 周更声明 |
| 时区换算 | `cnWeekdayTime`：UTC +8h 取 UTC 字段（中国无夏令时，测试友好）|
| 标题折叠 | `foldTitleKey`：全角转半角 → normalizeTitle 提季 → 去标点 → `标题\|sN` |
| 双层匹配 | 精确折叠 key → 模糊双向包含（短边 ≥4 字防误伤）|
| 长寿周更番 | `end=null`（柯南/海贼王级）begin 几十年前也不排除 |
| 边界处理 | 远期 >30d 不进；完结 2 天宽限（最后一集当天仍提醒）|
| 大响应处理 | 24h 内存缓存 + in-flight 去重 + **拉取失败降级用过期缓存** |
| 安全守卫 | `isSafePublicHttpUrl`：仅 https + 公网，校验内网/CGNAT/172.16 段 |

配套设计文档 `docs/FEATURE-CW-CALENDAR-SOURCE-PROBE-DESIGN.md` 亦已存在。

---

## 三、方向 2：m3u8 广告识别通用化（高优）

### 两套策略的分野

| | Kazumi | zplayer |
|---|---|---|
| 文件 | `lib/utils/m3u8_ad_filter.dart`（86 行）| `packages/m3u8-strip/src/index.ts`（985 行）|
| 策略 | **discontinuity 分组统计** | **时长签名硬编码** |
| 启用条件 | 无域名白名单，但**仅下载路径**（`download_manager.dart:486` 全仓唯一调用点）| `AD_CDN_RE` 白名单域命中才启用 |
| 作用域 | 离线下载的清单——误杀可发现、可重下 | **播放路径**（pLoader / vite 代理 / desktop loader）——误杀直接毁掉当次观看 |
| 覆盖 | 任意遵循 HLS 规范的广告注入 | ffzy / feifei / cdnlz / lz-cdn 已知族 |

### Kazumi 的通用算法

```dart
// 1. 按 discontinuityGroup 分组
// 2. 算每组总时长，取最长的作为「正片」基准
// 3. 判定广告组：
//    - 非最长组 且 时长 < 最长组的 30%
//    - 首组或末组 且 时长 < 30s
//    - 任意组 时长 < 10s（几乎必然是广告）
// 4. 移除广告组，重算 target duration
```

对标 FFmpeg 的 `hls_ad_filter` 行为，不需要维护域名单。

### zplayer 当前的脆弱性

从你 `m3u8-strip` 的注释能看到实战痕迹：

```
ffzy/feifei 5 段块: 4.87/3.33/6.37
ffzy-online6 4 段块: 6.96/3.76/2.80（2026-08-02 实测）
顺序签名会被"中段漂移 + 起始旋转"绕过（2026-09-06 play9 实测
  6.96/4.00/2.56 与 2.92/6.96/4.00/2.56），由 DISC 小块脊柱检测兜底
量子资源系列改用 run-length + transition 动态检测
```

这是**与广告注入器对抗的长期军备竞赛**：对方改一次签名就要更新一次代码。

### 通用层在 zplayer 已知源族上会必然误伤（第四轮推演，比「可能误伤」更严重）

拿本项目已实证的 ffzy 均匀 DISC 形态（2026-07-23：52 个 DISC、每 ~5 段一组、每组 ~20s）喂进 Kazumi 算法：

- 分组后所有组时长接近，「< 最长组 30%」对任何组都不命中；
- 但「首组或末组 < 30s」**必然命中** → 精确切掉片头和片尾的正常内容；
- 即在 ffzy 族上，通用层不是「漂移时的兜底」，而是**确定性破坏**。

Kazumi 自己只敢把它用在下载路径（误杀人能发现、可重下），播放路径不过滤——本身就是对误杀预期的旁证。

### 方案：双层识别，签名保留为快路径，通用层加护栏

```
第 1 层：现有时长签名（已验证有效，精度高）—— 快路径
第 2 层：discontinuity 分组统计（Kazumi 算法 + 主导性护栏）—— 通用兜底
```

护栏（缺一不可）：

1. **主导性守卫**：最长组须占全清单总时长 ≥50%（或 ≥2× 次长组）才进入判定；均匀分段形态（各组时长接近）整体跳过、回落第 1 层；
   *（批次 C 实施精化：守卫落地为**严格过半 >50%**——单测发现恰好 50/50 两组时 `≥` 会
   放行「末组 <30s」删掉一半内容；且通用层最终只覆盖非白名单域，见开发计划批次 C 实录）*；
2. **播放路径默认关**：设置项「实验性：通用广告过滤」默认 off；离线缓存等可承受误杀的路径先行灰度；
3. **回归样例喂通用层**：`scripts/verify-ploader-parity.mjs` 的全部样例（漂移/旋转/半包夹/均匀 4.2 正片）同时过第 2 层，断言零误删。

**收益**：护栏外的新广告域自动覆盖。
**风险**：护栏过严则通用层几乎不启用（退化为摆设），过松则误伤；Kazumi 三阈值直搬不可行（见上推演）。

---

## 四、方向 3：断点续传 416 自愈（⚠️ 原判定大半错误，开工时证伪并收窄——保留修正记录）

### 原判定（错误）

原研究称「video-cache 完全没有 Range / 416 / content-range 处理，单文件下载没有续传，
416 会重试到耗尽，totalSize 靠累加会算错」。其「实测」grep 只扫了
`packages/shared/src/video-cache/*.ts`——**续传实现根本不在 shared，在
`apps/desktop/electron/cache-downloader.js`**（主进程，JS 文件）。第四轮核对的
「换姿势复核」仍在同一棵树里换姿势，等于没换。

### 真实现状（2026-10-10 开工时通读全链路确认）

**桌面端早已有完整续传语义**（2026-09 审计 3.7/3.8 的成果，`downloadWithFetch`）：

1. `.part` 断点文件：stat 残留 .part → `Range: bytes=N-` 续传，追加写（flags 'a'）；
2. **416** → part 已是完整文件（上次在 rename 前中断）→ rename 收尾返回（吸收在主进程内，
   队列层永远见不到 416）；
3. **200-非-206**（上游不支持 Range）→ 丢弃旧 offset 截断重写，防新旧内容拼接坏文件；
4. 进度 total = baseOffset + content-length（206 时 content-length=剩余字节，口径正确，
   等价于 Kazumi 的 content-range 解析）；
5. 用户取消（abort）保留 .part 供下次续传；空闲超时每 chunk 重置。

**真实缺口只有一条**：非取消的**网络失败会删 .part**（第 111 行保守防线，针对音乐
签名 URL 轮换——不同解析批次字节可能不同，拼接会坏文件）→ 视频任务失败重试被迫从零开始。

### 已落地的收窄方案（批次 A 实际施工）

`fsIo.downloadBinary` 增第五参 `opts.keepPart`（shared platform/fs-core/queue/enqueue
五处透传 + desktop IPC 链路 + mobile 签名兼容）：

- **视频任务开**（m3u8 段 + HTML 静态资源，`use-video-cache.ts` 两处 `keepPart: true`）：
  VOD 同 URL 同内容，Range 拼接安全；失败保留 .part → 队列重试（1s/2s/4s）与用户续下
  都从断点继续；
- **音乐不开**（不传即 false）：维持签名轮换流的保守删除语义，现行为零变化；
- **mobile 如实降级**：uni.downloadFile 整下覆盖无追加语义，忽略该参数（plus.android
  分块追加属高风险原生桥改造，mobile 已调通链路不动），不假装续传。

**遗留（不动，记录在案）**：416-rename-as-complete 假设资源未变更——上游同 URL 资源
**收缩**时会把陈旧 part 当完整文件收尾。CMS VOD 场景下资源不变形，理论风险接受；
若将来撞上，按 Kazumi 的「416 → 删 part 无 Range 重下」改。

---

## 五、方向 4：规则解析 diagnostics

### Kazumi 的做法

`rule_engine.dart` 的 `RuleSearchParseResult` 携带两个诊断通道：

```dart
class RuleSearchParseResult {
  final List<SearchItem> items;
  final List<String> matchedFragments;   // 命中了几个片段
  final List<String> diagnostics;        // 跳过了几个节点 + 原因
}
```

关键行为：**部分节点解析失败不中断整体**，把跳过原因收集进 `diagnostics`，
只在日志 warn（打印前 3 条预览）。异常也分型明确：
`NoResultException` / `SearchErrorException` / `ChapterErrorException` / `CaptchaRequiredException`（`rule_engine_models.dart:9-40`，已核对）。

### zplayer 现状

- `tvbox/parse.ts` 有 `skipped: {key, name, reason}[]` 雏形
- `novel` / `comic` 的 rule-based 引擎**完全没有**诊断通道
- 用户规则失效时只看到"搜索无结果"，分不清选择器写错 / 被反爬 / 网络超时

### 方案

在与方向 8 的共享内核里加 `diagnostics: string[]` 通道，
`RuleBasedAdapter` 回传跳过原因（选择器未命中 / attr 为空 / 正则未匹配 / 图片 URL 被过滤），
UI 层在规则调试面板展示。

---

## 六、方向 5：追番状态机（4 态）

### 两边模型对照

| | Kazumi | zplayer |
|---|---|---|
| 实体/用户态分离 | ✅ `BangumiItem` + `BangumiInterest` | ❌ 混在 store |
| 别名列表 | ✅ `alias`（跨站匹配基础）| ❌ 只有 `originName?` |
| 收藏状态 | ✅ 6 态 CollectType | ❌ 二态（收藏/历史）|

### 建议：4 态而非 6 态

```ts
export type WatchStatus = 'want' | 'watching' | 'done' | 'dropped'
```

**不做搁置/抛弃全集**——zplayer 是聚合播放器不是社区，
评分/评论/搁置缺乏使用场景。挂 `TrackedItem.status` 而非新建 store，
沿用现有 `UPDATES_SCHEMA_VERSION` 迁移机制。

⚠️ **已知坑**：`FavoriteItem` 与 `TrackedItem` 当前是两套独立数据，
同一部剧可能既收藏又追踪。需按 `siteId::id` 归一的合并视图。

先例可抄：TopBarCalendar 的视图层归并（`${siteId}::${id}::${dedupeKey}` 去重、
跨站同名只留一条）就是这套合并视图的雏形，下沉成 shared composable 即可。

---

## 七、方向 6：并发原语收编

### Kazumi 原语（前三个在 `lib/utils/`，实测 22/27/27 行；`VideoSourceResolverPool` 在 `lib/services/video_source/`）

```dart
AsyncSingleFlight     // 同 key 共享 in-flight Promise，成功/失败后清理（去重）
AsyncRateLimiter      // 保证两次异步操作间隔 ≥ period（防封）
AsyncSerialQueue      // 按提交顺序串行执行
VideoSourceResolverPool  // 带租约的 worker pool（上限 5、idle 收缩、retire）
```

### zplayer 现状

**已有部分手写**：`site-probe.ts:250`、`comic-updates.ts:236`（常量名 `COMIC_REFRESH_CONCURRENCY`）、
`video-cache/use-video-cache.ts:712` 都有 `Math.min(concurrency, ...)` worker pool（三处行号第四轮核对无误），
`queue.ts` 还有 round-robin 集轮转。

**仍是裸并发**：`useFilm.ts:69`（跨源搜索，只靠 8s `Promise.race` 兜底）、
`useTorrentSearch.ts:197`（多源并发）。

### 方案

新建 `core/concurrency/`，收编三个原语，替换裸并发点。
同时把已有的手写 worker pool 收敛到统一实现。

**附带收益**：`AsyncSingleFlight` 去重可解决"同一站点被并发搜多次发重复请求"。

---

## 八、方向 7：计费网络降级（移动端）

### Kazumi 的 LowMemoryMode

```dart
enum LowMemoryMode { auto, always, never;

  bool isEnabled({required bool isMetered, bool isLocalPlayback = false}) =>
    switch (this) {
      auto     => isMetered && !isLocalPlayback,   // 计量网络才省
      always   => true,
      never    => false,
    };
}

// 播放缓存策略随之切换
static const _lowMemoryBufferSize = 2 * 1024 * 1024;      // 2MB
static const _defaultBufferSize   = 1500 * 1024 * 1024;   // 1500MB
```

`auto` 模式的判定很聪明：**计费网络 AND 非本地播放**才降级——
本地播放不该降（不吃流量），WiFi 下不该降（不影响体验）。

配套 `MeteredNetworkService` 监听网络类型变化，
变化时用 `_revision` 计数丢弃过期查询（后台网络切换导致的事件去重）。

### zplayer 现状

hls.js 缓冲配置固定，无「计费网络自动降级」概念。
移动端用户在流量下看 1080P 是真实痛点。

### 方案

1. 新增 `core/network-type.ts`：移动端探测计费网络（uni-app `uni.getNetworkType`）
2. 设置项「省流量模式」：`auto` / `always` / `never`
3. `auto` 时降低 hls.js `maxBufferLength` 并限制自动清晰度

**风险**：中。需谨慎处理网络切换时的播放器状态，避免播放中断。

---

## 九、方向 8：共享规则内核（后置）

### 真实债务：selector 求值重复三遍

- `novel/adapters/sites/rule-based.ts:565-599`
- `novel/adapters/sites/rule-based.ts:938-954`
- `comic/adapters/sites/rule-based.ts:389-420`

三处都是同一模式：`querySelector` → 命中校验 → `nthchild` → `attr` → `handler.replace`。
两份 `rule-types.ts` 字段名完全对齐，仅正文语义分叉（novel 取文本 / comic 取图片数组）。

合计约 400-500 行可收口。

### 但不该现在做

理由：
1. 这是**重构**，收益是消除重复，不产生新能力
2. comic 有 `attr?: string | string[]`（多候选懒加载属性）novel 没有，需兼容层
3. 需完整回归 novel/comic 全部测试

**建议**：等方向 4（diagnostics）落地时一并重构——那时内核接口已包含诊断通道，
一次改动到位。**先做诊断，暂不做内核重构。**

---

## 十、方向 9：别名跨源匹配（推迟）

Kazumi 的 `BangumiItem.alias` 保留番剧的中/日/英别名，是"任意源站条目匹配到番剧条目"的依据。
zplayer 的 `CmsVideo` 只有 `originName?`（CMS `vod_en`），**无别名列表**。

这是"一部剧跨源聚合"的关键前置，但 CMS 协议里通常拿不到别名，
只能靠多站交叉聚合。成本高，**建议推迟到方向 5 落地并验证价值后再评估**（方向 1 已随 TopBarCalendar 上线，其跨站同名去重经验可直接复用）。

---

## 十一、明确不借鉴

| Kazumi 做法 | 原因 |
|---|---|
| XPath 选择器 | 表达力弱于 CSS；zplayer 已覆盖三倍内容类型 |
| 独立番剧页面/路由 | zplayer 是聚合播放器，番剧只是 video 域的一个场景 |
| bangumi 账号体系 | 评分/评论需注册登录，聚合播放器用户不关心 |
| WebView 人工过验证码 | Electron/uni-app 成本高，CAPTCHA 合规边界需评估。（注：Kazumi 把它做成了**规则可声明字段**——3 种验证类型（图片手输/自动点按钮/自定义 JS）× 3 种验证页检测（xpath/text/regex），规则作者为自己的站声明怎么过，见 `anti_crawler_config.dart`）|
| Anime4K 实时超分 | 需 MPV/GLSL 管线；Web 端 WebGL 超分需专项验证 |
| media_kit 替换播放器 | zplayer 的 hls.js / 原生 video 双链路已成熟 |
| ECH + IP 钉死 | `bangumi_ech_resolver.dart`（20 行，源码自述「pinned IPs bypass polluted
 Bangumi DNS」）用 Cloudflare ECH config + 钉死 IP 绕过污染 DNS。是针对特定场景的
 hack，`docs/ANDROID-ATS-SETUP.md` 已用 networkSecurityConfig 解决明文流量问题，不必引入 ECH |
| 插件市场/规则目录 | `plugin_shop_page` + onboarding 引导装规则（`plugin_catalog_api` 拉目录按名取详情）。
 与 zplayer 设计红线正面冲突：**公开仓库不包含源清单、无后端**。市场形态不做；
 用户自备 URL 的规则订阅刷新（同 tvbox 订阅模式）是合规的远期可选项 |
| Android 后台下载前台服务 | `background_download_service.dart`（250 行：Foreground Service 保活 + 通知栏进度 +
 「暂停全部」按钮 + 权限请求流程）。uni-app 侧需原生插件成本高；zplayer 批量缓存以
 「Wi-Fi + 前台挂机」为主场景，先不做 |
| Syncplay 协议互通 | `syncplay_client.dart`（951 行完整客户端：features 协商/ping 移动平均 0.85 权重/
 共享播放列表/chat）。zplayer 观影室已自建落地（shared watch-room + useLiveSync）；
 连公共 Syncplay 服务器属小众互操作，出现真实诉求再评估 |

---

## 十二、正面确认：你的工程质量优于 Kazumi 的地方

调研中也有反向发现，这些**不需要改**（三条均经第四轮核对属实）：

**1. `video-cache/queue.ts`（198 行）**
- round-robin 集轮转（`pickNext` + `nextPickIndex`），避免单集霸占并发槽
- pending-cancelled **就地剔除**（2026-09 审计 3.4：否则 jobs/pendingEpisodeKeys 只增不减）
- runOne catch 里 cancelledKeys 命中必须落 `status='cancelled'`（2026-09 审查 P1-1：
  否则 while 条件仍真 → 无延迟网络死循环 + 并发槽泄漏）
- 退避重试 1s/2s/4s

Kazumi 的 `AsyncSerialQueue` 只有 20 行，功能更薄。

**2. `bangumi-schedule.ts` 的大响应工程**
7MB 数据集的懒加载 + 24h 缓存 + in-flight 去重 + **旧缓存降级**
（拉取失败回退过期缓存，不打 UI 错误态）——Kazumi 没有同等处理。

**3. `updates.ts` 的时间源诚实性**
```ts
timeSource: 'site' | 'local'   // 站方时间 vs 只有本机检查日
```
Kazumi 的 `UpdateEvent` 无此区分。

---

## 十三、研究方法论（两轮教训）

**第一轮**：只看 `lib/services/plugin/`（规则引擎）就下结论，
**漏了 Kazumi 的立身之本 `lib/modules/bangumi/`（番剧领域层）**，
导致用户关心的"要不要加番剧模块"完全没被触及。

**第二轮**：补了领域层，但漏了 `lib/services/`（player / download / network / storage），
而本轮最有价值的三个缺口全在这些层。

**教训**：研究一个项目应按 **domain model → infrastructure → edge cases** 三层递进，
每轮读完先问"我还完全没看过哪些目录"。

**教训 3（第四轮补）**：多模式 grep 不加 `-E` 时 `|` 是字面量，**永远零命中**——
方向 1 的「零调用方」就是这么造出来的（坏命令 + 未换姿势复核）。规定：
一律写 `grep -rniE "a|b|c"`；任何「零命中」结论必须换一种姿势
（逐词搜 / 文件级 `-l` / 反向列调用方）复核一遍才算数。

**教训 4（批次 A 开工时补，本会话第二次同族翻车）**：「某能力不存在」类结论的 grep
**必须覆盖实现位，而不是只扫你正在看的目录树**。方向 3 的「无 Range/416 续传」
grep 只扫了 `packages/shared/src/video-cache/*.ts`，而续传实现在
`apps/desktop/electron/cache-downloader.js`（主进程 JS，不在 shared TS 树内）——
第四轮「复核」在同一棵树里换姿势，等于没换。规定：否定性结论先问「这个能力还可能
实现在哪」——跨进程边界（electron 主进程）、跨包（app-core / m3u8-strip）、
非 TS 文件（.js/.cjs/.mjs）、另一端（mobile/desktop 互为镜像）都要列入扫描面；
`git grep` 从仓库根跑而不是从当前包跑（同 C13 批次教训）。

### 第四轮验证记录（2026-10-10）

方法：zplayer 侧本地 grep + 逐文件读；Kazumi 侧按下方稀疏克隆配方拉 v2.3.8+20308 逐文件核对。

**核对为实（抽样）**：`download_manager.dart:695-760` 三段式与 `[1,3,9]` 退避（:906）；
`m3u8_ad_filter.dart` 三阈值转述忠实、「FFmpeg hls_ad_filter」是源码注释原文（:5）、全仓唯一调用点在下载路径；
`low_memory_mode.dart:29-35` isEnabled switch、`playback_cache_policy.dart:16-17` 2MB/1500MB 常量逐字符吻合；
CollectType 六态（未收藏/在看/想看/搁置/看过/抛弃）、`BangumiItem.alias`、`metered_network_service` 的 `_revision`、
四个规则异常类；zplayer 侧 worker pool 三处行号、`useFilm.ts:69` 8s race、选择器三处逐行近复制、
`attr` 分叉（comic `rule-types.ts:120` vs novel `:14`）、`queue.ts` `[1000,2000,4000]`、`timeSource` 双态。

**据此修订**：方向 1 划掉（已上线，见 §二）；方向 2 补作用域差异与 ffzy 误伤推演、方案加主导性护栏；
§四 grep 命令修正；统计口径修正；§六 补 TopBarCalendar 归并先例。

```bash
# 研究用稀疏克隆（tar.gz 会超时）
git clone --depth 1 --filter=blob:none --sparse https://github.com/Predidit/Kazumi.git
cd kazumi_probe && git sparse-checkout set lib
```

重点目录：
- `lib/modules/bangumi` `lib/modules/collect` `lib/modules/roads` —— 领域层
- `lib/services/plugin` —— 规则引擎
- `lib/services/player` `download` `network` `storage` —— 基础设施
- `lib/utils` —— 并发原语与小工具

---

## 十四、第五轮开放探索：未覆盖层补扫（2026-10-10）

方法：对前四轮未进入视野的目录做**开放式**扫描（`services/player`、`services/download`、
`services/network`、`repositories`、`request/apis`、`plugins`、`modules/danmaku|roads`、`webview`），
不预设结论，读完按「zplayer 是否有同位缺口」定去留。
结论：基础设施层的可吸收面到本轮基本挖尽——新增一条高价值方向（方向 10），
其余为不借鉴边界确认与知识记录。

### 方向 10：弹幕屏蔽规则（新增，建议高）

**zplayer 缺口（实测）**：`packages/shared/src/danmaku/` 只有 embedded/public/local 三层
拉取 client，**没有任何屏蔽能力**——桌面弹幕对评论刷屏/剧透无防御。

**Kazumi 蓝本（`repositories/danmaku_shield_repository.dart`，138 行）**：
正则/文本屏蔽规则列表 + 完整同步设计，五件事都做对了：

1. 规则校验（`DanmakuShieldRule.validate`）拦非法正则，坏规则进不来；
2. 每条规则带 `updatedAt` / `deviceId` / `deleted` 墓碑，LWW merge，
   时间戳推进用 `max(now, latest+1)` 防同毫秒冲突；
3. **元数据先落盘、投影后重建**——规则列表只是同步状态的投影，
   初始化可从中断中自愈（"Commit metadata first so initialize can repair an interrupted projection"）；
4. 损坏状态留档（corruptState 落盘 + 日志）后从本地规则重建，不静默清空；
5. 写入走 AsyncSerialQueue 串行化，UI 通知按「每次完成编辑/批量恢复」发，不按存储 key 发。

与本项目 sync 模块的 SYNC_DOMAINS 描述符驱动 + 墓碑过滤高度同构。
落地形态：桌面弹幕设置面板（规则增删/即时生效）+ 可选同步域；
弹幕源侧无需动——zplayer `public-client.ts` 已对齐弹弹play v2 协议
（与 Kazumi `danmaku_client` 同协议），两边弹幕源等价，差异只在屏蔽层。

**通过标准**：屏蔽规则对正在播放的弹幕即时生效；规则跨端同步不丢删改（墓碑语义）；
非法正则被拦截并提示；损坏的同步状态可从本地规则恢复。

### 记录：印证与边界（不单列方向）

| Kazumi 做法 | 结论 |
|---|---|
| `normalizeEpisodeUrl`（80 行，URL 归一化当「同一集」身份主键：同站协议统一防 http/https 双 key、去尾斜杠/空 query、幂等）| zplayer 按 `(id, siteId, playFlag)` + 集数已覆盖主场景；将来做 URL 级跨源聚合时再参考 |
| `HistoryPlaybackService`（141 行：历史→播放参数的**唯一**解析路径，历史页/我的页卡片零源查找逻辑；离线续播优先 `episodePageUrl` 精确匹配、集数仅 legacy fallback）| 印证 zplayer 的 historyEpIndex 方案可用；「入口收口到单一 service」的模式在播放入口继续增多时值得抄 |
| 睡眠定时（`timed_shutdown_service`，271 行 Timer + 到期对话框）| zplayer 音乐播放器已有；视频页场景弱，不列 |
| 系统代理跟随 / 更新检查 | 两边等价（Electron 天然跟随系统代理；desktop 已有「只提醒不自动更」的更新服务）|
| iOS 下载路径迁移（`download_path_migration.dart`，68 行：iOS 更新后容器 UUID 漂移，启动时按当前默认目录 rebase 全部记录，幂等可重试）| zplayer 无 iOS 缓存，Android/desktop 路径稳定；将来上 iOS 缓存时必读 |
| `player_error_mapper`（15 行：识别 media_kit「无法识别格式/打不开」→「换源」提示）| 太薄，zplayer 播放页已有同类失败提示 |

---

## 十五、第六轮补扫：utils 尾料 + 设置页功能面反向挖缺（2026-10-10）

方法：读完 `lib/utils` 剩余全部文件；用设置页目录枚举（settings/ 下 17 个面板 = 用户可见功能面的
完整清单）反向对照 zplayer 找缺口。净新增一条可执行扩充（方向 10 的去重合并），其余为记录与边界确认。

### 方向 10 扩充：重复弹幕合并（并入 B 批）

**Kazumi 蓝本（`utils/danmaku.dart::mergeDuplicateDanmakus`，98 行）**——解决「同一个梗被刷 50 遍」：

1. 归一化：全角→半角（0x3000/FF01-FF5E 段）、去空白、去标点（中日韩文字保留）、
   叠字折叠（3+ 连重复 → 保留 3）、小写；
2. 按归一化文本分组 + 时间窗（默认参数 `timeWindowSeconds`，窗内才算重复）；
3. 合并策略：组内 1 条原样保留；多条合并为「第一条原文 x N」，type 5（顶部固定）白色显示。

纯函数、零依赖、与屏蔽规则正交且共用同一弹幕管道——**并入批次 B 一并落地**
（屏蔽管「不想看的」，合并管「刷屏的」）。设置面板加「合并重复弹幕」开关 + 时间窗调节。

### 记录：印证与边界（不单列方向）

| Kazumi 做法 | 结论 |
|---|---|
| **AES-128 加密集缓存**（`download_manager` 下载 `key_$i.key` 随集存储、按 DISC 组轮换编号、改写清单 key URI 为本地相对路径，播放时 hls 播放器取本地 key 解密）| zplayer 是**拒绝缓存**（`video-cache/m3u8.ts:5`「加密集整集拒绝缓存」，安全但少能力）。CMS 源加密罕见，不单列方向；将来撞到真实加密源想支持离线时，按 Kazumi 的 key 本地化方案做 |
| `kazumi://` 规则分享链接（`encoding.dart`：规则 JSON → base64 → URL scheme，聊天工具直接传；兼容 URL-safe/无 padding/percent-encoding）| zplayer 已有文件式导入导出（novel-source / 设置 config-transfer）；点对点分享链接是体验增量，属锦上添花，记录备查 |
| 季度新番浏览（`AnimeSeason` 季窗计算 + popular/timeline 页）| 垂直番剧形态；zplayer 横向聚合 + TopBarCalendar 已覆盖追番场景，不做 |
| 设置页功能面对照（decoder/renderer/displaymode/keyboard/super_resolution 等 17 面板）| zplayer 缺位仅两处且都低优：自定义按键绑定（桌面快捷键面窄，锦上添花）；硬解/渲染器选择（Web 播放器无此自由度，天然不可做）|
| 外部播放器唤起（`external_player.dart`：Android intent 带 MIME/Referer、Linux 桌面播放器选择器）| 桌面站内播放器已强（弹幕/时间轴/截录簇）；带 Referer 唤起外部播放器是 Electron 侧可做的小增强，价值低，不做 |
| DLNA 投屏（`remote.dart`）/ PiP（`pip_utils`）/ 音频会话（`audio_controller` 427 行）| 全部已有等价物（zplayer:dlna IPC / 迷你播放器 / mobile mediaSession），边界确认 |
| dandanplay 官方 API 签名（`crypto.dart`：sha256(id+ts+path+secret)——app 凭据签名）| zplayer 弹幕走免签公共端点，用不到；记录签名算法备将来接官方 API |
| `history_repository`（409 行 = history CRUD + 进度/删除/清空三类同步追加器 + box watch）| 与 zplayer history store + sync 域等价，边界确认 |

**第六轮结论**：六轮扫完，Kazumi 对 zplayer 的可吸收面**确已挖尽**——
剩余未读文件（bbcode 评论渲染、角色/声优页、镜像凭据细节）全部落在「明确不借鉴」的社区/垂直域。
后续若 Kazumi 发新版（watch upstream），值得增量复看的信号：download_manager（续传/加密演进）、
rule_engine（诊断/反爬字段扩展）、m3u8_ad_filter（策略升级）。

---

## 十六、第七轮探测：README 功能面 + 邻近生态（2026-10-10）

方法：① 补读 Kazumi README 功能清单（代码之外的「官方口径功能面」，能抓到代码浏览漏掉的低显性功能）；
② 探测邻近生态——重点评估「legado（阅读）书源生态能否直接导入 zplayer」这一潜在的大杠杆。

### 方向 11（候选）：trace.moe 截图识番（低成本桌面增强）

README 功能列表里挖到一个前六轮代码浏览漏掉的能力：**trace.moe 图片识别番剧**（拿截图反查是哪部动画哪一集）。

- **与 zplayer 的天然组合**：桌面捕获簇（`usePlayerCapture.ts::screenshotVideo`）已在手上拿到 PNG
  字节（还同步进剪贴板），接 trace.moe 只差一次 `POST /search`（公开 API，图片 base64/URL 均可）；
  识别结果（番名/集数/相似度/时间戳）可一键喂给**现有跨源搜索**——「截图 → 识番 → 找片」闭环。
- **边界**：只覆盖动画内容（trace.moe 只索引动漫截图）；无 token 有速率限制（实施前 curl 实测校准，
  文档站是 JS 渲染 SPA 抓不到契约——**API 形态以实测为准再进 spec**）。
- **形态**：截图分享面板加「识番」按钮 + 结果小弹层（番名/集数/相似度 + 「搜索本片」动作）。
  纯 additive，不碰播放链路。

### 生态探测结论：legado 书源**不兼容**，「导入几千个现成书源」不是免费午餐

背景假设：zplayer 小说规则若与 legado（gedoor/legado，安卓书源事实标准）的 bookSource JSON 兼容，
就能白捡整个书源生态。**通读 `packages/shared/src/novel/adapters/rule-types.ts` 后结论是否定的**：

- zplayer schema = **eReader-master source.ts 结构 + so-novel 风格字段**（纯 CSS 选择器树，
  `search.rules.infomation.bookName` 形态）；
- legado bookSource = `bookSourceUrl` / `searchUrl` / `ruleSearch.bookList`（JSONPath/XPath/CSS/JS
  混合规则 + `{{js}}` 模板表达式），表达力远超纯 CSS 树。

**可行性**：写「legado → zplayer」转换器只能覆盖**纯 CSS 可表达子集**（JS/JSONPath 规则源全灭），
覆盖比例未知（要看真实书源分布），且是持续维护的兼容层。**评估：推迟**——除非小说模块用户量起来
且手动加源成为痛点，否则不做。zplayer 现有「规则编辑 + 导入导出 + private plugin 写入」通道已是正解。

### 记录与边界

| 项 | 结论 |
|---|---|
| Kazumi 字幕支持（README 口径）| zplayer 已有（`apps/desktop/src/subtitle/providers/opensubtitles.ts`），边界确认 |
| KazumiRules 官方规则仓库 | 上游 watch 清单 +1：规则生态演进（新字段/新反爬方式）在此先落地再进 app |
| HarmonyOS 分支 / iOS 侧载 / 超分性能优化 | zplayer 无此端，不做 |

**第七轮结论**：Kazumi 本体探索正式收官（代码 + README 双口径都过完）；生态探测给出一个
低成本新方向（trace.moe）和一个明确否决（legado 直接导入）。

---

## 十七、第八轮：跨项目横向研究——Miru 对照 + legado 生态事件（2026-10-10）

方法：稀疏克隆 Miru（miru-project/miru-app，v1.8.1+39，Flutter + flutter_js）与 legado（gedoor/legado）。
注：GitHub 直连中途断（HTTP2 帧层错误），经 ghfast.top / gh-proxy 镜像克隆成功——与 AGENTS
「ghproxy 系镜像轮换」经验一致。

### 生态事件：legado 已死（2026-05-27，最重要的发现）

legado 仓库只剩一篇公告：因阅文集团知识产权诉讼，**删除全部项目内容**并致歉
（commit `9bb0569`，附阅文官方公告链接）。这不是技术发现，是**战略信号**：

1. **zplayer 的红线被事件验证**：「无后端、公开仓库不含源清单、源由用户自备/私有插件导入」
   不是洁癖而是生存姿势。第七轮否决 legado 导入、第 §十一 节否决插件市场，现在有了判例级依据。
2. legado 调试工具链的考古失去意义（上游已删库，fork 生态碎片化）——批次 D 的诊断 UX
   参考**由 Miru 的日志窗口补位**（见下）。
3. 上游 watch 清单修正：移除 legado，新增 Miru（miru-project/miru-app）。

### Miru 对照：一套 JS API 统一三域 vs zplayer 分域适配器

**Miru 的形态**：扩展 = userscript 风格 JS 文件（`==MiruExtension==` 元数据头：package/version/type/nsfw），
JS class 继承 `Extension` 基类实现 `latest / search / detail / watch / comment` 等方法；
一个 `ExtensionType { manga, bangumi, fikushon }` 标签区分三域共用同一 API 面；
观看类型 `ExtensionWatchBangumityType { hls, mp4, torrent }`——种子播放靠伴生二进制
bt-server（GitHub releases 按架构矩阵下载，模式同 zplayer 的 pansou）。
Cookie/UA/Referer 由宿主桥接注入（`_defaultHeaders`：Referer=当前请求 URL + 全局 UA + cookie）。

**Trade-off 判断（边界确认，不换轨）**：JS 扩展表达力强（任意站任意逻辑），
代价是**任意代码执行面** + 运行时开销。zplayer 已在 tvbox 处做过同款决策
（拒绝 csp_/jar 引擎，drpy 走 token 门控 utilityProcess 沙箱），
novel/comic 走纯 CSS 规则树。**维持现状**：Miru 模式记为远期参考
（若将来 CSS 规则表达力成为瓶颈，可按「drpy 网关同款沙箱」引入 JS 规则域，不裸 eval）。

### 可吸收点：Miru 的调试工具链（直接充实批次 D 的 UX 设计）

| Miru 做法 | zplayer 落点（批次 D）|
|---|---|
| **扩展日志窗口**（desktop_multi_window 独立窗口，双通道实时 append：扩展运行日志 `addLog` + 网络请求日志 `addNetworkLog`）| 诊断面板形态直接抄：源调试窗口 = 「规则步骤日志 + 网络请求/响应」双通道，规则解析每步（选择器命中/未命中/attr 为空）与 HTTP 请求配对可见 |
| `extensionErrorMap`：加载失败的源进错误表，UI 显示错误态卡片而非消失/崩溃 | novel/comic 规则源失败目前被 gate 静默跳过（10 分钟熔断），用户可见性弱——诊断面板应列出「当前被熔断的源 + 原因 + 解除按钮」|
| 目录 watch 热重载：`.js` 文件增删改 → runtime 即时重建 + 页面刷新 | 规则编辑场景同受益：调试面板「重载此源」按钮（重新 ensureRuleAdapters），改完规则立刻可测，不必重新导入 |
| `runExtension` 统一错误包装：所有扩展调用 try/catch → 日志通道，不崩主流程 | 与批次 D 的 diagnostics 通道设计互证（错误必须进通道而非吞掉）|
