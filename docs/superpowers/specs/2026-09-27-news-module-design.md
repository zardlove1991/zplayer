# 新闻模块（desktop）— 设计文档

日期：2026-09-27
范围：`packages/shared/src/news`（新增 shared 模块）+ `apps/desktop` UI（新路由视图 + 设置面板 + 侧栏入口）
状态：待评审
前置调研：本次会话数据源实测（2026-09-27 本机 curl 直连，证据见 §1.1）

---

## 1. 背景与目标

zplayer 的信息聚合版图已有：视频（CMS 多源）、小说、漫画、音乐、直播、网盘搜索（pansou）、磁力搜索、天气。**新闻/热榜是空白**——用户想知道「现在世界上在发生什么」，目前只能离开应用。

本次目标：

- 给 desktop 新增「新闻」模块：**热榜聚合**（微博/知乎/抖音/头条/每日晚报）+ **RSS 订阅**（科技/商业/国际预设源 + 用户自定义），一站式看实时资讯
- 数据源走「**公开聚合 API + 官方公开 RSS**」路线，零部署、零配置开箱即用（区别于 pansou/magnet 的「用户自备服务」模式，理由见 §2 原则 2）
- shared 四件套（types / client / stores / composables）照 `pan` / `torrent-search` 模板，三端直编；本期消费方仅 desktop，mobile/TV 后续按需接

### 1.1 数据源实测矩阵（2026-09-27，本机 curl 直连）

