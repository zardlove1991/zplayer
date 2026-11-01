# ZPlayer CLI（v1：源探针）设计

- 日期：2026-10-27
- 状态：已实施（2026-10-27，v1；计划与执行记录：docs/superpowers/plans/2026-10-27-zplayer-cli-probe.md）
- 术语：见 `CONTEXT.md` §9（SourceDomain / Probe / Observation / ProbeReport / SourceProvider / SourcePack）
- 前置决策：`docs/adr/0003-cli-ts-reuse-shared-not-go.md`（TS 复用 shared，不用 Go）

---

## 1. 一句话

一个可脚本化的命令行工具，用与 App **同一套** shared 逻辑探测用户自己的视频源与直播源，输出可 diff 的 JSON / 表格观测报告；开箱带一份构建期注入的内置源包，并支持远端订阅与 WebDAV 同步快照作为源供应方。

---

## 2. 背景

### 2.1 现状与缺口

| 现状                                                                 | 缺口                                 |
| ------------------------------------------------------------------ | ---------------------------------- |
| `packages/shared/src/core/source-health.ts`（430 行，三工厂）在 App 启动时探测源 | 用户无法控制并发/超时/深度，无法导出，无法对比历史         |
| `packages/shared/src/video/site-probe.ts`（279 行）探能力                | 结果只喂给 `video-quality` store，没有对外产物 |
| TVBox 订阅导入（`tvbox/composables/useTvboxConfig.ts`）能拉远端清单            | 导入后没有任何质量反馈，坏源要等用户点开才发现            |
| WebDAV 同步（`sync/useSync.ts`）已有 `zplayer-sync.json`                 | 用户无法在终端里用同一份配置做检查                  |
| `scripts/` 下散落 `analyze-m3u8.mjs`、`diagnose-bilibili.mjs` 等一次性脚本   | 无统一入口、无输出契约、无法组合                   |

### 2.2 目标（v1）

1. `zplayer probe` 一次探测全部视频源 + 直播源，输出统一报告。
2. 报告机器可读（JSON schema 版本化）+ 人可读（表格）。
3. 三种 `SourceProvider`：`builtin` / `subscription` / `webdav`，输出同一种 `SourcePack`。
4. 内置源包随 CLI 分发，**构建期注入**，公开仓库不含源清单。
5. **零业务逻辑重写**：直接 import `@zplayer/shared`。

### 2.3 非目标（v1 明确不做）

见 §12。

---

## 3. 范围

### 3.1 v1 覆盖

| 维度           | v1                                              |
| ------------ | ----------------------------------------------- |
| SourceDomain | `video`、`live`                                  |
| 探测深度         | L0–L3（L4 不做）                                    |
| 副作用          | 纯只读，报告是唯一产物                                     |
| 供应方          | `builtin`、`subscription`、`webdav`               |
| 分发           | npm 包（主）+ `bun build --compile` 单二进制（次）         |
| 平台           | macOS / Linux / Windows（npm 路径）；三平台二进制由 CI 矩阵产出 |

### 3.2 明确延后到后续版本

| 项                            | 理由                                                                       |
| ---------------------------- | ------------------------------------------------------------------------ |
| `novel` / `comic` 域          | 需要复刻 `RuleBasedAdapter` 的 CSS 选择器解释器（cheerio），成本陡增、边际收益低                 |
| `music` / `audio` 域          | 没有「用户源清单」概念（硬编码 adapter），只能探上游 API 存活，不属于本工具的职责                          |
| L4 深度（m3u8 master 解析 + 广告统计） | 成本与职责：单源请求量涨 5–10 倍，而「能不能看」L3 已回答；广告情况属于播放链观测，应由 App 播放端上报（详见 §12 第 2 条） |
| `--apply` 回写源状态              | 需要跨次观测历史；单次网络抖动就停用源是危险行为                                                 |
| SourceDiscovery（互联网主动发现新源）   | 候选供应链不可控、清单易腐；与「维护者构建期筛选、可审计」的内置包模型冲突——让二进制自己上网找源，等于把可审计的分发变成不可复现的运行时行为  |
| 内置包远端热更新                     | 需要先定义「内置包 vs 远端包」冲突合并策略                                                  |
| WebDAV 写回                    | 与 App 同步引擎并发写冲突，需要乐观锁设计                                                  |
| Gist 后端                      | v1 只做 WebDAV；Gist 在 `sync/transport.ts` 已有实现，后续平迁                        |
| `iptv` 源进 `SYNC_DOMAINS`     | 当前同步快照不含 IPTV 源清单（只有 `live-favorite`），需先改 App（见 §13.2）                   |

---

## 4. 架构

```
┌──────────────────────────────────────────────┐
│ 命令层  src/commands/*  +  src/report/*       │
│   probe / source / pack / config              │
└───────────────────┬──────────────────────────┘
                    │ ProbeRequest
┌───────────────────▼──────────────────────────┐
│ SourceProvider 层  src/providers/*            │
│   builtin | subscription | webdav             │
│   输出统一 SourcePack → 合并去重 → SourceSet   │
└───────────────────┬──────────────────────────┘
                    │ SourceSet（Site[] + IptvSource[]）
┌───────────────────▼──────────────────────────┐
│ ProbeEngine 层  src/probe/*                   │
│   video.ts / live.ts / judge.ts(纯函数)        │
│   复用 @zplayer/shared 的 adapter 与解析器      │
└───────────────────┬──────────────────────────┘
                    │ Observation[]
┌───────────────────▼──────────────────────────┐
│ Report 层  src/report/*                       │
│   schema.ts / render-table.ts / render-json.ts│
└──────────────────────────────────────────────┘
```

**三条硬约束：**

