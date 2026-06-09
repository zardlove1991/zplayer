FilmCard 是 zplayer 中出现频率最高的组件——首页多 Tab 列表、搜索结果页均通过它渲染影视海报。在跨平台场景下，图片加载看似简单，实际暗藏 uni-app APP-VUE 平台 `<image>` 组件的 native 渲染路径与 webview 渲染路径的分野。本文剖析 FilmCard 为何放弃 `<image>`、改用 CSS `background-image`，以及这一决策带来的渲染行为统一与边界取舍。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L1-L106), [FilmGrid.vue](src/components/FilmGrid.vue#L1-L22)

## 问题根源：uni-app `<image>` 的双渲染路径

uni-app 的 `<image>` 组件在不同平台有截然不同的底层实现。**H5 平台**上 `<image>` 最终编译为标准 `<img>` 标签，由浏览器引擎统一处理网络请求、CORS 策略和缓存；而 **APP-VUE 平台**上 `<image>` 走的是原生渲染路径——uni-app 运行时将图片 URL 交给原生图片组件加载，绕过了 webview 的网络栈。这种分叉导致两个平台对同一 URL 的请求行为不一致：原生组件不经过 webview 的 CORS 代理中间件，也不遵循 Vite dev server 的 `/__proxy/` 拦截规则，在开发阶段和特定部署环境下可能出现图片加载失败而 H5 端正常的情况。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L43-L44), [http.ts](src/api/http.ts#L15-L32)

## 架构决策：CSS background-image 的统一路径

FilmCard 的解决方案简洁而精确——用一个普通 `<view>` 容器配合 CSS `background-image` 代替 `<image>` 组件。源码中的注释直接点明了意图：

> 用 CSS background-image 强制走 webview 渲染，绕开 uni-app APP-VUE 平台 `<image>` 的 native 渲染路径。H5 平台 background-image 跟 `<img>` 行为完全一致；APP-VUE 平台也走 webview，跨平台行为统一。

这个决策的核心洞察在于：**CSS `background-image` 在 APP-VUE 平台上仍然由 webview 引擎解析和加载**，而非委托给原生图片组件。这意味着 `proxyResourceUrl()` 生成的代理 URL 在所有平台都会走同一条网络请求通路，消除了因渲染引擎差异导致的加载不一致。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L3-L6), [FilmCard.vue](src/components/FilmCard.vue#L43-L54)

## 渲染路径对比

下表展示了项目中三种图片渲染方式的平台行为差异：

| 渲染方式 | 使用位置 | H5 底层 | APP-VUE 底层 | 是否经过 CORS 代理 | 懒加载 |
|---|---|---|---|---|---|
| `CSS background-image` | FilmCard 海报（首页/搜索） | `<img>` via CSS | webview 图片加载 | ✅ | ❌ |
| `<image>` + `lazy-load` | 收藏/历史列表 | `<img>` + IntersectionObserver | 原生图片组件 | ❌（原生） | ✅ |
| `<image>` + `mode` | 详情页 Hero 海报 | `<img>` + object-fit | 原生图片组件 | ❌（原生） | ❌ |

**为什么详情页和收藏页仍然使用 `<image>`？** 这些场景的图片 URL 已经是完整的远程地址，在 APP 端原生加载不会有 CORS 问题（原生请求不受浏览器同源策略限制）。而 FilmCard 出现在首页列表中，数量多、URL 来源广泛，统一走代理路径是最稳妥的选择。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L3-L6), [detail/index.vue](src/pages-sub/detail/index.vue#L217), [favorites/index.vue](src/pages/favorites/index.vue#L23)

## 实现细节：从数据模型到视觉输出

### 数据流入

FilmCard 接收一个 `CmsVideo` 类型的 prop，其中 `pic` 字段是可选的海报图片 URL。模板通过三元判断决定是否设置 `background-image`：

```html
<view
  class="poster"
  :style="film.pic ? { backgroundImage: `url(${proxyResourceUrl(film.pic)})` } : {}"
>
```

当 `film.pic` 为空字符串或 `undefined` 时，`poster` 容器不设置任何背景图，而是显示 `poster-fallback` 子元素中的占位图标，保证视觉空态的一致性。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L3-L9), [types.ts](src/adapters/types.ts#L6-L18)

### proxyResourceUrl 的跨平台代理逻辑

`proxyResourceUrl` 是通过 `unplugin-auto-import` 自动注入到模板的全局函数，定义在 `src/api/http.ts` 中。其逻辑极其精简：

```
H5 环境  →  外部 URL 添加 /__proxy/ 前缀（绕过 CORS）
APP 环境 →  原样返回 URL（原生请求无 CORS 限制）
空值     →  返回空字符串
```

判断平台的方式是通过 `typeof window !== 'undefined' && typeof document !== 'undefined'`——在 APP-VUE 的 webview 中这段代码实际也会执行，但 APP 端的图片请求不走浏览器网络栈（当使用 `<image>` 时），这正是 FilmCard 放弃 `<image>` 的根本原因。

Sources: [http.ts](src/api/http.ts#L15-L32), [vite.config.ts](vite.config.ts#L91-L102), [auto-imports.d.ts](src/auto-imports.d.ts#L110)

### poster 容器的 CSS 架构

`.poster` 的样式设计体现了"纯 CSS 完成图片展示"的完整思路：

| 属性 | 值 | 作用 |
|---|---|---|
| `aspect-ratio` | `2 / 3` | 固定海报宽高比，不依赖图片原始尺寸 |
| `background-size` | `cover` | 等比裁剪填满容器，无留白 |
| `background-position` | `center` | 居中裁剪，海报主体通常在画面中央 |
| `background-repeat` | `no-repeat` | 防止小图重复平铺 |
| `background-color` | `var(--zy-bg-card-hover)` | 图片加载前的占位底色 |

`aspect-ratio: 2 / 3` 是关键属性——它让容器在宽度由父级 grid 布局决定的情况下，自动按 2:3 比例计算高度，无需 JavaScript 干预，也无需知道图片的实际尺寸。这是 `<image>` 组件的 `mode="aspectFill"` 在纯 CSS 中的等价实现。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L45-L54)

## 叠加层系统：fallback、渐变与 badge

poster 容器内有三层绝对定位的叠加子元素，各自承担独立的视觉职责：

```mermaid
graph TB
    A[".poster 容器<br/>background-image + aspect-ratio 2/3"] --> B["poster-fallback<br/>无图时显示占位图标"]
    A --> C["poster-fade<br/>底部线性渐变遮罩"]
    A --> D["badge<br/>右下角集数/更新标签"]
    
    style A fill:#e8f4f8,stroke:#2196F3
    style B fill:#fff3e0,stroke:#FF9800
    style C fill:#f3e5f5,stroke:#9C27B0
    style D fill:#e8f5e9,stroke:#4CAF50
```

**poster-fallback** 仅在 `film.pic` 为空时渲染，使用 `inset: 0` 铺满容器，居中显示一个 `photo` 图标，颜色取自 `--zy-text-dim` 主题变量。**poster-fade** 始终渲染，从底部 50% 区域由透明过渡到半透明白色，为 badge 文字提供可读性保障。**badge** 显示 `film.last`（通常为"更新至第X集"之类的文本），定位在右下角，文本溢出时单行省略。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L7-L11), [FilmCard.vue](src/components/FilmCard.vue#L56-L88)

## 使用场景与性能考量

FilmCard 通过两种方式被消费：**FilmGrid 组件封装**（首页通过 `FilmGrid` 的 grid 布局渲染，支持自定义列数）和**直接使用**（搜索页自行定义 grid 布局后直接 `v-for` 渲染）。首页单屏通常渲染 9-12 张 FilmCard，搜索页随分页递增。

`background-image` 方案的一个明确代价是**没有原生懒加载能力**。uni-app 的 `<image>` 组件提供 `lazy-load` 属性，依赖原生平台的 IntersectionObserver 优化视口外图片的加载时机；而 CSS `background-image` 在元素进入 DOM 时即触发请求。在当前场景下这个代价可接受——首页和搜索页都使用了 z-paging 的虚拟列表能力，视口外的 FilmCard 并不会被渲染到 DOM 中，z-paging 的按需加载机制从架构层面替代了图片级懒加载。

Sources: [FilmGrid.vue](src/components/FilmGrid.vue#L10-L14), [search/index.vue](src/pages-sub/search/index.vue#L82-L84), [index/index.vue](src/pages/index/index.vue#L60-L62)

## 与其他页面图片策略的协作关系

项目中并非所有图片都适合使用 `background-image`。详情页 Hero 区域的海报使用 `<image mode="aspectFill">` 是合理的——它是单张大图，需要原生渲染的流畅度和内存管理；收藏/历史列表使用 `<image lazy-load>` 则是利用原生懒加载优化长列表性能。FilmCard 选择 `background-image` 是**针对其自身高频、列表化、URL 来源不可控**的特点所做的精准权衡，而非全项目的通用规范。

Sources: [detail/index.vue](src/pages-sub/detail/index.vue#L217), [favorites/index.vue](src/pages/favorites/index.vue#L23)

## 延伸阅读

- [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian)——理解 `proxyResourceUrl` 和 `/__proxy/` 中间件的完整实现
- [条件编译指南：H5 与 APP-VUE 平台差异处理](24-tiao-jian-bian-yi-zhi-nan-h5-yu-app-vue-ping-tai-chai-yi-chu-li)——项目中其他跨平台差异的通用处理模式
- [首页：多 Tab 分类加载、z-paging 分页与骨架屏](18-shou-ye-duo-tab-fen-lei-jia-zai-z-paging-fen-ye-yu-gu-jia-ping)——FilmCard 在首页 z-paging 分页架构中的集成方式