# 磁力搜索（desktop）— 设计文档

日期：2026-09-27
范围：`packages/shared/src/torrent-search`（新增 shared 模块）+ `apps/desktop` UI（新路由视图 + 设置面板 + 侧栏入口）
状态：待评审
前置调研：本次会话的方案调研（bitmagnet / torrents-csv / Prowlarr-Jackett / 公开 API / 自爬 DHT 对比）

---

## 1. 背景与目标

zplayer 已有完整的磁力下载链路（desktop 专属）：WebTorrent v3 跑在 Electron 主进程（`apps/desktop/electron/torrent-service.js`），本地流服务边下边播，UI 在设置页「磁力下载」面板 + 播放器工具栏 + 剪贴板监听。但**入口只认用户自备的 magnet/.torrent**——`docs/FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md` §2.1 明确「无任何站内搜索/推荐/资源发现入口」。

唯一现存的「搜索 → 磁力下载」通路是 pansou 网盘聚合搜索：结果里 `diskType === 'magnetic'` 的卡片（`apps/desktop/src/components/pan/PanResultCard.vue:29`）带「添加到磁力下载」按钮，`PanSearch.vue:155-160` 直接 `addTorrent({ magnetURI })` 接入下载链路。**通路已通，缺的是真正的磁力搜索源**。

本次目标：

- 给 desktop 新增「磁力搜索」：按关键词查磁力索引服务，结果一键进现有下载链路
- 模式**复刻 pansou**（`packages/shared/src/pan/`）：shared 只写通用协议客户端，搜索服务由用户自备，**公开仓库不内置任何源地址 / 实例 / 索引数据**
- 覆盖三个主流自建后端：bitmagnet（DHT 自爬索引）、Prowlarr/Jackett（tracker 聚合器）、torrents-csv（轻量单文件索引）——它们的公共接口是 **Torznab 协议**（bitmagnet 原生支持；Prowlarr/Jackett 每个索引器都暴露 Torznab 端点），torrents-csv 用简单 JSON API 单独适配

### 1.1 调研结论（为什么是这个方案）

关键事实：**磁力搜索没有「实时搜 DHT」协议**——DHT 只按 infohash 存数据，所有磁力搜索引擎本质都是「先爬/聚合索引库，再查库」。方案都在「谁替你建库」上竞争：

| 方案 | 形态 | 结论 |
|---|---|---|
| bitmagnet | Go + Postgres，DHT 自爬 + GraphQL + **Torznab**，活跃维护 | 自建首选后端，但依赖 Postgres，不适合内置分发，只做协议对接 |
| torrents-csv-server | Rust 单二进制 + 社区维护 CSV，`/service/search` JSON | 最轻自建，单独写 JSON 适配器；GPL-3.0 服务端 → 客户端网络调用无碍，**禁止捆绑分发** |
| Prowlarr / Jackett | 索引器聚合器，对外暴露统一 **Torznab** | 实现一次 Torznab 客户端即接入整个生态 |
| 公开 API（bitsearch / knaben / solidtorrents） | 免部署但脆弱（solidtorrents JSON API 已死，镜像轮换同 ghproxy 教训） | 本期不做；adapter 注册位留扩展点 |
| Torrentio | 按 IMDB id 查流，需要片名→IMDB 解析链 | 另立一期，范围外 |
| 自爬 DHT（SSBC/ZSKY/btlike/magnetico） | 冷启动数天 + 持续带宽，中文老项目全弃坑 | 用户自建交给 bitmagnet，本应用只调 API |

---

## 2. 设计原则

