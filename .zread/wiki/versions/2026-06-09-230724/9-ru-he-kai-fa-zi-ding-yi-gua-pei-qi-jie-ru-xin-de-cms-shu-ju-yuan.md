本文面向高级开发者，以 **实操步骤** 的形式讲解如何在 zplayer 中开发一个全新的 CMS 适配器，使其能够对接一个本项目尚未支持的 CMS API 数据源。阅读前请确保已理解 [ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) 和 [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) 中的基础架构知识——本文不再重复解释接口定义与工厂分发的概念，而是聚焦于**从零构建一个新适配器并将其接入全链路**的完整过程。

Sources: [types.ts](src/adapters/types.ts#L1-L50), [factory.ts](src/adapters/factory.ts#L1-L32)

## 全局流程概览

开发一个自定义适配器涉及 **四个文件** 的修改与一个 **新建文件**，遵循以下顺序：

```mermaid
flowchart TD
    A["1. 分析目标 CMS API<br/>确定请求格式与响应结构"] --> B["2. 创建适配器类文件<br/>src/adapters/t5-myadapter.ts"]
    B --> C["3. 注册到工厂<br/>src/adapters/factory.ts"]
    C --> D["4. 扩展 Site 类型<br/>src/stores/site.ts"]
    D --> E["5. 更新 UI 选择器<br/>src/pages-sub/source-edit/index.vue"]
    E --> F["6. 验证全链路<br/>从数据源添加 → 分类加载 → 列表 → 详情 → 播放"]
    style A fill:#f0f4ff,stroke:#4a6cf7
    style B fill:#e8f5e9,stroke:#2e7d32
    style C fill:#fff3e0,stroke:#ef6c00
    style D fill:#fce4ec,stroke:#c62828
    style E fill:#f3e5f5,stroke:#6a1b9a
    style F fill:#e0f7fa,stroke:#00838f
```

这六步构成了从 API 分析到端到端验证的完整闭环。下文将逐一展开。

Sources: [factory.ts](src/adapters/factory.ts#L1-L32), [site.ts](src/stores/site.ts#L1-L12)

## 第一步：分析目标 CMS API

在编写任何代码之前，必须先明确目标 CMS 的 API 契约。你需要回答以下问题：

| 分析维度 | 需要确定的要素 | 示例参考 |
|---------|--------------|---------|
| **基础 URL** | API 入口地址格式，是否有固定路径前缀 | 苹果 CMS 为 `http://example.com/api.php/provide/v1/` |
| **分类接口** | 如何获取影片分类列表（电影/电视剧/综艺等） | `?ac=class` 或 `/types` 或 `/home` POST |
| **列表接口** | 如何按分类+分页获取影片列表 | `?ac=videolist&t=1&pg=1` 或 `/category` POST |
| **详情接口** | 如何获取单个影片的完整信息 | `?ac=detail&ids=123` 或 `/detail` POST |
| **搜索接口** | 如何按关键词搜索 | `?ac=detail&wd=关键字` 或 `/search?text=关键字` |
| **播放地址** | 播放 URL 是直链还是需要二次解析 | 直链 `.m3u8` / 需要 parse 接口转换 |
| **响应格式** | XML / JSON / 特殊结构 | XML 需引入 `fast-xml-parser`；JSON 直接处理 |
| **鉴权方式** | 是否需要 token / header / 参数签名 | 参考 T3 Alist 的登录流程 |

**实际操作建议**：用浏览器或 curl 直接请求目标 API，逐个确认上述接口的请求参数和响应结构。将响应样本保存为参考文档，后续实现时直接对照映射。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L1-L24), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L35-L55), [t4-catvod.ts](src/adapters/t4-catvod.ts#L10-L29)

## 第二步：创建适配器类文件

在 `src/adapters/` 目录下创建新文件，命名规则为 `t{类型编号}-{简短标识}.ts`。以下是一个完整的适配器模板，以 **假设一种新的 "T5-Demo" CMS** 为例：

```typescript
// src/adapters/t5-demo.ts
import { http } from '@/api/http'
import { cleanDesc } from '@/utils'
import type {
  CmsCategory,
  CmsPlayUrl,
  CmsVideoDetail,
  CmsVideoList,
  ICmsAdapter,
} from './types'

export class T5DemoAdapter implements ICmsAdapter {
  private api: string
  private ext: Record<string, any>

  constructor(url: string, options?: { ext?: string }) {
    this.api = url
    // ext 为站点扩展配置，从 Site.ext 序列化而来
    this.ext = options?.ext ? JSON.parse(options.ext) : {}
  }

  async getCategories(): Promise<CmsCategory[]> {
    const { data: resp } = await http({ url: `${this.api}/categories` })
    const rawList = Array.isArray(resp?.data) ? resp.data : []
    return rawList
      .map((item: any) => ({
        id: String(item.id ?? '').trim(),
        name: item.name?.toString().trim() ?? '',
      }))
      .filter((item: any, index: number, self: any[]) =>
        item.id
        && item.name
        && self.findIndex(o => o.id === item.id) === index
      )
  }

  async getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: `${this.api}/videos`,
      params: { tid, page, ...filters },
    })
    const rawList = Array.isArray(resp?.data?.list) ? resp.data.list : []
    const list = rawList
      .map((v: any) => ({
        id: String(v.id ?? ''),
        name: v.title ?? '',
        pic: v.cover ?? '',
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.description ?? ''),
        last: v.remarks ?? '',
      }))
      .filter((v: any) => v.id)

    return {
      page: Number(resp?.data?.page) || page,
      pageCount: Number(resp?.data?.pagecount) || 0,
      total: Number(resp?.data?.total) || 0,
      list,
    }
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    const { data: resp } = await http({ url: `${this.api}/video/${id}` })
    const v = resp?.data
    if (!v) throw new Error('Video not found')

    const playFlags = (v.play_sources || []).map((s: any) => s.name)
    const playUrls = (v.play_sources || []).map((s: any) =>
      (s.episodes || []).map((ep: any) => ep.url)
    )

    return {
      id: String(v.id ?? ''),
      name: v.title ?? '',
      pic: v.cover ?? '',
      type: v.category ?? '',
      year: String(v.year ?? ''),
      area: v.area ?? '',
      actor: v.actors ?? '',
      director: v.director ?? '',
      desc: cleanDesc(v.description ?? ''),
      last: v.remarks ?? '',
      playFlags,
      playUrls,
    }
  }

  async getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]> {
    // 如果已经是直链（常见流媒体格式），直接返回
    if (/\.(?:m3u8|mp4|mpd|flv|mkv)/.test(playUrl)) {
      return [{ url: playUrl }]
    }
    // 否则通过解析接口获取真实播放地址
    const { data: resp } = await http({
      url: `${this.api}/parse`,
      params: { flag: playFlag, url: playUrl },
    })
    return [{ url: resp?.url || playUrl, header: resp?.headers }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    const { data: resp } = await http({
      url: `${this.api}/search`,
      params: { keyword, page },
    })
    // 复用与 getVideoList 相同的解析逻辑
    const rawList = Array.isArray(resp?.data?.list) ? resp.data.list : []
    const list = rawList
      .map((v: any) => ({
        id: String(v.id ?? ''),
        name: v.title ?? '',
        pic: v.cover ?? '',
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: cleanDesc(v.description ?? ''),
        last: v.remarks ?? '',
      }))
      .filter((v: any) => v.id)

    return { page, pageCount: 0, total: rawList.length, list }
  }
}
```

上述模板展示了适配器开发中 **五个关键实现要点**：

**构造函数**：接收 `url`（站点 API 地址）和 `options.ext`（序列化的扩展配置对象）。CMS 如有额外参数（如 token、特殊路径），均通过 `ext` 传入。参考 [T3AppYsV2Adapter](src/adapters/t3-appys-v2.ts#L35-L39) 使用 `ext` 区分 `.vod` 类型的不同子 API 路径。

**getCategories / getVideoList / search**：这三个方法的核心工作是 **字段映射**——将 CMS 原始响应中的字段名转换为 zplayer 统一数据模型 `CmsVideo` 所需的 `id`、`name`、`pic` 等标准字段。务必使用 `String()` 包裹 id 值，`cleanDesc()` 清洗描述文本，并过滤掉空 id 的脏数据。

**getVideoDetail**：最复杂的方法，需要将 CMS 的播放信息解析为 `playFlags: string[]` 和 `playUrls: string[][]` 两个**平行数组**。`playFlags[i]` 对应 `playUrls[i]`，表示第 i 条线路的名称和剧集 URL 列表。这是所有页面消费播放数据的核心契约。

**getPlayUrl**：判断播放地址是否为直链（通过正则匹配常见流媒体扩展名），若不是则请求解析接口。返回值支持携带自定义 HTTP `header`，供需要鉴权的播放源使用。

Sources: [types.ts](src/adapters/types.ts#L37-L43), [t0-xml.ts](src/adapters/t0-xml.ts#L15-L24), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L35-L39), [t1-json.ts](src/adapters/t1-json.ts#L77-L101), [utils/index.ts](src/utils/index.ts#L8-L33)

### 关键工具函数速查

在适配器实现中，以下两个已封装的工具函数是高频使用的：

| 函数 | 用途 | 典型调用场景 |
|------|-----|------------|
| `http(options)` | 封装 `uni.request`，自动处理 H5 CORS 代理 | 所有 CMS API 请求 |
| `cleanDesc(raw)` | 清洗 HTML 标签、解码 HTML 实体、合并空白 | `desc` 字段映射 |

`http()` 函数的 `options` 参数支持 `url`、`method`、`params`（查询参数）、`data`（POST body）、`headers`、`timeout` 等字段。在 H5 环境下，它会自动为外部 URL 添加 `/__proxy/` 前缀以绕过浏览器 CORS 限制，无需适配器代码关心平台差异。

Sources: [http.ts](src/api/http.ts#L24-L54), [utils/index.ts](src/utils/index.ts#L8-L33)

### 播放信息解析的两种常见模式

项目中已有的七种适配器展示了两种主流的播放信息解析模式，根据目标 CMS 的响应格式选择：

**模式一：分隔符分割字符串**（适用于苹果 CMS 系、Catvod、Drpy 系列）

CMS 返回 `vod_play_from` 和 `vod_play_url` 两个字符串，使用 `$$$` 分隔多条线路，使用 `#` 分隔同一线路下的多集：

```typescript
// 参考 t1-json.ts / t4-catvod.ts / t4-drpys.ts / t4-drpyjs0.ts
private parsePlayInfo(playFrom: string, playUrl: string): { playFlags: string[], playUrls: string[][] } {
  const flags = (playFrom || '').split('$$$').filter(Boolean)
  const urls = (playUrl || '').split('$$$').filter(Boolean)

  const playFlags: string[] = []
  const playUrls: string[][] = []

  flags.forEach((flag, i) => {
    playFlags.push(flag.trim())
    const episodes = (urls[i] || '').split('#').filter(Boolean)
    playUrls.push(episodes)
  })

  return { playFlags, playUrls }
}
```

**模式二：结构化 JSON 数组**（适用于 AppYsV2 等）

CMS 返回结构化的播放列表数组，每个元素包含线路信息和剧集列表：

```typescript
// 参考 t3-appys-v2.ts
const episodeList: any[] = Array.isArray(episodes) ? episodes : []
const playMap: Record<string, string[]> = {}

episodeList.forEach((ep: any) => {
  const from = ep.player_info?.from || ep.code || ep.name
  if (!from) return
  if (!playMap[from]) playMap[from] = []
  playMap[from].push(ep.url)
})

const playFlags = Object.keys(playMap)
const playUrls = Object.values(playMap)
```

Sources: [t1-json.ts](src/adapters/t1-json.ts#L166-L180), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L98-L126), [t4-catvod.ts](src/adapters/t4-catvod.ts#L120-L134)

## 第三步：注册到适配器工厂

适配器类编写完成后，需要将其注册到工厂函数 `createAdapter` 中，使其可以通过站点类型字符串被实例化：

```typescript
// src/adapters/factory.ts — 新增 import 和 case 分支

import { T5DemoAdapter } from './t5-demo'  // ← 新增

export function createAdapter(site: Site): ICmsAdapter {
  const ext = site.ext ? JSON.stringify(site.ext) : ''
  switch (site.type) {
    case 't0':
      return new T0XmlAdapter(site.url)
    case 't1':
      return new T1JsonAdapter(site.url, { playUrl: site.ext?.playUrl || '', categories: site.ext?.categories })
    case 't3-alist':
      return new T3AlistAdapter(site.url, { ext })
    case 't3-appys-v2':
      return new T3AppYsV2Adapter(site.url, { ext })
    case 't4-catvod':
      return new T4CatvodAdapter(site.url)
    case 't4-drpyjs0':
      return new T4DrpyJs0Adapter(site.url)
    case 't4-drpys':
      return new T4DrpysAdapter(site.url, { ext })
    case 't5-demo':                           // ← 新增
      return new T5DemoAdapter(site.url, { ext })  // ← 新增
    default:
      throw new Error(`Unsupported adapter type: ${site.type}`)
  }
}
```

**注意构造参数的传递方式**：观察已有的七种适配器，构造函数接收的参数模式是 `new XxxAdapter(site.url, options?)`。`options` 中的 `ext` 字段始终传入 **序列化后的 JSON 字符串**（由 `JSON.stringify(site.ext)` 生成），而非原始对象。这是因为部分适配器（如 T3 Alist）需要将 ext 存储或传递给远程 API，字符串形式更通用。

Sources: [factory.ts](src/adapters/factory.ts#L1-L32)

## 第四步：扩展 Site 类型定义

`Site` 接口的 `type` 字段是一个字符串字面量联合类型，新增适配器必须在此处注册：

```typescript
// src/stores/site.ts — 修改 type 联合类型

export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod' | 't5-demo'  // ← 追加 't5-demo'
  enabled: boolean
  ext?: Record<string, any>
}
```

TypeScript 的字面量联合类型确保了类型安全——如果 factory 中遗漏了某个 case，或者 source-edit 页面引用了未注册的类型，编译器会在 `pnpm type-check` 阶段报错。

Sources: [site.ts](src/stores/site.ts#L4-L11)

## 第五步：更新数据源编辑页面

用户在"我的"页面通过数据源编辑表单添加新的 CMS 站点，该表单的类型选择器需要包含新适配器的选项：

```typescript
// src/pages-sub/source-edit/index.vue — 在 adapterTypes 数组中追加

const adapterTypes = [
  { label: 'T1 JSON', value: 't1' },
  { label: 'T0 XML', value: 't0' },
  { label: 'T4 Drpys', value: 't4-drpys' },
  { label: 'T4 DrpyJs0', value: 't4-drpyjs0' },
  { label: 'T4 Catvod', value: 't4-catvod' },
  { label: 'T3 Alist', value: 't3-alist' },
  { label: 'T3 AppYsV2', value: 't3-appys-v2' },
  { label: 'T5 Demo', value: 't5-demo' },   // ← 新增
]
```

如果你的新适配器与某个已有 CMS 格式兼容（比如可以复用桌面端配置文件的数字类型编号），还需要同步更新 `normalizeImport` 函数中的 `desktopTypeMap`，使 JSON 导入功能能正确映射数字类型到字符串类型。

Sources: [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L14-L22), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L79-L84)

## 第六步：端到端验证

适配器接入完成后，需要按以下路径验证全链路数据流通：

```mermaid
flowchart LR
    A["添加数据源<br/>source-edit 页面"] --> B["切换到新站点<br/>TabBar 首页"]
    B --> C["分类加载<br/>getCategories()"]
    C --> D["影片列表<br/>getVideoList()"]
    D --> E["影片详情<br/>getVideoDetail()"]
    E --> F["播放地址解析<br/>getPlayUrl()"]
    F --> G["视频播放<br/>播放器页面"]
    D --> H["搜索<br/>search()"]
```

**验证清单**：

| 步骤 | 验证要点 | 常见问题排查 |
|-----|---------|------------|
| 添加数据源 | 表单能选择新类型，保存后 site store 中 type 字段正确 | 检查 `adapterTypes` 是否包含新值 |
| 分类加载 | 首页 Tab 栏正确显示分类名称 | 检查 `getCategories()` 返回的 `CmsCategory[]` 是否 id/name 均非空 |
| 影片列表 | 列表页显示封面图和标题，分页正常 | 检查 `pic` URL 是否完整（含协议前缀）；参考 `T3AppYsV2Adapter.fixPic()` 处理相对路径 |
| 影片详情 | 线路切换正常，剧集列表显示完整 | 检查 `playFlags` 与 `playUrls` 长度是否一致 |
| 播放地址 | 点击集数后能正常播放 | 检查 `getPlayUrl()` 返回的 URL 是否为可访问的流媒体地址 |
| 搜索 | 搜索页能返回结果并正常跳转详情 | 检查搜索接口的参数格式是否与 CMS 要求一致 |

**调试技巧**：由于适配器的所有 HTTP 请求都通过 `http()` 函数发出，可以在浏览器开发者工具的 Network 面板中过滤 `/__proxy/` 前缀的请求来追踪实际的 CMS API 调用。如果响应格式与预期不符，优先检查字段映射逻辑。

Sources: [useFilm.ts](src/composables/useFilm.ts#L1-L38), [useSource.ts](src/composables/useSource.ts#L1-L36), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L175-L181)

## 高级场景处理

### 需要初始化的适配器（延迟初始化模式）

部分 CMS 系统（如 Alist）在首次请求前需要完成初始化（获取服务端配置、登录认证等）。项目中的 `T3AlistAdapter` 展示了这种模式：构造函数仅存储配置，通过 `init()` 方法在首次使用时异步初始化，并通过 `initialized` 标志位防止重复初始化。

如果你的适配器有类似需求，建议在 `getCategories()` 的首次调用中触发初始化，或者将初始化逻辑放在构造函数中（但要注意构造函数中不能使用 `async/await`，需要使用 Promise 链或延迟到首次方法调用时处理）。

Sources: [t3-alist.ts](src/adapters/t3-alist.ts#L4-L71)

### XML 响应格式

如果目标 CMS 返回的是 XML 而非 JSON，需要在适配器中引入 `fast-xml-parser` 并配置解析选项。参考 `T0XmlAdapter` 的做法：

```typescript
import { XMLParser } from 'fast-xml-parser'

const xmlOptions = {
  trimValues: true,
  textNodeName: '$text',
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: true,
}
const parser = new XMLParser(xmlOptions)

// 在方法中使用
const xml2json = parser.parse(xmlResp)
const resp = xml2json?.rss
```

**关键配置说明**：`textNodeName: '$text'` 将 XML 文本节点的键名统一为 `$text`，`ignoreAttributes: false` + `attributeNamePrefix: ''` 使 XML 属性被解析为与子节点同级的普通属性（无前缀），这显著简化了后续的数据提取逻辑。

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L1-L13), [t0-xml.ts](src/adapters/t0-xml.ts#L36-L37)

### 图片 URL 修复

部分 CMS 返回的封面图 URL 可能缺少协议前缀或使用相对路径。`T3AppYsV2Adapter.fixPic()` 展示了完整的修复逻辑：

```typescript
private fixPic(pic: string): string {
  if (!pic) return ''
  if (pic.startsWith('http')) return pic
  if (pic.startsWith('//')) return `https:${pic}`
  if (pic.startsWith('/')) return getHome(this.api) + pic
  return `${getHome(this.api)}/${pic}`
}
```

如果你的 CMS 也有类似问题，建议在 `getVideoList`、`getVideoDetail` 和 `search` 中统一调用此修复方法。

Sources: [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L175-L181)

### 播放地址需要二次解析

当 CMS 返回的播放地址不是直接的流媒体 URL（例如是分享页链接或加密的标识符），`getPlayUrl()` 需要实现二次解析逻辑。项目中有三种处理模式：

| 模式 | 实现 | 代表适配器 |
|------|-----|----------|
| **直链判断 + 前缀拼接** | 正则判断是否为直链，否则拼接 playUrl 前缀 | T0 XML, T1 JSON |
| **JSON 解析接口** | `playUrl` 前缀以 `json:` 开头时，请求解析接口获取 `.url` | T0 XML, T1 JSON |
| **服务端解析 API** | 请求 CMS 的 `/play` 或 `/parse` 端点获取真实 URL | T4 Catvod, T4 Drpys |
| **HTML 页面提取** | 请求分享页 HTML，用正则提取 `<script>` 中的流媒体 URL | T1 JSON (resolveShareUrl) |

Sources: [t1-json.ts](src/adapters/t1-json.ts#L77-L124), [t4-catvod.ts](src/adapters/t4-catvod.ts#L70-L83), [t4-drpys.ts](src/adapters/t4-drpys.ts#L71-L81)

## 避坑清单

基于项目中已有适配器的实现经验，以下是开发新适配器时最常见的陷阱：

| 陷阱 | 后果 | 正确做法 |
|------|-----|---------|
| **id 未转为字符串** | 页面路由传参失败，详情页拿不到数据 | 始终 `String(v.xxx_id ?? '')` |
| **desc 未调用 cleanDesc** | 页面渲染出 HTML 标签或乱码实体 | 所有 desc 字段使用 `cleanDesc()` |
| **playFlags 与 playUrls 长度不一致** | 线路切换崩溃或剧集列表越界 | 确保 `playFlags[i]` 严格对应 `playUrls[i]` |
| **未过滤空 id 的影片** | 列表出现空白卡片 | `.filter((v: any) => v.id)` |
| **未去重分类** | 首页 Tab 出现重复分类 | `self.findIndex(o => o.id === item.id) === index` |
| **直接使用 playUrl 而未检查直链** | 非流媒体 URL 被传给播放器导致黑屏 | `getPlayUrl` 中先做正则判断 |
| **构造函数未处理 ext 为空的情况** | `JSON.parse(undefined)` 抛出异常 | `options?.ext ? JSON.parse(options.ext) : {}` |

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L41-L50), [t1-json.ts](src/adapters/t1-json.ts#L28-L37), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L69-L82)

## 完整接入文件变更总结

完成一个新适配器的全量文件变更如下：

| 文件 | 变更类型 | 变更内容 |
|------|---------|---------|
| `src/adapters/t5-demo.ts` | **新建** | 实现 `ICmsAdapter` 接口的适配器类 |
| `src/adapters/factory.ts` | 修改 | 新增 import + switch case 分支 |
| `src/stores/site.ts` | 修改 | `Site.type` 联合类型追加新值 |
| `src/pages-sub/source-edit/index.vue` | 修改 | `adapterTypes` 数组追加新选项 |

这四个文件的变更即可完成从适配器实现到用户可感知的完整接入。无需修改 composables 层（`useSource` / `useFilm`）或任何页面组件——它们通过 `ICmsAdapter` 接口多态调用，天然支持新增的适配器类型。

Sources: [factory.ts](src/adapters/factory.ts#L1-L32), [site.ts](src/stores/site.ts#L4-L11), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L14-L22), [useSource.ts](src/composables/useSource.ts#L1-L36)

## 延伸阅读

- [ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) — 理解五个接口方法的精确类型定义与数据模型字段含义
- [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) — 工厂函数的设计思路与 Site 对象的映射关系
- [七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys) — 深入研究每种现有适配器的具体实现策略
- [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng) — 了解适配器如何被 Composables 层消费
- [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian) — 理解 `http()` 函数的跨平台代理机制