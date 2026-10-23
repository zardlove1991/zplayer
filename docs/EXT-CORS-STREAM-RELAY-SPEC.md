# EXT 接管播放器 CORS/mixed-content 架构修复 Spec（SW 流转发）

> 状态：**已实施**（2026-10-23）。实施中三处实况与原稿的偏差已回写（§3.2 base64 通道、§3.3 loader 三字段、§3.5 stats 契约），均为向下修正。
> 范围：`apps/extension`。前置阅读：`apps/extension/src/content/ad-strip-loader.ts`、`src/background/index.ts`、`src/shared/http.ts`。

## 1. 问题

接管覆盖层的 hls.js 跑在 **content script 上下文**，其拉流请求（XHR/fetch）以**宿主页面的 origin** 发出：

- **CORS**：Chrome 73+ 起 content script 遵循宿主页面的 CORS 策略。`manifest.json` 的 `host_permissions: <all_urls>` 只豁免扩展自己的上下文（SW / popup / options），**不豁免 content script**。
- **mixed content**：宿主页几乎全是 https（爱优腾芒），CMS 源大量 `http://` m3u8 → 子资源请求被浏览器拦截/自动升级失败。

受影响面（全部在 `content/` 侧）：

| 请求 | 位置 | 限制 |
|---|---|---|
| m3u8 playlist（pLoader XHR） | `ad-strip-loader.ts:61` | CORS + mixed content |
| ts 段（回退 DefaultLoader = fetch） | `ad-strip-loader.ts:46` | CORS + mixed content |
| DPlayer normal 直链 `video.src`（mp4 等） | `overlay.ts:162` | 媒体元素豁免 CORS，仅 mixed content |

**表现矩阵**：https + CDN 带 `Access-Control-Allow-Origin: *` → 能播；https + 无 CORS 头 → 黑屏；http:// 源 → 直接被拦。真机症状为「解析状态条显示成功 → 播放失败，换源时灵时不灵」——取决于该源 CDN 的协议与 CORS 配置，与代码路径无关，极难靠换源绕开。

对照组：`resolve-play` 链路（adapter 抓取、播放页抓流）全部跑在 **SW**（`installExtensionHttp` → fetch），SW 有 host_permissions 豁免，**永远成功**——所以解析阶段绿灯、播放阶段才挂，bug 具有欺骗性。

## 2. 目标 / 非目标

**目标**：接管覆盖层能在任意宿主页面上播放任意 `http(s)://` CMS 流（与 desktop Electron 直连语义对齐）。

**非目标**：
- 不做 SW 内全量 prefetch + Blob URL（改动大、内存不可控）。
- 不用 declarativeNetRequest 改写响应头（影响宿主页自身请求语义，杀鸡用牛刀）。
- 不解决「宿主页面自身的」播放问题，只管接管覆盖层。
- normal 直链的 mixed content（`video.src` 的 http mp4）暂不处理——直链源占比小且无法经 loader 中转（video 元素自己拉流），留待真机统计后再决定是否降级提示。

## 3. 方案：SW 流转发 loader

content script 里的 hls.js 自定义 loader 把**每一个**网络请求经 `chrome.runtime.sendMessage` 转发给 SW 执行 fetch（SW 豁免 CORS + mixed content），结果（string / ArrayBuffer）回传后按原回调签名喂给 hls.js。

```
hls.js (content script)
  → RelayLoader.load(context, config, callbacks)
  → chrome.runtime.sendMessage({ type: 'relay-fetch', url, responseType })
  → SW onMessage: fetch(url)   ← 无 CORS / 无 mixed content
  ← sendResponse({ ok, status, data: string | ArrayBuffer })
  → ad-strip（playlist 文本，同现有逻辑）→ callbacks.onSuccess(...)
```

### 3.1 消息协议（`shared/messages.ts` 扩展）

