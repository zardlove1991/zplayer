在 zplayer 的分层架构中，**Composables 层** 承担着连接底层 Store（状态管理）与上层页面（视图逻辑）的桥梁角色。`useSource` 和 `useFilm` 正是这一层的核心成员——它们将 [站点管理 Store](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) 的响应式数据与[适配器工厂](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi)的创建逻辑进行封装，为页面组件提供一套声明式、零配置的 CMS 数据访问接口。本文将深入剖析这两个 composable 的设计意图、内部机制，以及它们在当前架构中的定位。

Sources: [useSource.ts](src/composables/useSource.ts#L1-L37), [useFilm.ts](src/composables/useFilm.ts#L1-L39)

## 架构定位：三层分离中的中间层

在理解 `useSource` 和 `useFilm` 之前，需要先认清它们在整个数据流中的位置。zplayer 的数据获取链路遵循 **Store → Composable → Page** 的三层分离原则：

```mermaid
graph TB
    subgraph Store层
        SS["useSiteStore<br/>站点状态持久化"]
    end
    subgraph Composables层
        US["useSource()<br/>适配器响应式桥接"]
        UF["useFilm()<br/>ICmsAdapter 方法代理"]
    end
    subgraph 适配器层
        AF["createAdapter()<br/>工厂分发"]
        AD["ICmsAdapter 实例<br/>七种 CMS 适配器"]
    end
    subgraph 页面层
        P1["首页 index.vue"]
        P2["详情页 detail.vue"]
        P3["搜索页 search.vue"]
        P4["播放器 player.vue"]
    end

    SS -->|"currentSite<br/>enabledSites"| US
    US -->|"currentAdapter<br/>computed"| UF
    US -->|"getAdapter(siteId)"| P2
    UF -->|"getCategories()<br/>getVideoList()<br/>search()..."| P1
    SS -.->|"直接导入<br/>(当前模式)"| AF
    AF --> AD
    AD -->|"ICmsAdapter 接口"| UF

    style US fill:#4a9eff,color:#fff
    style UF fill:#4a9eff,color:#fff
    style AF fill:#6c5ce7,color:#fff
    style AD fill:#6c5ce7,color:#fff
```

这种分层设计的核心价值在于**关注点分离**：Store 只管状态的存取与持久化，Composable 只管适配器的创建与接口代理，页面只管 UI 交互与数据展示。当底层适配器接口发生变化时，只需修改 Composable 层，无需逐个页面调整。

Sources: [site.ts](src/stores/site.ts#L1-L78), [factory.ts](src/adapters/factory.ts#L1-L32), [types.ts](src/adapters/types.ts#L1-L50)

## useSource：适配器与 Store 的响应式桥梁

`useSource` 是两个 composable 中更基础的那个。它的职责可以概括为一句话：**将 Store 中的站点配置数据自动映射为可用的适配器实例**。

### 源码解析

```typescript
// src/composables/useSource.ts
export function useSource() {
  const siteStore = useSiteStore()

  // 核心：currentSite 变化时自动重建适配器
  const currentAdapter = computed<ICmsAdapter | null>(() => {
    if (!siteStore.currentSite) return null
    try {
      return createAdapter(siteStore.currentSite)
    } catch {
      return null
    }
  })

  // 跨站点访问：通过 siteId 获取任意站点的适配器
  function getAdapter(siteId?: string): ICmsAdapter | null {
    const site = siteId
      ? siteStore.sites.find(s => s.id === siteId)
      : siteStore.currentSite
    if (!site) return null
    try {
      return createAdapter(site)
    } catch {
      return null
    }
  }

  return {
    currentAdapter,
    getAdapter,
    currentSite: computed(() => siteStore.currentSite),
    sites: computed(() => siteStore.enabledSites),
  }
}
```

Sources: [useSource.ts](src/composables/useSource.ts#L1-L37)

### 关键设计决策

**`currentAdapter` 作为 computed 属性** 是这个 composable 最精妙的设计。当用户在「我的」页面切换数据源时，`useSiteStore` 的 `currentSiteId` 发生变化 → `currentSite` 计算属性重新求值 → `currentAdapter` 跟随重建 → 所有依赖 `currentAdapter` 的下游操作自动刷新。这一响应式链条确保了**站点切换的零延迟传播**，无需手动订阅事件或调用刷新方法。

**try-catch 防御性包裹** 则处理了一个现实场景：用户可能配置了错误的站点类型或无效的 URL，`createAdapter` 的 `default` 分支会抛出 `Unsupported adapter type` 异常。捕获异常并返回 `null` 使得页面代码只需一个 `if (!currentAdapter.value)` 的守卫判断即可优雅降级，而非让整个页面崩溃。

**`getAdapter(siteId?)` 方法** 解决了跨站点访问的需求。在 [收藏页面](src/pages/favorites/index.vue#L84-L89) 中，用户点击的收藏项可能属于一个非当前激活的数据源——此时需要临时构造该站点的适配器来获取详情数据，而不会影响全局的 `currentSite` 状态。

Sources: [useSource.ts](src/composables/useSource.ts#L9-L28), [factory.ts](src/adapters/factory.ts#L28-L29), [favorites/index.vue](src/pages/favorites/index.vue#L84-L89)

### 导出接口总览

| 导出项 | 类型 | 用途 |
|--------|------|------|
| `currentAdapter` | `ComputedRef<ICmsAdapter \| null>` | 当前激活站点的适配器实例，自动随站点切换重建 |
| `getAdapter(siteId?)` | `(siteId?: string) => ICmsAdapter \| null` | 按站点 ID 获取指定适配器，省略时等同于 currentAdapter |
| `currentSite` | `ComputedRef<Site \| undefined>` | 当前站点的完整配置信息（含 url、type、ext） |
| `sites` | `ComputedRef<Site[]>` | 所有已启用的站点列表 |

Sources: [useSource.ts](src/composables/useSource.ts#L30-L36)

## useFilm：ICmsAdapter 接口的零配置代理

如果说 `useSource` 是"提供工具"，那么 `useFilm` 就是"替你干活"。它将 `ICmsAdapter` 的五个异步方法逐一包装为**自带空值守卫**的便捷函数，使页面代码免于重复编写 `if (!adapter) return` 的模板逻辑。

### 源码解析

```typescript
// src/composables/useFilm.ts
export function useFilm() {
  const { currentAdapter } = useSource()

  async function getCategories() {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getCategories()
  }

  async function getVideoList(tid: string, page: number, filters?: Record<string, any>) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoList(tid, page, filters)
  }

  async function getVideoDetail(id: string) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.getVideoDetail(id)
  }

  async function search(keyword: string, page: number) {
    if (!currentAdapter.value) return null
    return currentAdapter.value.search(keyword, page)
  }

  async function getPlayUrl(playFlag: string, playUrl: string) {
    if (!currentAdapter.value) return []
    return currentAdapter.value.getPlayUrl(playFlag, playUrl)
  }

  return { getCategories, getVideoList, getVideoDetail, search, getPlayUrl }
}
```

Sources: [useFilm.ts](src/composables/useFilm.ts#L1-L39)

### 方法与返回值的映射关系

`useFilm` 中的每个方法与 [ICmsAdapter 接口契约](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) 一一对应，但在**空值降级策略**上做了差异化处理：

| useFilm 方法 | ICmsAdapter 原方法 | 空值降级返回 | 语义含义 |
|---|---|---|---|
| `getCategories()` | `getCategories()` | `[]` 空数组 | 无适配器 = 无分类，页面显示空 Tab |
| `getVideoList(tid, page, filters?)` | `getVideoList(...)` | `null` | 无适配器 = 无法获取列表，触发加载失败 |
| `getVideoDetail(id)` | `getVideoDetail(id)` | `null` | 无适配器 = 无法加载详情，显示错误提示 |
| `search(keyword, page)` | `search(...)` | `null` | 无适配器 = 无法搜索，页面空状态 |
| `getPlayUrl(playFlag, playUrl)` | `getPlayUrl(...)` | `[]` 空数组 | 无适配器 = 无播放地址，无法播放 |

这种差异化降级并非随意选择——`getCategories()` 和 `getPlayUrl()` 返回数组类型时以空数组作为"安全默认值"，使得调用方可以直接 `for...of` 遍历而不必额外判空；而 `getVideoList()` 和 `getVideoDetail()` 返回对象类型，`null` 是最明确的"数据不可用"信号。

Sources: [useFilm.ts](src/composables/useFilm.ts#L6-L29), [types.ts](src/adapters/types.ts#L37-L43)

## 当前状态：已设计但尚未被页面消费的抽象层

这是一个需要诚实面对的架构现状：**截至当前代码版本，没有任何页面组件直接导入和使用 `useSource` 或 `useFilm`**。所有涉及 CMS 数据访问的页面（首页、详情页、搜索页、播放器页）均采用了"直接导入工厂 + 直接导入 Store"的模式：

```typescript
// 页面中的实际用法（以首页为例）
import { createAdapter } from '@/adapters/factory'
import { useSiteStore } from '@/stores/site'

// 在方法中手动创建适配器
const adapter = createAdapter(siteStore.currentSite)
const cats = await adapter.getCategories()
```

Sources: [index.vue](src/pages/index/index.vue#L96-L97), [index.vue](src/pages/index/index.vue#L150-L161)

### 两种模式对比

| 维度 | 直接导入模式（当前） | Composable 模式（设计目标） |
|------|---------------------|--------------------------|
| **导入语句** | `import { createAdapter }` + `import { useSiteStore }` | `const { getCategories, ... } = useFilm()` |
| **适配器获取** | 每次调用时手动 `createAdapter(siteStore.currentSite)` | 自动通过 `computed` 跟随站点切换 |
| **空值守卫** | 每个调用点自行判断 `if (!siteStore.currentSite)` | 内置在 composable 中，调用方无需关心 |
| **站点切换响应** | 依赖页面级 `watch(siteStore.currentSiteId, ...)` | `currentAdapter` 自动响应，无需手动 watch |
| **代码量** | 每个页面重复约 10-15 行适配器创建逻辑 | 一行解构导入即可 |
| **重构影响范围** | 适配器接口变更需修改所有页面 | 只需修改 `useFilm` 一处 |

Sources: [useFilm.ts](src/composables/useFilm.ts#L1-L39), [detail/index.vue](src/pages-sub/detail/index.vue#L9-L12), [search/index.vue](src/pages-sub/search/index.vue#L9-L11)

### 为什么页面尚未迁移

观察各页面的实际代码可以发现一个重要的现实因素：**页面中的适配器使用并非总是绑定到 `currentSite`**。首页的 `loadCategories()` 和 `queryList()` 确实只使用当前站点，但部分场景（如未来可能的跨站点搜索）可能需要同时操作多个适配器实例。当前页面选择直接调用 `createAdapter` 正是为了保留这种灵活性。

此外，首页的 `queryList` 函数需要在 `z-paging` 的回调中同步创建适配器并立即使用，这种**即时创建、即时使用、即时丢弃**的模式使得 computed 缓存的优势无法完全体现。

Sources: [index.vue](src/pages/index/index.vue#L150-L181), [player/index.vue](src/pages-sub/player/index.vue#L216-L229)

## 迁移路径：从直接导入到 Composable 封装

尽管当前页面尚未消费这两个 composable，它们的 API 设计已经为未来的迁移做好了准备。以下是各页面的潜在迁移方案：

**首页 `index.vue`** 的 `loadCategories()` 和 `queryList()` 可直接替换为 `useFilm()` 的 `getCategories()` 和 `getVideoList()`，消除重复的 `createAdapter` 调用和 `try-catch` 块。站点切换的 `watch` 逻辑也可以通过监听 `useSource().currentSite` 简化。

**搜索页 `search.vue`** 的 `queryList()` 可替换为 `useFilm().search(keyword, pageNo)`，使搜索逻辑从 8 行缩减为 2 行。

**播放器 `player.vue`** 的 `resolveAndPlay()` 中调用 `adapter.getPlayUrl()` 的部分可替换为 `useFilm().getPlayUrl()`，但需要考虑播放器页面通过路由参数传递了完整的 `playUrls` 数组，部分场景下不需要适配器介入。

**详情页 `detail.vue`** 可替换 `adapter.getVideoDetail(id)` 为 `useFilm().getVideoDetail(id)`，但收藏联动中的跨站点场景仍需通过 `useSource().getAdapter(siteId)` 处理。

Sources: [index.vue](src/pages/index/index.vue#L150-L181), [search/index.vue](src/pages-sub/search/index.vue#L24-L37), [player/index.vue](src/pages-sub/player/index.vue#L193-L229), [detail/index.vue](src/pages-sub/detail/index.vue#L86-L114)

## 设计模式总结

`useSource` 和 `useFilm` 共同体现了 Vue Composition API 中**组合函数分层**的经典模式：

```mermaid
graph LR
    subgraph "底层：Store"
        S["Pinia Store<br/>状态持久化"]
    end
    subgraph "中层：Composable"
        U1["useSource<br/>适配器生命周期管理"]
        U2["useFilm<br/>业务方法代理"]
    end
    subgraph "上层：Page"
        P["页面组件<br/>UI 逻辑"]
    end

    S -->|"响应式数据"| U1
    U1 -->|"computed adapter"| U2
    U2 -->|"类型安全的异步方法"| P
    U1 -->|"getAdapter(siteId)"| P

    style U1 fill:#4a9eff,color:#fff
    style U2 fill:#4a9eff,color:#fff
```

这一分层遵循了**渐进式抽象**的原则：`useSource` 提供最小化的适配器桥接能力（一个 computed + 一个方法），`useFilm` 在其之上叠加业务语义（五个命名清晰的异步函数）。页面可以根据复杂度选择使用哪一层——简单的列表页只需 `useFilm`，而需要跨站点操作的复杂页面则可以直接使用 `useSource` 的 `getAdapter()` 方法。

这种设计也与 [ICmsAdapter 接口契约](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing) 形成了良好的呼应：适配器层只定义"能做什么"（接口契约），Composable 层定义"怎么用"（响应式封装 + 空值降级），页面层只关心"展示什么"（UI 渲染）。

Sources: [useSource.ts](src/composables/useSource.ts#L1-L37), [useFilm.ts](src/composables/useFilm.ts#L1-L39), [types.ts](src/adapters/types.ts#L37-L43)

## 延伸阅读

- 了解 `ICmsAdapter` 接口的完整定义与统一数据模型：[ICmsAdapter 接口契约与统一数据模型](6-icmsadapter-jie-kou-qi-yue-yu-tong-shu-ju-mo-xing)
- 理解 `createAdapter` 如何根据站点类型分发创建适配器实例：[适配器工厂：基于站点类型的分发创建机制](7-gua-pei-qi-gong-han-ji-yu-zhan-dian-lei-xing-de-fen-fa-chuang-jian-ji-zhi)
- 查看 `useSiteStore` 的状态定义与持久化配置：[站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua)
- 了解同层级的另一个 composable：[useTheme：主题色选择弹窗与 wot-design-uni 主题变量桥接](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie)
- 查看首页如何直接使用适配器工厂加载分类与视频列表：[首页：多 Tab 分类加载、z-paging 分页与骨架屏](18-shou-ye-duo-tab-fen-lei-jia-zai-z-paging-fen-ye-yu-gu-jia-ping)