1. **Provider 是输入插件，Engine 不感知来源。** Engine 只接收 `SourceSet`，不知道它是内置包还是订阅来的。
2. **Judge 是纯函数。** 输入 `ProbeFacts`，输出 `Observation.status`，不碰 IO，可单测。
3. **Report 是唯一产物。** v1 不写回任何源配置。

---

## 5. 代码落位

新增 workspace 包 `apps/cli`（与 `apps/mobile`、`apps/desktop` 同级）：

```
apps/cli/
├── package.json            # name: @zplayer/cli, bin: { zplayer: ./dist/cli.js }
├── tsconfig.json
├── src/
│   ├── main.ts             # 入口 + 命令注册
│   ├── commands/
│   │   ├── probe.ts
│   │   ├── source.ts
│   │   ├── pack.ts
│   │   └── config.ts
│   ├── providers/
│   │   ├── types.ts        # SourceProvider 接口
│   │   ├── builtin.ts
│   │   ├── subscription.ts
│   │   ├── webdav.ts
│   │   └── merge.ts        # 合并去重（纯函数）
│   ├── probe/
│   │   ├── video.ts
│   │   ├── live.ts
│   │   ├── judge.ts        # 四态判定（纯函数）
│   │   └── scheduler.ts    # 并发池 + 超时 + 每主机限流
│   ├── report/
│   │   ├── schema.ts
│   │   ├── render-table.ts
│   │   └── render-json.ts
│   ├── platform/
│   │   └── node-fetch-client.ts   # HttpClient 的 Node 实现 + setPlatformHttp 注入
│   ├── config/
│   │   └── store.ts        # ~/.config/zplayer-cli/config.json
│   └── redact.ts           # URL 凭据脱敏
├── builtin/
│   ├── sources.example.json   # 提交，空包
│   └── sources.json           # gitignore，构建期注入
└── test/
    ├── fixtures/              # 假 CMS / 假 m3u 服务
    └── *.test.ts
```

### 5.1 必须先做的前置改动：`@zplayer/shared/cli-kit`

**两个 barrel 都进不了 Node**，原因不同：

| barrel                  | 问题                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@zplayer/shared/video` | 导出 Pinia stores（`video/index.ts:6-12`）                                                                                                                                                                   |
| `@zplayer/shared/core`  | 导出 `core/source-health.ts`，该文件顶部 `import { defineStore } from 'pinia'` / `import { ref } from 'vue'`；barrel 末尾还有 `import './persist-migrations'` 与 `import './abort-shim'` 两个副作用 import（`core/index.ts`） |

所以 `cli-kit` **不能 `export * from './core'`**，必须按文件白名单：

```ts
// packages/shared/src/cli-kit.ts
// 只导出「零 Vue / 零 Pinia / 零 uni / 零副作用」的模块。
// 新增导出前先确认目标文件没有 import barrel、没有 defineStore、没有副作用语句。
export * from './core/types'
export * from './core/http'
export * from './core/http-error'
export * from './core/concurrency'
export * from './core/url'
export * from './core/utils'
export * from './core/wbi-sign'
export * from './core/binary'
export * from './video/adapters/factory'
export * from './video/adapters/types'
export * from './video/site-probe'
export * from './video/utils/search-relevance'
export * from './video/utils/play-page-resolve'
export * from './tvbox/parse'
export * from './tvbox/client'
export * from './live/iptvParser'
export * from './live/types'
export * from './sync/types'
export * from './sync/crypto'
```

**白名单还不够——必须先拆掉 10 处 barrel import。** 9 个 adapter 和 `tvbox/client.ts` 目前都从 barrel 取符号：

```ts
// video/adapters/{t0-xml,t1-json,t3-alist,t3-appys-v2,t4-catvod,t4-drpys,t4-drpyjs0,bilibili,emby}.ts
import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { BILI_HEADERS, signedGet } from '@zplayer/shared/core'
// tvbox/client.ts
import { proxyUrl, useHttpClient } from '../core'
```

静态 import 会执行整个 barrel，白名单绕不过去。**P0 必须先做这次机械重构**（10 个文件，每处只改 import 路径，零行为变化）：

| 符号                                    | 改从              |
| ------------------------------------- | --------------- |
| `http` / `proxyUrl` / `useHttpClient` | `core/http`     |
| `cleanDesc`                           | `core/utils`    |
| `BILI_HEADERS` / `signedGet`          | `core/wbi-sign` |

已验证这些文件互相之间不引用 barrel：`core/http` 只依赖 `core/types`；`core/wbi-sign` 依赖 `md5` + `core/http`；`core/http-error` / `core/concurrency` / `core/utils` / `core/url` / `core/binary` 零依赖。

**门禁（两层，缺一不可）：**

1. 纯 Node 环境执行 `import('@zplayer/shared/cli-kit')` 不抛错。
2. 用 esbuild `metafile` 断言 CLI 产物里不出现 `vue` / `pinia` / `persist-migrations` / `abort-shim`。只测 import 成功不够——副作用模块可能已经被打进包但没报错。

### 5.2 平台传输注入（不注入就一行都跑不起来）

shared 的所有 adapter 都经 `useHttpClient()` 发请求，而它读的是 `setPlatformHttp()` 注入的实例（`packages/shared/src/core/http.ts:10-29`）。**未注入时任何 adapter 调用都会抛「PlatformHttp 未注入」**。因此 CLI 启动第一件事是注入一个 Node 实现：

```ts
// src/platform/node-fetch-client.ts
import { setPlatformHttp } from '@zplayer/shared/cli-kit'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/cli-kit'