```ts
/** content → SW：单发流转发请求（playlist / segment / key） */
export type RelayFetchRequest = {
  type: 'relay-fetch'
  url: string
  /** 'text' → 回传响应体字符串；'arraybuffer' → 回传 base64 字符串 */
  responseType: 'text' | 'arraybuffer'
}

export type RelayFetchResponse =
  | { ok: true; status: number; data: string }
  | { ok: false; status: number; error: string }

isBackgroundRequest 增加 'relay-fetch' 判别。
```

`BackgroundRequest` 联合类型追加 `RelayFetchRequest`；SW `onMessage` 分支新增 `relayFetch(req)`。

**【实施修正】MV3 消息通道是 JSON 序列化，不是结构化克隆**——`sendResponse` 回传 `ArrayBuffer` 会被化成 `{}`，hls.js 收到空数据无限重试（浏览器冒烟抓到：同一分片被请求 7 次）。段数据以 **base64 字符串**过通道（`bytesToBase64`/`base64ToBytes`，shared/core/binary.ts；编码分块 btoa，spread 大数组会栈溢出）。

### 3.2 SW 侧 handler（`background/index.ts`）

```ts
async function relayFetch(url: string, responseType: 'text' | 'arraybuffer') {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000) // 段可能较大，宽于 API 的 12s
  try {
    const resp = await fetch(url, { signal: controller.signal })
    const data = responseType === 'text' ? await resp.text() : await resp.arrayBuffer()
    return { ok: resp.ok, status: resp.status, data }
  }
  finally { clearTimeout(timer) }
}
```

- 非 2xx：`ok: false` + status 原样上抛，loader 侧转 `onError`（保留 hls.js 自身重试语义）。
- SW 被杀 / 通道断：`sendMessage` promise reject → loader 转 `onError`，与现有 `port.onDisconnect` 降级路径一致。
- **无鉴权头注入**：CMS CDN 生态不需要 Referer/UA 定制（desktop/tv 直连同款），若未来撞到再加 `headers` 字段（协议已预留扩展空间）。

### 3.3 Loader 侧改造（`ad-strip-loader.ts` → 合并为 RelayLoader）

现有 `createAdStripLoader()` 的两分支全部改为走 relay：

- **playlist（responseType 非 arraybuffer）**：`sendMessage({ responseType: 'text' })` → 成功后**先 ad-strip 再 onSuccess**（`stripM3u8Ads` + `defaultRewriteUri` 逻辑原样保留，输入从 `xhr.responseText` 换成回传 string）。
- **段/密钥（responseType === 'arraybuffer'）**：不再回退 `DefaultLoader`（它同样是 content script 的 fetch，照样被 CORS 拦——这是当前实现的隐性 bug），`sendMessage({ responseType: 'arraybuffer' })` → base64 解码回 ArrayBuffer → `onSuccess({ url, data })`。
- **【实施修正】loader 三字段必须全接 relay**：hls.js 的 `pLoader` 只覆盖 playlist，段请求走 `fLoader`，key/兜底走 `loader`（`fLoader || config.loader` 的解析顺序，hls.js 源码 21799-21835 行）。overlay.ts 三字段全传同一工厂——只漏一个字段就是半个黑屏（冒烟首跑抓到：m3u8 通了、`index0.ts` 被 CORS 拦）。
- `onSuccess` 传完整 LoadStats 结构（现有实现已对，照搬）。
- **【实施修正】loader 实例必须暴露 `stats` / `context` 属性**：hls.js 的 FragmentLoader/PlaylistLoader 包装层 `get stats() { return this.loader.stats }` 直接读自定义 loader 实例属性，abr 的 `_abandonRulesCheck` 在加载进行中读 `stats.loading.start` / `loaded===total` / `aborted`——缺实例属性抛 `Cannot read properties of undefined` 炸掉整个管线。load 时重置 stats 并记 `loading.start`，成功补 `end/loaded/total`，abort 置 `aborted`。
- `abort()` 语义：消息通道无 per-request abort 面——收到 `onSuccess/onError` 前的 abort 只置 `this._aborted = true`，回调落地时检查丢弃（迟到的成功不再喂 hls.js）。SW 侧 20s 超时兜底释放连接。

