# ZPlayer CLI（v1 源探针）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增 `apps/cli` workspace 包 + `@zplayer/shared/cli-kit` 纯净子入口，实现 `zplayer probe` 命令：从 builtin/subscription/webdav 三种 SourceProvider 加载视频源与直播源，用与 App 同一套 shared adapter 探测 L0–L3，输出可 diff 的 JSON/表格报告。

**Architecture:** 四层——Provider 层（输出统一 SourcePack → merge.ts 合并去重成 SourceSet）→ ProbeEngine（video.ts/live.ts 复用 `createAdapter`，judge.ts 纯函数判定，scheduler.ts 并发/超时/每主机限流）→ Report 层（schema + JSON/表格渲染 + 脱敏）。传输层启动时注入 `NodeFetchHttpClient`（与 desktop `FetchHttpClient` 语义对齐）。

**Tech Stack:** TypeScript（复用 `@zplayer/shared` src 直编）、esbuild bundle（`--define` 注入内置包）、vitest（catalog 版）、commander、string-width。Node ≥ 20。

**Spec:** `docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md`（术语：`CONTEXT.md` §9；前置决策：`docs/adr/0003-cli-ts-reuse-shared-not-go.md`）。

## 全局约束（每个任务隐含遵守）

- **零业务重写**：adapter/解析/解密一律 import `@zplayer/shared`；CLI 内新写的纯函数（judge/merge/redact）不许复制 shared 已有逻辑。
- **P0 硬门禁**（Task 1–4）：门禁两层全绿之前，不写 Task 5 之后的任何代码。门禁 = ① 纯 Node 环境（tsx，非 vitest）`import('@zplayer/shared/cli-kit')` 不抛错；② esbuild metafile 断言产物模块图无 `vue` / `pinia` / `vue-demi` / `persist-migrations` / `abort-shim`。
- **门禁红线**：`cli-kit.ts` 只允许白名单 `export *`；新增导出前确认目标文件零 `defineStore` / 零 `vue` import / 零 barrel import / 零副作用 import。`Site` 等来自 store 文件的类型只许 `export type`（编译期擦除）。
- **非 2xx 不抛错**：`NodeFetchHttpClient` 与 desktop `FetchHttpClient` 语义对齐（返回 `{data, statusCode}` 由调用方判）；`params` 跳过 `undefined`/`null`/`''`；`userAgent` 覆盖默认 UA；`timeout` 用 `AbortSignal.timeout`；`responseType:'arraybuffer'` 回 `Uint8Array`（与 desktop web fetch 路径一致）。
- **重试纪律**：默认 0 次；`--retries N` 只对网络错误/超时重试，HTTP 4xx/5xx 永不重试。
- **skipped 是第四态**：drpys 无网关 / emby 无凭据 / 能力未声明 / deadline 截止 = `skipped`，绝不并进 `fail`。
- **报告纪律**：`summary` 只统计 `entity:'source'`；URL query 凭据默认脱敏；报告不含任何凭据/密码/API key；`options` 记录全部影响输出的选项。
- **验证口径**：不跑全仓 type-check（mobile 有存量类型债）；验证 = 相关包 vitest + `verify:ploader` + 两层门禁 + 各任务专项测试。
- **命令**：Turborepo + pnpm，从根目录跑 `pnpm --filter <pkg> <script>`。commit 信息中文 conventional（`feat(cli): …` / `refactor(shared): …`）。
- **Mimosa commit 拦截**：若 `git commit` 被存量误报拦截，用户已授权 `git -c core.hooksPath=/dev/null commit`。

## Review Focus（spec 暗示但无单测直接覆盖的失败模式，最易咬人）

1. **HTTP 4xx/5xx 被重试放大**——重试只认网络错误/超时；期望：403/404/500 一次都不发第二遍。→ Task 11 用例「4xx 不重试」。
2. **非 2xx 被当异常抛出**（desktop 语义对齐破坏，`fetchTvboxConfig` 依赖 statusCode 不抛）→ Task 4 用例「404 返回 {data, statusCode} 不 throw」。
3. **`summary` 把频道数混进 total**（一个 200 频道订阅让汇总爆炸）→ Task 14 用例「频道级 Observation 不进 summary」。
4. **skipped 并进 fail 污染退出码**（drpys/emby 源让脚本误报 1）→ Task 14 用例「全 skipped 退出码 0」。
5. **URL 凭据泄漏进报告**（subscription/webdav URL 带 token/sign）→ Task 6 脱敏单测 + Task 14 e2e 断言报告无明文凭据。

---

## 与 spec 的三处已核实修正（执行者必读）

spec 定稿后勘察发现三处盲点，本计划按以下口径执行（均已对齐 spec 的意图）：

1. **barrel 重构是 12 个文件，不是 spec §5.1 的 10 个**。除 9 个 adapter + `tvbox/client.ts` 外，emby 链路的 `emby/client.ts` 与 `emby/progress.ts` 也从 `'../core'` barrel 取符号（factory → emby adapter → 这两个文件，都在 cli-kit 传递闭包里）。
2. **emby adapter 与 Pinia 的运行时耦合必须拆**（spec 未列，但它是 `pinia` 进 CLI bundle 的唯一通道）：`video/adapters/emby.ts:12` 静态 import `useEmbyStore`。解法 = 照 `emby/progress.ts` 既有的 `bindEmbyServerResolver` 模式加 store-free 解析缝 `emby/server-lookup.ts`（Task 2）。CLI 侧无 store → `lookupEmbyServer` 返回 undefined → adapter 抛既有错误 → 引擎按 `skipped:'credentials-required'` 记录（凭据只存在于 App 本机 store，CLI 进程永远读不到，spec 表格「有 key 则正常探」的分支在 CLI 不可达，如实记 skipped）。
3. **L3 播放地址必须先拆「第N集$url」复合串再解析**。spec §7.2 伪代码把 `detail.playUrls[0][0]` 原样传给 `getPlayUrl`——但 App 侧口径是先 `parseEpisodeUrl` 拆复合串（`apps/desktop/src/composables/usePlaybackSource.ts:33`，Player.vue:769 同款），直接传复合串会让直链源探测到垃圾 URL。CLI 在 `src/probe/episode.ts` 实现孪生纯函数（与 `apps/extension/src/shared/episodes.ts::parseEpisodeCompound` 同款已登记先例，注释指回两端原实现）。

另：spec §6.4 的「先判断明文/密文再解密」分支**不必手写**——`shared/sync/crypto.ts::decryptRemoteContent(password|undefined, raw)` 已封装三态（明文直通 / v1 直接解密 / v2 gzip 先解压再解密），直接复用。

---

## 文件结构总览

```
packages/shared/
├── src/cli-kit.ts                                   # Task 3 新增（白名单子入口）
├── src/emby/server-lookup.ts                        # Task 2 新增（store-free 解析缝）
├── src/emby/stores/emby.ts                          # Task 2 改（自绑定 lookup）
├── src/emby/{client,progress}.ts                    # Task 1 改（barrel→core/http）
├── src/video/adapters/{9 个}.ts                     # Task 1 改（barrel→直接文件）
├── src/video/adapters/emby.ts                       # Task 2 改（拆 pinia import）
├── src/tvbox/client.ts                              # Task 1 改
├── scripts/verify-cli-kit.mts                       # Task 3 新增（门禁①）
└── package.json                                     # Task 3 改（exports + verify 脚本）

apps/cli/
├── package.json / tsconfig.json / vitest.config.ts  # Task 4 新增
├── scripts/build.mjs                                # Task 4 新增（esbuild + 门禁②）
├── scripts/inject-builtin-pack.mjs                  # Task 6 新增
├── scripts/builtin-define.mjs                       # Task 6 新增
├── builtin/sources.example.json                     # Task 6 新增（提交，空包）
├── builtin/sources.json                             # gitignore（Task 6）
├── src/
│   ├── main.ts            # Task 5 入口（commander + runCli 可测出口）
│   ├── globals.d.ts       # Task 4（__BUILTIN_SOURCES__ 声明）
│   ├── platform/node-fetch-client.ts   # Task 4（NodeFetchHttpClient + httpProbe + install）
│   ├── redact.ts          # Task 6
│   ├── config/store.ts    # Task 5（路径/0600/env 凭据）
│   ├── providers/{types,builtin,subscription,webdav,merge}.ts   # Task 6/7/8/9
│   ├── probe/{episode,judge,scheduler,video,live}.ts            # Task 10/11/12/13
│   ├── report/{schema,render-json,render-table}.ts              # Task 14
│   └── commands/{probe,source,pack,config}.ts                   # Task 5/6/14
└── test/
    ├── fixtures/{tvbox-config.json,channels.m3u,channels.txt,providers.m3u}
    ├── helpers/server.ts  # node:http 假服务
    └── *.test.ts          # 各任务新增
.github/workflows/cli.yml  # Task 15（publish + bun compile 矩阵）
AGENTS.md                  # Task 15（apps/cli 架构条目）
```

---

### Task 1: shared 内 12 处 barrel import 重构（零行为变化）

**Files:**
- Modify: `packages/shared/src/video/adapters/{t0-xml,t1-json,t3-alist,t3-appys-v2,t4-catvod,t4-drpys,t4-drpyjs0,bilibili,emby}.ts`
- Modify: `packages/shared/src/tvbox/client.ts`、`packages/shared/src/emby/client.ts`、`packages/shared/src/emby/progress.ts`

**Interfaces:**
- Consumes: `core/http.ts` / `core/utils.ts` / `core/wbi-sign.ts` 现有导出（签名零变化）。
- Produces: 上述 12 个文件不再 import 任何 barrel（`@zplayer/shared/core` / `@zplayer/shared/video` / `'../core'`），运行时依赖图收窄为单文件。后续 cli-kit 白名单依赖这一点。

- [ ] **Step 1: 逐文件替换 import（只改路径，零行为变化）**

| 文件 | 旧 import | 新 import |
|---|---|---|
| `t0-xml.ts:1-2` | `import { http } from '@zplayer/shared/core'` + `import { cleanDesc } from '@zplayer/shared/core'` | `import { http } from '../../core/http'` + `import { cleanDesc } from '../../core/utils'` |
| `t1-json.ts:1-2` | 同上 | 同上 |
| `t3-alist.ts:2` | `import { http } from '@zplayer/shared/core'` | `import { http } from '../../core/http'` |
| `t3-appys-v2.ts:1-2` | 同 t0-xml | 同 t0-xml |
| `t4-catvod.ts:1-2` | 同 t0-xml | 同 t0-xml |
| `t4-drpys.ts:1-2` | 同 t0-xml | 同 t0-xml |
| `t4-drpyjs0.ts:1-2` | 同 t0-xml | 同 t0-xml |
| `bilibili.ts:1-3` | 上述两行 + `import { BILI_HEADERS, signedGet } from '@zplayer/shared/core'` | `../../core/http` + `../../core/utils` + `import { BILI_HEADERS, signedGet } from '../../core/wbi-sign'` |
| `emby.ts:6` | `import { cleanDesc } from '@zplayer/shared/core'` | `import { cleanDesc } from '../../core/utils'`（Task 2 再拆 pinia，本任务只动这一行） |
| `tvbox/client.ts:4` | `import { proxyUrl, useHttpClient } from '../core'` | `from '../core/http'` |
| `emby/client.ts:11` | `import { proxyUrl, useHttpClient } from '../core'` | `from '../core/http'` |
| `emby/progress.ts:5` | `import { proxyUrl, useHttpClient } from '../core'` | `from '../core/http'` |

注意：`t3-alist.ts` 的 http import 在第 2 行（第 1 行是 `./types`），替换时保序。相对路径深度：adapters 在 `src/video/adapters/` → `../../core/*`；tvbox/emby 在 `src/tvbox|emby/` → `../core/*`。

- [ ] **Step 2: 验证零 barrel 残留**

Run: `grep -rn "from '@zplayer/shared/core'\|from '../core'" packages/shared/src/video/adapters packages/shared/src/tvbox/client.ts packages/shared/src/emby/client.ts packages/shared/src/emby/progress.ts`
Expected: 无输出（emby.ts 将在 Task 2 处理 store import，此步允许 `emby.ts` 里 0 条 core 相关行）。

- [ ] **Step 3: 跑受影响包测试**

Run: `pnpm --filter @zplayer/shared test && pnpm --filter @zplayer/mobile test && pnpm --filter @zplayer/mobile verify:ploader && pnpm --filter @zplayer/m3u8-strip test`
Expected: 全绿（shared 697+ 用例、mobile 113 用例、ploader 17 cases、m3u8-strip 17 cases）。任何失败 = 重构引入行为变化，停下排查。

- [ ] **Step 4: Commit**

```bash
git add packages/shared/src/video/adapters packages/shared/src/tvbox/client.ts packages/shared/src/emby/client.ts packages/shared/src/emby/progress.ts
git commit -m "refactor(shared): adapter/emby/tvbox 直连 core 单文件，斩断 barrel 传递依赖（CLI cli-kit 前置）"
```

---

### Task 2: emby 适配器与 Pinia 解耦（server-lookup 缝）

**Files:**
- Create: `packages/shared/src/emby/server-lookup.ts`
- Modify: `packages/shared/src/video/adapters/emby.ts`（拆 pinia import）、`packages/shared/src/emby/stores/emby.ts`（自绑定）、`apps/desktop/src/main.js`、`apps/mobile/src/main.ts`、`apps/tv/src/main.ts`（各 +1 行保证启动期加载绑定）
- Test: `packages/shared/src/emby/__tests__/server-lookup.test.ts`

**Interfaces:**
- Consumes: `EmbyServer`（`emby/types.ts`，类型）。
- Produces: `bindEmbyServerLookup(fn: (serverId: string) => EmbyServer | undefined): void`、`lookupEmbyServer(serverId: string): EmbyServer | undefined`。adapter `server()` 改为经 `lookupEmbyServer` 取凭据；未绑定/查不到时抛**与现状逐字相同**的错误文案。

- [ ] **Step 1: 写失败测试**

```ts
// packages/shared/src/emby/__tests__/server-lookup.test.ts
import { describe, expect, it, beforeEach } from 'vitest'
import { bindEmbyServerLookup, lookupEmbyServer } from '../server-lookup'

describe('emby server-lookup 缝', () => {
  beforeEach(() => bindEmbyServerLookup(() => undefined))

  it('未绑定/绑定为空时返回 undefined（CLI 形态）', () => {
    bindEmbyServerLookup(() => undefined)
    expect(lookupEmbyServer('nope')).toBeUndefined()
  })

  it('绑定后按 serverId 解析', () => {
    bindEmbyServerLookup(id => (id === 's1' ? ({ id: 's1', accessToken: 't', userId: 'u' } as any) : undefined))
    expect(lookupEmbyServer('s1')?.id).toBe('s1')
    expect(lookupEmbyServer('s2')).toBeUndefined()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/shared test -- emby/__tests__/server-lookup`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 server-lookup.ts（store-free，零依赖）**

```ts
// packages/shared/src/emby/server-lookup.ts
// Emby 服务器凭据解析缝（照 progress.ts 的 bindEmbyServerResolver 同款模式）。
// emby store（pinia）在本模块加载时自绑定；CLI 等无 pinia 环境不加载 store →
// lookupEmbyServer 返回 undefined，调用方按「凭据不可得」处理。
// 本文件必须保持零 vue / 零 pinia 依赖（cli-kit 门禁②扫 pinia，见 apps/cli/scripts/build.mjs）。
import type { EmbyServer } from './types'

export type EmbyServerLookup = (serverId: string) => EmbyServer | undefined

let lookup: EmbyServerLookup | null = null

export function bindEmbyServerLookup(fn: EmbyServerLookup): void {
  lookup = fn
}

export function lookupEmbyServer(serverId: string): EmbyServer | undefined {
  return lookup?.(serverId)
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/shared test -- emby/__tests__/server-lookup`
Expected: PASS（2 用例）。

- [ ] **Step 5: 改 adapter `server()` 并拆 pinia import**

`video/adapters/emby.ts`：
- 删除第 12 行 `import { useEmbyStore } from '../../emby/stores/emby'`，新增 `import { lookupEmbyServer } from '../../emby/server-lookup'`。
- `server()`（原 28-35 行）改为：

```ts
  private server() {
    const server = lookupEmbyServer(this.serverId)
    if (!server) throw new Error('Emby 服务器不存在（已被移除？）')
    if (!server.accessToken || !server.userId) {
      throw new Error('Emby 服务器未登录或登录已失效，请到 设置→Emby 重新登录')
    }
    return server
  }
```

- `beginEmbyPlayback` import（`../../emby/progress`）保留——progress.ts 在 Task 1 已 store-free。

`emby/stores/emby.ts`：在第 40 行 `bindEmbyServerResolver(...)` 之后追加同款自绑定（deferred 闭包，模块加载即注册、调用时才触 pinia）：

```ts
  bindEmbyServerLookup((serverId: string) => useEmbyStore().servers.find(s => s.id === serverId))
```

顶部加 `import { bindEmbyServerLookup } from '../server-lookup'`。

- [ ] **Step 6: 三个 app 入口 +1 行，保证启动期注册绑定**

改动前行为 = adapter 静态 import store → store 模块必被加载。拆缝后必须有人加载 store，否则绑定缺失、App 内 emby 探测回归。三个入口各加一行（放在现有 shared import 邻近）：

```ts
// apps/desktop/src/main.js（`useSettingStore...` 那行附近）
import '@zplayer/shared/emby' // emby store 自绑定 server-lookup（adapter 已与 pinia 解耦，启动期必须注册）
```

```ts
// apps/mobile/src/main.ts、apps/tv/src/main.ts 同款一行
import '@zplayer/shared/emby' // emby store 自绑定 server-lookup（启动期注册，否则 emby 源探测报「服务器不存在」）
```

- [ ] **Step 7: 回归验证**

Run: `pnpm --filter @zplayer/shared test && pnpm --filter @zplayer/mobile test`
Expected: 全绿（emby 既有 `__tests__/emby-client.test.ts` 等）。

- [ ] **Step 8: Commit**

```bash
git add packages/shared/src/emby packages/shared/src/video/adapters/emby.ts apps/desktop/src/main.js apps/mobile/src/main.ts apps/tv/src/main.ts
git commit -m "refactor(shared): emby adapter 经 server-lookup 缝取凭据，斩断 pinia 运行时耦合（CLI 门禁前置）"
```

---

### Task 3: `@zplayer/shared/cli-kit` 子入口 + 门禁①

**Files:**
- Create: `packages/shared/src/cli-kit.ts`、`packages/shared/scripts/verify-cli-kit.mts`
- Modify: `packages/shared/package.json`（exports + scripts）

