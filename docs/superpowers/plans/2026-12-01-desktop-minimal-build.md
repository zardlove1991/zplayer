# 桌面极简构建 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 产出一个只保留视频播放链路的桌面极简构建（Electron + Tauri 双壳），且全量构建行为不变。

**Architecture:** 构建期变体（`VITE_APP_VARIANT=minimal`）+ 双壳共用的 Vite alias 表；极简分支使用全新的入口、路由、App 壳与设置页，全量 `App.vue` / `createDesktopApp.ts` / `router/index.js` / `Sidebar.vue` / `Settings.vue` 原样不动。可选能力经 `AppPlatformConfig.features` 注入关闭。

**Tech Stack:** Vue 3 + Vite 6 + Electron 40 + Tauri 2 + Pinia + Naive UI + Vitest

**Spec:** `docs/superpowers/specs/2026-11-30-desktop-minimal-build-design.md`

## Global Constraints

- 只在桌面端做；`packages/desktop-ui` 是 Electron 与 Tauri 共用渲染层，变体逻辑必须放在这一层。
- 不设 `VITE_APP_VARIANT` 时 = 全量构建，行为与产物结构不得变化。
- 极简构建：`productName` = `ZPlayer Lite`，Electron `appId` / Tauri `identifier` = `com.zplayer.lite`。
- 极简不内置视频源；不做 WebDAV/同步/配置二维码；不做自动更新。
- 极简保留全部播放能力：换源、线路、弹幕、画质、倍速、跳片头尾、记忆进度、m3u8 广告过滤。
- 注释用中文；新增依赖只允许 `apps/desktop-tauri` 的 `cross-env`（devDependency）。
- Node >= 20，pnpm 9.9；命令从仓库根目录执行。
- 每个任务结束提交一次，提交信息用 `feat(desktop): ...` / `fix(desktop): ...`。

## Review Focus

1. **全量回归**：所有 `features` 缺省 true、alias 全量分支指向原文件；一旦漏默认值，全量会丢缓存/投屏/搜索发现。Task 2 的 helper 测试与 Task 7 的四矩阵构建锁定。
2. **Tauri 极简播放**：漏注入 `mediaStreamUrl` 会让 Tauri 媒体流绕过 Rust 桥。Task 5 的 `minimalAppPlatformConfig` 测试锁定。
3. **Electron 数据隔离**：只改 `appId` 不会改 userData；必须 `extraMetadata.productName`。Task 6 的打包冒烟检查 `%APPDATA%\ZPlayer Lite`。
4. **死入口**：播放页缓存/磁力/投屏/识图、源管理本地脚本/聚合插件提示、托盘宠物项。Task 2/6 的入口门控与冒烟清单锁定。
5. **源导入导出形状**：完整版导出 `Site[]`，极简导入 `normalizeImport` 必须能吃。Task 6 的导出实现与 Task 7 的端到端冒烟锁定。

---

### Task 1: 构建变体 alias 骨架（全量行为不变）

**Files:**
- Create: `packages/desktop-ui/variant/alias.js`
- Create: `packages/desktop-ui/src/index.minimal.ts`（临时 `export * from './index'`，Task 5 替换）
- Create: `packages/desktop-ui/variant/alias.test.ts`
- Modify: `apps/desktop/vite.config.js`
- Modify: `apps/desktop-tauri/vite.config.ts`

**Interfaces:**
- Produces: `variantAliases(uiRoot: string, minimal: boolean): Array<{ find: RegExp, replacement: string }>`
- Produces: `index.minimal.ts` 暂时与 `index.ts` 导出相同，供两个壳在极简 env 下先跑通构建。

- [ ] **Step 0: 记录全量基线**

Run:
```bash
pnpm --filter zplayer-desktop build
ls apps/desktop/dist/assets | sort > /tmp/zplayer-full-baseline.txt
ls -l apps/desktop/dist/assets | sort > /tmp/zplayer-full-baseline-sizes.txt
```
Expected: 构建成功；两个基线文件生成，Task 7 用它对比。

- [ ] **Step 1: 写失败测试**

`packages/desktop-ui/variant/alias.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { variantAliases } from './alias'

const uiRoot = '/repo/packages/desktop-ui/src'

describe('variantAliases', () => {
  it('root alias 只匹配裸包名，不吞子路径', () => {
    const [root] = variantAliases(uiRoot, true)
    expect(root.find.test('@zplayer/desktop-ui')).toBe(true)
    expect(root.find.test('@zplayer/desktop-ui/entries/boot')).toBe(false)
  })

  it('minimal / full 指向不同入口', () => {
    expect(variantAliases(uiRoot, true)[0].replacement).toBe(`${uiRoot}/index.minimal.ts`)
    expect(variantAliases(uiRoot, false)[0].replacement).toBe(`${uiRoot}/index.ts`)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run variant/alias.test.ts`
Expected: FAIL — `Cannot find module './alias'`.

- [ ] **Step 3: 实现 `variantAliases`**

`packages/desktop-ui/variant/alias.js`：

```js
export function variantAliases(uiRoot, minimal) {
  return [
    {
      find: /^@zplayer\/desktop-ui$/,
      replacement: `${uiRoot}/${minimal ? 'index.minimal.ts' : 'index.ts'}`,
    },
  ]
}
```

`packages/desktop-ui/src/index.minimal.ts`：

```ts
// 临时：Task 5 替换为极简 bootstrap。先让最小构建走通 alias。
export * from './index'
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run variant/alias.test.ts`
Expected: PASS.

- [ ] **Step 5: 接入两个 Vite 配置**