### 3.4 hls.js 版本契约

extension 用 hls.js **1.6.16**（`package.json`），回调签名为 1.x 体系（`onSuccess(response, stats, context, networkDetails)`、stats 需完整结构）——与 mobile APP 端 pLoader 的 0.7.6 经验**不可互相照搬**（0.7.6 是 string-only + 空 stats 可活），CLAUDE.md「APP m3u8 ad-strip pLoader 5 连环 bug」一节的 0.7.6 结论不适用本端。

## 4. 风险与权衡

| 风险 | 评估 |
|---|---|
| ~~ArrayBuffer 经 sendMessage 结构化克隆传输~~ → **base64 过通道**（JSON 序列化，~1.33 倍膨胀） | ts 段典型 1–5 MB，单次编解码 <10ms 级；顺序拉流非热点路径，实测冒烟无感知。若未来 4K 大段出现抖动再升级为专用 Port 流水线 |
| 每请求一次 sendMessage 通道建立 | 每秒最多 1–2 个段请求，Chrome 事件驱动 SW 唤醒粒度足够；若实测抖动再升级为专用 Port 流水线（协议不变，只换传输层） |
| SW 硬顶 5 分钟 / 回收 | 单请求 20s 超时 + 有 in-flight fetch 时 SW 保活；断链行为已定义（onError 降级） |
| 广告过滤输入源从 XHR 换成 relay 回传 | `stripM3u8Ads` 是纯函数，输入只是 string，无耦合；回归由 §5 测试锁 |

## 5. 测试计划

- **单测（node，已落地）**：
  - `__tests__/background-relay.test.ts`（4 用例）：relay-fetch 消息映射四态（text / base64 / 非 2xx / SW fetch 抛错），从真实 onMessage 入口打。
  - `__tests__/relay-loader.test.ts`（8 用例）：playlist strip / 段 base64 解码透传 / SW 拒 / 通道断 / abort 迟到丢弃 / 开关关闭不剥 / **loader 实例 stats+context 契约** / stripM3u8Ads 真实输出对照锚点。
  - `shared/core/__tests__/binary.test.ts`：bytesToBase64 分块（30 万字节不栈溢出）+ roundtrip。
- **冒烟（`scripts/browser-smoke.mts`，已落地）**：双 server 架构——假剧集页/CMS 在 :portA，流文件在 **:portB 跨域且无 CORS 头**。出画面 + cdnHits 含 .m3u8 与 .ts 即证明 relay 链路端到端生效（content script 直拉会被 CORS 拦死）。
- **真机待验证**：https 宿主页 + http:// 源（原必挂场景）；广告域（ffzy/feifei）真实源的 strip 效果。

## 6. 实施切分

1. `messages.ts` 协议 + SW handler + 单测（独立可合）。
2. `ad-strip-loader.ts` 改造为 RelayLoader + 单测（含 ad-strip 回归）。
3. 冒烟脚本扩展 + 真机验证。
4. （后续可选）normal 直链 http 的 mixed content 降级提示。

## 7. 硬约定

- relay 回传的 playlist 文本**必须**过 `stripM3u8Ads`（广告过滤是产品叙事的一部分，不允许为了架构改动静默丢功能）。
- `onSuccess` 的 stats 用 `makeLoadStats()` 全量结构，**禁止**传 `{}`（hls.js 1.x 抛 `Cannot set properties of undefined`，注释已在现有代码标明）。
- 本 spec 落地后，`ad-strip-loader.ts` 不再 import `Hls.DefaultConfig.loader`（DefaultLoader 分支删除），文件内不留双路径。