1. **pansou 模式复刻**：`packages/shared/src/torrent-search/` 照 `pan` 模块四件套结构（types / client / stores / composables），exports 指向 src 源码三端直编；业务层跨端可用、**消费方仅 desktop**（下载链路 desktop 专属）
2. **仓库零内置源**：无默认地址、无默认实例、无内置索引数据；未配置时空态给自建指引（纯文字说明 + 各项目官方文档链接），延续「源由用户手动添加」的全局基调
3. **Torznab 优先**：一个协议覆盖 bitmagnet / Prowlarr / Jackett 及整个自托管索引器生态；torrents-csv 作为第二适配器验证多源聚合，其余 JSON API 留 adapter 注册位
4. **多源聚合**：pansou 是单服务单配置，磁力索引生态天然多源（Prowlarr + bitmagnet 并存），支持配置 N 个源并发搜索、按 infohash 去重合并——这是与 pan 模块最大的结构差异
5. **下载链路零改动**：结果卡「添加下载」落到现成的 `addTorrent({ magnetURI }, { strategy: 'rarest' })`（`apps/desktop/src/composables/useTorrentPlayer.ts:69`），主进程 `parseMagnetUri` 校验（`torrent-service.js:48`）是终校验，搜索层不做重复实现
6. **契约以实测为准**：Torznab 端点形态、torrents-csv 字段名在实施期先 curl 真实实例抓样例落 fixture（AGENTS 惯例：API 契约不 curl 验证就会以讹传讹），单测锁死

---

## 3. 合规定位

- 仓库只含**协议客户端**，不含内容索引：与 CMS 源 / 书源 / 直播源 / pansou 同一基调
- 隐私红线沿用 torrent store：搜索历史与源配置只落本机 persist，**不注册进 `useSync`**，跨会话不出本机；测试加防回归断言（同 `FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md` §2.8 的做法）
- 「添加下载」是用户显式逐条操作，无自动抓取 / 批量入库 / 推荐

---

## 4. 架构

```
┌─────────────────────────────────────────────────────────────┐
│ apps/desktop                                                │
│   views/magnet/MagnetSearch.vue      ← 新路由 /magnet        │
│   components/magnet/MagnetResultCard.vue ← 结果卡            │
│   views/Settings.vue + SettingsNav.vue ← 新 section 管理源    │
│   components/Sidebar.vue             ← panNavItems 加一项    │
│   PanResultCard 的「添加下载」链路（不动）                     │
└──────────────┬──────────────────────────────────────────────┘
               │ useTorrentSearch()（shared，竞态守卫 + 多源聚合）
               ▼
┌─────────────────────────────────────────────────────────────┐
│ packages/shared/src/torrent-search/   ← 新增（照 pan 结构）   │
│   types.ts        TorrentSearchSourceConfig / Result / …    │
│   client.ts       searchTorznab() / capsTorznab() /          │
│                   searchTorrentsCsv() / normalize* 纯函数    │
│   stores/torrent-search.ts  sources[] + history（persist）   │
│   composables/useTorrentSearch.ts                            │
│   index.ts                                                   │
│   __tests__/        fixture + 归一化 + 合并去重用例            │
└──────────────┬──────────────────────────────────────────────┘
               │ useHttpClient()（core 注入点；desktop FetchHttpClient 直连）
               ▼
┌─────────────────────────────────────────────────────────────┐
│ 用户自备的搜索服务（仓库零内置）：                              │
│   bitmagnet   {base}/torznab/api?t=search…                   │
│   Prowlarr    {base}/{indexer}/api?t=search…                 │
│   Jackett     {base}/api/v2.0/indexers/{idx}/results/torznab/api?…│
│   torrents-csv {base}/service/search?q=…&size=…              │
└──────────────────────────────────────────────────────────────┘
               │ 添加下载（渲染层 IPC，现有链路零改动）
               ▼
   addTorrent({ magnetURI }) → zplayer:torrent:add → WebTorrent
```

---

## 5. 数据模型（`packages/shared/src/torrent-search/types.ts`）

