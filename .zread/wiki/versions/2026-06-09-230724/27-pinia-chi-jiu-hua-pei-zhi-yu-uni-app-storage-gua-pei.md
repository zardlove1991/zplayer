在 zplayer 中，用户的数据源配置、播放历史、收藏列表、主题偏好等数据都需要在应用重启后依然保留。项目通过 **pinia-plugin-persistedstate** 插件实现 Pinia Store 的自动持久化，并针对 uni-app 跨平台环境编写了一套 Storage 适配层，将浏览器端的 `localStorage` 语义桥接到 uni-app 原生的同步存储 API。本文将从插件注册、Storage 适配原理、各 Store 的持久化声明三个层次，完整讲解这一机制的实现细节。

Sources: [main.ts](src/main.ts#L1-L21)

## 为什么需要自定义 Storage 适配

pinia-plugin-persistedstate 的默认行为是将 Store 数据序列化到浏览器的 `localStorage`。然而 zplayer 是一个 uni-app 项目，它需要同时运行在 **H5 浏览器**和 **App 原生容器**两个平台上。在 App 端，`localStorage` 并不总是可靠可用——uni-app 官方推荐使用 `uni.getStorageSync` / `uni.setStorageSync` / `uni.removeStorageSync` 这组同步存储 API 来操作本地键值对数据。这组 API 在所有 uni-app 支持的平台上都有统一实现，包括 iOS、Android 和 H5。

因此，项目的核心适配思路非常直接：**把 `localStorage` 的三个方法逐一映射到 `uni.xxxStorageSync` 的三个方法**，让 pinia-plugin-persistedstate 插件完全感知不到底层存储的差异。

Sources: [main.ts](src/main.ts#L7-L14)

## 插件注册与 Storage 适配实现

整个持久化体系的注册发生在 [main.ts](src/main.ts) 中，位于 Pinia 实例创建之后、应用挂载之前。来看关键代码：

```typescript
// src/main.ts
import { createPinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'

const pinia = createPinia()
pinia.use(createPersistedState({
  storage: {
    getItem: (key: string) => uni.getStorageSync(key) || null,
    setItem: (key: string, value: string) => uni.setStorageSync(key, value),
    removeItem: (key: string) => uni.removeStorageSync(key),
  },
}))
```

这段代码的逻辑可以拆解为以下三个步骤：

| 步骤 | 代码 | 作用 |
|------|------|------|
| 1. 创建 Pinia 实例 | `createPinia()` | 创建全局状态管理容器 |
| 2. 创建持久化插件 | `createPersistedState({ storage: ... })` | 生成插件实例，注入自定义 Storage |
| 3. 注册插件 | `pinia.use(...)` | 将持久化能力挂载到 Pinia |

其中 `storage` 对象的三个方法构成了完整的 **Storage 接口契约**：

- **`getItem(key)`**：读取数据。`uni.getStorageSync(key)` 在键不存在时返回空字符串 `""`，而 pinia-plugin-persistedstate 期望不存在时返回 `null`，因此通过 `|| null` 进行了值修正。
- **`setItem(key, value)`**：写入数据。pinia-plugin-persistedstate 传入的 `value` 已经是 JSON 序列化后的字符串，直接调用 `uni.setStorageSync` 存储。
- **`removeItem(key)`**：删除数据。当 Store 被重置或 `$clearStorage` 被调用时触发。

下面用一个流程图来展示数据在 Store 和本地存储之间的流转路径：

```mermaid
flowchart LR
    subgraph Pinia Store
        A[State 变更] --> B{persist: true?}
    end
    subgraph pinia-plugin-persistedstate
        B -- 是 --> C[JSON.stringify]
        C --> D["storage.setItem(key, value)"]
    end
    subgraph "uni-app Storage 适配层"
        D --> E["uni.setStorageSync(key, value)"]
    end
    subgraph "本地存储（平台无关）"
        E --> F[(H5: localStorage\nApp: 原生沙箱)]
    end

    subgraph "应用重启 / 冷启动"
        G[Store 初始化] --> H["storage.getItem(key)"]
        H --> I["uni.getStorageSync(key)"]
        I --> J[JSON.parse]
        J --> K[恢复 State]
    end
```

Sources: [main.ts](src/main.ts#L1-L20)

## Store 端的持久化声明

在全局注册了持久化插件之后，每个 Store 只需在 `defineStore` 的第三个参数中添加 `{ persist: true }` 即可启用自动持久化。zplayer 的全部五个 Store 都启用了此功能：

| Store | 文件 | 持久化配置 | 持久化数据概述 |
|-------|------|-----------|--------------|
| `useSiteStore` | [site.ts](src/stores/site.ts) | `persist: true` | 站点列表、当前站点 ID |
| `useSettingStore` | [setting.ts](src/stores/setting.ts) | `persist: true` | 主题色选择 |
| `useFavoriteStore` | [favorite.ts](src/stores/favorite.ts) | `persist: true` | 收藏列表 |
| `useHistoryStore` | [history.ts](src/stores/history.ts) | `persist: true` | 播放历史与进度 |
| `usePlayerStore` | [player.ts](src/stores/player.ts) | `persist: true` | 播放器设置（倍速、自动下一集等） |

声明方式以 `useSiteStore` 为例：

```typescript
// src/stores/site.ts
export const useSiteStore = defineStore('site', () => {
  const sites = ref<Site[]>([])
  const currentSiteId = ref<string>('')
  // ... 其他逻辑
  return { sites, currentSiteId, /* ... */ }
}, {
  persist: true,  // ← 一行配置，开启自动持久化
})
```

当 `persist: true` 时，插件会使用 Store 的 ID（即 `defineStore` 的第一个参数）作为存储的 key。例如 `useSiteStore` 的数据会被序列化到 key 为 `"site"` 的存储项中，`useHistoryStore` 的数据存储在 key `"history"` 下，以此类推。State 中的每一个响应式属性变更，插件都会自动将整个 State 重新序列化并写入 Storage。

Sources: [site.ts](src/stores/site.ts#L75-L77), [setting.ts](src/stores/setting.ts#L40-L42), [favorite.ts](src/stores/favorite.ts#L48-L50), [history.ts](src/stores/history.ts#L78-L80), [player.ts](src/stores/player.ts#L16-L18)

## 存储键名映射关系

pinia-plugin-persistedstate 默认使用 Store ID 作为 Storage key。在本项目中，最终写入 `uni.setStorageSync` 的键值对应关系如下：

| Storage Key | 对应 Store | 序列化后的主要字段 |
|-------------|-----------|-----------------|
| `"site"` | useSiteStore | `sites`（站点数组）、`currentSiteId` |
| `"setting"` | useSettingStore | `themeColorValue`（如 `"green"`） |
| `"favorite"` | useFavoriteStore | `favorites`（收藏项数组） |
| `"history"` | useHistoryStore | `history`（播放历史数组，上限 500 条） |
| `"player"` | usePlayerStore | `defaultPlaybackRate`、`autoPlayNext`、`skipHeadSeconds`、`skipEndSeconds` |

这种以 Store ID 为 key 的扁平命名方式简洁明了，在调试时可以通过 uni-app 开发者工具直接查看这些键值对的内容。

Sources: [site.ts](src/stores/site.ts#L13), [setting.ts](src/stores/setting.ts#L21), [favorite.ts](src/stores/favorite.ts#L13), [history.ts](src/stores/history.ts#L27), [player.ts](src/stores/player.ts#L4)

## 设计要点与最佳实践

### 为什么所有 Store 都选择全量持久化

zplayer 的五个 Store 管理的都是**用户核心偏好数据**——站点配置、收藏列表、播放历史、主题选择、播放器设置。这些数据没有临时性或高频率变动的特征，全量持久化是合理的选择。如果未来某个 Store 包含大量临时数据（如搜索建议缓存），可以通过 `persist` 选项的 `paths` 字段做选择性持久化：

```typescript
// 示例：仅持久化部分字段（本项目未使用，仅供参考）
{
  persist: {
    paths: ['importantData'],  // 只持久化 importantData 字段
  }
}
```

### `|| null` 的防御意义

`uni.getStorageSync(key)` 在 key 不存在时返回空字符串 `""`。而 pinia-plugin-persistedstate 内部会检查 `getItem` 返回值是否为 `null` 来判断"数据不存在"。如果直接返回 `""`，插件会尝试 `JSON.parse("")` 导致解析错误。`|| null` 的短路运算确保了不存在时返回 `null`，这是一个关键的兼容性处理。

Sources: [main.ts](src/main.ts#L10)

### 同步 API 的选择

适配层使用的是 `uni.setStorageSync` / `uni.getStorageSync` / `uni.removeStorageSync`（同步版本），而非对应的异步版本 `uni.setStorage` 等。这是因为 pinia-plugin-persistedstate 的 Storage 接口契约要求 `getItem` / `setItem` / `removeItem` 是同步方法。在 uni-app 中，同步存储 API 虽然在小数据量时会有微小的阻塞，但换来的是代码逻辑的简洁性，对于本项目的数据规模（站点列表、收藏、历史记录）而言完全可接受。

Sources: [main.ts](src/main.ts#L9-L13)

## 架构关系总览

下面的关系图展示了持久化系统与项目其他模块之间的依赖关系：

```mermaid
graph TB
    subgraph "入口层"
        MAIN["main.ts<br/>Pinia + 持久化插件注册"]
    end
    subgraph "Storage 适配层"
        ADAPTER["uni.getStorageSync<br/>uni.setStorageSync<br/>uni.removeStorageSync"]
    end
    subgraph "Store 层（全部 persist: true）"
        SITE["useSiteStore<br/>站点管理"]
        SETTING["useSettingStore<br/>主题设置"]
        FAVORITE["useFavoriteStore<br/>收藏管理"]
        HISTORY["useHistoryStore<br/>播放历史"]
        PLAYER["usePlayerStore<br/>播放器设置"]
    end
    subgraph "消费层"
        APP["App.vue<br/>主题色恢复"]
        PAGES["各页面组件<br/>读写 Store 状态"]
    end

    MAIN --> SITE
    MAIN --> SETTING
    MAIN --> FAVORITE
    MAIN --> HISTORY
    MAIN --> PLAYER

    SITE -.->|"自动序列化/反序列化"| ADAPTER
    SETTING -.-> ADAPTER
    FAVORITE -.-> ADAPTER
    HISTORY -.-> ADAPTER
    PLAYER -.-> ADAPTER

    APP --> SETTING
    PAGES --> SITE
    PAGES --> FAVORITE
    PAGES --> HISTORY
    PAGES --> PLAYER
```

Sources: [main.ts](src/main.ts#L1-L20), [App.vue](src/App.vue#L1-L51)

## 延伸阅读

- 想了解每个 Store 的具体业务逻辑，请参阅 [站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua)、[播放历史 Store：基于三元组去重的进度持久化与恢复机制](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi)、[收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie)
- 想了解主题色如何在应用启动时从持久化数据中恢复并注入 CSS 变量，请参阅 [CSS 变量驱动的动态主题色系统与 App.vue 同步逻辑](22-css-bian-liang-qu-dong-de-dong-tai-zhu-ti-se-xi-tong-yu-app-vue-tong-bu-luo-ji)
- 想了解 Vite 构建管线中 Store 自动导入的配置，请参阅 [Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)