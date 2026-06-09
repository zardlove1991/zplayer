本文深入剖析 zplayer 适配器层中全部七种 CMS 数据源适配器的**实现机制与差异**。阅读本文前，请确保已理解 [ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) 中定义的五方法契约，以及 [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) 中的分发逻辑。本文将聚焦每个适配器内部的**响应解析策略、播放地址处理、构造参数传递**等工程细节。

Sources: [types.ts](src/adapters/types.ts#L1-L50), [factory.ts](src/adapters/factory.ts#L1-L32)

## 适配器分类总览

七种适配器按协议族可以分为三大类：**T0/T1 同源协议族**（共享 CMS API 参数规范，仅响应格式不同）、**T3 异构协议族**（Alist 文件浏览器与 AppYsV2 影视 CMS，数据模型截然不同）、**T4 服务端渲染族**（Catvod / DrpyJs0 / Drpys 三种 JS 插件引擎后端，共享播放信息解析逻辑但 API 交互模式各异）。

下表从五个维度对比全部适配器的核心差异：

| 适配器 | 响应格式 | HTTP 方法 | 播放信息格式 | 构造参数 | 初始化复杂度 |
|--------|---------|-----------|-------------|---------|-------------|
| **T0XmlAdapter** | XML (`fast-xml-parser`) | GET | `<dd flag="x">url#url</dd>` | `playUrl`, `categories` | 低 |
| **T1JsonAdapter** | JSON | GET | `vod_play_from $$$ vod_play_url` (分隔符) | `playUrl`, `categories` | 低 |
| **T3AlistAdapter** | JSON (Alist API) | POST | 文件直链（单线路） | `ext`（含 server/auth/startPage） | **高**（异步初始化 + 版本探测） |
| **T3AppYsV2Adapter** | JSON | GET | `vod_play_list` / `vod_url_with_player` | `ext`（API 地址） | 中（双模式探测） |
| **T4CatvodAdapter** | JSON | POST | `vod_play_from $$$ vod_play_url` | 无 | 低 |
| **T4DrpyJs0Adapter** | JSON | GET | `vod_play_from $$$ vod_play_url` | 无 | 低 |
| **T4DrpysAdapter** | JSON | GET | `vod_play_from $$$ vod_play_url` | `ext`（extend 配置） | 低 |

Sources: [factory.ts](src/adapters/factory.ts#L11-L31)

## T0 XML 适配器 —— 基于 fast-xml-parser 的 RSS 解析

**T0XmlAdapter** 是唯一处理 XML 响应的适配器，面向早期 CMS 采集站（苹果 CMS v8 及同类系统）提供的 RSS/XML 接口。其核心设计在于将 XML 响应解析为 JavaScript 对象后，以与 T1 类似的逻辑提取数据。

### XML 解析器配置

适配器使用 `fast-xml-parser` 库，在模块顶层创建一个共享解析器实例，配置了五个关键选项：`trimValues` 自动去除文本节点的首尾空白；`textNodeName` 设为 `$text`，使混合内容节点（如 `<ty id="1">电影</ty>`）的文本部分可通过 `item.$text` 访问；`ignoreAttributes: false` + `attributeNamePrefix: ''` 确保属性被解析且无前缀（`item.id` 而非 `item.@id`）；`parseAttributeValue: true` 尝试将属性值自动转为数字/布尔值。

```typescript
const xmlOptions = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: true,
}
const parser = new XMLParser(xmlOptions)
```

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L1-L13)

### 响应结构：rss → class / list

所有 XML 响应的顶层结构为 `<rss>` 根节点。`getCategories` 从 `<rss><class><ty id="..." >name</ty>...</class></rss>` 提取分类列表；`getVideoList` / `getVideoDetail` 从 `<rss><list page="..." pagecount="..." recordcount="..."><video>...</video>...</list></rss>` 提取视频数据。适配器通过 `xml2json?.rss` 安全导航，避免不合规响应导致运行时异常。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L26-L59)

### XML 播放信息解析