```ts
/** 源类型：本期两种，其余 JSON API（bitsearch 等）后续按需追加 */
export type TorrentSearchSourceKind = 'torznab' | 'torrents-csv'

/** 一个搜索源 = 一份服务配置（设置页 CRUD，store 持久化） */
export interface TorrentSearchSourceConfig {
  id: string              // crypto.randomUUID()
  name: string            // 用户可读，如「我的 bitmagnet」
  kind: TorrentSearchSourceKind
  baseURL: string         // 规范化前的原始输入（容忍粘贴完整带 query 的 URL）
  apiKey?: string         // torznab 必填（Jackett/Prowlarr UI 里叫 api key）；torrents-csv 无
  enabled: boolean
}

/** 归一化后的一条搜索结果（UI 唯一消费形态） */
export interface TorrentSearchResult {
  /** 去重/列表键：小写 40 位 hex infohash；无 infohash 时用 `${sourceId}|${magnetURI}` */
  key: string
  name: string
  sourceId: string        // 命中的源 id（多源聚合标记用）
  sourceName: string      // 源展示名（卡片徽标）
  /** 优先级：torznab:attr magneturl > enclosure url（magnet: 前缀）> link（magnet: 前缀）> 由 infohash 拼 */
  magnetURI?: string
  /** 40 位 hex（base32 自动转 hex，转写 torrent-service.js::base32ToHex 逻辑进 shared） */
  infoHash?: string
  size?: number           // bytes；enclosure@length > <size> > attr size
  seeders?: number        // attr seeders；缺失 = 未知，UI 不臆造
  leechers?: number
  publishedAt?: string    // pubDate（RFC822）→ "YYYY-MM-DD HH:mm"
  category?: string       // torznab cat 数字 → 中文标签（见 §6.2），未知原样
  /** 详情页 URL（torznab <link> 非 magnet 时）；magnet 缺失时卡片降级为「可复制链接」 */
  pageUrl?: string
  /** magnetURI 可直接进下载链路（有 magnetURI 或 infoHash） */
  downloadable: boolean
}

export interface TorrentSearchResponse {
  total: number
  results: TorrentSearchResult[]
}

/** torznab cat 常用段 → 中文（RSS 结果的 attr category 归一化用；未列出的原样保留） */
export const TORRENT_CATEGORY_LABELS: Record<string, string> = {
  '2000': '电影', '5000': '剧集', '6000': '成人', '3000': '音乐', '4000': '软件', '8000': '书籍',
}
```

---

## 6. 协议客户端（`packages/shared/src/torrent-search/client.ts`）

### 6.1 Torznab 客户端

**请求**（GET，query 拼参）：

```
GET {baseURL}?t=search&q={keyword}&apikey={apiKey}&limit=100&offset=0
```

- `baseURL` 语义 = **完整 Torznab API 端点（不含 query）**。用户常从 Prowlarr UI 直接复制完整 Torznab URL（含 `?apikey=...`），规范化时**剥离 query 中的 `t/q/apikey/limit/offset/cat` 已知参数、保留其余**（兼容路径里带自定义段的服务），补 `http://`、去尾斜杠——宽容粘贴，语义同 `pan/client.ts::normalizePanBaseUrl`（提取公共，见 §6.4）
- 分类过滤本期不做（YAGNI），`cat` 参数留接口
- 错误形态：非 2xx → 按状态码分类（401/403 = apikey 错，归 `auth`）；XML 解析失败 / 响应含 `<error code=` 节点（Torznab 标准 2xx 错误）→ `parse`/`http`

**响应**（RSS 2.0 + `torznab:` 命名空间，结构固定）：

```xml
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>My Indexer</title>
    <item>
      <title>Name.2026.1080p.WEB-DL</title>
      <link>https://…/details/…</link>
      <pubDate>Mon, 01 Sep 2026 12:00:00 +0800</pubDate>
      <size>1468006400</size>
      <enclosure url="magnet:?xt=urn:btih:ABCD…" length="1468006400" type="application/x-bittorrent"/>
      <torznab:attr name="seeders" value="42"/>
      <torznab:attr name="infohash" value="abcd…"/>
      <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:…&amp;tr=…"/>
    </item>
  </channel>
</rss>
```

归一化规则（纯函数 `normalizeTorznabItem`，vitest 直测）：

