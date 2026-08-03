# Monorepo 改造 Phase 1 实施计划（架构落地 + 视频模块进 shared）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 zplayer 改造为 Turborepo + pnpm workspace monorepo，mobile (uni-app) 与 desktop (Electron) 共享 `@zplayer/shared` + `@zplayer/m3u8-strip` 两个包，视频业务代码只此一份；mobile + desktop 视频功能零回归。

**Architecture:** `apps/mobile`（uni-app，`uni` CLI 驱动）+ `apps/desktop`（Electron，vite）+ `packages/shared`（adapter/store/composable，`main` 指 src 免预 build）+ `packages/m3u8-strip`（纯算法零依赖）。Platform 差异用 `setPlatformHttp()` 注入（HttpClient transport + proxyUrl），其余 `uni.*` 走 desktop 的 `window.uni` 全局 shim。

**Tech Stack:** pnpm workspace 9.9.0 / Turborepo 2.4.4 / uni-app (`uni` CLI) / Vite 5 / Electron 40 / Vue 3.5 / Pinia 3 / TypeScript 5.5

**Spec:** `docs/superpowers/specs/2026-08-03-monorepo-and-music-desktop-design.md`
**分支:** `refactor/monorepo`（已切）

---

## 前置探索结论（plan 阶段确认，覆盖 spec 部分表述）

1. **alova 无实际使用**（grep 确认只出现在 generated `auto-imports.d.ts`）→ spec 风险 #13 **解除**，shared 不依赖 alova；mobile `vite.config.ts` auto-import 的 `alova/client` 可保留（无害）或后续清理
2. **`unpackage/` 只有 `res/`（源资源 icons），无 `dist/`**（构建产物未提交）→ spec §7.1 简化：`unpackage/` 整体 `git mv`，不需区分源/产物
3. **pinia 主版本冲突**（mobile `^2.3.1` vs desktop `^3.0.4`）→ 决策：**mobile 升 `^3.0.4`**（pinia 3 对 setup store 破坏性小；`pinia-plugin-persistedstate ^3` 兼容 pinia 2/3）；shared 用 `pinia ^3.0.4`
4. **视频模块文件清单**（进 shared/video）：
   - adapters（10）：`bilibili/factory/t0-xml/t1-json/t3-alist/t3-appys-v2/t4-catvod/t4-drpyjs0/t4-drpys/types.ts`
   - stores（5）：`site/history/favorite/player/setting.ts`
   - composables（2）：`useFilm/useSource.ts`
   - core：`utils/wbi-sign.ts`（进 shared/core）

---

## Task 1: mobile 迁移到 `apps/mobile/`（纯 git mv）

**Files:**
- Move: 根目录 mobile 全部文件 → `apps/mobile/`

- [ ] **Step 1: 创建 `apps/mobile/` 并迁移源码与配置**

```bash
mkdir -p apps/mobile
git mv src apps/mobile/src
git mv manifest.config.ts apps/mobile/
git mv pages.config.ts apps/mobile/
git mv vite.config.ts apps/mobile/
git mv uno.config.ts apps/mobile/
git mv tsconfig.json apps/mobile/
git mv index.html apps/mobile/
git mv vitest.config.ts apps/mobile/
git mv unpackage apps/mobile/
git mv .env apps/mobile/.env
```