T0 的播放信息结构与 JSON 适配器有本质差异。CMS 将播放源信息嵌入 `<dl><dd flag="线路名">第1集$url1#第2集$url2#...</dd></dl>` 结构中。`parseXmlPlayInfo` 方法将 `dd` 节点标准化为数组，从每个节点的 `flag` 属性提取线路名，从 `$text` 文本内容按 `#` 分割得到剧集 URL 列表。**注意**：T0 的剧集 URL 不含集数名称前缀，这与 T1/T4 中 `第1集$url1` 格式的分隔策略不同——T0 直接使用纯 URL 列表。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L154-L165)

### getPlayUrl 三级回退策略

`getPlayUrl` 的解析逻辑按优先级分为三个层级：第一，正则检测 URL 是否直接指向媒体文件（`.m3u8` / `.mp4` / `.mpd` / `.flv` / `.mkv`），是则直接返回；第二，若 `playUrl` 配置以 `json:` 前缀开头，则拼接为完整 URL 并发起 HTTP 请求，从 JSON 响应的 `url` 字段提取真实地址；第三，兜底将 `playUrl` 前缀与剧集 URL 直接拼接。这种分层设计兼容了直链、JSON 解析接口和前缀拼接三种常见的 CMS 播放地址模式。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L93-L110)

### 分类过滤与去重

`getCategories` 返回的分类列表经过三重过滤：排除 `id` 或 `name` 为空的条目；排除在 `excludedCategories` 配置数组中的分类名；通过 `findIndex` 去除 `id` 重复的条目。这一逻辑在 T1 中被完整复用，两者共享相同的过滤策略。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L40-L51)

### 视频列表字段映射兼容

`parseVideoList` 对字段名做了双路径兼容：`id` 同时检查 `v.id` 和 `v.vod_id`；`name` 检查 `v.name` 和 `v.vod_name`；`pic` 检查 `v.pic` 和 `v.vod_pic`。这是因为不同 CMS 系统的 XML 响应可能使用「短名」或「vod_ 前缀」两种命名风格，适配器需同时兼容。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L126-L152)

## T1 JSON 适配器 —— 苹果 CMS v10 标准接口

**T1JsonAdapter** 与 T0 共享同一套 CMS API 参数规范（`ac=class` / `ac=videolist` / `ac=detail` / `wd=keyword`），但响应格式为 JSON。这是整个适配器体系中**功能最完备**的实现，拥有独特的分享链接解析能力。

### 构造参数与 T0 的对比

T1 和 T0 的构造函数签名完全一致：`url`（API 地址）、`playUrl`（播放解析地址）、`categories`（排除分类列表）。工厂在创建 T1 实例时，从 `site.ext` 中读取 `playUrl` 和 `categories` 传入；而 T0 目前在工厂中未传递 `options` 参数（`new T0XmlAdapter(site.url)`），因此 T0 的 `playUrl` 和 `excludedCategories` 始终为默认值。这暗示 T0 的扩展配置可能在未来版本补充。