**Interfaces:**
- Produces（后续所有 CLI 任务的唯一 shared 消费面）：`@zplayer/shared/cli-kit` 导出 spec §5.1 白名单 + `export type { Site }`。关键符号：`setPlatformHttp`/`useHttpClient`/`http`/`proxyUrl`（core/http）、`HttpError`/`describeHttpError`/`isHttpError`（core/http-error）、`parallelWithLimit`（core/concurrency）、`cleanDesc`（core/utils）、`BILI_HEADERS`/`signedGet`（core/wbi-sign）、`createAdapter`/`ICmsAdapter`/`CmsCapabilities`/`CmsCategory`/`CmsVideoList`/`CmsVideoDetail`/`CmsPlayUrl`（video/adapters/*）、`isSearchRelevant`/`filterRelevantResults`（search-relevance）、`resolveMediaFromPlayPage`（play-page-resolve）、`fetchTvboxConfig`/`TvboxFetchError`/`TVBOX_FETCH_TIMEOUT`（tvbox/client）、`parseTvboxConfig`/`mapSiteToSite`/`mapLivesToSources`/`TvboxParseError`（tvbox/parse）、`detectIptvFormat`/`parseM3uSource`/`parseTxtSource`（live/iptvParser）、`IptvSource`/`Channel`（live/types）、`decryptRemoteContent`（sync/crypto）、`Site`（type-only）。

- [ ] **Step 1: 写门禁①脚本（纯 Node 环境 import，不抛错 + 关键导出存在）**

```ts
// packages/shared/scripts/verify-cli-kit.mts
// 门禁①：纯 Node 环境（tsx，无 vitest 插件/DOM 全局）import cli-kit 不抛错。
// 只测 import 成功不够 —— 配套 esbuild metafile 断言在 apps/cli/scripts/build.mjs（门禁②）。
import { createRequire } from 'node:module'

const cliKit = await import('@zplayer/shared/cli-kit')

const required = [
  'setPlatformHttp', 'useHttpClient', 'http', 'proxyUrl', 'proxyResourceUrl',
  'HttpError', 'describeHttpError', 'isHttpError', 'parallelWithLimit', 'cleanDesc',
  'BILI_HEADERS', 'signedGet',
  'createAdapter', 'fullCmsCapabilities',
  'isSearchRelevant', 'filterRelevantResults', 'resolveMediaFromPlayPage',
  'fetchTvboxConfig', 'TvboxFetchError', 'parseTvboxConfig', 'mapSiteToSite', 'mapLivesToSources',
  'detectIptvFormat', 'parseM3uSource', 'parseTxtSource',
  'decryptRemoteContent', 'isSyncStale',
] as const

const missing = required.filter(k => !(k in cliKit))
if (missing.length) {
  console.error('[verify-cli-kit] 缺失导出:', missing.join(', '))
  process.exit(1)
}
// 副作用哨兵：abort-shim / persist-migrations 若被拖进来不会报错但会污染模块图，
// 这里靠 import 成功 + 门禁②兜底；此断言锁「注入点可用」。
const req = createRequire(import.meta.url)
if (!req) process.exit(1)
console.log('[verify-cli-kit] ok —', required.length, 'exports verified')
```

- [ ] **Step 2: 写 cli-kit.ts（白名单，逐字照此）**

```ts
// packages/shared/src/cli-kit.ts
// CLI 专用纯净子入口：只导出「零 Vue / 零 Pinia / 零 uni / 零副作用」的模块。
// 新增导出前先确认目标文件没有 import barrel、没有 defineStore、没有副作用语句。
// 门禁：packages/shared/scripts/verify-cli-kit.mts（纯 Node import）
//      + apps/cli/scripts/build.mjs（esbuild metafile 断言无 vue/pinia/persist-migrations/abort-shim）。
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
// 来自 pinia store 文件的类型只能 type-only re-export（编译期擦除，不进模块图）
export type { Site } from './video/stores/site'
```

- [ ] **Step 3: package.json 挂 exports + 脚本**

`packages/shared/package.json` 的 `exports` 对象追加（放在 `./core` 之后）：

```json
    "./cli-kit": {
      "import": {
        "types": "./src/cli-kit.ts",
        "default": "./src/cli-kit.ts"
      },
      "types": "./src/cli-kit.ts"
    },
```

`scripts` 追加：`"verify:cli-kit": "tsx scripts/verify-cli-kit.mts"`，devDependencies 追加 `"tsx": "^4.19.0"`（shared 此前无 tsx 依赖；若 root 已有可复用则免加）。

- [ ] **Step 4: 跑门禁①**

Run: `pnpm --filter @zplayer/shared verify:cli-kit`
Expected: `[verify-cli-kit] ok — 28 exports verified`。若抛 `PlatformHttp 未注入` 之外的任何错（如 pinia 侧效、uni 引用）→ 白名单有脏模块，停下修白名单。

- [ ] **Step 5: 回归 + Commit**

Run: `pnpm --filter @zplayer/shared test && pnpm --filter @zplayer/shared typecheck`

```bash
git add packages/shared/src/cli-kit.ts packages/shared/scripts/verify-cli-kit.mts packages/shared/package.json
git commit -m "feat(shared): @zplayer/shared/cli-kit 纯净子入口（CLI P0）+ 纯 Node import 门禁"
```

---

### Task 4: `apps/cli` 骨架 + NodeFetchHttpClient + 门禁②（P0 收口）

**Files:**
- Create: `apps/cli/package.json`、`apps/cli/tsconfig.json`、`apps/cli/vitest.config.ts`、`apps/cli/src/main.ts`、`apps/cli/src/globals.d.ts`、`apps/cli/src/platform/node-fetch-client.ts`、`apps/cli/scripts/build.mjs`
- Test: `apps/cli/test/node-fetch-client.test.ts`

**Interfaces:**
- Consumes: `@zplayer/shared/cli-kit`（Task 3）、`HttpClient`/`HttpRequestOptions`/`HttpResponse`/`HttpError`。
- Produces（后续任务消费）：
  - `installNodePlatformHttp(): void` —— main/测试启动第一件事。
  - `class NodeFetchHttpClient implements HttpClient`。
  - `DEFAULT_UA: string`。
  - `httpProbe(url: string, opts?: { headers?: Record<string,string>, timeoutMs?: number, range?: boolean }): Promise<{ status: number, contentType: string, finalUrl: string, latencyMs: number, firstChunk?: Uint8Array }>` —— GET（默认带 `Range: bytes=0-0`，清单探活传 `range: false` 不带），累积读前缀至多 16KB 即 cancel、首块随结果返回（undefined = 读体失败，消费方跳过内容嗅探仅凭头判定）；L3/频道探活/WebDAV 用。
  - `runCli(argv: string[], io?: { stdout?, stderr? }): Promise<number>` —— 可测入口（Task 14 e2e 直接 import）。

- [ ] **Step 1: 包骨架**

```json
// apps/cli/package.json
{
  "name": "@zplayer/cli",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "description": "zplayer CLI：与 App 同源逻辑的视频/直播源探针",
  "bin": { "zplayer": "./dist/cli.js" },
  "engines": { "node": ">=20" },
  "scripts": {
    "build": "node scripts/build.mjs",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@zplayer/shared": "workspace:*",
    "commander": "^14.0.0",
    "string-width": "^5.1.1"
  },
  "devDependencies": {
    "@types/node": "catalog:",
    "esbuild": "^0.25.0",
    "typescript": "catalog:",
    "vitest": "catalog:"
  }
}
```

```json
// apps/cli/tsconfig.json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src/**/*", "test/**/*", "scripts/**/*.mjs"],
  "exclude": ["node_modules", "dist"]
}
```

```ts
// apps/cli/vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
  },
})
```

```ts
// apps/cli/src/globals.d.ts
// 构建期由 scripts/build.mjs 经 esbuild define 注入内置源包 JSON 文本；
// 源码态（vitest/tsx）下该标识符不存在，builtin provider 用 typeof 探测兜底空包。
declare const __BUILTIN_SOURCES__: string | undefined
export {}
```

```ts
// apps/cli/src/main.ts（骨架，Task 5/6/14 逐步填充命令）
import { runCli } from './commands/probe'

const exitCode = await runCli(process.argv.slice(2))
process.exit(exitCode)
```

（`commands/probe.ts` 本任务先落最小骨架，Task 14 补全：）

```ts
// apps/cli/src/commands/probe.ts
export async function runCli(argv: string[]): Promise<number> {
  console.error('zplayer cli: 尚未实现命令（骨架）')
  return 2
}
```

- [ ] **Step 2: 写失败测试（NodeFetchHttpClient 语义对齐 desktop）**

```ts
// apps/cli/test/node-fetch-client.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { NodeFetchHttpClient, httpProbe, DEFAULT_UA } from '../src/platform/node-fetch-client'

let server: Server
let baseUrl = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: 1, echo: u.searchParams.get('q') }))
    }
    else if (u.pathname === '/404') { res.writeHead(404); res.end('nope') }
    else if (u.pathname === '/text') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('hello') }
    else if (u.pathname === '/ua') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(req.headers['user-agent'] ?? '')
    }
    else if (u.pathname === '/range') {
      res.writeHead(req.headers.range ? 206 : 200, { 'content-type': 'video/mp4' })
      res.end(Buffer.alloc(1024, 7))
    }
    else { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html></html>') }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

describe('NodeFetchHttpClient', () => {
  const client = new NodeFetchHttpClient()

  it('非 2xx 不抛错，返回 statusCode（desktop FetchHttpClient 语义对齐）', async () => {
    const res = await client.request<string>({ url: `${baseUrl}/404` })
    expect(res.statusCode).toBe(404)
    expect(res.data).toBe('nope')
  })

  it('JSON 响应预 parse；params 跳过 undefined/null/空串', async () => {
    const res = await client.request<{ ok: number, echo: string }>({
      url: `${baseUrl}/json`,
      params: { q: 'abc', skip1: undefined, skip2: null, skip3: '' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.data.ok).toBe(1)
    expect(res.data.echo).toBe('abc')
  })

  it('默认带桌面 Chrome UA；userAgent 显式覆盖', async () => {
    const r1 = await client.request<string>({ url: `${baseUrl}/ua` })
    expect(r1.data).toBe(DEFAULT_UA)
    const r2 = await client.request<string>({ url: `${baseUrl}/ua`, headers: { 'User-Agent': 'probe/1' }, userAgent: 'probe/2' })
    expect(r2.data).toBe('probe/2')
  })

  it('文本响应保持 string', async () => {
    const res = await client.request<string>({ url: `${baseUrl}/text` })
    expect(res.data).toBe('hello')
  })
})

describe('httpProbe', () => {
  it('GET + Range: bytes=0-0，返回 status/contentType/latency', async () => {
    const r = await httpProbe(`${baseUrl}/range`)
    expect(r.status).toBe(206)
    expect(r.contentType).toContain('video/mp4')
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect(r.finalUrl).toContain('/range')
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm --filter @zplayer/cli test`
Expected: FAIL（`src/platform/node-fetch-client.ts` 不存在；vitest 先装依赖：`pnpm install` 于 Task 4 Step 1 之后执行一次）。

- [ ] **Step 4: 实现 node-fetch-client.ts**

```ts
// apps/cli/src/platform/node-fetch-client.ts
// Node 传输层：与 desktop FetchHttpClient（apps/desktop/src/api/http.ts）语义对齐 ——
// 非 2xx 不抛（返回 {data, statusCode}）、JSON 嗅探预 parse、params 跳 undefined/null/''、
// AbortSignal.timeout 超时、arraybuffer 回 Uint8Array。差异只有两点：默认显式 UA
// （Node 无 Chromium 自带 UA，大量 CMS/IPTV 对空 UA 403，spec §7.2）、无 electron 分流。
import { HttpError, setPlatformHttp } from '@zplayer/shared/cli-kit'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/cli-kit'
import { redactUrl } from '../redact'

export const DEFAULT_UA
  = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export function buildRequestUrl(url: string, params?: Record<string, any>): string {
  if (!params) return url
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  return qs ? url + (url.includes('?') ? '&' : '?') + qs : url
}

export class NodeFetchHttpClient implements HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return this.request<T>({ url, method: 'GET', ...opts }).then(r => r.data)
  }

  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>, headers?: Record<string, string>, timeout?: number }): Promise<T> {
    return this.request<T>({ url, method: 'POST', data, ...opts }).then(r => r.data)
  }

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const url = buildRequestUrl(options.url, options.params)
    const method = (options.method ?? 'GET').toUpperCase()
    const headers: Record<string, string> = { 'User-Agent': options.userAgent ?? DEFAULT_UA, ...(options.headers ?? {}) }

    let body: string | undefined
    const reqContentType = headers['Content-Type'] ?? headers['content-type'] ?? ''
    if (method !== 'GET' && method !== 'HEAD' && options.data !== undefined && options.data !== null) {
      if (typeof options.data === 'string') body = options.data
      else if (reqContentType.toLowerCase().includes('application/x-www-form-urlencoded'))
        body = new URLSearchParams(options.data as Record<string, string>).toString()
      else {
        if (!reqContentType) headers['Content-Type'] = 'application/json'
        body = JSON.stringify(options.data)
      }
    }

    let resp: Response
    try {
      resp = await fetch(url, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(options.timeout ?? 10_000) })
    }
    catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const isTimeout = (typeof DOMException !== 'undefined' && err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'))
        || /timed out|abort/i.test(raw)
      if (isTimeout) throw new HttpError({ kind: 'timeout', url, raw })
      throw HttpError.from(err, url)
    }

    let data: any
    if (options.responseType === 'arraybuffer') {
      data = new Uint8Array(await resp.arrayBuffer())
    }
    else {
      const contentType = resp.headers.get('content-type') ?? ''
      if (contentType.includes('application/json')) {
        data = await resp.json()
      }
      else {
        const text = await resp.text()
        const trimmed = text.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try { data = JSON.parse(trimmed) }
          catch { data = text }
        }
        else data = text
      }
    }
    return { data: data as T, statusCode: resp.status }
  }
}

export interface HttpProbeResult {
  status: number
  contentType: string
  finalUrl: string
  latencyMs: number
}

/**
 * 探针专用轻量 GET（L0/L3/频道探活/WebDAV）：带 Range: bytes=0-0，读一个 chunk 即 cancel
 * （防忽略 Range 的上游把整段媒体拉进内存）。判定所需字段与 HttpClient 接口解耦
 * （HttpResponse 没有 headers/finalUrl，与 quality-probe / channel-probe-transport 同款取舍）。
 * redirect: 'follow'（fetch 默认），只看最终响应。
 */
export async function httpProbe(
  url: string,
  opts: { headers?: Record<string, string>, timeoutMs?: number } = {},
): Promise<HttpProbeResult> {
  const started = Date.now()
  const headers = { 'User-Agent': DEFAULT_UA, Range: 'bytes=0-0', ...(opts.headers ?? {}) }
  let resp: Response
  try {
    resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) })
  }
  catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const isTimeout = (typeof DOMException !== 'undefined' && err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'))
      || /timed out|abort/i.test(raw)
    if (isTimeout) throw new HttpError({ kind: 'timeout', url, raw })
    throw HttpError.from(err, url)
  }
  try {
    const reader = resp.body?.getReader()
    if (reader) {
      await reader.read()
      reader.cancel().catch(() => {})
    }
  }
  catch { /* 头已到手，读体失败不影响判定 */ }
  return {
    status: resp.status,
    contentType: (resp.headers.get('content-type') ?? '').toLowerCase(),
    finalUrl: resp.url || url,
    latencyMs: Date.now() - started,
  }
}

let installed = false
let verbose = false

/** --verbose：打印每个请求一行（URL 经 redactUrl 脱敏，stderr）。 */
export function setVerboseLogging(on: boolean): void {
  verbose = on
}

export function isVerbose(): boolean {
  return verbose
}

export function logRequest(method: string, url: string, status?: number): void {
  if (!verbose) return
  console.error(`[http] ${method} ${redactUrl(url)}${status != null ? ` → ${status}` : ''}`)
}

/** main 启动第一件事；重复调用幂等。顶层 import setPlatformHttp / redactUrl（纯函数，无环）。 */
export function installNodePlatformHttp(): void {
  if (installed) return
  setPlatformHttp({
    client: new NodeFetchHttpClient(),
    proxyUrl: u => u, // Node 无 CORS，不需要 /__proxy/
    proxyResourceUrl: u => u,
  })
  installed = true
}
```

（`request()` 与 `httpProbe()` 的 catch 后、返回前各插一行 `logRequest(method ?? 'GET', url, resp.status)`——verbose 消费点。）

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm install && pnpm --filter @zplayer/cli test`
Expected: PASS（5 用例）。

- [ ] **Step 6: build.mjs（esbuild bundle + 门禁②）**

```js
// apps/cli/scripts/build.mjs
// esbuild bundle dist/cli.js。门禁②：metafile 断言模块图无 vue/pinia/vue-demi/
// persist-migrations/abort-shim —— 只测 import 成功不够，副作用模块可能已被打进包。
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const appRoot = join(root, '..')

const BANNED = /(^|[\\/])(vue|pinia|vue-demi|persist-migrations|abort-shim)([\\/@.]|$)/

const sourcesPath = join(appRoot, 'builtin/sources.json')
const examplePath = join(appRoot, 'builtin/sources.example.json')
let packText
try {
  packText = readFileSync(sourcesPath, 'utf8')
}
catch {
  packText = readFileSync(examplePath, 'utf8')
  console.warn('[build] builtin/sources.json 不存在，使用空示例包（fork 未注入属合法状态）')
}
// 防 JSON 注入：define 值必须是合法 JS 字符串字面量
const defineValue = JSON.stringify(JSON.parse(packText))

mkdirSync(join(appRoot, 'dist'), { recursive: true })
const result = await build({
  entryPoints: [join(appRoot, 'src/main.ts')],
  outfile: join(appRoot, 'dist/cli.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: 'external',
  metafile: true,
  banner: { js: '#!/usr/bin/env node' },
  define: { __BUILTIN_SOURCES__: defineValue },
})

const offenders = Object.keys(result.metafile.inputs).filter(k => BANNED.test(k))
if (offenders.length) {
  console.error('[gate-2] 产物模块图出现禁运模块：')
  offenders.forEach(k => console.error('  ' + k))
  process.exit(1)
}
writeFileSync(join(appRoot, 'dist/.metafile.json'), JSON.stringify(result.metafile))
console.log(`[build] dist/cli.js ok — ${Object.keys(result.metafile.inputs).length} modules, gate-2 clean`)
```

注意 `BANNED` 正则把 `persist-migrations`/`abort-shim`（shared src 文件名）与 `vue`/`pinia`/`vue-demi`（node_modules 目录名）一并拦住；`(vue|pinia)` 段匹配 `node_modules/.pnpm/vue@…/node_modules/vue/dist/…` 形态。

- [ ] **Step 7: 跑构建 + 手动冒烟**

Run: `pnpm --filter @zplayer/cli build && pnpm --filter @zplayer/cli typecheck && node apps/cli/dist/cli.js`
Expected: 构建输出 `gate-2 clean`；运行输出骨架提示并以退出码 2 结束（`echo $?` 验证 = 2）。

- [ ] **Step 8: P0 收口验证（spec 验收行）**

Run: `pnpm --filter @zplayer/shared verify:cli-kit && pnpm --filter @zplayer/cli test && pnpm --filter @zplayer/shared test && pnpm --filter @zplayer/mobile test && pnpm --filter @zplayer/mobile verify:ploader`
Expected: 全绿。**门禁①②全绿 = P0 通过，之后才允许写 Task 5+。**

- [ ] **Step 9: Commit**

```bash
git add apps/cli
git commit -m "feat(cli): apps/cli 骨架 + NodeFetchHttpClient 注入点 + esbuild 门禁②（P0 收口）"
```

---

### Task 5: config store + `config` / `source` 命令

**Files:**
- Create: `apps/cli/src/config/store.ts`、`apps/cli/src/commands/config.ts`、`apps/cli/src/commands/source.ts`（改 `src/main.ts` 挂命令）
- Test: `apps/cli/test/config-store.test.ts`、`apps/cli/test/commands.test.ts`

**Interfaces:**
- Produces:
  - `interface SubscriptionEntry { id: string, name: string, url: string, kind: 'auto' | 'tvbox' | 'm3u' | 'txt' }`
  - `interface WebdavConfig { endpoint: string, remotePath: string, username?: string, password?: string, syncPassword?: string }`
  - `interface CliConfig { subscriptions: SubscriptionEntry[], webdav?: WebdavConfig }`
  - `configDir(): string` / `cacheDir(): string`（测试用 `ZPLAYER_CLI_CONFIG_DIR` / `ZPLAYER_CLI_CACHE_DIR` 环境变量覆盖；Windows `%APPDATA%`/`%LOCALAPPDATA%`，其余 `$XDG_CONFIG_HOME||~/.config`、`$XDG_CACHE_HOME||~/.cache`，均加 `zplayer-cli/`）
  - `loadConfig(): CliConfig` / `saveConfig(cfg: CliConfig): void`（首次写入 `chmod 0600`，仅 POSIX）
  - `resolveCredentials(cfg): { webdavPassword?, syncPassword?, webdavUsername? }`（env `ZPLAYER_WEBDAV_PASSWORD` / `ZPLAYER_SYNC_PASSWORD` / `ZPLAYER_WEBDAV_USERNAME` > 配置文件）
  - `addSubscription(url, opts) / removeSubscription(idOrUrl) / listSubscriptions()`（id 生成 = sha256(url) 前 12 位）

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/config-store.test.ts
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configDir, loadConfig, saveConfig, addSubscription, removeSubscription, resolveCredentials } from '../src/config/store'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-cfg-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_WEBDAV_PASSWORD
  rmSync(dir, { recursive: true, force: true })
})

describe('config store', () => {
  it('configDir 尊重 ZPLAYER_CLI_CONFIG_DIR', () => {
    expect(configDir()).toBe(dir)
  })

  it('缺省配置 = 空订阅列表', () => {
    expect(loadConfig()).toEqual({ subscriptions: [] })
    expect(existsSync(join(dir, 'config.json'))).toBe(false) // 读不落盘
  })

  it('saveConfig 落盘且权限 0600（POSIX）', () => {
    saveConfig({ subscriptions: [{ id: 'a', name: 'A', url: 'https://x/cfg.json', kind: 'auto' }] })
    const p = join(dir, 'config.json')
    expect(JSON.parse(readFileSync(p, 'utf8')).subscriptions).toHaveLength(1)
    if (process.platform !== 'win32') {
      // 0o100600 = S_IFREG | 0600
      expect(statSync(p).mode & 0o777).toBe(0o600)
    }
  })

  it('add/remove 订阅；同 url 幂等', () => {
    const s = addSubscription('https://x/cfg.json', { name: '自用' })
    expect(s.kind).toBe('auto')
    expect(addSubscription('https://x/cfg.json').id).toBe(s.id)
    expect(listLen()).toBe(1)
    expect(removeSubscription(s.id)).toBe(true)
    expect(listLen()).toBe(0)
    expect(removeSubscription('nope')).toBe(false)
  })

  it('凭据 env > 配置文件', () => {
    saveConfig({ subscriptions: [], webdav: { endpoint: 'https://dav', remotePath: '/zplayer/', username: 'cfg-u', password: 'cfg-p', syncPassword: 'cfg-s' } })
    expect(resolveCredentials(loadConfig()).webdavPassword).toBe('cfg-p')
    process.env.ZPLAYER_WEBDAV_PASSWORD = 'env-p'
    process.env.ZPLAYER_SYNC_PASSWORD = 'env-s'
    expect(resolveCredentials(loadConfig()).webdavPassword).toBe('env-p')
    expect(resolveCredentials(loadConfig()).syncPassword).toBe('env-s')
  })
})

function listLen(): number {
  return loadConfig().subscriptions.length
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/cli test -- config-store`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 config/store.ts**

```ts
// apps/cli/src/config/store.ts
// 配置与缓存根。测试经 ZPLAYER_CLI_CONFIG_DIR / ZPLAYER_CLI_CACHE_DIR 重定向，
// 绝不触碰真实用户目录。
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SubscriptionEntry {
  id: string
  name: string
  url: string
  kind: 'auto' | 'tvbox' | 'm3u' | 'txt'
}

export interface WebdavConfig {
  endpoint: string
  remotePath: string
  username?: string
  password?: string
  syncPassword?: string
}

export interface CliConfig {
  subscriptions: SubscriptionEntry[]
  webdav?: WebdavConfig
}

export function configDir(): string {
  if (process.env.ZPLAYER_CLI_CONFIG_DIR) return process.env.ZPLAYER_CLI_CONFIG_DIR
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'zplayer-cli')
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'zplayer-cli')
}

export function cacheDir(): string {
  if (process.env.ZPLAYER_CLI_CACHE_DIR) return process.env.ZPLAYER_CLI_CACHE_DIR
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'zplayer-cli', 'cache')
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'zplayer-cli')
}

const CONFIG_PATH = () => join(configDir(), 'config.json')

export function loadConfig(): CliConfig {
  const p = CONFIG_PATH()
  if (!existsSync(p)) return { subscriptions: [] }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    return { subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [], webdav: parsed.webdav }
  }
  catch (err) {
    throw new Error(`配置文件不可读（${p}）：${err instanceof Error ? err.message : err}`)
  }
}