> **`.npmrc` / `.nvmrc` 留根不动**：`.npmrc`（`shamefully-hoist=true`）是 **workspace 级**配置，pnpm 从 workspace 根读；移到 apps/mobile/ 会让根失去 hoisting 配置，uni-app APP 端编译可能受影响。`.nvmrc`（node 版本）同理留根。
>
> **`.env` 移 `apps/mobile/`**（turborepo 约束：根 `.env` 是反模式——package 级环境变量应跟 package 走，避免 workspace 其他包误读）。mobile 的 vite 从 package root 读 `.env`，移后仍能解析。
```

- [ ] **Step 2: 迁移 package.json（改名）**

根 `package.json` 现在还是 mobile 的（name `zplayer`）。先把它移到 `apps/mobile/` 再改名：

```bash
git mv package.json apps/mobile/package.json
```

- [ ] **Step 3: 修改 `apps/mobile/package.json` name + 加 workspace deps 占位**

打开 `apps/mobile/package.json`，改：
- `"name": "zplayer"` → `"name": "@zplayer/mobile"`
- `dependencies` 里 `"pinia": "^2.3.1"` → `"pinia": "^3.0.4"`（统一版本，spec 风险 #12）
- `"pinia-plugin-persistedstate": "^3.2.1"` 保留（兼容 pinia 2/3）

> **不加 workspace deps**：`@zplayer/shared` / `@zplayer/m3u8-strip` 在 Task 3/4 创建包后才加（避免此步 mobile 引用不存在的包）。pinia 升级此时也不验证（Task 2 install 后才确认无 peerDep warning）。

- [ ] **Step 4: 创建 mobile `turbo.json`（package config，声明 dev/build task 类型）**

`apps/mobile/turbo.json`：

```json
{
  "extends": ["//"],
  "tasks": {
    "build:h5": { "outputs": ["dist/**"] },
    "build:app": { "outputs": ["unpackage/**"] },
    "dev": { "cache": false, "persistent": true },
    "dev:app": { "cache": false, "persistent": true }
  }
}
```

- [ ] **Step 5: commit（纯移动 + 改名，保留 git 历史）**

```bash
git add -A
git status  # 确认是大量 rename
git commit -m "refactor(monorepo): mobile 迁移到 apps/mobile/（纯移动，保留历史）"
```

> **验证 git 识别 rename**：`git show --stat HEAD | grep "=>"` 应显示 `src/xxx => apps/mobile/src/xxx` 形式的 rename，而非 delete + add。

---

## Task 2: workspace 骨架 + 根 package.json

**Files:**
- Create: `pnpm-workspace.yaml` / `turbo.json` / `tsconfig.base.json`
- Create: 根 `package.json`（新）

- [ ] **Step 1: 创建 `pnpm-workspace.yaml`**

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

- [ ] **Step 2: 创建根 `package.json`（workspace 根）**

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

- [ ] **Step 3: 创建根 `turbo.json`**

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

- [ ] **Step 4: 创建 `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "lib": ["ES2020", "DOM"]
  }
}
```

- [ ] **Step 5: 修改 `apps/mobile/tsconfig.json` 继承 base**

打开 `apps/mobile/tsconfig.json`，在 `compilerOptions` 同级加 `"extends": "../../tsconfig.base.json"`，删除与 base 重复的字段（target/module/moduleResolution/strict 等），保留 mobile 特有的（`paths: { "@/*": ["src/*"] }` / `types` / `include` / `exclude`）。

> 完整内容 plan 执行时对照原文件调整，关键保留：`"paths": { "@/*": ["src/*"] }`、`"types": ["@dcloudio/types", "@uni-helper/uni-types"]`、`"include": ["src/**/*.ts", "src/**/*.vue"]`。

- [ ] **Step 6: 创建 packages/ 目录占位**

```bash
mkdir -p packages
```

> 此时 `packages/` 为空，`pnpm-workspace.yaml` 的 `packages/*` glob 匹配 0 个包，不影响 install。

- [ ] **Step 7: pnpm install 验证**

```bash
pnpm install
```

**预期**：成功。turbo 安装到根 devDependencies；mobile 依赖正常解析（Task 1 没加 workspace deps，不影响）。**无 peerDep warning**（pinia 已统一 ^3.0.4）。

- [ ] **Step 8: pnpm dev:h5 验证 mobile 在 workspace 下能跑**

```bash
pnpm install  # 注释 workspace deps 后应成功
pnpm dev:h5
```

**预期**：mobile H5 dev server 启动，浏览器打开能看到首页。**此步验证 mobile 在 apps/mobile/ 位置 + workspace 下功能正常**（关键里程碑）。

- [ ] **Step 9: commit**

```bash
git add -A
git commit -m "refactor(monorepo): 搭建 workspace 骨架（pnpm-workspace/turbo/tsconfig.base/根 package.json）"
```

---

## Task 3: 创建 `packages/m3u8-strip` + mobile vite.config.ts 改 import

**Files:**
- Create: `packages/m3u8-strip/{package.json, tsconfig.json, src/index.ts}`
- Move: `apps/mobile/src/utils/m3u8-ad-strip/index.ts` + `__tests__/` → `packages/m3u8-strip/src/`
- Modify: `apps/mobile/vite.config.ts`（import 路径）
- Modify: `apps/mobile/package.json`（恢复 workspace dep）

- [ ] **Step 1: 创建 `packages/m3u8-strip` 目录结构**

```bash
mkdir -p packages/m3u8-strip/src
```

- [ ] **Step 2: 搬算法源码**

```bash
git mv apps/mobile/src/utils/m3u8-ad-strip/index.ts packages/m3u8-strip/src/index.ts
git mv apps/mobile/src/utils/m3u8-ad-strip/__tests__ packages/m3u8-strip/src/__tests__
```

> **保留** `apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts`（APP pLoader IIFE 副本，留 mobile，协议限制，CLAUDE.md 约定不变）。`ploader-string.ts` 内部是手抄算法的 IIFE 字符串，**不 import m3u8-strip 包**（renderjs webview 看不到父模块），由 `scripts/verify-ploader-parity.mjs` 防漂。

- [ ] **Step 3: 修改 `packages/m3u8-strip/src/index.ts` 的内部 import（如有）**

检查搬过去的 `index.ts` 是否 import 了同目录其他文件（如 `./ad-strip-loader`）。现状 `m3u8-ad-strip/` 只有 `index.ts` + `ploader-string.ts`（保留）+ `__tests__`，`index.ts` 自包含，无需改。

- [ ] **Step 4: 创建 `packages/m3u8-strip/package.json`**

```json
{
  "name": "@zplayer/m3u8-strip",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "build": "tsc",
    "test": "vitest run"
  },
  "exports": {
    ".": {
      "import": { "types": "./src/index.ts", "default": "./src/index.ts" },
      "types": "./src/index.ts"
    }
  },
  "devDependencies": { "typescript": "^5.5.4", "vitest": "^2.1.9" }
}
```

- [ ] **Step 5: 创建 `packages/m3u8-strip/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "declaration": true,
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

- [ ] **Step 6: 加 `apps/mobile/package.json` 的 `@zplayer/m3u8-strip` dep**

`apps/mobile/package.json` 的 `dependencies` 加 `"@zplayer/m3u8-strip": "workspace:*"`（Task 1 没加，这是第一次加；`@zplayer/shared` 待 Task 4 加）。

- [ ] **Step 7: 修改 `apps/mobile/vite.config.ts` import 路径**

`apps/mobile/vite.config.ts:12`：

```ts
// 改前
import { stripM3u8Ads, defaultRewriteUri } from './src/utils/m3u8-ad-strip'
// 改后
import { stripM3u8Ads, defaultRewriteUri } from '@zplayer/m3u8-strip'
```

- [ ] **Step 7.5: 更新 `scripts/verify-ploader-parity.mjs` 的 entryPoints 路径**

脚本 line 24 硬编码 `src/utils/m3u8-ad-strip/index.ts`，Step 2 把 index.ts 搬到 m3u8-strip 包后路径断（Task 8 `pnpm verify:ploader` 会失败）。改：

```js
// scripts/verify-ploader-parity.mjs line 24
// 改前
build({ entryPoints: ['src/utils/m3u8-ad-strip/index.ts'], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') }),
// 改后
build({ entryPoints: ['packages/m3u8-strip/src/index.ts'], bundle: true, format: 'esm', outfile: join(tmp, 'utils.mjs') }),
```

> line 25 的 `src/utils/m3u8-ad-strip/ploader-string.ts` **不改**（ploader-string.ts 留 mobile）。

- [ ] **Step 8: pnpm install + 验证**

```bash
pnpm install
pnpm dev:h5
```

**预期**：install 成功（m3u8-strip 包已存在）；dev server 启动。**关键验证**：H5 端播放一个 feifei/ffzy 源视频，控制台看到 `[vite proxy] removed N ad segments` 日志（确认 corsProxyPlugin 的 stripM3u8Ads 从 m3u8-strip 包正常工作）。

- [ ] **Step 9: commit**

```bash
git add -A
git commit -m "refactor(monorepo): 抽 @zplayer/m3u8-strip 纯算法包，mobile vite.config.ts 改 import"
```

---

## Task 4: 创建 `packages/shared` 骨架 + core（types/http/wbi-sign）

**Files:**
- Create: `packages/shared/{package.json, tsconfig.json, src/index.ts, src/core/{index.ts, types.ts, http.ts, wbi-sign.ts}}`
- Move: `apps/mobile/src/utils/wbi-sign.ts` → `packages/shared/src/core/wbi-sign.ts`
- Modify: `apps/mobile/package.json`（恢复 shared dep）

- [ ] **Step 1: 创建 `packages/shared` 目录结构**

```bash
mkdir -p packages/shared/src/core
```

- [ ] **Step 2: 搬 wbi-sign.ts 到 shared/core**

```bash
git mv apps/mobile/src/utils/wbi-sign.ts packages/shared/src/core/wbi-sign.ts
```

- [ ] **Step 2.5: 在 mobile 原位建 `wbi-sign` re-export shim（关键：保持 mobile 编译连续）**

Step 2 搬走 wbi-sign 后，mobile 的 `src/adapters/bilibili.ts`（视频，Task 6 才搬）+ `src/adapters/music/bilibili.ts`（音乐，Phase 2 才搬）的 `import { ... } from '@/utils/wbi-sign'` 会断 → Task 5 的 `pnpm dev:h5` 验证失败。建 shim 委托：

```ts
// apps/mobile/src/utils/wbi-sign.ts（新建 shim，Phase 2 搬音乐 bilibili 后删）
export * from '@zplayer/shared/core'
```

> git mv 走了原文件，这个 shim 是新建。mobile 现有 import `@/utils/wbi-sign` 通过 shim 委托到 shared/core。**此 shim 保留到 Phase 2**（音乐 bilibili 也搬走后才能删）。

- [ ] **Step 3: 创建 `packages/shared/src/core/types.ts`（接口定义）**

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

export interface HttpResponse<T = any> {
  data: T
  statusCode: number
}

// HttpClient 是接口（现状 mobile src/api/http.ts 的 class 是实现之一）
// 各端实现：mobile UniHttpClient (uni.request) / desktop FetchHttpClient (fetch)
export interface HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>>
}

// proxyUrl / proxyResourceUrl 独立于 HttpClient（现状是顶层函数）
// mobile 依赖 process.env.UNI_PLATFORM，desktop 原样返回
export interface PlatformHttp {
  client: HttpClient
  proxyUrl(url: string): string
  proxyResourceUrl(url: string): string
}
```

- [ ] **Step 4: 创建 `packages/shared/src/core/http.ts`（注入点 + 兼容旧 API）**

```ts
// packages/shared/src/core/http.ts
import type { HttpClient, HttpRequestOptions, HttpResponse, PlatformHttp } from './types'

let _impl: PlatformHttp | null = null

export function setPlatformHttp(impl: PlatformHttp): void {
  _impl = impl
}

function impl(): PlatformHttp {
  if (!_impl) {
    throw new Error('PlatformHttp 未注入，请在 main.ts 启动时调 setPlatformHttp()')
  }
  return _impl
}

// 兼容旧签名，adapter 进 shared 后不改业务逻辑
export function useHttpClient(): HttpClient {
  return impl().client
}

export function http<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
  return impl().client.request<T>(options)
}

export function proxyUrl(url: string): string {
  return impl().proxyUrl(url)
}

export function proxyResourceUrl(url: string): string {
  return impl().proxyResourceUrl(url)
}
```

- [ ] **Step 5: 创建 `packages/shared/src/core/index.ts`**

```ts
// packages/shared/src/core/index.ts
export * from './types'
export * from './http'
export * from './wbi-sign'
```

- [ ] **Step 6: 创建 `packages/shared/src/index.ts`（顶层入口，只 re-export core）**

```ts
// packages/shared/src/index.ts
export * from './core'
```

> video/music 用子路径 import（`@zplayer/shared/video`），顶层 `.` 只导 core，避免全量引入。

- [ ] **Step 7: 创建 `packages/shared/package.json`**

```json
{
  "name": "@zplayer/shared",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "build": "tsc",
    "test": "vitest run"
  },
  "exports": {
    ".": {
      "import": { "types": "./src/index.ts", "default": "./src/index.ts" },
      "types": "./src/index.ts"
    },
    "./core": {
      "import": { "types": "./src/core/index.ts", "default": "./src/core/index.ts" },
      "types": "./src/core/index.ts"
    }
  },
  "dependencies": {
    "@zplayer/m3u8-strip": "workspace:*",
    "pinia": "^3.0.4",
    "md5": "^2.3.0",
    "crypto-js": "^4.2.0"
  },
  "peerDependencies": { "vue": "^3.5.0" },
  "devDependencies": {
    "typescript": "^5.5.4",
    "vue": "^3.5.11",
    "@types/md5": "^2.3.6",
    "@types/crypto-js": "^4.2.2",
    "vitest": "^2.1.9"
  }
}
```

> **注**：`./video` / `./music` exports 在 Task 6 / Phase 2 加（现在 video/music 内容还没进包）。

- [ ] **Step 8: 创建 `packages/shared/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "declaration": true,
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

- [ ] **Step 9: 加 `apps/mobile/package.json` 的 `@zplayer/shared` dep**

`apps/mobile/package.json` 的 `dependencies` 加 `"@zplayer/shared": "workspace:*"`（Task 1 没加，第一次加）。

- [ ] **Step 10: pnpm install + build:shared 验证**

```bash
pnpm install
pnpm build:shared
```

**预期**：install 成功；`packages/shared/dist/` 产出 `core/{types,http,wbi-sign,index}.d.ts + .js` + `index.d.ts + .js`。

- [ ] **Step 11: commit**

```bash
git add -A
git commit -m "refactor(monorepo): 创建 @zplayer/shared 包骨架 + core（types/http 注入点/wbi-sign）"
```

---

## Task 5: mobile HttpClient 改造 + setPlatformHttp 注入

**Files:**
- Modify: `apps/mobile/src/api/http.ts`（HttpClient 改名 UniHttpClient + implements 接口）
- Modify: `apps/mobile/src/main.ts`（注入 PlatformHttp）
- Modify: `apps/mobile/src/adapters/music/base.ts`（http 类型注解）

- [ ] **Step 1: 改造 `apps/mobile/src/api/http.ts`**

现状 `HttpClient` 是 class（line 49-101），`proxyUrl`/`proxyResourceUrl` 是顶层函数（line 24/36），`useHttpClient` 是 lazy 单例工厂（line 107-110），`http<T>` 兼容函数（line 116-118）。

改造：
1. `HttpClient` class 改名 `UniHttpClient`，加 `implements HttpClient`（从 `@zplayer/shared/core` import 接口）
2. `proxyUrl`/`proxyResourceUrl` 顶层函数**保留不变**（依赖 `process.env.UNI_PLATFORM`）
3. 删掉本地的 `useHttpClient` lazy 单例（改由 shared 的 `setPlatformHttp` 注入），但保留 `http<T>` / `proxyUrl` / `proxyResourceUrl` 的 re-export（供未迁移的代码继续用 `@/api/http`）

改后文件关键部分：

```ts
// apps/mobile/src/api/http.ts
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

export type { HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

const isH5 = process.env.UNI_PLATFORM === 'h5'

export function proxyUrl(url: string): string {
  if (isH5 && url.startsWith('http')) {
    return `/__proxy/${encodeURIComponent(url)}`
  }
  return url
}

export function proxyResourceUrl(url: string): string {
  return url ? proxyUrl(url) : ''
}

// 原 HttpClient class 改名 UniHttpClient，implements shared 接口
export class UniHttpClient implements HttpClient {
  async get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    const res = await this.request<T>({ url, method: 'GET', ...opts })
    return res.data
  }
  async post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    const res = await this.request<T>({ url, method: 'POST', data, ...opts })
    return res.data
  }
  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    // body 不变（现有 uni.request 包装逻辑）
    return new Promise((resolve, reject) => {
      let url = options.url
      if (options.params) {
        const qs = Object.entries(options.params)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&')
        if (qs) url += (url.includes('?') ? '&' : '?') + qs
      }
      uni.request({
        url: proxyUrl(url),
        method: options.method || 'GET',
        data: options.data,
        header: options.headers,
        timeout: options.timeout || 15000,
        success: (res) => resolve({ data: res.data as T, statusCode: res.statusCode }),
        fail: (err) => reject(new Error(err.errMsg || 'Request failed')),
      })
    })
  }
}
```

> 删掉原文件的 `useHttpClient` lazy 单例（line 106-110）和 `http<T>` 函数（line 116-118）——这些由 shared 包提供。但 mobile 现有代码可能有 `import { useHttpClient, http } from '@/api/http'`，这些会在 Task 6 改成 `from '@zplayer/shared/core'`。Task 5 阶段先保留兼容 re-export，避免编译断裂：

在文件末尾加：
```ts
// 兼容 re-export（Task 6 迁移完后可删）
export type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
export { useHttpClient, http } from '@zplayer/shared/core'
```

> **HttpClient 类型 re-export 关键**：mobile 有 `import type { HttpClient } from '@/api/http'`（base.ts + 其他 adapter）。改名 UniHttpClient 后 HttpClient 不再导出，type import 会断。通过 `export type { HttpClient }` 让 mobile 未迁移代码继续用旧路径。

- [ ] **Step 2: 改造 `apps/mobile/src/main.ts` 加注入**

找到 `apps/mobile/src/main.ts`（uni-app 入口），在 `createApp` / `createPinia` 之后、`app.mount` 之前加：

```ts
import { setPlatformHttp } from '@zplayer/shared/core'
import { UniHttpClient, proxyUrl, proxyResourceUrl } from './api/http'

// 在 app.mount() 之前
setPlatformHttp({
  client: new UniHttpClient(),
  proxyUrl,
  proxyResourceUrl,
})
```

> 精确插入位置执行时对照 main.ts 现有结构（`createSSRApp` 工厂内部 or 顶层）。关键：在任何 store/adapter 调用 http 之前执行（main.ts 顶部最稳）。

- [ ] **Step 3: 改 `apps/mobile/src/adapters/music/base.ts` 类型注解**

`base.ts:1` `import { HttpClient, useHttpClient } from '@/api/http'` → 改为：

```ts
import type { HttpClient } from '@zplayer/shared/core'
import { UniHttpClient } from '@/api/http'
```

`base.ts` 的 `protected http: HttpClient` 类型注解不变（现在 HttpClient 是 shared 接口）。构造函数 `this.http = http ?? useHttpClient()` 要改（useHttpClient 现在从 shared 来）：

```ts
import { useHttpClient } from '@zplayer/shared/core'
// 构造函数内
this.http = http ?? useHttpClient()
```

> 但此时 shared 的 `useHttpClient` 依赖 `setPlatformHttp` 已执行（Step 2 确保）。`http ?? useHttpClient()` 中 `http` 参数类型是 `HttpClient`（接口），传 `UniHttpClient` 实例兼容。

- [ ] **Step 4: 验证 mobile 现有功能不变**

```bash
pnpm dev:h5
```

**预期**：H5 启动正常。**关键验证**：
- 首页加载视频列表（验证 adapter http 走注入的 UniHttpClient）
- 播放一个视频（验证 proxyUrl 走 `/__proxy/`，H5 不撞 CORS）
- 进"我的"页面（验证 store 正常）
- 音乐 tab（验证 MusicAdapterBase 注入正常）

- [ ] **Step 5: commit**

```bash
git add -A
git commit -m "refactor(monorepo): mobile HttpClient 改名 UniHttpClient + setPlatformHttp 注入"
```

---

## Task 6: 视频模块进 `packages/shared/video`

**Files:**
- Move: `apps/mobile/src/adapters/{bilibili,factory,t0-xml,t1-json,t3-alist,t3-appys-v2,t4-catvod,t4-drpyjs0,t4-drpys,types}.ts` → `packages/shared/src/video/adapters/`
- Move: `apps/mobile/src/stores/{site,history,favorite,player,setting}.ts` → `packages/shared/src/video/stores/`
- Move: `apps/mobile/src/composables/{useFilm,useSource}.ts` → `packages/shared/src/video/composables/`
- Modify: 搬过去的文件 import 路径（`@/api/http` → `@zplayer/shared/core`）
- Modify: mobile 全局 import（`@/adapters/*` `@/stores/*` `@/composables/*` → `@zplayer/shared/video`）
- Create: `packages/shared/src/video/index.ts` + 更新 `package.json` exports

- [ ] **Step 1: 创建 video 子目录 + 搬 adapter**

```bash
mkdir -p packages/shared/src/video/{adapters,stores,composables}
cd packages/shared/src/video

# 搬 10 个视频 adapter
for f in bilibili factory t0-xml t1-json t3-alist t3-appys-v2 t4-catvod t4-drpyjs0 t4-drpys types; do
  git mv ../../../../apps/mobile/src/adapters/$f.ts adapters/$f.ts
done
```

- [ ] **Step 2: 搬视频 stores + composables**

```bash
# stores（5）
for f in site history favorite player setting; do
  git mv ../../../../apps/mobile/src/stores/$f.ts stores/$f.ts
done
# composables（2）
for f in useFilm useSource; do
  git mv ../../../../apps/mobile/src/composables/$f.ts composables/$f.ts
done
```

- [ ] **Step 2.5: 搬通用工具到 shared/core + format-time shim**

grep 确认（第四轮审核）：
- `src/utils/index.ts`（cleanDesc）**只被 7 个 video adapter 用** → 搬 shared/core，mobile 无残留依赖，安全
- `src/utils/format-time.ts` 被 video adapter **+ 3 个音乐页面**（`music-player` / `music-mine/components/MineSongItem` / `music-collection`，Phase 2 才搬）用 → 搬 shared/core + **mobile 原位建 shim**

```bash
git mv apps/mobile/src/utils/index.ts packages/shared/src/core/utils.ts
git mv apps/mobile/src/utils/format-time.ts packages/shared/src/core/format-time.ts
```

> `src/utils/cache.ts`（视频缓存用，Phase 3）+ `iptvParser.ts`（IPTV 独有）+ `novel-resolve-cache.ts`（小说独有）**留 mobile**。
>
> 更新 `packages/shared/src/core/index.ts` 加：
> ```ts
> export * from './utils'
> export * from './format-time'
> ```

**建 format-time shim**（跟 Task 4 wbi-sign shim 同模式，保持音乐页面编译连续到 Phase 2）：

```ts
// apps/mobile/src/utils/format-time.ts（新建 shim，Phase 2 搬音乐页面后删）
export * from '@zplayer/shared/core'
```

> 3 个音乐页面的 `@/utils/format-time` 通过 shim 委托到 shared/core。**utils/index.ts 不需要 shim**（只视频用，已全搬走）。

- [ ] **Step 3: 改搬过去的文件所有 `@/*` import（不只 @/api/http）**

grep 确认 video 模块用了多种 `@/*`（factory.ts 用 `@/stores/site`，bilibili.ts 用 `@/api/http` + `@/utils` + `@/utils/wbi-sign`）。搬到 shared 后这些全不解析（shared 包无 `@/` 别名）。**全量重写**：

```bash
cd packages/shared/src/video

# @/api/http → shared/core
find . -name "*.ts" -exec sed -i '' "s|from '@/api/http'|from '@zplayer/shared/core'|g" {} +
# @/utils/wbi-sign → shared/core
find . -name "*.ts" -exec sed -i '' "s|from '@/utils/wbi-sign'|from '@zplayer/shared/core'|g" {} +
# @/utils（index.ts 的 cleanDesc 等，已搬 core/utils.ts）→ shared/core
find . -name "*.ts" -exec sed -i '' "s|from '@/utils'|from '@zplayer/shared/core'|g" {} +
# @/utils/format-time → shared/core
find . -name "*.ts" -exec sed -i '' "s|from '@/utils/format-time'|from '@zplayer/shared/core'|g" {} +
# @/stores/site|history|favorite|player|setting → shared/video（同包 barrel）
find . -name "*.ts" -exec sed -i '' "s|from '@/stores/\(site\|history\|favorite\|player\|setting\)'|from '@zplayer/shared/video'|g" {} +
# @/adapters/types|factory → shared/video
find . -name "*.ts" -exec sed -i '' "s|from '@/adapters/\(types\|factory\)'|from '@zplayer/shared/video'|g" {} +

# 验证无残留 @/*
grep -rln "from '@/" .  # 应无输出
```

> **注意 macOS sed 语法**（`sed -i ''`）。
> **adapter 内部相对 import**：如 `factory.ts` 的 `import { t0Xml } from './t0-xml'` 不变（同目录结构跟着搬）。
> **music/ 下的 adapter 不动**（Phase 2），它们的 `@/utils/wbi-sign` 通过 Task 4 的 shim 继续 work。

- [ ] **Step 4: 创建 `packages/shared/src/video/index.ts`（barrel export）**

```ts
// packages/shared/src/video/index.ts
export * from './adapters/factory'
export * from './adapters/types'
export * from './stores/site'
export * from './stores/history'
export * from './stores/favorite'
export * from './stores/player'
export * from './stores/setting'
export * from './composables/useFilm'
export * from './composables/useSource'
```

> 具体 export 列表执行时对照各文件实际 `export`（避免 export 冲突，必要时改名或用 `export { x as videoX }`）。

- [ ] **Step 5: 更新 `packages/shared/package.json` 加 `./video` exports**

在 `exports` 字段加：

```json
    "./video": {
      "import": { "types": "./src/video/index.ts", "default": "./src/video/index.ts" },
      "types": "./src/video/index.ts"
    }
```

- [ ] **Step 6: 改 mobile 全局 import（sed 批量）**

第四轮 grep 确认 mobile 留下模块（15+ 文件，含 App.vue / useTheme / useSiteHealth / useVideoCache / factory.ts / 各页面）广泛依赖视频模块。用 sed 批量重写：

```bash
cd apps/mobile

# 批量替换（覆盖 src/ 下所有 .ts/.vue）
find src -type f \( -name "*.ts" -o -name "*.vue" \) | xargs sed -i '' \
  -e "s|from '@/adapters/factory'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/adapters/types'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/stores/\(site\|history\|favorite\|player\|setting\)'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/composables/\(useFilm\|useSource\)'|from '@zplayer/shared/video'|g"

# 验证无残留（视频模块的 @/* import）
grep -rln "from '@/adapters/\(factory\|types\)'" src  # 应无输出
grep -rln "from '@/stores/\(site\|history\|favorite\|player\|setting\)'" src  # 应无输出
grep -rln "from '@/composables/\(useFilm\|useSource\)'" src  # 应无输出
```

> **注意**：sed 全局覆盖 src/，无需手动逐文件（factory.ts import `@/stores/site` 等跨模块引用也覆盖）。
>
> **auto-import 兼容**：mobile `vite.config.ts` 的 `unplugin-auto-import` dirs 仍含 `src/composables` `src/stores`（扫留 mobile 的文件）。**进 shared 的 useFilm/useSource/site/... 不再自动注入**，调用方必须显式 import（上面 sed 已覆盖显式 import）。但若有代码依赖 auto-import（没写 import 直接用 `useFilm()`），sed 替换不到 → 需手动补 import。验证：`grep -rln "useFilm\|useSource" src` 看是否有无 import 的使用，手动补 `import { useFilm } from '@zplayer/shared/video'`。

- [ ] **Step 7: pnpm install + build:shared 验证**

```bash
cd ../..  # 回 workspace 根
pnpm install
pnpm build:shared
```

**预期**：build 成功，`packages/shared/dist/video/` 产出。

- [ ] **Step 8: pnpm dev:h5 验证 mobile 视频功能**

```bash
pnpm dev:h5
```

**关键验证**（视频功能零回归）：
- 首页加载视频列表（adapter factory + site store）
- 进详情页（detail adapter）
- 播放视频（player + history store）
- 收藏/取消收藏（favorite store）
- 设置页（setting store）
- 搜索（search adapter）
- 源管理页（Sources.vue → site store）

- [ ] **Step 9: commit**

```bash
git add -A
git commit -m "refactor(monorepo): 视频模块（10 adapter + 5 store + 2 composable）进 @zplayer/shared/video"
```

---

## Task 7: desktop 删 `data/` + 改 import shared + uni-global

**Files:**
- Delete: `apps/desktop/src/data/`（整个目录）
- Modify: `apps/desktop/src/api/http.ts`（FetchHttpClient implements 接口）
- Create: `apps/desktop/src/uni-global.ts`（createUniGlobal）
- Modify: `apps/desktop/src/main.js`（setPlatformHttp + window.uni）
- Modify: `apps/desktop/src/**`（import `@/data/*` → `@zplayer/shared/*`）
- Modify: `apps/desktop/package.json`（加 `@zplayer/shared` workspace dep）

- [ ] **Step 1: `apps/desktop/package.json` 加 workspace dep + 统一 pinia**

`dependencies` 加：

```json
    "@zplayer/shared": "workspace:*",
    "@zplayer/m3u8-strip": "workspace:*",
```

> desktop 现状 pinia `^3.0.4` 已对齐，无需改。

- [ ] **Step 2: 改造 `apps/desktop/src/api/http.ts`**

现状 `FetchHttpClient` class（line 81-93）+ `useHttpClient` lazy 单例（line 95-99）+ `http<T>` 函数（line 106-108）+ `proxyUrl`/`proxyResourceUrl`（line 110-116，原样返回）。

改造：
1. `FetchHttpClient` 加 `implements HttpClient`（从 shared import 接口）
2. 删本地 `useHttpClient` / `http`（改由 shared 提供）
3. `proxyUrl`/`proxyResourceUrl` 保留（desktop 原样返回）

```ts
// apps/desktop/src/api/http.ts
import type { HttpClient, HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

export type { HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'

// fetchRequest 函数不变（line 24-79 现有实现）

export class FetchHttpClient implements HttpClient {
  async get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    return (await fetchRequest<T>({ url, method: 'GET', ...opts })).data
  }
  async post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T> {
    return (await fetchRequest<T>({ url, method: 'POST', data, ...opts })).data
  }
  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    return fetchRequest<T>(options)
  }
}

// proxyUrl/proxyResourceUrl 保留（desktop 原样返回，Electron 用 session.webRequest 绕 CORS）
export function proxyUrl(url: string): string {
  return url
}
export function proxyResourceUrl(url: string): string {
  return url || ''
}

// 兼容 re-export（迁移期间 desktop 代码可能还 import { http, useHttpClient } from '@/api/http'）
export { useHttpClient, http } from '@zplayer/shared/core'
```

> 删掉原文件 `useHttpClient` lazy 单例（line 95-99）和本地 `http<T>`（line 106-108）。

- [ ] **Step 3: 创建 `apps/desktop/src/uni-global.ts`**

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
  interface Window {
    uni: ReturnType<typeof createUniGlobal>
  }
}
```

- [ ] **Step 4: 改造 `apps/desktop/src/main.js` 加注入**

`apps/desktop/src/main.js` 现状（line 1-24）。在 `const app = createApp(App)` 后、`app.mount` 前加：

```js
import { setPlatformHttp } from '@zplayer/shared/core'
import { FetchHttpClient, proxyUrl, proxyResourceUrl } from './api/http'
import { createUniGlobal } from './uni-global'

// 在 app.mount('#app') 之前
setPlatformHttp({
  client: new FetchHttpClient(),
  proxyUrl,
  proxyResourceUrl,
})
window.uni = createUniGlobal()
```

- [ ] **Step 5: 改 desktop 全局 import 路径（`@/*` → `@zplayer/shared/*`）**

> **关键**：desktop `vite.config.js:61` 的 `'@': path.resolve(__dirname, 'src/data')`——`@/` 指向 `src/data/`。所以 desktop 代码 import 形如 `@/stores/site`（**不是** `@/data/stores/site'`）。

```bash
cd apps/desktop
grep -rln "from '@/" src
```

替换规则：
- `from '@/adapters/factory'` → `from '@zplayer/shared/video'`
- `from '@/adapters/types'` → `from '@zplayer/shared/video'`
- `from '@/stores/site|history|favorite|player|setting'` → `from '@zplayer/shared/video'`
- `from '@/composables/useFilm|useSource'` → `from '@zplayer/shared/video'`
- `from '@/api/http'` → `from '@zplayer/shared/core'`
- `from '@/utils/wbi-sign'` → `from '@zplayer/shared/core'`

```bash
find src -type f \( -name "*.vue" -o -name "*.ts" -o -name "*.js" \) | xargs sed -i '' \
  -e "s|from '@/adapters/factory'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/adapters/types'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/stores/\(site\|history\|favorite\|player\|setting\)'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/composables/\(useFilm\|useSource\)'|from '@zplayer/shared/video'|g" \
  -e "s|from '@/api/http'|from '@zplayer/shared/core'|g" \
  -e "s|from '@/utils/wbi-sign'|from '@zplayer/shared/core'|g"
```

> 执行后 `grep -rln "from '@/" src` 应无输出（除非有 `@/utils/m3u8-ad-strip` 之类，下一步处理）。

- [ ] **Step 6: 删除 `apps/desktop/src/data/`（整个目录）**

```bash
git rm -r apps/desktop/src/data
```

> **删除前确认**：`grep -rln "@/data/" apps/desktop/src` 应无输出（所有 import 已迁移）。`data/utils/m3u8-ad-strip/` 在 desktop 是 video prep 路径用的——检查 desktop 是否 import 它。现状 desktop 用 prep 路径（fetch + strip + Blob），可能 import `@/data/utils/m3u8-ad-strip`。若有，改 import `@zplayer/m3u8-strip`（跟 mobile vite.config.ts 一样）。

```bash
grep -rn "m3u8-ad-strip" apps/desktop/src
# 若有匹配，改成 from '@zplayer/m3u8-strip'
```

- [ ] **Step 7: pnpm install + dev:desktop 验证**

```bash
cd ../..  # 回 workspace 根
pnpm install
pnpm dev:desktop
```

**关键验证**（desktop 视频功能零回归）：
- Home 首页加载视频列表
- Detail 详情页
- Player 播放（验证 FetchHttpClient + proxyUrl 原样返回 + Electron CORS bypass 正常）
- Search 搜索
- Sources 源管理（增删改 + 测试连接）
- Favorites 收藏
- Settings 设置

- [ ] **Step 8: commit**

```bash
git add -A
git commit -m "refactor(monorepo): desktop 删 data/ 副本，改 import @zplayer/shared + uni-global 注入"
```

---

## Task 8: 最终验证 + CLAUDE.md 更新

**Files:**
- Modify: `CLAUDE.md`（命令/架构/排查/路径章节）

- [ ] **Step 1: 全量回归验证**

```bash
pnpm install
pnpm dev:h5      # mobile H5：视频功能全过
pnpm dev:app     # mobile APP 真机：视频 + m3u8 广告过滤（feifei/ffzy 源）
pnpm dev:desktop # desktop：视频功能零回归
pnpm build:shared
pnpm build:h5
```

**Phase 1 验收清单**（对照 spec §11）：
- [ ] `pnpm install` 成功，4 个包互相解析为 `workspace:*`，**无 peerDep warning**（pinia 统一后）
- [ ] mobile H5 视频功能全过（验证 proxyUrl 走 `/__proxy/`）
- [ ] mobile APP 真机视频 + m3u8 广告过滤正常（`ploader-string.ts` 防漂测试 `pnpm --filter @zplayer/mobile verify:ploader`）
- [ ] desktop 视频功能零回归
- [ ] `pnpm build:shared` 产 `packages/shared/dist/`
- [ ] `pnpm build:h5` 成功
- [ ] `apps/desktop/src/data/` 已删除，仓库内无复制副本代码

- [ ] **Step 2: 更新 `CLAUDE.md`（结构性更新）**

按 spec §11 要求，更新以下章节：

**"命令"章节**：
```
pnpm dev          # H5 开发（workspace 根，turbo run dev --filter=@zplayer/mobile）
pnpm dev:app      # App 开发
pnpm dev:desktop  # Desktop 开发（Electron）
pnpm build:h5     # H5 生产构建
pnpm build:app    # App 构建
pnpm build:shared # 构建 @zplayer/shared 包（产 dist/，仅供类型校验）
pnpm build:win    # Windows 安装包
pnpm build:mac    # macOS dmg
pnpm lint / type-check / test  # turbo 编排
```

**"架构"章节**：数据流图更新为：
```
Site（Pinia store, @zplayer/shared/video）
  → createAdapter(site) → ICmsAdapter → HttpClient（@zplayer/shared/core 接口）
  → setPlatformHttp 注入的实现（mobile UniHttpClient / desktop FetchHttpClient）
  → CMS API
```
说明 mobile 在 `apps/mobile/`、desktop 在 `apps/desktop/`、共享业务在 `packages/shared/`。

**"排查经验"章节**：
- `src/api/http.ts` 路径改为 `apps/mobile/src/api/http.ts`（mobile 实现）+ `packages/shared/src/core/http.ts`（接口 + 注入）
- "三处一致性"约定更新：算法源统一到 `@zplayer/m3u8-strip` 包；`ploader-string.ts` 手抄副本留 `apps/mobile/src/utils/m3u8-ad-strip/`（协议限制，由 `scripts/verify-ploader-parity.mjs` 防漂）；`proxyUrl` 实现留各端本地（mobile 依赖 `process.env.UNI_PLATFORM`，desktop 原样返回）

**"Music 适配器"等章节**：路径 `src/adapters/music/` 暂保留（Phase 2 才搬），但加注"Phase 2 将迁至 `packages/shared/src/music/`"。

- [ ] **Step 3: commit CLAUDE.md**

```bash
git add CLAUDE.md
git commit -m "docs(monorepo): 更新 CLAUDE.md 命令/架构/排查章节，反映 monorepo 结构"
```

- [ ] **Step 4: Phase 1 完成，准备 Phase 2**

Phase 1 验收通过后，分支 `refactor/monorepo` 可合并 main（或继续在上面做 Phase 2）。Phase 2（音乐补齐 desktop）的 plan 待 Phase 1 验收后另出。

---

## Self-Review（plan 写完后自查）

**Spec 覆盖检查**：
- spec §4 仓库结构 → Task 1-4 ✓
- spec §5 边界 → Task 6（视频进 shared）✓
- spec §6 platform 策略 → Task 4（接口）+ Task 5（mobile 注入）+ Task 7（desktop 注入）✓
- spec §7 mobile 迁移 → Task 1 + Task 2 ✓
- spec §7.4 dev JIT → Task 3/4（包 main 指 src）✓
- spec §9 Phase 1 Step 1.1-1.5 → Task 1-7 ✓
- spec §10 风险 #1-#13 → 验证步骤覆盖（HBuilderX Task 1、pinia Task 2/3、ploader Task 3、proxyUrl Task 5/7）✓
- spec §11 验收 → Task 8 ✓

**待 plan 执行时确认的细节**（非 placeholder，是执行时对照现状的灵活点）：
- `apps/mobile/tsconfig.json` 继承 base 后保留哪些字段（Task 2 Step 5）
- `apps/mobile/src/main.ts` 的精确注入位置（Task 5 Step 2，对照 createSSRApp 结构）
- `packages/shared/src/video/index.ts` 的 export 列表（Task 6 Step 4，对照各文件实际 export）
- desktop 是否 import `@/data/utils/m3u8-ad-strip`（Task 7 Step 6，grep 确认）

---

## 执行时发现的 plan gap（Task 2 执行时记录，2026-08-03）

### Gap 1: Step 5 mobile tsconfig extends 冲突（已修正）

plan Step 5 假设 `apps/mobile/tsconfig.json` 平铺无 extends，指示"在 compilerOptions 同级加 `extends: ../../tsconfig.base.json`，删除与 base 重复的字段"。

**实际现状**：mobile tsconfig 已 `extends: "@vue/tsconfig/tsconfig.json"`。@vue/tsconfig 提供 Vue 编译必需的配置（base 里没有）：
- `jsx: preserve` + `jsxImportSource: vue`（SFC `<script setup>` 编译依赖）
- `verbatimModuleSyntax: true`（`<script setup>` 宏依赖）
- `noEmit` / `noImplicitThis` / `useDefineForClassFields`

若按 plan 字面改成单 `extends: base` → 丢失上述 → Vue 编译 break（很可能就是上次 session 卡住的地方）。

**修正方案**（TS 5.0+ extends 数组）：
```json
{ "extends": ["@vue/tsconfig/tsconfig.json", "../../tsconfig.base.json"], ... }
```
base 在数组后位 → 覆盖 @vue/tsconfig 同名值；冲突项仅 `target`（ESNext→ES2020），但 `noEmit: true` + `lib: ESNext` 下对 type-check 无影响。mobile 的 `lib`/`paths`/`types`/`sourceMap`/`vueCompilerOptions`/`include` 全保留（mobile 的 `lib: [ESNext, DOM, DOM.Iterable]` 覆盖 base 的 `[ES2020, DOM]`，符合 mobile 现状）。

### Gap 2: 前置结论 #1 "alova 无实际使用" 判断有误（待 Task 8 复核）

plan line 18 前置结论："alova 无实际使用（grep 确认只出现在 generated auto-imports.d.ts）→ 风险 #13 解除"。

**实际**：`apps/mobile/package.json` dependencies 含 3 个 alova 包是真实依赖（install 会装）：
- `@alova/adapter-uniapp: ^2.0.14`
- `@alova/shared: ^1.3.2`
- `alova: ^3.3.4`

plan 的 grep 结论可能只搜了 src/ 没搜 package.json，或漏判 `auto-imports.d.ts` 是 vite.config.ts 配了 alova auto-import 生成的（意味着间接使用）。

**影响**：不阻塞 Task 2 install（alova 包正常装）。但"风险 #13 解除"前提有误 —— Task 8 需复核：若 video adapter / composable 实际用了 alova，shared 包 dependencies 要加 alova，且 desktop 侧也要装。Task 6 搬 video 时 grep `from 'alova` / `@alova` 确认。

### Gap 3: pnpm-workspace.yaml `apps/*` 圈入未改造的 desktop 导致 install 卡死（已修正）

plan Task 2 Step 1 的 `pnpm-workspace.yaml` 用 `apps/*` glob。但 `apps/desktop/` 已存在并 tracked（commit `73a50f8` 早于 monorepo plan）。workspace 一圈，pnpm install 装桌面端全部依赖，其中 `electron ^40.0.0` 的 postinstall `node install.js` 从 **GitHub CDN 下载 Electron 二进制**（macOS ~90MB+），国内网络下挂 10+ 分钟无进展 —— **就是上次 session 卡住、不得不重启的根因**。

附带问题：desktop pinia 还是 `^2.3.1`（mobile Task 1 已升 `^3.0.4`），workspace 下会触发 peerDep 冲突 warning（plan 风险 #12 只覆盖 mobile 侧，没覆盖 desktop）。

**修正**：Task 2-6 阶段 `pnpm-workspace.yaml` 只 glob `apps/mobile`：
```yaml
packages:
  - "apps/mobile"  # Task 7 改造完改回 "apps/*"
  - "packages/*"
```
Task 7 desktop 改造（pinia 升 3 + 加 `@zplayer/shared` dep + 改 import + uni-global 注入）完成后再改回 `apps/*`。

**附带清理**：删陈旧根 `pnpm-lock.yaml`（mobile 在根目录时的单仓 lockfile，`importers: { .: ... }` 无 `apps/mobile` importer，workspace 下必须重生成）。

**Task 7 前置补丁**（Task 7 Step 1 之前加一步）：把 `pnpm-workspace.yaml` 改回 `apps/*`，否则 desktop 不进 workspace，turbo 不识别 `--filter=zplayer`。

### Gap 4: Task 1 误加 fast-xml-builder + xml-naming dead dependency（已清理）

Task 2 Step 8 `pnpm dev:h5` 验证时，esbuild 预构建报 ERROR：`No matching export in "xml-naming/src/index.js" for import "createValidator"`（`fast-xml-builder` import `xml-naming` 的 `createValidator`，但 `xml-naming@0.1.0` 没这个 export）。该 ERROR 让 vite dev server 虽 `ready in 2059ms` 但最终 `exit 1` 退出，dev server 不稳定。

**根因**：Task 1 commit `d08ac37` 同时往 `apps/mobile/package.json` 加了 `fast-xml-builder: ^1.0.0` + `xml-naming: ^0.1.0`，但：
- `grep -rln fast-xml-builder apps/mobile`（含 vite.config / auto-imports / .d.ts）**零引用**
- mobile 真正用的是 `fast-xml-parser: ^5.8.0`（在 `src/adapters/t0-xml.ts`，XML **解析**器），跟 `fast-xml-builder`（XML **构建**器）是完全不同的包
- 旧 `pnpm-lock.yaml` 锁的也是 `xml-naming@0.1.0`，**不是删 lockfile 引入的回归**，是 Task 1 起就存在的 dead dependency
- 推测：Task 1 想加 `fast-xml-parser` 时手滑连 `fast-xml-builder` + 其依赖 `xml-naming` 一起加了

**清理**：Task 2 Step 8 从 `apps/mobile/package.json` 的 dependencies 删 `fast-xml-builder` + `xml-naming`，`pnpm install` 后 dev server 稳定。

**Task 1 复核教训**：迁移类 commit（`git mv`）后应 grep 验证所有 dependencies 都有 src 引用，避免误加 dead dependency 混进 lockfile。

### Gap 5: 根 package.json desktop filter 名假设错（已修正）

plan Task 2 Step 2 的根 `package.json` 用 `--filter=zplayer`（假设 desktop package name = `zplayer`）。**实际 desktop name = `zplayer-desktop`**（`apps/desktop/package.json` line 2）。

影响 `dev:desktop` / `build:win` / `build:mac` 三个 script（3 处 `--filter=zplayer`）。Task 2 阶段不阻塞（desktop 没圈进 workspace，script 不调用），但 Task 7 圈进 desktop 后这三个 script 会失败（turbo 找不到名为 `zplayer` 的包）。

**修正**：根 `package.json` 3 处 `--filter=zplayer"` → `--filter=zplayer-desktop"`（Task 2 review 时发现，follow-up commit 修正）。

> 命名不一致遗留：mobile `@zplayer/mobile` vs desktop `zplayer-desktop`（无 `@zplayer/` 前缀）。统一命名超出 Phase 1 范围，不动；若后续统一改 desktop name，根 package.json 的 filter 跟着改。

### Gap 6: scripts/verify-ploader-parity.mjs 路径在 Task 1 后整体断 + Step 7.5 不完整（已修复）

plan Task 3 Step 7.5 只说改 `verify-ploader-parity.mjs` line 24 entryPoints 到 `packages/m3u8-strip/src/index.ts`，"line 25 不改"。但实际 Task 1 把 mobile 移到 `apps/mobile/` 后，脚本路径**整体断了**：

1. **脚本位置**：`scripts/` 在 workspace 根，但 mobile `package.json` 的 `verify:ploader` script 是 `node scripts/verify-ploader-parity.mjs`，从 `apps/mobile/` 跑找不到 `scripts/`（相对 `apps/mobile/` 不存在）。
2. **entryPoints line 25**：`src/utils/m3u8-ad-strip/ploader-string.ts` 相对 cwd，无论从根还是 mobile 跑都不对（Task 1 后 ploader-string.ts 在 `apps/mobile/src/utils/...`）。
3. **esbuild entryPoints 解析陷阱**：entryPoints 不带 `./` 前缀的字符串（如 `packages/m3u8-strip/src/index.ts`）被 esbuild 当 **bare specifier**（包名）走 node resolution，去 node_modules 找 `packages` 包 → `Could not resolve`。

**修复**：
- `scripts/verify-ploader-parity.mjs`：用 `root = resolve(dirname(fileURLToPath(import.meta.url)), '..')` 推导 workspace 根（脚本在 `<root>/scripts/`）；entryPoints 用 `join(root, ...)` 拼绝对路径（避免 bare specifier 歧义）：`join(root, 'packages/m3u8-strip/src/index.ts')` + `join(root, 'apps/mobile/src/utils/m3u8-ad-strip/ploader-string.ts')`；注释更新反映 monorepo 结构。
- `apps/mobile/package.json` `verify:ploader` script：`node scripts/...` → `node ../../scripts/verify-ploader-parity.mjs`（相对 mobile 到根 `scripts/`）。

验证：`pnpm --filter @zplayer/mobile verify:ploader` → 7 个样本 all passed（utils vs ploader 一致）。

**Task 1 复核教训（同 Gap 4）**：迁移类 commit 后，`scripts/` 的相对路径 + 各 package.json 的 script 路径都要跟着改，不能只移动代码。

### Gap 7: Step 7 漏了 ad-filter.ts 引用（已补）

plan Task 3 Step 7 只列了 `apps/mobile/vite.config.ts` 的 import 要改。实际 grep 发现 `apps/mobile/src/utils/cache-video/ad-filter.ts:7` 也 `import { stripM3u8Ads } from '@/utils/m3u8-ad-strip'`（缓存下载场景的广告过滤）。

**修复**：ad-filter.ts 的 import 同步改成 `from '@zplayer/m3u8-strip'`。

**教训**：搬公共模块后 grep 所有引用方，不能只改 plan 列出的（plan 可能漏）。

### Gap 8: vite.config.ts import workspace ESM-only 包触发 externalize-deps 失败（已修复）

Task 3 Step 8 `pnpm dev:h5` 报错：`Failed to resolve "@zplayer/m3u8-strip". This package is ESM only but it was tried to load by require`（`[plugin externalize-deps]`）。

**根因**：vite 加载 `vite.config.ts` 时用 esbuild bundle config 文件，`externalize-deps` plugin 把 bare specifier（`@zplayer/m3u8-strip`）外部化（不打进 bundle），然后 Node 加载 bundle 时 require 外部依赖。但：
- mobile `package.json` 无 `"type": "module"` → vite config bundle 输出 **CJS**
- `@zplayer/m3u8-strip` 是 `"type": "module"`（ESM only）
- CJS bundle require ESM-only 包 → Node 拒绝（"ESM only but tried to load by require"）

**修复**：`vite.config.ts` 的 import 改相对路径源码 `from '../../packages/m3u8-strip/src'`：
- 相对路径 import **不**被 externalize-deps 外部化 → stripM3u8Ads 直接打进 config bundle
- Node 加载 bundle 时不再 require `@zplayer/m3u8-strip` → 绕过 ESM/CJS 冲突

**关键区别（构建配置 vs 应用代码）**：
- **vite.config.ts（构建配置）**：vite 用 esbuild bundle + Node 加载，对 ESM/externalize 敏感 → 用相对路径源码 import
- **应用代码（src/ad-filter.ts）**：vite serve 时走 optimizeDeps + rollup，能处理 workspace 包 .ts 源码 → 用 `@zplayer/m3u8-strip` 包 import（保持不变）

**对 Task 4-6 的影响**：`@zplayer/shared` 若被 `vite.config.ts` import 会触发同样问题。但 shared 由应用代码（src/）import，不是 config import，不受影响。Task 4-6 应用代码 `import ... from '@zplayer/shared/*'` 走 vite serve，正常。

**备选方案（未采纳）**：mobile 加 `"type": "module"`（让 config bundle 输出 ESM），但 uni-app CLI 可能假设 CJS，风险大；相对路径源码 import 对构建配置零风险。

### Gap 9: Task 3 搬 __tests__ 后 mobile vitest.config 残留 dead include + m3u8-strip test 覆盖（已修复）

Task 3 Step 2 把 `__tests__/index.test.ts` 搬到 `packages/m3u8-strip/src/__tests__/`，但：
1. `apps/mobile/vitest.config.ts` 的 include 残留 `'src/utils/m3u8-ad-strip/__tests__/**/*.test.ts'`，目录搬走后匹配 **0 个文件**（dead include，靠 `passWithNoTests: true` 不报错，但 m3u8-strip 的 test 没人跑）
2. m3u8-strip 包的 `index.test.ts`（stripM3u8Ads 函数单元 test，17 个 case）失去 test runner 覆盖

