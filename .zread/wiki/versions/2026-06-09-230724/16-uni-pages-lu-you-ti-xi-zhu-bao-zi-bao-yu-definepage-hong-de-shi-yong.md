zplayer 的路由系统并非依赖手写 `pages.json`，而是通过 **`@uni-helper/vite-plugin-uni-pages`** 插件在 Vite 构建阶段自动扫描页面文件、收集 `definePage` 宏元数据，最终生成标准 `pages.json`。这种模式将路由配置从「集中式 JSON 编辑」转变为「页面级声明式元数据」，让每个页面拥有自己的路由定义，消除了跨文件同步的心智负担。本页将完整拆解这套体系：插件如何配置、主包与子包的目录约定、`definePage` 宏的可用字段，以及自动生成的类型声明如何为 `uni.navigateTo` 等路由调用提供编译时路径校验。

Sources: [vite.config.ts](vite.config.ts#L1-L106), [pages.config.ts](pages.config.ts#L1-L36), [src/pages.json](src/pages.json#L1-L119)

## 插件注册与全局配置

路由自动化管线由三个 Vite 插件协同工作：**`UniHelperPages`** 负责扫描页面并生成 `pages.json`，**`UniHelperLayouts`** 负责将页面匹配到布局组件，**`Uni`**（dcloudio 官方插件）负责消费最终产物。它们的注册顺序在 [vite.config.ts](vite.config.ts#L77-L83) 中至关重要——`UniHelperPages` 和 `UniHelperLayouts` 必须排在 `Uni()` 之前，因为它们需要在 dcloudio 插件读取配置之前完成 `pages.json` 的写入和布局插槽的注入。

Sources: [vite.config.ts](vite.config.ts#L69-L106)

`UniHelperPages` 的核心配置项如下表所示：

| 配置项 | 值 | 作用 |
|---|---|---|
| `dir` | `'src/pages'` | 主包页面扫描目录，该目录下的每个 `index.vue` 被识别为一个路由页面 |
| `subPackages` | `['src/pages-sub']` | 子包目录数组，每个目录作为独立分包，在 `pages.json` 中生成 `subPackages` 条目 |
| `dts` | `'src/uni-pages.d.ts'` | TypeScript 类型声明输出路径，为 `uni.navigateTo` 等路由 API 提供路径智能提示 |
| `exclude` | `['**/components/**/*.*']` | 排除组件目录中的 `.vue` 文件，避免被误识别为路由页面 |

全局路由样式（如导航栏颜色、动画参数）在 [pages.config.ts](pages.config.ts) 中通过 `defineUniPages` 统一定义。这些值会写入生成产物的 `globalStyle` 字段，作为所有页面的默认导航栏配置，可被单个页面的 `definePage.style` 覆盖：

```typescript
// pages.config.ts
export default defineUniPages({
  globalStyle: {
    navigationBarTextStyle: 'white',
    navigationBarTitleText: 'zplayer',
    navigationBarBackgroundColor: '#1a1a2e',
    backgroundColor: '#f5f5f5',
    enablePullDownRefresh: false,
    onReachBottomDistance: 50,
    animationType: 'pop-in',
    animationDuration: 300,
  },
  // ...
})
```

Sources: [pages.config.ts](pages.config.ts#L1-L36), [vite.config.ts](vite.config.ts#L77-L82)

## 主包与子包的目录约定

uni-app 的分包机制要求将页面划分为**主包**（首次加载即下载）和**子包**（按需加载），以控制小程序包体积和首屏启动速度。zplayer 的划分策略如下：

```
src/
├── pages/              ← 主包：TabBar 页面（首页、收藏、直播、我的）
│   ├── favorites/
│   │   └── index.vue
│   ├── index/
│   │   └── index.vue
│   ├── live/
│   │   └── index.vue
│   └── my/
│       └── index.vue
├── pages-sub/          ← 子包：功能页面（详情、播放、搜索、源编辑）
│   ├── detail/
│   │   └── index.vue
│   ├── player/
│   │   └── index.vue
│   ├── search/
│   │   └── index.vue
│   └── source-edit/
│       └── index.vue
```

**主包**包含四个 TabBar 页面，它们是用户启动应用后最先进触达的入口，必须随主包一起加载。`dir: 'src/pages'` 让插件自动扫描该目录。**子包**包含四个按需导航的功能页面，只有用户点击进入时才会加载。`subPackages: ['src/pages-sub']` 将该目录注册为独立分包，在生成的 `pages.json` 中产出 `subPackages: [{ root: 'pages-sub', pages: [...] }]` 结构。

这种划分的设计决策是：TabBar 页面数量固定且体积可控（属于导航入口），而功能页面可能随业务增长而膨胀（如播放器页面的依赖链较重），将它们放入子包可以避免主包体积超限。

Sources: [src/pages.json](src/pages.json#L17-L95), [vite.config.ts](vite.config.ts#L78-L81)

## definePage 宏：页面级路由元数据

`definePage` 是 `@uni-helper/vite-plugin-uni-pages` 提供的**编译时宏**，它在 Vite 转译阶段被静态提取，不会产生任何运行时代码。每个页面的 `<script setup>` 块中调用此宏来声明该页面的路由配置，插件会收集所有 `definePage` 调用并合并到最终生成的 `pages.json` 中。

### definePage 的完整参数结构

项目中存在两种 `definePage` 使用模式：

**模式一：TabBar 页面（主包）—— 带 layout 字段**

```typescript
// src/pages/index/index.vue
definePage({
  layout: 'tabbar',       // 指定使用 tabbar 布局（渲染底部 TabBar）
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',   // 自定义导航栏，隐藏原生导航栏
  },
});
```

四个主包页面（index、favorites、live、my）均声明 `layout: 'tabbar'`，这会触发 `@uni-helper/vite-plugin-uni-layouts` 插件将这些页面渲染到 [src/layouts/tabbar.vue](src/layouts/tabbar.vue) 布局的 `<slot />` 中，从而在页面底部自动注入自定义 TabBar 组件。所有主包页面的 `navigationStyle` 均设为 `'custom'`，配合 CSS 变量体系实现完全自定义的页面头部区域。

Sources: [src/pages/index/index.vue](src/pages/index/index.vue#L89-L95), [src/pages/live/index.vue](src/pages/live/index.vue#L21-L27), [src/pages/my/index.vue](src/pages/my/index.vue#L105-L111), [src/pages/favorites/index.vue](src/pages/favorites/index.vue#L66-L72)

**模式二：功能页面（子包）—— 仅 style 字段**

```typescript
// src/pages-sub/detail/index.vue
definePage({
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
});
```

子包页面不声明 `layout` 字段，因此使用默认布局（[src/layouts/default.vue](src/layouts/default.vue)），该布局仅包含 `<slot />` 透传，不做任何 UI 包裹。这是因为子包页面（播放器、搜索、详情、源编辑）不需要底部 TabBar，它们通过 `uni.navigateTo` 进入，通过 `uni.navigateBack` 返回。

Sources: [src/pages-sub/detail/index.vue](src/pages-sub/detail/index.vue#L3-L8), [src/pages-sub/search/index.vue](src/pages-sub/search/index.vue#L3-L8), [src/pages-sub/source-edit/index.vue](src/pages-sub/source-edit/index.vue#L3-L8)

### definePage 参数与 pages.json 字段的映射关系

| `definePage` 字段 | 生成到 `pages.json` 的位置 | 作用 |
|---|---|---|
| `style.navigationBarTitleText` | `pages[].style.navigationBarTitleText` | 导航栏标题文字，空字符串表示不显示原生标题 |
| `style.navigationStyle` | `pages[].style.navigationStyle` | `'custom'` 表示自定义导航栏（隐藏原生导航栏） |
| `layout` | `pages[].layout` | 布局名称，由 `uni-layouts` 插件消费，不写入 uni-app 原生字段 |
| _(自动)_ | `pages[].path` | 由插件从文件路径自动推导，如 `pages/index/index` |
| _(自动)_ | `pages[].type` | 由插件自动标注，首页为 `'home'`，其余为 `'page'` |

Sources: [src/pages.json](src/pages.json#L17-L95)

## 自动生成产物解析

插件运行后会产生两份关键产物：**`src/pages.json`**（路由配置）和 **`src/uni-pages.d.ts`**（TypeScript 类型声明）。

### pages.json 的生成结构

生成的 `pages.json` 将主包页面置于 `pages` 数组，子包页面置于 `subPackages` 数组。以下用 Mermaid 图展示整体结构关系：

```mermaid
graph TD
    A["pages.config.ts<br/>defineUniPages({ globalStyle, tabBar })"] -->|提供全局配置| G["pages.json"]
    B["src/pages/**/*.vue<br/>definePage({ layout: 'tabbar' })"] -->|主包页面元数据| G
    C["src/pages-sub/**/*.vue<br/>definePage({ style: {...} })"] -->|子包页面元数据| G
    G --> D["pages[] 数组<br/>主包4个TabBar页面"]
    G --> E["subPackages[] 数组<br/>子包4个功能页面"]
    G --> F["tabBar.list[] 数组<br/>TabBar路径声明"]
    
    style A fill:#e8a83822,stroke:#e8a838
    style B fill:#4ade8022,stroke:#4ade80
    style C fill:#60a5fa22,stroke:#60a5fa
    style G fill:#f871cc22,stroke:#f871cc
```

注意 `tabBar` 配置中的 `custom: true` 和 `height: '0'` 两个关键字段：`custom: true` 告知 uni-app 使用自定义 TabBar 而非原生渲染，`height: '0'` 将原生 TabBar 容器高度设为 0，根除 APP 端原生容器可能出现的「白色占位」问题。实际渲染的 TabBar 来自 `tabbar` 布局组件中的 `wd-tabbar` 组件。

Sources: [pages.config.ts](pages.config.ts#L14-L29), [src/pages.json](src/pages.json#L96-L118)

### TypeScript 类型声明：路径安全的路由调用

插件自动生成的 [src/uni-pages.d.ts](src/uni-pages.d.ts) 为所有路由路径定义了联合类型 `_LocationUrl`，并通过接口扩展 `Uni` 对象的路由方法签名：

```typescript
// 自动生成的类型声明（简化）
type _LocationUrl =
  | "/pages/index/index"
  | "/pages/favorites/index"
  | "/pages/live/index"
  | "/pages/my/index"
  | "/pages-sub/detail/index"
  | "/pages-sub/player/index"
  | "/pages-sub/search/index"
  | "/pages-sub/source-edit/index";

interface SwitchTabOptions {
  url: "/pages/index/index" | "/pages/favorites/index" | "/pages/live/index" | "/pages/my/index"
}
```

这意味着在 TypeScript 项目中，当你调用 `uni.navigateTo({ url: '/pages-sub/detail/index' })` 时，IDE 会自动补全所有合法路径；如果拼写错误或输入不存在的路径，编译时即会报错。`SwitchTabOptions` 进一步将 `url` 限定为仅四个 TabBar 页面路径，确保开发者不会误将非 TabBar 页面传给 `uni.switchTab`。

Sources: [src/uni-pages.d.ts](src/uni-pages.d.ts#L1-L37)

## 页面间的导航调用模式

zplayer 中存在两种路由跳转 API 的使用场景，分别对应主包 TabBar 页面和子包功能页面：

| API | 适用场景 | 示例调用 |
|---|---|---|
| `uni.switchTab` | 跳转到 TabBar 页面（关闭其他所有非 TabBar 页面） | `uni.switchTab({ url: '/pages/my/index' })` |
| `uni.navigateTo` | 跳转到子包功能页面（保留当前页面，可 navigateBack 返回） | `uni.navigateTo({ url: '/pages-sub/detail/index?id=xxx' })` |
| `uni.navigateBack` | 返回上一级页面（从子包页面退出） | 播放器页面的 `goBack()` 函数 |

关键约定：**子包页面的完整路径以 `/pages-sub/` 开头**。这是因为 `subPackages` 的 `root` 字段为 `"pages-sub"`，uni-app 在运行时会将该前缀与子包内的相对路径拼接，形成完整的路由地址。开发者在编写 `uni.navigateTo` 调用时必须使用完整路径，而非子包内部的相对路径。

Sources: [src/pages/index/index.vue](src/pages/index/index.vue#L138-L143), [src/pages/favorites/index.vue](src/pages-favorites/index.vue#L84-L114), [src/pages/my/index.vue](src/pages/my/index.vue#L129-L131)

## 从源码到产物的完整工作流

以下流程图展示了从开发者编写页面组件到最终生成可运行路由配置的完整链路：

```mermaid
flowchart LR
    A["开发者编写<br/>xxx/index.vue"] -->|"在 &lt;script setup&gt; 中<br/>调用 definePage({...})"| B["Vite 转译阶段"]
    B -->|"UniHelperPages<br/>静态提取 definePage 参数"| C["合并 pages.config.ts<br/>全局配置"]
    C -->|"计算 path、合并 style"| D["写入 src/pages.json"]
    D -->|"同时生成"| E["写入 src/uni-pages.d.ts"]
    C -->|"layout 字段传递"| F["UniHelperLayouts<br/>匹配布局组件"]
    F -->|"tabbar 页面 → tabbar.vue<br/>其他页面 → default.vue"| G["注入布局包裹逻辑"]
    D --> H["Uni 插件消费<br/>pages.json"]
    G --> H
    H --> I["构建产物"]
```

1. **编写阶段**：开发者在页面组件的 `<script setup>` 顶部调用 `definePage`，声明该页面的 `style`、`layout` 等元数据
2. **提取阶段**：`UniHelperPages` 在 Vite 转译时静态分析 `definePage` 调用，提取参数对象
3. **合并阶段**：将提取到的页面元数据与 `pages.config.ts` 中的全局配置合并，根据文件路径自动推导 `path` 字段
4. **输出阶段**：生成 `src/pages.json`（路由配置）和 `src/uni-pages.d.ts`（类型声明）
5. **布局阶段**：`UniHelperLayouts` 根据 `layout` 字段将页面与布局组件关联
6. **消费阶段**：`@dcloudio/vite-plugin-uni` 读取最终的 `pages.json` 完成构建

Sources: [vite.config.ts](vite.config.ts#L73-L91), [src/pages.json](src/pages.json#L1-L119), [src/uni-pages.d.ts](src/uni-pages.d.ts#L1-L37)

## 延伸阅读

- 路由与布局紧密耦合——`definePage` 中的 `layout` 字段决定了页面被哪个布局组件包裹，详见 [双布局系统：自定义 TabBar 布局与默认透传布局](17-shuang-bu-ju-xi-tong-zi-ding-yi-tabbar-bu-ju-yu-mo-ren-tou-chuan-bu-ju)
- 页面导航的跳转目标和参数传递逻辑在各页面实现中体现，详见 [首页：多 Tab 分类加载、z-paging 分页与骨架屏](18-shou-ye-duo-tab-fen-lei-jia-zai-z-paging-fen-ye-yu-gu-jia-ping) 和 [影视详情页：播放线路切换、历史续播定位与收藏联动](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong)
- 整个 Vite 插件链的完整编排逻辑见 [Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)