Sources: [t1-json.ts](src/adapters/t1-json.ts#L5-L14), [factory.ts](src/adapters/factory.ts#L14-L17)

### 分享链接解析：resolveShareUrl

T1 独有的 `resolveShareUrl` 方法处理一种特殊场景：某些 CMS 站点的播放 URL 并非直链或解析接口，而是一个**分享页面 URL**（如 `https://example.com/share/xxx`）。该方法发起 GET 请求获取页面 HTML，然后通过正则 `/(?:const|var|let)\s+url\s*=\s*["']([^"']+)["']/` 提取页面内嵌 JS 变量 `url` 的值，并验证该值是否包含媒体文件扩展名。如果提取到的 URL 是相对路径（以 `/` 开头），则拼接分享页面的 `origin` 构造完整地址。

这一能力被集成到 `getPlayUrl` 的第二级回退中——当 `playUrl` 不是 `json:` 前缀且输入 URL 以 `http` 开头时，先尝试 `resolveShareUrl`，失败后才走前缀拼接兜底。

Sources: [t1-json.ts](src/adapters/t1-json.ts#L77-L124)

### 播放信息解析：$$$ 分隔符协议

T1 的 `parsePlayInfo` 方法解析 CMS 标准的播放信息格式：`vod_play_from` 字段以 `$$$` 分隔多条线路（如 `"量子$$$非凡"`），`vod_play_url` 字段同样以 `$$$` 分隔每条线路的剧集列表，每条线路内部以 `#` 分隔各集（如 `"第1集$url1#第2集$url2$$$第1集$url3#第2集$url4"`）。方法将两个字符串按 `$$$` 切割后按索引对齐，生成 `playFlags[]` 和 `playUrls[][]` 两个平行数组。这一解析逻辑被 T4Catvod、T4DrpyJs0、T4Drpys 三个适配器**原样复用**。

Sources: [t1-json.ts](src/adapters/t1-json.ts#L166-L181)

### 列表字段映射：vod_ 前缀规范

与 T0 的双路径兼容不同，T1 直接使用 `vod_` 前缀字段名（`vod_id`、`vod_name`、`vod_pic`、`vod_blurb`、`vod_remarks`），这是苹果 CMS v10 JSON 接口的标准命名。`desc` 字段优先取 `vod_blurb`（简介），回退到 `vod_content`（全文，经 `cleanDesc` 清洗后仍可能较长）。

Sources: [t1-json.ts](src/adapters/t1-json.ts#L135-L163)

## T3 Alist 适配器 —— 文件系统浏览器

**T3AlistAdapter** 是七种适配器中**架构最特殊**的实现。它并非对接影视 CMS，而是将 Alist 文件列表服务映射为视频浏览界面。这意味着：分类被替换为目录、视频列表被替换为文件列表、详情页被替换为文件元数据、搜索被替换为文件搜索。

### 延迟初始化与版本探测

Alist 适配器是唯一需要**异步初始化**的适配器。`init` 方法执行四步操作：解析 `ext` 配置（JSON 字符串或远程 URL）；调用 `/api/public/settings` 探测 Alist 版本（v3 返回对象，非 v3 返回数组），并据此设置分页大小；如果提供了 `username` / `password` 且为 v3 实例，执行登录获取 token 并写入 `Authorization` header。`initialized` 标志位确保未初始化时所有数据方法返回空结果而非抛出异常。

这一初始化流程在构造函数中**不被调用**——从 `factory.ts` 可见，Alist 适配器的构造函数体为空（仅声明 `ext` 但不使用），实际初始化延迟到 composables 层调用时执行。这是与其他适配器的关键区别。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L4-L71), [factory.ts](src/adapters/factory.ts#L18-L19)

### 文件 ID 即路径

Alist 适配器的 `id` 字段语义与其他适配器完全不同：它存储的是**文件或目录的完整路径**（如 `/movies/action/电影名.mp4`）。`getVideoList` 在拼接 ID 时，对目录类型追加 `/` 后缀（通过 `isFolder` 方法判断 `type === 1`），使得前端可以区分文件与目录——目录 ID 可作为 `tid` 传入下一次列表请求实现层级导航。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L93-L119)

### 虚构的分类系统

`getCategories` 固定返回 `[{ id: 'default', name: '默认' }]` 单一分类。这是因为 Alist 没有分类概念，但上层页面期望至少有一个分类 Tab 来触发首次数据加载。`startPage` 配置项（默认 `/`）指定了初始浏览路径。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L73-L75)

### v3/v2 API 路径双轨

适配器根据 `isV3` 标志使用不同的 API 路径和数据提取路径：v3 使用 `/api/fs/list`（列表）、`/api/fs/get`（详情）、`/api/fs/search`（搜索），响应数据在 `resp.data.content`；非 v3 使用 `/api/public/path`，响应数据在 `resp.data.files[0]`。分页参数名也不同：v3 为 `page` + `per_page`，非 v3 为 `page_num` + `page_size`。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L77-L119)

### getPlayUrl 直接直通

由于 Alist 的详情接口已通过 `raw_url` 字段返回文件的直链地址，`getPlayUrl` 不需要任何解析，直接将传入的 `playUrl` 包装为 `CmsPlayUrl[]` 返回。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L152-L154)

### 辅助方法：文件大小格式化

`getSize` 方法将 Alist 返回的字节数转换为人类可读格式（`KB` / `MB` / `GB` / `TB`），作为 `last` 字段（在 CMS 适配器中通常显示更新备注）显示文件大小信息。`name` 字段通过 `replace(/[$#]/g, '_')` 替换特殊字符，避免与播放信息解析中的分隔符冲突。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L196-L207)

