`useSiteStore` 是 zplayer 的**数据源注册中心**——它管理所有已配置的 CMS 采集站点的增删改查、当前激活站点的切换、以及导入去重逻辑，并以 `persist: true` 将全部状态持久化到 `uni.setStorageSync`。整个 Store 仅 78 行代码，但它是连接用户配置层与适配器工厂层的关键枢纽：首页渲染、分类加载、搜索查询全部依赖 `currentSite` 的取值来创建对应的 `ICmsAdapter` 实例。

Sources: [site.ts](src/stores/site.ts#L1-L78)

## Site 数据模型

Store 导出了一个 TypeScript 接口 `Site`，它是整个适配器系统的最小配置单元：

```typescript
export interface Site {
  id: string
  name: string
  url: string
  type: 't0' | 't1' | 't3-alist' | 't3-appys-v2' | 't4-drpys' | 't4-drpyjs0' | 't4-catvod'
  enabled: boolean
  ext?: Record<string, any>
}
```

各字段的职责如下表所示：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | ✅ | 站点唯一标识，新建时由 `site_${Date.now()}` 生成，导入时由 `site_${Date.now()}_${random}` 生成 |
| `name` | `string` | ✅ | 用户可读的站点名称，显示在首页源选择 Pill 和「我的」站点列表中 |
| `url` | `string` | ✅ | CMS API 根地址，传入适配器构造函数作为请求 baseUrl |
| `type` | 联合字面量 | ✅ | 适配器类型标识，工厂函数 `createAdapter` 据此分发到 7 种适配器之一 |
| `enabled` | `boolean` | ✅ | 启用开关，`enabledSites` 计算属性据此过滤，预留多站点并行时的禁用能力 |
| `ext` | `Record<string, any>` | ❌ | 适配器扩展参数，如 `t1` 类型的 `playUrl` 播放地址前缀、`categories` 自定义分类映射等 |

`type` 字段的 7 种取值与适配器工厂的 `switch` 分支一一对应，任何不在联合类型内的值都会在工厂层抛出 `Unsupported adapter type` 异常。

Sources: [site.ts](src/stores/site.ts#L4-L11), [factory.ts](src/adapters/factory.ts#L11-L31)

## Store 结构与状态设计

Store 采用 Pinia 的 **Setup Store** 风格（即传入一个 Composition 函数而非 Options 对象），这种写法让状态、计算属性和方法可以在同一作用域中以最简形式组织：

```typescript
export const useSiteStore = defineStore('site', () => {
  const sites = ref<Site[]>([])          // 核心：所有站点列表
  const currentSiteId = ref<string>('')   // 当前激活站点的 id

  const currentSite = computed(/* ... */)   // 派生：当前 Site 对象
  const enabledSites = computed(/* ... */)  // 派生：启用的站点列表

  // CRUD 方法
  function setCurrentSite(id: string) { /* ... */ }
  function addSite(site: Site) { /* ... */ }
  function removeSite(id: string) { /* ... */ }
  function updateSite(id: string, data: Partial<Site>) { /* ... */ }
  function importSites(data: Site[]) { /* ... */ }

  return { sites, currentSiteId, currentSite, enabledSites, /* ... */ }
}, { persist: true })
```

**状态层**只有两个 `ref`：`sites` 数组和 `currentSiteId` 字符串。**计算属性层**派生出两个只读视图——`currentSite` 通过 `Array.find` 从 `sites` 中定位当前 Site 对象，`enabledSites` 通过 `Array.filter` 过滤出所有 `enabled: true` 的站点。这种"最小状态 + 派生计算"的模式避免了冗余数据同步问题。

Sources: [site.ts](src/stores/site.ts#L13-L77)

## 增删改查方法详解

### addSite — 新增站点并自动激活首个

```typescript
function addSite(site: Site) {
  sites.value.push(site)
  if (sites.value.length === 1) {
    currentSiteId.value = site.id
  }
}
```

`addSite` 向数组尾部追加一个站点。**关键设计**：当这是第一个被添加的站点时（`length === 1`），自动将其设为当前激活源。这确保了首次添加数据源后无需用户手动切换即可直接在首页看到内容。在 `source-edit/index.vue` 中，新建站点时的调用方式为 `siteStore.addSite({ id: 'site_${Date.now()}', ...form })`。

Sources: [site.ts](src/stores/site.ts#L29-L34), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L51-L63)

### removeSite — 删除站点并自动降级

```typescript
function removeSite(id: string) {
  const idx = sites.value.findIndex(s => s.id === id)
  if (idx !== -1) {
    sites.value.splice(idx, 1)
    if (currentSiteId.value === id) {
      currentSiteId.value = sites.value[0]?.id ?? ''
    }
  }
}
```

删除操作包含两层防御：首先通过 `findIndex` 定位目标索引，仅当存在时执行 `splice` 移除；其次，如果被删除的恰好是当前激活站点，则**自动降级**到列表第一个站点（`sites.value[0]?.id`），当列表为空时回退为空字符串。这个降级策略与首页的空状态判断 `v-else class="home-empty"` 完美配合——空字符串导致 `currentSite` 为 `undefined`，首页显示"还没有数据源"的引导界面。

Sources: [site.ts](src/stores/site.ts#L36-L44), [index.vue](src/pages/index/index.vue#L75-L84)

### updateSite — 局部更新（Partial Patch）

```typescript
function updateSite(id: string, data: Partial<Site>) {
  const site = sites.value.find(s => s.id === id)
  if (site) {
    Object.assign(site, data)
  }
}
```

`updateSite` 接受一个 `Partial<Site>` 参数，通过 `Object.assign` 将传入的字段合并到已有站点对象上。这种设计让编辑页面只需提交变更字段即可，不必重建完整对象。编辑页面的调用形式为 `siteStore.updateSite(editId.value, { ...form })`，其中 `form` 是一个包含 `name`、`url`、`type`、`enabled` 四个字段的 reactive 对象。

Sources: [site.ts](src/stores/site.ts#L46-L51), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L56-L58)

### setCurrentSite — 切换激活源

```typescript
function setCurrentSite(id: string) {
  currentSiteId.value = id
}
```

这是最简单的方法——直接赋值。但它的**副作用链路**却很长：`currentSiteId` 变化 → `currentSite` 计算属性重算 → 首页的 `watch(() => siteStore.currentSiteId, ...)` 触发 → `reloadAll()` 重置分类和分页状态 → z-paging 组件重新请求数据。「我的」页面中点击站点列表项即调用此方法并跳转回首页。

Sources: [site.ts](src/stores/site.ts#L25-L27), [my/index.vue](src/pages/my/index.vue#L134-L137), [index.vue](src/pages/index/index.vue#L200-L205)

### importSites — 批量导入与去重

```typescript
function importSites(data: Site[]) {
  for (const site of data) {
    if (!sites.value.find(s => s.id === site.id)) {
      sites.value.push(site)
    }
  }
  if (!currentSiteId.value && sites.value.length > 0) {
    currentSiteId.value = sites.value[0].id
  }
}
```

`importSites` 实现了 **id 级别的去重导入**：遍历传入数组，仅当本地不存在相同 `id` 的站点时才追加。导入完成后，若当前无激活源（`currentSiteId` 为空），则自动激活第一个站点。这个方法与 `source-edit/index.vue` 中的 `normalizeImport` 函数协同工作——后者负责将桌面端导出的 JSON 格式（数字类型 `type`、`api` 字段名、`isActive` 布尔值等）转换为统一的 `Site` 接口。

Sources: [site.ts](src/stores/site.ts#L53-L62), [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L86-L115)

## 数据流全景：从 Store 到适配器到页面

下面的 Mermaid 图展示了 `useSiteStore` 在 zplayer 整体架构中的数据流向——从持久化存储到 Store 状态，再到适配器工厂和最终页面渲染：

```mermaid
flowchart TB
    subgraph Persistence["持久化层"]
        Storage["uni.setStorageSync<br/>(pinia-plugin-persistedstate)"]
    end

    subgraph Store["useSiteStore"]
        sites["sites: ref&lt;Site[]&gt;"]
        curId["currentSiteId: ref&lt;string&gt;"]
        curSite["currentSite: computed"]
        enabled["enabledSites: computed"]
        sites --> curSite
        curId --> curSite
        sites --> enabled
    end

    subgraph UI["页面消费"]
        MyPage["我的页面<br/>站点列表 + 切换"]
        EditPage["数据源编辑页<br/>CRUD + 导入"]
        HomePage["首页<br/>watch(currentSiteId) → reloadAll()"]
    end

    subgraph Adapter["适配器层"]
        Factory["createAdapter(site)"]
        T0["T0XmlAdapter"]
        T1["T1JsonAdapter"]
        T4["T4 系列..."]
    end

    Storage <-->|"双向同步<br/>(persist: true)"| Store
    MyPage -->|"setCurrentSite(id)"| Store
    EditPage -->|"addSite / updateSite<br/>/ removeSite / importSites"| Store
    Store -->|"currentSite"| HomePage
    Store -->|"currentSite"| Factory
    Factory --> T0
    Factory --> T1
    Factory --> T4
    T1 -->|"getCategories()<br/>getVideoList()"| HomePage
```

**核心链路**可以归纳为三步：① 用户在「我的」或「数据源编辑」页面触发 Store 的 CRUD 方法；② Store 状态变化后，`currentSite` 计算属性联动更新；③ 首页通过 `watch(currentSiteId)` 感知变化，调用 `createAdapter(currentSite)` 获取对应适配器实例，重新加载分类和影片列表。

Sources: [site.ts](src/stores/site.ts#L13-L77), [factory.ts](src/adapters/factory.ts#L11-L31), [index.vue](src/pages/index/index.vue#L150-L181), [my/index.vue](src/pages/my/index.vue#L134-L137)

## 默认源初始化策略

zplayer 没有硬编码的默认数据源。新用户的初始体验流程如下：

```mermaid
flowchart TD
    A["应用启动<br/>sites=[], currentSiteId=''"] --> B{"currentSite<br/>存在？"}
    B -- 否 --> C["首页显示空状态<br/>'还没有数据源'"]
    C --> D["用户点击'去配置'<br/>跳转我的页面"]
    D --> E["添加第一个数据源<br/>addSite()"]
    E --> F["length === 1<br/>自动激活为 currentSiteId"]
    F --> G["首页 watch 触发<br/>reloadAll() → 加载数据"]
    
    B -- 是 --> G
```

这段逻辑分散在三个协作点中：`addSite` 方法中的 `if (sites.value.length === 1)` 判断负责自动激活首个站点；首页 `watch(() => siteStore.currentSiteId)` 负责在源切换时重载数据；`onShow` 钩子作为兜底——处理"首次添加数据源后切回首页时 watch 已触发但 z-paging 还没挂载"的边界情况。`importSites` 方法中也有类似的自动激活逻辑（`if (!currentSiteId.value && sites.value.length > 0)`），确保批量导入后同样能自动进入可用状态。

Sources: [site.ts](src/stores/site.ts#L29-L34), [site.ts](src/stores/site.ts#L53-L62), [index.vue](src/pages/index/index.vue#L200-L215)

## 导入格式归一化

数据源编辑页的 `normalizeImport` 函数是 Store 与外部数据格式之间的适配桥梁。它负责将两种常见的桌面端导出格式统一转换为 `Site` 接口：

| 桌面端字段 | zplayer 字段 | 转换逻辑 |
|-----------|-------------|---------|
| `api` 或 `url` | `url` | 优先取 `s.api`，不存在则取 `s.url` |
| `type` (number) | `type` (string) | 通过 `desktopTypeMap` 映射：`0→t0`, `1→t1`, `3→t3-alist`, `4→t4-drpys` |
| `isActive` 或 `enabled` | `enabled` | 优先取 `s.isActive`，次取 `s.enabled`，默认 `true` |
| `id` 缺失 | `id` | 生成 `site_${Date.now()}_${random}` 格式 ID |

该函数还支持两种顶层 JSON 结构：纯数组 `Site[]` 和嵌套对象 `{ site: Site[] }`。过滤条件 `s.name && s.url` 确保只有具备有效名称和地址的条目才会进入 Store。

Sources: [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L79-L104)

## 持久化机制

Store 通过 Pinia 的 `persist: true` 选项启用持久化。在 [main.ts](src/main.ts#L1-L21) 中，全局 Pinia 实例配置了 `pinia-plugin-persistedstate` 并将 `uni.setStorageSync` / `uni.getStorageSync` 作为存储适配器：

```typescript
pinia.use(createPersistedState({
  storage: {
    getItem: (key: string) => uni.getStorageSync(key) || null,
    setItem: (key: string, value: string) => uni.setStorageSync(key, value),
    removeItem: (key: string) => uni.removeStorageSync(key),
  },
}))
```

这意味着 `sites` 数组和 `currentSiteId` 的任何变更都会**同步地**写入设备本地存储（H5 端为 `localStorage`，App 端为 `plus.storage`）。由于没有配置 `pick` 或 `omit`，`currentSite` 和 `enabledSites` 两个计算属性不会被序列化——它们是纯派生值，每次从持久化的 `sites` 和 `currentSiteId` 重新计算即可。

Sources: [main.ts](src/main.ts#L1-L21), [site.ts](src/stores/site.ts#L75-L77)

## 设计总结与关键决策

| 设计决策 | 选择 | 理由 |
|---------|------|------|
| Store 风格 | Setup Store | 与 Composition API 一致，方法与状态在同一作用域，减少 `this` 绑定的心智负担 |
| ID 生成 | `Date.now()` 时间戳 | 无后端环境下最简方案，单设备上碰撞概率极低 |
| 当前源存储 | 仅存 `id`，运行时 `computed` 定位对象 | 避免对象引用和序列化不一致问题 |
| 去重策略 | `id` 级别精确去重 | 允许同名站点共存（不同 URL），但同一 `id` 不重复导入 |
| 空源降级 | 删除当前源时自动切到 `[0]` | 避免首页卡在无数据状态，空列表则回退到引导界面 |
| 持久化范围 | 全量序列化（无 `pick`/`omit`） | Store 仅含原始数据，计算属性自动排除，无需精细控制 |

---

**下一步阅读**：了解了站点 Store 的数据结构后，可以继续查看 [播放历史 Store：基于三元组去重的进度持久化与恢复机制](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi) 了解另一个核心 Store 的去重策略，或回到 [useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng) 查看 Store 如何被 Composable 层封装使用。