`apps/desktop/vite.config.js`：
- 顶部加 `import { variantAliases } from '../../packages/desktop-ui/variant/alias.js'`。
- 把 `export default defineConfig({` 改为函数式：
  ```js
  export default defineConfig(() => {
    const minimal = process.env.VITE_APP_VARIANT === 'minimal'
    const uiRoot = path.resolve(__dirname, '../../packages/desktop-ui/src')
    return {
  ```
- `resolve.alias` 改为数组：
  ```js
  alias: [...variantAliases(uiRoot, minimal), { find: '@', replacement: uiRoot }],
  ```
- `define` 增加版本号（供极简关于页）：
  ```js
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(
      JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8')).version,
    ),
  },
  ```
- 文件末尾把原来的 `})` 改为 `} })`。

`apps/desktop-tauri/vite.config.ts` 同构：
- `import { readFileSync } from 'node:fs'`。
- `import { variantAliases } from '../../packages/desktop-ui/variant/alias.js'`。
- `defineConfig(() => { const minimal = ...; const uiRoot = fileURLToPath(new URL('../../packages/desktop-ui/src', import.meta.url)); const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')).version; return {...} })`。
- `alias: [...variantAliases(uiRoot, minimal), { find: '@', replacement: uiRoot }]`。
- `define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) }`。

- [ ] **Step 6: 验证四矩阵构建**

Run（全量，记录改动前的主 JS 体积）：
```bash
pnpm --filter zplayer-desktop build
pnpm --filter zplayer-desktop-tauri build
```
Run（极简，临时入口应与全量一致）：
```bash
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop build
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop-tauri build
```
Expected: 四者全部成功；全量两次构建的 `dist/assets` chunk 名称集合一致。

- [ ] **Step 7: 提交**

```bash
git add packages/desktop-ui/variant packages/desktop-ui/src/index.minimal.ts apps/desktop/vite.config.js apps/desktop-tauri/vite.config.ts
git commit -m "feat(desktop): 构建变体 alias 骨架" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: `features` 能力开关、入口门控与源配置导出

**Files:**
- Modify: `packages/app-core/src/platform/context.ts`
- Modify: `packages/desktop-ui/src/views/Player.vue`
- Modify: `packages/desktop-ui/src/views/Sources.vue`
- Modify: `packages/desktop-ui/src/views/Search.vue`
- Modify: `packages/desktop-ui/src/components/settings/AboutSettings.vue`
- Create: `packages/desktop-ui/src/views/source-export.ts`
- Test: `packages/desktop-ui/src/platform/features.test.ts`
- Test: `packages/desktop-ui/src/views/source-export.test.ts`
- Test: `packages/desktop-ui/src/components/settings/AboutSettings.minimal.test.ts`

**Interfaces:**
- Produces: `PlatformFeatures`（全部可选布尔）、`getAppPlatformFeatures(): Required<PlatformFeatures>`、`AppPlatformConfig.features?: PlatformFeatures`。
- Produces: `serializeSitesForExport(sites: Site[]): string`（缩进 2 的 `Site[]` JSON）。
- Produces: `AboutSettings` props `showUpdater?: boolean`（默认 true）、`version?: string`、`appName?: string`（默认 `ZPlayer Desktop`）。
- Consumes: 现有 `getAppPlatform()` / `setAppPlatform()`。

- [ ] **Step 1: 写失败测试**

`packages/desktop-ui/src/platform/features.test.ts`：

```ts
// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { getAppPlatformFeatures, setAppPlatform } from '@zplayer/app-core/platform/context'

afterEach(() => setAppPlatform({ features: undefined }))

describe('getAppPlatformFeatures', () => {
  it('缺省全部为 true', () => {
    expect(getAppPlatformFeatures()).toEqual({
      cache: true, torrent: true, cast: true, identify: true,
      localTvbox: true, aggregatePlugin: true, discover: true,
    })
  })

  it('显式 false 覆盖，未指定项保持 true', () => {
    setAppPlatform({ features: { cache: false, discover: false } })
    expect(getAppPlatformFeatures()).toMatchObject({ cache: false, discover: false, torrent: true })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/platform/features.test.ts`
Expected: FAIL — `getAppPlatformFeatures` 未导出。

- [ ] **Step 3: 实现类型与 helper**

`packages/app-core/src/platform/context.ts`：

```ts
export interface PlatformFeatures {
  cache?: boolean
  torrent?: boolean
  cast?: boolean
  identify?: boolean
  localTvbox?: boolean
  aggregatePlugin?: boolean
  discover?: boolean
}

const DEFAULT_PLATFORM_FEATURES: Required<PlatformFeatures> = {
  cache: true, torrent: true, cast: true, identify: true,
  localTvbox: true, aggregatePlugin: true, discover: true,
}

export function getAppPlatformFeatures(): Required<PlatformFeatures> {
  return { ...DEFAULT_PLATFORM_FEATURES, ...config.features }
}
```

- `AppPlatformConfig` 加 `features?: PlatformFeatures`。
- `HomePlatformHooks.hero` 改为 `hero?: Component`（`Home.vue:374` 已有 `v-if` 守卫）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/platform/features.test.ts`
Expected: PASS.

- [ ] **Step 5: 播放页入口门控**

`Player.vue`：
- setup 顶部：`const features = getAppPlatformFeatures()`，import 自 `@zplayer/app-core/platform/context`。
- `injectCacheButton`（`:234`）第一行加 `if (!features.cache) return`。
- 识图按钮（`:1742`）条件改为 `v-if="sharePanel.kind === 'image' && features.identify"`。
- 磁力按钮（`:1795`）加 `v-if="features.torrent"`。
- 投屏按钮（`:1799`）加 `v-if="features.cast"`。

- [ ] **Step 6: 源管理入口门控**

`Sources.vue`：
- import `getAppPlatformFeatures`，setup 加 `const features = getAppPlatformFeatures()`。
- 三处「本地脚本」按钮（`:491`、`:517`、`:567`）加 `v-if="features.localTvbox"`。
- 空态提示（`:568`）改为：
  ```html
  <div class="default-hint">{{ features.aggregatePlugin ? '请通过「设置 → 聚合插件」加载资源' : '请通过「JSON 导入」添加源' }}</div>
  ```

- [ ] **Step 7: 写源配置导出失败测试**

`packages/desktop-ui/src/views/source-export.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { serializeSitesForExport } from './source-export'

describe('serializeSitesForExport', () => {
  it('输出 Site[] JSON，字段完整', () => {
    const text = serializeSitesForExport([
      { id: 'a', name: '源A', url: 'https://example.com/api', type: 't1', enabled: true },
    ])
    const parsed = JSON.parse(text)
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed[0]).toMatchObject({ id: 'a', name: '源A', url: 'https://example.com/api', type: 't1', enabled: true })
  })
})
```

- [ ] **Step 8: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/views/source-export.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 9: 实现导出 helper 与按钮**

`views/source-export.ts`：

```ts
import type { Site } from '@zplayer/shared/video'

export function serializeSitesForExport(sites: Site[]): string {
  return JSON.stringify(sites, null, 2)
}
```

`Sources.vue`：
- import `serializeSitesForExport`；新增 `exportText = ref('')`、`showExportModal = ref(false)`。
- `async function exportSites()`：`const text = serializeSitesForExport(siteStore.sites)`；先 `await navigator.clipboard.writeText(text)` 并 toast `已复制 N 个源`；catch 时 `exportText.value = text; showExportModal.value = true`。
- 在两个操作行（PageHeader `#side` 与 embedded `.actions-row`）的「JSON 导入」后各加一个「导出配置」按钮，调用 `exportSites`。
- 新增一个 `n-modal`：只读 `n-input type="textarea"` 绑定 `exportText`，标题「复制源配置」，供剪贴板失败时手动复制。

- [ ] **Step 10: 跑导出测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/views/source-export.test.ts`
Expected: PASS.

- [ ] **Step 11: AboutSettings 兼容 props**

`components/settings/AboutSettings.vue`：
- `withDefaults(defineProps<{ showUpdater?: boolean, version?: string, appName?: string }>(), { showUpdater: true, version: undefined, appName: 'ZPlayer Desktop' })`。
- 标题：`<div class="about-name font-display">{{ appName }}</div>`。
- 版本：`v{{ version || currentVersion || '未知版本' }}`。
- 更新卡片外层加 `v-if="showUpdater"`。

新增 `AboutSettings.minimal.test.ts`（复用现有 `AboutSettings.test.ts` 的 fake platform + pinia 初始化）：

```ts
// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import { setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import AboutSettings from './AboutSettings.vue'

it('极简 props：显示 Lite 名称与传入版本，隐藏更新卡片', () => {
  setDesktopPlatform(createFakePlatform().platform)
  setActivePinia(createPinia())
  const wrapper = mount(AboutSettings, {
    props: { showUpdater: false, version: '9.9.9', appName: 'ZPlayer Lite' },
  })
  expect(wrapper.text()).toContain('ZPlayer Lite')
  expect(wrapper.text()).toContain('v9.9.9')
  expect(wrapper.text()).not.toContain('应用更新')
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/components/settings/AboutSettings.minimal.test.ts`
Expected: PASS.

- [ ] **Step 12: 搜索页发现态门控**

`Search.vue`：
- setup：`const features = getAppPlatformFeatures()`。
- `loadWall()` 第一行 `if (!features.discover) return`。
- `retryWallIfNeeded()` 第一行 `if (!features.discover) return`。
- `backToDiscover()` 第一行 `if (!features.discover) return`。
- 模板 `:496` 改为 `<div v-if="!searched && features.discover" class="discover-scroll">`。
- 在其后加极简空态：
  ```html
  <div v-else-if="!searched" class="discover-minimal">
    <h2>搜索影片</h2>
    <p>在顶部输入关键词，搜索当前源或全部已启用源。</p>
  </div>
  ```
- 「返回发现」按钮（`:759`）加 `v-if="features.discover"`。
- 新增 `.discover-minimal` 样式（居中、`padding: 80px 24px`、说明文字用 `var(--text-secondary)`）。

- [ ] **Step 13: 回归全量**

Run:
```bash
pnpm --filter @zplayer/desktop-ui test
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop build
```
Expected: 测试与类型检查通过；全量 chunk 名称集合与 Task 1 基线一致。

- [ ] **Step 14: 提交**

```bash
git add packages/app-core/src/platform/context.ts packages/desktop-ui/src/platform/features.test.ts packages/desktop-ui/src/views/Player.vue packages/desktop-ui/src/views/Sources.vue packages/desktop-ui/src/views/Search.vue packages/desktop-ui/src/views/source-export.ts packages/desktop-ui/src/views/source-export.test.ts packages/desktop-ui/src/components/settings/AboutSettings.vue packages/desktop-ui/src/components/settings/AboutSettings.minimal.test.ts
git commit -m "feat(desktop): 平台特性开关、入口门控与源配置导出" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 极简路由与极简设置页

**Files:**
- Create: `packages/desktop-ui/src/router/minimal-routes.js`
- Create: `packages/desktop-ui/src/router/minimal.js`
- Create: `packages/desktop-ui/src/views/settings-minimal-sections.ts`
- Create: `packages/desktop-ui/src/views/Settings.minimal.vue`
- Test: `packages/desktop-ui/src/router/minimal-routes.test.ts`
- Test: `packages/desktop-ui/src/views/settings-minimal-sections.test.ts`

**Interfaces:**
- Produces: `minimalRoutes: RouteRecordRaw[]`
- Produces: `MINIMAL_SETTINGS_SECTIONS: readonly ['content-sources','playback','appearance','about']`
- Produces: `resolveMinimalSettingsSection(value: unknown): MinimalSettingsSection`（未知值回退 `'content-sources'`）
- Consumes: `Sources.vue`、`PlaybackSettings.vue`、`AppearanceSettings.vue`、`AboutSettings.vue`。

- [ ] **Step 1: 写路由测试**

`router/minimal-routes.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { minimalRoutes } from './minimal-routes'

describe('minimalRoutes', () => {
  it('只暴露允许的路由名', () => {
    const names = minimalRoutes.filter(r => r.name).map(r => r.name).sort()
    expect(names).toEqual(['Detail', 'Favorites', 'Home', 'Player', 'Search', 'Settings'].sort())
  })

  it('/sources 重定向到设置源管理', () => {
    const sources = minimalRoutes.find(r => r.path === '/sources')!
    expect(sources.redirect).toEqual({ path: '/settings', query: { section: 'content-sources' } })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/router/minimal-routes.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现路由**

`router/minimal-routes.js`：静态 `HomeView` + 懒加载其余，路由与 spec §4 一致：

```js
import HomeView from '@zplayer/app-core/views/Home.vue'

export const minimalRoutes = [
  { path: '/', name: 'Home', component: HomeView, meta: { keepAlive: true } },
  { path: '/detail/:id', name: 'Detail', component: () => import('@zplayer/app-core/views/Detail.vue') },
  { path: '/player', name: 'Player', component: () => import('../views/Player.vue') },
  { path: '/search', name: 'Search', component: () => import('../views/Search.vue'), meta: { keepAlive: true } },
  { path: '/favorites', name: 'Favorites', component: () => import('../views/library/Library.vue'), meta: { keepAlive: true } },
  { path: '/settings', name: 'Settings', component: () => import('../views/Settings.minimal.vue'), meta: { keepAlive: true } },
  { path: '/sources', redirect: { path: '/settings', query: { section: 'content-sources' } } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]
```

`router/minimal.js`：用 `minimalRoutes` + `createWebHashHistory` 创建 router，复制全量 `router/index.js` 的 `scrollBehavior` 与 `router.onError` 兜底（约 30 行，不抽公共模块）。

- [ ] **Step 4: 跑路由测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/router/minimal-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: 写设置分区测试**

`views/settings-minimal-sections.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { MINIMAL_SETTINGS_SECTIONS, resolveMinimalSettingsSection } from './settings-minimal-sections'

describe('minimal settings sections', () => {
  it('只有四项', () => {
    expect(MINIMAL_SETTINGS_SECTIONS).toEqual(['content-sources', 'playback', 'appearance', 'about'])
  })
  it('已知值原样返回', () => {
    expect(resolveMinimalSettingsSection('playback')).toBe('playback')
  })
  it('未知值回退到源管理', () => {
    expect(resolveMinimalSettingsSection('tvbox')).toBe('content-sources')
  })
})
```

- [ ] **Step 6: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/views/settings-minimal-sections.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 7: 实现分区与页面**

`views/settings-minimal-sections.ts`：导出上面的常量与 resolver。

`views/Settings.minimal.vue`：
- `defineOptions({ name: 'Settings' })`。
- 四个 tab：`content-sources`（视频源）/ `playback`（播放）/ `appearance`（外观）/ `about`（关于）。
- 初始分区读 `route.query.section`，watch query 同步。
- 内容：
  ```vue
  <Sources v-if="active === 'content-sources'" embedded />
  <PlaybackSettings v-else-if="active === 'playback'" />
  <AppearanceSettings v-else-if="active === 'appearance'" />
  <AboutSettings v-else :show-updater="false" :version="appVersion" app-name="ZPlayer Lite" />
  ```
- `const appVersion = import.meta.env.VITE_APP_VERSION as string | undefined`。
- 导航样式沿用现有设置页的 class（最小改动即可）。

- [ ] **Step 8: 跑测试与类型检查**

Run:
```bash
pnpm --filter @zplayer/desktop-ui exec vitest run src/views/settings-minimal-sections.test.ts src/router/minimal-routes.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```
Expected: PASS；`Settings.minimal.vue` 暂无构建引用，类型检查只需通过。

- [ ] **Step 9: 提交**

```bash
git add packages/desktop-ui/src/router/minimal-routes.js packages/desktop-ui/src/router/minimal.js packages/desktop-ui/src/router/minimal-routes.test.ts packages/desktop-ui/src/views/settings-minimal-sections.ts packages/desktop-ui/src/views/settings-minimal-sections.test.ts packages/desktop-ui/src/views/Settings.minimal.vue
git commit -m "feat(desktop): 极简路由与设置页" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 极简壳（MinimalApp / MinimalSidebar）

**Files:**
- Create: `packages/desktop-ui/src/shell/MinimalApp.vue`
- Create: `packages/desktop-ui/src/shell/MinimalSidebar.vue`
- Test: `packages/desktop-ui/src/shell/MinimalSidebar.test.ts`
- Test: `packages/desktop-ui/src/shell/MinimalApp.test.ts`

**Interfaces:**
- Produces: `<MinimalApp />`（根组件，内部创建 `NConfigProvider` 等四个 provider，挂 `RouterView`）。
- Produces: `<MinimalSidebar />`（4 个导航入口 + 源选择器 + `zplayer-nav` 监听）。

- [ ] **Step 1: 写 Sidebar 失败测试**

`shell/MinimalSidebar.test.ts`：

```ts
// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MinimalSidebar from './MinimalSidebar.vue'

describe('MinimalSidebar', () => {
  it('只有四个入口', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/')
    const wrapper = mount(MinimalSidebar, { global: { plugins: [pinia, router] } })
    const text = wrapper.text()
    for (const label of ['首页', '搜索', '收藏', '设置'])
      expect(text).toContain(label)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/shell/MinimalSidebar.test.ts`
Expected: FAIL — 组件不存在。

- [ ] **Step 3: 实现 MinimalSidebar**

- `RouterLink` 渲染 4 项：`/`、`/search`、`/favorites`、`/settings`，文案与测试一致。
- `const siteStore = useSiteStore()`；`enabledSites.length > 0` 时渲染 `n-dropdown` 源选择器，选中调 `siteStore.setCurrentSite(id)`。
- `onMounted` 监听 `window` 的 `zplayer-nav`：`const url = (e as CustomEvent).detail; if (typeof url === 'string' && url) router.push(url)`；`onUnmounted` 移除。
- 不引入 `useSyncStore`；无同步角标/更新红点/玻璃揭示。
- 品牌区用文字或内联 SVG，不复制全量 Sidebar 的 WebGL 逻辑。

- [ ] **Step 4: 跑 Sidebar 测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/shell/MinimalSidebar.test.ts`
Expected: PASS.

- [ ] **Step 5: 写 MinimalApp 失败测试**

`shell/MinimalApp.test.ts`：

```ts
// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MinimalApp from './MinimalApp.vue'

describe('MinimalApp', () => {
  it('渲染侧栏与内容区，不渲染音乐底栏', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)*', component: { template: '<div class="page-stub" />' } }],
    })
    await router.push('/')
    const wrapper = mount(MinimalApp, {
      global: {
        plugins: [pinia, router],
        stubs: {
          WindowControls: true,
          TopBarHistory: true,
          TopBarTheme: true,
          ToastHost: true,
          HomeSearchBox: true,
        },
      },
    })
    expect(wrapper.find('.app-layout').exists()).toBe(true)
    expect(wrapper.find('.page-stub').exists()).toBe(true)
    expect(wrapper.find('footer.player-bar').exists()).toBe(false)
  })
})
```

- [ ] **Step 6: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/shell/MinimalApp.test.ts`
Expected: FAIL — 组件不存在。

- [ ] **Step 7: 实现 MinimalApp**

- 主题：`useThemeMode`、`useThemeColor`、`useThemeOverrides`，与全量一致。
- 布局：`.app-layout` > `MinimalSidebar` + `.main-panel`；顶栏含：
  - 首页 `HomeSearchBox`（`v-show="route.name === 'Home'"`）。
  - 非首页返回 + 面包屑（`pageNav.title` / `midTitle`）。
  - `pageNav.search` 与 `pageNav.actions` 两个槽（Search 的输入、Library 的页头动作）。
  - 右侧 `TopBarHistory`、`TopBarTheme`、`WindowControls`。
- 内容区 `.content-area` > `.main-content` > `RouterView` + `KeepAlive :include="['Home','Search','Library','Settings']"`。
- 四个 provider：`NConfigProvider`（`theme-overrides`）/ `NMessageProvider` / `NDialogProvider` / `NNotificationProvider`；`<ToastHost />` 放在 provider 内。
- 不渲染壁纸层、底栏、音乐播放器、视频小窗、海报分享、种子剪贴板。
- 复制全量的 `-drag` / `-no-drag` / `data-tauri-drag-region` 拖拽标记。

- [ ] **Step 8: 跑测试与类型检查**

Run:
```bash
pnpm --filter @zplayer/desktop-ui exec vitest run src/shell
pnpm --filter @zplayer/desktop-ui typecheck
```
Expected: PASS.

- [ ] **Step 9: 提交**

```bash
git add packages/desktop-ui/src/shell
git commit -m "feat(desktop): 极简应用壳与侧栏" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 极简 bootstrap、WebDAV stub 与入口切换

**Files:**
- Create: `packages/desktop-ui/src/utils/webdav.stub.ts`
- Create: `packages/desktop-ui/src/bootstrap/minimal-platform-config.ts`
- Create: `packages/desktop-ui/src/bootstrap/createDesktopApp.minimal.ts`
- Modify: `packages/desktop-ui/src/index.minimal.ts`
- Modify: `packages/desktop-ui/variant/alias.js`
- Test: `packages/desktop-ui/src/bootstrap/minimal-platform-config.test.ts`
- Test: `packages/desktop-ui/src/utils/webdav.stub.test.ts`

**Interfaces:**
- Produces: `createDesktopApp(platform: DesktopPlatform)`（极简版，挂 `MinimalApp` + `router/minimal`）。
- Produces: `minimalAppPlatformConfig(platform: DesktopPlatform, push: (location: { path: string, query?: Record<string, string> }) => void): AppPlatformConfig`（放在 `minimal-platform-config.ts`，不 import 任何 .vue/store，保证 node 环境可测）。
- Produces: `scheduleDataSync(): void`（stub，no-op）。

- [ ] **Step 1: 写 config 失败测试**

`bootstrap/minimal-platform-config.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest'
import { minimalAppPlatformConfig } from './minimal-platform-config'
import type { DesktopPlatform } from '../platform/types'

function fakePlatform(forceNetworkBridge: boolean) {
  return { capabilities: { forceNetworkBridge } } as unknown as DesktopPlatform
}

describe('minimalAppPlatformConfig', () => {
  it('关闭全部可选特性且不注入同步', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(true), vi.fn())
    expect(cfg.features).toEqual({
      cache: false, torrent: false, cast: false, identify: false,
      localTvbox: false, aggregatePlugin: false, discover: false,
    })
    expect(cfg.syncAfterMutation).toBeUndefined()
    expect(cfg.sourceEmptyAction).toEqual({ label: '导入源文件', target: '/settings?section=content-sources' })
  })

  it('Tauri 桥存在时注入 mediaStreamUrl', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(true), vi.fn())
    expect(typeof cfg.mediaStreamUrl).toBe('function')
  })

  it('无桥时不注入 mediaStreamUrl', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(false), vi.fn())
    expect(cfg.mediaStreamUrl).toBeUndefined()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/bootstrap/minimal-platform-config.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现 stub 与 bootstrap**

`utils/webdav.stub.ts`：

```ts
export function scheduleDataSync(): void {}
```

`bootstrap/minimal-platform-config.ts`（只 import 轻量模块：`proxyResourceUrl`、`buildStreamProxyUrl`、类型）：
- 导出 `minimalAppPlatformConfig(platform, push)`，字段按 spec §5.7：
  - `settingsNavigation: false`
  - `sourceEmptyAction: { label: '导入源文件', target: '/settings?section=content-sources' }`
  - `features` 全 false
  - `topBarNavigation: true`
  - `imageUrl: proxyResourceUrl`
  - `mediaStreamUrl: platform.capabilities.forceNetworkBridge ? buildStreamProxyUrl : undefined`
  - `goPlayer`：把 `base` + `flag` + `urls` 拼到 `/player`（复制全量 createDesktopApp 的同段逻辑）
  - `detailCommentsInfiniteScroll: true`
  - `watchedEpisodeBadge: true`
  - `home: { variant: 'redesign' }`

`bootstrap/createDesktopApp.minimal.ts`：
- import `minimalAppPlatformConfig` 并导出 `createDesktopApp(platform)`：
  - `runDesktopBootstrap`（platform → http → storage）；`setHttp` 用 `setPlatformHttp({ client: new FetchHttpClient(), proxyUrl, proxyResourceUrl })`（不注入 `streamRequest`）；`setStorage` 用本文件内复制的 `createLocalStoragePlatform`（约 20 行，避免 import 全量 `createDesktopApp.ts` 的重依赖）。
  - `setVideoCachePlatform(platform.videoCache)`
  - `installChannelProbeTransport()` / `setQualityProbeTransport(req => platform.network.probeFetch(req))`
  - `setAppPlatform(minimalAppPlatformConfig(platform, loc => router.push(loc)))`
  - `createApp(MinimalApp)` + `createPinia` + 版本化 persist（复制全量的 `createVersionedStorageLike` 配置）
  - `app.use(NaiveUi)` / `app.use(router)` / `setRouter(router)` / `window.uni = createUniGlobal()`
  - `app.mount('#app')`
  - 源健康启动检测：`useSiteHealth().checkAllInBackground()`
  - 不 import novel/comic/music/live/audio/emby/aggregate-plugin/sync；不注册搜索桥/宠物桥/`__zpSitesProvider`/`__zpContinueWatchProvider`。

`index.minimal.ts` 改为：

```ts
export { getDesktopPlatform, setDesktopPlatform } from './platform/current'
export * from './platform/types'
export { createDesktopApp } from './bootstrap/createDesktopApp.minimal'
export { rendererProbeFetch } from './utils/probe-fetch'
```

- [ ] **Step 4: 跑 bootstrap 测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/bootstrap/minimal-platform-config.test.ts`
Expected: PASS.

- [ ] **Step 5: 加 WebDAV stub alias**

`variant/alias.js` 增加第二条：

```js
{
  find: /^@\/utils\/webdav$/,
  replacement: `${uiRoot}/${minimal ? 'utils/webdav.stub.ts' : 'utils/webdav.ts'}`,
}
```

- [ ] **Step 6: 写 stub 测试并跑**

`utils/webdav.stub.test.ts`：

```ts
import { expect, it } from 'vitest'
import { scheduleDataSync } from './webdav.stub'

it('no-op 且不抛错', () => {
  expect(() => scheduleDataSync()).not.toThrow()
  expect(scheduleDataSync()).toBeUndefined()
})
```

Run: `pnpm --filter @zplayer/desktop-ui exec vitest run src/utils/webdav.stub.test.ts src/bootstrap/minimal-platform-config.test.ts`
Expected: PASS.

- [ ] **Step 7: 构建极简产物并检查产物**

Run:
```bash
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop build
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop-tauri build
```
Expected: 两者成功。检查：
```bash
ls apps/desktop/dist/assets | grep -Ei 'novel|music|comic|live|audio|pansearch|magnet|watchroom|cache' || echo "no forbidden chunks"
```
Expected: 无匹配（`Cache` 可能仍因 Player 的 video-cache 依赖出现，允许；记录实际结果）。

- [ ] **Step 8: 提交**

```bash
git add packages/desktop-ui/src/utils/webdav.stub.ts packages/desktop-ui/src/utils/webdav.stub.test.ts packages/desktop-ui/src/bootstrap/minimal-platform-config.ts packages/desktop-ui/src/bootstrap/minimal-platform-config.test.ts packages/desktop-ui/src/bootstrap/createDesktopApp.minimal.ts packages/desktop-ui/src/index.minimal.ts packages/desktop-ui/variant/alias.js
git commit -m "feat(desktop): 极简启动入口与 WebDAV 隔离" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 托盘、构建入口与双壳打包

**Files:**
- Modify: `apps/desktop/electron/main.js`
- Modify: `apps/desktop/vite.config.js`
- Modify: `apps/desktop-tauri/vite.config.ts`
- Modify: `apps/desktop-tauri/src-tauri/src/multiwindow_cmd.rs`
- Create: `apps/desktop/electron-builder.minimal.json`
- Create: `apps/desktop-tauri/src-tauri/tauri.minimal.json`
- Modify: `apps/desktop/package.json`
- Modify: `apps/desktop-tauri/package.json`

**Interfaces:**
- Consumes: Task 1 的 `minimal` 判定与 Task 5 的极简入口。
- Produces: `build:win:minimal` / `build:mac:minimal`（Electron）、`build:tauri:minimal` / `dev:web:minimal`（Tauri）。

- [ ] **Step 1: Electron 主进程托盘与窗口标题**

`apps/desktop/electron/main.js`：
- `createTray()` 的菜单数组改为：
  ```js
  const items = [
    { label: '显示主窗口', click: showMain },
    ...(__MINIMAL__ ? [] : [{ label: '显示 / 隐藏桌面宠物', click: () => togglePetWindow() }]),
    { type: 'separator' },
    { label: '退出 ZPlayer', click: () => app.quit() },
  ]
  tray.setContextMenu(Menu.buildFromTemplate(items))
  ```
  （`showMain` 即现有「显示主窗口」的 click 函数，抽成局部 const。）
- `mainWindow = new BrowserWindow({ ... })` 加 `title: __MINIMAL__ ? 'ZPlayer Lite' : 'ZPlayer'`。

- [ ] **Step 2: Electron 主进程构建注入 `__MINIMAL__`**

`apps/desktop/vite.config.js` 的 `electron([...])` 子构建加：
```js
vite: {
  define: { __MINIMAL__: JSON.stringify(minimal) },
  build: { ... },
}
```

- [ ] **Step 3: 两端 rollup input 去掉 pet/lyric**

Electron：
```js
input: {
  main: path.resolve(__dirname, 'index.html'),
  boot: path.resolve(__dirname, 'boot.html'),
  ...(minimal ? {} : {
    pet: path.resolve(__dirname, 'pet.html'),
    lyric: path.resolve(__dirname, 'lyric.html'),
  }),
}
```
Tauri 同构（`fileURLToPath(new URL(...))`）。

- [ ] **Step 4: Tauri 托盘条件删除宠物项**

`multiwindow_cmd.rs::init_tray`：
```rust
let is_minimal = app.config().identifier == "com.zplayer.lite";
let menu = if is_minimal {
    Menu::with_items(app, &[&show_main, &sep, &quit]).map_err(|e| e.to_string())?
} else {
    Menu::with_items(app, &[&show_main, &pet_toggle, &sep, &quit]).map_err(|e| e.to_string())?
};
```
（`Manager` 已在文件内导入。）

- [ ] **Step 5: Electron minimal 打包配置与脚本**

`apps/desktop/electron-builder.minimal.json`：整份复制 `apps/desktop/package.json#build`，然后改：
- `productName: "ZPlayer Lite"`
- `appId: "com.zplayer.lite"`
- `extraMetadata: { "productName": "ZPlayer Lite", "name": "zplayer-lite" }`
- `directories.output: "release-minimal"`
- `extraResources` 删除 pansou 项（保留 hls）
- 删除 `publish`
- `nsis.shortcutName: "ZPlayer Lite"`
- `win.artifactName: "ZPlayer-Lite-Setup-${version}.${ext}"`

`apps/desktop/package.json` scripts 增加：
```json
"build:win:minimal": "cross-env VITE_APP_VARIANT=minimal vite build && electron-builder --win --x64 --publish never --config electron-builder.minimal.json",
"build:mac:minimal": "cross-env VITE_APP_VARIANT=minimal vite build && electron-builder --mac --publish never --config electron-builder.minimal.json"
```

- [ ] **Step 6: Tauri minimal 配置与脚本**

`apps/desktop-tauri/src-tauri/tauri.minimal.json`：
```json
{
  "productName": "ZPlayer Lite",
  "version": "1.1.8",
  "identifier": "com.zplayer.lite",
  "app": {
    "windows": [
      { "label": "main", "title": "ZPlayer Lite", "width": 1280, "height": 800, "minWidth": 900, "minHeight": 600, "decorations": false, "hiddenTitle": true, "visible": false },
      { "label": "boot", "url": "boot.html", "title": "ZPlayer", "width": 380, "height": 380, "decorations": false, "resizable": false, "maximizable": false, "minimizable": false, "alwaysOnTop": true, "skipTaskbar": true, "visible": true, "center": true, "backgroundColor": "#04252A" }
    ]
  }
}
```
（`app.windows` 必须整份列出，防止数组合并被替换后丢 boot 窗。）

`apps/desktop-tauri/package.json`：
- devDependencies 增加 `"cross-env": "^10.1.0"`。
- scripts 增加：
```json
"dev:web:minimal": "cross-env VITE_APP_VARIANT=minimal vite",
"build:tauri:minimal": "cross-env VITE_APP_VARIANT=minimal tauri build --config src-tauri/tauri.minimal.json"
```
- 运行 `pnpm install` 更新锁文件。

- [ ] **Step 7: 验证**

Run:
```bash
pnpm --filter zplayer-desktop exec node --check electron/main.js
cd apps/desktop-tauri/src-tauri && cargo check
cd ../../..
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop build
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop-tauri build
test ! -f apps/desktop/dist/pet.html && echo "pet.html absent"
test ! -f apps/desktop-tauri/dist/pet.html && echo "pet.html absent"
```
Expected: 语法检查与 `cargo check` 通过；两个极简 renderer 构建成功；`pet.html` 不存在。

- [ ] **Step 8: 出安装包冒烟（可选但推荐）**

Run:
```bash
pnpm --filter zplayer-desktop build:win:minimal
```
Expected: `apps/desktop/release-minimal/ZPlayer-Lite-Setup-*.exe` 生成；安装/运行后：
- 托盘无「显示 / 隐藏桌面宠物」；
- 数据目录为 `%APPDATA%\ZPlayer Lite`；
- 与全量版可同时运行（单实例锁不互踢）。

- [ ] **Step 9: 提交**

```bash
git add apps/desktop/electron/main.js apps/desktop/vite.config.js apps/desktop-tauri/vite.config.ts apps/desktop-tauri/src-tauri/src/multiwindow_cmd.rs apps/desktop/electron-builder.minimal.json apps/desktop-tauri/src-tauri/tauri.minimal.json apps/desktop/package.json apps/desktop-tauri/package.json pnpm-lock.yaml
git commit -m "feat(desktop): 极简打包配置与托盘入口" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 四矩阵回归、产物检查与人工冒烟

**Files:**
- Modify: 无（仅验证；如发现缺陷回到对应任务修复）
- Verification record: `docs/superpowers/plans/2026-12-01-desktop-minimal-build-verification.md`（可选，记录实测数据）

**Interfaces:**
- Consumes: 前六个任务的全部产物。

- [ ] **Step 1: 单元测试与类型检查**

Run:
```bash
pnpm --filter @zplayer/desktop-ui test
pnpm --filter zplayer-desktop test
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop-tauri typecheck
```
Expected: 全绿。

- [ ] **Step 2: 四矩阵构建**

Run:
```bash
pnpm --filter zplayer-desktop build
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop build
pnpm --filter zplayer-desktop-tauri build
VITE_APP_VARIANT=minimal pnpm --filter zplayer-desktop-tauri build
```
Expected: 四者成功。

- [ ] **Step 3: 全量产物对比**

- 在 Task 1 之前已记录全量 `dist/assets` 名称集合与主 JS 体积；本步重新记录并 diff。
- Expected: chunk 名称集合一致；主 JS 体积差异在 ±2% 内（hash 变化不算差异）。

- [ ] **Step 4: 极简产物检查**

Run:
```bash
ls apps/desktop/dist/assets | grep -Ei 'musicplayer|novel|comic|live|audio|pansearch|magnet|watchroom|pet|lyric' || echo "clean"
grep -RIl "zplayer-aggregate\|pluginEngine" apps/desktop/dist/assets || echo "no plugin strings"
```
Expected: 无被禁 chunk；若 `video-cache` 相关 chunk 仍在（Player 静态依赖），记录并接受。

- [ ] **Step 5: 极简人工冒烟（Electron）**

按 spec §7 清单执行：
- 首启空首页 → 「导入源文件」→ 设置源管理 → JSON 导入 → 首页分类/更新出现。
- 全量版源管理「导出配置」（复制 JSON）→ 极简版 JSON 导入粘贴 → 源可用。
- 详情 → 播放：换源、线路、弹幕、倍速、跳片头尾、进度记忆。
- 收藏/历史写入 → 重启后保留。
- 播放页无缓存/磁力/投屏/识图按钮；源管理无「本地脚本」；搜索页无豆瓣发现态；托盘无宠物项。
- 关于页显示 `ZPlayer Lite` + 版本号，无更新按钮。

- [ ] **Step 6: 极简人工冒烟（Tauri）**

- 同一流程跑通，重点验证视频可播放（`mediaStreamUrl` 生效）。
- 托盘无宠物项；数据目录独立。

- [ ] **Step 7: 全量人工回归**

- 全量 Electron：首页/详情/播放/音乐/小说/直播/设置同步各点一遍，确认与改动前一致。
- 全量 Tauri：至少首页/详情/播放正常。

- [ ] **Step 8: 记录与提交**

可选：把实测体积、chunk 差异、遗留项写入 `docs/superpowers/plans/2026-12-01-desktop-minimal-build-verification.md`。

```bash
git add docs/superpowers/plans/2026-12-01-desktop-minimal-build-verification.md
git commit -m "docs(desktop): 极简构建验证记录" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 自审备注

- **Spec 覆盖**：§5.1–5.11 对应 Task 1–6；§7 验证对应 Task 7；§11 的三项补充决策落在 Task 2（搜索/宠物入口）与 Task 6（托盘）。
- **已知取舍**：`@zplayer/shared/video-cache` / `emby` / `watch-room` 因 Player 静态 import 仍在极简包内；UI 入口已关闭。Task 7 的产物检查会记录实际 chunk。
- **未覆盖的开放项**：极简壳的视觉细节、Tauri minimal dev 配置（`tauri dev` 默认 identifier 会让托盘仍显示宠物项，仅影响开发态，不影响打包产物）。