## T3 AppYsV2 适配器 —— 双模式影视 CMS

**T3AppYsV2Adapter** 对接 AppYsV2 系列影视 CMS，其独特之处在于通过 URL 模式自动探测两种 API 子协议，并通过运行时收集的 `parseApis` 实现按线路级别的播放解析。

### 双模式自动探测

构造函数根据 `ext` 配置是否包含 `.vod` 子串判断 API 模式：包含则为 **type 1**（vod 模式），否则为 **type 2**（nav 模式）。两种模式在 API 路径、响应数据路径、播放信息结构上完全不同：

| 维度 | Type 1（vod 模式） | Type 2（nav 模式） |
|------|-------------------|-------------------|
| 分类接口 | `GET /types` | `GET /nav` |
| 列表接口 | `GET ?tid=&page=&class=&area=` | `GET /video?tid=&pg=&class=&area=` |
| 详情接口 | `GET /detail?vod_id=` | `GET /video_detail?id=` |
| 搜索接口 | `GET ?wd=&page=` | `GET /search?text=&pg=` |
| 分类数据路径 | `resp.data.typelist` | `resp.list` |
| 列表数据路径 | `resp.data.list` | `resp.list` |
| 播放信息结构 | `vod_play_list[].player_info` | `vod_url_with_player[].code` |

Sources: [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L30-L55)

### 线路名称映射表

模块顶部的 `lienName` 字典将 30+ 种常见的播放源标识（如 `bfzym3u8` → `暴风`、`lzm3u8` → `量子`）映射为中文显示名。在 `getVideoDetail` 中，线路标识先查此映射表，查不到则直接使用原始标识。这确保了前端线路 Tab 显示友好的中文名而非技术标识符。

Sources: [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L5-L15)

### parseApis 动态收集与播放解析

AppYsV2 的详情响应中，每条线路可能携带独立的 `parse_api` 字段（解析接口地址）。`getVideoDetail` 在遍历剧集列表时，将 `parse_api` 以线路中文名为 key 收集到 `parseApis` 映射中。随后在 `getPlayUrl` 中，如果当前线路有对应的 `parseApi` 且 URL 不是直链，则将 `parseApi + playUrl` 拼接为解析后地址。这种设计使得**同一视频的不同线路可以使用不同的解析服务**。

Sources: [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L98-L148)

### 图片路径修复

`fixPic` 方法处理四种图片 URL 场景：完整 URL 直接返回；协议相对路径（`//xxx`）补全 `https:`；根相对路径（`/xxx`）拼接 API 的 origin；无前缀路径拼接 origin + `/`。`getHome` 工具函数通过 `new URL(url)` 提取 `protocol + host`，确保在 API 地址包含子路径时仍能正确拼接。

Sources: [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L175-L182)

## T4 Catvod 适配器 —— POST 风格的 JS 插件引擎

**T4CatvodAdapter** 对接 Catvod（海阔影视 JS 插件引擎后端），是 T4 系列中唯一使用 **POST 方法**的适配器。其 API 路径设计遵循 RESTful 风格：`/home`（首页/分类）、`/category`（列表筛选）、`/detail`（详情）、`/play`（播放解析）、`/search`（搜索），所有请求均通过 POST body 传递参数。

### getPlayUrl：js2p 代理 URL 特殊处理

Catvod 的播放解析接口 `/play` 返回的 URL 可能以 `js2p` 开头（标识这是一个 JS 插件代理 URL）。适配器通过正则 `/\/proxy\/[^/]+\/([^/]+)/` 提取代理 URL 中的真实地址部分。同时将响应中的 `header` 或 `headers` 字段（可能携带 Referer / User-Agent 等必要请求头）传递给播放器。

