# Monorepo 架构改造 + 音乐模块补齐 desktop

**日期**：2026-08-03
**状态**：spec（待 review → 出实施 plan）
**参考项目**：`/Users/songyu/wlsk/singer-memorial`（`@zplayer/shared` + `apps/desktop` + `apps/mobile` + `apps/backend` 的 Turborepo monorepo）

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
- 创建 `packages/shared`，一期填充 **core + video + music**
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
    └── shared/                  # @zplayer/shared
        ├── src/
        │   ├── core/            # platform 接口 + types + http 注入点 + uni-global 类型
        │   ├── video/           # 视频 adapter + store + composable + utils
        │   └── music/           # 音乐 adapter + store + composable（一期补齐）
        ├── tsconfig.json        # 继承 base，declaration: true，outDir: dist
        └── package.json         # build: tsc，多入口 exports
```

**YAGNI**：`novel/` `iptv/` `cache/` 目录等后续 spec 补齐时再建，一期不预创建空目录。

### 4.1 `pnpm-workspace.yaml`

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

### 4.2 根 `package.json`（只放 turbo，scripts 全部 `turbo run --filter`）

```json
{
  "name": "zplayer",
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
  "devDependencies": {
    "turbo": "^2.4.4"
  },
  "packageManager": "pnpm@9.0.0"
}
```

### 4.3 `turbo.json`

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**", "dist-electron/**"] },
    "build:h5": { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "build:app": { "dependsOn": ["^build"], "outputs": ["unpackage/**"] },
    "build:win": { "dependsOn": ["^build"], "outputs": ["release/**"] },
    "build:mac": { "dependsOn": ["^build"], "outputs": ["release/**"] },
    "dev": { "cache": false, "persistent": true },
    "dev:app": { "cache": false, "persistent": true },
    "lint": {},
    "test": { "dependsOn": ["^build"], "outputs": ["coverage/**"] },
    "typecheck": { "dependsOn": ["^build"] }
  }
}
```

### 4.4 `packages/shared/package.json`（多入口 exports，tsc 编译）

```json
{
  "name": "@zplayer/shared",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": { "build": "tsc" },
  "exports": {
    ".": { "import": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }, "types": "./dist/index.d.ts" },
    "./core": { "import": { "types": "./dist/core/index.d.ts", "default": "./dist/core/index.js" }, "types": "./dist/core/index.d.ts" },
    "./video": { "import": { "types": "./dist/video/index.d.ts", "default": "./dist/video/index.js" }, "types": "./dist/video/index.d.ts" },
    "./music": { "import": { "types": "./dist/music/index.d.ts", "default": "./dist/music/index.js" }, "types": "./dist/music/index.d.ts" }
  },
  "dependencies": { "pinia": "^2.3.1", "md5": "^2.3.0" },
  "peerDependencies": { "vue": "^3.5.0" },
  "devDependencies": { "typescript": "^5.9.2", "vue": "^3.5.0", "@types/md5": "^2.3.6" }
}
```

## 5. Shared 包边界

### 5.1 进 `@zplayer/shared`

- `adapters/`（video/music 的全部 adapter + factory）
- `stores/`（site/history/favorite/player/setting/music 系列）
- `composables/`（useFilm/useSource/useMusic 系列）
- `utils/`（m3u8-ad-strip / wbi-sign / 纯逻辑工具）
- `types/`（共享类型）

### 5.2 留各端

- `pages/` `views/` `components/`（UI 层两端完全不同）
- `layouts/`（mobile tabbar/default，desktop 自定义）
- `router/`（mobile 用 uni-pages，desktop 用 vue-router）
- `App.vue` / `main.ts`（入口）
- `uni_modules/` / `electron/`（端独有）
- **`api/http.ts` 传输层实现**（mobile `uni.request` / desktop `fetch`）—— 只接口进 shared

## 6. Platform 策略（方案 C）

Shared 包代码会遇到 4 类 platform 差异，处理方式不同：

| API 类别 | 处理方式 | 理由 |
|---|---|---|
| **`http`（HttpClient）** | **依赖注入** | class 需实例化，注入比全局干净；两端实现已对齐签名 |
| **`uni.showToast` / `showModal` / `navigateTo` / `getStorageSync`** | **全局 `window.uni` shim** | 简单函数调用，全局 shim 改动最小；mobile 代码原样进 shared 零改动 |
| **`uni.createSelectorQuery`（z-paging 测量）** | 不进 shared | 只在 mobile 页面层用，desktop 不用 z-paging |
| **`uni.hideTabBar` / `setTabBarItem`** | 不进 shared | 端独有逻辑，desktop 无原生 tabBar |

### 6.1 `core/http.ts`（注入点）

