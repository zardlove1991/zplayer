zplayer 作为一个无后端的纯前端 CMS 聚合客户端，**所有数据都来自用户配置的第三方 CMS API 站点**。HTTP 网络层是连接「适配器系统」与「外部 CMS 数据源」的关键桥梁——它既要屏蔽 uni-app 跨平台 `uni.request` API 的使用细节，又要在 H5 开发模式下透明地解决浏览器 CORS 限制。本文将深入剖析 `src/api/http.ts` 的封装设计和 `vite.config.ts` 中的 CORS 代理中间件实现，帮助你理解整个网络请求从发起到响应的数据流向。

Sources: [http.ts](src/api/http.ts#L1-L55), [vite.config.ts](vite.config.ts#L12-L49)

## 整体架构：HTTP 层在数据流中的位置

在 [核心数据流：从数据源配置到适配器到页面渲染的完整链路](5-he-xin-shu-ju-liu-cong-shu-ju-yuan-pei-zhi-dao-gua-pei-qi-dao-ye-mian-xuan-ran-de-wan-zheng-lian-lu) 中我们看到，zplayer 的数据流可以概括为 `Site Store → createAdapter() → ICmsAdapter → http() → CMS API`。`http()` 函数正是这条链路的最末端——所有七种 CMS 适配器（T0 XML、T1 JSON、T3 Alist、T3 AppYsV2、T4 Catvod、T4 DrpyJs0、T4 Drpys）都统一通过它发出网络请求。

下图展示了 HTTP 层的内部结构及其与平台环境的关系：

```mermaid
graph TD
    subgraph "适配器层（7 种 ICmsAdapter 实现）"
        A1[T0XmlAdapter]
        A2[T1JsonAdapter]
        A3[T3AlistAdapter]
        A4[T3AppYsV2Adapter]
        A5[T4CatvodAdapter]
        A6[T4DrpyJs0Adapter]
        A7[T4DrpysAdapter]
    end

    subgraph "HTTP 封装层（src/api/http.ts）"
        H[http 函数]
        P[proxyUrl 函数]
        Q[查询参数构建]
    end

    subgraph "平台差异处理"
        direction LR
        H5{isH5?}
        PROXY["/__proxy/{encoded_url}<br/>→ Vite 中间件"]
        DIRECT["uni.request<br/>（直接请求）"]
    end

    subgraph "Vite Dev Server 中间件（corsProxyPlugin）"
        M["/ → decode(targetUrl) → fetch(targetUrl)"]
        CORS["注入 CORS 响应头"]
        FILTER["过滤请求/响应头"]
    end

    A1 & A2 & A3 & A4 & A5 & A6 & A7 --> H
    H --> P
    H --> Q
    Q --> P
    P --> H5
    H5 -- "是（浏览器环境）" --> PROXY --> M --> CORS --> FILTER
    H5 -- "否（APP 环境）" --> DIRECT

    style H fill:#4FC3F7,color:#000
    style M fill:#FF8A65,color:#000
    style H5 fill:#FFF176,color:#000
```

Sources: [http.ts](src/api/http.ts#L1-L55), [vite.config.ts](vite.config.ts#L12-L49)

## `http()` 函数：uni.request 的统一封装

### 接口定义

`http.ts` 首先定义了两个核心 TypeScript 接口，为所有适配器提供一致的请求和响应类型约束：

| 接口 | 字段 | 说明 |
|------|------|------|
| `HttpRequestOptions` | `url` | 请求地址（必填） |
| | `method` | `'GET'` 或 `'POST'`，默认 `'GET'` |
| | `params` | URL 查询参数对象，自动拼接到 URL |
| | `data` | 请求体数据（用于 POST） |
| | `headers` | 自定义请求头 |
| | `timeout` | 超时时间，默认 15000ms |
| `HttpResponse<T>` | `data` | 响应体数据，支持泛型 |
| | `statusCode` | HTTP 状态码 |

Sources: [http.ts](src/api/http.ts#L1-L13)

### 查询参数构建

`http()` 函数内部对 `params` 对象做了**三重过滤**后再拼接为查询字符串：

1. **空值过滤**：跳过 `undefined`、`null`、`''`（空字符串）的参数值
2. **URI 编码**：对键和值均调用 `encodeURIComponent` 确保特殊字符安全传输
3. **智能拼接**：自动检测 URL 中是否已存在 `?`，选择 `&` 或 `?` 作为连接符

```typescript
const qs = Object.entries(options.params)
  .filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
  .join('&')
if (qs) {
  url += (url.includes('?') ? '&' : '?') + qs
}
```

这种设计使得适配器层可以放心地传入可能包含空值的 `params` 对象，而不用担心生成 `?t=&pg=` 这种带有空参数的 URL——CMS 站点的 API 往往对空参数非常敏感。

Sources: [http.ts](src/api/http.ts#L24-L35)

### Promise 化 uni.request

`uni.request` 原生采用回调风格（`success` / `fail`），`http()` 将其包装为 **Promise**，使适配器层可以使用 `async/await` 进行线性异步编程。响应通过 `HttpResponse<T>` 接口标准化，错误则通过 `reject(new Error(err.errMsg))` 抛出：

```typescript
uni.request({
  url: proxyUrl(url),
  method: options.method || 'GET',
  data: options.data,
  header: options.headers,
  timeout: options.timeout || 15000,
  success: (res) => {
    resolve({
      data: res.data as T,
      statusCode: res.statusCode,
    })
  },
  fail: (err) => {
    reject(new Error(err.errMsg || 'Request failed'))
  },
})
```

值得注意的是一个命名细节：`uni.request` 使用 `header`（单数），而 `HttpRequestOptions` 接口使用 `headers`（复数）——这是封装层对 uni-app API 不一致命名的平滑处理。

Sources: [http.ts](src/api/http.ts#L37-L53)

## 平台探测与 CORS 代理路由

### `isH5` 平台检测

`http.ts` 使用一行简洁的运行时检测来判断当前是否处于 H5（浏览器）环境：

```typescript
const isH5 = typeof window !== 'undefined' && typeof document !== 'undefined'
```

这里没有使用 uni-app 的条件编译（`#ifdef H5`），而是采用**运行时检测**。原因是 `http.ts` 作为通用模块需要在不同平台的同一份代码中存在，通过条件分支而非编译时裁剪来区分行为，保持了代码的统一性。

Sources: [http.ts](src/api/http.ts#L15)

### `proxyUrl()` 代理地址转换

当检测到 H5 环境时，所有外部 HTTP URL（以 `http` 开头）会被自动加上 `/__proxy/` 前缀，并将原始 URL **URL 编码**后作为路径参数：

```typescript
function proxyUrl(url: string): string {
  if (isH5 && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}
```

例如，原始请求 `https://example.com/api?ac=videolist&t=1` 在 H5 端会被转换为 `/__proxy/https%3A%2F%2Fexample.com%2Fapi%3Fac%3Dvideolist%26t%3D1`。这使得请求发往 Vite Dev Server 的同源地址，由中间件代为转发，完全绕过了浏览器 CORS 限制。

而在 **APP 端**（`isH5 === false`），URL 保持原样，`uni.request` 直接向目标地址发起请求——APP 环境不存在 CORS 限制。

Sources: [http.ts](src/api/http.ts#L17-L22)

## Vite CORS 代理中间件

### `corsProxyPlugin()` 插件结构

`corsProxyPlugin()` 是一个标准的 **Vite 插件**，通过 `configureServer` 钩子将自定义中间件注入 Vite Dev Server 的 Connect 中间件栈。中间件挂载在 `/__proxy` 路径上，处理流程如下：

```mermaid
flowchart TD
    REQ["收到 /__proxy/{encoded_url} 请求"] --> DECODE["decodeURIComponent<br/>解码目标 URL"]
    DECODE --> CHECK{"URL 存在且以 http 开头？"}
    CHECK -- "否" --> ERR400["返回 400 Bad Request"]
    CHECK -- "是" --> FILTER_REQ["过滤请求头<br/>移除 host/connection/cookie/origin/referer"]
    FILTER_REQ --> FETCH["fetch(targetUrl, { method, headers })"]
    FETCH --> FETCH_OK{"fetch 成功？"}
    FETCH_OK -- "否" --> ERR502["返回 502 Proxy Error"]
    FETCH_OK -- "是" --> CORS_H["注入 CORS 响应头<br/>Access-Control-Allow-Origin: *"]
    CORS_H --> FILTER_RESP["转发响应头<br/>排除 content-encoding/content-length"]
    FILTER_RESP --> STATUS["设置 HTTP 状态码"]
    STATUS --> BODY["返回响应体（ArrayBuffer → Buffer）"]

    style CHECK fill:#FFF176,color:#000
    style FETCH fill:#4FC3F7,color:#000
    style CORS_H fill:#81C784,color:#000
```

Sources: [vite.config.ts](vite.config.ts#L12-L49)

### 请求头过滤策略

中间件在代理转发前，会**显式移除**以下浏览器自动附加的请求头：

| 被过滤的请求头 | 过滤原因 |
|---------------|---------|
| `host` | 浏览器设为本地 dev server 地址，会导致目标服务器拒绝 |
| `connection` | 浏览器连接管理头，与服务器端 fetch 无关 |
| `cookie` | 浏览器的同源 Cookie 不应泄露给第三方 CMS 站点 |
| `origin` | 携带本地开发域名，可能触发目标站点的 CORS 校验 |
| `referer` | 同上，暴露本地开发路径信息 |

这种白名单式的过滤（过滤已知问题头而非仅转发安全头）确保了代理请求看起来像是服务端直接发起的，CMS 站点无法区分这是代理请求还是普通客户端请求。

Sources: [vite.config.ts](vite.config.ts#L25-L31)

### 响应头注入与转发

代理成功后，中间件做两件事：**注入 CORS 头**和**透传原始响应头**：

```typescript
// 注入 CORS 头，允许任何来源的浏览器读取响应
res.setHeader('Access-Control-Allow-Origin', '*')
res.setHeader('Access-Control-Allow-Methods', '*')
res.setHeader('Access-Control-Allow-Headers', '*')

// 透传目标服务器的响应头，但排除以下两个：
// - content-encoding: 浏览器无法处理服务端 fetch 解压后的 gzip 标记
// - content-length: fetch 解压后 body 大小可能已变，使用 Node 默认 chunked
resp.headers.forEach((v, k) => {
  if (!['content-encoding', 'content-length'].includes(k)) res.setHeader(k, v)
})
```

注意这里使用 `fetch()` API（Node.js 18+ 内置）而非 `http` 模块或 `axios`，保持了依赖最小化。响应体通过 `arrayBuffer()` 读取后转为 `Buffer` 返回，确保二进制内容（如图片）也能正确代理。

Sources: [vite.config.ts](vite.config.ts#L32-L41)

### 插件注册位置

`corsProxyPlugin()` 在 `vite.config.ts` 的 `plugins` 数组中排在**第一位**：

```typescript
plugins: [
  corsProxyPlugin(),    // ← 优先注册，确保中间件最早挂载
  inlineZPagingI18n(),
  UniHelperManifest(),
  // ... 其他插件
]
```

由于 Vite 的 `configureServer` 钩子中 `server.middlewares.use()` 会按注册顺序添加中间件，将 CORS 代理放在最前面能确保它在所有其他中间件之前捕获 `/__proxy` 路径的请求。

Sources: [vite.config.ts](vite.config.ts#L72-L74)

## 适配器层的调用模式

所有七种 CMS 适配器都以相同的模式使用 `http()` 函数——通过 `import { http } from '@/api/http'` 引入，然后在各个 `ICmsAdapter` 方法中调用。由于 `unplugin-auto-import` 配置了 `dirs: ['src/api']`（参见 [Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)），`http` 函数实际上也支持自动导入，但适配器中显式 `import` 是为了代码可读性。

以下表格展示了各适配器对 `http()` 的典型调用方式：

| 适配器 | 方法类型 | 典型用法 | 特殊之处 |
|--------|---------|---------|---------|
| T0XmlAdapter | GET | `http({ url: this.api, params: { ac: 'videolist', t: tid } })` | 响应为 XML 字符串，需 `XMLParser` 解析 |
| T1JsonAdapter | GET | `http({ url: this.api, params: { ac: 'detail', ids: id } })` | 有 `resolveShareUrl()` 二次 HTTP 请求 |
| T3AlistAdapter | POST | `http({ url, method: 'POST', data: { path }, headers })` | 需携带 `Authorization` 头 |
| T3AppYsV2Adapter | GET/POST | `http({ url: buildUrl(this.api, path) })` | URL 通过 `buildUrl()` 辅助函数拼接 |
| T4CatvodAdapter | POST | `http({ url, method: 'POST', data: { id, page } })` | 所有接口均为 POST |
| T4DrpyJs0Adapter | GET | `http({ url: this.api, params: { ac: 'videolist' } })` | `getPlayUrl` 使用不同 origin 的路径 |
| T4DrpysAdapter | GET | `http({ url: this.api, params: { extend: this.ext } })` | 所有请求携带 `extend` 参数 |

Sources: [t0-xml.ts](src/adapters/t0-xml.ts#L1-L4), [t1-json.ts](src/adapters/t1-json.ts#L1-L3), [t3-alist.ts](src/adapters/t3-alist.ts#L1-L2), [t3-appys-v2.ts](src/adapters/t3-appys-v2.ts#L1-L3), [t4-catvod.ts](src/adapters/t4-catvod.ts#L1-L3), [t4-drpyjs0.ts](src/adapters/t4-drpyjs0.ts#L1-L3), [t4-drpys.ts](src/adapters/t4-drpys.ts#L1-L3)

## 设计决策总结

| 设计决策 | 选择 | 理由 |
|---------|------|------|
| 平台检测方式 | 运行时 `typeof window` 检测 | 保持代码跨平台统一，避免条件编译导致的分支维护 |
| CORS 代理方案 | Vite 中间件 `configureServer` | 零外部依赖、开发即生效、无需额外代理服务 |
| URL 编码方式 | `encodeURIComponent` 整体编码 | 简单可靠，中间件解码后得到完整原始 URL |
| 请求头过滤 | 黑名单（移除已知问题头） | 比白名单更灵活，能保留 CMS 站点可能需要的自定义头 |
| 响应体处理 | `arrayBuffer() → Buffer` | 同时兼容文本和二进制响应（XML/JSON/图片） |
| 超时默认值 | 15000ms（15 秒） | 平衡用户体验与 CMS 站点响应速度的不确定性 |
| Promise vs Callback | Promise 封装 | 支持适配器层使用 `async/await` 的线性异步代码风格 |

Sources: [http.ts](src/api/http.ts#L1-L55), [vite.config.ts](vite.config.ts#L12-L49)

## 局限性与注意事项

**开发环境专用**：`corsProxyPlugin()` 仅在 Vite Dev Server 中生效。H5 生产构建（`pnpm build:h5`）不会包含此中间件。如果需要将 H5 版本部署到 Web 服务器，必须通过 Nginx 反向代理或类似方案解决 CORS 问题——这超出了当前封装的范围。

**无重试机制**：`http()` 函数不含请求重试逻辑。当网络波动导致请求失败时，错误会直接抛给适配器层。适配器中部分方法（如 `T0XmlAdapter.getCategories()`）通过 `try/catch` 实现了降级策略——首次请求失败后尝试无参数请求，但这属于适配器层面的容错，而非 HTTP 层的通用重试。

**无响应拦截器**：不像 Axios 那样提供请求/响应拦截器机制，`http()` 是一个纯粹的封装。状态码校验、数据格式转换等工作完全由各适配器自行处理。这种设计保持了最小化职责，但也意味着错误处理逻辑分散在七个适配器中。

Sources: [http.ts](src/api/http.ts#L43-L52), [t0-xml.ts](src/adapters/t0-xml.ts#L27-L34)

## 延伸阅读

- 了解 `http()` 的调用方——七种 CMS 适配器的具体实现：[七种 CMS 适配器实现详解](8-qi-chong-cms-gua-pei-qi-shi-xian-xiang-jie-t0-xml-t1-json-t3-alist-and-appysv2-t4-catvod-and-drpyjs0-and-drpys)
- 了解 `http()` 的消费者——Composables 如何包装适配器方法：[useSource 与 useFilm：适配器的响应式封装层](14-usesource-yu-usefilm-gua-pei-qi-de-xiang-ying-shi-feng-zhuang-ceng)
- 了解完整的 Vite 插件编排和自动导入配置：[Vite 构建管线：自动导入、组件注册与布局插件编排](26-vite-gou-jian-guan-xian-zi-dong-dao-ru-zu-jian-zhu-ce-yu-bu-ju-cha-jian-bian-pai)
- 了解 H5 与 APP 平台的其他差异处理：[条件编译指南：H5 与 APP-VUE 平台差异处理](24-tiao-jian-bian-yi-zhi-nan-h5-yu-app-vue-ping-tai-chai-yi-chu-li)