**修复**：
- mobile `vitest.config.ts` 删 `src/utils/m3u8-ad-strip/__tests__` 那条 dead include（保留 cache-video + site-health 两条）
- m3u8-strip 的 test 通过 `pnpm --filter @zplayer/m3u8-strip test` 独立跑（package.json `test` script = `vitest run`，vitest 默认 config 找 `src/__tests__/**/*.test.ts`，无需自己加 vitest.config）

验证：`pnpm --filter @zplayer/m3u8-strip test` → **17 tests passed**。

**教训**：搬公共模块的 `__tests__` 时，同步处理各 package 的 test include 配置 + 验证新包 test 能独立跑，避免 test 变孤儿（regression 保护丢失）。Task 3 review 时发现（commit b42a83f 之后）。

### Gap 10: wbi-sign.ts import @/api/http，搬 shared/core 后改 ./http（已修正）

plan Task 4 Step 2 只说"git mv wbi-sign.ts 到 shared/core"，没提 wbi-sign.ts 的内部 import 处理。实际 wbi-sign.ts line 2: `import { http } from '@/api/http'`（mobile 本地路径，发请求拉 WBI public key）。搬到 shared/core 后 shared 包无 `@/` 别名 → import 不解析。

**修复**：wbi-sign.ts 的 `import { http } from '@/api/http'` → `from './http'`（shared/core/http.ts 的注入点 http 函数，Task 4 Step 4 创建）。

