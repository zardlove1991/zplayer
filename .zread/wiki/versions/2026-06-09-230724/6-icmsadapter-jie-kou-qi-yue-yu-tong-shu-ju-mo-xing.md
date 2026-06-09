zplayer 的核心架构难点在于：它需要同时对接七种不同协议格式的 CMS 采集站（XML、JSON、Alist、CatVod、Drpys 等），而页面层的渲染逻辑必须对底层数据源的异构性完全无感知。**ICmsAdapter** 正是解决这一矛盾的关键抽象——它定义了一份精确的接口契约，配合六个统一数据模型，让每个适配器实现只需要关心"如何把原始数据映射到标准模型"，从而将数据获取与 UI 渲染彻底解耦。本文将逐一剖析该接口的五个方法签名、六个数据模型的结构语义、以及 `CmsVideo` → `CmsVideoDetail` 的继承扩展关系，帮助你理解整个适配器系统的类型骨架。
Sources: [types.ts](src/adapters/types.ts#L1-L50)

## ICmsAdapter 接口签名全览

`ICmsAdapter` 是一个纯 TypeScript `interface`，不包含任何实现代码，它的职责是**声明适配器必须提供的五个异步方法**。任何新增的 CMS 数据源适配器都必须实现这个接口，才能被工厂函数正确创建并被上层 Composable 正常调用。

```typescript
export interface ICmsAdapter {
  getCategories(): Promise<CmsCategory[]>
  getVideoList(tid: string, page: number, filters?: Record<string, any>): Promise<CmsVideoList>
  getVideoDetail(id: string): Promise<CmsVideoDetail>
  getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]>
  search(keyword: string, page: number): Promise<CmsVideoList>
}
```

这五个方法覆盖了影视资源浏览的完整生命周期：**发现分类 → 翻页浏览 → 查看详情 → 获取播放地址 → 搜索检索**。它们的方法参数和返回类型构成了适配器与页面层之间的全部通信协议——页面层永远不会直接调用任何适配器的私有方法或访问其内部状态。

Sources: [types.ts](src/adapters/types.ts#L37-L43)

### 五个方法的语义职责

下表详细说明了每个方法的入参、返回类型及其在业务流程中的角色：

| 方法 | 参数 | 返回类型 | 业务语义 |
|------|------|----------|----------|
| **`getCategories`** | 无 | `CmsCategory[]` | 获取数据源下的影视分类列表（电影、电视剧、综艺等），用于首页 Tab 栏渲染 |
| **`getVideoList`** | `tid` 分类 ID, `page` 页码, `filters?` 筛选条件 | `CmsVideoList` | 按分类翻页获取影视列表，支持地区/年份/排序等筛选 |
| **`getVideoDetail`** | `id` 影视 ID | `CmsVideoDetail` | 获取单个影视的完整详情，包括多线路播放信息 |
| **`getPlayUrl`** | `playFlag` 线路标识, `playUrl` 原始播放串 | `CmsPlayUrl[]` | 将原始播放串解析为可直接播放的流媒体 URL |
| **`search`** | `keyword` 关键词, `page` 页码 | `CmsVideoList` | 按关键词搜索影视，返回结构与列表页一致 |

值得注意的是 `getVideoList` 和 `search` 返回的是同一个 `CmsVideoList` 类型——这意味着搜索结果和分类列表在 UI 层可以复用完全相同的渲染组件（如 `FilmGrid`），无需任何特殊处理。这是一个关键的架构决策，它使得"搜索页"和"首页列表页"可以用统一的分页逻辑和卡片组件来构建。

Sources: [types.ts](src/adapters/types.ts#L37-L43), [useFilm.ts](src/composables/useFilm.ts#L1-L38)

## 六个统一数据模型

ICmsAdapter 的五个方法签名中涉及六个数据类型，它们构成了适配器系统的**统一数据模型层**。无论底层数据源返回的是 XML 还是 JSON，是苹果 CMS 格式还是 CatVod 格式，最终都必须被映射到这六个标准类型上。

### CmsCategory — 分类模型

```typescript
export interface CmsCategory {
  id: string
  name: string
}
```

这是最精简的数据模型，仅包含 `id`（分类标识）和 `name`（分类名称）。在首页中，每个 `CmsCategory` 对应一个可切换的 Tab 标签。`id` 在后续调用 `getVideoList` 时作为 `tid` 参数传入，用于标识当前浏览的分类。

Sources: [types.ts](src/adapters/types.ts#L1-L4)

### CmsVideo — 影视条目基础模型

```typescript
export interface CmsVideo {
  id: string
  name: string
  pic?: string
  type?: string
  year?: string
  area?: string
  actor?: string
  director?: string
  desc?: string
  last?: string
  note?: string
}
```

`CmsVideo` 是列表页中每个影视卡片的完整数据载体。其中 `id` 和 `name` 为必填字段，其余均为可选。各字段的业务含义如下：

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | ✅ | 影视唯一标识，用于跳转详情页和调用 `getVideoDetail` |
| `name` | ✅ | 影视名称，显示在卡片底部 |
| `pic` | ❌ | 封面图片 URL，为空时卡片显示占位图 |
| `type` | ❌ | 类型标签（电影/电视剧等），列表页通常为空字符串 |
| `year` | ❌ | 上映年份 |
| `area` | ❌ | 地区 |
| `actor` | ❌ | 演员 |
| `director` | ❌ | 导演 |
| `desc` | ❌ | 简介，经过 `cleanDesc()` 清洗后的纯文本 |
| `last` | ❌ | 更新备注（如"更新至第12集"），显示在卡片右上角 |
| `note` | ❌ | 附加备注 |

在列表查询场景（`getVideoList` 和 `search`）中，适配器通常只填充 `id`、`name`、`pic`、`desc`、`last` 这五个字段，而将 `type`、`year`、`area`、`actor`、`director` 置为空字符串——这些详细信息留给 `getVideoDetail` 调用时才完整填充。这是一种**按需加载**的策略，避免在列表接口中请求和传输大量冗余数据。

Sources: [types.ts](src/adapters/types.ts#L6-L18)

### CmsVideoList — 分页列表模型

```typescript
export interface CmsVideoList {
  page: number
  pageCount: number
  total: number
  list: CmsVideo[]
}
```

`CmsVideoList` 封装了分页元数据与影视条目数组。`page` 表示当前页码，`pageCount` 表示总页数，`total` 表示记录总数，`list` 是当前页的影视条目数组。这个模型直接对接了首页和搜索页的分页组件——分页组件通过 `page` 和 `pageCount` 判断是否还有下一页，而 `list` 则驱动 `FilmGrid` 的卡片渲染。

Sources: [types.ts](src/adapters/types.ts#L20-L25)

### CmsVideoDetail — 影视详情模型

```typescript
export interface CmsVideoDetail extends CmsVideo {
  playFlags: string[]
  playUrls: string[][]
}
```

`CmsVideoDetail` 是整个数据模型体系中最核心的类型。它通过 `extends CmsVideo` 继承了基础影视信息的全部字段，然后新增了两个关键属性：

- **`playFlags: string[]`** — 播放线路名称数组，例如 `['暴风', '量子', '非凡']`
- **`playUrls: string[][]`** — 与 `playFlags` 平行对应的播放地址二维数组

这两个数组之间是**索引对齐**的关系：`playFlags[i]` 对应 `playUrls[i]`，即第 `i` 条线路的名称是 `playFlags[i]`，该线路下所有集数的播放地址则存放在 `playUrls[i]` 中。这种平行数组的设计简化了类型定义，同时在 UI 层可以方便地用嵌套 `v-for` 来渲染：外层遍历线路 Tab，内层遍历集数按钮。

```
playFlags: ['暴风',     '量子',     '非凡'    ]
playUrls:  [['第1集$url','第2集$url'], ['第1集$url'], ['第1集$url','第2集$url','第3集$url']]
              ↑ 索引 0        ↑ 索引 1         ↑ 索引 2
```

Sources: [types.ts](src/adapters/types.ts#L27-L30)

### CmsPlayUrl — 播放地址模型

```typescript
export interface CmsPlayUrl {
  url: string
  header?: Record<string, string>
}
```

`CmsPlayUrl` 是 `getPlayUrl` 方法的返回元素类型。`url` 为可直接播放的流媒体地址（m3u8/mp4 等），`header` 为可选的请求头字典——某些 CMS 数据源的播放地址需要携带特定的 Referer 或 User-Agent 才能访问，适配器会在此字段中传入这些必要的请求头。

Sources: [types.ts](src/adapters/types.ts#L32-L35)

### CmsFilterItem — 筛选项模型

```typescript
export interface CmsFilterItem {
  key: string
  name: string
  values: { n: string, v: string }[]
}
```

`CmsFilterItem` 定义了分类筛选器的数据结构，目前已在类型文件中声明但尚未在 `ICmsAdapter` 接口方法中直接使用。它预留了未来实现高级筛选功能（按地区、年份、语言等维度过滤）的能力。`key` 为筛选项标识（如 `"area"`），`name` 为显示名称（如 `"地区"`），`values` 是可选值列表，每个值包含 `n`（显示名）和 `v`（实际值）。

Sources: [types.ts](src/adapters/types.ts#L45-L49)

## 数据模型关系图

下面的 Mermaid 类图展示了六个数据模型之间的继承与组合关系。阅读此图前需要了解：实线箭头表示继承（extends），菱形箭头表示组合（一个类型包含另一个类型的实例），虚线箭头表示方法返回类型的依赖关系。

```mermaid
classDiagram
    class CmsCategory {
        +string id
        +string name
    }

    class CmsVideo {
        +string id
        +string name
        +string pic
        +string type
        +string year
        +string area
        +string actor
        +string director
        +string desc
        +string last
        +string note
    }

    class CmsVideoList {
        +number page
        +number pageCount
        +number total
        +CmsVideo[] list
    }

    class CmsVideoDetail {
        +string[] playFlags
        +string[][] playUrls
    }

    class CmsPlayUrl {
        +string url
        +Record~string,string~ header
    }

    class CmsFilterItem {
        +string key
        +string name
        +{n:string, v:string}[] values
    }

    CmsVideoDetail --|> CmsVideo : extends
    CmsVideoList *-- CmsVideo : list
```

从图中可以清晰看出：**`CmsVideo` 是整个模型体系的中心节点**。它既是 `CmsVideoList` 中列表条目的类型，又通过 `CmsVideoDetail extends CmsVideo` 的继承关系，将基础信息扩展为包含播放线路的完整详情。这种设计确保了列表页和详情页可以共享同一套属性定义，避免了字段名和数据结构的不一致。

Sources: [types.ts](src/adapters/types.ts#L1-L50)

## ICmsAdapter 在调用链中的位置

`ICmsAdapter` 并非孤立存在，它嵌入在一条从 Store → Factory → Adapter → Composable → Page 的完整调用链中。下面的序列图展示了页面发起一次"获取影视列表"请求时的完整调用路径：

```mermaid
sequenceDiagram
    participant Page as 页面组件
    participant Composable as useFilm
    participant Store as useSiteStore
    participant Factory as createAdapter()
    participant Adapter as ICmsAdapter实现

    Page->>Composable: getVideoList(tid, page)
    Composable->>Store: 读取 currentSite
    Store-->>Composable: Site 对象
    Composable->>Factory: createAdapter(site)
    Factory-->>Composable: 具体适配器实例
    Composable->>Adapter: getVideoList(tid, page)
    Adapter->>Adapter: HTTP请求 + 数据映射
    Adapter-->>Composable: CmsVideoList
    Composable-->>Page: CmsVideoList
```

关键点在于：**页面组件从未直接接触适配器的创建逻辑**。`useFilm` composable 通过 `useSource()` 获取 `currentAdapter`（一个 computed 属性），当用户切换数据源时，Store 中的 `currentSite` 变化会自动触发 `currentAdapter` 的重新计算，页面层无需关心适配器实例的创建和销毁。这意味着 `ICmsAdapter` 的接口契约不仅统一了数据格式，还通过响应式机制实现了数据源的无缝切换。

Sources: [useFilm.ts](src/composables/useFilm.ts#L1-L38), [useSource.ts](src/composables/useSource.ts#L1-L36)

## 适配器实现的数据映射模式

虽然具体的适配器实现将在 [七种 CMS 适配器实现详解（T0 XML / T1 JSON / T3 Alist & AppYsV2 / T4 Catvod & DrpyJs0 & Drpys）](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys) 中详细讨论，但从接口契约的角度，值得在此提前指出所有适配器共享的三个核心映射模式：

**模式一：原始字段名归一化**。不同 CMS 数据源使用不同的字段命名（如 XML 格式中是 `vod_id` / `id`，JSON 格式中是 `vod_id`），适配器在映射时通过 `v.vod_id ?? v.id ?? ''` 这类兼容性表达式统一归一到 `CmsVideo.id`。这保证了下游代码不需要关心原始字段名的差异。

**模式二：`playFlags` / `playUrls` 的平行数组构造**。CMS 数据源通常用 `$$$` 分隔多条线路、用 `#` 分隔同一线路内的集数。所有适配器都将这种扁平字符串拆解为平行数组结构。例如 `T1JsonAdapter` 的 `parsePlayInfo` 方法就是这一模式的典型实现。

**模式三：`cleanDesc()` 文本清洗**。几乎所有适配器在填充 `desc` 字段时都会调用 `cleanDesc()` 工具函数，该函数执行 HTML 标签剥离、HTML 实体解码（支持多重编码）、Unicode 空格替换和空白合并等四步清洗操作。这确保了无论原始描述文本包含多少 HTML 标记或编码嵌套，最终呈现给用户的都是干净的纯文本。

Sources: [t1-json.ts](src/adapters/t1-json.ts#L166-L180), [t0-xml.ts](src/adapters/t0-xml.ts#L131-L152), [index.ts](src/utils/index.ts#L1-L33)

## 接口契约的设计约束与扩展边界

`ICmsAdapter` 接口在设计上遵循了**最小接口原则**——五个方法恰好覆盖了影视浏览的完整用例，既不多也不少。这种约束带来了两个重要的架构特性：

**第一，强制一致性**。由于 `useFilm` composable 对五个方法都进行了 null-safe 包装（适配器不存在时返回空数组或 null），页面层可以安全地对所有适配器使用相同的调用模式，无需针对特定适配器类型编写条件分支。

**第二，可扩展性边界清晰**。当需要接入新的 CMS 数据源时，开发者只需要关注一件事：**如何将原始数据映射到六个标准数据模型**。适配器内部可以使用任何 HTTP 请求方式、任何数据解析策略、任何缓存机制——这些实现细节完全被 `ICmsAdapter` 的接口边界所封装。这也是 [如何开发自定义适配器接入新的 CMS 数据源](9-ru-he-kai-fa-zi-ding-yi-gua-pei-qi-jie-ru-xin-de-cms-shu-ju-yuan) 一文所讲述的核心方法论。

但需要注意一个边界情况：**`Site.ext` 字段是适配器间唯一的差异化配置通道**。从工厂函数可以看到，`ext` 被序列化为 JSON 字符串传入部分适配器的构造函数，不同适配器对 `ext` 的结构有不同预期。这意味着虽然接口方法是统一的，但数据源的配置格式仍然因类型而异。`Site.type` 字段（联合类型 `'t0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod'`）正是用于标识这种差异的类型判别式。

Sources: [factory.ts](src/adapters/factory.ts#L11-L31), [site.ts](src/stores/site.ts#L4-L11), [useFilm.ts](src/composables/useFilm.ts#L1-L38)

## 延伸阅读

- [适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi) — 了解 `createAdapter()` 如何根据 `Site.type` 创建正确的适配器实例
- [七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys) — 深入每种适配器如何将异构数据映射到本文所述的统一模型
- [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng) — 了解页面层如何通过 Composable 调用 `ICmsAdapter` 的五个方法
- [站点管理 Store](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) — 了解 `Site` 数据结构如何与适配器类型关联