class NodeFetchHttpClient implements HttpClient {
  get<T>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    return this.request({ url, method: 'GET', ...opts }).then((r: HttpResponse<T>) => r.data)
  }
  post<T>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    return this.request({ url, method: 'POST', data, ...opts }).then((r: HttpResponse<T>) => r.data)
  }
  async request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    // fetch + AbortSignal.timeout(options.timeout ?? 10000)
    // 非 2xx 不抛（与 desktop FetchHttpClient 语义一致，由调用方读 statusCode）
    // responseType === 'arraybuffer' 时读 arrayBuffer()
  }
}

setPlatformHttp({
  client: new NodeFetchHttpClient(),
  proxyUrl: url => url,          // Node 无 CORS，不需要 /__proxy/
  proxyResourceUrl: url => url,
})
```

**必须与 desktop 的 `FetchHttpClient`（`apps/desktop/src/api/http.ts`）语义对齐**，否则同一 adapter 在两端行为不同：

| 语义                            | 约定                                                                 |
| ----------------------------- | ------------------------------------------------------------------ |
| 非 2xx                         | **不抛错**，返回 `{ data, statusCode }`，由调用方判断（`fetchTvboxConfig` 依赖这一点） |
| `params`                      | 拼到 query，值为 `undefined` 的键跳过                                       |
| `userAgent`                   | 显式设置 `User-Agent`；Node 无 forbidden header 限制                       |
| `timeout`                     | 用 `AbortSignal.timeout()`                                          |
| `responseType: 'arraybuffer'` | 返回 `ArrayBuffer`（EPG `.xml.gz` 用）                                  |
| `skipProxy`                   | Node 端无意义，忽略                                                       |

探针自己的 L0/L3 请求也走同一个 client，保证超时与 header 行为一致。

---

## 6. SourceProvider

### 6.1 接口与中间格式

```ts
export interface SourceProvider {
  readonly id: 'builtin' | 'subscription' | 'webdav'
  /** 加载失败时抛 ProviderError；单个订阅失败不应拖垮整次运行。 */
  load(opts: LoadOptions): Promise<SourcePack>
}

export interface LoadOptions {
  /** 忽略订阅缓存，强制重拉。 */
  refresh: boolean
  /** 每个请求的超时（透传给 NodeFetchHttpClient）。 */
  timeoutMs: number
  /** 订阅/同步凭据（已由 config + env 合并）。 */
  credentials: Record<string, string>
}

export interface SourcePack {
  schemaVersion: 1
  packVersion: string          // 例如 '2026.10.27'
  generatedAt: string          // ISO 8601
  maintainer?: string
  domains: {
    video?: SitePackEntry[]
    live?: LivePackEntry[]
  }
  /** domains 的 canonical JSON 的 sha256，注入时计算。 */
  checksum?: string
}

export interface SitePackEntry {
  id: string
  name: string
  url: string
  type: Site['type']
  ext?: string | Record<string, unknown>
  /** 仅允许策展口味词，受控词表；禁止 4K/无广告/速度快 这类会被探针证伪的标签。 */
  tags?: ('综合' | '影视' | '动漫' | '纪录片' | '短剧' | '音乐' | '4K专区')[]
  note?: string
}

export interface LivePackEntry {
  id: string
  name: string
  url: string          // m3u / txt 订阅地址
  type: 'remote'
  epgUrl?: string
  tags?: string[]
  note?: string
}
```

### 6.2 `builtin`

- **实现注记：注入方式为 esbuild `define`（`__BUILTIN_SOURCES__` 字符串常量内联进 bundle），不是运行时读文件**——单二进制形态（P9）下产物没有可依赖的文件系统路径，define 是两种分发形态（npm/单二进制）的唯一交集。
- 文件缺失 / 解析失败 / checksum 不匹配 → **返回空包 + stderr 警告**，不崩溃（fork 者构建出空包是合法状态）。
- 真实清单**不进 git**；发布构建前由 `scripts/inject-builtin-pack.mjs` 从 `ZPLAYER_PACK_SOURCE`（本地路径或 HTTPS URL）拉取、校验 schema、写入 `builtin/sources.json`。
- 公开仓库只提交 `sources.example.json`（空 domains），保证 `pnpm build` 在没有私货时也能跑通。

**为什么构建期注入而不是内置订阅地址：** 内置清单要「开箱即用」，内置 URL 要「首次联网」；两者都保留，v1 先用前者（远端热更新见 §3.2 延后项）。


### 6.3 `subscription`

用户在 `~/.config/zplayer-cli/config.json` 里登记订阅：

```json
{
  "subscriptions": [
    { "id": "my-tvbox", "name": "自用 TVBox", "url": "https://…/tvbox.json", "kind": "auto" }
  ]
}
```

- `kind`: `auto` | `tvbox` | `m3u` | `txt`。
- `auto` 判定：`JSON.parse` 成功且含 `sites`/`lives` → tvbox；否则复用 `detectIptvFormat(text)`（`#EXTM3U` 开头 → m3u，否则 txt——TVBox 的 `lives` 常指向 txt 清单）；**两个都解析失败**才报错，报错信息给出原始前 200 字符（脱敏后）。
- 拉取复用 `shared/tvbox/client.ts::fetchTvboxConfig` 与 `shared/live/iptvParser.ts::parseM3uSource`。
- **drpy 源**：`mapSiteToSite(raw, subscriptionId, baseUrl, drpyGatewayUrl)` 的第四参数为空时，drpy 类源会被跳过（`reason: '需要本地 drpy 网关'`）。CLI 场景一般没有网关，**如实记为 skipped 并在报告里汇总**，不要伪装成 fail。
- 缓存：`~/.cache/zplayer-cli/subscriptions/<sha256(url)>.json`，TTL 30 分钟；`--refresh` 强制重拉；离线时使用过期缓存并在 `provider.notes` 标注 `stale`。
- 单个订阅失败不中断其余订阅；失败写进 `providers[]` 的 `error` 字段，退出码按 §9 规则处理。

### 6.4 `webdav`

读取 App 的同步快照 `zplayer-sync.json`（`shared/sync/transport.ts::SYNC_FILENAME`）。

- 认证：WebDAV Basic Auth；`endpoint` + `remotePath` + `username`。下载 URL = `endpoint` + `remotePath` + `zplayer-sync.json`，走 `NodeFetchHttpClient` 的 `GET` + `Authorization: Basic …`。
- **先判断是否加密，再决定是否解密**。`useSync.ts:233` 的写法是 `encrypt ? encryptSnapshotGzip(...) : JSON.stringify(snapshot)`——**没设同步密码时快照就是明文 JSON**。所以顺序必须是：
  ```ts
  const raw = await download()
  let snapshot: SyncSnapshot
  if (raw.trimStart().startsWith('{')) snapshot = JSON.parse(raw)   // 明文
  else snapshot = JSON.parse(await decryptSnapshot(syncPassword, raw)) // 密文
  ```
  直接调 `decryptSnapshot` 会抛错。
- 解密复用 `shared/sync/crypto.ts::decryptSnapshot(password, text)`。信封 `v: 1` 是直接加密、`v: 2` 是 `comp: 'gzip'` 先压缩再加密；`iter` 从信封读取（当前加密侧默认 120,000），不要写死。`pako` 与 `@noble` 都已在 shared 依赖里。
- Node 20 的 `globalThis.crypto.subtle` 可用，走原生路径；`crypto.ts` 自带 `@noble` 回退，不需要 CLI 额外处理。
- 取数：`snapshot.stores.site.sites` → `domains.video`。
- **已知限制：同步快照不含 IPTV 源清单。** `packages/shared/src/sync/domains.ts` 的 `SYNC_DOMAINS` 只有 `site`、`live-favorite` 等，没有 `iptv`。因此 webdav provider 的 `domains.live` 恒为空，并在 `providers[].notes` 写明「直播源不在同步快照内」。

### 6.5 合并去重

`providers/merge.ts` 是纯函数，输入 `SourcePack[]` + 优先级，输出 `SourceSet`。

- **优先级**：`webdav` > `subscription` > `builtin`。同一源在多处出现时保留高优先级条目。
- **video 去重键**：`type + normalizeUrl(url)`。`normalizeUrl` = 小写 scheme/host + 去默认端口 + 去尾部 `/`；**保留 query**（TVBox 源常用 query 区分）。
- **live 去重键**：`normalizeUrl(url)`（订阅地址），不是 id——不同来源可能给同一个 m3u 起不同 id。
- **冲突不静默**：同一键但 `name` / `type` 不同 → 保留高优先级，同时在 `report.conflicts[]` 里记录低优先级条目的来源与差异。
- `id` 冲突但 `url` 不同 → **两条都保留**，低优先级条目的 id 追加 `@<providerId>` 后缀，避免下游把两个不同的源误认为同一个。

---

## 7. ProbeEngine

### 7.1 深度定义

| 深度 | video 动作             | live 动作                      |
| -- | -------------------- | ---------------------------- |
| L0 | TCP/HTTP 可达（GET 源的 API URL 本身——探的就是用户配置的端点，比「根路径」更有意义） | 订阅地址可达                       |
| L1 | `getCategories()` 非空 | m3u 解析出频道数 > 0               |
| L2 | L1 + 自洽搜索 + 取一条详情    | 抽样频道探活（默认全部，`--channel-sample N` 限流） |
| L3 | L2 + 首个播放地址可访问       | 频道级 L2 + content-type 校验     |

默认 L2。`--deep` = L3。

### 7.2 video 探测算法

```
0. adapter = createAdapter(site)        // 来自 shared，零重写
   // ICmsAdapter 的方法全部可选（adapters/types.ts:68），能力由 capabilities 声明。
   // 调用前必须先读 capabilities，缺失能力直接记 skipped，不要靠 try/catch 猜。
1. L1: capabilities.categories ? await adapter.getCategories!() : skipped
2. L2: cat   = categories[0]
       list  = await adapter.getVideoList!(cat.id, 1)
       // 自洽搜索：用源自己的内容搜自己，见下
       // CmsVideo 的标题字段是 name（adapters/types.ts:8），不是 title
       hits  = await adapter.search!(list[0].name, 1)
       detail = await adapter.getVideoDetail!(list[0].id)
3. L3: // detail.playUrls 是「线路 × 剧集」的原始地址，不一定能直接播
       // （可能是指向播放页的 HTML）。先走 adapter 自己的解析：
       raw  = detail.playUrls[0][0]
       urls = await adapter.getPlayUrl!(detail.playFlags[0], raw)   // CmsPlayUrl[]
       // 解析不出时回退 shared 的播放页解析（带公网守卫）
       if (!urls.length) urls = await resolveMediaFromPlayPage(raw)
       probeHttp(urls[0].url, urls[0].header)   // 必须带上 adapter 给的 header（Referer/UA）
```

**两个容易写错的地方：**

- **`capabilities` 是唯一判据。** `getCategories` / `search` / `getVideoDetail` 在 `ICmsAdapter` 里都是可选方法（`packages/shared/src/video/adapters/types.ts:71-75`）。缺能力 = `skipped`（`reason: 'capability-not-declared'`），不是 `fail`。
- **L3 不能直接拿 `playUrls[0][0]` 当媒体地址。** 很多源的线路指向播放页 HTML，必须经 `getPlayUrl()` 解析；解析失败再回退 `resolveMediaFromPlayPage`（`packages/shared/src/video/utils/play-page-resolve.ts`）。探测请求要带 `CmsPlayUrl.header`，否则 CDN 会 403。

**自洽搜索（self-consistency search）**：用源自己的第一条内容标题去搜它自己，必须能搜回来。它检验的是「搜索链路 + 索引 + 解析」三者一致，而不是「这个源有没有某部片」。

**标题比对必须复用 `video/utils/search-relevance.ts`**，不要自己写 `includes`：

```ts
import { isSearchRelevant, filterRelevantResults } from '@zplayer/shared/cli-kit'

// 源返回多条同名剧的不同季/不同版本时，按 shared 的口径过滤
const relevant = filterRelevantResults(hits.list, list[0].name)
const selfHit = relevant.some(v => isSearchRelevant(v.name ?? '', list[0].name))
```

理由：App 的跨源搜索、换源候选都用这套口径。CLI 自己写一套模糊匹配，就会出现「CLI 说搜索正常、App 搜不到」的分歧——正是本设计要避免的漂移。

**L3 的 HTTP 细节：**

- 先 `GET` 带 `Range: bytes=0-0`，超时 10s；很多 IPTV/CMS 对 `HEAD` 直接 405/403。
- 判定 `ok`：2xx/206，且 `content-type` 命中 `mpegurl|x-mpegURL|video/|application/octet-stream` 之一；`content-type` 缺失时退化为「非 HTML」。
- 重定向交给 `fetch` 自动跟随（默认 `redirect: 'follow'`），只看最终响应的 `status` 与 `url`；不再自己实现跳转。
- 403：区分「签名过期」与「永久拒绝」不可能，统一记 `degraded` + `reason: 'http-403'`，不暗示原因。

**特殊适配器：**

| type           | 处理                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `t4-drpys`     | adapter 指向 `127.0.0.1` 本地 drpy 网关。CLI 场景无网关 → `skipped`，`reason: 'local-gateway-required'`，不计入 fail |
| `emby`         | v1 一律 `skipped`，`reason: 'credentials-required'`（实现比原设计更保守：原设计「有 key 则正常探」，但 emby 探测需要完整凭据集，v1 不做区分） |
| `bilibili`     | WBI 签名走 shared；只发 1 次请求，避免触发风控；失败一律 `degraded` 不 `fail`                                             |
| 其余 t0/t1/t3/t4 | 标准流程                                                                                                |

**跨端语义差异（`cleartext`，必须显式标注）：**

Node 没有 iOS ATS、也没有 Android 9+ 的 `usesCleartextTraffic` 限制。这意味着一个 `http://` 源在 CLI 里探得通、在手机 App 里必然被系统静默拦截（见 CLAUDE.md「APP 端 H5 正常 / APP 失败」一节）。

所以 Observation 增加字段：

```ts
cleartext: boolean   // url 协议是 http: 时为 true
```

- `cleartext: true` **不改变 status**（在 CLI 所跑的机器上它确实是通的），但报告摘要会输出一行警示：  
  `⚠ 7 个源是明文 http，移动端可能无法播放`
- `--strict-mobile` 时把 `cleartext` 源降级为 `degraded`，`reason: 'cleartext-blocked-on-mobile'`。
- 这条不写进元数据（它可被 URL 直接推导），但必须写进报告——否则 CLI 会给出一个「全绿」的假象。

**默认 User-Agent：** 大量 CMS / IPTV 对空 UA 返回 403 或错误页。`NodeFetchHttpClient` 默认带一个桌面 Chrome UA（与 desktop `FetchHttpClient` 的 Chromium UA 对齐），adapter 显式传 `userAgent` 时覆盖。

### 7.3 live 探测算法

```
1. text = fetch(source.url)
   format = detectIptvFormat(text)              // 'm3u' | 'txt'
   channels = format === 'm3u' ? parseM3uSource(text, source.id).channels
                               : parseTxtSource(text, source.id)
2. channels.forEach(probeChannel)   // 并发受限，按主机限流（抽样时只对 sampled 逐个探）
3. 源级聚合：okRatio = okChannels / probedChannels   // 分母是实际探过的数，不是 total
                                                     // —— 200 频道抽 10 个全活 ≠ fail
```

- **m3u 和 txt 都要支持**。`detectIptvFormat` / `parseTxtSource` 已在 `live/iptvParser.ts` 里（353 行，零依赖），TVBox 的 `lives` 也常常指向 txt 清单。
- 频道探活（2026-11-01 修订，对齐批次 F `live/channel-probe.ts`）：GET **不带 Range**——严格 Range 截断会把 m3u8 回成 1-2 字节使清单嗅探失效（批次 F 实测结论），内存由「读前缀即断流」兜住；判定四件套，四个纯函数与 `live/channel-probe.ts` 同一实现（经 cli-kit 复用零漂移）：2xx → `isPlaceholderUrl` 占位重定向拦截（仅重定向时判，防误伤同路径）→ content-type 拒 HTML/JSON → 清单形态（URL 含 .m3u8 或 content-type 含 mpegurl）`#EXTM3U` 前缀嗅探（剥 BOM，读体失败时跳过嗅探仅凭头判定）。CLI 只做单级入口判定，不做 manifest→variant→segment 三级穿透（探针要轻，每频道请求量差 3 倍）。
- **不解析 EPG**（v1）：EPG 拉取是另一个数量级的请求量，且不影响「能不能看」。
- **源级状态**：`ok` ≥ 70%，`degraded` 30–70%，`fail` < 30%；**解析出 0 频道 = 源级 `fail`**（`reason: 'no-channels'`，L1 就没过，不进入频道探活，也不会除以零）。
- **报告层级**：频道级 Observation 带 `parentSourceId`，源级 Observation 是聚合结果（带 `channelStats: { total, ok?, fail? }`——ok/fail 只在探过频道时填写，`--no-channels` 时只有 total 且源级 `reason: 'channels-skipped'`，否则 `ok:0/N` 会被读成「全挂」）。`summary` **只统计源级实体**，不把频道数混进去——否则一个 200 频道的订阅会让 `total` 爆掉。

### 7.4 judge.ts（纯函数）

输入 `ProbeFacts`，输出状态。**所有阈值集中在这个文件**，便于单测与后续调参。

```ts
type Status = 'ok' | 'degraded' | 'fail' | 'skipped'

// video
// fail    : 网络错误 / 非 2xx / 响应无法解析 / 超时
// degraded: L1 通，但 search 自洽失败、detail 为空、或 L3 播放地址不可达
// skipped : drpys 无网关 / emby 无凭据 / 能力未声明 / 截止时间到
// ok      : 所选深度全部通过
```

`skipped` 是第四态，必须显式存在，否则「无法探测」会被错误地算成 fail，污染退出码与统计。

**`enabled: false` 的源默认根本不进探测队列**，既不出现为 `ok` 也不出现为 `skipped`——它们不是「探测不了」，是「用户不想用」。显式 `--include-disabled` 时**正常探测、状态照实记**，Observation 加 `disabled: true` 标记（表格里加 `[disabled]` 前缀）——探测了却记 `skipped` 是自相矛盾的：请求照发、结论却是「没探」，浪费请求且毫无信息量。这条避免默认报告被已停用源淹没，又不挡「停用源还活着吗」的检查。

### 7.5 scheduler.ts

- 全局并发：默认 8，`--concurrency N`（上限 64）。
- 单请求超时：`--timeout` 统一（默认 10s）——video L0 采样 / L3 播放探测 / 播放页兜底与 live 清单拉取 / 频道探活全部收参生效，无静默封顶（总量由 `--deadline` / `--channel-sample` 兜底，报告 `options.timeoutMs` 如实记录）。
- **每主机并发上限 4**：避免对同一 CDN 形成小规模压测。
- 重试：默认 0；`--retries 1` 时只对网络错误重试，HTTP 4xx/5xx 不重试（重试会掩盖真实不稳定）。
- 全局截止：默认 5 分钟，`--deadline`；超时后未开始的源记 `skipped`，`reason: 'deadline'`。

---

## 8. 报告契约

### 8.1 ProbeReport（JSON）

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-10-27T12:00:00.000Z",
  "toolVersion": "0.1.0",
  "options": {
    "depth": 2,
    "samples": 1,
    "channelSample": null,
    "retries": 0,
    "timeoutMs": 10000,
    "deadlineMs": 300000,
    "concurrency": 8,
    "includeDisabled": false,
    "channels": true,
    "strictMobile": false,
    "redact": true
  },
  "providers": [
    { "id": "builtin", "packVersion": "2026.10.27", "sourceCount": 32, "error": null, "notes": [] },
    { "id": "webdav", "packVersion": "sync-2026-10-26T…", "sourceCount": 18, "error": null,
      "notes": ["直播源不在同步快照内"] }
  ],
  "conflicts": [
    { "domain": "video", "key": "t0|https://a.example.com/api.php/provide/vod",
      "kept": "webdav", "dropped": "builtin" }
  ],
  "summary": { "total": 50, "ok": 30, "degraded": 8, "fail": 10, "skipped": 2 },
  "observations": [
    {
      "entity": "source",
      "domain": "video",
      "sourceId": "tvbox_my_ffzy",
      "name": "非凡资源",
      "type": "t1",
      "status": "ok",
      "cleartext": false,
      "latencyMs": 213,
      "checkedAt": "2026-10-27T12:00:03.120Z",
      "depth": 2,
      "samples": 1,
      "checks": {
        "categories": { "ok": true, "count": 12 },
        "search": { "ok": true, "probeName": "…", "hits": 3, "selfHit": true },
        "detail": { "ok": true, "playUrlCount": 1, "lineCount": 2 },
        "play": { "ok": null, "reason": "depth<3" }
      },
      "error": null
    },
    {
      "entity": "channel",
      "domain": "live",
      "sourceId": "tvbox_my_live",
      "parentSourceId": "tvbox_my_live",
      "channelName": "CCTV-1",
      "status": "ok",
      "cleartext": false,
      "latencyMs": 88,
      "checkedAt": "2026-10-27T12:00:04.010Z",
      "depth": 3,
      "error": null
    }
  ]
}
```

- `schemaVersion` 与 `toolVersion` 分离：前者是契约版本，后者是工具版本。
- **`options` 记录全部影响输出的选项**（不只 CLI 默认值有异的那些）——报告要可 diff，两次运行的任何差异都必须能从 `options` 归因，否则 `--strict-mobile` 与普通运行的 diff 分不清是谁造成的。
- **`summary.total` 只统计 `entity: 'source'`**；频道级 Observation 单独存在，不参与汇总（见 §7.3）。
- 字段叫 `checks` 而不是 `capabilities`：`capabilities` 在 `ICmsAdapter` 里已经有确定含义（源**声明**支持什么），这里记的是探针**观测到**什么，两者不能共用一个词。
- 所有 URL 默认脱敏（§10.3）。
- 报告**不含**任何用户凭据、同步密码、API key。

### 8.2 表格输出（TTY 默认）

```
STATUS    NAME             TYPE      LATENCY  CHECKS                    ERROR
ok        非凡资源          t1        213ms    cat:12 search:self ok
degraded  某资源            t0        1.2s     cat:8 search:0 hits       search-no-self-hit
fail      …                t4        —        —                         http-403
skipped   某 drpy 源        t4-drpys  —        —                         local-gateway-required