**执行顺序调整**：plan Step 2（搬 wbi-sign）先，Step 3-4（建 types/http）后。实际调整为先建 types.ts + http.ts，再搬 wbi-sign + 改 import，让 import 立即解析（避免中间断裂）。

**过渡期**：Task 4 后 wbi-sign 的 http 调用运行时依赖 `setPlatformHttp` 已注入（Task 5 mobile main.ts 注入）。Task 4 阶段 bilibili adapter 编译通过但运行时 http 未注入（首页不调 bilibili，dev:h5 启动 OK；Task 5 注入后 bilibili 正常）。

### Gap 11: shared package.json 精简到 core 实际依赖（已修正）

plan Task 4 Step 7 的 shared `package.json` 列了 `pinia`/`md5`/`crypto-js`/`@zplayer/m3u8-strip` + `vue` peer。但 Task 4 shared/core 实际只用 **md5**（wbi-sign 用）：
- `pinia`：Task 6 stores 才用 → 延后 Task 6 加
- `@zplayer/m3u8-strip`：shared 不用（是 mobile `vite.config.ts` + `ad-filter.ts` 用）→ 不加
- `crypto-js`：Phase 2 music adapter 才用 → 延后 Phase 2 加
- `vue` peer：core 不用 vue → 不加（Task 6 stores 用 pinia 时加 vue peer）

**修复**：Task 4 shared `package.json` `dependencies` 只 `md5`；`devDependencies` typescript + `@types/md5` + vitest。Task 6 加 pinia +（视情况）vue peer；Phase 2 加 crypto-js。

**教训**：包 dependencies 应反映当前实际依赖，提前列用不到的 dep 会误导（看起来 shared 依赖 pinia/m3u8-strip，实际 core 不用）。

### Gap 12: wbi-sign shim export * 导致 auto-import Duplicated imports 警告（已修正）

Task 4 Step 2.5 的 wbi-sign shim 用 `export * from '@zplayer/shared/core'`。但 `unplugin-auto-import`（`vite.config.ts:198` `dirs` 含 `src/utils` + `src/api`）扫 shim 时展开 `export *`，带出 `shared/core/http.ts` 的 `proxyUrl`/`http`/`useHttpClient`/`proxyResourceUrl`，跟 mobile `src/api/http.ts` 同名 export 冲突 → dev:h5 启动报 4 个 "Duplicated imports ... ignored" 警告。

功能无害（shared 的被 ignored，mobile 的 used），但警告烦人 + 误导（看起来 shared 跟 mobile 冲突）。

**修复**：shim 改精确 re-export wbi-sign 的 4 个 public（`BILI_HEADERS`/`wbiSign`/`getWbiKeys`/`signedGet`），不带 `shared/core` 的 http/types：
```ts
export { BILI_HEADERS, wbiSign, getWbiKeys, signedGet } from '@zplayer/shared/core'
```

验证：dev:h5 启动 Duplicated imports 警告消失。

**教训**：shim `export *` 在 auto-import 环境下容易带出多余 export 跟其他模块冲突。shim 应精确 re-export 实际需要的命名（grep 引用方确认 bilibili adapter 只 import `BILI_HEADERS` + `signedGet`，shim 导出 wbi-sign 全部 4 个 public 留余量）。Task 6 的 format-time shim（同模式）也要注意。

### Gap 13: turbo 缓存误 commit + .gitignore 漏 .turbo/（已修正）

Task 4 commit `bd5a1e3` 误把 turbo 本地缓存（`.turbo/cache/*` + `packages/shared/.turbo/turbo-build.log`）commit 进 git。turbo 缓存每次 build 会改，污染 git。

**根因**：根 `.gitignore`（Task 2 搭 workspace 骨架时建的）没 `.turbo/`。turbo 文档明确推荐 `.gitignore` 加 `.turbo/`。Task 2 没加，Task 4 `build:shared` 触发缓存生成，暴露遗漏。

**修复**：
- `.gitignore` 加 `.turbo/`
- `git rm --cached -r .turbo/ packages/shared/.turbo/`（从 git 删，本地保留缓存）

**教训**：搭 monorepo 骨架（Task 2）时 `.gitignore` 要同步加 `.turbo/`（turbo 缓存）。Task 2 的 `.gitignore` 检查时漏了（只有 node_modules/dist/.auto-imports.d.ts/.components.d.ts 等）。