1. `magnetURI`：attr `magneturl` → enclosure url（须 `magnet:` 前缀）→ `<link>`（须 `magnet:` 前缀）→ 由 infohash 拼 `magnet:?xt=urn:btih:{hex}&dn={encodeURIComponent(name)}`（**不补 tracker**：`torrent-service.js:26` 已有 DEFAULT_ANNOUNCE 兜底，DHT 可寻址）
2. `infoHash`：attr `infohash`，或从任一 magnet 的 `xt=urn:btih:` 提取；32 位 base32 自动转 hex；大小写归一小写
3. `seeders/leechers`：attr `seeders`/`peers`（peers − seeders = leechers，缺 seeders 不推算）；`size`：enclosure@length > `<size>` > attr `size`
4. `sourceName` 用用户配置的源名（跨请求稳定）；channel title 仅在 caps「测试连接」时回显服务端标识
5. **无 magnet 且无 infohash 的 item 保留**（`downloadable: false`，`pageUrl` 可复制），不丢数据
6. fast-xml-parser 解析（照抄 audio/rss.ts 配置，CDATA/属性/命名空间前缀实测覆盖；仓库实际依赖，spec 初稿写的 cheerio 并不是 shared 直接依赖）；**必须 `parseAttributeValue: false`**——纯数字形态的 infohash（如 32 位全 '7' 的 base32）会被 Number 化成科学计数法静默损坏，数值字段（seeders/size）走 toNum 手动转换

**caps 探测**（`?t=caps`，设置页「测试连接」+ 源能力缓存用）：

```xml
<caps><server version="1.0" title="bitmagnet"/> <searching><search available="yes"/></searching> …</caps>
```

解析 `server@title` + `searching>search@available`。**caps 失败不阻断搜索**（只降级为「测试连接」失败提示）——torznab 服务形态多样，比 pansou 的 health 拦截宽松。

### 6.2 常见服务端点参考形态（实施期逐个 curl 落 fixture）

| 服务 | 端点形态 |
|---|---|
| bitmagnet | `{base}/torznab/api?t=search&q=…&apikey=…` |
| Prowlarr | `{base}/{indexer}/api?t=search&q=…&apikey=…`（UI 里展示的 Torznab URL） |
| Jackett | `{base}/api/v2.0/indexers/{indexer}/results/torznab/api?t=search&q=…&apikey=…` |

### 6.3 torrents-csv 适配器

```
GET {baseURL}/service/search?q={keyword}&size=100
→ { torrents: [{ infohash, name, size_bytes, created_unix, seeders, leechers, completed, … }] }
```

- magnet 由 `infohash` 拼（同 §6.1 规则 1 的兜底分支）
- `created_unix`（秒级时间戳）→ `publishedAt`
- 无鉴权、无 health/caps 端点：「测试连接」= 发一次 `size=1` 的最小搜索，2xx + JSON 可解析即通过
- **字段名实施期以真实实例 curl 为准落 fixture**（上表字段名是调研记忆，不直接进代码）

### 6.4 公共小工具提取（小重构，低风险）

- `pan/client.ts::formatPanDatetime`（RFC3339 → `YYYY-MM-DD HH:mm`）与 torznab 的 RFC822 转换合并 → 新建 `packages/shared/src/core/datetime.ts::formatDisplayDatetime`，pan 改为 re-export 引用，行为不变（pan 现有单测护住）
- `normalizePanBaseUrl` 提取为 `core/url.ts::normalizeHttpBaseUrl`（仅 http/https，补协议、去尾斜杠），pan / torrent-search 共用；pan 内同名函数改为转调，`PanError` 归属不变

---

## 7. store（`packages/shared/src/torrent-search/stores/torrent-search.ts`）

```ts
sources: TorrentSearchSourceConfig[]   // 持久化；空数组 = 未配置
searchHistory: string[]                // 上限 20，队首最新去重（同 pan）
```