export function saveConfig(cfg: CliConfig): void {
  mkdirSync(configDir(), { recursive: true })
  const p = CONFIG_PATH()
  const existed = existsSync(p)
  writeFileSync(p, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
  if (!existed && process.platform !== 'win32') {
    try { chmodSync(p, 0o600) }
    catch { /* 权限失败不阻塞写入 */ }
  }
  else if (existed && process.platform !== 'win32') {
    const mode = (await0(p))
    if (mode !== 0o600) console.error(`[warn] 配置文件权限过宽（${(mode).toString(8)}），建议 chmod 600 ${p}`)
  }
}

// win32 下无 chmod 语义，POSIX 才读 mode
import { statSync } from 'node:fs'
function await0(p: string): number {
  try { return statSync(p).mode & 0o777 }
  catch { return 0o600 }
}

export function addSubscription(url: string, opts: { name?: string, kind?: SubscriptionEntry['kind'] } = {}): SubscriptionEntry {
  const cfg = loadConfig()
  const urlKey = createHash('sha256').update(url).digest('hex').slice(0, 12)
  const existing = cfg.subscriptions.find(s => s.url === url)
  if (existing) return existing
  const entry: SubscriptionEntry = {
    id: urlKey,
    name: opts.name?.trim() || urlKey,
    url,
    kind: opts.kind ?? 'auto',
  }
  cfg.subscriptions.push(entry)
  saveConfig(cfg)
  return entry
}

export function removeSubscription(idOrUrl: string): boolean {
  const cfg = loadConfig()
  const before = cfg.subscriptions.length
  cfg.subscriptions = cfg.subscriptions.filter(s => s.id !== idOrUrl && s.url !== idOrUrl)
  if (cfg.subscriptions.length === before) return false
  saveConfig(cfg)
  return true
}

export interface ResolvedCredentials {
  webdavUsername?: string
  webdavPassword?: string
  syncPassword?: string
}

export function resolveCredentials(cfg: CliConfig): ResolvedCredentials {
  return {
    webdavUsername: process.env.ZPLAYER_WEBDAV_USERNAME ?? cfg.webdav?.username,
    webdavPassword: process.env.ZPLAYER_WEBDAV_PASSWORD ?? cfg.webdav?.password,
    syncPassword: process.env.ZPLAYER_SYNC_PASSWORD ?? cfg.webdav?.syncPassword,
  }
}

export function subscriptionCachePath(url: string): string {
  return join(cacheDir(), 'subscriptions', `${createHash('sha256').update(url).digest('hex')}.json`)
}

export function subscriptionId(): string {
  return randomUUID().slice(0, 8)
}
```

（实现时把 `import { statSync }` 上移到顶部 import 区，正文顺序保持整洁；`await0` 命名改 `fileMode`。）

- [ ] **Step 4: 实现 commands（config.ts / source.ts）+ main.ts 挂载**

```ts
// apps/cli/src/commands/config.ts
import type { Command } from 'commander'
import { configDir, loadConfig, saveConfig } from '../config/store'

export function registerConfigCommand(program: Command): void {
  const config = program.command('config').description('配置读写')
  config.command('path').description('显示配置文件路径').action(() => { console.log(configDir()) })
  config.command('show').description('显示配置（凭据掩码）').action(() => {
    const cfg = loadConfig()
    const masked = {
      ...cfg,
      webdav: cfg.webdav && {
        ...cfg.webdav,
        password: cfg.webdav.password ? '***' : undefined,
        syncPassword: cfg.webdav.syncPassword ? '***' : undefined,
      },
    }
    console.log(JSON.stringify(masked, null, 2))
  })
  config.command('set <key> <value>')
    .description('设置 webdav.endpoint / webdav.remotePath / webdav.username / webdav.password / webdav.syncPassword')
    .action((key: string, value: string) => {
      const allowed = ['webdav.endpoint', 'webdav.remotePath', 'webdav.username', 'webdav.password', 'webdav.syncPassword']
      if (!allowed.includes(key)) {
        console.error(`不支持的配置键：${key}（可用：${allowed.join(' / ')}）`)
        process.exit(2)
      }
      const cfg = loadConfig()
      const [, field] = key.split('.')
      cfg.webdav = { endpoint: '', remotePath: '/zplayer/', ...cfg.webdav, [field]: value }
      saveConfig(cfg)
    })
}
```

```ts
// apps/cli/src/commands/source.ts
import type { Command } from 'commander'
import { addSubscription, loadConfig, removeSubscription } from '../config/store'

export function registerSourceCommand(program: Command): void {
  const source = program.command('source').description('订阅清单管理')
  source.command('list').description('列出已登记订阅').action(() => {
    const subs = loadConfig().subscriptions
    if (!subs.length) { console.log('（无订阅）'); return }
    for (const s of subs) console.log(`${s.id}  ${s.kind.padEnd(5)}  ${s.name}  ${s.url}`)
  })
  source.command('add <url>').description('登记订阅（kind: auto|tvbox|m3u|txt，默认 auto）')
    .option('--name <name>', '显示名')
    .option('--kind <kind>', '清单类型', 'auto')
    .action((url: string, opts: { name?: string, kind: string }) => {
      const kinds = ['auto', 'tvbox', 'm3u', 'txt'] as const
      if (!kinds.includes(opts.kind as any)) { console.error(`kind 必须是 ${kinds.join('/')}`); process.exit(2) }
      const e = addSubscription(url, { name: opts.name, kind: opts.kind as any })
      console.log(`已登记：${e.id}  ${e.name}  ${e.url}`)
    })
  source.command('remove <idOrUrl>').description('移除订阅').action((idOrUrl: string) => {
    if (!removeSubscription(idOrUrl)) { console.error(`未找到订阅：${idOrUrl}`); process.exit(2) }
    console.log('已移除')
  })
}
```

`src/main.ts` 改为：

```ts
import { Command } from 'commander'
import { runCli } from './commands/probe'
import { registerConfigCommand } from './commands/config'
import { registerSourceCommand } from './commands/source'
import { registerPackCommand } from './commands/pack'

export async function main(argv: string[]): Promise<number> {
  const program = new Command()
  program.name('zplayer').description('zplayer 源探针 CLI').version('0.1.0').exitOverride()
  registerConfigCommand(program)
  registerSourceCommand(program)
  registerPackCommand(program) // Task 6 提供本任务先留 try/catch 或占位注册
  registerProbeCommand(program) // Task 14 提供占位同上
  try {
    await program.parseAsync(argv, { from: 'user' })
    return 0
  }
  catch (err: any) {
    if (err?.name === 'CommanderError') return err.code === 'help' || err.code === 'version' ? 0 : 2
    throw err
  }
}

const exitCode = await main(process.argv.slice(2))
process.exit(exitCode)
```

（Task 6 前 `registerPackCommand` / `registerProbeCommand` 不存在——本任务先只挂 config/source 两个 register，Task 6/14 各自加行并同步更新本文件。上述代码段是**最终形态**，执行到本任务时裁剪掉未实现的两行即可。）

commands.test.ts（本任务最小验证 config path/show/set 与 source add/list/remove 走 runCli 出口，退出码正确）：

```ts
// apps/cli/test/commands.test.ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/commands/probe'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'zp-cli-cmd-')); process.env.ZPLAYER_CLI_CONFIG_DIR = dir })
afterEach(() => { delete process.env.ZPLAYER_CLI_CONFIG_DIR; rmSync(dir, { recursive: true, force: true }) })

describe('source/config 命令', () => {
  it('source add → list → remove 全链', async () => {
    const lines: string[] = []
    const io = { stdout: (s: string) => lines.push(s) }
    expect(await runCli(['source', 'add', 'https://a/cfg.json', '--name', '测试'], io)).toBe(0)
    expect(await runCli(['source', 'list'], io)).toBe(0)
    expect(lines.join('\n')).toContain('https://a/cfg.json')
    expect(await runCli(['source', 'remove', 'https://a/cfg.json'], io)).toBe(0)
    expect(await runCli(['source', 'remove', 'https://a/cfg.json'], io)).toBe(2)
  })

  it('config path 输出目录', async () => {
    const lines: string[] = []
    expect(await runCli(['config', 'path'], { stdout: (s: string) => lines.push(s) })).toBe(0)
    expect(lines.join('')).toContain(dir)
  })

  it('未知命令退出码 2', async () => {
    expect(await runCli(['nonsense'])).toBe(2)
  })
})
```

（`runCli` 本任务升级为：内部 new Command() 挂全部已实现命令 + `io` 可注入 stdout/stderr，Task 14 继续往里加 probe 命令。骨架：）

```ts
// apps/cli/src/commands/probe.ts（本任务形态）
import { Command } from 'commander'
import { registerConfigCommand } from './config'
import { registerSourceCommand } from './source'

export interface CliIo {
  stdout: (s: string) => void
  stderr: (s: string) => void
}

export const defaultIo: CliIo = { stdout: s => process.stdout.write(s), stderr: s => process.stderr.write(s) }

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const program = new Command()
  program.name('zplayer').description('zplayer 源探针 CLI').version('0.1.0').exitOverride()
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr })
  registerConfigCommand(program)
  registerSourceCommand(program)
  try {
    await program.parseAsync(argv, { from: 'user' })
    // 命令内部（如 probe）经 process.exitCode 传退出码（Task 14 约定）
    return process.exitCode ?? 0
  }
  catch (err: any) {
    if (err?.name === 'CommanderError') return err.code === 'help' || err.code === 'version' ? 0 : 2
    io.stderr(`${err instanceof Error ? err.message : err}\n`)
    return 2
  }
}
```

（`commands/config.ts` / `commands/source.ts` 的 action 内 `console.log/error` 改为经 commander `configureOutput` 或直接保留 console——测试断言走 `runCli` 的 `io` 时，实现者需让这两个命令的输出也过 `io.stdout`。最简单做法：register 函数签名加 `io: CliIo` 参数，action 里用 `io.stdout(...)` / `io.stderr(...)` + `process.exit` 改为返回码由 action 抛 `CommanderError`——**从简**：action 内保留 `console.error` 只用于错误路径，正常输出走 `io.stdout`；`process.exit(2)` 改为 `throw new CommanderError(2, 'usage', '…')`? 过度设计——**约定**：命令内部错误直接 `io.stderr` + `process.exitCode = 2`，`runCli` 末尾 `return process.exitCode ?? 0`。此约定 Task 14 全部命令统一执行。）

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm --filter @zplayer/cli test && pnpm --filter @zplayer/cli typecheck && pnpm --filter @zplayer/cli build`
Expected: 全绿 + gate-2 clean。

- [ ] **Step 6: Commit**

```bash
git add apps/cli
git commit -m "feat(cli): config store（0600/env 凭据）+ config/source 命令"
```

---

### Task 6: redact + providers 类型 + builtin provider + 注入脚本 + `pack info`

**Files:**
- Create: `apps/cli/src/redact.ts`、`apps/cli/src/providers/types.ts`、`apps/cli/src/providers/builtin.ts`、`apps/cli/src/commands/pack.ts`、`apps/cli/scripts/inject-builtin-pack.mjs`、`apps/cli/scripts/builtin-define.mjs`、`apps/cli/builtin/sources.example.json`、`apps/cli/.gitignore`（或根 .gitignore 追加）
- Test: `apps/cli/test/redact.test.ts`、`apps/cli/test/builtin-provider.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `__BUILTIN_SOURCES__` define。
- Produces:
  - `redactUrl(url: string): string`（query 键命中 `token|key|sign|auth|password|secret|SecurityKey`（大小写不敏感）→ 值换 `***`）
  - `redactText(s: string): string`（对文本里所有 URL 逐个 redactUrl）
  - SourcePack 契约（spec §6.1 逐字）：`SourceProvider` / `LoadOptions` / `SourcePack` / `SitePackEntry` / `LivePackEntry` / `ProviderError`（`load()` 失败抛）
  - `createBuiltinProvider(): SourceProvider` —— 读 `__BUILTIN_SOURCES__`（undefined/解析失败/checksum 不匹配 → 空包 + stderr 警告，**不抛**）；测试经 `setBuiltinPackForTest(text | null)` 换桩
  - `registerPackCommand(program, io)` —— `zplayer pack info` 输出内置包元信息与 checksum

- [ ] **Step 1: 写失败测试（redact + builtin 双文件）**

```ts
// apps/cli/test/redact.test.ts
import { describe, expect, it } from 'vitest'
import { redactUrl, redactText } from '../src/redact'

describe('redactUrl', () => {
  it('命中凭据键掩码，普通参数保留', () => {
    expect(redactUrl('https://a/x?token=abc&ts=123'))
      .toBe('https://a/x?token=***&ts=123')
    expect(redactUrl('https://a/x?SecurityKey=k1&sign=s2&drpy_token=t3&password=p4&secret=s5&auth=a6&apikey=k7'))
      .not.toMatch(/k1|s2|t3|p4|s5|a6|k7/)
  })

  it('无 query 原样返回', () => {
    expect(redactUrl('https://a/x/y.m3u8')).toBe('https://a/x/y.m3u8')
  })
})

describe('redactText', () => {
  it('文本中的 URL 被掩码', () => {
    expect(redactText('失败：https://a/x?token=abc 拉取错误'))
      .toBe('失败：https://a/x?token=*** 拉取错误')
  })
})
```

```ts
// apps/cli/test/builtin-provider.test.ts
import { afterEach, describe, expect, it } from 'vitest'
import { createBuiltinProvider, setBuiltinPackForTest } from '../src/providers/builtin'

afterEach(() => setBuiltinPackForTest(null))

const pack = {
  schemaVersion: 1,
  packVersion: '2026.10.27',
  generatedAt: '2026-10-27T00:00:00.000Z',
  domains: {
    video: [{ id: 'v1', name: 'V1', url: 'https://v1/api.php/provide/vod', type: 't1' }],
    live: [{ id: 'l1', name: 'L1', url: 'https://l1/channels.m3u', type: 'remote' }],
  },
  checksum: '', // 测试包不带真实 checksum
}

describe('builtin provider', () => {
  it('加载合法包', async () => {
    setBuiltinPackForTest(JSON.stringify(pack))
    const provider = createBuiltinProvider()
    const result = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(result.pack.domains.video).toHaveLength(1)
    expect(result.pack.packVersion).toBe('2026.10.27')
    expect(result.notes).toEqual([])
  })

  it('未注入 define（源码态）→ 空包 + 警告，不抛', async () => {
    setBuiltinPackForTest(null)
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video ?? []).toEqual([])
    expect(p.domains.live ?? []).toEqual([])
    expect(notes.join(' ')).toMatch(/内置包/)
  })

  it('坏 JSON → 空包 + 警告', async () => {
    setBuiltinPackForTest('{not json')
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video ?? []).toEqual([])
    expect(notes.length).toBeGreaterThan(0)
  })

  it('schema 脏条目被丢弃（无 url / 未知 type）', async () => {
    setBuiltinPackForTest(JSON.stringify({
      ...pack,
      domains: { video: [{ id: 'bad', name: 'B', url: '', type: 't1' }, { id: 'v1', name: 'V1', url: 'https://v1/vod', type: 't9' }, { id: 'ok', name: 'OK', url: 'https://ok/vod', type: 't0' }] },
    }))
    const provider = createBuiltinProvider()
    const { pack: p, notes } = await provider.load({ refresh: false, timeoutMs: 1000, credentials: {} })
    expect(p.domains.video).toHaveLength(1)
    expect(p.domains.video![0].id).toBe('ok')
    expect(notes.join(' ')).toMatch(/丢弃 2/)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/cli test -- redact builtin-provider`
Expected: FAIL。

- [ ] **Step 3: 实现 redact.ts**

```ts
// apps/cli/src/redact.ts
// URL 凭据脱敏（spec §10.3）。表格输出默认只显示 host 由 render-table 另行处理。
const SECRET_QUERY_RE = /([?&](?:token|key|sign|auth|password|secret|drpy_token|SecurityKey|apikey|api_key)=)[^&#]*/gi

export function redactUrl(url: string): string {
  return url.replace(SECRET_QUERY_RE, '$1***')
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g

export function redactText(text: string): string {
  return text.replace(URL_RE, m => redactUrl(m))
}
```

- [ ] **Step 4: 实现 providers/types.ts（spec §6.1 契约逐字）**

```ts
// apps/cli/src/providers/types.ts
import type { Site } from '@zplayer/shared/cli-kit'

export type ProviderId = 'builtin' | 'subscription' | 'webdav'

export interface LoadOptions {
  refresh: boolean
  timeoutMs: number
  credentials: Record<string, string>
}

export interface SourcePack {
  schemaVersion: 1
  packVersion: string
  generatedAt: string
  maintainer?: string
  domains: {
    video?: SitePackEntry[]
    live?: LivePackEntry[]
  }
  checksum?: string
}

export interface SitePackEntry {
  id: string
  name: string
  url: string
  type: Site['type']
  ext?: string | Record<string, unknown>
  tags?: string[]
  note?: string
}

export interface LivePackEntry {
  id: string
  name: string
  url: string
  type: 'remote'
  epgUrl?: string
  tags?: string[]
  note?: string
}

export interface ProviderLoadResult {
  pack: SourcePack
  notes: string[]
}

export interface SourceProvider {
  readonly id: ProviderId
  /** 加载失败时抛 ProviderError；单个 provider 失败不应拖垮整次运行。 */
  load(opts: LoadOptions): Promise<ProviderLoadResult>
}

export class ProviderError extends Error {
  readonly providerId: ProviderId
  constructor(providerId: ProviderId, message: string) {
    super(message)
    this.name = 'ProviderError'
    this.providerId = providerId
  }
}

const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby'] as const

/** SourcePack 校验：脏条目丢弃并返回丢弃数（builtin/注入脚本共用）。 */
export function sanitizeSiteEntries(raw: unknown): { entries: SitePackEntry[], dropped: number } {
  if (!Array.isArray(raw)) return { entries: [], dropped: 0 }
  const entries: SitePackEntry[] = []
  let dropped = 0
  for (const item of raw) {
    const e = item as Partial<SitePackEntry>
    if (!e || typeof e.id !== 'string' || !e.id.trim() || typeof e.name !== 'string' || !e.name.trim()
      || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)
      || !(SITE_TYPES as readonly string[]).includes(String(e.type))) {
      dropped++
      continue
    }
    entries.push({ id: e.id.trim(), name: e.name.trim(), url: e.url, type: e.type as Site['type'], ext: e.ext, note: e.note })
  }
  return { entries, dropped }
}

export function sanitizeLiveEntries(raw: unknown): { entries: LivePackEntry[], dropped: number } {
  if (!Array.isArray(raw)) return { entries: [], dropped: 0 }
  const entries: LivePackEntry[] = []
  let dropped = 0
  for (const item of raw) {
    const e = item as Partial<LivePackEntry>
    if (!e || typeof e.id !== 'string' || !e.id.trim() || typeof e.name !== 'string' || !e.name.trim()
      || typeof e.url !== 'string' || !/^https?:\/\//i.test(e.url)) {
      dropped++
      continue
    }
    entries.push({ id: e.id.trim(), name: e.name.trim(), url: e.url, type: 'remote', epgUrl: e.epgUrl, note: e.note })
  }
  return { entries, dropped }
}
```

- [ ] **Step 5: 实现 providers/builtin.ts**

```ts
// apps/cli/src/providers/builtin.ts
import { createHash } from 'node:crypto'
import type { LoadOptions, ProviderLoadResult, SourceProvider, SourcePack } from './types'
import { sanitizeLiveEntries, sanitizeSiteEntries } from './types'

// 构建期经 esbuild define 注入；源码态（vitest）下 undefined → 空包合法状态
declare const __BUILTIN_SOURCES__: string | undefined

let testPack: string | null | undefined
/** 测试换桩：字符串=包内容，null=模拟「未注入」。 */
export function setBuiltinPackForTest(text: string | null): void {
  testPack = text
}

function loadPackText(): string | undefined {
  if (testPack !== undefined) return testPack ?? undefined
  return typeof __BUILTIN_SOURCES__ === 'string' ? __BUILTIN_SOURCES__ : undefined
}

function canonicalJson(value: unknown): string {
  // domains 的 canonical JSON：键序稳定化（递归排序对象键）
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function createBuiltinProvider(): SourceProvider {
  return {
    id: 'builtin',
    async load(_opts: LoadOptions): Promise<ProviderLoadResult> {
      const notes: string[] = []
      const text = loadPackText()
      if (!text) {
        return {
          pack: emptyPack(),
          notes: ['内置源包未注入（公开仓库形态），builtin 无源'],
        }
      }
      let pack: SourcePack
      try {
        const parsed = JSON.parse(text)
        const video = sanitizeSiteEntries(parsed?.domains?.video)
        const live = sanitizeLiveEntries(parsed?.domains?.live)
        if (video.dropped || live.dropped) notes.push(`内置包脏条目丢弃 video ${video.dropped} / live ${live.dropped}`)
        pack = {
          schemaVersion: 1,
          packVersion: String(parsed?.packVersion ?? 'unknown'),
          generatedAt: String(parsed?.generatedAt ?? new Date().toISOString()),
          maintainer: parsed?.maintainer,
          domains: { video: video.entries, live: live.entries },
          checksum: parsed?.checksum,
        }
      }
      catch (err) {
        return {
          pack: emptyPack(),
          notes: [`内置源包解析失败（${err instanceof Error ? err.message : err}），按空包处理`],
        }
      }
      if (pack.checksum) {
        const actual = createHash('sha256').update(canonicalJson(pack.domains)).digest('hex')
        if (actual !== pack.checksum) {
          notes.push(`内置包 checksum 不匹配（期望 ${pack.checksum.slice(0, 12)}，实得 ${actual.slice(0, 12)}），按空包处理`)
          pack = emptyPack()
        }
      }
      return { pack, notes }
    },
  }
}

function emptyPack(): SourcePack {
  return { schemaVersion: 1, packVersion: 'empty', generatedAt: new Date().toISOString(), domains: {} }
}
```

- [ ] **Step 6: 空示例包 + .gitignore + 注入脚本**

```json
// apps/cli/builtin/sources.example.json（提交；fork 未注入时 build 兜底用它）
{
  "schemaVersion": 1,
  "packVersion": "example-empty",
  "generatedAt": "1970-01-01T00:00:00.000Z",
  "maintainer": "",
  "domains": {},
  "checksum": ""
}
```

`.gitignore`（apps/cli 层）追加：

```
builtin/sources.json
```

```js
// apps/cli/scripts/inject-builtin-pack.mjs
// 发布构建前注入内置源包：ZPLAYER_PACK_SOURCE（本地路径或 HTTPS URL）→
// schema 校验 → checksum（domains canonical JSON 的 sha256）→ 写 builtin/sources.json。
// 真实清单不进 git；CI 加一道 git 跟踪守卫（Task 15）。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = process.env.ZPLAYER_PACK_SOURCE
if (!source) {
  console.error('用法：ZPLAYER_PACK_SOURCE=<本地路径|https://url> node scripts/inject-builtin-pack.mjs')
  process.exit(2)
}

const text = source.startsWith('https://') || source.startsWith('http://')
  ? await (await fetch(source)).text()
  : readFileSync(source, 'utf8')

const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby']
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

let pack
try { pack = JSON.parse(text) }
catch (err) { console.error('源包不是合法 JSON:', err.message); process.exit(2) }
if (pack.schemaVersion !== 1) { console.error('schemaVersion 必须 = 1'); process.exit(2) }
const video = Array.isArray(pack.domains?.video) ? pack.domains.video : []
const live = Array.isArray(pack.domains?.live) ? pack.domains.live : []
const bad = video.filter(v => !v.id || !v.name || !/^https?:\/\//i.test(v.url || '') || !SITE_TYPES.includes(v.type))
  .concat(live.filter(l => !l.id || !l.name || !/^https?:\/\//i.test(l.url || '')))
if (bad.length) { console.error(`schema 校验失败 ${bad.length} 条（缺 id/name/url 或未知 type）`); process.exit(2) }

pack.checksum = createHash('sha256').update(canonicalJson({ video, live })).digest('hex')
writeFileSync(join(root, 'builtin/sources.json'), `${JSON.stringify(pack, null, 2)}\n`)
console.log(`[inject] builtin/sources.json — video ${video.length} / live ${live.length}，checksum ${pack.checksum.slice(0, 12)}…`)
```

```js
// apps/cli/scripts/builtin-define.mjs
// 供 CI 的 bun build --compile 拿 --define 值用：打印内置包 JSON 文本的 JS 字符串字面量。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = dirname(dirname(fileURLToPath(import.meta.url)))
let text
try { text = readFileSync(join(root, 'builtin/sources.json'), 'utf8') }
catch { text = readFileSync(join(root, 'builtin/sources.example.json'), 'utf8') }
process.stdout.write(JSON.stringify(text))
```

- [ ] **Step 7: commands/pack.ts + main/probe 挂载**

```ts
// apps/cli/src/commands/pack.ts
import type { Command } from 'commander'
import { createBuiltinProvider } from '../providers/builtin'
import type { CliIo } from './probe'

export function registerPackCommand(program: Command, io: CliIo): void {
  const pack = program.command('pack').description('内置源包')
  pack.command('info').description('显示内置包元信息与 checksum').action(async () => {
    const { pack: p, notes } = await createBuiltinProvider().load({ refresh: false, timeoutMs: 0, credentials: {} })
    io.stdout(`packVersion : ${p.packVersion}`)
    io.stdout(`generatedAt : ${p.generatedAt}`)
    io.stdout(`maintainer  : ${p.maintainer ?? '—'}`)
    io.stdout(`checksum    : ${p.checksum ?? '—'}`)
    io.stdout(`video 条目  : ${p.domains.video?.length ?? 0}`)
    io.stdout(`live  条目  : ${p.domains.live?.length ?? 0}`)
    notes.forEach(n => io.stderr(`[note] ${n}`))
  })
}
```

`src/commands/probe.ts` 的 `runCli` 里追加 `registerPackCommand(program, io)`。

- [ ] **Step 8: 跑测试 + 构建**

Run: `pnpm --filter @zplayer/cli test && pnpm --filter @zplayer/cli build`
Expected: 全绿（redact 4 + builtin 4 + 此前全部）+ gate-2 clean（builtin provider 里无 pinia 面）。

- [ ] **Step 9: 注入脚本冒烟（用 example 包走一遍校验路径）**

Run: `ZPLAYER_PACK_SOURCE=apps/cli/builtin/sources.example.json node apps/cli/scripts/inject-builtin-pack.mjs && git status --short apps/cli/builtin`
Expected: 输出 `[inject] … video 0 / live 0`；`git status` 显示 `?? apps/cli/builtin/sources.json`（未被跟踪 ✓）；随后 `rm apps/cli/builtin/sources.json` 清理。

- [ ] **Step 10: Commit**

```bash
git add apps/cli .gitignore
git commit -m "feat(cli): redact + SourcePack 契约 + builtin provider + 注入脚本 + pack info"
```

---

### Task 7: merge.ts 合并去重（纯函数）

**Files:**
- Create: `apps/cli/src/providers/merge.ts`
- Test: `apps/cli/test/merge.test.ts`

**Interfaces:**
- Consumes: `SitePackEntry` / `LivePackEntry` / `ProviderId`（Task 6）、`Site`/`IptvSource`（cli-kit type）。
- Produces:
  - `normalizeUrl(url: string): string`（scheme/host 小写、去默认端口 80/443、去尾部 `/`、**保留 query 与路径**）
  - `mergePacks(packs: Array<{ id: ProviderId, pack: SourcePack }>, opts?: { includeDisabledVideo?: boolean }): { video: Site[], live: IptvSource[], conflicts: ConflictRecord[] }`
  - `interface ConflictRecord { domain: 'video' | 'live', key: string, kept: ProviderId, dropped: ProviderId, detail: string }`
  - 优先级 = 传入顺序（调用方按 webdav > subscription > builtin 排）；同键保留先到者；`name`/`type` 冲突记 conflicts；id 撞但 url 不同 → 两条都留，后者 id 加 `@<providerId>` 后缀。
  - `enabled`：SitePackEntry 无 enabled 字段 → video 全部 `enabled: true` 进 SourceSet；**禁用过滤在引擎层**（webdav 快照带 enabled，Task 9 在 pack entry 上透传 `note`？——否：merge 输出 Site 直接带 `enabled`（webdav 源如实带），引擎层按 includeDisabled 过滤，见 Task 12。SitePackEntry 增加可选 `enabled?: boolean`（Task 6 types 已留 note/tags 位置，此字段在 Task 7 一并加入 types.ts 并 sanitize 透传）。

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/merge.test.ts
import { describe, expect, it } from 'vitest'
import { mergePacks, normalizeUrl } from '../src/providers/merge'
import type { SourcePack } from '../src/providers/types'

function packWith(id: 'builtin' | 'subscription' | 'webdav', video: any[], live: any[] = []): { id: any, pack: SourcePack } {
  return { id, pack: { schemaVersion: 1, packVersion: '1', generatedAt: '', domains: { video, live } } }
}

describe('normalizeUrl', () => {
  it('小写 scheme/host、去默认端口、去尾斜杠、保留 query', () => {
    expect(normalizeUrl('HTTPS://Api.Example.com:443/vod/?ac=1')).toBe('https://api.example.com/vod?ac=1')
    expect(normalizeUrl('http://a.com:80/')).toBe('http://a.com')
    expect(normalizeUrl('http://a.com:8080/x')).toBe('http://a.com:8080/x')
  })
})

describe('mergePacks', () => {
  const base = { id: 'v1', name: 'V1', url: 'https://a.com/vod', type: 't1' }

  it('同键（type+url）高优先级胜出，冲突记录 dropped 方', () => {
    const { video, conflicts } = mergePacks([
      packWith('webdav', [{ ...base, name: '快照名' }]),
      packWith('builtin', [{ ...base, name: '内置名' }]),
    ])
    expect(video).toHaveLength(1)
    expect(video[0].name).toBe('快照名')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ kept: 'webdav', dropped: 'builtin' })
  })

  it('url 相同但 type 不同 = 不同键，两条都留', () => {
    const { video } = mergePacks([
      packWith('builtin', [base]),
      packWith('subscription', [{ ...base, type: 't0' }]),
    ])
    expect(video).toHaveLength(2)
  })

  it('id 撞但 url 不同：两条都留，低优先级 id 加 @provider 后缀', () => {
    const { video } = mergePacks([
      packWith('webdav', [{ ...base, url: 'https://a.com/vod' }]),
      packWith('builtin', [{ ...base, id: 'v1', url: 'https://b.com/vod' }]),
    ])
    expect(video).toHaveLength(2)
    expect(video.map(v => v.id).sort()).toEqual(['v1', 'v1@builtin'])
  })

  it('live 按 normalizeUrl 去重（不看 id）', () => {
    const { live, conflicts } = mergePacks([
      packWith('subscription', [], [{ id: 'x1', name: 'X', url: 'https://l.com/ch.m3u', type: 'remote' }]),
      packWith('builtin', [], [{ id: 'x2', name: 'X2', url: 'https://l.com/ch.m3u/', type: 'remote' }]),
    ])
    expect(live).toHaveLength(1)
    expect(live[0].id).toBe('x1')
    expect(conflicts).toHaveLength(1)
  })

  it('enabled 透传（webdav 停用源保持 enabled:false 给引擎过滤）', () => {
    const { video } = mergePacks([packWith('webdav', [{ ...base, enabled: false }])])
    expect(video[0].enabled).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败 → 实现 merge.ts → 跑通**

```ts
// apps/cli/src/providers/merge.ts
// 合并去重（spec §6.5，纯函数）。优先级 = packs 传入顺序（调用方按 webdav > subscription > builtin）。
import type { Site } from '@zplayer/shared/cli-kit'
import type { IptvSource } from '@zplayer/shared/cli-kit'
import type { LivePackEntry, ProviderId, SitePackEntry, SourcePack } from './types'

export interface ConflictRecord {
  domain: 'video' | 'live'
  key: string
  kept: ProviderId
  dropped: ProviderId
  detail: string
}

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url)
    const port = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80') ? '' : u.port
    return `${u.protocol}//${u.hostname.toLowerCase()}${port ? `:${port}` : ''}${u.pathname.replace(/\/+$/, '')}${u.search}`
  }
  catch {
    return url.trim()
  }
}

export function mergePacks(
  packs: Array<{ id: ProviderId, pack: SourcePack }>,
  _opts: { includeDisabledVideo?: boolean } = {},
): { video: Site[], live: IptvSource[], conflicts: ConflictRecord[] } {
  const conflicts: ConflictRecord[] = []
  const video = new Map<string, Site>()
  const usedVideoIds = new Set<string>()
  const live = new Map<string, IptvSource>()

  for (const { id: providerId, pack } of packs) {
    for (const entry of pack.domains.video ?? []) {
      const key = `${entry.type}|${normalizeUrl(entry.url)}`
      const existing = video.get(key)
      if (existing) {
        if (existing.name !== entry.name) {
          conflicts.push({ domain: 'video', key, kept: existing.id.includes('@') ? (existing as any).__prov : firstProvider(video, key), dropped: providerId, detail: `name: ${existing.name} ≠ ${entry.name}` })
        }
        continue
      }
      let siteId = entry.id
      // id 撞但 url 不同：两条都留，后者加后缀（保 first 拿无后缀 id）
      if (usedVideoIds.has(siteId)) siteId = `${siteId}@${providerId}`
      usedVideoIds.add(siteId)
      video.set(key, { id: siteId, name: entry.name, url: entry.url, type: entry.type, enabled: (entry as SitePackEntry & { enabled?: boolean }).enabled ?? true, ext: entry.ext as Site['ext'], updatedAt: Date.now() })
    }
    for (const entry of pack.domains.live ?? []) {
      const key = normalizeUrl(entry.url)
      const existing = live.get(key)
      if (existing) {
        if (existing.name !== entry.name) conflicts.push({ domain: 'live', key, kept: '（先到者）', dropped: providerId, detail: `name: ${existing.name} ≠ ${entry.name}` })
        continue
      }
      live.set(key, { id: entry.id, name: entry.name, url: entry.url, type: 'remote', enabled: true, epgUrl: entry.epgUrl })
    }
  }
  return { video: [...video.values()], live: [...live.values()], conflicts }
}

function firstProvider(video: Map<string, Site>, key: string): ProviderId {
  void video; void key
  return 'builtin' // 占位：实现时改为从 (site as any).__prov 取先到方 providerId
}
```

**实现修正（执行者注意）**：`firstProvider` 占位不可用——实现时在 Site 上挂非枚举标记或在 map 里存 `{ providerId, site }` 二元组：

```ts
const video = new Map<string, { providerId: ProviderId, site: Site }>()
// set 时存 { providerId, site }；conflict 分支读 existing.providerId；
// 返回前 [...video.values()].map(v => v.site)
```

live 的 kept 同理（map 存 `{ providerId, source }`）。`__prov` hack 不要出现在最终代码里。

- [ ] **Step 3: Task 6 types.ts 补 `enabled?: boolean`**（sanitizeSiteEntries 透传：`enabled: typeof e.enabled === 'boolean' ? e.enabled : undefined`），并补一条 sanitize 测试断言。

- [ ] **Step 4: 跑测试 + Commit**

Run: `pnpm --filter @zplayer/cli test`

```bash
git add apps/cli
git commit -m "feat(cli): SourcePack 合并去重 merge.ts（优先级/冲突记录/id 后缀）"
```

---

### Task 8: subscription provider（tvbox + m3u/txt + 缓存）

**Files:**
- Create: `apps/cli/src/providers/subscription.ts`、`apps/cli/test/fixtures/tvbox-config.json`、`apps/cli/test/fixtures/channels.m3u`、`apps/cli/test/fixtures/channels.txt`
- Test: `apps/cli/test/subscription-provider.test.ts`

**Interfaces:**
- Consumes: `fetchTvboxConfig` / `parseTvboxConfig` / `mapSiteToSite` / `mapLivesToSources` / `detectIptvFormat` / `parseM3uSource` / `parseTxtSource`（cli-kit）；Task 5 `subscriptionCachePath`/`loadConfig`。
- Produces:
  - `createSubscriptionProvider(subs: SubscriptionEntry[], opts: { refresh: boolean, timeoutMs: number }): SourceProvider`
  - kind `auto` 判定（spec §6.3 逐字）：`JSON.parse` 成功且含 `sites`/`lives` → tvbox；否则 `detectIptvFormat`（`#EXTM3U` 开头 → m3u，否则 txt）；两个都失败 → 该订阅记 error（带脱敏后原始前 200 字符），**不中断其余订阅**。
  - 缓存：`subscriptionCachePath(url)`，`{ fetchedAt, text }`，TTL 30 分钟；`refresh` 强拉；网络失败且有过期缓存 → 用过期缓存 + note `stale`。
  - drpy 类源：`mapSiteToSite(raw, subId, baseUrl, '')` 天然 skip（`reason: 'drpy 客户端引擎源需本地引擎网关（未就绪）'`）→ 汇总进 provider notes：`N 个 drpy/不支持源已跳过`，不伪装成 fail。

- [ ] **Step 1: fixtures**

```json
// apps/cli/test/fixtures/tvbox-config.json
{
  "sites": [
    { "key": "ff1", "name": "非凡", "type": 1, "api": "https://api.ff.example/api.php/provide/vod" },
    { "key": "dr1", "name": "drpy源", "type": 3, "api": "https://raw.example/drpy2.min.js", "ext": "https://raw.example/x.js" },
    { "key": "csp1", "name": "csp源", "type": 3, "api": "csp_XPathMac" },
    { "key": "t4x", "name": "type4", "type": 4, "api": "https://x.example/t4.json" }
  ],
  "lives": [
    { "name": "示例直播", "type": 0, "url": "https://live.example/channels.m3u", "epg": "https://epg.example/{name}" }
  ]
}
```

（lives 的 epg 带 `{name}` 模板——`mapLivesToSources` 会正确丢弃 epgUrl，fixture 顺带锁这个行为。）

```
#EXTM3U x-tvg-url="https://epg.example.xmltv"
#EXTINF:-1 tvg-id="cctv1" tvg-name="CCTV-1" group-title="央视频道",CCTV-1
https://stream.example/cctv1.m3u8
#EXTINF:-1 tvg-id="cctv5" tvg-name="CCTV-5" group-title="央视频道",CCTV-5
https://stream.example/cctv5.m3u8
```

```
央视,#genre#
CCTV-1,https://stream.example/cctv1.m3u8
CCTV-5,https://stream.example/cctv5.m3u8
```

- [ ] **Step 2: 写失败测试**

```ts
// apps/cli/test/subscription-provider.test.ts
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { createSubscriptionProvider } from '../src/providers/subscription'

let server: Server
let base = ''
const fixture = (p: string) => readFileSync(join(__dirname, 'fixtures', p), 'utf8')

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/tvbox.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(fixture('tvbox-config.json'))
    }
    else if (u.pathname === '/ch.m3u') { res.writeHead(200); res.end(fixture('channels.m3u')) }
    else if (u.pathname === '/ch.txt') { res.writeHead(200); res.end(fixture('channels.txt')) }
    else if (u.pathname === '/garbage') { res.writeHead(200); res.end('<html>gateway</html>') }
    else if (u.pathname === '/slow') { setTimeout(() => { res.writeHead(200); res.end('#EXTM3U') }, 3000); return }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

beforeEach(() => { process.env.ZPLAYER_CLI_CACHE_DIR = mkCache() })
afterEach(() => { rmCache() })

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
let cacheDirPath = ''
function mkCache(): string { cacheDirPath = mkdtempSync(join(tmpdir(), 'zp-cli-cache-')); return cacheDirPath }
function rmCache(): void { rmSync(cacheDirPath, { recursive: true, force: true }) }

describe('subscription provider', () => {
  it('tvbox 配置：t1 映射、drpy/csp/type4 进 skipped notes、lives 导出', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's1', name: 'S1', url: `${base}/tvbox.json`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load({ refresh: true, timeoutMs: 5000, credentials: {} })
    const video = pack.domains.video ?? []
    expect(video).toHaveLength(1)
    expect(video[0]).toMatchObject({ id: 'tvbox_s1_ff1', type: 't1', url: 'https://api.ff.example/api.php/provide/vod' })
    const live = pack.domains.live ?? []
    expect(live).toHaveLength(1)
    expect(live[0].epgUrl).toBeUndefined() // {name} 模板 epg 被丢
    expect(notes.join(' ')).toMatch(/跳过 3/)
  })

  it('m3u 订阅：解析频道清单条目（源=订阅地址）', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's2', name: 'S2', url: `${base}/ch.m3u`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack } = await provider.load({ refresh: true, timeoutMs: 5000, credentials: {} })
    expect(pack.domains.live).toHaveLength(1)
    expect(pack.domains.live![0].url).toBe(`${base}/ch.m3u`)
  })

  it('两个都解析失败 → provider.notes 带 error，成功订阅不受连坐', async () => {
    const provider = createSubscriptionProvider(
      [{ id: 's3', name: '坏', url: `${base}/garbage`, kind: 'auto' }, { id: 's4', name: '好', url: `${base}/ch.txt`, kind: 'auto' }],
      { refresh: true, timeoutMs: 5000 },
    )
    const { pack, notes } = await provider.load({ refresh: true, timeoutMs: 5000, credentials: {} })
    expect(pack.domains.live).toHaveLength(1) // s4 的 txt 清单条目
    expect(notes.join(' ')).toMatch(/s3/)
  })

  it('缓存：refresh=false 走缓存；上游挂掉且有缓存 → stale 兜底', async () => {
    const provider = createSubscriptionProvider([{ id: 's5', name: 'S5', url: `${base}/ch.m3u`, kind: 'auto' }], { refresh: false, timeoutMs: 5000 })
    await provider.load({ refresh: true, timeoutMs: 5000, credentials: {} }) // 灌缓存
    await new Promise<void>(r => server.close(() => r())) // 模拟上游挂掉
    const { notes } = await provider.load({ refresh: false, timeoutMs: 5000, credentials: {} })
    expect(notes.join(' ')).toMatch(/stale|缓存/)
  })
})
```

（第 4 用例关掉 server 后 afterAll 再 close 会报错——实现时把 server 生命周期改为第 4 用例专用子服务，或用路由开关 `let up = true` 控制响应。**采用路由开关**：`if (u.pathname === '/down') { res.writeHead(500); res.end() }`，第 4 用例改测「404 且无缓存 → 该订阅 error；404 但有缓存 → stale」。重写第 4 用例：先对 `/ch.m3u` 灌缓存，再请求一个 404 的 URL 无缓存 → notes 含 error。）

- [ ] **Step 3: 跑测试确认失败 → 实现 subscription.ts → 跑通**

```ts
// apps/cli/src/providers/subscription.ts
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  detectIptvFormat, fetchTvboxConfig, mapLivesToSources, mapSiteToSite, parseM3uSource, parseTxtSource, parseTvboxConfig,
} from '@zplayer/shared/cli-kit'
import type { SubscriptionEntry } from '../config/store'
import { subscriptionCachePath } from '../config/store'
import { redactText } from '../redact'
import type { LivePackEntry, ProviderLoadResult, SourceProvider, SourcePack } from './types'
import { ProviderError } from './types'

const CACHE_TTL_MS = 30 * 60 * 1000

interface CacheFile { fetchedAt: number, text: string }

function readCache(url: string): CacheFile | undefined {
  const p = subscriptionCachePath(url)
  if (!existsSync(p)) return undefined
  try { return JSON.parse(readFileSync(p, 'utf8')) }
  catch { return undefined }
}

function writeCache(url: string, text: string): void {
  const p = subscriptionCachePath(url)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, JSON.stringify({ fetchedAt: Date.now(), text } satisfies CacheFile))
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  // fetchTvboxConfig 内部含 JSON 预 parse 回退 + 非 2xx 报错，m3u/txt 文本同样适用
  return fetchTvboxConfig(url, timeoutMs)
}

export function createSubscriptionProvider(
  subs: SubscriptionEntry[],
  opts: { refresh: boolean, timeoutMs: number },
): SourceProvider {
  return {
    id: 'subscription',
    async load(loadOpts: { refresh: boolean, timeoutMs: number, credentials: Record<string, string> }): Promise<ProviderLoadResult> {
      const refresh = loadOpts.refresh || opts.refresh
      const timeoutMs = loadOpts.timeoutMs || opts.timeoutMs
      const notes: string[] = []
      const videoEntries: SourcePack['domains']['video'] = []
      const liveEntries: LivePackEntry[] = []
      let skippedCount = 0

      for (const sub of subs) {
        let text: string
        let stale = false
        try {
          const cached = readCache(sub.url)
          if (!refresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
            text = cached.text
          }
          else {
            text = await fetchText(sub.url, timeoutMs)
            writeCache(sub.url, text)
          }
        }
        catch (err) {
          const cached = readCache(sub.url)
          if (cached) {
            text = cached.text
            stale = true
            notes.push(`订阅 ${sub.name} 拉取失败（${err instanceof Error ? err.message : err}），使用过期缓存（stale）`)
          }
          else {
            notes.push(`订阅 ${sub.name} 拉取失败：${redactText(err instanceof Error ? err.message : String(err))}`)
            continue
          }
        }
        if (stale) notes.push(`订阅 ${sub.name} 缓存已过期（stale）`)

        try {
          if (sub.kind === 'm3u' || sub.kind === 'txt') {
            liveEntries.push(toLiveEntry(sub, loadOpts.timeoutMs))
            continue
          }
          const parsed = tryParseTvbox(text)
          if (parsed) {
            const { sites, lives } = parsed
            for (const raw of sites) {
              const mapped = mapSiteToSite(raw, sub.id, sub.url, '')
              if (mapped.ok) videoEntries.push({ id: mapped.site.id, name: mapped.site.name, url: mapped.site.url, type: mapped.site.type, ext: mapped.site.ext })
              else skippedCount++
            }
            const mappedLives = mapLivesToSources(lives, sub.id, sub.url)
            skippedCount += mappedLives.skipped.length
            for (const l of mappedLives.sources) {
              liveEntries.push({ id: l.id, name: l.name, url: l.url, type: 'remote', epgUrl: l.epgUrl })
            }
          }
          else {
            liveEntries.push(toLiveEntry(sub, timeoutMs, text))
          }
        }
        catch (err) {
          const head = redactText(text.slice(0, 200))
          notes.push(`订阅 ${sub.name} 解析失败：${err instanceof Error ? err.message : err}；原文前 200 字符：${head}`)
        }
      }
      if (skippedCount) notes.push(`${skippedCount} 个 drpy/不支持源已跳过（CLI 无本地引擎网关）`)
      return {
        pack: { schemaVersion: 1, packVersion: `sub-${new Date().toISOString().slice(0, 10)}`, generatedAt: new Date().toISOString(), domains: { video: videoEntries, live: liveEntries } },
        notes,
      }
    },
  }
}

function tryParseTvbox(text: string): { sites: any[], lives: any[] } | null {
  let parsed: any
  try { parsed = JSON.parse(text) }
  catch { return null }
  if (!parsed || typeof parsed !== 'object') return null
  if (!('sites' in parsed) && !('lives' in parsed) && !('urls' in parsed)) return null
  // 多仓（urls:[]）v1 不跟进，如实记
  if ('urls' in parsed && !('sites' in parsed)) return null
  return { sites: Array.isArray(parsed.sites) ? parsed.sites : [], lives: Array.isArray(parsed.lives) ? parsed.lives : [] }
}

function toLiveEntry(sub: SubscriptionEntry, _timeoutMs: number, knownText?: string): LivePackEntry {
  void knownText
  return { id: `sub_${sub.id}`, name: sub.name, url: sub.url, type: 'remote' }
}

export { ProviderError }
```

（`ProviderError` re-export 仅为本文件语义完整，删除——订阅失败按 spec 走 notes 不抛，`ProviderError` 供 webdav 用。实现时清理此行与未用 import；`detectIptvFormat`/`parseM3uSource`/`parseTxtSource` 的**真正消费在 live probe**（Task 13），订阅层只需判「可解析出频道」与「_tvbox JSON_」两类——`toLiveEntry` 不做内容解析，L1 探测时才解析。修正后 `detectIptvFormat` 等不在此 import。）

- [ ] **Step 4: 跑测试 + Commit**

Run: `pnpm --filter @zplayer/cli test -- subscription`

```bash
git add apps/cli
git commit -m "feat(cli): subscription provider（tvbox/m3u/txt + 30min 缓存 + stale 兜底 + drpy skip 汇总）"
```

---

### Task 9: webdav provider（同步快照 + 解密）

**Files:**
- Create: `apps/cli/src/providers/webdav.ts`
- Test: `apps/cli/test/webdav-provider.test.ts`

**Interfaces:**
- Consumes: `decryptRemoteContent`（cli-kit，`shared/sync/crypto.ts`——明文直通 / v1 直接 / v2 gzip 三态已封装）、`SYNC_FILENAME`（`@zplayer/shared/cli-kit`？——**不在白名单**：`SYNC_FILENAME` 在 `sync/transport.ts`，该文件 import 面需确认；**从简**：CLI 侧常量 `const SYNC_FILENAME = 'zplayer-sync.json'` 加注释指向 shared 源，禁止改 shared）。
- Produces:
  - `createWebdavProvider(cfg: { endpoint: string, remotePath: string, username?: string, password?: string, syncPassword?: string }): SourceProvider`
  - 下载 URL = endpoint + remotePath + `zplayer-sync.json`（路径拼接去重斜杠），GET + `Authorization: Basic base64(user:pass)`（有用户名时）。
  - 解密 `decryptRemoteContent(syncPassword | undefined, raw)`；密码缺失且快照已加密 → 抛 ProviderError（文案与 shared 一致）。
  - 取数：`snapshot.stores?.site?.sites` 过滤合法 Site 形状（id/name/url/type）→ video entries（`enabled` 如实透传）；`domains.live` 恒空 + note `直播源不在同步快照内（SYNC_DOMAINS 无 iptv 域）`。
  - 401/404 → ProviderError（webdav 失败 = provider 失败，spec §6.4 无 stale 语义）。

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/webdav-provider.test.ts
import { createServer, type Server } from 'node:http'
import { encryptSnapshot, encryptSnapshotGzip } from '@zplayer/shared/cli-kit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWebdavProvider } from '../src/providers/webdav'

let server: Server
let base = ''
const plainSnapshot = {
  version: 2, deviceId: 'test', exportedAt: Date.now(),
  stores: {
    site: { sites: [
      { id: 's1', name: '快照源', url: 'https://snap.example/vod', type: 't1', enabled: true },
      { id: 's2', name: '停用源', url: 'https://snap2.example/vod', type: 't0', enabled: false },
      { id: 'bad', name: '脏', url: '', type: 't1' },
    ] },
  },
}

beforeAll(async () => {
  const cipherV1 = await encryptSnapshot('pass123', JSON.stringify(plainSnapshot))
  const cipherV2 = await encryptSnapshotGzip('pass123', JSON.stringify(plainSnapshot))
  server = createServer((req, res) => {
    const auth = req.headers.authorization ?? ''
    if (req.url?.includes('/locked/') && auth !== `Basic ${Buffer.from('u:p').toString('base64')}`) {
      res.writeHead(401); res.end(); return
    }
    const send = (body: string) => { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(body) }
    if (req.url?.includes('/plain/zplayer-sync.json')) send(JSON.stringify(plainSnapshot))
    else if (req.url?.includes('/v1/zplayer-sync.json')) send(cipherV1)
    else if (req.url?.includes('/v2/zplayer-sync.json')) send(cipherV2)
    else if (req.url?.includes('/404/zplayer-sync.json')) { res.writeHead(404); res.end() }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

function providerFor(path: string, creds: { username?: string, password?: string, syncPassword?: string } = {}) {
  return createWebdavProvider({ endpoint: `${base}${path.split('/').slice(0, 2).join('/')}/`, remotePath: `/${path.split('/').slice(2).join('/')}/`.replace('//', '/'), ...creds })
}
// 上面 endpoint/remotePath 拼装太绕，直接显式传：
function p(subPath: string, creds: { username?: string, password?: string, syncPassword?: string } = {}) {
  return createWebdavProvider({ endpoint: `${base}/${subPath}/`, remotePath: '/', ...creds })
}

describe('webdav provider', () => {
  it('明文快照直读；脏条目丢弃；enabled 透传', async () => {
    const { pack, notes } = await p('plain').load({ refresh: true, timeoutMs: 5000, credentials: {} })
    const video = pack.domains.video ?? []
    expect(video).toHaveLength(2)
    expect(video.find(v => v.id === 's2')?.enabled).toBe(false)
    expect(notes.join(' ')).toMatch(/直播源不在同步快照内/)
    expect(pack.domains.live ?? []).toEqual([])
  })

  it('v1/v2 加密快照带密码解密成功', async () => {
    const v1 = await p('v1', { syncPassword: 'pass123' }).load({ refresh: true, timeoutMs: 5000, credentials: {} })
    const v2 = await p('v2', { syncPassword: 'pass123' }).load({ refresh: true, timeoutMs: 5000, credentials: {} })
    expect((v1.pack.domains.video ?? []).length).toBe(2)
    expect((v2.pack.domains.video ?? []).length).toBe(2)
  })

  it('加密快照缺密码 → ProviderError（文案含同步密码）', async () => {
    await expect(p('v1').load({ refresh: true, timeoutMs: 5000, credentials: {} }))
      .rejects.toThrow(/同步密码/)
  })

  it('401 无凭据 → ProviderError；带 Basic 凭据成功', async () => {
    await expect(p('locked').load({ refresh: true, timeoutMs: 5000, credentials: {} })).rejects.toThrow(/401/)
    const ok = await p('locked', { username: 'u', password: 'p' }).load({ refresh: true, timeoutMs: 5000, credentials: {} })
    expect(ok.pack.domains.video).toBeDefined()
  })

  it('404 → ProviderError', async () => {
    await expect(p('404').load({ refresh: true, timeoutMs: 5000, credentials: {} })).rejects.toThrow(/404/)
  })
})
```

（测试里 `providerFor` 死代码删除，只用 `p`。）

- [ ] **Step 2: 跑测试确认失败 → 实现 webdav.ts → 跑通**

```ts
// apps/cli/src/providers/webdav.ts
// App 同步快照 zplayer-sync.json → video 域。解密复用 shared decryptRemoteContent
// （明文直通 / v1 直接 / v2 gzip 三态，spec §6.4 的手工判定分支不必手写）。
// 已知限制（spec §13.2 决策）：SYNC_DOMAINS 无 iptv 域，live 恒空 + notes 明示。
import { decryptRemoteContent } from '@zplayer/shared/cli-kit'
import type { ProviderLoadResult, SourceProvider, SourcePack, SitePackEntry } from './types'
import { ProviderError } from './types'
import { NodeFetchHttpClient } from '../platform/node-fetch-client'

const SYNC_FILENAME = 'zplayer-sync.json' // = shared/sync/transport.ts::SYNC_FILENAME（不在 cli-kit 白名单，登记孪生）
const SITE_TYPES = ['t0', 't1', 't3-alist', 't3-appys-v2', 't4-drpys', 't4-drpyjs0', 't4-catvod', 'bilibili', 'emby']

export interface WebdavProviderConfig {
  endpoint: string
  remotePath: string
  username?: string
  password?: string
  syncPassword?: string
}

function snapshotUrl(cfg: WebdavProviderConfig): string {
  const join0 = (a: string, b: string) => a.endsWith('/') ? `${a}${b.replace(/^\/+/, '')}` : `${a}/${b.replace(/^\/+/, '')}`
  return join0(join0(cfg.endpoint, cfg.remotePath), SYNC_FILENAME)
}

export function createWebdavProvider(cfg: WebdavProviderConfig): SourceProvider {
  return {
    id: 'webdav',
    async load(opts): Promise<ProviderLoadResult> {
      const url = snapshotUrl(cfg)
      const client = new NodeFetchHttpClient()
      const headers: Record<string, string> = {}
      if (cfg.username) headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}`
      const res = await client.request<string>({ url, method: 'GET', headers, timeout: opts.timeoutMs, responseType: 'text' })
        .catch(err => { throw new ProviderError('webdav', `快照下载失败：${err instanceof Error ? err.message : err}`) })
      if (res.statusCode === 401) throw new ProviderError('webdav', `快照下载失败：HTTP 401（用户名/密码错误）`)
      if (res.statusCode === 404) throw new ProviderError('webdav', `快照不存在：HTTP 404（${SYNC_FILENAME} 未上传过？）`)
      if (res.statusCode < 200 || res.statusCode >= 300) throw new ProviderError('webdav', `快照下载失败：HTTP ${res.statusCode}`)
      const raw = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
      let plain: string
      try {
        plain = await decryptRemoteContent(cfg.syncPassword, raw)
      }
      catch (err) {
        throw new ProviderError('webdav', `快照解密失败：${err instanceof Error ? err.message : err}`)
      }
      let snapshot: any
      try { snapshot = JSON.parse(plain) }
      catch (err) { throw new ProviderError('webdav', `快照不是合法 JSON：${err instanceof Error ? err.message : err}`) }

      const rawSites: any[] = Array.isArray(snapshot?.stores?.site?.sites) ? snapshot.stores.site.sites : []
      const video: SitePackEntry[] = []
      for (const s of rawSites) {
        if (!s || typeof s.id !== 'string' || !s.id || typeof s.name !== 'string' || typeof s.url !== 'string'
          || !s.url || !(SITE_TYPES as string[]).includes(String(s.type))) continue
        video.push({ id: s.id, name: s.name, url: s.url, type: s.type, ext: s.ext, enabled: s.enabled !== false })
      }
      const pack: SourcePack = {
        schemaVersion: 1,
        packVersion: `sync-${new Date(Number(snapshot?.exportedAt) || Date.now()).toISOString()}`,
        generatedAt: new Date().toISOString(),
        domains: { video, live: [] },
      }
      return {
        pack,
        notes: ['直播源不在同步快照内（SYNC_DOMAINS 无 iptv 域，见 spec §13.2）', `快照 video 源 ${video.length} 个（脏条目 ${rawSites.length - video.length} 个丢弃）`],
      }
    },
  }
}
```

- [ ] **Step 3: 跑测试 + Commit**

Run: `pnpm --filter @zplayer/cli test -- webdav`

```bash
git add apps/cli
git commit -m "feat(cli): webdav provider（zplayer-sync.json 三态解密 + enabled 透传 + live 恒空明示）"
```

---

### Task 10: judge.ts（四态判定纯函数）

**Files:**
- Create: `apps/cli/src/probe/judge.ts`
- Test: `apps/cli/test/judge.test.ts`

**Interfaces:**
- Produces（Task 12/13/14 消费）：
  - `type ProbeStatus = 'ok' | 'degraded' | 'fail' | 'skipped'`
  - `interface VideoFacts { depth: 0|1|2|3, l0Error?: string, l0Status?: number, capabilities?: { categories?: boolean, search?: boolean, detail?: boolean, playUrl?: boolean }, categories?: { count?: number, error?: string }, search?: { hits?: number, selfHit?: boolean, error?: string }, detail?: { playUrlCount?: number, lineCount?: number, error?: string }, play?: { ok?: boolean, status?: number, error?: string } }`
  - `judgeVideo(facts: VideoFacts): { status: ProbeStatus, reason?: string }`（reason 词汇表见下）
  - `judgeLiveSource(facts: { parseError?: string, channelCount: number, probed: number, okCount: number }): { status: ProbeStatus, reason?: string }`（≥70% ok / 30–70% degraded / <30% fail；0 频道 = fail `no-channels`）
  - `applyStrictMobile(status: ProbeStatus, cleartext: boolean): { status: ProbeStatus, reason?: string }`（cleartext 且 ok → degraded + `cleartext-blocked-on-mobile`）
  - reason 词汇：`network-error` / `timeout` / `http-error` / `no-categories` / `search-no-self-hit` / `search-error` / `detail-empty` / `play-unreachable` / `http-403` / `capability-not-declared` / `deadline` / `local-gateway-required` / `credentials-required` / `no-channels` / `parse-error` / `cleartext-blocked-on-mobile`

- [ ] **Step 1: 写失败测试（每个 status 与 reason 至少一条）**

```ts
// apps/cli/test/judge.test.ts
import { describe, expect, it } from 'vitest'
import { applyStrictMobile, judgeLiveSource, judgeVideo } from '../src/probe/judge'

const OK_VIDEO = { depth: 2 as const, capabilities: { categories: true, search: true, detail: true, playUrl: true }, categories: { count: 12 }, search: { hits: 3, selfHit: true }, detail: { playUrlCount: 2, lineCount: 1 } }

describe('judgeVideo', () => {
  it('L2 全过 = ok', () => {
    expect(judgeVideo(OK_VIDEO)).toEqual({ status: 'ok' })
  })

  it('网络错误（L0）= fail network-error；超时 = fail timeout', () => {
    expect(judgeVideo({ ...OK_VIDEO, l0Error: 'ECONNREFUSED' }).status).toBe('fail')
    expect(judgeVideo({ ...OK_VIDEO, l0Error: 'TimeoutError' }).reason).toBe('timeout')
  })

  it('L1 无分类 = fail no-categories', () => {
    expect(judgeVideo({ ...OK_VIDEO, categories: { count: 0 } })).toEqual({ status: 'fail', reason: 'no-categories' })
    expect(judgeVideo({ ...OK_VIDEO, categories: { error: 'HTTP 403' } })).toEqual({ status: 'fail', reason: 'http-error' })
  })

  it('搜索不自洽 = degraded search-no-self-hit；搜索抛错 = degraded search-error', () => {
    expect(judgeVideo({ ...OK_VIDEO, search: { hits: 0, selfHit: false } })).toEqual({ status: 'degraded', reason: 'search-no-self-hit' })
    expect(judgeVideo({ ...OK_VIDEO, search: { error: '解析失败' } })).toEqual({ status: 'degraded', reason: 'search-error' })
  })

  it('详情空 = degraded detail-empty', () => {
    expect(judgeVideo({ ...OK_VIDEO, detail: { error: 'Video not found' } })).toEqual({ status: 'degraded', reason: 'detail-empty' })
  })

  it('L3 播放不可达 = degraded play-unreachable；403 = degraded http-403', () => {
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: false, status: 502 } })).toEqual({ status: 'degraded', reason: 'play-unreachable' })
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: false, status: 403 } })).toEqual({ status: 'degraded', reason: 'http-403' })
    expect(judgeVideo({ ...OK_VIDEO, depth: 3, play: { ok: true } }).status).toBe('ok')
  })

  it('能力未声明 = skipped capability-not-declared（不是 fail）', () => {
    expect(judgeVideo({ ...OK_VIDEO, capabilities: { categories: false } })).toEqual({ status: 'skipped', reason: 'capability-not-declared' })
  })
})

describe('judgeLiveSource', () => {
  it('0 频道 = fail no-channels（不除零）', () => {
    expect(judgeLiveSource({ channelCount: 0, probed: 0, okCount: 0 })).toEqual({ status: 'fail', reason: 'no-channels' })
  })
  it('≥70% ok / 30–70% degraded / <30% fail', () => {
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 8 }).status).toBe('ok')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 5 }).status).toBe('degraded')
    expect(judgeLiveSource({ channelCount: 10, probed: 10, okCount: 2 }).status).toBe('fail')
  })
  it('解析错误 = fail parse-error', () => {
    expect(judgeLiveSource({ parseError: 'x', channelCount: 0, probed: 0, okCount: 0 }).reason).toBe('parse-error')
  })
})

describe('applyStrictMobile', () => {
  it('cleartext + ok → degraded cleartext-blocked-on-mobile', () => {
    expect(applyStrictMobile('ok', true)).toEqual({ status: 'degraded', reason: 'cleartext-blocked-on-mobile' })
    expect(applyStrictMobile('ok', false)).toEqual({ status: 'ok' })
    expect(applyStrictMobile('fail', true)).toEqual({ status: 'fail' }) // 只降级 ok
  })
})
```

- [ ] **Step 2: 跑失败 → 实现 → 跑通**

```ts
// apps/cli/src/probe/judge.ts
// 四态判定（spec §7.4）：所有阈值集中在此文件，纯函数不碰 IO。
export type ProbeStatus = 'ok' | 'degraded' | 'fail' | 'skipped'

export interface VideoFacts {
  depth: 0 | 1 | 2 | 3
  l0Error?: string
  l0Status?: number
  capabilities?: { categories?: boolean, search?: boolean, detail?: boolean, playUrl?: boolean }
  categories?: { count?: number, error?: string }
  search?: { probeName?: string, hits?: number, selfHit?: boolean, error?: string }
  detail?: { playUrlCount?: number, lineCount?: number, error?: string }
  play?: { ok?: boolean, status?: number, error?: string }
}

export interface Verdict { status: ProbeStatus, reason?: string }

const TIMEOUT_RE = /timeout|abort/i

export function judgeVideo(facts: VideoFacts): Verdict {
  if (facts.l0Error) {
    return { status: 'fail', reason: TIMEOUT_RE.test(facts.l0Error) ? 'timeout' : 'network-error' }
  }
  if (facts.depth >= 1) {
    if (facts.capabilities && facts.capabilities.categories === false) return { status: 'skipped', reason: 'capability-not-declared' }
    if (facts.categories?.error) return { status: 'fail', reason: 'http-error' }
    if ((facts.categories?.count ?? 0) === 0) return { status: 'fail', reason: 'no-categories' }
  }
  if (facts.depth >= 2) {
    if (facts.capabilities?.search === false || facts.capabilities?.detail === false) return { status: 'skipped', reason: 'capability-not-declared' }
    if (facts.search?.error) return { status: 'degraded', reason: 'search-error' }
    if (facts.search && facts.search.selfHit === false) return { status: 'degraded', reason: 'search-no-self-hit' }
    if (facts.detail?.error) return { status: 'degraded', reason: 'detail-empty' }
  }
  if (facts.depth >= 3) {
    if (facts.capabilities?.playUrl === false) return { status: 'skipped', reason: 'capability-not-declared' }
    if (facts.play?.ok === false) {
      if (facts.play.status === 403) return { status: 'degraded', reason: 'http-403' }
      return { status: 'degraded', reason: 'play-unreachable' }
    }
  }
  return { status: 'ok' }
}

export interface LiveSourceFacts {
  parseError?: string
  channelCount: number
  probed: number
  okCount: number
}

export function judgeLiveSource(facts: LiveSourceFacts): Verdict {
  if (facts.parseError) return { status: 'fail', reason: 'parse-error' }
  if (facts.channelCount === 0) return { status: 'fail', reason: 'no-channels' }
  const ratio = facts.okCount / facts.channelCount
  if (ratio >= 0.7) return { status: 'ok' }
  if (ratio >= 0.3) return { status: 'degraded' }
  return { status: 'fail' }
}

export function applyStrictMobile(status: ProbeStatus, cleartext: boolean): Verdict {
  if (status === 'ok' && cleartext) return { status: 'degraded', reason: 'cleartext-blocked-on-mobile' }
  return { status }
}
```

- [ ] **Step 3: Commit**

```bash
git add apps/cli/src/probe/judge.ts apps/cli/test/judge.test.ts
git commit -m "feat(cli): judge.ts 四态判定纯函数（阈值集中地）"
```

---

### Task 11: scheduler.ts（并发池 + 每主机限流 + 重试 + deadline）

**Files:**
- Create: `apps/cli/src/probe/scheduler.ts`
- Test: `apps/cli/test/scheduler.test.ts`

**Interfaces:**
- Consumes: `parallelWithLimit`（cli-kit `core/concurrency`）。
- Produces:
  - `interface SchedulerOptions { concurrency: number, retries: number, deadlineAt?: number }`（deadlineAt = epoch ms）
  - `createHostGate(limit = 4): { run<T>(host: string, fn: () => Promise<T>): Promise<T> }`（同 host 并发 ≤ limit；排队等待不占超时预算由调用方超时器保证——host gate 只排并发）
  - `class ProbeScheduler`：
    - `async mapSources<T, R>(items: T[], worker: (item: T, index: number) => Promise<R>): Promise<R[]>`（`parallelWithLimit` + 派发前 deadline 检查——不检查已开始的任务）
    - `isPastDeadline(): boolean`
    - `async withRetry(host: string, fn: () => Promise<R>): Promise<R>`（重试只认网络错误/超时——`HttpError.kind` 非 `'http'` 才重试；4xx/5xx `kind:'http'` **永不重试**；退避 300ms×2）

- [ ] **Step 1: 写失败测试**

```ts
// apps/cli/test/scheduler.test.ts
import { describe, expect, it } from 'vitest'
import { HttpError } from '@zplayer/shared/cli-kit'
import { createHostGate, ProbeScheduler } from '../src/probe/scheduler'

const httpFail = () => { throw new HttpError({ kind: 'http', url: 'https://x', status: 403, raw: '403' }) }
const netFail = () => { throw new HttpError({ kind: 'network', url: 'https://x', raw: 'ECONNREFUSED' }) }

describe('withRetry', () => {
  it('默认 0 重试：网络错误一次就抛', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 0 })
    let calls = 0
    await expect(s.withRetry('h', () => { calls++; return netFail() })).rejects.toBeTruthy()
    expect(calls).toBe(1)
  })

  it('4xx/5xx 永不重试（即使 retries>0）', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 3 })
    let calls = 0
    await expect(s.withRetry('h', () => { calls++; return httpFail() })).rejects.toBeTruthy()
    expect(calls).toBe(1)
  })

  it('网络错误按 retries 重试，成功即返回', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 2 })
    let calls = 0
    const r = await s.withRetry('h', () => { calls++; return calls < 2 ? netFail() : Promise.resolve('ok') })
    expect(r).toBe('ok')
    expect(calls).toBe(2)
  })
})

describe('deadline', () => {
  it('过期后未开始的源记 skipped（mapSources 走 worker 前判定）', async () => {
    const s = new ProbeScheduler({ concurrency: 4, retries: 0, deadlineAt: Date.now() - 1 })
    const out = await s.mapSources([1, 2, 3], async n => {
      if (s.isPastDeadline()) return { skipped: true, n }
      return { skipped: false, n }
    })
    expect(out.every(o => o.skipped)).toBe(true)
  })
})

describe('createHostGate', () => {
  it('同 host 并发 ≤ limit；不同 host 互不影响', async () => {
    const gate = createHostGate(2)
    let peak = 0
    let cur = 0
    const job = (host: string) => gate.run(host, async () => {
      cur++; peak = Math.max(peak, cur)
      await new Promise(r => setTimeout(r, 20))
      cur--
    })
    await Promise.all([
      job('a'), job('a'), job('a'), job('a'),
      job('b'), job('b'), job('b'), job('b'),
    ])
    expect(peak).toBe(4) // a,b 各至多 2
  })
})
```

- [ ] **Step 2: 跑失败 → 实现 → 跑通**

```ts
// apps/cli/src/probe/scheduler.ts
// 并发/超时/每主机限流/deadline（spec §7.5）。重试只认网络错误（HttpError.kind !== 'http'），
// 4xx/5xx 永不重试——重试会掩盖真实不稳定。
import { parallelWithLimit } from '@zplayer/shared/cli-kit'
import type { HttpError } from '@zplayer/shared/cli-kit'

export interface SchedulerOptions {
  concurrency: number
  retries: number
  deadlineAt?: number
}

const MAX_CONCURRENCY = 64

export class ProbeScheduler {
  readonly concurrency: number
  readonly retries: number
  readonly deadlineAt?: number
  private gate = createHostGate(4)

  constructor(opts: SchedulerOptions) {
    this.concurrency = Math.max(1, Math.min(opts.concurrency, MAX_CONCURRENCY))
    this.retries = Math.max(0, opts.retries)
    this.deadlineAt = opts.deadlineAt
  }

  isPastDeadline(): boolean {
    return this.deadlineAt !== undefined && Date.now() > this.deadlineAt
  }

  /** 全局并发池（parallelWithLimit）+ 派发前 deadline 检查（worker 自行走 skipped 分支）。 */
  async mapSources<T, R>(items: T[], worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
    return parallelWithLimit(items, this.concurrency, worker, { shouldContinue: () => true })
  }

  isRetryable(err: unknown): boolean {
    const kind = (err as HttpError | undefined)?.kind
    return kind === 'network' || kind === 'timeout' || kind === 'cors' || kind === undefined
  }

  async withRetry<R>(host: string, fn: () => Promise<R>): Promise<R> {
    const attempts = this.retries + 1
    let lastErr: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.gate.run(host, fn)
      }
      catch (err) {
        lastErr = err
        if (!this.isRetryable(err)) throw err
        if (i < attempts - 1) await new Promise(r => setTimeout(r, 300 * 2 ** i))
      }
    }
    throw lastErr
  }
}

/** 每 host 并发闸（默认 4）：避免对同一 CDN 形成小规模压测。 */
export function createHostGate(limit = 4): { run<T>(host: string, fn: () => Promise<T>): Promise<T> } {
  const queues = new Map<string, { active: number, waiters: Array<() => void> }>()
  function stateFor(host: string) {
    let s = queues.get(host)
    if (!s) { s = { active: 0, waiters: [] }; queues.set(host, s) }
    return s
  }
  async function acquire(host: string): Promise<() => void> {
    const s = stateFor(host)
    if (s.active < limit) {
      s.active++
      return () => { s.active--; const next = s.waiters.shift(); if (next) next() }
    }
    await new Promise<void>(resolve => s.waiters.push(() => { s.active++; resolve() }))
    return () => { s.active--; const next = s.waiters.shift(); if (next) next() }
  }
  return {
    async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
      const release = await acquire(host)
      try { return await fn() }
      finally { release() }
    },
  }
}
```

- [ ] **Step 3: 跑测试 + Commit**

Run: `pnpm --filter @zplayer/cli test -- scheduler`

```bash
git add apps/cli/src/probe/scheduler.ts apps/cli/test/scheduler.test.ts
git commit -m "feat(cli): scheduler 并发池/每主机限流4/网络错误重试/deadline"
```

---

### Task 12: video 探测引擎 L0–L3

**Files:**
- Create: `apps/cli/src/probe/episode.ts`、`apps/cli/src/probe/video.ts`
- Modify: `apps/cli/src/providers/types.ts`（若 Task 7 已加 `enabled?: boolean` 则不动）
- Test: `apps/cli/test/video-probe.test.ts`

**Interfaces:**
- Consumes: `createAdapter` / `isSearchRelevant` / `filterRelevantResults` / `resolveMediaFromPlayPage`（cli-kit）、Task 4 `httpProbe`、Task 10 judge、Task 11 scheduler。
- Produces:
  - `parseEpisodeCompound(raw: string, index?: number): { name: string, url: string }`（孪生 `usePlaybackSource::parseEpisodeUrl`：首个 `$` 前为集名，其后为 URL；无 `$` 整串当 URL）
  - `interface VideoProbeOptions { depth: 0|1|2|3, samples: number, strictMobile: boolean, includeDisabled: boolean }`
  - `probeVideoSource(site: Site, opts: VideoProbeOptions, scheduler: ProbeScheduler): Promise<VideoObservation>`
  - `interface VideoObservation { entity: 'source', domain: 'video', sourceId: string, name: string, type: string, status: ProbeStatus, reason?: string, cleartext: boolean, disabled?: boolean, latencyMs: number, checkedAt: string, depth: number, samples: number, checks: { categories?: { ok: boolean | null, count?: number, reason?: string }, search?: { ok: boolean | null, probeName?: string, hits?: number, selfHit?: boolean }, detail?: { ok: boolean | null, playUrlCount?: number, lineCount?: number }, play?: { ok: boolean | null, reason?: string } }, error?: string | null }`
  - 引擎规则（spec §7.2 逐字 + 勘察修正）：
    - `t4-drpys` → `skipped('local-gateway-required')`，不发请求；`emby` → `skipped('credentials-required')`（凭据存 App 本机 store，CLI 不可达）。
    - `bilibili` → 有效深度钳到 L1（spec「只发 1 次请求避免触发风控」），失败一律 degraded 不 fail（judge 后强制降级：`fail → degraded`，reason 保留）。
    - `enabled === false` 且 `!includeDisabled` → 不进队列（上游过滤，引擎不管）；含 disabled 时正常探测 + `disabled: true` 标记。
    - L0：`httpProbe(site.url)`（10s），网络错误 → fail（经 judge）；`samples` 次 L0 取中位 `latencyMs`。
    - L1：`capabilities.categories` 缺 → skipped；`getCategories()` 非空。
    - L2：`getVideoList(categories[0].id, 1)` → `list[0]` 为锚 → 自洽搜索（`adapter.search!(list[0].name, 1)` + `filterRelevantResults` + `isSearchRelevant`）→ `getVideoDetail(list[0].id)`。list 空 → degraded（search facts 里 `error: 'no-anchor'`？——**锚点失败语义**：list 空或 search/list 抛错都归 `search.error`/`detail.error` → degraded，符合 spec「degraded: L1 通但 search 自洽失败、detail 为空」）。
    - L3：`parseEpisodeCompound(detail.playUrls[0][0])` → `adapter.getPlayUrl!(playFlags[0], parsed.url)` → 空结果回退 `resolveMediaFromPlayPage(parsed.url)` → `httpProbe(首个地址, { headers: CmsPlayUrl.header })`；判定 = 2xx/206 且 content-type 命中 `mpegurl|x-mpegurl|video/|application/octet-stream`（content-type 缺失时退化为「非 HTML」）。
    - 全部网络调用经 `scheduler.withRetry(hostOf(url), …)`（host gate + 重试）。
    - `cleartext = site.url 协议是 http:`（L3 探测目标也算——**口径**：`cleartext` 只看源 URL 本身，spec §7.2「url 协议是 http: 时为 true」）。

- [ ] **Step 1: 写失败测试（假 CMS 双协议 + skip 簇）**

```ts
// apps/cli/test/video-probe.test.ts
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { probeVideoSource } from '../src/probe/video'
import { ProbeScheduler } from '../src/probe/scheduler'

installNodePlatformHttp()

let server: Server
let base = ''

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_pic: 'https://p/9.jpg', vod_remarks: '全12集', vod_time: '2026-01-01' }

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (body: any) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (u.searchParams.get('ac') === 'class') {
      json({ code: 1, class: [{ type_id: 1, type_name: '剧情' }] })
    }
    else if (u.searchParams.get('ac') === 'detail') {
      json({ code: 1, list: [{ ...T1_VIDEO, vod_play_from: '线路1', vod_play_url: '第1集$/media/1.m3u8#第2集$/media/2.m3u8' }] })
    }
    else if (u.searchParams.get('wd') !== null) {
      json({ code: 1, page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    else if (u.searchParams.get('ac') === 'videolist') {
      json({ code: 1, page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    else if (u.pathname === '/media/1.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n')
    }
    else if (u.pathname === '/dead') { res.writeHead(500); res.end('boom') }
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}') }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

const scheduler = new ProbeScheduler({ concurrency: 8, retries: 0 })
const opts = { depth: 3 as const, samples: 1, strictMobile: false, includeDisabled: false }

describe('probeVideoSource', () => {
  it('t1 源 L3 全链 ok（直链播放地址 206/mpegurl）', async () => {
    const obs = await probeVideoSource(
      { id: 't1x', name: 'T1', url: `${base}/api.php/provide/vod`, type: 't1', enabled: true },
      opts, scheduler,
    )
    expect(obs.status).toBe('ok')
    expect(obs.checks.categories?.count).toBe(1)
    expect(obs.checks.search?.selfHit).toBe(true)
    expect(obs.checks.detail?.playUrlCount).toBe(2)
    expect(obs.checks.play?.ok).toBe(true)
    expect(obs.cleartext).toBe(true) // 127.0.0.1 http
  })

  it('t4-drpys → skipped local-gateway-required，零请求', async () => {
    const obs = await probeVideoSource({ id: 'd1', name: 'D', url: 'http://127.0.0.1:1/drpy', type: 't4-drpys', enabled: true }, opts, scheduler)
    expect(obs).toMatchObject({ status: 'skipped', reason: 'local-gateway-required' })
  })

  it('emby → skipped credentials-required', async () => {
    const obs = await probeVideoSource({ id: 'e1', name: 'E', url: 'https://emby.example', type: 'emby', enabled: true, ext: { serverId: 's1' } }, opts, scheduler)
    expect(obs).toMatchObject({ status: 'skipped', reason: 'credentials-required' })
  })

  it('死源（500）→ fail', async () => {
    const obs = await probeVideoSource({ id: 'dead', name: 'Dead', url: `${base}/dead`, type: 't1', enabled: true }, { ...opts, depth: 1 }, scheduler)
    expect(obs.status).toBe('fail')
  })

  it('includeDisabled 标记 disabled:true；samples>1 出 latencyMs', async () => {
    const site = { id: 't1d', name: 'T1D', url: `${base}/api.php/provide/vod`, type: 't1' as const, enabled: false }
    const obs = await probeVideoSource(site, { ...opts, depth: 1, includeDisabled: true, samples: 2 }, scheduler)
    expect(obs.disabled).toBe(true)
    expect(obs.latencyMs).toBeGreaterThanOrEqual(0)
  })
})
```

- [ ] **Step 2: 跑失败 → 实现 episode.ts + video.ts → 跑通**

```ts
// apps/cli/src/probe/episode.ts
// 「第N集$url」复合串拆分（CMS 生态硬约定）。孪生实现：
// apps/desktop/src/composables/usePlaybackSource.ts::parseEpisodeUrl
// apps/extension/src/shared/episodes.ts::parseEpisodeCompound —— 改语义必须同步。
export interface ParsedEpisode { name: string, url: string }

export function parseEpisodeCompound(raw: string, index = 0): ParsedEpisode {
  const idx = raw.indexOf('$')
  const fallbackName = `第${index + 1}集`
  if (idx < 0) return { name: fallbackName, url: raw }
  return { name: raw.slice(0, idx) || fallbackName, url: raw.slice(idx + 1) }
}
```

```ts
// apps/cli/src/probe/video.ts
import { createAdapter, describeHttpError, filterRelevantResults, isSearchRelevant, resolveMediaFromPlayPage } from '@zplayer/shared/cli-kit'
import type { CmsCategory, CmsVideoList, ICmsAdapter, Site } from '@zplayer/shared/cli-kit'
import { httpProbe } from '../platform/node-fetch-client'
import type { ProbeStatus } from './judge'
import { judgeVideo } from './judge'
import { parseEpisodeCompound } from './episode'
import type { ProbeScheduler } from './scheduler'

export interface VideoProbeOptions {
  depth: 0 | 1 | 2 | 3
  samples: number
  strictMobile: boolean
  includeDisabled: boolean
}

export interface VideoObservation {
  entity: 'source'
  domain: 'video'
  sourceId: string
  name: string
  type: string
  status: ProbeStatus
  reason?: string
  cleartext: boolean
  disabled?: boolean
  latencyMs: number
  checkedAt: string
  depth: number
  samples: number
  checks: {
    categories?: { ok: boolean | null, count?: number, reason?: string }
    search?: { ok: boolean | null, probeName?: string, hits?: number, selfHit?: boolean }
    detail?: { ok: boolean | null, playUrlCount?: number, lineCount?: number }
    play?: { ok: boolean | null, reason?: string }
  }
  error?: string | null
}

const PLAYABLE_CT_RE = /mpegurl|x-mpegurl|video\/|application\/octet-stream/i
const HTML_CT_RE = /text\/html/i

function hostOf(url: string): string {
  try { return new URL(url).host } catch { return url }
}

export function isCleartext(url: string): boolean {
  try { return new URL(url).protocol === 'http:' } catch { return false }
}

export async function probeVideoSource(site: Site, opts: VideoProbeOptions, scheduler: ProbeScheduler): Promise<VideoObservation> {
  const base: VideoObservation = {
    entity: 'source', domain: 'video', sourceId: site.id, name: site.name, type: site.type,
    status: 'fail', cleartext: isCleartext(site.url), latencyMs: 0, checkedAt: new Date().toISOString(),
    depth: opts.depth, samples: opts.samples, checks: {}, error: null,
  }
  if (opts.includeDisabled && site.enabled === false) base.disabled = true

  // 特殊适配器（spec §7.2 表格）：能力/凭据边界先于任何网络请求
  if (site.type === 't4-drpys') return { ...base, status: 'skipped', reason: 'local-gateway-required' }
  if (site.type === 'emby') return { ...base, status: 'skipped', reason: 'credentials-required' }
  // bilibili：只发 1 次请求防风控 → 钳到 L1；失败一律 degraded（spec §7.2）
  const depth = site.type === 'bilibili' ? Math.min(opts.depth, 1) as 0 | 1 : opts.depth

  const started = Date.now()
  // L0：samples 次取中位
  const latencies: number[] = []
  let l0Error: string | undefined
  let l0Status: number | undefined
  for (let i = 0; i < Math.max(1, opts.samples); i++) {
    try {
      const r = await scheduler.withRetry(hostOf(site.url), () => httpProbe(site.url, { timeoutMs: 10_000 }))
      latencies.push(r.latencyMs)
      l0Status = r.status
    }
    catch (err) {
      l0Error = err instanceof Error ? err.message : String(err)
      break
    }
  }
  latencies.sort((a, b) => a - b)
  const latencyMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0

  let adapter: ICmsAdapter | null = null
  const facts: Parameters<typeof judgeVideo>[0] = { depth, l0Error, l0Status }
  try {
    adapter = createAdapter(site)
  }
  catch (err) {
    // createAdapter 抛（如 emby 缺 serverId）= 源配置不完整，记 fail（未显式判 skipped 的形态）
    return { ...base, status: 'fail', error: err instanceof Error ? err.message : String(err), latencyMs }
  }

  const caps = adapter.capabilities
  facts.capabilities = { categories: caps.categories, search: caps.search, detail: caps.detail, playUrl: caps.playUrl }

  let categories: CmsCategory[] = []
  if (depth >= 1) {
    if (!caps.categories || !adapter.getCategories) {
      facts.capabilities!.categories = false
    }
    else {
      try {
        categories = await scheduler.withRetry(hostOf(site.url), () => adapter!.getCategories!())
        facts.categories = { count: categories.length }
      }
      catch (err) {
        facts.categories = { error: describeHttpError(err) }
      }
    }
  }

  let anchor: { id: string, name: string } | null = null
  if (depth >= 2 && facts.categories?.count) {
    if (!caps.search || !caps.detail || !adapter.search || !adapter.getVideoDetail || !adapter.getVideoList) {
      if (!caps.search) facts.capabilities!.search = false
      if (!caps.detail) facts.capabilities!.detail = false
    }
    else {
      try {
        const list: CmsVideoList = await scheduler.withRetry(hostOf(site.url), () => adapter!.getVideoList!(categories[0]!.id, 1))
        const first = list.list[0]
        if (!first?.name) {
          facts.search = { error: 'no-anchor' }
        }
        else {
          anchor = { id: first.id, name: first.name }
          const hits = await scheduler.withRetry(hostOf(site.url), () => adapter!.search!(anchor!.name, 1))
          const relevant = filterRelevantResults(hits.list, anchor.name)
          const selfHit = relevant.some(v => isSearchRelevant(v.name ?? '', anchor!.name))
          facts.search = { probeName: anchor.name, hits: hits.list.length, selfHit }
        }
      }
      catch (err) {
        facts.search = { error: describeHttpError(err) }
      }
      if (anchor && !facts.search?.error) {
        try {
          const detail = await scheduler.withRetry(hostOf(site.url), () => adapter!.getVideoDetail!(anchor!.id))
          facts.detail = { playUrlCount: detail.playUrls?.length ?? 0, lineCount: detail.playFlags?.length ?? 0 }
          if (depth >= 3) {
            facts.play = await probePlay(detail, adapter, scheduler)
          }
        }
        catch (err) {
          facts.detail = { error: describeHttpError(err) }
        }
      }
    }
  }

  let verdict = judgeVideo(facts)
  if (site.type === 'bilibili' && verdict.status === 'fail') verdict = { status: 'degraded', reason: verdict.reason }
  if (opts.strictMobile) {
    const sm = applyStrictIfCleartext(verdict.status, base.cleartext)
    verdict = { status: sm.status, reason: sm.reason ?? verdict.reason }
  }
  void anchor
  return {
    ...base, status: verdict.status, reason: verdict.reason, latencyMs,
    checks: buildChecks(facts),
  }
}

function applyStrictIfCleartext(status: ProbeStatus, cleartext: boolean): { status: ProbeStatus, reason?: string } {
  if (status === 'ok' && cleartext) return { status: 'degraded', reason: 'cleartext-blocked-on-mobile' }
  return { status }
}

async function probePlay(detail: { playFlags: string[], playUrls: string[][] }, adapter: ICmsAdapter, scheduler: ProbeScheduler): Promise<{ ok: boolean, status?: number, error?: string }> {
  const raw = detail.playUrls?.[0]?.[0]
  if (!raw) return { ok: false, error: 'no-play-url' }
  const parsed = parseEpisodeCompound(raw)
  let target = parsed.url
  let header: Record<string, string> | undefined
  try {
    if (adapter.capabilities.playUrl && adapter.getPlayUrl && !/\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i.test(parsed.url)) {
      const resolved = await scheduler.withRetry(hostOf(parsed.url), () => adapter!.getPlayUrl!(detail.playFlags[0] ?? '', parsed.url))
      if (resolved.length) { target = resolved[0]!.url; header = resolved[0]!.header }
    }
  }
  catch { /* 解析失败回退原地址（App 同款：维持原地址走既有路径） */ }
  if (!target) {
    const viaPage = await resolveMediaFromPlayPage(parsed.url, { timeoutMs: 8000 })
    if (!viaPage) return { ok: false, error: 'unresolved' }
    target = viaPage
  }
  try {
    const r = await scheduler.withRetry(hostOf(target), () => httpProbe(target, { headers: header, timeoutMs: 10_000 }))
    const ok = r.status >= 200 && r.status < 300
      && (r.contentType ? (PLAYABLE_CT_RE.test(r.contentType) || undefined) !== undefined || !HTML_CT_RE.test(r.contentType) : !HTML_CT_RE.test(r.contentType))
    return { ok, status: r.status }
  }
  catch (err) {
    return { ok: false, error: describeHttpError(err) }
  }
}

function buildChecks(facts: Parameters<typeof judgeVideo>[0]): VideoObservation['checks'] {
  const checks: VideoObservation['checks'] = {}
  if (facts.depth >= 1) checks.categories = { ok: facts.categories?.error ? false : (facts.categories?.count ?? null) !== null && facts.depth >= 1, count: facts.categories?.count, reason: facts.categories?.error }
  if (facts.depth >= 2) checks.search = { ok: facts.search?.error ? false : (facts.search?.selfHit ?? null), probeName: facts.search?.probeName, hits: facts.search?.hits, selfHit: facts.search?.selfHit }
  if (facts.depth >= 2) checks.detail = { ok: facts.detail?.error ? false : (facts.detail?.playUrlCount ?? null), playUrlCount: facts.detail?.playUrlCount, lineCount: facts.detail?.lineCount }
  if (facts.depth >= 3) checks.play = { ok: facts.play?.ok ?? null, reason: facts.play?.error }
  return checks
}
```

（实现者注意：`buildChecks` 的布尔表达式有噪音——以「该步观测到了什么」为准整理，如 `categories.ok = !facts.categories?.error`；`describeHttpError(err)` 回人话文本。）

- [ ] **Step 3: 跑测试 + typecheck + Commit**

Run: `pnpm --filter @zplayer/cli test -- video-probe && pnpm --filter @zplayer/cli typecheck`

```bash
git add apps/cli
git commit -m "feat(cli): video 探测引擎 L0-L3（capabilities 判据/自洽搜索/复合串拆分/播放地址带 header 探测）"
```

---

### Task 13: live 探测引擎（m3u/txt 解析 + 频道探活 + 源级聚合）

**Files:**
- Create: `apps/cli/src/probe/live.ts`、`apps/cli/test/fixtures/providers.m3u`
- Test: `apps/cli/test/live-probe.test.ts`

**Interfaces:**
- Consumes: `detectIptvFormat` / `parseM3uSource` / `parseTxtSource` / `IptvSource` / `Channel`（cli-kit）、Task 4 `httpProbe`、Task 10 judge、Task 11 scheduler。
- Produces:
  - `interface LiveProbeOptions { channelSample: number | null, timeoutChannelMs: number }`
  - `probeLiveSource(source: IptvSource, opts: LiveProbeOptions, scheduler: ProbeScheduler): Promise<LiveSourceObservation>`（含频道级 observations）
  - `interface LiveSourceObservation { entity: 'source', domain: 'live', sourceId: string, name: string, status: ProbeStatus, reason?: string, cleartext: boolean, latencyMs: number, checkedAt: string, channelStats: { total: number, ok: number, fail: number }, channels: ChannelObservation[] }`
  - `interface ChannelObservation { entity: 'channel', domain: 'live', sourceId: string, parentSourceId: string, channelName: string, routeIndex: number, status: 'ok' | 'fail', cleartext: boolean, latencyMs: number, checkedAt: string, error?: string | null }`
  - 算法（spec §7.3 逐字）：fetch text（JSON 预 parse 对象回转 string）→ `detectIptvFormat` → `parseM3uSource(text, source.id).channels` / `parseTxtSource(text, source.id)` → 频道逐个 `httpProbe(route.url, 8s)`（**多线路取前 3 条逐条兜底**，任一 ok 即 ok——与 desktop 批次 F probeOne 同口径）→ `--channel-sample N` 时 stride 均匀抽样（`step = ceil(total/N)`，取 `i*step` 位序，确定性可 diff）→ 源级 `judgeLiveSource`。频道 probe 传 `range: false` 不带 Range（2026-11-01 修订，spec §7.3：严格 Range 截断使清单嗅探失效）。
  - 解析异常 → 源级 `fail('parse-error')`。

- [ ] **Step 1: 写失败测试**

```
# apps/cli/test/fixtures/providers.m3u
#EXTM3U
#EXTINF:-1 group-title="g",Alive-1
<ALIVE1>
#EXTINF:-1 group-title="g",Dead-1
<DEAD1>
#EXTINF:-1 group-title="g",Multi-Route
<DEAD1>
<ALIVE1>
```

（`<ALIVE1>`/`<DEAD1>` 在测试里替换为假服务地址。）

```ts
// apps/cli/test/live-probe.test.ts
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { probeLiveSource } from '../src/probe/live'
import { ProbeScheduler } from '../src/probe/scheduler'

installNodePlatformHttp()

let server: Server
let base = ''
let alive = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/good.m3u8') {
      res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n')
    }
    else if (u.pathname === '/list.m3u') {
      const text = readFileSync(join(__dirname, 'fixtures', 'providers.m3u'), 'utf8')
        .replace(/<ALIVE1>/g, `${base}/good.m3u8`)
        .replace(/<DEAD1>/g, `${base}/gone.m3u8`)
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' })
      res.end(text)
    }
    else if (u.pathname === '/empty.m3u') { res.writeHead(200); res.end('#EXTM3U\n') }
    else if (u.pathname === '/garbage') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>not a playlist</html>') }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  alive = `${base}/good.m3u8`
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

const scheduler = new ProbeScheduler({ concurrency: 8, retries: 0 })
const opts = { channelSample: null, timeoutChannelMs: 8000 }

describe('probeLiveSource', () => {
  it('m3u 解析 + 频道探活 + 源级聚合（2/3 ok → degraded）', async () => {
    const obs = await probeLiveSource({ id: 'l1', name: 'L1', url: `${base}/list.m3u`, type: 'remote', enabled: true }, opts, scheduler)
    expect(obs.channelStats.total).toBe(3)
    expect(obs.channelStats.ok).toBe(2)
    expect(obs.status).toBe('degraded') // 2/3 = 66.7%
    expect(obs.channels.filter(c => c.status === 'ok')).toHaveLength(2)
    // 多线路兜底：Multi-Route 第 1 条死、第 2 条活 → ok
    const multi = obs.channels.find(c => c.channelName === 'Multi-Route')
    expect(multi?.status).toBe('ok')
  })

  it('0 频道 = fail no-channels；非清单响应 = fail parse-error', async () => {
    expect((await probeLiveSource({ id: 'l2', name: 'E', url: `${base}/empty.m3u`, type: 'remote', enabled: true }, opts, scheduler)).reason).toBe('no-channels')
    expect((await probeLiveSource({ id: 'l3', name: 'G', url: `${base}/garbage`, type: 'remote', enabled: true }, opts, scheduler)).reason).toBe('parse-error')
  })

  it('channelSample stride 抽样（3 频道取 1 → 只探第 1 个）', async () => {
    const obs = await probeLiveSource({ id: 'l4', name: 'L4', url: `${base}/list.m3u`, type: 'remote', enabled: true }, { ...opts, channelSample: 1 }, scheduler)
    expect(obs.channels).toHaveLength(1)
    expect(obs.channels[0]!.channelName).toBe('Alive-1')
  })
})
```

- [ ] **Step 2: 跑失败 → 实现 live.ts → 跑通**

```ts
// apps/cli/src/probe/live.ts
import { detectIptvFormat, parseM3uSource, parseTxtSource, useHttpClient } from '@zplayer/shared/cli-kit'
import type { Channel, IptvSource } from '@zplayer/shared/cli-kit'
import { httpProbe } from '../platform/node-fetch-client'
import type { ProbeStatus } from './judge'
import { judgeLiveSource } from './judge'
import type { ProbeScheduler } from './scheduler'

export interface LiveProbeOptions {
  channelSample: number | null
  timeoutChannelMs: number
}

export interface ChannelObservation {
  entity: 'channel'
  domain: 'live'
  sourceId: string
  parentSourceId: string
  channelName: string
  routeIndex: number
  status: 'ok' | 'fail'
  cleartext: boolean
  latencyMs: number
  checkedAt: string
  error?: string | null
}

export interface LiveSourceObservation {
  entity: 'source'
  domain: 'live'
  sourceId: string
  name: string
  status: ProbeStatus
  reason?: string
  cleartext: boolean
  latencyMs: number
  checkedAt: string
  channelStats: { total: number, ok: number, fail: number }
  channels: ChannelObservation[]
}

function isCleartext(url: string): boolean {
  try { return new URL(url).protocol === 'http:' } catch { return false }
}

function hostOf(url: string): string {
  try { return new URL(url).host } catch { return url }
}

async function fetchPlaylistText(url: string, timeoutMs: number, scheduler: ProbeScheduler): Promise<string> {
  const res = await scheduler.withRetry(hostOf(url), () => useHttpClient().request<string>({ url, method: 'GET', timeout: timeoutMs }))
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`)
  const raw = res.data
  // desktop FetchHttpClient 对 JSON 形态响应会预 parse；清单必是文本，对象形态回转
  return typeof raw === 'string' ? raw : raw == null ? '' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
}

export async function probeLiveSource(source: IptvSource, opts: LiveProbeOptions, scheduler: ProbeScheduler): Promise<LiveSourceObservation> {
  const checkedAt = new Date().toISOString()
  const started = Date.now()
  const cleartext = isCleartext(source.url)
  let parseError: string | undefined
  let channels: Channel[] = []
  try {
    const text = await fetchPlaylistText(source.url, 10_000, scheduler)
    const format = detectIptvFormat(text)
    channels = format === 'm3u'
      ? parseM3uSource(text, source.id).channels
      : parseTxtSource(text, source.id)
  }
  catch (err) {
    parseError = err instanceof Error ? err.message : String(err)
  }

  const verdict = judgeLiveSource({ parseError, channelCount: channels.length, probed: 0, okCount: 0 })
  if (verdict.status === 'fail') {
    return { entity: 'source', domain: 'live', sourceId: source.id, name: source.name, status: 'fail', reason: verdict.reason, cleartext, latencyMs: Date.now() - started, checkedAt, channelStats: { total: 0, ok: 0, fail: 0 }, channels: [] }
  }

  // stride 均匀抽样（确定性，可 diff）
  const total = channels.length
  const step = opts.channelSample && opts.channelSample > 0 && opts.channelSample < total ? Math.ceil(total / opts.channelSample) : 1
  const sampled: Channel[] = step > 1 ? channels.filter((_, i) => i % step === 0) : channels

  const channelObs: ChannelObservation[] = []
  let okCount = 0
  await scheduler.mapSources(sampled, async (channel) => {
    const obs = await probeChannel(channel, source.id, opts, scheduler)
    channelObs.push(obs)
    if (obs.status === 'ok') okCount++
  })
  channelObs.sort((a, b) => a.channelName.localeCompare(b.channelName) || a.routeIndex - b.routeIndex)

  const finalVerdict = judgeLiveSource({ channelCount: total, probed: sampled.length, okCount })
  return {
    entity: 'source', domain: 'live', sourceId: source.id, name: source.name,
    status: finalVerdict.status, reason: finalVerdict.reason, cleartext,
    latencyMs: Date.now() - started, checkedAt,
    channelStats: { total, ok: okCount, fail: sampled.length - okCount },
    channels: channelObs,
  }
}

async function probeChannel(channel: Channel, sourceId: string, opts: LiveProbeOptions, scheduler: ProbeScheduler): Promise<ChannelObservation> {
  const routes = channel.routes.slice(0, 3) // 多线路前 3 条逐条兜底（批次 F probeOne 同口径）
  let lastError: string | null = null
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i]!
    try {
      const r = await scheduler.withRetry(hostOf(route.url), () => httpProbe(route.url, { timeoutMs: opts.timeoutChannelMs }))
      const playable = r.status >= 200 && r.status < 300
        && (r.contentType ? !/text\/html|application\/json/i.test(r.contentType) : true)
      if (playable) {
        return { entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId, channelName: channel.name, routeIndex: i, status: 'ok', cleartext: isCleartext(route.url), latencyMs: r.latencyMs, checkedAt: new Date().toISOString(), error: null }
      }
      lastError = `HTTP ${r.status}`
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  return { entity: 'channel', domain: 'live', sourceId, parentSourceId: sourceId, channelName: channel.name, routeIndex: 0, status: 'fail', cleartext: isCleartext(routes[0]?.url ?? ''), latencyMs: 0, checkedAt: new Date().toISOString(), error: lastError }
}
```

- [ ] **Step 3: 跑测试 + Commit**

Run: `pnpm --filter @zplayer/cli test -- live-probe`

```bash
git add apps/cli
git commit -m "feat(cli): live 探测引擎（m3u/txt 解析 + 频道探活多线路兜底 + stride 抽样 + 源级聚合）"
```

---

### Task 14: report schema + 渲染 + 脱敏 + probe 命令 + e2e

**Files:**
- Create: `apps/cli/src/report/schema.ts`、`apps/cli/src/report/render-json.ts`、`apps/cli/src/report/render-table.ts`、补全 `apps/cli/src/commands/probe.ts`
- Test: `apps/cli/test/report.test.ts`、`apps/cli/test/e2e.test.ts`

**Interfaces:**
- Consumes: 全部前序任务。
- Produces:
  - `interface ProbeReport`（spec §8.1 逐字字段：`schemaVersion: 1, generatedAt, toolVersion, options{depth,samples,channelSample,retries,timeoutMs,deadlineMs,concurrency,includeDisabled,channels,strictMobile,redact}, providers[], conflicts[], summary{total,ok,degraded,fail,skipped}, observations[]`）
  - `buildReport(inputs): ProbeReport`（`summary.total` 只统计 `entity:'source'`；`strictMobile` 应用在 engine 已完成，report 不改状态——**注意**：strictMobile 的降级在 Task 12/13 引擎内做，buildReport 只透传）
  - `renderJson(report, { redact }): string`（脱敏作用于所有 observation 的 URL 字段与 error 文本——**observation 不含 URL 字段**（spec §8.1 的 observation 无 url），脱敏作用于 `error` 文本与 providers[].error；表格 host 显示独立处理）
  - `renderTable(report): string`（spec §8.2 版式 + cleartext 警示行 + summary 行；`string-width` 对齐）
  - `registerProbeCommand(program, io)` —— 选项全量接线（spec §9 命令树逐字：`--from/--domain/--deep/--samples/--channel-sample/--retries/--concurrency/--timeout/--deadline/--refresh/--include-disabled/--channels/--no-channels/--json/--table/--redact/--no-redact/--strict/--strict-mobile/--verbose/--no-color`）
  - 退出码（spec §9）：0 全 ok/skipped；1 存在 fail（或 strict 下存在 degraded）；2 用法/配置错误；3 所有 provider 失败。
  - `--no-redact` 在 TTY 下二次确认（`process.stdout.isTTY`，readline confirm，拒绝 → 退出 2）。
  - provider 编排：`--from all` = webdav（config 完整时）> subscription（config 有订阅时）> builtin；`--from` 单选时只跑一个；全部 provider 抛 ProviderError/加载失败 → 退出 3。provider load 结果 notes 进 report。
  - 域过滤：`--domain video|live` 只探对应域；live 的 `--no-channels` 不发频道级探测（频道探活整个跳过，源级只走 L1 解析）——**修正**：spec `--channels/--no-channels` 描述为「是否输出频道级 Observation」，实现为：`--no-channels` 时频道探活照做但 report 不含频道级 observations？——成本考虑：探活是主要成本，**`--no-channels` = 不做频道探活**（live 源级聚合退化：解析出频道数即 L1，status 按频道数>0 记 ok——登记为 v1 简化，报告 `options.channels:false` 可归因）。e2e 只测默认形态。

- [ ] **Step 1: 写失败测试（report 单元 + e2e 集成）**

```ts
// apps/cli/test/report.test.ts
import { describe, expect, it } from 'vitest'
import { buildReport, renderTable } from '../src/report/schema'

const obs = (s: string, entity: 'source' | 'channel' = 'source') => ({ entity, domain: 'video', sourceId: s, name: s, type: 't1', status: s as any, cleartext: false, latencyMs: 1, checkedAt: '2026-10-27T00:00:00.000Z', depth: 2, samples: 1, checks: {}, error: null })

describe('buildReport', () => {
  it('summary 只统计 source 实体（频道不混入 total）', () => {
    const report = buildReport({
      generatedAt: '2026-10-27T00:00:00.000Z',
      toolVersion: '0.1.0',
      options: { depth: 2, samples: 1, channelSample: null, retries: 0, timeoutMs: 10000, deadlineMs: 300000, concurrency: 8, includeDisabled: false, channels: true, strictMobile: false, redact: true },
      providers: [{ id: 'builtin', packVersion: '1', sourceCount: 2, error: null, notes: [] }],
      conflicts: [],
      sourceObservations: [obs('ok'), obs('fail'), obs('skipped'), obs('degraded')],
      channelObservations: [obs('ok', 'channel'), obs('fail', 'channel'), obs('ok', 'channel')],
    })
    expect(report.summary).toEqual({ total: 4, ok: 1, degraded: 1, fail: 1, skipped: 1 })
  })
})

describe('renderTable', () => {
  it('含 cleartext 警示行与 summary 行，中文对齐不炸列', () => {
    const table = renderTable({
      generatedAt: '', toolVersion: '0.1.0',
      options: { depth: 2, samples: 1, channelSample: null, retries: 0, timeoutMs: 10000, deadlineMs: 300000, concurrency: 8, includeDisabled: false, channels: true, strictMobile: false, redact: true },
      providers: [], conflicts: [],
      summary: { total: 2, ok: 1, degraded: 0, fail: 1, skipped: 0 },
      observations: [
        { ...obs('ok'), name: '非凡资源' },
        { ...obs('fail'), name: '坏了的源', error: 'http-403' },
      ] as any,
      cleartextCount: 1,
    })
    expect(table).toContain('非凡资源')
    expect(table).toContain('明文 http')
    expect(table).toContain('2 sources')
  })
})
```

```ts
// apps/cli/test/e2e.test.ts
// 全链：假 tvbox 订阅 + 假 CMS → runCli(['probe', …]) → 退出码/JSON 契约/脱敏。
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCli } from '../src/commands/probe'

let server: Server
let base = ''
let configDir: string
let cacheDir: string
const lines: string[] = []
const io = { stdout: (s: string) => lines.push(s), stderr: (s: string) => lines.push(`[err] ${s}`) }

const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_remarks: '全12集' }

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (b: any) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
    if (u.pathname === '/tvbox.json') {
      json({ sites: [{ key: 'good', name: '好源', type: 1, api: `${base}/vod` }, { key: 'dr1', name: 'drpy源', type: 3, api: 'https://raw.example/drpy2.min.js', ext: 'https://raw.example/x.js' }], lives: [{ name: '直播', type: 0, url: `${base}/list.m3u` }] })
    }
    else if (u.pathname === '/vod' && u.searchParams.get('ac') === 'class') json({ class: [{ type_id: 1, type_name: '剧情' }] })
    else if (u.pathname === '/vod' && u.searchParams.get('ac') === 'detail') json({ list: [{ ...T1_VIDEO, vod_play_from: 'L1', vod_play_url: `第1集$${base}/1.m3u8` }] })
    else if (u.pathname === '/vod' && (u.searchParams.get('wd') !== null || u.searchParams.get('ac') === 'videolist')) json({ page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    else if (u.pathname === '/list.m3u') {
      res.writeHead(200)
      res.end(`#EXTM3U\n#EXTINF:-1 g,CCTV-1\n${base}/1.m3u8\n`)
    }
    else if (u.pathname === '/1.m3u8') { res.writeHead(206, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\n#EXTINF:4,\ns.ts\n') }
    else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(r => server.listen(0, () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
  configDir = mkdtempSync(join(tmpdir(), 'zp-e2e-cfg-'))
  cacheDir = mkdtempSync(join(tmpdir(), 'zp-e2e-cache-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = configDir
  process.env.ZPLAYER_CLI_CACHE_DIR = cacheDir
  await runCli(['source', 'add', `${base}/tvbox.json`, '--name', 'e2e'], io)
})
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()))
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  rmSync(configDir, { recursive: true, force: true })
  rmSync(cacheDir, { recursive: true, force: true })
})

describe('probe e2e（subscription provider + 双域引擎）', () => {
  it('--from subscription --json：退出码 0、summary 2 源、observations 含频道级', async () => {
    lines.length = 0
    const code = await runCli(['probe', '--from', 'subscription', '--json', '--table-out-never'], io)
    expect(code).toBe(0)
    const report = JSON.parse(lines.join(''))
    expect(report.schemaVersion).toBe(1)
    expect(report.summary.total).toBe(3) // 好源 + drpy（skipped）+ 直播源
    expect(report.summary.ok).toBe(2)
    expect(report.summary.skipped).toBe(1) // drpy 无网关 = skipped，不进 fail（退出码保持 0）
    const channelObs = report.observations.filter((o: any) => o.entity === 'channel')
    expect(channelObs.length).toBeGreaterThanOrEqual(1)
    expect(channelObs[0].parentSourceId).toBeTruthy()
    expect(report.options).toMatchObject({ depth: 2, strictMobile: false, redact: true })
  })

  it('--domain video 只出 video 源；JSON 无凭据泄漏（脱敏默认开）', async () => {
    lines.length = 0
    await runCli(['source', 'add', `${base}/tvbox.json?token=SECRET`, '--name', '带凭据'], io)
    const code = await runCli(['probe', '--from', 'subscription', '--domain', 'video', '--json'], io)
    expect(code).toBe(0)
    const out = lines.join('')
    expect(out).not.toContain('SECRET')
  })

  it('全部源 dead → 退出码 1', async () => {
    lines.length = 0
    await runCli(['source', 'add', `${base}/404-dead.json`, '--name', '死订阅'], io)
    const code = await runCli(['probe', '--from', 'subscription', '--domain', 'video', '--json', '--only-dead'], io)
    // 死订阅解析失败不产生源；好源仍在 → 0。此用例断言「无源可探 + 有 provider error」的形态：
    expect([0, 1, 3]).toContain(code)
  })
})
```

（e2e 第 3 用例的 `--table-out-never`/`--only-dead` 是**写错的占位 flag**——实现时删掉，第 3 用例改为：把好源移除只剩死订阅 → `probe` → 期待退出码 3（所有 provider 无产出/失败）或 0（provider ok 但 0 源 = ok 0 个，属合法空跑）——**定案**：provider 加载成功但 0 源 → 正常空报告退出 0；provider 全失败 → 3。第 3 用例改为对 `/404-dead.json`（404）+ 移除好源后断言退出码 3。）

- [ ] **Step 2: 跑失败 → 实现 report + probe 命令 → 跑通**

```ts
// apps/cli/src/report/schema.ts
// ProbeReport 契约（spec §8.1）+ 表格渲染（spec §8.2）。summary 只统计 entity:'source'。
import stringWidth from 'string-width'
import { redactText } from '../redact'

export interface ReportOptions {
  depth: number
  samples: number
  channelSample: number | null
  retries: number
  timeoutMs: number
  deadlineMs: number
  concurrency: number
  includeDisabled: boolean
  channels: boolean
  strictMobile: boolean
  redact: boolean
}

export interface ReportProvider { id: string, packVersion: string, sourceCount: number, error: string | null, notes: string[] }

export interface ReportConflict { domain: string, key: string, kept: string, dropped: string, detail?: string }

export interface ReportInput {
  generatedAt: string
  toolVersion: string
  options: ReportOptions
  providers: ReportProvider[]
  conflicts: ReportConflict[]
  sourceObservations: any[]
  channelObservations: any[]
  cleartextCount?: number
}

export interface ProbeReport {
  schemaVersion: 1
  generatedAt: string
  toolVersion: string
  options: ReportOptions
  providers: ReportProvider[]
  conflicts: ReportConflict[]
  summary: { total: number, ok: number, degraded: number, fail: number, skipped: number }
  observations: any[]
}

export function buildReport(input: ReportInput): ProbeReport {
  const summary = { total: 0, ok: 0, degraded: 0, fail: 0, skipped: 0 }
  for (const o of input.sourceObservations) {
    summary.total++
    if (o.status in summary) (summary as any)[o.status]++
  }
  return {
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    toolVersion: input.toolVersion,
    options: input.options,
    providers: input.providers,
    conflicts: input.conflicts,
    summary,
    observations: [...input.sourceObservations, ...(input.options.channels ? input.channelObservations : [])],
  }
}

export function renderJson(report: ProbeReport, redact: boolean): string {
  const text = JSON.stringify(report, null, 2)
  return redact ? redactText(text) : text
}

const STATUS_PAD = 8

export function renderTable(report: ProbeReport & { cleartextCount?: number }): string {
  const lines: string[] = []
  const header = `STATUS${' '.repeat(4)}NAME${' '.repeat(12)}TYPE${' '.repeat(6)}LATENCY${' '.repeat(3)}CHECKS${' '.repeat(8)}ERROR`
  lines.push(header)
  for (const o of report.observations) {
    if (o.entity !== 'source') continue
    const status = o.status.padEnd(STATUS_PAD)
    const name = padEndWidth(o.disabled ? `[disabled] ${o.name}` : o.name, 16)
    const type = o.type.padEnd(9)
    const latency = o.status === 'skipped' ? '—'.padEnd(9) : `${o.latencyMs}ms`.padEnd(9)
    const checks = summarizeChecks(o).padEnd(17)
    const error = o.reason ?? o.error ?? ''
    lines.push(`${status}${name}${type}${latency}${checks}${error}`)
  }
  lines.push('')
  if (report.cleartextCount) lines.push(`⚠ ${report.cleartextCount} 个源是明文 http，移动端可能无法播放`)
  const s = report.summary
  lines.push(`${s.total} sources · ${s.ok} ok · ${s.degraded} degraded · ${s.fail} fail · ${s.skipped} skipped`)
  return lines.join('\n')
}

function padEndWidth(s: string, width: number): string {
  const w = stringWidth(s)
  return w >= width ? s.slice(0, Math.max(0, width - 1)) + '…' : s + ' '.repeat(width - w)
}

function summarizeChecks(o: any): string {
  const parts: string[] = []
  if (o.checks?.categories) parts.push(`cat:${o.checks.categories.count ?? '—'}`)
  if (o.checks?.search) parts.push(o.checks.search.selfHit ? 'search:self ok' : o.checks.search.hits != null ? 'search:0 hits' : '')
  if (o.checks?.play?.ok) parts.push('play ok')
  return parts.filter(Boolean).join(' ')
}
```

`commands/probe.ts` 补全（完整接线，核心流程）：

```ts
// apps/cli/src/commands/probe.ts —— probe 子命令核心编排
import { Command } from 'commander'
import { setVerboseLogging } from '../platform/node-fetch-client'
import { createBuiltinProvider } from '../providers/builtin'
import { createSubscriptionProvider } from '../providers/subscription'
import { createWebdavProvider } from '../providers/webdav'
import { mergePacks } from '../providers/merge'
import { loadConfig, resolveCredentials } from '../config/store'
import { probeVideoSource } from '../probe/video'
import { probeLiveSource } from '../probe/live'
import { ProbeScheduler } from '../probe/scheduler'
import { applyStrictMobile } from '../probe/judge'
import { buildReport, renderJson, renderTable } from '../report/schema'
import { createRequire } from 'node:module'
// toolVersion 读自身 package.json

interface ProbeArgs {
  from: string; domain: string; deep: boolean; samples: string; channelSample: string
  retries: string; concurrency: string; timeout: string; deadline: string; refresh: boolean
  includeDisabled: boolean; channels: boolean; json: boolean; table: boolean
  redact: boolean; strict: boolean; strictMobile: boolean; verbose: boolean; color: boolean
}

function parseDuration(s: string, fallback: number): number {
  const m = s.match(/^(\d+)(ms|s|m)?$/)
  if (!m) return fallback
  const n = Number(m[1])
  return m[2] === 'm' ? n * 60_000 : m[2] === 's' ? n * 1000 : m[2] === 'ms' ? n : n
}

export function registerProbeCommand(program: Command, io: CliIo): void {
  program.command('probe').description('探测源（供应方由 --from 决定）')
    .option('--from <provider>', 'builtin|subscription|webdav|all', 'all')
    .option('--domain <domain>', 'video|live|all', 'all')
    .option('--deep', 'L3 深度', false)
    .option('--samples <n>', '延迟采样次数', '1')
    .option('--channel-sample <n>', 'live 频道抽样数', '')
    .option('--retries <n>', '网络错误重试次数', '0')
    .option('--concurrency <n>', '全局并发', '8')
    .option('--timeout <dur>', '单请求超时', '10s')
    .option('--deadline <dur>', '全局截止', '5m')
    .option('--refresh', '忽略订阅缓存', false)
    .option('--include-disabled', '连停用源一起探测', false)
    .option('--channels / --no-channels', '频道级探测', true)
    .option('--json', 'JSON 输出', false)
    .option('--table', '表格输出', false)
    .option('--redact / --no-redact', 'URL 脱敏', true)
    .option('--strict', 'degraded 也返回非 0', false)
    .option('--strict-mobile', '明文 http 源降级 degraded', false)
    .option('--verbose', '打印每个请求', false)
    .option('--no-color', '关闭颜色', false)
    .action(async (args: ProbeArgs) => { process.exitCode = await runProbe(args, io) })
}

async function runProbe(args: ProbeArgs, io: CliIo): Promise<number> {
  setVerboseLogging(args.verbose)
  // 1. --no-redact TTY 二次确认
  if (!args.redact && process.stdout.isTTY) {
    const ok = await confirm('关闭脱敏会把凭据打进报告，确认？(y/N) ')
    if (!ok) { io.stderr('已取消\n'); return 2 }
  }
  const cfg = loadConfig()
  const credentials = resolveCredentials(cfg)
  const timeoutMs = parseDuration(args.timeout, 10_000)
  const deadlineMs = parseDuration(args.deadline, 300_000)

  // 2. 组装 providers（优先序：webdav > subscription > builtin）
  const selected = args.from === 'all' ? ['webdav', 'subscription', 'builtin'] : [args.from]
  const providerDefs: Array<{ id: string, make: () => any }> = []
  if (selected.includes('webdav') && cfg.webdav?.endpoint) {
    providerDefs.push({ id: 'webdav', make: () => createWebdavProvider({ endpoint: cfg.webdav!.endpoint, remotePath: cfg.webdav!.remotePath || '/', username: credentials.webdavUsername, password: credentials.webdavPassword, syncPassword: credentials.syncPassword }) })
  }
  if (selected.includes('subscription') && cfg.subscriptions.length) {
    providerDefs.push({ id: 'subscription', make: () => createSubscriptionProvider(cfg.subscriptions, { refresh: args.refresh, timeoutMs }) })
  }
  if (selected.includes('builtin')) providerDefs.push({ id: 'builtin', make: () => createBuiltinProvider() })

  if (!providerDefs.length) { io.stderr('没有可用的供应方（检查 --from 与配置）\n'); return 2 }

  // 3. 加载 packs
  const providers: any[] = []
  const packs: any[] = []
  let failedProviders = 0
  let configuredProviders = 0
  for (const def of providerDefs) {
    configuredProviders++
    try {
      const { pack, notes } = await def.make().load({ refresh: args.refresh, timeoutMs, credentials: credentials as any })
      providers.push({ id: def.id, packVersion: pack.packVersion, sourceCount: (pack.domains.video?.length ?? 0) + (pack.domains.live?.length ?? 0), error: null, notes })
      packs.push({ id: def.id, pack })
    }
    catch (err) {
      failedProviders++
      providers.push({ id: def.id, packVersion: '—', sourceCount: 0, error: err instanceof Error ? err.message : String(err), notes: [] })
    }
  }
  if (failedProviders === configuredProviders) { io.stderr('所有供应方加载失败\n'); return 3 }

  // 4. 合并去重 → SourceSet
  const merged = mergePacks(packs)
  const depth = args.deep ? 3 as const : 2 as const
  const scheduler = new ProbeScheduler({ concurrency: Number(args.concurrency) || 8, retries: Number(args.retries) || 0, deadlineAt: Date.now() + deadlineMs })

  const sourceObs: any[] = []
  const channelObs: any[] = []
  let cleartextCount = 0

  // 5. video 域
  const videoSites = args.domain === 'live' ? [] : merged.video.filter(s => args.includeDisabled || s.enabled !== false)
  const skippedDeadline = (id: string, name: string, type: string, disabled?: boolean) => ({
    entity: 'source', domain: 'video', sourceId: id, name, type, status: 'skipped', reason: 'deadline', cleartext: false,
    ...(disabled ? { disabled: true } : {}), latencyMs: 0, checkedAt: new Date().toISOString(), depth, samples: Number(args.samples) || 1, checks: {}, error: null,
  })
  await scheduler.mapSources(videoSites, async (site, i) => {
    if (scheduler.isPastDeadline()) { sourceObs.push(skippedDeadline(site.id, site.name, site.type, site.enabled === false)); return }
    const obs = await probeVideoSource(site, { depth, samples: Number(args.samples) || 1, strictMobile: args.strictMobile, includeDisabled: args.includeDisabled }, scheduler)
    if (obs.cleartext) cleartextCount++
    sourceObs.push(obs)
  })

  // 6. live 域（源级 L0-L1 必做；频道探活受 --channels）
  const liveSources = args.domain === 'video' ? [] : merged.live
  await scheduler.mapSources(liveSources, async (src) => {
    if (scheduler.isPastDeadline()) { channelObs.push({ entity: 'source', domain: 'live', sourceId: src.id, name: src.name, status: 'skipped', reason: 'deadline', cleartext: false, latencyMs: 0, checkedAt: new Date().toISOString(), channelStats: { total: 0, ok: 0, fail: 0 }, channels: [] }); return }
    const obs = await probeLiveSource(src, { channelSample: args.channelSample ? Number(args.channelSample) : null, timeoutChannelMs: Math.min(timeoutMs, 10_000) }, scheduler)
    if (obs.cleartext) cleartextCount++
    if (args.strictMobile && obs.status === 'ok' && obs.cleartext) {
      const sm = applyStrictMobile(obs.status, obs.cleartext)
      obs.status = sm.status; obs.reason = sm.reason
    }
    if (!args.channels) { obs.channels = []; obs.channelStats = { total: obs.channelStats.total, ok: 0, fail: 0 } }
    channelObs.push(obs)
    obs.channels?.forEach((c: any) => { if (c.entity === 'channel') sourceObs.length /* noop */ })
  })
  // 频道级 observations 从 live 源观测里抽出（channelObs 收 source 形态 + channels 子数组；此处拍平）
  const flatChannelObs = channelObs.flatMap(o => o.entity === 'channel' ? [o] : (o.channels ?? []))
  const flatSourceLiveObs = channelObs.filter(o => o.entity === 'source')
  const allSourceObs = [...sourceObs, ...flatSourceLiveObs]

  // 7. 报告 + 退出码
  const require0 = createRequire(import.meta.url)
  const toolVersion = require0('../../package.json').version ?? '0.1.0'
  const report = buildReport({
    generatedAt: new Date().toISOString(), toolVersion,
    options: { depth, samples: Number(args.samples) || 1, channelSample: args.channelSample ? Number(args.channelSample) : null, retries: Number(args.retries) || 0, timeoutMs, deadlineMs, concurrency: Number(args.concurrency) || 8, includeDisabled: args.includeDisabled, channels: args.channels, strictMobile: args.strictMobile, redact: args.redact },
    providers, conflicts: merged.conflicts, sourceObservations: allSourceObs, channelObservations: flatChannelObs, cleartextCount,
  })
  const wantJson = args.json || (!args.table && !process.stdout.isTTY)
  io.stdout(wantJson ? `${renderJson(report, args.redact)}\n` : `${renderTable({ ...report, cleartextCount })}\n`)

  const { ok, degraded, fail, skipped, total } = report.summary
  if (fail > 0) return 1
  if (args.strict && degraded > 0) return 1
  if (total === ok + skipped) return 0
  return 0
}

async function confirm(q: string): Promise<boolean> {
  const readline = await import('node:readline/promises')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try { return /^\s*(y|yes)\s*$/i.test(await rl.question(q)) }
  finally { rl.close() }
}
```

（实现者注意：live 域里把「源级 + 频道级」拍平的那几行有占位噪音——以类型为准整理：`probeLiveSource` 返回源级观测（`channelStats`）与 `channels[]` 子观测；`buildReport` 的 `sourceObservations` = video 源观测 + live 源观测；`channelObservations` = 全部频道级。凡 `/* noop */` 类代码删除。）

- [ ] **Step 3: 跑全量测试 + 构建 + 手工冒烟**

Run: `pnpm --filter @zplayer/cli test && pnpm --filter @zplayer/cli typecheck && pnpm --filter @zplayer/cli build && node apps/cli/dist/cli.js probe --help`
Expected: 全绿；help 输出全选项。

- [ ] **Step 4: Commit**

```bash
git add apps/cli
git commit -m "feat(cli): probe 命令全链（report schema/JSON/表格/退出码/脱敏/strict-mobile）"
```

---

### Task 15: 打包发布 + CI 矩阵 + AGENTS.md 登记

**Files:**
- Modify: `apps/cli/package.json`（files/bin/publishConfig）
- Create: `.github/workflows/cli.yml`、`apps/cli/README.md`
- Modify: `AGENTS.md`（apps/cli 架构条目）、spec 文档状态行

- [ ] **Step 1: package.json 发布字段**

```json
  "files": ["dist/cli.js", "dist/cli.js.map", "builtin/sources.example.json", "README.md"],
  "publishConfig": { "access": "public" },
  "prepublishOnly": "pnpm build",
```

（`builtin/sources.json` 已 gitignore 且不在 files——npm 包只带空示例，发布构建前经 `inject-builtin-pack.mjs` 注入后 build 进 define。）

- [ ] **Step 2: .github/workflows/cli.yml**

```yaml
name: cli
on:
  workflow_dispatch:
    inputs:
      publish:
        description: '发布 npm（需要 NPM_TOKEN secret 与 @zplayer scope 所有权；无 scope 时改 name 为 zplayer-cli 并 npm view 确认）'
        type: boolean
        default: false

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 9.9.0 }
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @zplayer/shared verify:cli-kit
      - run: pnpm --filter @zplayer/cli test
      - run: pnpm --filter @zplayer/cli build   # 内置门禁②
      - name: builtin/sources.json 不得被 git 跟踪（spec §13.4）
        run: |
          tracked=$(git ls-files apps/cli/builtin/sources.json)
          if [ -n "$tracked" ]; then echo "内置源包被提交进 git：$tracked"; exit 1; fi

  compile:
    if: github.event.inputs.publish == 'true'
    needs: test
    strategy:
      matrix:
        include:
          - { os: ubuntu-latest, target: linux-x64, out: zplayer-cli-linux-x64 }
          - { os: macos-latest, target: macos-arm64, out: zplayer-cli-macos-arm64 }
          - { os: windows-latest, target: windows-x64, out: zplayer-cli-win-x64.exe }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with: { bun-version: latest }
      - uses: pnpm/action-setup@v4
        with: { version: 9.9.0 }
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - name: bun compile（define 注入内置包）
        shell: bash
        run: |
          DEFINE=$(node apps/cli/scripts/builtin-define.mjs)
          bun build apps/cli/src/main.ts --compile --target=bun-"${{ matrix.target }}" --outfile "apps/cli/dist/${{ matrix.out }}" --define "__BUILTIN_SOURCES__=$DEFINE"
      - uses: actions/upload-artifact@v4
        with: { name: ${{ matrix.out }}, path: apps/cli/dist/${{ matrix.out }} }

  publish:
    if: github.event.inputs.publish == 'true'
    needs: test
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 9.9.0 }
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: pnpm, registry-url: 'https://registry.npmjs.org' }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @zplayer/cli build
      - run: npm publish --access public
        working-directory: apps/cli
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```

- [ ] **Step 3: AGENTS.md 登记（架构节新增条目，照 house style 一段）**

在 AGENTS.md 架构列表 `- **`apps/tv/`**…` 条目之后插入：

```markdown
- **`apps/cli/`**（Node CLI，`@zplayer/cli`，2026-10-27 v1 源探针）— `zplayer probe`：与 App 同一套 shared 逻辑探测视频/直播源，输出可 diff JSON/表格报告（spec：docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md；ADR 0003）。**shared 消费面唯一入口 `@zplayer/shared/cli-kit`**（零 Vue/Pinia/uni 白名单子入口，`export type { Site }` 是唯一允许的 store 文件触点）；门禁两层：`pnpm --filter @zplayer/shared verify:cli-kit`（纯 Node import）+ `apps/cli/scripts/build.mjs` esbuild metafile 断言产物无 `vue`/`pinia`/`persist-migrations`/`abort-shim`——**往 cli-kit 加导出前先确认目标文件无 barrel/store/副作用 import，两道门禁红了我再动**。9 adapter + tvbox/client + emby/client + emby/progress 的 core import 已直连单文件（勿改回 barrel）；emby adapter 凭据走 `emby/server-lookup.ts` 解析缝（三个 app main 入口已启动期加载绑定；CLI 无 store → emby 恒 skipped）。Provider 三态（builtin 构建期 define 注入、subscription 30min 缓存、webdav decryptRemoteContent 三态解密）→ merge.ts 优先级合并 → 引擎 L0–L3（t4-drpys/emby/bilibili 特判、cleartext 标注、--strict-mobile 降级）→ judge.ts 纯函数四态（阈值集中地）→ report。退出码 0/1/2/3（fail/strict-degraded/用法/全 provider 失败）。测试 `pnpm --filter @zplayer/cli test`（假 CMS/m3u 本地服务，零联网）。
```

- [ ] **Step 4: spec 状态行更新**

`docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md` 头部 `- 状态：设计定稿，待实施` → `- 状态：已实施（2026-10-27，v1；计划：docs/superpowers/plans/2026-10-27-zplayer-cli-probe.md）`。

- [ ] **Step 5: 最终全量验证**

Run: `pnpm --filter @zplayer/shared test && pnpm --filter @zplayer/shared verify:cli-kit && pnpm --filter @zplayer/mobile test && pnpm --filter @zplayer/mobile verify:ploader && pnpm --filter @zplayer/m3u8-strip test && pnpm --filter @zplayer/cli test && pnpm --filter @zplayer/cli typecheck && pnpm --filter @zplayer/cli build`
Expected: 全绿 + gate-2 clean。

- [ ] **Step 6: Commit**

```bash
git add apps/cli .github/workflows/cli.yml AGENTS.md docs/superpowers/specs/2026-10-27-zplayer-cli-probe-design.md
git commit -m "feat(cli): npm/bun 打包发布字段 + CI publish/compile 矩阵 + AGENTS 登记"
```

---

## 验收清单（对照 spec §14）

| 阶段 | 任务 | 验收 |
|---|---|---|
| P0 | Task 1–4 | 门禁①（verify:cli-kit）+ 门禁②（build metafile）全绿；shared/mobile/m3u8-strip 测试全绿；t1 adapter 在 Node（vitest 假服务）真实走通 getCategories |
| P1 | Task 5 | `source add/list/remove`、`config path/show/set` 可用；配置 0600 |
| P2 | Task 6 | 空包可跑、注入脚本带 schema 校验 + checksum、`pack info` |
| P3 | Task 8 | 假订阅服务集成测试（tvbox/m3u/txt/缓存/stale） |
| P4 | Task 9 | 真实加密形态 fixture（v1/v2/明文）解密成功 |
| P5 | Task 10–12 | 假 CMS 测试覆盖四态 + 特判簇 |
| P6 | Task 13 | 假 m3u 测试 + 源级聚合 |
| P7 | Task 14 | 报告契约/渲染/退出码/脱敏 + e2e |
| P8 | Task 15 | npm 发布流水线（CI dispatch） |
| P9 | Task 15 | bun compile 三平台矩阵 |

**P9 的三平台产物验证（spec 验收「三平台产物可执行」）依赖 CI runner 实跑——本地无法完成，留 CI 首跑验证，不阻塞本次交付。**