### Gap 14: BSD sed BRE 不支持 `\|` 交替，plan sed 改用 ERE（已修正）

plan Task 6 Step 3/6 的 sed 用 `\(site\|history\|...\)`（BRE 交替）。但 macOS BSD sed 默认 BRE **不支持 `\|` 交替**（字面匹配），导致 `@/stores/site` + `@/adapters/types|factory` 没改（只 `@/api/http` + `@/utils*` 无交替的改了）。

**修复**：改用 ERE（`sed -E`）+ `(site|history|...)` + `#` 分隔符（避免 ERE 的 `|` 跟 sed 分隔符 `|` 冲突）：
```bash
sed -i '' -E "s#from '@/stores/(site|history|favorite|player|setting)'#from '@zplayer/shared/video'#g" ...
```

**教训**：macOS BSD sed 跟 GNU sed 行为差异大。BRE `\|` 在 BSD 不支持，要用 `-E`（ERE）。跨平台 sed 脚本优先 ERE。

### Gap 15: stores persist 选项需 pinia-plugin-persistedstate module augmentation（已修正）

5 个 video store（site/history/favorite/player/setting）用 `persist` 选项（pinia-plugin-persistedstate）。mobile 时 main.ts `import { createPersistedState } from 'pinia-plugin-persistedstate'` 触发 module augmentation（让 persist 成为 DefineSetupStoreOptions 合法属性）。

shared 包没 main.ts，stores 用 persist 但没文件 import pinia-plugin-persistedstate → tsc 不加载 augmentation → `persist does not exist in DefineSetupStoreOptions` 错误（5 个 store）。