Sources: [t4-catvod.ts](src/adapters/t4-catvod.ts#L70-L83)

### 分类接口复用首页

Catvod 的 `/home` 接口同时返回分类列表和首页推荐数据。适配器仅使用其中的 `class` 字段提取分类，首页推荐数据被忽略。这与其他适配器分类/首页分离的设计不同。

Sources: [t4-catvod.ts](src/adapters/t4-catvod.ts#L17-L29)

### 列表筛选参数

`getVideoList` 通过 POST body 传递 `{ id: tid, page, filters }`，其中 `filters` 是一个对象而非序列化字符串。这与 T4DrpyJs0 将 filters 序列化为 JSON 字符串通过 URL 参数传递的方式形成对比。

Sources: [t4-catvod.ts](src/adapters/t4-catvod.ts#L31-L38)

## T4 DrpyJs0 适配器 —— GET 风格的 DrPy JS 引擎

**T4DrpyJs0Adapter** 对接 DrPy JS 插件引擎（drpyjs0 变体），使用 GET 方法 + URL 参数的交互模式。其 API 设计保留了与苹果 CMS 类似的 `ac` 参数约定，但额外引入了 `/web/302redirect` 端点处理播放地址。

### 查询参数设计

所有请求通过 URL 参数传递：`getCategories` 不带参数直接请求 API 根路径；`getVideoList` 使用 `ac=videolist&t=&pg=&f=JSON.stringify(filters)`；`getVideoDetail` 使用 `ac=detail&ids=`；搜索使用 `ac=detail&wd=&pg=`（注意搜索也使用 `ac=detail`，而非 `ac=videolist`）。其中 `f` 参数将 filters 对象序列化为 JSON 字符串传递，这与 Catvod 的 POST body 传递方式形成鲜明对比。

Sources: [t4-drpyjs0.ts](src/adapters/t4-drpyjs0.ts#L12-L76)

### 302 重定向解析

`getPlayUrl` 通过 `/web/302redirect?url=` 端点解析播放地址。该端点接收原始播放 URL 并返回包含真实流媒体地址的 JSON 响应。适配器从 `new URL(this.api).origin` 提取服务地址，确保 302 重定向请求始终发往同一服务器。

Sources: [t4-drpyjs0.ts](src/adapters/t4-drpyjs0.ts#L63-L67)

## T4 Drpys 适配器 —— 带 extend 透传的 DrPy 服务端

**T4DrpysAdapter** 对接 DrPy 服务端变体（drpys），与 DrpyJs0 的核心区别在于**每次请求都携带 `extend` 参数**，用于将站点扩展配置透传给后端 JS 插件，使后端能根据配置动态调整数据抓取行为。

### extend 全链路透传

`extend` 参数从工厂层的 `site.ext` JSON 序列化而来，在构造函数中存储为实例属性，随后在 `getCategories`、`getVideoList`、`getVideoDetail`、`getPlayUrl`、`search` 五个方法的请求中**全部传递**。这确保了后端 JS 插件在任何阶段都能访问完整的站点配置（可能包含 cookies、token、自定义规则等）。

Sources: [t4-drpys.ts](src/adapters/t4-drpys.ts#L5-L90)

### getPlayUrl：数组 URL 兼容

Drpys 的播放解析接口返回的 `url` 字段可能是**数组格式**（`[displayUrl, realUrl]`），适配器通过 `Array.isArray(resp?.url) && resp.url.length > 0 ? resp.url[1] : resp?.url` 提取第二个元素作为真实播放地址，回退到直接取 `url` 字段。同时提取 `header` / `headers` 作为自定义请求头传递给播放器，这一模式与 Catvod 一致。

Sources: [t4-drpys.ts](src/adapters/t4-drpys.ts#L71-L81)

### 分类请求携带 filter 参数

`getCategories` 的请求中额外携带 `filter: true` 参数，提示后端在分类数据中包含筛选器定义。虽然当前 `ICmsAdapter` 接口未定义筛选器返回类型（`CmsFilterItem` 已在 `types.ts` 中定义但未在接口方法签名中使用），这为未来的筛选功能预留了数据基础。

Sources: [t4-drpys.ts](src/adapters/t4-drpys.ts#L14-L26)

## T4 系列共享模式：$$$ 播放信息解析

Catvod、DrpyJs0、Drpys 三个适配器完全共享相同的 `parsePlayInfo` 实现。该逻辑解析 `vod_play_from` 和 `vod_play_url` 两个字符串字段，以 `$$$` 分隔多条线路、以 `#` 分隔各集，生成 `playFlags[]` 和 `playUrls[][]` 两个平行数组。

T1JsonAdapter 中存在完全相同的实现。这四处重复代码是当前架构的一个可改进点——可提取为共享的 `parseStandardPlayInfo` 工具函数，在四个适配器间复用。

Sources: [t4-catvod.ts](src/adapters/t4-catvod.ts#L120-L134), [t4-drpyjs0.ts](src/adapters/t4-drpyjs0.ts#L103-L117), [t4-drpys.ts](src/adapters/t4-drpys.ts#L117-L131)

## 工厂层的参数分发策略

适配器工厂 `createAdapter` 是七种适配器到 `Site` 配置的桥梁。其分发策略体现了各适配器的参数需求差异：

- **无参数适配器**：`T0XmlAdapter(url)` 和 `T4CatvodAdapter(url)` 仅接收 URL
- **选项对象适配器**：`T1JsonAdapter(url, { playUrl, categories })` 从 `site.ext` 提取两个命名参数
- **ext 序列化适配器**：`T3AlistAdapter(url, { ext })`、`T3AppYsV2Adapter(url, { ext })`、`T4DrpysAdapter(url, { ext })` 将整个 `site.ext` JSON 序列化为字符串传递
- **纯 URL 适配器**：`T4DrpyJs0Adapter(url)` 不需要任何扩展配置

`ext` 的序列化方式值得注意：工厂使用 `site.ext ? JSON.stringify(site.ext) : ''` 将对象转为字符串，在适配器内部再按需解析。这种「序列化-反序列化」桥接模式统一了 Pinia store 的对象存储与适配器的字符串参数需求。

Sources: [factory.ts](src/adapters/factory.ts#L11-L31), [site.ts](src/stores/site.ts#L4-L11)

## 数据清洗：cleanDesc 工具函数

六种 CMS 适配器（Alist 除外）在映射 `desc` 字段时均调用 `cleanDesc` 工具函数。该函数执行四步清洗：正则去除 HTML 标签；循环解码 HTML 实体（最多三轮，处理 `&amp;nbsp;` 这类多重编码）；替换 Unicode 不间断空格（U+00A0）；合并多余空白。循环解码机制尤其重要——某些 CMS 系统经过多次转义后可能产生 `&amp;amp;nbsp;` 这样的嵌套实体，三轮迭代足以覆盖绝大多数实际情况。

Sources: [index.ts](src/utils/index.ts#L1-L33)

## 适配器选型决策流程

当需要接入新的 CMS 数据源时，适配器类型的选择遵循以下决策路径：

```mermaid
flowchart TD
    A["用户添加数据源"] --> B{"响应格式？"}
    B -->|XML| C["t0 — T0XmlAdapter"]
    B -->|JSON| D{"API 风格？"}
    D -->|苹果 CMS v10 参数规范<br/>ac=class/videolist/detail| E["t1 — T1JsonAdapter"]
    D -->|Alist 文件服务| F["t3-alist — T3AlistAdapter"]
    D -->|AppYsV2 影视系统| G["t3-appys-v2 — T3AppYsV2Adapter"]
    D -->|Catvod JS 插件引擎<br/>POST + RESTful 路径| H["t4-catvod — T4CatvodAdapter"]
    D -->|DrPy JS 引擎<br/>GET + ac 参数| I["t4-drpyjs0 — T4DrpyJs0Adapter"]
    D -->|DrPy 服务端<br/>GET + extend 透传| J["t4-drpys — T4DrpysAdapter"]
```

Sources: [factory.ts](src/adapters/factory.ts#L11-L31)

## 延伸阅读

- 了解接口契约与统一数据模型的定义：[ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing)
- 了解工厂如何根据站点类型分发创建适配器实例：[适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi)
- 若需接入本文未覆盖的 CMS 系统，参考：[如何开发自定义适配器接入新的 CMS 数据源](9-ru-he-kai-fa-zi-ding-yi-gua-pei-qi-jie-ru-xin-de-cms-shu-ju-yuan)
- 了解 HTTP 层如何处理跨域代理：[uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian)
- 了解适配器如何在 composables 层被响应式封装：[useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng)