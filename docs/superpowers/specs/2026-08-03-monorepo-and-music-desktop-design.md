# Monorepo 架构改造 + 音乐模块补齐 desktop

**日期**：2026-08-03
**状态**：spec（已审核修订 → 待用户 review → 出实施 plan）
**参考项目**：`/Users/songyu/wlsk/singer-memorial`（`@zplayer/shared` + `apps/desktop` + `apps/mobile` + `apps/backend` 的 Turborepo monorepo）

> **审核修订记录**（2026-08-03）：对照 mobile `src/api/http.ts` / `vite.config.ts` / `adapters/music/*` 真实代码，修正 3 处假设错误（HttpClient 是 class 不是 interface、proxyUrl 依赖 process.env.UNI_PLATFORM、vite.config.ts 构建时依赖）+ 4 处设计不严谨（auto-import 扫描、wbi-sign 归属、dev 模式、三处一致性验收）。详见各节"审核修订"标注。

---

## 1. 背景

当前仓库是**两个独立项目物理并存**：

- 根目录是 uni-app (Vue 3 + Vite) mobile 项目
- `apps/desktop/` 是 Electron (Vue 3 + Vite + Naive UI) desktop 项目，且 `apps/desktop/src/data/` 自述"从主项目复制的业务逻辑"——视频 adapter / stores / composables / utils 全是 mobile 的**手工副本**

`apps/desktop/README.md` 第 3 行写着 "This project uses Turborepo and pnpm workspaces"，但**根目录实际没有 `pnpm-workspace.yaml`，也没有 `turbo.json`**——这是愿望而非现实。

复制代价已经显现：CLAUDE.md 反复强调的"三处一致性"（`m3u8-ad-strip/index.ts` + `ploader-string.ts` + `vite.config.ts`）就是 mobile 改了算法 desktop 不会自动同步的典型痛点。`apps/desktop/src/data/utils/m3u8-ad-strip/` 是第二个需要手动同步的点。

Desktop 相对 mobile 还缺 4 大模块：**音乐 / 小说 / IPTV 直播 / 视频缓存**。继续按"复制"方式补齐只会放大同步负担。

## 2. 目标 + 范围

### 2.1 目标

1. 把 zplayer 改造为 **Turborepo + pnpm workspace monorepo**，mobile 与 desktop 共享 `@zplayer/shared` 包，终结手工复制。
2. 架构落地后，把 mobile 的**音乐模块**补齐到 desktop。

### 2.2 在范围内

- monorepo 骨架搭建（workspace + turbo + 共享 tsconfig）
- mobile 迁移到 `apps/mobile/`
- 创建 `packages/shared`（一期填充 **core + video + music**）+ `packages/m3u8-strip`（纯算法独立包）
- desktop 删除 `data/` 目录，改为 `import from '@zplayer/shared'`
- desktop 新建 7 个音乐 view + FooterPlayer 扩展

### 2.3 不在范围内（留后续 spec）

- 小说 / IPTV 直播 / 视频缓存补齐 desktop（但 shared 包架构为它们预留扩展位）
- desktop Electron 桌面级能力（系统托盘 / 全局快捷键 / 自动更新等）

## 3. Desktop 现状盘点（迁移基准）

### 3.1 业务模块缺口（相对 mobile）

| 模块 | Mobile | Desktop | 一期处理 |
|---|---|---|---|
| 视频（Home/Detail/Player/Search/Sources/Favorites/Settings） | ✅ | ✅ 全套 | 进 shared 包 |
| **音乐**（7 adapter + 主页/搜索/播放器/歌单/歌手/榜单/收藏/我的） | ✅ | ❌ | **一期补齐** |
| 小说 | ✅ | ❌ | 后续 spec |
| IPTV 直播 | ✅ | ❌ | 后续 spec |
| 视频缓存/下载 | ✅ | ❌ | 后续 spec |
| 站点健康检查 | ✅ | ❌ | 后续 spec |
| 源编辑 | ✅ source-edit | ✅ 已合进 Sources.vue | — |

### 3.2 Electron 桌面级能力现状（`apps/desktop/electron/main.js`）

已有：自定义 TitleBar（`frame: false`）、CORS 绕过 + Referer/UA 注入、窗口最小化/最大化/关闭 IPC。

不在一期范围：系统托盘 + 最小化到托盘、全局快捷键、右键菜单、`powerSaveBlocker`（防息屏）、自动更新、自定义协议深链（`zplayer://`）、本地文件拖拽。

### 3.3 Desktop 现有 uni 适配策略

Desktop 当前是**"函数级 shim"**：每个 `uni.*` 调用点被手动改成 `import { showToast } from '@/uni-shim/ui'`，`http.ts` 整层用 `fetch` 重写（签名对齐 mobile）。每复制一个文件都要这样改——这是复制代价的根源，也是 monorepo 要消除的。

## 4. 仓库结构（参考 singer-memorial）