- `persist: true`；**不注册进 useSync**（隐私红线 §3），注释同 pan store 写明
- CRUD：`addSource / updateSource / removeSource / toggleSource`
- 不做 seeders 阈值过滤等偏好（YAGNI，需要时再加）

---

## 8. composable（`useTorrentSearch.ts`）

照 `usePanSearch` 的骨架，差异点：

1. **多源并发**：遍历 `enabled` 源 → 各源自带序号守卫 + per-source 状态 `{ status: 'pending'|'done'|'error', count, error? }`，单源失败不拖垮整页（结果区照常渲染其它源，失败源显示错误条 + 重试按钮）
2. **infohash 去重合并**：同 key 多源命中时合并 `sourceName`（「源A + 源B」）并取 seeders 最大值；无 infohash 的 key 用 `sourceId|magnetURI` 不参与跨源去重
3. **竞态**：模块级递增序号（HttpClient 无 AbortSignal，pan 同款方案）；新一轮搜索把上一轮全部 stale
4. 搜索成功（任一源有结果）记历史
5. 不做 health 预拦截（torznab caps 失败常见于多索引器聚合器，宽松处理；错误在 per-source 状态里暴露）

---

## 9. desktop UI

### 9.1 路由与入口

- `apps/desktop/src/router/index.js`：`{ path: '/magnet', name: 'MagnetSearch', component: MagnetSearchView, meta: { keepAlive: true, title: '磁力搜索' } }`
- `apps/desktop/src/components/Sidebar.vue:66` `panNavItems` 数组加 `{ path: '/magnet', icon: 'magnet', label: '磁力搜索' }`（icon 无现成则从 iconify 选一枚，同现有注册方式）

### 9.2 视图 `apps/desktop/src/views/magnet/MagnetSearch.vue`

- 顶部：搜索框 + 源状态条（`N/M 个源已启用`，失败源红点）+ 历史 chips（点击重搜、可删）
- 结果列表 `MagnetResultCard.vue`：名称（全宽省略）/ 徽标（大小 humanize、做种数、类别、来源、发布时间）/ 操作按钮
  - 「添加下载」：`addTorrent({ magnetURI: r.magnetURI }, { strategy: 'rarest' })` → toast「已加入磁力下载：<name>」+「查看任务」跳设置磁力面板；与 `PanSearch.vue:155-160` 完全同款
  - `downloadable: false` 时按钮置灰，tooltip「该结果无可下载的磁力链接」；「复制磁力」「复制详情页」按钮常驻
  - seeders 缺失不臆造，显示「做种未知」；seeders=0 视觉弱化但**不置灰**（源数据不一定准，诚实展示让用户决定）
- 未配置源空态：说明 + 三条自建路径一句话（bitmagnet = DHT 自爬索引 / Prowlarr·Jackett = 聚合现有索引器 / torrents-csv = 最轻单文件），附各项目官网链接（链接是**文档**，不是实例地址）；「去设置 → 磁力搜索添加」按钮
- 单源错误条：错误分类文案（auth → 「apiKey 无效」/ network → 「无法连接」/ parse → 「返回格式异常，请确认端点类型」）

### 9.3 设置页

- `SettingsNav.vue` 加 `{ id: 'magnet-search', label: '磁力搜索' }`（位于「磁力下载」之后）；`Settings.vue` 新 panel：
  - 源列表 CRUD（名称 / 类型下拉 / baseURL / apiKey（torznab 才显示）/ 启用开关）
  - 「测试连接」：torznab → caps 探测（成功显示服务 title）；torrents-csv → 最小搜索
  - 表单文案说明 baseURL 粘贴规则（可直接粘贴 Prowlarr UI 复制的完整 Torznab URL，见 §6.1）
- 与 /pan 设置面板同款交互与布局，不新造模式

### 9.4 内置聚合默认源（pansou，开箱即用）

