本文深入解析 zplayer 项目中三个功能各异的 Pinia Store：**收藏 Store**（`favorite.ts`）、**播放器设置 Store**（`player.ts`）和**主题设置 Store**（`setting.ts`）。它们虽然职责不同，但在架构层面遵循完全一致的设计范式——全部采用 Pinia **Composition API 风格**（Setup Store），并通过 `persist: true` 实现数据持久化。理解这三个 Store 是掌握应用"用户偏好持久化"和"跨页面状态联动"的关键一步。

Sources: [favorite.ts](src/stores/favorite.ts#L1-L51), [player.ts](src/stores/player.ts#L1-L19), [setting.ts](src/stores/setting.ts#L1-L44)

## 三个 Store 的架构定位

在开始逐一解析之前，先通过下图理解这三个 Store 在整体应用中的职责划分与数据流向。与 [站点管理 Store](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) 和 [播放历史 Store](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi) 不同，本篇涵盖的三个 Store 分别服务于**内容收藏**、**播放行为配置**和**视觉主题定制**三个独立维度。

```mermaid
graph TB
    subgraph "用户交互层"
        Detail["影视详情页<br/>detail/index.vue"]
        PlayerPage["播放器页面<br/>player/index.vue"]
        MyPage["我的页面<br/>my/index.vue"]
        FavPage["收藏页面<br/>favorites/index.vue"]
        AppVue["App.vue<br/>应用根组件"]
    end

    subgraph "Store 状态层"
        FavStore["favorite Store<br/>收藏数据"]
        PlayerStore["player Store<br/>播放器配置"]
        SettingStore["setting Store<br/>主题设置"]
    end

    subgraph "持久化层"
        Storage["uni.getStorageSync<br/>uni.setStorageSync"]
    end

    Detail -->|"toggleFavorite()"| FavStore
    FavPage -->|"读取 favorites"| FavStore
    PlayerPage -->|"读取 defaultPlaybackRate<br/>读取 autoPlayNext"| PlayerStore
    MyPage -->|"修改 defaultPlaybackRate<br/>修改 autoPlayNext"| PlayerStore
    MyPage -->|"selectThemeColor()"| SettingStore
    AppVue -->|"watch + syncAccentColor()"| SettingStore

    FavStore -->|"persist: true"| Storage
    PlayerStore -->|"persist: true"| Storage
    SettingStore -->|"persist: true"| Storage
```

从图中可以清晰看到三个 Store 的核心区别：**收藏 Store 是读写双向的 CRUD 存储**，**播放器 Store 是纯配置项的读取型存储**，**主题 Store 则携带计算属性并驱动全局 CSS 变量**。下面逐一深入每个 Store 的实现细节。

Sources: [favorite.ts](src/stores/favorite.ts#L1-L51), [player.ts](src/stores/player.ts#L1-L19), [setting.ts](src/stores/setting.ts#L1-L44), [detail/index.vue](src/pages-sub/detail/index.vue#L1-L155), [player/index.vue](src/pages-sub/player/index.vue#L103-L332), [my/index.vue](src/pages/my/index.vue#L1-L159), [favorites/index.vue](src/pages/favorites/index.vue#L1-L137), [App.vue](src/App.vue#L1-L83)

## 收藏 Store：基于复合主键的去重收藏列表

### 数据模型

收藏 Store 的核心数据结构是 `FavoriteItem` 接口，定义了一条收藏记录包含的全部字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | ✅ | 影视资源 ID，由 CMS 采集站返回 |
| `name` | `string` | ✅ | 影视名称 |
| `pic` | `string` | ❌ | 海报图片 URL |
| `type` | `string` | ❌ | 影视类型（如"电影"、"电视剧"） |
| `siteId` | `string` | ✅ | 所属数据源 ID，关联站点 Store |
| `addedAt` | `number` | ✅ | 收藏时间戳（`Date.now()`） |

值得注意的是，收藏的**唯一性标识**并非单一 `id`，而是 `id + siteId` 的**复合主键**。这是因为同一个影视资源在不同采集站上可能拥有不同的 `id`，而不同采集站上的同一资源也可能各自被收藏。这种设计确保了跨数据源收藏的独立性。

Sources: [favorite.ts](src/stores/favorite.ts#L4-L11)

### 四个核心方法

收藏 Store 以 `ref<FavoriteItem[]>` 数组作为唯一的状态容器，对外暴露四个方法：

```mermaid
flowchart TD
    A["用户点击收藏按钮"] --> B{"isFavorite()"}
    B -->|"true"| C["removeFavorite()"]
    B -->|"false"| D["addFavorite()"]
    A --> E["toggleFavorite()"]
    E --> B
    F["收藏列表页渲染"] --> G["读取 favorites 数组"]
```

- **`isFavorite(id, siteId)`**：通过 `Array.some()` 检查数组中是否已存在匹配项，返回 `boolean`。这是所有收藏操作的前置判断，也是详情页用来驱动收藏按钮 UI 状态（空心星 vs 实心星）的核心计算逻辑。
- **`addFavorite(item)`**：添加收藏前先调用 `isFavorite()` 去重，确认不存在后才通过 `Array.unshift()` 将新记录**插入到数组头部**，保证收藏列表按时间倒序排列（最新收藏在最前）。
- **`removeFavorite(id, siteId)`**：通过 `Array.findIndex()` 定位目标项索引，再用 `Array.splice()` 删除。`splice` 是就地修改操作，Vue 的响应式系统能够正确追踪变化。
- **`toggleFavorite(item)`**：组合方法，先调用 `isFavorite()` 判断当前状态，再根据结果调用 `addFavorite()` 或 `removeFavorite()`。这是详情页实际调用的入口方法，将"判断 + 操作"封装为一步。

Sources: [favorite.ts](src/stores/favorite.ts#L13-L49)

### 页面集成：详情页与收藏页的双向联动

收藏功能涉及两个页面的协作。在**影视详情页**（`detail/index.vue`）中，`isFavorite()` 被包装为一个 `computed` 属性 `isFav`，用于驱动导航栏收藏按钮的视觉状态——已收藏显示金色实心星 `★`，未收藏显示空心星图标。用户点击按钮时调用 `toggleFavorite()`，传入当前影视的完整信息构造 `FavoriteItem` 对象：

```
favoriteStore.toggleFavorite({
  id: detail.value.id,
  name: detail.value.name,
  pic: detail.value.pic,
  type: detail.value.type,
  siteId: siteStore.currentSiteId,
  addedAt: Date.now(),
})
```

在**收藏页面**（`favorites/index.vue`）中，页面直接遍历 `favoriteStore.favorites` 数组渲染列表。每个列表项以 `${item.id}-${item.siteId}` 作为 Vue 的 `:key`，避免跨数据源同 ID 时的渲染冲突。点击某条收藏时，页面会先检查该收藏所属的 `siteId` 是否与当前激活数据源一致，若不一致则调用 `siteStore.setCurrentSite(siteId)` 切换数据源，再跳转到详情页。

Sources: [detail/index.vue](src/pages-sub/detail/index.vue#L26-L146), [favorites/index.vue](src/pages/favorites/index.vue#L16-L89)

## 播放器设置 Store：纯配置项的无方法存储

### 设计哲学

播放器 Store 是三个 Store 中**最简洁**的一个，它仅包含四个响应式配置变量，**没有任何方法**。这是因为播放器配置的读写遵循两种不同模式：

- **读取**：由播放器组件（`player/index.vue`）直接解构 `playerStore.defaultPlaybackRate` 等属性使用
- **写入**：由"我的"页面（`my/index.vue`）直接赋值 `playerStore.defaultPlaybackRate = e.value` 或通过 `v-model` 双向绑定 `playerStore.autoPlayNext`

这种"裸 ref 直接读写"的模式在配置项简单、无需额外逻辑验证的场景下是最合理的选择——省去了不必要的 getter/setter 封装，同时 Pinia 的响应式机制保证了状态变更能即时反映到所有消费者。

Sources: [player.ts](src/stores/player.ts#L1-L19)

### 四项配置参数

| 参数 | 类型 | 默认值 | 用途 | 消费者 |
|------|------|--------|------|--------|
| `defaultPlaybackRate` | `number` | `1.0` | 默认播放倍速 | 播放器组件的 `:playback-rate` 属性 |
| `autoPlayNext` | `boolean` | `true` | 当前集播放完毕后是否自动播放下一集 | 播放器的 `handleEnded()` 回调 |
| `skipHeadSeconds` | `number` | `0` | 跳过片头秒数（预留字段） | 当前未使用 |
| `skipTailSeconds` | `number` | `0` | 跳过片尾秒数（预留字段） | 当前未使用 |

上表中 `skipHeadSeconds` 和 `skipEndSeconds` 是预留配置项，代码中已声明但尚未在播放器逻辑中使用，属于典型的"先占位、后实现"策略。

Sources: [player.ts](src/stores/player.ts#L4-L15)

### 播放器页面的消费方式

在播放器页面中，`playerStore` 被用于三个关键场景：

**场景一：初始化播放倍速**。`yb-video` 组件接收 `:playback-rate="playerStore.defaultPlaybackRate"` 作为初始倍速参数，视频组件据此渲染倍速选择面板的默认选中项。

**场景二：实时倍速同步**。页面通过 `watch` 监听 `playerStore.defaultPlaybackRate` 的变化，当用户在"我的"页面修改倍速设置后，播放器页面会在下次激活时自动应用新倍速。如果在播放过程中设置变更，watch 回调会立即调用 `videoRef.value.setVideo('playbackRate', rate)` 动态更新当前播放实例的倍速。

**场景三：自动播放下一集**。在 `handleEnded()` 回调中，`playerStore.autoPlayNext` 作为条件判断——只有当该开关为 `true` 且当前集不是最后一集时，才会自动切换到下一集：

```
if (playerStore.autoPlayNext && currentIndex.value < playUrls.value.length - 1) {
  switchEpisode(currentIndex.value + 1);
}
```

Sources: [player/index.vue](src/pages-sub/player/index.vue#L112-L118), [player/index.vue](src/pages-sub/player/index.vue#L270-L275), [player/index.vue](src/pages-sub/player/index.vue#L327-L332)

### "我的"页面的设置 UI

"我的"页面为播放器配置提供了两个交互控件：

- **默认倍速**：使用 `wd-picker` 组件从六档倍速（0.5x / 0.75x / 1.0x / 1.25x / 1.5x / 2.0x）中选择，`@confirm` 回调直接赋值 `playerStore.defaultPlaybackRate = e.value`。
- **自动下一集**：使用 `wd-switch` 组件通过 `v-model="playerStore.autoPlayNext"` 实现双向绑定，开关状态变更即刻写入 Store 并持久化。

Sources: [my/index.vue](src/pages/my/index.vue#L46-L69), [my/index.vue](src/pages/my/index.vue#L139-L154)

## 主题设置 Store：计算属性驱动的主题色系统

### 数据模型与预设色板

主题 Store 定义了 `ThemeColorOption` 接口，每个主题色选项包含三个属性：

| 属性 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 中文显示名，用于设置页 UI 展示 |
| `value` | `string` | 主题色标识符（如 `'amber'`、`'green'`），作为持久化存储的键值 |
| `primary` | `string` | HEX 格式主色值，用于 CSS 变量注入 |

项目预置了 **8 种主题色**，以常量数组 `themeColorOptions` 的形式导出（注意是模块级 `export const`，而非 Store 内部变量），这意味着任何模块都可以直接导入使用，无需先初始化 Store 实例：

| 名称 | 标识 | 色值 |
|------|------|------|
| 琥珀金 | `amber` | `#e8a838` |
| 天空蓝 | `blue` | `#536dfe` |
| 薄荷绿 | `green` | `#10b981`（默认） |
| 活力橙 | `orange` | `#f97316` |
| 樱花粉 | `pink` | `#ec4899` |
| 紫罗兰 | `purple` | `#8b5cf6` |
| 烈焰红 | `red` | `#ef4444` |
| 青碧色 | `teal` | `#14b8a6` |

Sources: [setting.ts](src/stores/setting.ts#L4-L19)

### Store 结构与计算属性

主题 Store 的内部状态仅有一个 `ref`：`themeColorValue`（默认值 `'green'`）。但对外暴露了一个关键的 `computed` 属性 `currentThemeColor`，它通过 `Array.find()` 从 `themeColorOptions` 中查找匹配的完整 `ThemeColorOption` 对象：

```
const currentThemeColor = computed(
  () => themeColorOptions.find((c) => c.value === themeColorValue.value) || themeColorOptions[0],
);
```

这种"存储标识符、计算完整对象"的设计有一个重要优势：当色板需要调整（如修改某个主题的色值或新增主题）时，只需修改 `themeColorOptions` 数组即可，无需处理任何数据迁移逻辑。因为持久化存储的只是标识符字符串（如 `'green'`），而非色值本身。`find()` 失败时的兜底逻辑 `|| themeColorOptions[0]` 确保了即使存储了无效标识符也能优雅降级到第一个主题。

Sources: [setting.ts](src/stores/setting.ts#L21-L43)

### 主题色联动链：从 Store 到 CSS 变量

主题 Store 最独特的地方在于它的消费者不仅仅是 Vue 组件，还包括**全局 CSS 变量系统**。整个主题色联动链路如下：

```mermaid
sequenceDiagram
    participant User as 用户
    participant MyPage as 我的页面
    participant UseTheme as useTheme Composable
    participant SettingStore as setting Store
    participant AppVue as App.vue
    participant DOM as :root CSS 变量

    User->>MyPage: 点击主题色选项
    MyPage->>UseTheme: selectThemeColor(option)
    UseTheme->>SettingStore: setThemeColor(option.value)
    Note over SettingStore: themeColorValue 变更<br/>persist 写入 Storage
    SettingStore-->>AppVue: watch 触发
    AppVue->>AppVue: syncAccentColor()
    AppVue->>DOM: setProperty('--zy-accent', hex)
    AppVue->>DOM: setProperty('--zy-accent-rgb', rgb)
    AppVue->>DOM: setProperty('--zy-accent-dark', ...)
    AppVue->>DOM: setProperty('--zy-accent-darker', ...)
    AppVue->>DOM: setProperty('--wot-color-theme', hex)
    AppVue->>DOM: setProperty('--wot-color-theme-rgb', rgb)
    Note over DOM: 所有引用 CSS 变量的组件<br/>自动更新视觉风格
```

`App.vue` 中的 `watch` 监听 `settingStore.themeColorValue`，每次变更时调用 `syncAccentColor()` 函数。该函数将 HEX 色值分解为 R/G/B 三通道，然后在 `document.documentElement`（即 `:root`）上设置六个 CSS 变量：

| CSS 变量 | 值示例 | 用途 |
|----------|--------|------|
| `--zy-accent` | `#10b981` | 主强调色，用于按钮、选中态等 |
| `--zy-accent-rgb` | `16, 185, 129` | RGB 分量，用于 `rgba()` 透明度组合 |
| `--zy-accent-dark` | `rgb(13, 148, 103)` | 主色 × 0.8 暗化，用于按压态 |
| `--zy-accent-darker` | `rgb(10, 111, 77)` | 主色 × 0.6 暗化，用于更深层次强调 |
| `--wot-color-theme` | `#10b981` | wot-design-uni 组件库的主题色 |
| `--wot-color-theme-rgb` | `16, 185, 129` | wot-design-uni 组件库的 RGB 分量 |

通过同时设置 `--zy-accent`（应用自定义样式）和 `--wot-color-theme`（组件库样式），实现了**应用级和组件库级的主题统一**。`{ immediate: true }` 选项确保应用启动时立即执行一次同步，避免首屏使用 CSS 静态默认值而后续闪烁切换的问题。

Sources: [App.vue](src/App.vue#L10-L50), [App.vue](src/App.vue#L58-L82)

### useTheme Composable 的桥接角色

虽然主题 Store 本身提供了 `currentThemeColor` 和 `setThemeColor()`，但页面并不直接使用 Store，而是通过 [useTheme Composable](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie) 进行桥接。该 Composable 封装了主题选择弹窗的状态管理（`showThemeColorSheet` 的开关）和 `themeVars` 计算属性（用于传递给 wot-design-uni 的 `ConfigProvider`）。"我的"页面通过解构 `useTheme()` 获取所有主题相关的响应式数据和方法，无需关心 Store 的内部实现。

Sources: [useTheme.ts](src/composables/useTheme.ts#L1-L37), [my/index.vue](src/pages/my/index.vue#L112-L127)

## 共同的持久化机制

三个 Store 全部通过第三个参数 `{ persist: true }` 启用 Pinia 持久化插件。在 [Pinia 持久化配置与 uni-app Storage 适配](27-pinia-chi-jiu-hua-pei-zhi-yu-uni-app-storage-gua-pei) 中有更详细的底层机制说明，这里仅概述与本篇直接相关的要点：

- 持久化层通过 `pinia-plugin-persistedstate` 插件实现，底层存储适配了 uni-app 的 `uni.getStorageSync` / `uni.setStorageSync` API，而非浏览器的 `localStorage`
- `persist: true` 使用 Store 的 `id` 作为 Storage key，即收藏 Store 的数据存储在 `favorite` key 下，播放器 Store 在 `player` key，主题 Store 在 `setting` key
- 所有数据在每次响应式变更后自动序列化写入，应用重启时自动反序列化恢复，无需手动调用 `save()` 或 `load()`

这种"声明即持久"的模式使得三个 Store 的代码中完全没有任何显式的存取逻辑——开发者只需关注业务逻辑，持久化由框架透明处理。

Sources: [favorite.ts](src/stores/favorite.ts#L48-L50), [player.ts](src/stores/player.ts#L16-L18), [setting.ts](src/stores/setting.ts#L40-L42), [main.ts](src/main.ts#L1-L20)

## 三个 Store 的设计模式对比

| 维度 | 收藏 Store | 播放器 Store | 主题 Store |
|------|-----------|-------------|-----------|
| **数据类型** | 对象数组 `FavoriteItem[]` | 原始值（number/boolean） | 标识符字符串 + computed 对象 |
| **唯一性标识** | `id + siteId` 复合主键 | 无（单值配置） | `themeColorValue` 单值 |
| **方法数量** | 4 个（is/add/remove/toggle） | 0 个（直接属性赋值） | 1 个（setThemeColor） |
| **计算属性** | 无 | 无 | `currentThemeColor` |
| **导出常量** | `FavoriteItem` 接口 | 无 | `ThemeColorOption` 接口 + `themeColorOptions` 数组 |
| **写入方式** | 方法调用（`toggleFavorite()`） | 直接赋值（`store.autoPlayNext = true`） | 方法调用（`setThemeColor()`） |
| **消费页面数** | 2（详情页 + 收藏页） | 2（播放器页 + 我的页） | 3（我的页 + App.vue + 所有使用主题色的组件） |
| **副作用范围** | 仅影响收藏列表渲染 | 影响播放器行为 | 影响**全局 CSS 变量**和所有组件视觉 |

从对比中可以总结出一个重要的设计原则：**Store 的复杂度应与其职责范围成正比**。收藏 Store 涉及去重、增删、状态判断，因此封装了完整的方法集；播放器 Store 仅存储简单配置，无需任何方法封装；主题 Store 虽然只有单值存储，但因需要衍生计算和全局副作用，引入了 `computed` 并配合 `App.vue` 的 `watch` 联动。

Sources: [favorite.ts](src/stores/favorite.ts#L1-L51), [player.ts](src/stores/player.ts#L1-L19), [setting.ts](src/stores/setting.ts#L1-L44)

## 延伸阅读

- 了解站点数据源管理的完整 CRUD 机制：[站点管理 Store：数据源增删改查与默认源初始化](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua)
- 理解播放历史与收藏在详情页中的联动逻辑：[影视详情页：播放线路切换、历史续播定位与收藏联动](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong)
- 深入主题色选择弹窗的实现与 wot-design-uni 桥接：[useTheme：主题色选择弹窗与 wot-design-uni 主题变量桥接](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie)
- 掌握 CSS 变量驱动动态主题的完整链路：[CSS 变量驱动的动态主题色系统与 App.vue 同步逻辑](22-css-bian-liang-qu-dong-de-dong-tai-zhu-ti-se-xi-tong-yu-app-vue-tong-bu-luo-ji)
- 理解持久化插件的底层配置：[Pinia 持久化配置与 uni-app Storage 适配](27-pinia-chi-jiu-hua-pei-zhi-yu-uni-app-storage-gua-pei)