```
zplayer/
├── pnpm-workspace.yaml          # packages: [apps/*, packages/*]
├── turbo.json                   # build/dev/test/lint/typecheck + build:win/build:mac
├── package.json                 # 只放 turbo devDep；scripts 全用 turbo run --filter
├── tsconfig.base.json           # 共享 TS 配置（strict/target/moduleResolution）
├── apps/
│   ├── mobile/                  # ← 根目录 src/ + 配置文件全挪进来（uni-app）
│   │   ├── src/
│   │   ├── manifest.config.ts  pages.config.ts  vite.config.ts  uno.config.ts
│   │   ├── tsconfig.json        # 继承 tsconfig.base.json
│   │   └── package.json         # name: "@zplayer/mobile"，依赖 "@zplayer/shared": "workspace:*"
│   └── desktop/                 # ← 现在的 apps/desktop/（结构基本不动，删 data/）
│       └── package.json         # name: "zplayer"（保持，跟参考项目一致）
└── packages/
    ├── shared/                  # @zplayer/shared
    │   ├── src/
    │   │   ├── core/            # platform 接口 + types + http 注入点 + wbi-sign（video/music bilibili 共用）
    │   │   ├── video/           # 视频 adapter + store + composable（m3u8 算法用 @zplayer/m3u8-strip 包）
    │   │   └── music/           # 音乐 adapter + store + composable（一期补齐）
    │   ├── tsconfig.json        # 继承 base，declaration: true，outDir: dist
    │   └── package.json         # build: tsc，多入口 exports
    └── m3u8-strip/              # @zplayer/m3u8-strip（纯算法零依赖）
        ├── src/                 # stripM3u8Ads / defaultRewriteUri / AD_PATTERNS（从 mobile src/utils/m3u8-ad-strip/index.ts 搬入）
        └── package.json         # 供 vite.config.ts 构建时 + shared/video 共用，dev 免 build（见 §7.4）
```

**YAGNI**：`shared/src/novel|iptv|cache/` 等后续 spec 补齐时再建，一期不预创建空目录。

### 4.1 `pnpm-workspace.yaml`

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

### 4.2 根 `package.json`（只放 turbo，scripts 全部 `turbo run --filter`）

```json
{
  "name": "zplayer-monorepo",
  "private": true,
  "scripts": {
    "build": "turbo run build",
    "dev": "turbo run dev --filter=@zplayer/mobile",
    "dev:h5": "turbo run dev --filter=@zplayer/mobile",
    "dev:app": "turbo run dev:app --filter=@zplayer/mobile",
    "dev:desktop": "turbo run dev --filter=zplayer",
    "build:shared": "turbo run build --filter=@zplayer/shared",
    "build:h5": "turbo run build:h5 --filter=@zplayer/mobile",
    "build:app": "turbo run build:app --filter=@zplayer/mobile",
    "build:win": "turbo run build:win --filter=zplayer",
    "build:mac": "turbo run build:mac --filter=zplayer",
    "lint": "turbo run lint",
    "test": "turbo run test",
    "typecheck": "turbo run typecheck"
  },
  "engines": { "node": ">=20" },
  "devDependencies": {
    "turbo": "^2.4.4"
  },
  "packageManager": "pnpm@9.9.0"
}
```