50 sources · 30 ok · 8 degraded · 10 fail · 2 skipped
```


- 非 TTY 自动退回 JSON（管道友好）。
- `--table` / `--json` 强制指定。
- 宽字符用 `string-width` 计算（中文源名对齐）。

---

## 9. CLI 命令树

```
zplayer [options] <command>

Commands:
  probe                         探测源（供应方由 --from 决定）
  source list                   列出已登记订阅
  source add <url> [--name N]   登记订阅
  source remove <id|url>        移除订阅
  pack info                     显示内置包元信息与 checksum
  config path|show|set <k> <v>  配置读写

Options:
  --from <builtin|subscription|webdav|all>   选择供应方（默认 all）
  --domain <video|live|all>                  域过滤（默认 all）
  --deep                                     L3 深度
  --samples <n>                              延迟采样次数（默认 1）
  --channel-sample <n>                       live 频道抽样数（默认全部探；几百频道的源用它限流）
  --retries <n>                              网络错误重试次数（默认 0；4xx/5xx 永不重试）
  --concurrency <n>                          全局并发（默认 8）
  --timeout <dur>                            单请求超时（默认 10s）
  --deadline <dur>                           全局截止（默认 5m）
  --refresh                                  忽略订阅缓存
  --include-disabled                         连 enabled:false 的源一起正常探测（Observation 标记 disabled: true）
  --no-channels                              关闭频道级探活与输出（默认开；commander v14 不认
                                             '--x / --no-x' 联合声明，negation 只能单独声明）
  --json | --table                           输出格式
  --no-redact                                关闭 URL 脱敏（默认开；TTY 下二次确认）
  --strict                                   degraded 也返回非 0
  --strict-mobile                            http:// 源降级为 degraded（模拟移动端限制）
  --verbose                                  打印每个请求
```

（v1 输出无颜色，`--no-color` 无意义，不设此 flag。）

命令里**不再提供位置参数式的 `probe builtin`**，供应方统一由 `--from` 指定——两套写法并存只会制造歧义。

### 退出码

| 码 | 含义                                     |
| - | -------------------------------------- |
| 0 | 全部 `ok` 或 `skipped`                    |
| 1 | 存在 `fail`（或 `--strict` 下存在 `degraded`） |
| 2 | 用法错误 / 配置错误 / 报告写入失败                   |
| 3 | 所有 provider 都加载失败（无法运行）                |

---

## 10. 配置与安全

### 10.1 配置位置

- macOS/Linux：`$XDG_CONFIG_HOME/zplayer-cli/config.json`，缺省 `~/.config/zplayer-cli/config.json`
- Windows：`%APPDATA%\zplayer-cli\config.json`
- 首次写入时 `chmod 0600`；已存在但权限过宽 → 警告并提示 `chmod`。

```json
{
  "subscriptions": [],
  "webdav": {
    "endpoint": "https://dav.example.com/dav/",
    "remotePath": "/zplayer/",
    "username": "…",
    "password": "…",
    "syncPassword": "…"
  }
}
```

### 10.2 凭据优先级

环境变量 > 配置文件：

- `ZPLAYER_WEBDAV_PASSWORD`
- `ZPLAYER_SYNC_PASSWORD`
- `ZPLAYER_WEBDAV_USERNAME`

便于 CI 使用而不落盘。v2 再考虑系统钥匙串。

### 10.3 脱敏

- 报告与日志里所有 URL 的 query 参数，命中 `token|key|sign|auth|password|secret|drpy_token|SecurityKey` 时替换为 `***`。
- 表格输出默认只显示 host。
- `--no-redact` 需要显式指定，且在 TTY 下二次确认。

---

## 11. 测试策略

| 层      | 内容                                                                              | 是否联网 |
| ------ | ------------------------------------------------------------------------------- | ---- |
| 单元     | `judge.ts` 全分支、`merge.ts` 去重/冲突、`redact.ts`、SourcePack schema 校验                | 否    |
| 契约     | 用现有 shared fixtures 跑 adapter 解析（`video/__tests__`、`tvbox/__tests__`、`live` 解析） | 否    |
| 集成     | 本地假 CMS 服务（t0 XML / t1 JSON / t4 catvod 三种响应）+ 假 m3u 服务，断言 L0–L3 状态             | 否    |
| 门禁     | §5.1 两层门禁：纯 Node `import('@zplayer/shared/cli-kit')` 不抛错 + esbuild metafile 断言无 `vue`/`pinia`/`persist-migrations`/`abort-shim` | 否    |
| 冒烟（可选） | `ZPLAYER_SMOKE=1` 时对真实内置包跑 L1，CI 默认不执行                                          | 是    |

- 假服务参考 `scripts/test-proxy-m3u8-rewrite.mjs` 的起服务方式，不引入新测试框架。
- 每个 `status` 都要有至少一条用例，`skipped` 必须有专门用例（drpys 无网关、emby 无凭据）。

---

## 12. 明确延后（含理由）

见 §3.2。这里只强调三条**不可逆**的：

1. **不做 SourceDiscovery。** 「自动找到新源」的瓶颈在候选供应链，不在探测能力；内置包是「维护者在构建期筛选、可审计、可复现」的模型，运行时上网找源会把这两条都打掉。要做就单独立项，不进 CLI。
2. **不做 L4 / 广告统计。** 真实原因是**成本与职责**：L4 要拉 master、逐个 variant、再解析分片，单源请求量涨 5–10 倍，而「能不能看」在 L3 已经回答了；广告情况属于播放链的观测数据，应由 App 播放端上报，不该让探针下载分片去推断。  
   （注：`@zplayer/m3u8-strip` 是个包，CLI import 它属于**复用**，不构成「第四份实现」。三处一致性约定约束的是「手抄算法」，不是「增加消费者」——这条在审计时被写错过，特此更正。）
3. **不做 `--apply`。** 单次失败不代表源坏了；没有跨次历史就自动停用，是在拿用户配置开玩笑。

---

## 13. 风险与未决

### 13.1 `@zplayer/shared/cli-kit` 的纯洁性

风险：未来有人往 `source-health.ts` / `site-probe.ts` 里加 store 依赖，CLI 构建即挂。  
缓解：§11 的门禁测试（纯 Node import + 模块图断言）。

### 13.2 同步快照不含 IPTV 源

`SYNC_DOMAINS`（`packages/shared/src/sync/domains.ts:233`）没有 `iptv` 域，只有 `live-favorite`。因此 webdav provider 只能供 video。

**决策：v1 接受该限制，在报告 `notes` 里明示。** 若后续要让 IPTV 源也走 WebDAV，需要先在 App 侧加 `iptv` 同步域（独立变更，不在本设计范围）。

### 13.3 drpy 源的 CLI 语义

`mapSiteToSite` 对 drpy 源要求 `drpyGatewayUrl`（本地网关，`127.0.0.1`），CLI 一般没有。v1 统一记 `skipped` 并在汇总里单列——**不能算进 fail，否则用户会以为订阅坏了**。

### 13.4 内置包的分发立场

真实 `builtin/sources.json` 进 `.gitignore`，公开仓库只有空包示例。发布构建注入。风险是构建流程被绕过（有人手动提交了 sources.json）→ 加一条 pre-commit / CI 检查：`builtin/sources.json` 若被 git 跟踪则构建失败。

### 13.5 npm 包名

`@zplayer/cli` 需要 npm scope `@zplayer` 的所有权。若无法获得，退路是 `zplayer-cli` 无 scope 名（可能与现有包冲突，需先 `npm view` 确认）。

### 13.6 共享代码的 Node 兼容面

`shared/core` 里可能有 `uni` / 浏览器 API 的残留引用。P0 的 cli-kit 门禁测试会暴露；届时只做**最小条件分支**，不重构 shared。

### 13.7 探针结论与手机端行为不一致（`cleartext`）

**这是本设计里最容易被误读成"误报"的一条。** Node 没有 iOS ATS，也没有 Android 9+ 的 `usesCleartextTraffic` 限制，所以 `http://` 源在 CLI 上 `ok`、在移动端被系统静默拦截（`request:fail` 且无具体原因，见 CLAUDE.md 的排查章节）。探针与 App 说同一句话的前提是「运行环境也一致」——这一点在移动端天然不成立。

