zplayer 的页面渲染并非"一个页面一个世界"——每个页面在被渲染之前，都会被一个**布局容器**包裹。项目通过 `@uni-helper/vite-plugin-uni-layouts` 插件实现双布局机制：`tabbar` 布局为主包的四个 Tab 页面提供自定义底部导航栏与全局主题注入；`default` 布局则作为纯净透传容器，服务于所有通过 `navigateTo` 进入的子包页面。理解这套机制是掌握项目页面层级结构和主题色彩传递链路的关键前提。

Sources: [vite.config.ts](vite.config.ts#L83), [default.vue](src/layouts/default.vue#L1-L14), [tabbar.vue](src/layouts/tabbar.vue#L1-L70)

## 布局分发原理：definePage 宏与插件编译时协作

布局的选择发生在**编译时**，而非运行时。每个页面通过 `definePage()` 宏声明自己所属的布局名称，`@uni-helper/vite-plugin-uni-pages` 插件在构建阶段扫描所有页面文件的 `definePage` 调用，将 `layout` 字段写入生成的 `pages.json` 中。随后 `@uni-helper/vite-plugin-uni-layouts` 插件根据该字段，将页面组件包裹在对应的布局组件内。这意味着布局关系在构建产物中就已经确定，运行时无需动态判断。

**主包四个 Tab 页面**全部声明了 `layout: 'tabbar'`：

```ts
// pages/index/index.vue, pages/favorites/index.vue, pages/live/index.vue, pages/my/index.vue
definePage({
  layout: 'tabbar',
  style: { navigationBarTitleText: '', navigationStyle: 'custom' },
});
```

**子包页面**（detail、player、search、source-edit）不声明 `layout` 字段，插件自动回退到 `default` 布局。编译生成的 `pages.json` 清晰反映了这一分发结果：主包页面带有 `"layout": "tabbar"` 属性，而子包页面无此字段。

Sources: [index/index.vue](src/pages/index/index.vue#L89-L95), [favorites/index.vue](src/pages/favorites/index.vue#L66-L72), [live/index.vue](src/pages/live/index.vue#L21-L27), [my/index.vue](src/pages/my/index.vue#L105-L111), [pages.json](src/pages.json#L17-L94)

## 两种布局的内部结构对比

以下表格从结构、职责、使用者三个维度对比两种布局：

| 维度 | **tabbar 布局** | **default 布局** |
|------|-----------------|------------------|
| 文件 | [tabbar.vue](src/layouts/tabbar.vue#L1-L70) | [default.vue](src/layouts/default.vue#L1-L14) |
| 模板结构 | `wd-config-provider` → `slot` → `wd-tabbar` | 仅 `slot` |
| 核心职责 | 注入主题变量 + 渲染自定义底部导航 | 纯透传，不添加任何 UI 元素 |
| 主题注入 | 通过 `useTheme()` 提供 `themeVars` 传入 `wd-config-provider` | 无 |
| 底部导航 | `wd-tabbar` 固定定位，含 4 个 `wd-tabbar-item` | 无 |
| 使用页面 | 首页、收藏、直播、我的（主包 4 个 Tab 页） | 详情、播放器、搜索、数据源编辑（子包 4 个页面） |

可以用一张简化的组件树来理解两种布局对页面的包裹关系：

```mermaid
graph TD
    subgraph Layout["布局层（编译时确定）"]
        direction TB
        subgraph TabbarLayout["tabbar 布局"]
            ConfigProvider["wd-config-provider<br/>(主题变量注入)"]
            Slot1["<slot />"]
            TabBar["wd-tabbar<br/>(固定底部导航)"]
            ConfigProvider --> Slot1
            Slot1 --> TabBar
        end
        subgraph DefaultLayout["default 布局"]
            Slot2["<slot />"]
        end
    end
    
    subgraph TabPages["主包 Tab 页面"]
        P1["pages/index/index"]
        P2["pages/favorites/index"]
        P3["pages/live/index"]
        P4["pages/my/index"]
    end
    
    subgraph SubPages["子包页面"]
        S1["pages-sub/detail/index"]
        S2["pages-sub/player/index"]
        S3["pages-sub/search/index"]
        S4["pages-sub/source-edit/index"]
    end
    
    P1 & P2 & P3 & P4 --> TabbarLayout
    S1 & S2 & S3 & S4 --> DefaultLayout
```

**设计动机**：主包 Tab 页需要统一的自定义导航栏和主题上下文，而子包页面通过 `navigateTo` 进入时不应出现底部 TabBar——双布局通过编译时分发自然满足了这一需求，避免了运行时条件判断的开销和潜在的闪烁问题。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L53-L69), [default.vue](src/layouts/default.vue#L11-L13)

## tabbar 布局的核心机制详解

### 自定义 TabBar 与原生 TabBar 的协作

在 `pages.config.ts` 中，tabBar 配置了三个关键属性：

```ts
tabBar: {
  custom: true,    // 启用自定义 tabBar
  height: '0',     // 原生 tabBar 容器高度设为 0
  list: [...]      // 仍需声明 list 以注册 Tab 页面路由
}
```

`custom: true` 告知 uni-app 框架使用自定义 TabBar 组件代替原生渲染；`height: '0'` 是一个**关键技巧**——它让原生 tabBar 容器的高度归零，从根源消除 APP 端原生容器可能出现的"白色占位条"问题。`list` 仍然需要声明，因为 uni-app 框架依赖它来注册哪些页面属于 Tab 页（即可以通过 `uni.switchTab` 导航的页面），但实际渲染完全由 `wd-tabbar` 组件接管。

在 APP 端还有一个额外的防御措施：`tabbar.vue` 在 `onMounted` 中通过条件编译调用 `uni.hideTabBar()`，双重保险地隐藏原生 TabBar：

```ts
onMounted(() => {
  // #ifdef APP-PLUS
  uni.hideTabBar()
  // #endif
})
```

同时，`App.vue` 在 `onLaunch` 时调用 `syncNativeTabBarStyle()` 将原生 tabBar 背景色锁定为 `#f5f5f5`（页面背景色），防止 H5 端原生 tabBar 默认白底与页面底色产生突兀对比。

Sources: [pages.config.ts](pages.config.ts#L14-L29), [tabbar.vue](src/layouts/tabbar.vue#L36-L40), [App.vue](src/App.vue#L5-L8), [App.vue](src/App.vue#L32-L41)

### Tab 状态感知：基于路由的当前 Tab 推导

`tabbar.vue` 需要感知"当前激活的是哪个 Tab"，以便高亮正确的 `wd-tabbar-item`。它通过 `getCurrentPages()` API 获取当前页面栈，取出栈顶页面的 `route` 字段进行字符串匹配：

```ts
function resolveTab(): string {
  const pages = getCurrentPages()
  const route = pages[pages.length - 1]?.route || ''
  if (route.includes('pages/favorites')) return 'star'
  if (route.includes('pages/live'))     return 'live'
  if (route.includes('pages/my'))       return 'user'
  return 'home'  // 默认匹配首页
}
```

这段逻辑在两个时机执行：**初始化时**（`ref(resolveTab())`）和**每次页面 `onShow` 时**。`onShow` 钩子的使用确保了用户通过 `switchTab` 切换页面后，TabBar 的高亮状态能够正确同步——因为 `switchTab` 会触发目标页面的 `onShow`，而布局组件作为页面容器的一部分，同样能接收到这个生命周期。

**Tab 路由映射表**定义了四个 Tab 名称到页面路径的对应关系，用于在用户点击 TabBar 时发起 `uni.switchTab` 导航：

```ts
const tabUrlMap: Record<string, string> = {
  home: '/pages/index/index',
  star: '/pages/favorites/index',
  live: '/pages/live/index',
  user: '/pages/my/index',
}
```

`handleTabChange` 回调内置了防抖逻辑——如果点击的 Tab 就是当前激活的 Tab，直接 `return`，避免不必要的页面切换。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L6-L34)

### 主题变量注入：wd-config-provider 桥接

`tabbar.vue` 通过 `useTheme()` composable 获取响应式的 `themeVars` 对象，并传入 `wd-config-provider` 组件。这个 composable 内部从 `useSettingStore()` 读取当前主题色，计算为 wot-design-uni 需要的 `colorTheme` 格式：

```ts
// useTheme.ts
const themeVars = computed(() => ({
  colorTheme: currentThemeColor.value.primary,
}))
```

这样做的效果是：**所有被 `tabbar` 布局包裹的页面**，其内部的 wot-design-uni 组件（如 `wd-tabs`、`wd-switch`、`wd-icon` 等）都能自动继承正确的主题色，无需每个页面单独配置。而 `default` 布局不包含 `wd-config-provider`，子包页面中的 wot-design-uni 组件会使用 CSS 变量级别的默认值（由 `App.vue` 中的 `--wot-color-theme` 提供）。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L2-L4), [tabbar.vue](src/layouts/tabbar.vue#L54), [useTheme.ts](src/composables/useTheme.ts#L10-L12)

## 组件选项：跨平台样式隔离配置

两个布局文件都声明了相同的组件选项，这是 uni-app 跨平台样式兼容的必要配置：

```ts
export default {
  options: {
    addGlobalClass: true,      // 允许全局样式类穿透到组件内部
    virtualHost: true,         // 虚拟宿主节点，减少一层 DOM 包裹
    styleIsolation: 'shared',  // 样式隔离模式设为共享
  },
}
```

`virtualHost: true` 让布局组件不会在 DOM 树中产生额外的包裹节点（`<virtual-host>` 标签），避免破坏页面 CSS 布局（特别是 `flex` 和 `grid` 的直接子元素关系）。`styleIsolation: 'shared'` 确保布局组件的样式能被页面组件继承——这对于全局 CSS 变量（如 `--zy-accent`）的传递至关重要。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L43-L51), [default.vue](src/layouts/default.vue#L1-L9)

## Vite 插件编排与布局注册

布局插件在 `vite.config.ts` 中的注册顺序至关重要。`UniHelperLayouts()` 位于 `UniHelperPages()` 之后、`Uni()` 之前，确保先由 pages 插件生成路由元数据（包含 `layout` 字段），再由 layouts 插件读取这些元数据完成页面包裹，最后由 `Uni()` 插件将一切转化为 uni-app 可识别的格式：

```ts
plugins: [
  UniHelperPages({ dir: 'src/pages', subPackages: ['src/pages-sub'], ... }),
  UniHelperLayouts(),   // ← 读取 pages 插件生成的 layout 字段
  UniHelperComponents({ ... }),
  Uni(),                // ← 最终转换为 uni-app 格式
  ...
]
```

`UniHelperLayouts` 默认扫描 `src/layouts/` 目录，文件名即为布局名称：`tabbar.vue` → `tabbar` 布局，`default.vue` → `default` 布局。未声明 `layout` 的页面自动使用 `default` 布局。

Sources: [vite.config.ts](vite.config.ts#L77-L90)

## 完整数据流总结

以下是用户切换 Tab 时，从点击到渲染完成的完整数据流：

```mermaid
sequenceDiagram
    participant User as 用户
    participant TabBar as wd-tabbar (tabbar.vue)
    participant Route as uni.switchTab
    participant Page as 目标页面
    participant Layout as tabbar.vue 布局

    User->>TabBar: 点击"收藏"Tab
    TabBar->>TabBar: handleTabChange({ value: 'star' })
    Note over TabBar: value !== currentTab → 继续
    TabBar->>Route: uni.switchTab({ url: '/pages/favorites/index' })
    Route->>Page: 挂载 favorites/index 页面
    Page->>Layout: 页面内容填充到 <slot />
    Layout->>Layout: onShow 触发 → resolveTab()
    Note over Layout: route.includes('pages/favorites') → 'star'
    Layout->>TabBar: currentTab = 'star' → 高亮"收藏"项
```

**关键要点回顾**：双布局系统通过编译时 `definePage` 宏分发、运行时 `getCurrentPages` 路由感知、`wd-config-provider` 主题注入三个层次的协作，实现了"Tab 页面有导航有主题、子包页面纯净透传"的分层架构。如果你需要新增一个 Tab 页面，只需在 `definePage` 中声明 `layout: 'tabbar'` 并在 `tabbar.vue` 的 `tabUrlMap` 和 `resolveTab` 中添加对应映射即可；如果你需要新增一个普通子页面，什么都不用配置，它会自动使用 `default` 透传布局。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L6-L34), [pages.json](src/pages.json#L17-L55)

## 延伸阅读

- 布局分发依赖于编译时的路由元数据生成，详见 [uni-pages 路由体系：主包、子包与 definePage 宏的使用](16-uni-pages-lu-you-ti-xi-zhu-bao-zi-bao-yu-definepage-hong-de-shi-yong)
- 主题变量从 Store 到 CSS 变量再到组件的完整链路，详见 [CSS 变量驱动的动态主题色系统与 App.vue 同步逻辑](22-css-bian-liang-qu-dong-de-dong-tai-zhu-ti-se-xi-tong-yu-app-vue-tong-bu-luo-ji) 和 [useTheme：主题色选择弹窗与 wot-design-uni 主题变量桥接](15-usetheme-zhu-ti-se-xuan-ze-dan-chuang-yu-wot-design-uni-zhu-ti-bian-liang-qiao-jie)
- 插件注册顺序和构建管线编排，详见 [Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)
- APP 端与 H5 端的平台差异处理策略，详见 [条件编译指南：H5 与 APP-VUE 平台差异处理](24-tiao-jian-bian-yi-zhi-nan-h5-yu-app-vue-ping-tai-chai-yi-chu-li)