- 仓库内已有开箱即用的 pansou 内置服务（`electron/pan-service.js`，release CI 打包二进制），其搜索结果本就含磁力类型（`PanCloudType` 的 `'magnetic'`）。磁力搜索把它接成**内置默认源**：装好即可搜，无需任何配置。
- 实现：`TorrentSearchSourceKind` 增 `'pansou'`（固定 id `builtin-pansou`，不进自建源表单）；`searchPansou()` 复用 `panSearch`（cloud_types=['magnetic']）把 `PanLink` 归一化为 `TorrentSearchResult`（`dn` 参数/workTitle 作名称、datetime 透传、pansou 无 seeders → 「做种未知」）；服务地址/令牌**实时取 panStore**（与网盘搜索页同一实例，避免双写漂移）。
- 开关：store 的 `builtinPansouEnabled`（默认开，persist），设置页源列表顶部可关；关闭且无自建源时才显示自建指引空态。
- 挂载拉起：MagnetSearch 与 PanSearch 共用 `useBuiltinPanService`（`zplayer:pan:ensure`，未配置或内置地址段则 ensure）。
- 合规：服务已在安装包内，未引入新内容源/索引数据，延续「服务内置、内容由网络聚合」形态。
- 局限（诚实定位）：TG 聚合源无 seeders/size，覆盖依赖频道质量；定位开箱即用兜底，专业需求自建 bitmagnet。

### 9.4a 内置 TPB 索引源（apibay，2026-09-27 补）

- 实测 pansou 的 TG 聚合磁力占比极低（资源频道已转向网盘分享），单靠它"搜不到种子"。补 **apibay.org**（ThePirateBay 官方 API）为第二个内置默认源（`builtin-apibay`，默认开、设置页可关，排在搜索目标最前）。
- 实测契约（2026-09-27，`https://apibay.org/q.php?q=`）：无鉴权无 CF，返回 JSON 数组、全字段字符串数字、info_hash 大写 hex；**零结果是 `{"name":"No results found","info_hash":""}` 占位条目**；data 可能为字符串（代理链形态），手动 JSON.parse 兜底。
- magnet 由 infohash+name 拼装（DHT 可寻址）；TPB 分类码两级映射（细码 207/205… → 主类整百）。
- 优先级：apibay 结果 seeders 真实、质量高排最前；pansou 次之；自建源随后。跨源按 infohash 去重合并。
- 局限：TPB 索引英文内容覆盖强、**中文关键词命中弱**（搜中文片名建议用英文名/罗马音）；候选 bitsearch.eu 已死（500）、Torrentio Torznab 端点无响应（CF 拦非浏览器 TLS）均放弃。

### 9.5 与 pansou 的关系

`PanResultCard` 磁力卡链路不动。不做跨页提示引流（YAGNI）。

---

## 10. 安全清单

- URL：仅放行 http/https（`normalizeHttpBaseUrl`）；**不设私网黑名单**——用户自建服务常见 `127.0.0.1:3333`（bitmagnet）/ `:9696`（Prowlarr）形态，与 pan 模块同一取舍
- apiKey 只落本地 persist，不进任何日志 / 错误上报 / 云同步
- magnetURI 在渲染层只做 `magnet:` 前缀 + `xt=urn:btih:` 存在性快判（纯函数），**主进程 `parseMagnetUri` 是终校验**（btih 格式白名单，现有实现零改动）
- 渲染安全：结果字段全部 Vue 文本插值（默认转义），**禁止 v-html**；RSS 里不可信内容（title/description）不进 innerHTML 路径
- XML 解析用 cheerio 的 htmlparser2 引擎，无 XXE 面（非 libxml）

---

## 11. 测试计划

**shared `__tests__`（vitest，纯函数为主）**