缓解（§7.2 已定，此处登记风险）：

- 报告每条 Observation 带 `cleartext: boolean`，摘要单独输出警示行；
- `--strict-mobile` 把 cleartext 源降级为 `degraded` / `cleartext-blocked-on-mobile`，给做移动端预检的用法；
- 默认不降级——CLI 说「我这台机器上它确实通」是事实，不能因为另一个平台会拦就谎报失败。

**未决**：是否要内置一份「已知只在移动端可用的源」豁免名单（例如运营商 IPTV 内网 m3u 必须走 http + 内网）。v1 不做，观察实际反馈。

---

## 14. 实施顺序（供后续 plan 展开）

| 阶段 | 内容                                                                                                      | 验收                                                                                                                                                                                                                        |
| -- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0 | ① §5.1 的 10 文件 barrel import 重构（零行为变化）② `@zplayer/shared/cli-kit` 子入口 ③ 两层门禁 ④ `NodeFetchHttpClient` 注入 | 门禁两层全绿（纯 Node import 不抛错 + esbuild metafile 无 `vue`/`pinia`/`persist-migrations`/`abort-shim`）；mobile 既有 vitest（m3u8-strip 17 cases + verify:ploader）全绿，证明重构零行为变化（**不跑全仓 type-check**：有预先存在的类型错误，分不清新旧——验证靠测试 + 门禁）；`createAdapter(site).getCategories()` 在 Node 下能真实发出请求 |
| P1 | `apps/cli` 骨架 + config store + `source add/list/remove`                                                 | 命令可用，配置 0600                                                                                                                                                                                                              |
| P2 | `builtin` provider + 注入脚本 + `pack info`                                                                 | 空包可跑，注入脚本有 schema 校验                                                                                                                                                                                                      |
| P3 | `subscription` provider（tvbox + m3u）                                                                    | 假订阅服务集成测试                                                                                                                                                                                                                 |
| P4 | `webdav` provider（含解密）                                                                                  | 用真实快照 fixture 解密成功                                                                                                                                                                                                        |
| P5 | video probe L0–L3 + judge + scheduler                                                                   | 假 CMS 三类型测试                                                                                                                                                                                                               |
| P6 | live probe + 源级聚合                                                                                       | 假 m3u 测试                                                                                                                                                                                                                  |
| P7 | report 渲染 + 退出码 + 脱敏                                                                                    | 快照测试                                                                                                                                                                                                                      |
| P8 | npm 发布流水线                                                                                               | `npx @zplayer/cli probe --from builtin` 可跑                                                                                                                                                                                |
| P9 | `bun build --compile` CI 矩阵                                                                             | 三平台产物可执行                                                                                                                                                                                                                  |

**P0 是硬门禁**：不通过就不写 P1 之后的任何代码，否则会在 P5 发现整个架构进不了 Node。