**修复**：
- shared `package.json` `dependencies` 加 `pinia-plugin-persistedstate: ^3.2.1`
- shared `src/global.d.ts` 加 `import 'pinia-plugin-persistedstate'`（side-effect 触发 tsc 加载 augmentation）

**教训**：pinia plugin 的 module augmentation 靠"某文件 import 该 plugin"触发。包内 stores 用 plugin 增强的选项时，包内必须有文件 import plugin（否则 tsc 不识别）。main.ts 注入 plugin 是运行时，编译时类型增强要单独 import。

### Gap 16: site.ts import ./default-sites.json，json 没搬（已修正）

site.ts import `./default-sites.json`（内置默认视频源）。git mv site.ts 时没搬 json → `Cannot find module './default-sites.json'`。

**修复**：`git mv apps/mobile/src/stores/default-sites.json → packages/shared/src/video/stores/default-sites.json`（跟 site.ts 同目录）。grep 确认只 site.ts 用。

**教训**：搬 store 时，store import 的本地资源（json 等）要一起搬。git mv 单文件容易漏配套资源。

### Gap 17: site.ts 用 __INCLUDE_DEFAULT_SOURCES__ 构建时常量（已修正）

site.ts 用 `__INCLUDE_DEFAULT_SOURCES__`（mobile vite define 构建时常量，控制是否内置默认源）。shared tsc 不识别 → `Cannot find name '__INCLUDE_DEFAULT_SOURCES__'`。

**修复**：shared `src/global.d.ts` 加 `declare global { const __INCLUDE_DEFAULT_SOURCES__: boolean }`（因 global.d.ts 加 import 变 module，用 declare global 保持常量全局可见）。tsc 编译时识别类型，运行时值由 mobile/desktop vite define 注入。desktop Task 7 配置 vite define。

**教训**：构建时常量（vite define）跨包使用时，包内要 declare 类型（tsc 编译）。各端 vite define 注入运行时值。

### Gap 18: @zplayer/m3u8-strip 加 extractHostname export（Task 7 desktop 用，已修正）

desktop ad-strip-loader（hls.js custom loader，desktop 特有）import `{ stripM3u8Ads, defaultRewriteUri, extractHostname }` from './index'（desktop data 副本 index.ts）。Task 7 删 data/ 后，extractHostname 找不到（@zplayer/m3u8-strip 没 export extractHostname，连 internal 都没有；Task 3 抽包时 mobile 自己用 local extractHostname 副本，没搬进包）。

**修复**：`@zplayer/m3u8-strip/src/index.ts` 加 `extractHostname` export（从 desktop data index.ts 复制实现，处理 userinfo@ + port）。extractHostname 是通用工具（从 URL 提取 hostname 传给 stripM3u8Ads），适合 m3u8-strip 包。

**教训**：抽公共算法包时（Task 3），grep 所有调用方用的 export（含 extractHostname 这种"调用方用但 mobile 自带 local 副本"的），全部搬进包。Task 7 desktop 用才暴露 Task 3 的遗漏。

### Gap 19: electron postinstall 卡 GitHub（workspace 圈入 desktop，已修正）

Task 7 改 pnpm-workspace.yaml 改回 `apps/*`（圈 desktop）。pnpm install 触发 electron postinstall（`node install.js`）从 GitHub CDN 下载 electron 二进制（国内卡死，Task 2 Gap 3 同坑）。即使 apps/desktop/node_modules/electron/dist/ 已装（desktop 独立 install 时），workspace 模式下 electron 在 .pnpm store 重装，postinstall 重新下载。

**修复**：`.npmrc` 加 `electron_mirror=https://npmmirror.com/mirrors/electron/` + install 时 env `ELECTRON_MIRROR` 双保险（@electron/get 读 .npmrc + env）。重装 21.6s 成功（从 npmmirror 下载，不卡）。

**教训**：workspace 圈入含 electron 的 package 时，必须配 electron_mirror（Task 2 已踩，Task 7 复发）。.npmrc electron_mirror 持久（未来 install 都用）。

### Gap 20: desktop 复用现有 uni-shim，不新建 uni-global from scratch（已修正）

plan Task 7 Step 3 假设 desktop 从头建 uni-global.ts。实际 desktop **已有完整 uni-shim/**（nav.ts/ui.ts/storage.ts，commit 73a50f8 引入）：nav（navigateTo 走 vue-router）+ ui（showToast/showModal 走 naive-ui emitter）+ storage（localStorage）。

**修复**：复用现有 uni-shim，新建 src/uni-global.ts 只做组合（`createUniGlobal()` 把 uni-shim 的 nav/ui/storage 函数组装成 uni 对象）+ `declare global { Window.uni }`。main.js `setRouter(router)` 后 `window.uni = createUniGlobal()`。

**教训**：改造前 grep 现有架构，复用已有 shim，不重复造。plan 假设"从头建"，实际 desktop 已有。

### Gap 21: pinia 3 exports 严格 + vite import-analysis 兼容（pnpm patch 持久化，已修复）

Task 7 后 `pnpm dev:h5` 报 `Package subpath './dist/pinia.mjs' is not defined by "exports" in pinia/package.json`（多处：main.ts/stores/*/@zplayer_shared_video 预构建）。

**根因**：pinia 3.0.4 的 exports 只定义 `.`（主入口）+ `./package.json`，无 `./dist/*` subpath。vite 5.4.21 的 `import-analysis` 运行时把 `pinia` 解析重写到 `pinia/dist/pinia.mjs`，触发 Node ESM subpath 检查失败（pinia 2 exports 宽松不报，pinia 3 严格报错）。Task 5/6 dev:h5 通过是 `.vite/deps` 缓存碰巧预构建了 pinia，Task 7 install（圈 desktop）后缓存失效暴露。

**尝试 optimizeDeps include pinia**（失败）：触发 esbuild `entry point pinia cannot be marked as external`（uni-app vite 链路 + esbuild external 冲突）。

**修复**：pinia `package.json` exports 加 `"./dist/*": "./dist/*"` 通配（让 subpath 检查通过；实际加载走 `.` 主入口的 `import` 条件，通配值不重要）。
- `pnpm patch pinia@3.0.4` 交互式 prompt 非交互难驱动 → 用 `npm pack pinia@3.0.4` + 手动 `diff` 生成 `patches/pinia@3.0.4.patch`
- root `package.json` 加 `pnpm.patchedDependencies["pinia@3.0.4"] = "patches/pinia@3.0.4.patch"`
- `pnpm install` 应用 patch（pinia exports 含 `./dist/*`）

验证：dev:h5 ready + pinia exports 错误 0 + 首页 200 + STABLE。

**教训**：
1. 依赖升级（pinia 2→3）可能暴露下游工具（vite）的 exports 解析 bug。升级后真机验证（dev:h5）必跑，不能只靠编译。
2. Task 5/6 dev:h5 通过是 `.vite/deps` 缓存假阳性（缓存掩盖运行时 exports 问题）。删 `.vite/deps` 重启才能暴露。
3. `pnpm patch` 交互式非交互难驱动，`npm pack` + 手动 diff 是可靠替代。

### Gap 22: music factory top-level new adapter 加载顺序（ESM import 链早于 setPlatformHttp，已修复）

Task 5 后 dev:h5 跑报 `PlatformHttp 未注入` at `new MiguAdapter → MusicAdapterBase.useHttpClient`（factory.ts:20）。

**根因**：music `factory.ts` top-level `register(new XxxAdapter())`（line 16-22，7 个 adapter 模块加载时实例化）。每个 new 调 MusicAdapterBase 构造 → `useHttpClient` → `impl()`。但 factory 在 ESM import 链中加载（App.vue 依赖链含 useMusic/useMusicBrowse → factory），**早于** main.ts 的 `setPlatformHttp` 模块代码（ESM spec：import 在模块代码前执行）→ `_impl` 仍 null → 抛错。

Task 5 dev:h5 没暴露：首页不触发 music factory registerAll（vite tree-shake 或加载顺序碰巧没在 setPlatformHttp 前加载 factory）。

**修复**：music factory 改 lazy 注册（`registerAll()` 首次 get 时调，此时 setPlatformHttp 已执行）。所有 export 函数（getMusicAdapter/getAllMusicPlatforms/getHot*/getArtistHotSongs）registerAll。

**novel factory 也 top-level new 但不需改**：novel adapter 构造**不调 useHttpClient**（用 fetchText/fetchJSON from `utils.ts`，action 运行时调 http）。novel factory top-level new 构造不抛。

**video factory 无 top-level new**：`createAdapter(site)` 函数（运行时传 site 实例化），OK。

**教训**：
1. 依赖注入（setPlatformHttp）+ ESM 加载顺序：模块 top-level 代码（factory 的 `new`）在 main.ts 模块代码（setPlatformHttp）前执行（import 链）。factory 应 lazy（运行时实例化），不能 top-level new 注入依赖的 adapter。
2. Task 5 改 base.ts `useHttpClient` 从本地 lazy 单例 → shared 注入后，music factory top-level new 成为定时炸弹。Task 5 review 应 grep factory top-level new。
3. 验证 dev:h5 只看首页不够（首页不触发 music factory），要测各 tab（音乐/小说）才暴露 factory 加载顺序问题。
