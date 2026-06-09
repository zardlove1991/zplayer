本文系统梳理 zplayer 项目中处理 H5（浏览器）与 APP-VUE（原生壳 + WebView）平台差异的全部策略。uni-app 的条件编译机制允许在**编译期**裁剪非目标平台代码，实现零运行时开销的跨平台适配；同时，项目中也存在少量基于运行时环境检测的动态分支。文档按"机制原理 → 项目实战模式 → 各模块差异速查"的结构组织，帮助开发者快速识别新增功能中可能需要引入条件编译的场景。

Sources: [CLAUDE.md](CLAUDE.md#L69-L89)

## 条件编译机制原理

uni-app 的条件编译以**注释形式**嵌入源码，构建管线在词法分析阶段识别 `#ifdef` / `#ifndef` / `#endif` 标记，将非当前平台的代码块**整段剔除**，不会进入最终产物。这意味着被裁剪的代码不会增加包体积，也不会产生任何运行时开销。

**语法形式因位置而异**：在 `<template>` 中使用 HTML 注释语法 `<!-- #ifdef PLATFORM -->`，在 `<script>` 和 `<style>` 中使用单行注释语法 `// #ifdef PLATFORM`。平台标识符支持 `H5`、`APP-VUE`、`APP-PLUS`（App 通用，包含 Vue 和 NVUE）、`APP-NVUE` 等值，并用 `||` 表示"或"关系。

Sources: [CLAUDE.md](CLAUDE.md#L71-L83)

### 编译期 vs 运行时：两种平台适配策略

项目采用两种互补的平台适配策略，各有适用场景：

| 维度 | 编译期 `#ifdef` | 运行时环境检测 |
|------|-----------------|---------------|
| **机制** | 构建管线直接剔除非目标平台代码 | 代码运行时通过 `typeof window` 等判断 |
| **产物影响** | 零开销——非目标平台代码完全不存在 | 两套分支代码均打包进产物 |
| **适用场景** | API 不可替代（如 `plus.android`）、组件属性差异 | 简单布尔开关（如是否需要代理） |
| **调试体验** | 需在对应平台运行才能看到效果 | 任一平台均可调试全部分支 |

项目中的分布：**编译期条件编译**出现在模板、脚本和样式中，覆盖视频渲染、文件选择、TabBar 管控等核心差异点；**运行时检测**仅用于 HTTP 层的 CORS 代理判断——因为代理 URL 的拼接是一个纯粹的字符串操作，且 H5 的 `window` 对象在 APP 端完全不可用，运行时检测不会引入额外风险。

Sources: [http.ts](src/api/http.ts#L15-L22), [player/index.vue](src/pages-sub/player/index.vue#L6-L47)

## 项目实战中的条件编译模式

以下按模块逐项展示项目中实际使用的条件编译场景及其设计意图。

### 模式一：模板层组件属性分歧——播放器渲染模式

播放器页面是条件编译最密集的位置。H5 和 APP-VUE 对 `yingbing-video` 组件的 `render-type` 属性要求不同：H5 使用 `web`（基于 iframe 加载内部 HTML 播放器），APP-VUE 使用 `renderjs`（通过 uni-app 的 renderjs 机制在 WebView 层直接操作 DOM）。两种模式在组件实例化时就已分叉，无法通过动态 prop 切换，因此必须在模板层面用 `#ifdef` 生成两个独立的组件实例。

```html
<!-- #ifdef H5 -->
<yb-video render-type="web" ... />
<!-- #endif -->
<!-- #ifdef APP-VUE -->
<yb-video render-type="renderjs" ... />
<!-- #endif -->
```

这一分歧的根源在于 iOS 的 WKWebView 对 iframe 同源策略的严格限制。`renderjs` 模式通过 `plus.webview` 在原生层创建独立 WebView，绕过 iframe 的跨域约束；H5 平台没有 `plus` 对象，只能走 iframe 方案。值得注意的是，两个分支的其余属性（`src`、`type`、`initial-time`、`muted` 等）完全一致，只有 `render-type` 不同——这是典型的"单属性分歧"模式。

Sources: [player/index.vue](src/pages-sub/player/index.vue#L6-L47), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L3-L14)

### 模式二：脚本层 API 不可替代——TabBar 原生容器管控

uni-app 的原生 TabBar 在 APP 端由原生渲染层绘制，独立于 WebView。项目通过 `pages.config.ts` 配置 `tabBar: { custom: true, height: '0' }` 实现自定义 TabBar，但 APP 端的原生 TabBar 容器仍然存在，会以白色占位条的形式出现。两个位置需要条件编译来管控这个原生容器：

**隐藏原生 TabBar**——在 `tabbar.vue` 布局的 `onMounted` 中：

```ts
onMounted(() => {
  // #ifdef APP-PLUS
  uni.hideTabBar()
  // #endif
})
```

**同步原生 TabBar 背景色**——在 `App.vue` 中，当主题色变更时同步原生 TabBar 的背景色，避免白底与页面底色冲突：

```ts
function syncNativeTabBarStyle() {
  // #ifdef APP-VUE
  try {
    uni.setTabBarStyle({ backgroundColor: '#f5f5f5' })
  } catch {}
  // #endif
}
```

两处使用不同的平台标识符：`APP-PLUS` 包含 APP-VUE 和 APP-NVUE，用于隐藏操作；`APP-VUE` 仅针对 Vue 渲染模式，用于样式同步。这体现了平台标识符的精确选择策略——尽量收窄范围，避免对 NVUE 等未使用模式产生副作用。

Sources: [tabbar.vue](src/layouts/tabbar.vue#L37-L40), [App.vue](src/App.vue#L33-L41), [pages.config.ts](pages.config.ts#L15-L29)

### 模式三：脚本层平台 API 完全不同——文件导入

数据源编辑页的"从文件导入"功能在两个平台上使用了**完全不同的 API 体系**，是项目中条件编译最复杂的单点：

```ts
function importJson() {
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async (e: any) => {
    const file = e.target.files[0]
    if (!file) return
    handleImport(JSON.parse(await file.text()))
  }
  input.click()
  // #endif

  // #ifdef APP-VUE
  // 使用 Native.js 调用 Android 系统文件选择器
  const Intent = plus.android.importClass('android.content.Intent')
  const mainActivity = plus.android.runtimeMainActivity()
  // ... 完整的 Intent + ContentResolver 读取流程
  // #endif

  // #ifndef H5 || APP-VUE
  showImportSheet.value = true  // 其他平台回退到粘贴导入
  // #endif
}
```

H5 端直接使用浏览器 DOM API `document.createElement('input')` 触发文件选择对话框；APP 端则通过 `plus.android.importClass` 桥接 Android 原生 `Intent.ACTION_GET_CONTENT` 打开系统文件选择器，再通过 `ContentResolver` + `BufferedReader` 读取文件内容。两个分支共享同一个 `handleImport()` 数据处理函数，但获取文件内容的方式完全不同。第三分支 `#ifndef H5 || APP-VUE` 作为兜底，为未来可能支持的小程序等平台提供粘贴导入方案。

Sources: [source-edit/index.vue](src/pages-sub/source-edit/index.vue#L117-L185)

### 模式四：运行时环境检测——CORS 代理

HTTP 封装层采用运行时检测而非条件编译，原因是代理逻辑的本质是一个简单的 URL 前缀判断，且判断条件（`typeof window`）在 APP 端始终为 `false`，不会产生歧义：

```ts
const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'

function proxyUrl(url: string): string {
  if (isH5 && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}
```

配套的 Vite 开发服务器中间件 `corsProxyPlugin()` 拦截 `/__proxy/` 路径，将请求转发到目标 URL 并注入 CORS 头。这一中间件只在 H5 开发模式下生效，APP 端直接请求远端服务器，无需代理。`proxyResourceUrl()` 函数将同样的代理逻辑扩展到图片、视频等资源 URL，确保 `FilmCard` 和详情页的封面图在 H5 端也能绕过 CORS。

Sources: [http.ts](src/api/http.ts#L15-L32), [vite.config.ts](vite.config.ts#L12-L49)

### 模式五：架构级绕过——CSS background-image 统一渲染路径

`FilmCard` 组件使用 CSS `background-image` 而非 uni-app 的 `<image>` 标签渲染海报图。这不是条件编译，而是一种**更高层级的平台差异消解策略**：通过选择一个在两端行为完全一致的渲染路径，从根本上消除对条件编译的需求。

在 APP-VUE 平台上，uni-app 的 `<image>` 标签会走原生渲染管线（通过 native 层绘制图片），其缓存策略、加载动画、错误处理与 H5 端的 `<img>` 标签存在微妙差异；而 `background-image` 在两端都通过 WebView 的 CSS 引擎渲染，行为完全统一。项目注释中明确标注了这一设计意图。

Sources: [FilmCard.vue](src/components/FilmCard.vue#L43-L54)

### 模式六：yingbing-video 模块内的深层条件编译

第三方视频组件 `yingbing-video` 内部包含大量条件编译，是项目中条件编译密度最高的文件。以下是关键的差异点归纳：

| 差异点 | H5 | APP-VUE | APP-NVUE |
|--------|----|---------|----------|
| **渲染容器** | `r-iframe`（iframe） | `r-video`（renderjs）或 `r-iframe` | `<web-view>`（原生） |
| **webSrc 默认值** | 基于 `window.location.origin` 拼接 | 相对路径 `'.' + path` | 绝对路径 `path` |
| **renderType 默认值** | `'web'` | iOS 为 `'renderjs'`，Android 为 `'web'` | `'web'`（仅此选项） |
| **消息解析** | `e.data` 结构扁平化处理 | 同 H5 | `e.detail.data` 数组遍历 |
| **全屏控制** | CSS 模拟全屏 | `plus.navigator.setFullscreen()` 原生全屏 | `plus.navigator` 原生全屏 |
| **手势：亮度/音量** | 禁用（`disableLight: true`） | 通过 `uni.getScreenBrightness` / `plus.device.setVolume` 实现 | 同 APP-VUE |
| **本地文件路径** | `window.location.origin + path` | `plus.io.convertLocalFileSystemURL()` | 直接使用路径 |
| **evalJS 调用** | renderjs 模式直接调用方法，iframe 模式注入 JS | 同 H5 | `webview.evalJS()` |

这些差异在组件库内部封装，对外暴露的 API（`play()`、`pause()`、`seek()`、`setVideo()` 等）在所有平台上行为一致。zplayer 的播放器页面只需处理 `render-type` 这一个分歧点，其余差异由组件库自行消化。

Sources: [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L3-L14), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L19-L26), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L30-L46), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L257-L265), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L443-L458), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L474-L489), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L724-L756)

## 平台差异全景速查表

下表汇总项目中所有涉及 H5 与 APP-VUE 差异的位置，便于快速定位和排查问题。

| 模块 | 文件 | 差异类型 | H5 行为 | APP-VUE 行为 |
|------|------|---------|---------|-------------|
| 播放器 | `player/index.vue` | `#ifdef` 模板 | `render-type="web"` | `render-type="renderjs"` |
| TabBar 布局 | `tabbar.vue` | `#ifdef` 脚本 | 无操作 | `uni.hideTabBar()` |
| TabBar 样式 | `App.vue` | `#ifdef` 脚本 | 无操作 | `uni.setTabBarStyle()` |
| 文件导入 | `source-edit/index.vue` | `#ifdef` 脚本 | DOM `<input>` | Native.js Intent |
| HTTP 请求 | `api/http.ts` | 运行时检测 | `/__proxy/` CORS 代理 | 直接请求 |
| 图片渲染 | `FilmCard.vue` | 架构绕过 | `background-image` | `background-image`（一致） |
| 视频组件 | `yingbing-video/*` | `#ifdef` 多层 | iframe + web 渲染 | renderjs + 原生桥接 |
| 主题同步 | `App.vue` | 共用逻辑 | `document.documentElement` 操作 CSS 变量 | 同 H5（WebView 内一致） |

Sources: [player/index.vue](src/pages-sub/player/index.vue#L6-L47), [tabbar.vue](src/layouts/tabbar.vue#L37-L40), [App.vue](src/App.vue#L14-L41), [http.ts](src/api/http.ts#L15-L32), [FilmCard.vue](src/components/FilmCard.vue#L43-L54)

## 条件编译决策流程

当需要新增跨平台功能时，按以下决策树判断应采用哪种适配策略：

```mermaid
flowchart TD
    A[新增跨平台功能] --> B{两端 API 是否完全不同？}
    B -- 是 --> C[使用 #ifdef 编译期分支]
    B -- 否 --> D{差异是否可简化为布尔判断？}
    D -- 是 --> E[考虑运行时检测]
    D -- 否 --> F{能否选择统一渲染路径？}
    F -- 是 --> G[架构级绕过，无需条件编译]
    F -- 否 --> C
    C --> H{涉及模板还是脚本？}
    H -- 模板 --> I["<!-- #ifdef H5 --> ... <!-- #endif -->"]
    H -- 脚本 --> J["// #ifdef H5 ... // #endif"]
    E --> K["typeof window !== 'undefined'"]
    G --> L[如 FilmCard 的 background-image 策略]
```

**核心原则**：优先选择**架构级绕过**（消除差异），其次选择**编译期分支**（零运行时开销），最后才考虑**运行时检测**（代码量最少但两端代码均打包）。当两个平台的 API 体系完全不可互换时（如 `document.createElement` vs `plus.android.importClass`），`#ifdef` 是唯一正确选择。

Sources: [CLAUDE.md](CLAUDE.md#L69-L89)

## 新增功能时的检查清单

在为 zplayer 添加新功能时，需逐一排查以下平台敏感点：

1. **网络请求**：所有外部 URL 在 H5 端需走 `/__proxy/` 代理。通过 `http()` 函数或 `proxyResourceUrl()` 发出的请求已自动处理，无需手动判断。
2. **DOM 操作**：`document`、`window` 等浏览器原生对象在 APP 端的 JS 上下文中可能存在（因为 WebView 环境），但 `document.createElement` 等操作在 renderjs 模块之外的行为不可预测。涉及 DOM 操作的功能应包裹在 `#ifdef H5` 中。
3. **原生 API 调用**：`plus.android`、`plus.io`、`uni.setTabBarStyle` 等仅在 APP 端可用。调用前需用 `#ifdef APP-PLUS` 或 `#ifdef APP-VUE` 保护。
4. **图片渲染**：需要跨平台一致行为的图片展示，优先使用 CSS `background-image` 而非 `<image>` 标签。
5. **视频播放**：所有视频播放必须通过 `yingbing-video` 组件，并在模板中使用 `#ifdef` 分别设置 `render-type`。

Sources: [http.ts](src/api/http.ts#L15-L32), [FilmCard.vue](src/components/FilmCard.vue#L43-L54), [player/index.vue](src/pages-sub/player/index.vue#L6-L47)

## 延伸阅读

- [FilmCard 图片渲染：CSS background-image 统一 webview 渲染路径](25-filmcard-tu-pian-xuan-ran-css-background-image-tong-webview-xuan-ran-lu-jing) — 深入解析架构级绕过策略的设计动机与实现细节
- [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian) — 代理中间件的完整实现与 Vite 插件集成
- [播放器页面：视频类型探测、HLS 静音策略与进度保存机制](20-bo-fang-qi-ye-mian-shi-pin-lei-xing-tan-ce-hls-jing-yin-ce-lue-yu-jin-du-bao-cun-ji-zhi) — 播放器条件编译的上下文与完整播放流程
- [双布局系统：自定义 TabBar 布局与默认透传布局](17-shuang-bu-ju-xi-tong-zi-ding-yi-tabbar-bu-ju-yu-mo-ren-tou-chuan-bu-ju) — TabBar 条件编译的布局层上下文