### 4.3 `turbo.json`

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**", "dist-electron/**"] },
    "build:h5": { "outputs": ["dist/**"] },
    "build:app": { "outputs": ["unpackage/**"] },
    "build:win": { "outputs": ["release/**"] },
    "build:mac": { "outputs": ["release/**"] },
    "dev": { "cache": false, "persistent": true },
    "dev:app": { "cache": false, "persistent": true },
    "lint": {},
    "test": { "dependsOn": ["^build"], "outputs": ["coverage/**"] },
    "typecheck": { "dependsOn": ["^build"] }
  }
}
```

> **审核修订 R2**：`build:h5` / `build:app` / `build:win` / `build:mac` **去掉 `^build`**——shared/m3u8-strip 的 `main` 指 `src/`（§7.4 JIT），mobile/desktop 的 vite/uni build 直接消费 TS 源码，不需预 build 产 dist（产了也没人消费，dead code）。保留 `typecheck` / `test` 的 `^build` 因 vue-tsc / vitest 对 workspace TS 源码包的支持待验证（plan 阶段确认后可进一步简化）。`build`（shared 自身）保留 `^build` 因 shared 依赖 m3u8-strip。

### 4.4 `packages/shared/package.json`（多入口 exports）

```json
{
  "name": "@zplayer/shared",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": { "build": "tsc" },
  "exports": {
    ".": { "import": { "types": "./src/index.ts", "default": "./src/index.ts" }, "types": "./src/index.ts" },
    "./core": { "import": { "types": "./src/core/index.ts", "default": "./src/core/index.ts" }, "types": "./src/core/index.ts" },
    "./video": { "import": { "types": "./src/video/index.ts", "default": "./src/video/index.ts" }, "types": "./src/video/index.ts" },
    "./music": { "import": { "types": "./src/music/index.ts", "default": "./src/music/index.ts" }, "types": "./src/music/index.ts" }
  },
  "dependencies": { "@zplayer/m3u8-strip": "workspace:*", "pinia": "^2.3.1", "md5": "^2.3.0", "crypto-js": "^4.2.0" },
  "peerDependencies": { "vue": "^3.5.0" },
  "devDependencies": { "typescript": "^5.9.2", "vue": "^3.5.0", "@types/md5": "^2.3.6", "@types/crypto-js": "^4.2.2" }
}
```

> **审核修订 R2**：`main`/`exports` 指向 `src/*.ts` 而非 `dist/`，dev 免 build（详见 §7.4）。`md5` 供 `wbi-sign`（进 `shared/core`，video/music bilibili 共用）；`crypto-js` 供 netease 加密（`encryptLinux/WeApi/EApi`，随 netease adapter 进 `shared/music`）。`@zplayer/m3u8-strip` 作为 workspace 依赖。**`index.ts` 入口（`.` exports）只 re-export `core`**，video/music 用子路径 import（`@zplayer/shared/video`）避免全量引入、利于 tree-shaking。

### 4.5 `packages/m3u8-strip/package.json`（纯算法零依赖，独立包）

```json
{
  "name": "@zplayer/m3u8-strip",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": { "build": "tsc" },
  "exports": {
    ".": { "import": { "types": "./src/index.ts", "default": "./src/index.ts" }, "types": "./src/index.ts" }
  },
  "devDependencies": { "typescript": "^5.9.2" }
}
```

> **审核新增**：抽独立包是为了解决 mobile `vite.config.ts` **构建时**（Node 上下文）import m3u8 算法的依赖时序问题（§7.4）。`main` 指向 `src/index.ts`，vite + Node esbuild 直接消费 TS 源码，dev 免预 build。

### 4.6 `apps/mobile/package.json`（保持 `uni` CLI，**审核 R2 新增**）

mobile 用 **`uni` CLI（`@dcloudio/uni-cli`）驱动构建，不是直接 `vite`**——审核 mobile 根 `package.json` scripts 确认（`"dev": "uni"` / `"build:h5": "uni build"` / `"build:app": "uni build -p app"`）。turbo 只编排（调 mobile 的 scripts），不替换命令；`vite.config.ts` 由 uni CLI 内部加载。

```json
{
  "name": "@zplayer/mobile",
  "private": true,
  "engines": { "node": ">=20" },
  "packageManager": "pnpm@9.9.0",
  "scripts": {
    "dev": "uni",
    "dev:app": "uni -p app",
    "build:h5": "uni build",
    "build:app": "uni build -p app",
    "type-check": "vue-tsc --noEmit",
    "lint": "eslint .",
    "test": "vitest",
    "verify:ploader": "node scripts/verify-ploader-parity.mjs"
  }
}
```

> `dependencies` / `devDependencies` 从现状根 `package.json` **原样搬入**（含 `@dcloudio/*` 全家桶、`vue ^3.5.11`、`pinia`、`md5`、`crypto-js`、`alova`、`vue-tsc`、`vitest` 等），再补 `"@zplayer/shared": "workspace:*"` + `"@zplayer/m3u8-strip": "workspace:*"`。

## 5. Shared 包边界

### 5.1 进 shared 包 / m3u8-strip 包

**`@zplayer/shared`**：

- `adapters/`（video/music 的全部 adapter + factory）
- `stores/`（site/history/favorite/player/setting/music 系列）
- `composables/`（useFilm/useSource/useMusic 系列）
- `utils/wbi-sign`（**放 `shared/core`**，审核确认 video bilibili + music bilibili 共用，grep 验证 `src/adapters/bilibili.ts` + `src/adapters/music/bilibili.ts` 都 import）
- `types/`（共享类型）

**`@zplayer/m3u8-strip`**（独立纯算法包）：

- `m3u8-ad-strip/index.ts` 的算法（`stripM3u8Ads` / `defaultRewriteUri` / `AD_PATTERNS`）—— 纯函数零依赖，供 vite.config.ts 构建时 + shared/video 复用

### 5.2 留各端

- `pages/` `views/` `components/`（UI 层两端完全不同）
- `layouts/`（mobile tabbar/default，desktop 自定义）
- `router/`（mobile 用 uni-pages，desktop 用 vue-router）
- `App.vue` / `main.ts`（入口）
- `uni_modules/` / `electron/`（端独有）
- **`api/http.ts` 传输层实现**（mobile `uni.request` / desktop `fetch`）—— 只接口进 shared/core
- **`proxyUrl` / `proxyResourceUrl` 实现**（mobile 依赖 `process.env.UNI_PLATFORM`，shared 包 tsc 编译无此变量，必须留各端本地）—— 只接口进 shared/core（审核修订，详见 §6）
- **`m3u8-ad-strip/ploader-string.ts`**（APP pLoader IIFE 副本）—— 留 `apps/mobile/src/`，只 mobile APP 端用；它是"手抄算法成字符串"的副本（renderjs webview 看不到父模块），由 `scripts/verify-ploader-parity.mjs` 防漂移（**协议限制，monorepo 无法消除**，见风险 #6）

## 6. Platform 策略（方案 C，对照 mobile `src/api/http.ts` 真实形态设计）

> **关键事实**（审核 mobile `src/api/http.ts` 确认，非凭设计直觉）：
> 1. `HttpClient` 是**具体 class**（`get` / `post` / `request` 三个方法），不是 interface
> 2. `proxyUrl` / `proxyResourceUrl` 是**独立顶层函数**（line 24 / 36），不是 `HttpClient` 的方法
> 3. mobile `proxyUrl` 依赖 `process.env.UNI_PLATFORM === 'h5'`（line 18，uni-app 编译时注入）—— shared 包用 tsc 编译**没有此变量**，原样进 shared 会恒为 false → mobile H5 不走 `/__proxy/` → **撞 CORS 全挂**

结论：**shared/core 只定义接口 + 注入机制，实现全部留各端本地**。

Shared 包代码会遇到 4 类 platform 差异：

| API 类别 | 处理方式 | 理由 |
|---|---|---|
| **`http`（HttpClient transport）** | **接口 + 注入** | `HttpClient` 是 class 需实例化；两端实现已对齐 `get/post/request` 签名 |
| **`proxyUrl` / `proxyResourceUrl`** | **接口 + 注入**（独立于 HttpClient） | mobile 依赖 `process.env.UNI_PLATFORM`，必须留本地；现状是独立函数不是 HttpClient 方法 |
| **`uni.showToast` / `showModal` / `navigateTo` / `getStorageSync`** | **全局 `window.uni` shim** | 简单函数调用；mobile 的 `uni` 由 uni-app 注入，desktop 组装 `window.uni` |
| **`uni.createSelectorQuery` / `hideTabBar` / `setTabBarItem`** | 不进 shared | 端独有，desktop 不用 |

### 6.1 `shared/core/types.ts`（接口定义，对照现状）

```ts
// packages/shared/src/core/types.ts
export interface HttpRequestOptions {
  url: string
  method?: 'GET' | 'POST'
  params?: Record<string, any>
  data?: any
  headers?: Record<string, string>
  timeout?: number
}
export interface HttpResponse<T = any> { data: T; statusCode: number }

// 对照 mobile src/api/http.ts:49 的 HttpClient class —— 只抽接口，实现留各端
export interface HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>>
}

// proxyUrl / proxyResourceUrl 是独立函数（现状如此），单独抽接口
export interface PlatformHttp {
  client: HttpClient
  proxyUrl(url: string): string
  proxyResourceUrl(url: string): string
}
```

### 6.2 `shared/core/http.ts`（注入点 + 兼容旧 API）

```ts
// packages/shared/src/core/http.ts
import type { HttpClient, HttpRequestOptions, HttpResponse, PlatformHttp } from './types'

let _impl: PlatformHttp | null = null

export function setPlatformHttp(impl: PlatformHttp) { _impl = impl }

function impl(): PlatformHttp {
  if (!_impl) throw new Error('PlatformHttp 未注入，请在 main.ts 启动时调 setPlatformHttp()')
  return _impl
}

// 兼容旧签名，adapter 不用改业务逻辑
export function useHttpClient(): HttpClient { return impl().client }
export const http = <T>(o: HttpRequestOptions): Promise<HttpResponse<T>> => impl().client.request<T>(o)
export const proxyUrl = (u: string): string => impl().proxyUrl(u)
export const proxyResourceUrl = (u: string): string => impl().proxyResourceUrl(u)
```

### 6.3 各端实现（**留本地**，对照现状改造）

```ts
// apps/mobile/src/api/http.ts —— 保留 process.env.UNI_PLATFORM（关键！）
const isH5 = process.env.UNI_PLATFORM === 'h5'
export function proxyUrl(url: string): string {
  return isH5 && url.startsWith('http') ? `/__proxy/${encodeURIComponent(url)}` : url
}
export function proxyResourceUrl(url: string): string {
  return url ? proxyUrl(url) : ''
}
// 现有 HttpClient class 改名 UniHttpClient，实现 shared/core 的 HttpClient 接口，body 不变
export class UniHttpClient implements HttpClient { /* get/post/request 走 uni.request */ }
```

```ts
// apps/desktop/src/api/http.ts —— 保留 fetch
export class FetchHttpClient implements HttpClient { /* 现有 fetch 实现，签名对齐 */ }
```

```ts
// apps/mobile/src/main.ts（启动注入）
import { setPlatformHttp } from '@zplayer/shared/core'
import { UniHttpClient, proxyUrl, proxyResourceUrl } from './api/http'
setPlatformHttp({ client: new UniHttpClient(), proxyUrl, proxyResourceUrl })
```

```ts
// apps/desktop/src/main.js（启动注入）
import { setPlatformHttp } from '@zplayer/shared/core'
import { FetchHttpClient } from './api/http'
import { createUniGlobal } from './uni-global'
setPlatformHttp({ client: new FetchHttpClient(), proxyUrl: (u) => u, proxyResourceUrl: (u) => u || '' })
window.uni = createUniGlobal()
```

> **审核修订**：mobile 的 `HttpClient` class 改名 `UniHttpClient`（实现 `shared/core` 的 `HttpClient` 接口），`proxyUrl`/`proxyResourceUrl` 保持顶层函数不变。shared 包的 adapter `import { http, proxyUrl, proxyResourceUrl } from '@zplayer/shared/core'`，运行时委托到注入的实现。

### 6.4 Desktop `createUniGlobal()`（包装现有 uni-shim）

```ts
// apps/desktop/src/uni-global.ts
import * as ui from './uni-shim/ui'
import * as nav from './uni-shim/nav'
import * as storage from './uni-shim/storage'