1. torznab XML fixture 归一化：完整 attr / 缺 attr / enclosure magnet / link magnet / 仅 infohash 拼 magnet / base32→hex / CDATA title / 实体转义（`&amp;`）/ `<error code=…>` 2xx 错误 / channel title 提取
2. torrents-csv JSON fixture 归一化：字段映射 / unix 时间戳 / 空 torrents
3. URL 规范化：补协议 / 剥离已知 query 参数 / 保留自定义参数 / 非 http 拒绝
4. 多源合并：infohash 去重 + sourceName 合并 + seeders 取大 / 无 infohash 不跨源合并
5. 错误分类：401→auth / 网络异常→network / HTML 错误页→parse
6. 防回归断言：`torrent-search` store 不在 `useSync` 载荷里（照 torrent store 的断言写法）
7. **fixture 落档**：实施期 curl 真实 bitmagnet（`docker compose` 起实例）+ Prowlarr + torrents-csv 各抓一份真实响应存 `__tests__/fixtures/`，契约锁死

**desktop 手工验收**

- 未配置空态 → 添加源（bitmagnet 实例）→ 测试连接 → 搜索 → 结果卡 → 添加下载 → 设置磁力面板见任务 → 播放
- 多源（bitmagnet + torrents-csv）搜索去重；单源断网其余源不受影响
- 无结果 / seeders=0 / downloadable=false 三种卡片形态
- 重启后源配置与历史保留；WebDAV 同步载荷不含磁力搜索数据

---

## 12. 明确不做（范围外）

- mobile / TV：下载链路 desktop 专属，shared 模块保持跨端可用但不接 UI
- ed2k：明确不支持（与 PanResultCard 口径一致）
- 内置任何源地址 / 实例 / 索引数据 / 打包分发 torrents-csv
- 公开 API 适配器（bitsearch / knaben）：留 adapter 注册位，不实现
- Torrentio（IMDB id 查流）：需要片名解析链，另立一期
- 分类过滤 / 分页 / 排序：本期 limit=100 单页，交互验证后按需追加
- 下载前 seeders 实时校验：主进程 90s 0-peer 判死种已兜底

---

## 13. 改动文件清单

| 文件 | 动作 |
|---|---|
| `packages/shared/src/torrent-search/types.ts` | 新增 |
| `packages/shared/src/torrent-search/client.ts` | 新增（torznab + torrents-csv + 归一化纯函数） |
| `packages/shared/src/torrent-search/stores/torrent-search.ts` | 新增 |
| `packages/shared/src/torrent-search/composables/useTorrentSearch.ts` | 新增 |
| `packages/shared/src/torrent-search/index.ts` | 新增（barrel export） |
| `packages/shared/src/torrent-search/__tests__/` | 新增（用例 + fixtures） |
| `packages/shared/package.json` | exports 加 `./torrent-search` |
| `packages/shared/src/core/datetime.ts` | 新增（从 pan/client.ts 提取，pan 转调） |
| `packages/shared/src/core/url.ts` | 新增（normalizeHttpBaseUrl，pan 转调） |
| `apps/desktop/src/router/index.js` | + `/magnet` 路由 |
| `apps/desktop/src/components/Sidebar.vue` | panNavItems + 一项 |
| `apps/desktop/src/views/magnet/MagnetSearch.vue` | 新增 |
| `apps/desktop/src/components/magnet/MagnetResultCard.vue` | 新增 |
| `apps/desktop/src/components/SettingsNav.vue` | + `magnet-search` 一项 |
| `apps/desktop/src/views/Settings.vue` | + 磁力搜索面板（源 CRUD + 测试连接） |

---

## 14. 验收清单（Definition of Done）

1. `pnpm type-check` / `pnpm lint` / `pnpm test` 全绿；shared 新模块单测 ≥ 20 用例
2. 真实 bitmagnet 实例端到端：配置 → caps 测试连接 → 搜索「 keyword 」→ 卡片 seeders/大小正确 → 添加下载 → 主进程出任务 → 边下边播
3. Prowlarr 端点（粘贴完整 Torznab URL 形态）归一化正确、可搜索
4. 断网/错 apiKey/错端点类型三类错误文案可区分、单源失败不拖垮多源结果
5. 云同步导出文件中无磁力搜索任何数据（测试断言 + 人工抽查）
6. 公开仓库 diff 内不含任何可解析的内容索引地址（合规自查）
