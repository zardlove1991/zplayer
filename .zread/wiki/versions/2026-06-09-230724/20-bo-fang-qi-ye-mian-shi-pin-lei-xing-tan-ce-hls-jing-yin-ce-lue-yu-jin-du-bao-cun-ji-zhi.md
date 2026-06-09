播放器页面（`/pages-sub/player/index`）是 zplayer 视频消费链路的终端环节，承接从[影视详情页](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong)传入的播放参数，完成**视频类型探测 → 解析地址 → 播放控制 → 进度持久化**的完整闭环。该页面基于第三方 uni-app 视频组件 `yingbing-video`，通过 iframe/renderjs 双渲染路径实现跨平台兼容，同时在业务层构建了一套针对 HLS 流的特殊静音策略和基于三元组去重的细粒度进度保存机制。

Sources: [index.vue](src/pages-sub/player/index.vue#L1-L552)

## 页面入口与参数传递

播放器页面通过 `uni.navigateTo` 从详情页接收以下 URL 查询参数，全部编码后拼接到 `/pages-sub/player/index?` 路径中：

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 影视条目 ID，用于历史记录的查找键 |
| `name` | `string`（URL-encoded） | 影视名称，展示在播放器标题栏和信息面板 |
| `pic` | `string`（URL-encoded） | 海报图片 URL，用于信息面板缩略图 |
| `flag` | `string`（URL-encoded） | 播放线路标识（如 `bfzym3u8`），适配器用于路由到正确的解析接口 |
| `index` | `number` | 当前选中集数索引（从 0 开始） |
| `urls` | `string`（JSON + URL-encoded） | 完整播放地址数组的 JSON 序列化，格式为 `["第1集$url1", "第2集$url2"]` |

在 `onLoad` 生命周期中，页面解析这些参数并初始化响应式状态。对于集数名称，采用 `$` 分隔符的约定——如果 URL 条目包含 `$`，则 `$` 前为集数名称、`$` 后为实际播放地址；否则集数名称按 `第N集` 格式自动生成。页面加载完成后，立即通过 `historyStore.getProgress()` 查询该集是否有已保存的播放进度（阈值 5 秒，避免极短暂的残留进度触发续播），并以该进度值调用 `resolveAndPlay()` 启动播放。

Sources: [index.vue](src/pages-sub/player/index.vue#L103-L187), [detail/index.vue](src/pages-sub/detail/index.vue#L116-L130)

## 视频类型探测：两级识别策略

`detectVideoType()` 函数采用**快速路径 + 回退探测**的两级策略来判定视频流类型，返回值为 `hls`、`flv`、`video` 三种之一，直接映射到 `yingbing-video` 组件的 `type` prop：

```mermaid
flowchart TD
    A["detectVideoType(url)"] --> B{"URL 扩展名匹配？"}
    B -->|".m3u8"| C["return 'hls'"]
    B -->|".flv"| D["return 'flv'"]
    B -->|".mp4/.webm/.mkv/.ogg"| E["return 'video'"]
    B -->|"无明确扩展名"| F["HEAD 请求探测"]
    F --> G["/proxy/ + encodeURIComponent(url)"]
    G --> H{"Content-Type 分析"}
    H -->|"mpegurl / m3u8"| C
    H -->|"flv"| D
    H -->|"video/ / octet-stream"| E
    H -->|"异常或未知"| E
```

**第一级：URL 模式匹配**（同步，零延迟）。通过 `String.includes()` 和正则表达式检查 URL 中的扩展名关键字。由于 CMS 采集站返回的直链地址通常具有明确的扩展名（`.m3u8`、`.mp4`、`.flv`），第一级即可覆盖大多数场景。

**第二级：HTTP HEAD 探测**（异步）。当 URL 不携带可识别的扩展名时——这通常发生在解析接口返回动态转码地址或 CDN 中转链接时——函数通过 `/__proxy/` CORS 代理中间件发送 HEAD 请求，读取 `Content-Type` 响应头进行判定。HEAD 方法只获取头部而不下载正文，确保探测开销极小。`catch {}` 空异常块意味着网络失败时静默降级为 `'video'` 类型，由 `yingbing-video` 内部的自动检测兜底。

这套两级策略的核心动机是：`yingbing-video` 的 `type='auto'` 模式会尝试创建临时 FLV 播放器实例来探测流类型，这个探测过程会产生短暂的音频杂讯。通过在外部提前判定类型并显式传入，可以完全绕过组件内部的自动检测噪声。

Sources: [index.vue](src/pages-sub/player/index.vue#L140-L157), [vite.config.ts](vite.config.ts#L12-L49)

## resolveAndPlay：播放地址解析与初始化

`resolveAndPlay(index, seek)` 是播放器页面的核心编排函数，负责从原始 URL 到可播放地址的完整解析链路：

```mermaid
sequenceDiagram
    participant P as Player Page
    participant A as CMS Adapter
    participant D as detectVideoType
    participant V as yb-video

    P->>P: 解析 rawUrl 中的 $ 分隔符
    alt URL 含媒体扩展名
        P->>D: detectVideoType(urlPart)
        D-->>P: videoType
        P->>P: videoType==='hls' → hlsMuted=true
        P->>V: playUrl + videoType + seekTime
    else URL 为解析接口地址
        P->>A: adapter.getPlayUrl(flag, urlPart)
        A-->>P: CmsPlayUrl[]
        P->>D: detectVideoType(results[0].url)
        D-->>P: videoType
        P->>P: videoType==='hls' → hlsMuted=true
        P->>V: playUrl + videoType + seekTime
    end
```

函数首先用 `$` 分隔符提取纯 URL 部分。如果 URL 已包含 `.m3u8`/`.mp4`/`.flv`/`.mkv`/`.webm` 等媒体扩展名，说明这是直链地址，无需经过 CMS 适配器的二次解析。否则，URL 实际上是需要被"解析"的中间地址（如 `https://jx.example.com/?url=xxx`），必须通过 `createAdapter()` 创建对应站点类型的适配器实例，调用其 `getPlayUrl(playFlag, urlPart)` 方法获取真实播放地址。

无论走哪条路径，最终都会调用 `detectVideoType()` 确定类型，并根据结果决定是否启用 HLS 静音策略。`playUrl`、`videoType`、`seekTime` 三个响应式变量被绑定到 `yingbing-video` 组件的 `src`、`type`、`initial-time` props 上，组件在 prop 变更时自动重新加载视频。

Sources: [index.vue](src/pages-sub/player/index.vue#L193-L230), [types.ts](src/adapters/types.ts#L37-L43)

## HLS 静音策略：抑制自动检测的音频杂讯

HLS 流的播放存在一个用户体验隐患：`yingbing-video` 在加载 HLS 流时，如果 `type` 被设定为 `hls`，hls.js 初始化过程中可能会在首帧画面渲染前输出短暂的音频数据。在 zplayer 中，这个问题的解决方案是 **"先静后放"（Mute-then-Unmute）策略**：

| 阶段 | `hlsMuted` 状态 | 行为 |
|------|-----------------|------|
| `resolveAndPlay` 入口 | `false → true`（若检测到 HLS） | 重置所有播放状态，设置静音 |
| `handleLoaded` 回调 | `true → false`（延迟 500ms） | 视频元数据加载完成后，解除静音 |
| 非 HLS 流 | 始终 `false` | 不触发静音逻辑 |

具体实现：`resolveAndPlay()` 在函数入口处重置 `hlsMuted.value = false`，然后在判定为 HLS 类型后设置 `hlsMuted.value = true`。该值绑定到 `yingbing-video` 的 `:muted` prop。当视频元数据加载完成（`loadedmetadata` 事件），`handleLoaded` 通过 `setTimeout(() => { hlsMuted.value = false }, 500)` 延迟 500ms 解除静音。这 500ms 的缓冲窗口确保 hls.js 完成初始缓冲区填充和首帧解码后再开放音频输出。

Sources: [index.vue](src/pages-sub/player/index.vue#L193-L238)

## 进度保存机制：节流写入与三元组去重

播放进度的持久化由 `handleTimeUpdate`（周期性保存）和 `saveProgress`（确定性保存）两条路径组成，最终都汇入 [播放历史 Store](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi) 的 `upsert()` 方法。

**周期性保存（`handleTimeUpdate`）**：`yingbing-video` 持续触发 `timeupdate` 事件，回调中提取当前播放时间。这里有一个关键的节流设计——使用模块级变量 `lastSaveTime` 记录上次保存时间戳，**间隔小于 5 秒的 timeupdate 事件直接跳过**，避免高频写入拖慢渲染性能。同时，在 `seekTime > 0` 且尚未完成续播定位（`hasResumed` 为 `false`）时，跳过进度保存——因为此时播放器正在 seek 到目标位置，保存中间状态的进度值会产生错误数据。只有当播放时间超过目标 seek 时间的 50% 时，才认为 seek 完成，将 `hasResumed` 置为 `true`，后续 timeupdate 才开始正常保存。

**确定性保存（`saveProgress`）**：在以下三个关键时机直接调用，不受节流限制：
- `handleEnded`：视频播放结束，立即保存最终进度并触发自动下一集逻辑
- `switchEpisode`：用户手动切换集数前，保存当前集进度
- `goBack` / `onUnmounted`：用户返回或页面销毁时，保存当前进度

所有保存操作都通过 `historyStore.upsert()` 写入，该方法基于 **`(id, siteId, playFlag)` 三元组**进行去重——同一部影片在同一站点同一线路下只保留一条记录。此外，`upsert` 内部维护一个 `episodeProgressMap`（以集数索引为键），在更新主记录进度时会同步合并各集的独立进度数据，确保用户切换集数后仍能恢复每一集的精确位置。

Sources: [index.vue](src/pages-sub/player/index.vue#L240-L313), [history.ts](src/stores/history.ts#L27-L52)

## 跨平台渲染路径

播放器页面通过 uni-app 条件编译为 H5 和 APP-VUE 两个平台提供不同的渲染配置：

| 平台 | `render-type` | 底层实现 | 说明 |
|------|---------------|----------|------|
| H5 | `web`（iframe） | iframe 加载本地 `video.html` | 通过 `postMessage` 双向通信 |
| APP-VUE | `renderjs` | renderjs 模块直接操作 WebView | 绕过 iOS WKWebView 的同源策略限制 |

两个平台的 `yb-video` 组件配置完全一致（`src`、`type`、`initial-time`、`muted`、`autoplay`、`controls` 等），仅在 `render-type` 上有差异。`yingbing-video` 组件内部根据 `renderType` 值选择加载 `r-iframe`（iframe 模块）或 `r-video`（renderjs 模块），两者共享同一套 `video.html` 页面逻辑，包括 hls.js 和 flv.js 的加载与解码。

视频容器使用 `padding-top: 56.25%`（即 9/16 = 0.5625）的 padding hack 实现 16:9 等比缩放，而非 CSS `aspect-ratio` 属性。注释明确指出这一选择的原因：`aspect-ratio` 在 flex 容器 + 安卓 WebView 环境下渲染不稳定。

Sources: [index.vue](src/pages-sub/player/index.vue#L4-L47), [yb-video.vue](src/uni_modules/yingbing-video/components/yb-video/yb-video.vue#L1-L16), [index.vue](src/pages-sub/player/index.vue#L344-L355)

## 集数切换与自动连播

播放器页面提供了完整的集数导航系统，包括快速导航栏（上一集 / 选集 / 下一集）和可展开的集数网格列表。`switchEpisode(index)` 函数是集数切换的统一入口，执行流程为：保存当前进度 → 更新索引 → 重置播放状态 → 调用 `resolveAndPlay` 加载新集。

自动连播由 `playerStore.autoPlayNext`（默认 `true`）控制。在 `handleEnded` 回调中，如果该开关启用且当前不是最后一集，自动调用 `switchEpisode(currentIndex + 1)` 进入下一集。`playerStore` 同时管理默认播放倍率（`defaultPlaybackRate`）和跳过片头/片尾秒数（`skipHeadSeconds` / `skipEndSeconds`），所有配置通过 Pinia `persist: true` 选项持久化到本地存储。

播放倍率的动态应用通过 `watch` 监听器实现——当 `playerStore.defaultPlaybackRate` 变化时，调用 `videoRef.value.setVideo('playbackRate', rate)` 将新倍率传递到 `yingbing-video` 内部的 video 元素。

Sources: [index.vue](src/pages-sub/player/index.vue#L270-L332), [player.ts](src/stores/player.ts#L1-L19)

## 整体数据流全景

以下 Mermaid 图展示了播放器页面从页面加载到进度保存的完整生命周期：

```mermaid
flowchart LR
    subgraph "页面加载阶段"
        A["onLoad<br/>解析 URL 参数"] --> B["historyStore.getProgress<br/>查询续播进度"]
        B --> C["resolveAndPlay<br/>解析播放地址"]
    end

    subgraph "地址解析阶段"
        C --> D{"URL 含媒体扩展名？"}
        D -->|"是"| E["detectVideoType<br/>类型探测"]
        D -->|"否"| F["adapter.getPlayUrl<br/>CMS 二次解析"]
        F --> E
        E --> G{"类型 === 'hls' ?"}
        G -->|"是"| H["hlsMuted = true"]
        G -->|"否"| I["hlsMuted = false"]
    end

    subgraph "播放控制阶段"
        H --> J["yb-video 加载"]
        I --> J
        J --> K["loadedmetadata<br/>handleLoaded"]
        K --> L["500ms 后 hlsMuted = false"]
        K --> M["loading = false"]
    end

    subgraph "进度保存阶段"
        N["timeupdate<br/>5秒节流"] --> O["historyStore.upsert<br/>三元组去重"]
        P["ended / 切集 / 返回"] --> Q["saveProgress<br/>立即保存"]
        Q --> O
    end

    J -.->|周期触发| N
    J -.->|视频结束| P
```

Sources: [index.vue](src/pages-sub/player/index.vue#L166-L313)

## 延伸阅读

- [影视详情页：播放线路切换、历史续播定位与收藏联动](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong) — 详情页如何构建播放器页面的 URL 参数和续播定位逻辑
- [播放历史 Store：基于三元组去重的进度持久化与恢复机制](12-bo-fang-li-shi-store-ji-yu-san-yuan-zu-qu-zhong-de-jin-du-chi-jiu-hua-yu-hui-fu-ji-zhi) — `upsert()` 和 `episodeProgressMap` 的完整实现细节
- [收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie) — `playerStore` 的配置项与持久化机制
- [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian) — `/__proxy/` 代理中间件的实现，`detectVideoType` 的 HEAD 探测依赖此基础设施