export function createUniGlobal() {
  return {
    showToast: ui.showToast,
    showModal: ui.showModal,
    showActionSheet: ui.showActionSheet,
    navigateTo: nav.navigateTo,
    navigateBack: nav.navigateBack,
    switchTab: nav.switchTab,
    reLaunch: nav.reLaunch,
    getStorageSync: storage.getStorageSync,
    setStorageSync: storage.setStorageSync,
    removeStorageSync: storage.removeStorageSync,
  }
}

declare global {
  interface Window { uni: ReturnType<typeof createUniGlobal> }
}
```

### 6.5 关键效果（修正版）

- mobile adapter/store/composable 进 shared 包时，把 `from '@/api/http'` 改成 `from '@zplayer/shared/core'`（**这是主要改动**——`uni.showToast(...)` 等其余 `uni.*` 调用原样保留）
- **不再承诺"mobile 代码零改动"**（原 spec 此承诺错误，因 http import 路径必须改）；但改动是机械的 grep 替换，不涉及业务逻辑
- desktop 删掉 `data/` 目录改为 `import from '@zplayer/shared'`，main.js 多 `setPlatformHttp()` + `window.uni = createUniGlobal()` 两行
- **类型注解迁移**（审核 R2）：`HttpClient` 改名 `UniHttpClient`（实现类）后，`base.ts` 的 `protected http: HttpClient` 类型注解要改成 `import type { HttpClient } from '@zplayer/shared/core'`（接口）；`auto-imports.d.ts` 会随 mobile vite 启动重新生成（扫到 `UniHttpClient`），无需手动维护

## 7. Mobile 迁移到 `apps/mobile/`

### 7.1 移动清单（`git mv` 保留历史）

| 移到 `apps/mobile/` | 留根目录 |
|---|---|
| `src/` `manifest.config.ts` `pages.config.ts` `vite.config.ts` `uno.config.ts` `tsconfig.json` `index.html` `package.json`（改名 `@zplayer/mobile`，加 `@zplayer/shared: workspace:*`）`.npmrc` `.nvmrc` `vitest.config.ts` | `apps/` `packages/` `pnpm-workspace.yaml` `turbo.json` 根 `package.json` `tsconfig.base.json` `CLAUDE.md` `CONTEXT.md` `docs/` `scripts/` `check.cjs` |
| `unpackage/`（**区分**：`unpackage/res/icons/` 是源资源 → `git mv` 跟踪；`unpackage/dist/` 是构建产物 → gitignore 后重建。`manifest.config.ts` 引用 `unpackage/res/icons/*` 作应用图标，注释明说路径相对项目根，必须跟着移） | `android-sdk/`（太大，建议独立 .gitignore 或移出仓库） |

> **commit 策略（审核 R2 新增）**：迁移分两步 commit——① 纯 `git mv`（不改文件内容），让 git 识别 rename 保留历史；② 改 import 路径等后续修改。避免"移动 + 改内容"混在一个 commit 导致 git 不识别 rename（变 delete + add，历史断裂）。

### 7.2 HBuilderX 兼容性

HBuilderX 靠目录里的 `manifest.json` 识别项目。迁移后**关闭旧项目，重新"打开目录"指向 `apps/mobile/`**。`pages.json` / `manifest.json` 生成路径不变（都相对 `apps/mobile/`），真机调试和云打包不受影响。

**Fallback**：如果重度依赖"打开仓库根就能识别 mobile"的工作流，mobile 保留在根 + `pnpm-workspace.yaml` 额外加根包配置（非标准但可用）。一期默认采用标准结构（mobile 移到 `apps/mobile/`）。

### 7.3 `apps/mobile/vite.config.ts` 调整

- `@/` 别名仍指向 `src/`（移动后相对 `apps/mobile/src/`，无需改）
- `unplugin-auto-import` 扫描目录（**现状 `dirs: ['src/composables', 'src/stores', 'src/utils', 'src/api']`**，vite.config.ts:195）**全部保留**——这 4 个目录都是"部分进 shared、部分留 mobile"，扫描会自动只扫留 mobile 的文件。**进 shared 的代码在 mobile 用时必须显式 `import from '@zplayer/shared'`**，不能依赖 auto-import（详见风险 #4）
- `@uni-helper/vite-plugin-uni-pages` 扫描 `src/pages/` 不变（`pages.config.ts` 的 `tabBar.list` 用相对 `pages/` 的路径，移动后无需改）
- `corsProxyPlugin` / `rewriteM3U8Text` 的 `import { stripM3u8Ads } from './src/utils/m3u8-ad-strip'`（vite.config.ts:12）→ `from '@zplayer/m3u8-strip'`（见 §7.4 构建时依赖）
- 新增：Vite optimizeDeps include `@zplayer/shared` + `@zplayer/m3u8-strip`
- `auto-imports.d.ts` / `components.d.ts` 路径保持 `src/`（移动后重新生成）

### 7.4 dev 模式：JIT 消费源码（免预 build）

> **审核新增**：解决两个 dev 体验问题。

**问题**：`@zplayer/shared` 和 `@zplayer/m3u8-strip` 若用 `tsc` 编译到 `dist/`，dev 模式下改 shared 包源码要手动 rebuild，体验差；且 mobile `vite.config.ts` 构建时（Node 上下文）import m3u8-strip，若 m3u8-strip 未 build 则 mobile dev 起不来（风险 #10）。

**方案**：两个包的 `package.json` 的 `main`/`exports` **直接指向 `src/index.ts`**（不是 `dist/`，见 §4.4 / §4.5）：

- **vite**（mobile/desktop renderer）：原生支持消费 `.ts` 源码，dev 模式直接读 `src/`，改源码即时生效，免预 build
- **mobile `vite.config.ts`**（Node 上下文）：Node + esbuild 能跑 TS，`import from '@zplayer/m3u8-strip'` 解析到 `src/index.ts` 可直接执行
- **production build**：各端 vite build 时自动把 shared/m3u8-strip 的 TS 编译进产物，不需要包预 build

> `scripts.build: tsc` 保留，仅供 `pnpm build:shared` 单独校验类型 / 产 `dist/` 给非 vite 消费者（如纯 Node 脚本）用。日常 dev 不依赖它。

> desktop electron main 进程（`electron/main.js`）现状不 import shared 包，无构建时依赖问题。若未来 main 进程要 import shared，需确认 vite-plugin-electron 能处理 TS 源码包。

## 8. 音乐模块补齐 desktop

### 8.1 业务层进 shared 包

| 层 | 来源（mobile） | 去向（shared） | 工作量 |
|---|---|---|---|
| adapter | `src/adapters/music/`（base + factory + migu/qianqian/kugou/qq/kuwo/netease/bilibili） | `packages/shared/src/music/adapters/` | **中-高**（见下方注释） |
| stores | `music.ts` / `music-favorite.ts` / `music-history.ts` / `music-search-history.ts` / `mini-player.ts` | `packages/shared/src/music/stores/` | 小 |
| composables | `useMusic.ts` / `useMusicBrowse.ts` / `useMusicLyrics.ts` | `packages/shared/src/music/composables/` | 小 |

> **adapter 改造工作量注释**（审核 netease.ts 头部确认，plan 阶段逐个读完整代码再精确评估）：
> - **migu / qianqian**：已用 `MusicAdapterBase`（`this.http.get/post`，base.ts 确认），改 `import { HttpClient } from '@zplayer/shared/core'` 即可，**工作量小**
> - **kugou / qq / kuwo / netease**：有自定义 `request` 直接调 `uni.request`（CLAUDE.md 记录），且 netease 涉及加密请求体（`encryptLinux` / `encryptWeApi` / `encryptEApi`，netease.ts:3-4 确认）。改造时**保留加密逻辑，只换 transport 层**为 `useHttpClient()`，**工作量中**
> - **bilibili**：WBI sign（`wbi-sign.ts` 进 `shared/core`）+ `http()` 函数，改成从 `@zplayer/shared/core` import，**工作量小**
> - **`netease-crypto.ts` 等加密辅助文件**随 netease adapter 一起进 `shared/music/adapters/`
> - **factory 注册 key 冲突**：`src/adapters/bilibili.ts`（视频）和 `src/adapters/music/bilibili.ts`（音乐）同名，进 shared 后 factory 注册 key 要区分（`bilibili` vs `music:bilibili`）

### 8.2 Mobile 音乐功能改 import 验证

- 所有 `from '@/adapters/music/...'` → `from '@zplayer/shared/music'`
- 所有 `from '@/stores/music*'` → `from '@zplayer/shared/music'`
- 所有 `from '@/composables/useMusic*'` → `from '@zplayer/shared/music'`
- 验证 mobile 音乐主页 3 tab / 搜索 / 播放器 / 收藏 / 历史功能不变

### 8.3 Desktop 新建 7 个音乐 view（naive-ui 重写，不复用 uni-app 页面）

| View | 对应 mobile | 功能 |
|---|---|---|
| `Music.vue` | `pages-sub/music/` | 主页 3 tab：推荐歌单 / 榜单 / 歌手 |
| `MusicSearch.vue` | `pages-sub/music/search/` | 跨 7 源搜索（`useMusic().crossSourceSearch`） |
| `MusicPlayer.vue` | `pages-sub/music-player/` | 全屏播放器（歌词 / 进度 / 控制） |
| `PlaylistDetail.vue` | `pages-sub/music/playlist/` | 歌单详情 |
| `ArtistDetail.vue` | `pages-sub/music/artist/` | 歌手详情 + 热门歌曲 |
| `ChartDetail.vue` | `pages-sub/music/chart/` | 榜单详情 |
| `MusicMine.vue` | `pages-sub/music-mine/` + `music-collection/` | 收藏 / 历史 |

### 8.4 FooterPlayer 扩展

`apps/desktop/src/components/FooterPlayer.vue` 现在只支持视频。扩展为支持音乐播放：
- 底部常驻迷你音乐播放条（封面 / 标题 / 播放暂停 / 上一首下一首 / 进度条）
- 点击展开到 `MusicPlayer.vue` 全屏
- 复用 mobile 的 `mini-player` store 状态

### 8.5 路由配置

`apps/desktop/src/router/index.js` 新增 7 条音乐路由，Sidebar 新增"音乐"入口。

## 9. 分期路线图

### Phase 1：Monorepo 架构落地（一期）

| Step | 内容 | 验收 |
|---|---|---|
| 1.1 | 搭 workspace 骨架（`pnpm-workspace.yaml` / `turbo.json` / 根 `package.json` / `tsconfig.base.json`） | `pnpm install` 成功，4 个包互相解析为 `workspace:*` |
| 1.2 | mobile 迁移到 `apps/mobile/` + `git mv` 全部配置文件 | HBuilderX 打开新目录正常 + `pnpm dev:h5` 启动正常 |
| 1.3 | 创建 `packages/m3u8-strip`（从 mobile `src/utils/m3u8-ad-strip/index.ts` 搬入算法）+ `packages/shared` 骨架（`core/types.ts` + `core/http.ts` 注入点 + `core/wbi-sign.ts` + `tsconfig.json` + `package.json` exports） | mobile `vite.config.ts` 改 import `@zplayer/m3u8-strip` 后 dev 正常（验证 §7.4 构建时依赖） |
| 1.4 | **视频模块进 shared**（adapter + store + composable 搬入；`from '@/api/http'` → `from '@zplayer/shared/core'`；mobile `HttpClient` 改名 `UniHttpClient` + main.ts 注入） | mobile 视频功能改 import 后验证不变（含 H5 `/__proxy/` 走代理） |
| 1.5 | desktop 删除 `data/` 目录，改 import `@zplayer/shared/video` + `@zplayer/shared/core`，main.js 注入 `setPlatformHttp` + `createUniGlobal` | desktop 视频功能完全不变（Home/Detail/Player/Search/Sources/Favorites/Settings 全过） |

**Phase 1 验收**：mobile + desktop 视频功能零回归，视频业务代码只此一份。

### Phase 2：音乐模块补齐 desktop

| Step | 内容 | 验收 |
|---|---|---|
| 2.1 | music 业务层进 shared（adapter + stores + composables），处理 4 个 adapter 自定义 request → `useHttpClient()`（保留加密逻辑） | `pnpm build:shared` 通过 |
| 2.2 | mobile 音乐功能改 import `@zplayer/shared/music`，验证不变 | mobile 音乐主页 3 tab / 搜索 / 播放器 / 收藏 / 历史全过 |
| 2.3 | desktop 新建 7 个音乐 view（naive-ui）+ 路由 + Sidebar 入口 | desktop 7 个页面可访问、数据加载正常 |
| 2.4 | desktop FooterPlayer 扩展支持音乐播放 + MusicPlayer 全屏 | 跨 7 源搜索/播放/收藏/历史可用 |

**Phase 2 验收**：desktop 能跨 7 源（netease/kuwo/qq/kugou/migu/qianqian/bilibili）搜索音乐、播放、收藏、看历史。

### Phase 3+（后续 spec）

- 小说模块补齐 desktop
- IPTV 直播 + EPG 补齐 desktop
- 视频缓存/下载补齐 desktop
- 站点健康检查补齐 desktop
- Electron 桌面级能力（托盘 / 全局快捷键 / 自动更新）

## 10. 风险清单 + 验证步骤

| # | 风险 | 影响 | 验证方式 |
|---|---|---|---|
| 1 | HBuilderX 不识别 `apps/mobile/` | mobile 真机调试 / 云打包失效 | 迁移后 HBuilderX 打开新目录，跑一次真机调试 + 云打包 |
| 2 | ~~pnpm 符号链接破坏 uni-app APP 端编译~~（**审核 R2：风险降低**） | `pnpm dev:app` / APP 打包 | mobile `.npmrc` 已是 `shamefully-hoist=true`，依赖扁平化到根 node_modules，uni CLI / HBuilderX 能直接找到依赖，符号链接问题大幅缓解；仍需验证 `pnpm dev:app` + 真机安装包 |
| 3 | `pinia-plugin-persistedstate` 跨包存储介质差异 | 收藏/历史跨端串数据或丢失 | shared store `persist: true` 在两端各写各的（mobile uni storage / desktop localStorage），验证收藏/历史跨端独立正常 |
| 4 | `unplugin-auto-import` 不扫 `packages/shared/src` | shared 包导出的 ref/computed 等不自动注入 | shared 包内容必须显式 `import from '@zplayer/shared'`（mobile `vite.config.ts` auto-import dirs 保留扫描留本地的文件，不扩展到 shared 包） |
| 5 | `setPlatformHttp()` 注入时序 | adapter 在注入前被调用 → throw | adapter 只在方法调用时用 http（不在 module load 时）；`setPlatformHttp()` 在 main.ts 顶部、任何 store/adapter 使用前执行 |
| 6 | **ploader-string.ts IIFE 手抄副本防漂**（协议限制，monorepo 无法消除） | mobile APP 端 pLoader 广告过滤失效 | `ploader-string.ts` 留 `apps/mobile/src/`（不进 shared），算法源在 `@zplayer/m3u8-strip`；由 `scripts/verify-ploader-parity.mjs` 回归锁死（CLAUDE.md 已有约定，不变） |
| 7 | vite 路径别名 `@/` 失效 | mobile H5 dev 启动失败 | mobile `vite.config.ts` 的 `@/` → `src/`，移动后仍相对 `apps/mobile/src/`；验证 H5 dev 正常 |
| 8 | **`proxyUrl` 依赖 `process.env.UNI_PLATFORM` 在 shared 包失效** | mobile H5 不走代理撞 CORS 全挂 | `proxyUrl`/`proxyResourceUrl` 实现留各端本地（§6.3），shared/core 只定义接口；验证 mobile H5 端请求走 `/__proxy/` |
| 9 | turbo 缓存 + uni-app 产物路径 | build 缓存命中错误产物 | `outputs` 精确声明：mobile `dist/` `unpackage/`，desktop `dist/` `dist-electron/` `release/` |
| 10 | **mobile `vite.config.ts` 构建时 import m3u8-strip** | dev 模式 m3u8-strip 未 build → mobile dev 起不来 | m3u8-strip 包 `main` 指向 `src/index.ts`（§4.5 / §7.4），vite + Node esbuild 直接消费 TS 源码，免预 build；验证 `pnpm dev:h5` 启动 |
| 11 | **shared 包 vue peerDependency 与 mobile vue 版本**（**审核 R2：已确认不冲突**） | mobile 端 vue 版本冲突 | mobile 根 `package.json` 已直接依赖 `vue ^3.5.11`（非 uni-app 内置），shared `peerDependencies.vue: ^3.5.0` 覆盖；pnpm 解析 mobile 的 vue 满足 shared peerDep，无冲突 |
| 12 | **workspace 根依赖版本冲突**（**审核 R2 新增**） | `shamefully-hoist=true` 下 mobile + desktop 依赖混合到根 node_modules，同名包主版本不同时冲突 | **pinia 主版本冲突**：mobile `pinia ^2.3.1` + `pinia-plugin-persistedstate ^3.2.1` vs desktop `pinia ^3.0.4` + `pinia-plugin-persistedstate ^3.2.3`。迁移时统一（建议 mobile 升 pinia ^3，pinia 3 有 store 兼容性变化需验证）；`pnpm install` 后确认无 peerDep warning |
| 13 | **alova 使用范围未确认**（**审核 R2 新增**） | 若 mobile composable 层用 alova 发请求且要进 shared，shared 需依赖 alova + `@alova/adapter-uniapp`（platform 耦合，desktop 端无 uniapp adapter） | plan 阶段 grep `from 'alova` / `useRequest` / `usePagination` 确认使用范围；若仅页面层用（不进 shared）则无影响；若 composable 层用，需为 alova 抽 platform 注入或留 mobile 本地 |

## 11. 验收清单（最终）

- [ ] `pnpm install` 在仓库根成功，4 个包（mobile / desktop / shared / m3u8-strip）互相解析为 `workspace:*`，**无 peerDep warning**（pinia 版本统一后，风险 #12）
- [ ] `pnpm dev:h5` mobile H5 启动，视频 + 音乐功能全过（验证 `proxyUrl` 走 `/__proxy/` 正常）
- [ ] `pnpm dev:app` + HBuilderX 真机调试 mobile，视频 + 音乐功能全过（含 APP 端 m3u8 广告过滤，`ploader-string.ts` 防漂测试通过）
- [ ] `pnpm dev:desktop` desktop 启动，视频功能全过（零回归）+ 音乐 7 源搜索/播放/收藏/历史可用
- [ ] `pnpm build:shared` 产 `packages/shared/dist/`（仅供类型校验，dev 不依赖）
- [ ] `pnpm build:h5` / `pnpm build:win` / `pnpm build:mac` 全部成功
- [ ] 仓库内**没有任何"从主项目复制"的副本代码**（`apps/desktop/src/data/` 已删除）
- [ ] **alova 使用范围确认**（风险 #13）：grep 后明确 shared 包是否需要依赖 alova
- [ ] **CLAUDE.md 全面更新**（审核 R2：不只是 m3u8/proxyUrl）：
  - "命令"章节：`pnpm dev` 等改为 workspace 根 turbo 命令；说明 mobile 在 `apps/mobile/`、desktop 在 `apps/desktop/`
  - "架构"章节：数据流图加 `@zplayer/shared` 包；说明 mobile 不再在仓库根
  - "排查经验"章节：`src/api/http.ts` → `apps/mobile/src/api/http.ts` + `packages/shared/src/core/http.ts`；m3u8 三处一致性约定更新（算法源统一 m3u8-strip 包；ploader-string.ts 手抄副本由 verify-ploader-parity.mjs 防漂；proxyUrl 实现留各端本地）
  - "Music 适配器"等章节：路径 `src/adapters/music/` → `packages/shared/src/music/adapters/`