```ts
// packages/shared/src/core/http.ts
import type { HttpClient, HttpRequestOptions, HttpResponse } from './types'

let _client: HttpClient | null = null

export function setHttpClient(c: HttpClient) { _client = c }

export function useHttpClient(): HttpClient {
  if (!_client) throw new Error('HttpClient 未注入，请在 main.ts 启动时调 setHttpClient()')
  return _client
}

// 兼容旧签名，adapter 不用改
export const http = <T>(o: HttpRequestOptions): Promise<HttpResponse<T>> => useHttpClient().request<T>(o)
export const proxyUrl = (u: string): string => useHttpClient().proxyUrl(u)
export const proxyResourceUrl = (u: string): string => useHttpClient().proxyResourceUrl(u)
```

### 6.2 `HttpClient` 接口（含 platform-specific 的 `proxyUrl`）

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

export interface HttpClient {
  get<T = any>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  post<T = any>(url: string, data?: any, opts?: { params?: Record<string, any>; headers?: Record<string, string>; timeout?: number }): Promise<T>
  request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>>
  // platform-specific：mobile H5 加 /__proxy/ 前缀，APP/desktop 原样返回
  proxyUrl(url: string): string
  proxyResourceUrl(url: string): string
}
```

### 6.3 各端启动注入

```ts
// apps/mobile/src/main.ts
import { setHttpClient } from '@zplayer/shared/core'
import { UniHttpClient } from './api/http'  // 本地实现（uni.request）
setHttpClient(new UniHttpClient())
```

```js
// apps/desktop/src/main.js
import { setHttpClient } from '@zplayer/shared/core'
import { FetchHttpClient } from './api/http'  // 本地实现（fetch）
import { createUniGlobal } from './uni-global'
setHttpClient(new FetchHttpClient())
window.uni = createUniGlobal()  // 组装现有 uni-shim 成全局对象
```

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

**关键效果**：mobile 的 adapter/store/composable 代码进 shared 包**零改动**（继续 `uni.showToast(...)` / `import { http } from '@zplayer/shared/core'`），desktop 删掉 `data/` 目录改为从 `@zplayer/shared` import。

## 7. Mobile 迁移到 `apps/mobile/`

### 7.1 移动清单（`git mv` 保留历史）

| 移到 `apps/mobile/` | 留根目录 |
|---|---|
| `src/` `manifest.config.ts` `pages.config.ts` `vite.config.ts` `uno.config.ts` `tsconfig.json` `index.html` `package.json`（改名 `@zplayer/mobile`，加 `@zplayer/shared: workspace:*`）`.npmrc` `.nvmrc` `vitest.config.ts` | `apps/` `packages/` `pnpm-workspace.yaml` `turbo.json` 根 `package.json` `tsconfig.base.json` `CLAUDE.md` `CONTEXT.md` `docs/` `scripts/` `check.cjs` |
| `unpackage/`（构建产物，建议 gitignore 后重建） | `android-sdk/`（太大，建议独立 .gitignore 或移出仓库） |

### 7.2 HBuilderX 兼容性

HBuilderX 靠目录里的 `manifest.json` 识别项目。迁移后**关闭旧项目，重新"打开目录"指向 `apps/mobile/`**。`pages.json` / `manifest.json` 生成路径不变（都相对 `apps/mobile/`），真机调试和云打包不受影响。

**Fallback**：如果重度依赖"打开仓库根就能识别 mobile"的工作流，mobile 保留在根 + `pnpm-workspace.yaml` 额外加根包配置（非标准但可用）。一期默认采用标准结构（mobile 移到 `apps/mobile/`）。

### 7.3 `apps/mobile/vite.config.ts` 调整

- `@/` 别名仍指向 `src/`（移动后相对 `apps/mobile/src/`，无需改）
- `unplugin-auto-import` 扫描目录：**只去掉已搬到 shared 的子目录**（如 `src/adapters/`），保留 mobile 独有的 composable/store（`useStatusBar` / `useTheme` / `usePinchZoom` / `site-health` / `mini-player` 等）。**shared 包导出的 `ref`/`computed` 等不自动注入**——shared 包内容必须显式 `import from '@zplayer/shared'`（详见风险 #4）
- `@uni-helper/vite-plugin-uni-pages` 扫描 `src/pages/` 不变
- 新增：Vite optimizeDeps include `@zplayer/shared`（确保 dev 模式能解析 workspace 包）

## 8. 音乐模块补齐 desktop

### 8.1 业务层进 shared 包

| 层 | 来源（mobile） | 去向（shared） | 工作量 |
|---|---|---|---|
| adapter | `src/adapters/music/`（base + factory + migu/qianqian/kugou/qq/kuwo/netease/bilibili） | `packages/shared/src/music/adapters/` | 中 — kugou/qq/kuwo/netease 的自定义 `request`（直接调 `uni.request`）改成 `useHttpClient()`；bilibili 的 WBI sign + `http()` 改成从 `@zplayer/shared/core` import |
| stores | `music.ts` / `music-favorite.ts` / `music-history.ts` / `music-search-history.ts` / `mini-player.ts` | `packages/shared/src/music/stores/` | 小 |
| composables | `useMusic.ts` / `useMusicBrowse.ts` / `useMusicLyrics.ts` | `packages/shared/src/music/composables/` | 小 |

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
| 1.1 | 搭 workspace 骨架（`pnpm-workspace.yaml` / `turbo.json` / 根 `package.json` / `tsconfig.base.json`） | `pnpm install` 成功，`pnpm -r ls` 列出 3 个包 |
| 1.2 | mobile 迁移到 `apps/mobile/` + `git mv` 全部配置文件 | HBuilderX 打开新目录正常 + `pnpm dev:h5` 启动正常 |
| 1.3 | 创建 `packages/shared` 骨架（`core/http.ts` 注入点 + `core/types.ts` + `tsconfig.json` + `package.json` exports） | `pnpm build:shared` 产 `dist/` |
| 1.4 | **视频模块进 shared**（adapter + store + composable + utils 搬入，处理 http 注入） | mobile 视频功能改 import 后验证不变 |
| 1.5 | desktop 删除 `data/` 目录，改 import `@zplayer/shared/video` + `@zplayer/shared/core`，main.js 注入 FetchHttpClient + createUniGlobal | desktop 视频功能完全不变（Home/Detail/Player/Search/Sources/Favorites/Settings 全过） |

**Phase 1 验收**：mobile + desktop 视频功能零回归，视频业务代码只此一份。

### Phase 2：音乐模块补齐 desktop

| Step | 内容 | 验收 |
|---|---|---|
| 2.1 | music 业务层进 shared（adapter + stores + composables），处理 4 个 adapter 自定义 request → `useHttpClient()` | `pnpm build:shared` 通过 |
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
| 2 | pnpm 符号链接破坏 uni-app APP 端编译 | `pnpm dev:app` / APP 打包失败 | `node_modules/.pnpm` 符号链接 HBuilderX 编译器可能不识别；验证 `pnpm dev:app` + 真机安装包 |
| 3 | `pinia-plugin-persistedstate` 跨包存储介质差异 | 收藏/历史跨端串数据或丢失 | shared store `persist: true` 在两端各写各的（mobile uni storage / desktop localStorage），验证收藏/历史跨端独立正常 |
| 4 | `unplugin-auto-import` 不扫 `packages/shared/src` | shared 包导出的 ref/computed 等不自动注入 | shared 包内容必须显式 `import from '@zplayer/shared'`；或扩展 mobile `vite.config.ts` auto-import dirs 加 `../../packages/shared/src` |
| 5 | http 注入时序 | adapter 在 `setHttpClient()` 前被调用 → throw | adapter 只在方法调用时用 http（不在 module load 时）；`setHttpClient()` 在 main.ts 顶部、任何 store/adapter 使用前执行 |
| 6 | m3u8-ad-strip 三处一致性破坏 | mobile APP 端 pLoader 广告过滤失效 | `ploader-string.ts` 的 IIFE 字符串进 shared 包后，验证 mobile APP 端 feifei/ffzy 广告过滤仍正常（按 CLAUDE.md 诊断命令 curl variant + node 跑算法） |
| 7 | vite 路径别名 `@/` 失效 | mobile H5 dev 启动失败 | mobile `vite.config.ts` 的 `@/` → `src/`，移动后仍相对 `apps/mobile/src/`；验证 H5 dev 正常 |
| 8 | `proxyUrl` 行为差异 | mobile H5 不走代理撞 CORS | mobile 的 `UniHttpClient.proxyUrl` 保留 H5 加 `/__proxy/` 逻辑；desktop `FetchHttpClient.proxyUrl` 原样返回（Electron 用 session.webRequest 绕 CORS） |
| 9 | turbo 缓存 + uni-app 产物路径 | build 缓存命中错误产物 | `outputs` 精确声明：mobile `dist/` `unpackage/`，desktop `dist/` `dist-electron/` `release/` |

## 11. 验收清单（最终）

- [ ] `pnpm install` 在仓库根成功，3 个包互相解析为 `workspace:*`
- [ ] `pnpm dev:h5` mobile H5 启动，视频 + 音乐功能全过
- [ ] `pnpm dev:app` + HBuilderX 真机调试 mobile，视频 + 音乐功能全过（含 APP 端 m3u8 广告过滤）
- [ ] `pnpm dev:desktop` desktop 启动，视频功能全过（零回归）+ 音乐 7 源搜索/播放/收藏/历史可用
- [ ] `pnpm build:shared` 产 `packages/shared/dist/`
- [ ] `pnpm build:h5` / `pnpm build:win` / `pnpm build:mac` 全部成功
- [ ] 仓库内**没有任何"从主项目复制"的副本代码**（`apps/desktop/src/data/` 已删除）
- [ ] CLAUDE.md 更新：移除"三处/双端一致性手工同步"相关约定，改为"shared 包单一来源"