**60s API**（[vikiboss/60s](https://github.com/vikiboss/60s)，MIT，已迁 Cloudflare Workers）：

| 端点 | 实测 | 数据形态 |
|---|---|---|
| `GET /v2/60s` | 200 | 每日 15 条新闻**纯文本**（无外链）+ 每日微语，每天 10 点前更新 |
| `GET /v2/weibo` | 200 | 微博热搜 50 条 `{title, hot_value, link}`；**`link` 指向 s.weibo.com 搜索页，实测 302 到 passport 登录/访客墙**（m.weibo.cn 搜索页与 API 同样被墙，2026-09-27 curl 实测）→ 客户端改写为免登录话题搜索（§6.1） |
| `GET /v2/zhihu` | 200 | 知乎热榜 30 条（实测见 `title` + 超长 `detail` 摘要） |
| `GET /v2/douyin` | 200 | 抖音热点 49 条 `{title, hot_value, cover, link}`；**`link` 指向 douyin.com/search，实测强制登录弹窗** → 客户端改写为免登录话题搜索（§6.1，同微博） |
| `GET /v2/toutiao` | 200 | 头条热榜 50 条 `{title, hot_value, cover, link}` |
| `GET /v2/bili` | **500** | 端点存在但上游抓取已挂（印证热榜源会轮换失效） |
| `GET /v2/baidu` | **404** | 无此端点 |

- 响应统一信封 `{code:200, message, data}`；**坑：weibo 的 `data` 是裸数组**，`/v2/60s` 的 `data` 是对象 `{date, news: string[], weiyu}`，端点间形态不一致，client 必须分别处理
- `cover` 带平台签名时效（`x-expires` 参数，约 1 个月）→ 只做内存缓存不落盘，过期 `onerror` 隐藏
- **CORS：`Access-Control-Allow-Origin: *`**（实测响应头）→ 将来 mobile H5 可直连，无需 `/__proxy/`
- 限制：主域 `60s.viki.moe` 官方声明**有限流、供 dev/debug**。热榜场景天然低频（分钟级刷新），单用户 QPS 极低；且**支持自部署兜底**（`docker run -d -p 4399:4399 vikiboss/60s:latest` / Deno / Node≥22.6 / CF Workers，MIT）→ base URL 可配置
- `/v2/60s` 实测样例（2026-09-27）：`{"code":200,"message":"...","data":{"date":"2026-09-27","news":["气象台：「十一」假期前四川、陕西等局部地区有大到暴雨…","国乒亚运队 3 比 0 完胜泰国…", …]}}`

**RSS 直抓**（desktop Electron 完整 Chromium 无 CORS，`useHttpClient` 直连）：

| 源 | URL | 实测 |
|---|---|---|
| IT之家 | `https://www.ithome.com/rss` | 200，标准 RSS 2.0，`description` 含转义 HTML（`<p>`/`<img>`，可提取首图当封面）。**注意 `rss.ithome.com` 是死域名** |
| 少数派 | `https://sspai.com/feed` | 200，标准 RSS 2.0 |
| 爱范儿 | `https://www.ifanr.com/feed` | 200，RSS 2.0（WordPress 系，带 `content:encoded`） |
| 极客公园 | `https://www.geekpark.net/rss` | 200，RSS 2.0 |
| 阮一峰·网络日志 | `https://www.ruanyifeng.com/blog/atom.xml` | 200，**Atom**（curl 裸 UA 403，浏览器 UA 200——Electron 渲染层原生 Chromium UA 天然满足） |

**实测否决的候选**（记录防重查）：

| 候选 | 结果 |
|---|---|
| api.vvhan.com / api.pearktrue.cn / api.03c3.cn / api.codelife.cc | 000 / 000 / 502 / 200 但 `data:null` 空壳——第三方小作坊聚合 API 全军覆没（同 ghproxy 教训：免费小 API 轮换烧掉） |
| DailyHotApi（imsyy）公共实例 | 全部 000 不可达；作为自部署备选成立但上游同样是抓平台、同样会挂，内置收益低 |
| RSSHub 公共实例 `rsshub.app` | 000（被墙） |
| tophub.today | 503 反爬 |
| 知乎官方 RSS `www.zhihu.com/rss` | 200 但**间歇性空响应**，不进预设（知乎热榜已由 60s `/v2/zhihu` 覆盖） |
| 人民网 RSS `www.people.com.cn/rss/politics.xml` | 200 但 **channel `pubDate` = 2025-06-05，停更一年+**，100 条全是旧文——死源 |
| **36氪 RSS** `36kr.com/feed` 与 `/feed-newsflash` | 200 但 body 是 **HTML 反爬页不是 XML**——「200 + 垃圾 body」实锤，parse 错误分类的活案例 |
| **WSJ** `feeds.a.dj.com/rss/RSSWorldNews.xml` | 200 但**镜像整体 stale**（全部 item 停在 2025-01）——内容新鲜度必须验 |
| BBC / Guardian / Economist / 联合早报 | 000（被墙）；huxiu / cnbeta / jiemian 000 或 404 |
| 阮一峰 blog atom | curl 裸 UA 403、**浏览器 UA 200**（UA 敏感；Electron 原生 Chromium UA 可用 → 进预设） |

结论：**60s API（热榜）+ 4 个预设 RSS（订阅）两条腿**，互不依赖，任一可用页面即有内容。

---

## 2. 设计原则

1. **shared 四件套模板**：`packages/shared/src/news/` 照 `pan` / `torrent-search` 结构（types / client / stores / composables / index / `__tests__`），exports 指向 src 源码三端直编；本期消费方仅 desktop
2. **「内置默认 + 可配置覆盖」，非「零内置源」**：video/novel/live/pan 的零内置基调针对**灰色聚合内容源**（CMS 站/书源/直播清单/网盘索引）；新闻热榜是公开平台榜单、RSS 是媒体官方订阅地址，法律定位同 weather 模块的公共天气 API——**默认实例 + 预设源随应用内置**，设置页可改 60s base URL（自部署兜底）与 RSS 订阅 CRUD
3. **双数据源形态，统一输出 `NewsItem`**：`hotlist-60s`（单服务多端点）+ `rss`（多 feed）；UI 层不感知差异
4. **节流内建**：per-source `fetchedAt`（内存），< 3 分钟不重拉（手动刷新强制穿透）；`/v2/60s` 按日期缓存（日报一天一份）。主域限流风险由此对冲
5. **单源失败不拖垮整页**：per-channel / per-feed 状态（`idle|loading|ready|error` + 错误分类 + 重试），照 torrent-search 多源模式；bili 500 的现状就是设计要容的场景
6. **复用刚提取的公共层**：`core/url.ts::normalizeHttpBaseUrl`（base URL 规范化）、`core/datetime.ts::formatDisplayDatetime`（pubDate → 展示时间）、`audio/adapters/rss.ts` 的 XMLParser 配置与取值模式（CDATA / 命名空间前缀 / 容错已实测覆盖）——不重建
7. **契约以实测为准**：60s 各端点真实响应 + 各 RSS 真实 XML 在实施期 curl 落 `__tests__/fixtures/`（AGENTS 惯例：API 契约不 curl 验证就会以讹传讹）

---

## 3. 合规定位

- 热榜数据来自公开平台榜单（标题 + 链接 + 热度值），RSS 来自媒体**官方公开**订阅地址；仓库不含任何抓取/解析正文页的逻辑
- 阅读行为是**跳转外部浏览器**（沿用 desktop 现有 `window.open` 外链模式），不在应用内镜像内容
- 预设源清单只含媒体官方 RSS URL（文档性质地址，非灰色聚合实例）；60s 默认实例为 MIT 开源公共服务，用户可在设置更换为自己的实例

---

## 4. 架构

```
┌─────────────────────────────────────────────────────────────┐
│ apps/desktop                                                │
│   views/news/NewsView.vue             ← 新路由 /news         │
│   components/news/NewsListRow.vue     ← 热榜排行条目          │
│   components/news/NewsCoverCard.vue   ← 图文卡（抖音/头条/RSS）│
│   views/Settings.vue + SettingsNav.vue ← 新 section 管理配置  │
│   components/Sidebar.vue             ← 工具组 + 一项          │
└──────────────┬──────────────────────────────────────────────┘
               │ useNews()（shared：节流 + 竞态守卫 + per-source 状态）
               ▼
┌─────────────────────────────────────────────────────────────┐
│ packages/shared/src/news/             ← 新增（照 pan 结构）    │
│   types.ts        NewsItem / HotlistChannel / RssFeedConfig  │
│   client.ts       fetchHotlist() / fetchFeed() / normalize*  │
│   stores/news.ts  settings（persist）+ 运行态缓存 + per-src 状态│
│   composables/useNews.ts                                     │
│   index.ts                                                   │
│   __tests__/        fixtures + 归一化 + 节流/竞态用例          │
└──────────────┬──────────────────────────────────────────────┘
               │ useHttpClient()（core 注入点；desktop FetchHttpClient 直连）
               ▼
┌─────────────────────────────────────────────────────────────┐
│ 数据源：                                                      │
│   60s API  {base}/v2/{60s|weibo|zhihu|douyin|toutiao}        │
│            base 默认 https://60s.viki.moe，设置可覆盖          │
│   RSS      预设 4 源（IT之家/36氪/少数派/WSJ）+ 用户自定义       │
└──────────────────────────────────────────────────────────────┘
               │ 点击条目（渲染层，现有外链模式零改动）
               ▼
   window.open(url) → 系统浏览器
```

---

## 5. 数据模型（`packages/shared/src/news/types.ts`）

```ts
/** 热榜频道（60s API 端点）。bili 实测 500 不进默认清单，恢复后加入即可；表可扩展 */
export type HotlistChannel = '60s' | 'weibo' | 'zhihu' | 'douyin' | 'toutiao'

export interface HotlistChannelMeta {
  id: HotlistChannel
  name: string           // 「60秒读懂世界」/「微博热搜」/…
  /** 布局形态：60s=纯文本日报；weibo/zhihu=排行列表；douyin/toutiao=图文卡 */
  layout: 'daily' | 'rank' | 'cover'
}

/** 一条 RSS 订阅（预设或用户自定义，设置页 CRUD） */
export interface RssFeedConfig {
  id: string             // 预设用固定 id（'preset-ithome'），自定义 crypto.randomUUID()
  name: string
  url: string
  category?: string      // 「科技」/「商业」/「国际」，仅 UI 分组展示
  builtIn: boolean       // 预设不可删只可停用；自定义可删
  enabled: boolean
}

/** 归一化后的一条新闻（UI 唯一消费形态） */
export interface NewsItem {
  /** 列表/已读键：`hotlist:{channel}:{title}` 或 `rss:{feedId}:{link|title}` */
  key: string
  title: string
  /** 60s 日报条目为纯文本无外链 → undefined，UI 渲染为不可点击行 + 复制按钮 */
  url?: string
  sourceKind: 'hotlist' | 'rss'
  channelId?: HotlistChannel
  feedId?: string
  sourceName: string     // 「微博热搜」/「IT之家」（卡片徽标）
  hotValue?: number      // 微博/知乎/抖音/头条热度值；缺失不臆造
  cover?: string         // 抖音/头条 item.cover、RSS description 首图；http(s) 校验后输出
  summary?: string       // zhihu detail / RSS description 去 HTML 后截断 ~200 字
  publishedAt?: string   // formatDisplayDatetime 输出
}

export type NewsSourceStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface NewsSourceState {
  status: NewsSourceStatus
  error?: { kind: 'network' | 'http' | 'parse', message: string }
  /** 内存缓存的数据（不持久化；热榜 3 分钟节流 / 60s 日报按 date 缓存） */
  items: NewsItem[]
  fetchedAt?: number     // epoch ms，节流判据
  /** /v2/60s 专用：响应里的 data.date，跨天自动失效 */
  dailyDate?: string
}
```

---

## 6. 协议客户端（`packages/shared/src/news/client.ts`）

### 6.1 60s 热榜客户端

```
GET {baseURL}/v2/{channel}
```

- `baseURL` 语义 = 服务根地址（默认 `https://60s.viki.moe`），经 `normalizeHttpBaseUrl` 规范化（补协议/去尾斜杠，http/https only；用户自部署可填 `http://127.0.0.1:4399`，同 pan/torrent 不设私网黑名单）
- 信封解析：`code === 200` 取 `data`；**data 形态端点间不一致，逐一处理**：
  - `weibo`：`data` **裸数组** `{title, hot_value, link}[]`
  - `zhihu`：数组，实测见 `title` + `detail`（超长摘要）；字段以 fixture 落档为准
  - `douyin/toutiao`：数组 `{title, hot_value, cover, link}`
  - `60s`：`data = {date, news: string[], weiyu?}`——每条 news 是**纯文本无链接**，归一化为 `url: undefined` 的 NewsItem（layout `daily`），`weiyu` 作页脚微语
- `normalizeHotlistItem`（纯函数，vitest 直测）：`title` 必填（空丢弃）、`hot_value` 数字化（toNum，失败 undefined）、`link` http(s) 校验、`cover` http(s) 校验、`summary` 从 `detail` 截断
- **登录墙搜索改写**：`channel` 命中已知墙形态（微博 `s.weibo.com`、抖音 `www.douyin.com/search/`）时，`url` 改写为 `https://www.bing.com/search?q=<title>`（免登录话题搜索，结果含新闻与站内讨论；出处仍由 sourceName 表达）——s.weibo.com / m.weibo.cn 搜索页与 API 实测 302 登录墙、douyin.com/search 实测强制登录弹窗，客户端无解，改写是唯一可读路径；**直链原样保留**（头条 trending 聚合页实测免登录；上游将来换直链不受影响）
- 错误分类：非 2xx → `http`（带状态码）；JSON.parse 失败 / 信封缺失 → `parse`；fetch 抛错 → `network`
- **端点 5xx 是常态**（实测 bili 500）：归 per-channel error 状态，频道 tab 标灰 + 重试，不弹全局 toast

### 6.2 RSS 客户端

```
GET {feed.url}  →  XML（RSS 2.0 为主，预设四源均实测）
```

- 解析：`fast-xml-parser`，**配置照抄 `audio/adapters/rss.ts::XML_OPTS`**（`trimValues` / `textNodeName:'$text'` / `ignoreAttributes:false` / `cdataPropName:'__cdata'`）——CDATA 标题、命名空间前缀、实体转义均已实测覆盖；`parseAttributeValue` 保持默认 false（防纯数字标题被 Number 化，torrent-search §6.1 同款教训）
- `normalizeRssItem`（纯函数）：
  1. `title`（CDATA / 纯文本双形态）必填，空丢弃
  2. `link`：`<link>` 文本 → `atom:link@href`（Atom 兼容）；无 http(s) 前缀丢弃该条
  3. `summary`：`description` **去 HTML 标签取纯文本**（`<p>/<strong>/<img>` 等实测存在于 IT之家），截断 ~200 字；**走纯文本插值，绝不进 v-html**
  4. `cover`：`description` 内第一张 `<img src>`，http(s) 校验后输出（IT之家实测有图；防盗链失败 `onerror` 隐藏，不重试）
  5. `publishedAt`：`pubDate` 宽容解析——RFC822 标准形态之外，兼容人民网实测暴露的 `2025-06-05 20:50:18` 非标形态；解析失败 undefined（**不臆造**）
- 只支持 UTF-8 feed：`HttpClient` 文本响应按 UTF-8 解码，GBK 自定义源乱码属已知限制（错误分类为 parse，提示「源编码不受支持」）
- Atom feed 最小兼容（`<feed><entry>`）：标题/链接/时间字段映射；完整 Atom 特性不做

### 6.3 预设源清单（随应用内置，设置页可停用）

| id | name | url | 形态 |
|---|---|---|---|
| `preset-ithome` | IT之家 | `https://www.ithome.com/rss` | RSS 2.0 |
| `preset-sspai` | 少数派 | `https://sspai.com/feed` | RSS 2.0 |
| `preset-ifanr` | 爱范儿 | `https://www.ifanr.com/feed` | RSS 2.0 |
| `preset-geekpark` | 极客公园 | `https://www.geekpark.net/rss` | RSS 2.0 |
| `preset-ruanyifeng` | 阮一峰·网络日志 | `https://www.ruanyifeng.com/blog/atom.xml` | Atom |

预设清单 = 实测 200 且内容新鲜（当月更新）的源；36氪（HTML 反爬页）/WSJ（stale）/人民网（停更）/知乎 RSS（间歇空）明确不进。阮一峰源对 UA 敏感（裸 UA 403），依赖客户端原生浏览器 UA——desktop Electron 与未来 mobile H5 满足，其它传输形态接入前需复验。预设 URL 是**公开文档性质地址**，用户可在设置停用或增删自定义源。

---

## 7. store（`packages/shared/src/news/stores/news.ts`）

```ts
// —— 持久化（persist: true，不注册进 useSync，隐私红线同 pan/torrent-search）——
hotlistBaseURL: string            // 默认 'https://60s.viki.moe'；用户可换自部署实例
disabledChannels: HotlistChannel[]
readerMode: 'internal' | 'external'  // 阅读方式（§9.4），默认应用内阅读
feeds: RssFeedConfig[]            // 预设 5 条 + 自定义；预设只置 enabled=false 停用
```

> **实现注记**：运行态（items / per-source 状态 / fetchedAt）最终落在 `useNews` composable 而非 store（persist 只存配置）——与 `useTorrentSearch` 的 sourceStates 同构，route keepAlive 下视图实例存活缓存自然存活。RSS 预设为 5 源（§6.3 实测后定稿）。

- 持久化字段只存**配置**，列表数据一律内存（cover 签名 URL 有时效，落盘必过期）
- CRUD：`setHotlistBaseURL / toggleChannel / addFeed / updateFeed / removeFeed / toggleFeed`
- 热榜历史关键词之类不做（热榜无搜索，YAGNI）

---

## 8. composable（`useNews.ts`）

1. **节流**：`loadChannel(ch, { force } = {})`——`fetchedAt` 距今 < 3 分钟且非 force 直接返回缓存；`/v2/60s` 另按 `dailyDate` 判定（同日直接返回）。RSS feed 同款 3 分钟节流
2. **竞态**：模块级递增序号 per source key（HttpClient 无 AbortSignal，pan/torrent 同款方案），新一轮把上一轮 stale
3. **per-source 状态机**：`idle → loading → ready|error`，错误分类（network/http/parse）落 `NewsSourceState.error`，UI 据此渲染错误条 + 重试按钮；单源失败不影响其它源渲染
4. `channels` / `feeds` 计算属性：由 store 配置派生（过滤 disabled），视图按 `HotlistChannelMeta.layout` 选组件
5. 挂载时机：`watch(activeKey, load, { immediate: true })` 对**当前激活源**发首次加载（不并发全量预热，尊重限流），切 tab 惰性加载（vue-best-practices：watch immediate 替代 onMounted + watch 双调用）；composable 局部原始值用 `shallowRef`（同 useTorrentSearch 模板）

---

## 9. desktop UI

### 9.1 路由与入口

- `apps/desktop/src/router/index.js`：`{ path: '/news', name: 'News', component: NewsView, meta: { keepAlive: true, title: '新闻' } }`
- `Sidebar.vue` 工具导航组加 `{ path: '/news', icon: 'newspaper', label: '新闻' }`；现数组名 `panNavItems` 已装 pan+magnet，本次顺手更名 `toolNavItems`（语义对齐，低风险）

### 9.2 视图 `apps/desktop/src/views/news/NewsView.vue`

- 顶部：源 tab 条（热榜组 5 频道 + 订阅组，分组标签隔开）+ 手动刷新按钮（force 穿透节流）+ 当前源更新时间
- 三种列表形态（`HotlistChannelMeta.layout`）：
  - `daily`（60s 日报）：编号纯文本行 + 日期头 + 页脚微语；行不可点击，hover 显「复制」按钮
  - `rank`（微博/知乎）：序号 + 标题（单行省略）+ 热度值 humanize（`1233037 → 123.3万`）；点击 `window.open(url)`
  - `cover`（抖音/头条）+ RSS：图文卡（封面左/标题右上+摘要右下 + 来源徽标 + 时间）；封面 `onerror` 隐藏降级纯文本行
- 未加载完骨架屏；错误源在 tab 上标灰点，选中时显示错误条（「无法连接 / 返回格式异常 / HTTP 500」分类文案）+ 重试按钮
- 空态（订阅组全停用）：引导文案 +「去设置添加订阅」

### 9.3 设置页

- `SettingsNav.vue` 加 `{ id: 'news', label: '新闻' }`；`Settings.vue` 新 panel：
  - **热榜服务**：60s base URL 输入框（占位显示当前值，说明文案「默认公共服务；可自部署 60s 更换地址」）+「测试连接」（GET `/v2/60s`，成功显示 `data.date`）+ 频道开关列表
  - **RSS 订阅**：源列表（名称/URL/分类/启用开关）+ 添加/编辑/删除；预设源显示「内置」徽标、可停用不可删；每源「刷新」按钮做最小验证
- 与 pansou / magnet 设置面板同款交互与布局，不新造模式

### 9.4 阅读方式（用户可选）

点击条目的主行为由偏好路由（设置 → 新闻 → 阅读方式，默认**应用内阅读**）：

- **应用内阅读**：渲染层 `invoke('zplayer:reader:open', url)` → 主进程托管的独立 `BrowserWindow` 直载文章页（单例复用，父子窗随主窗关闭）。**不用 iframe**（新闻站普遍 X-Frame-Options 拒绝嵌套会白屏）、**不开 webviewTag**（避免扩大主窗口 guest 安全面）；URL 校验在协议白名单之上额外拒绝环回/私网/保留地址与内嵌凭据（Mimosa SSRF 约束）；文章内 `_blank` 弹窗 → 系统浏览器。渲染层 IPC 未注入/失败自动降级外部（浏览器预览同款降级路径）
- **系统浏览器**：沿用 `zplayer:open-external` 模式
- **逐条目覆盖**：排行行与图文卡带 ↗ 按钮，无论偏好如何始终系统浏览器；60s 日报「打开全文」走偏好路由

---

## 10. 安全清单

- 渲染安全：`title` / `summary`（已 strip HTML）/ 来源 / 时间全部 Vue 文本插值（默认转义），**禁止 v-html**；RSS description 的 HTML 只用于「提取纯文本摘要 + 提取首图 URL」，原样 HTML 不进 DOM
- URL 校验：条目 `url` / `cover` 必须 `http(s):` 前缀才输出（防 `javascript:` 注入）；`hotlistBaseURL` 走 `normalizeHttpBaseUrl`（http/https only，私网放行同 pan 取舍）；**阅读器窗口**入口与页内导航（`will-navigate`）均过 `isPublicHttpUrl`——协议白名单之外拒绝环回/私网/保留地址/IPv4-mapped IPv6/尾点域名/内嵌凭据（SSRF 约束，重定向跟随属浏览器基线不另拦）；主窗 `setWindowOpenHandler` 把渲染层中键/window.open 统一外抛系统浏览器
- 隐私：配置只落本机 persist，**不注册进 `useSync`**（跨会话不出本机），测试加防回归断言（同 pan/torrent-search 写法）；无任何遥测/阅读行为上报
- 外链打开是用户显式点击，不预取外部页面内容

---

## 11. 测试计划

**shared `__tests__`（vitest，纯函数为主，目标 ≥ 20 用例）**

1. **60s fixture 归一化**（实施期 curl 真实响应落档 `__tests__/fixtures/`）：weibo 裸数组形态 / zhihu detail 截断 / douyin+toutiao cover+hot_value / `60s` 日报对象形态（news 无链接 → `url: undefined`）/ 信封 code≠200 / JSON 解析失败 → parse
2. **RSS fixture 归一化**（IT之家 / 少数派 / 爱范儿 / 极客公园真实 RSS 2.0 + 阮一峰真实 Atom 落档）：CDATA 标题 / description 去 HTML 截断 / 首图提取（含无图降级）/ pubDate RFC822 + 非标 `2025-06-05 20:50:18` 宽容解析 / Atom `<link rel=alternate>` 映射 / 缺 link 丢弃 / HTML 反爬页 body（36kr 实锤）→ parse 分类
3. URL 安全：`javascript:` 拒绝 / 非 http(s) 拒绝 / `normalizeHttpBaseUrl` 补协议去尾斜杠
4. 节流与缓存：3 分钟内不重发 / force 穿透 / 60s 同日 dailyDate 命中跨日失效
5. 竞态：序号守卫旧响应不落地
6. 错误分类：fetch 抛错 → network / 404+HTML → http / 200+非 JSON → parse / 5xx → http
7. 防回归断言：`news` store 不在 `useSync` 载荷里

**desktop 手工验收**

- 冷启动 → /news → 热榜各频道 tab 数据渲染（60s 日报纯文本 / 微博排行 / 抖音图文卡）→ 点条目系统浏览器打开
- 订阅组 RSS 时间线渲染（IT之家带图）；设置里添加一个自定义 RSS → 出现在 tab → 删除消失
- 断网 / 改错 60s 地址：单源错误条 + 其它源不受影响；3 分钟内切 tab 不重复请求（devtools network 验证）
- 重启后配置（base URL / 频道开关 / 订阅）保留、列表数据清空重新拉取；WebDAV 同步载荷无新闻数据

---

## 12. 明确不做（范围外）

- **全文抽取阅读器**（正文抓取/离线解析/reader mode）——应用内阅读是直载原文页的独立窗口，不做正文抓取解析；mobile / TV UI（shared 模块保持跨端可用，60s 的 `ACAO:*` 已实测为 H5 直连铺路）
- 已读标记 / 收藏 / 推送 / 角标 / 关键词过滤
- AI 摘要（`@zplayer/shared/ai` 已有底座，未来可对 RSS summary 接，本期不做）
- bilibili 热榜（上游 500，端点恢复后往 `HotlistChannel` 加一项即可）
- 更多预设 RSS / GBK 编码源 / RSS 全文输出（content:encoded）解析
- 热榜历史趋势 / 榜单对比

---

## 13. 改动文件清单

| 文件 | 动作 |
|---|---|
| `packages/shared/src/news/types.ts` | 新增 |
| `packages/shared/src/news/client.ts` | 新增（60s 客户端 + RSS 客户端 + 归一化纯函数 + 预设源清单） |
| `packages/shared/src/news/stores/news.ts` | 新增 |
| `packages/shared/src/news/composables/useNews.ts` | 新增 |
| `packages/shared/src/news/index.ts` | 新增（barrel export） |
| `packages/shared/src/news/__tests__/` | 新增（用例 + fixtures） |
| `packages/shared/package.json` | exports 加 `./news` |
| `apps/desktop/src/router/index.js` | + `/news` 路由 |
| `apps/desktop/src/components/Sidebar.vue` | 工具组 + 一项（`panNavItems` → `toolNavItems` 更名） |
| `apps/desktop/src/views/news/NewsView.vue` | 新增（纯组合面：激活源状态 + useNews 编排 + 区块组装） |
| `apps/desktop/src/components/news/NewsSourceTabs.vue` | 新增（源导航栏：分组源 + 状态点 + 刷新，props 进 events 出；vue-best-practices 组件边界评审补） |
| `apps/desktop/src/components/news/NewsListRow.vue` | 新增（daily/rank 行） |
| `apps/desktop/src/components/news/NewsCoverCard.vue` | 新增（图文卡） |
| `apps/desktop/src/components/SettingsNav.vue` | + `news` 一项 |
| `apps/desktop/src/views/Settings.vue` | + 新闻面板（阅读方式 / 60s 服务配置 + RSS 订阅 CRUD） |
| `apps/desktop/electron/main.js` | + `zplayer:reader:open` IPC（应用内阅读器窗口：单例复用 + 私网/环回拒绝校验 + `_blank` 弹窗外抛） |

复用零改动：`core/url.ts` / `core/datetime.ts` / `audio/adapters/rss.ts::XML_OPTS`（拷贝配置常量，不跨模块 import——audio 是业务模块，XML_OPTS 值拷贝 + 注释注明来源，同 ploader-string 内联先例）。

---

## 14. 验收清单（Definition of Done）

1. `pnpm type-check` / `pnpm lint` / `pnpm test` 全绿；shared 新模块单测 ≥ 20 用例
2. 真实数据端到端：/news 热榜 5 频道（bili 除外）+ 5 预设 RSS 全部渲染，点条目系统浏览器打开
3. 60s 默认实例 + 改成自部署地址（`http://127.0.0.1:4399`）两种配置下热榜可用；测试连接显示日期
4. 单源失败（断网 / 5xx / 错地址）错误分类文案可区分，不拖垮其它源；节流生效（3 分钟内切 tab 无重复请求）
5. 公开仓库 diff 无任何灰色聚合源（预设仅官方 RSS + MIT 公共 API）；云同步导出无新闻数据（断言 + 人工抽查）
