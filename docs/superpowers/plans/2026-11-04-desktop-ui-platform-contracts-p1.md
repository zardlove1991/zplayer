# Desktop UI 与强类型平台契约 P1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Electron 专属渲染层迁为双壳可复用的 `packages/desktop-ui`，用强类型平台注入替换散落的 `window.electronAPI`，同时保持 Electron 主进程协议和用户行为不变。

**Architecture:** 先建立平台契约和 Electron 适配器，再机械搬迁渲染层并验证，最后抽 `createDesktopApp(platform)` 与逐域迁移调用点。核心能力使用领域接口；高级 Node 服务在 P1 暂时进入隔离的强类型 legacy 通道面，P5 再逐项提升为领域服务，不在本阶段重写主进程。

**Tech Stack:** Vue 3、TypeScript、Vite、Pinia、Naive UI、Electron contextBridge、Vitest、vue-tsc、Tauri v2 契约类型。

---

## 前置条件与边界

- 必须先完成 `docs/superpowers/plans/2026-11-04-tauri-p0-baseline-probe.md`，特别是 Electron 基线和网络资源 ADR。
- P1 不实现正式 Tauri 业务适配器，不修改 Electron IPC 通道名、payload、主进程服务和 preload 白名单。
- P1 的 legacy 面只承接已有高级服务；新功能禁止继续添加 legacy 通道，必须直接定义领域接口。
- 所有代码提交先经用户审核。若用户选择不自动提交，保留命令供审核后执行。

## 文件地图

- 新建 `packages/desktop-ui/`：桌面共享渲染层、平台契约、渲染测试。
- 保留 `packages/app-core/`：只新增设置导航 capability，不搬入 desktop-ui。
- 修改 `packages/shared/src/weather/composables/locate.ts`：改走 shared HTTP。
- 修改 `packages/shared/src/novel/tts/edge-transport.ts`：增加显式 TTS 桥注入。
- 缩减 `apps/desktop/src/`：Electron 平台适配器与四个 HTML 入口的薄启动文件。
- 保留 `apps/desktop/electron/`：除 host-policy 移动和 import 路径外，不改行为。
- 新建 `scripts/verify-desktop-platform-boundary.mjs`：自动阻止平台 API 回流到 UI/shared。

### Task 1: 建立 desktop-ui 包与核心平台契约

**Files:**
- Create: `packages/desktop-ui/package.json`
- Create: `packages/desktop-ui/tsconfig.json`
- Create: `packages/desktop-ui/vitest.config.ts`
- Create: `packages/desktop-ui/test-setup.ts`
- Create: `packages/desktop-ui/src/index.ts`
- Create: `packages/desktop-ui/src/platform/types.ts`
- Create: `packages/desktop-ui/src/platform/current.ts`
- Test: `packages/desktop-ui/src/platform/current.test.ts`

- [ ] **Step 1: 创建包配置**

`package.json`：

```json
{
  "name": "@zplayer/desktop-ui",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": { "types": "./src/index.ts", "default": "./src/index.ts" },
    "./entries/main": "./src/main.js",
    "./entries/pet": "./src/pet/main.js",
    "./entries/lyric": "./src/lyric/main.js",
    "./entries/boot": "./src/boot/main.ts"
  },
  "scripts": {
    "test": "vitest run --passWithNoTests",
    "typecheck": "vue-tsc --noEmit"
  },
  "dependencies": {
    "@zplayer/app-core": "workspace:*",
    "@zplayer/m3u8-strip": "workspace:*",
    "@zplayer/shared": "workspace:*"
  },
  "peerDependencies": {
    "naive-ui": "^2.44.1",
    "pinia": "^3.0.4",
    "pinia-plugin-persistedstate": "^3.2.3",
    "vue": "^3.5.11",
    "vue-router": "^4.5.1"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.2.1",
    "@vitejs/plugin-vue-jsx": "^4.1.1",
    "naive-ui": "^2.44.1",
    "pinia": "^3.0.4",
    "pinia-plugin-persistedstate": "^3.2.3",
    "typescript": "catalog:",
    "vitest": "catalog:",
    "vue": "^3.5.11",
    "vue-router": "^4.5.1",
    "vue-tsc": "catalog:"
  }
}
```

`tsconfig.json` 复用 desktop 的严格 DOM 配置，paths 改为：

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["src/**/*.ts", "src/**/*.d.ts", "src/**/*.tsx", "src/**/*.vue"]
}
```

`vitest.config.ts`：

```ts
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { environment: 'node', setupFiles: ['./test-setup.ts'] },
})
```

将 `apps/desktop/test-setup.ts` 复制到 `packages/desktop-ui/test-setup.ts`，保留现有 localStorage、video-cache 和 Media Session 桩；Electron 包原文件暂不删除。

- [ ] **Step 2: 写平台访问失败测试**

`current.test.ts`：

```ts
import { beforeEach, expect, it } from 'vitest'
import { getDesktopPlatform, resetDesktopPlatformForTest, setDesktopPlatform } from './current'
import type { DesktopPlatform } from './types'

beforeEach(() => resetDesktopPlatformForTest())

it('未注入时给出明确错误', () => {
  expect(() => getDesktopPlatform()).toThrow('DesktopPlatform 尚未注入')
})

it('返回已注入平台且允许测试后清理', () => {
  const platform = { capabilities: { settingsNavigation: true } } as DesktopPlatform
  setDesktopPlatform(platform)
  expect(getDesktopPlatform()).toBe(platform)
  resetDesktopPlatformForTest()
  expect(() => getDesktopPlatform()).toThrow()
})
```

- [ ] **Step 3: 验证测试先失败**

```bash
pnpm install
pnpm --filter @zplayer/desktop-ui test -- current.test.ts
```

预期：因 `current.ts`/`types.ts` 尚不存在而失败。

- [ ] **Step 4: 实现核心类型与注入**

`types.ts` 先定义稳定公共类型；核心 HTTP 直接复用 shared 请求/响应类型：

```ts
import type { HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
import type { VideoCachePlatform } from '@zplayer/shared/video-cache'

export type Unsubscribe = () => void
export type DesktopErrorCode = 'unsupported' | 'cancelled' | 'permission-denied' | 'not-found' | 'network' | 'io' | 'invalid-input' | 'unknown'

export class DesktopPlatformError extends Error {
  constructor(public code: DesktopErrorCode, message: string, public retryable = false) {
    super(message)
    this.name = 'DesktopPlatformError'
  }
}

export interface DesktopCapabilities {
  settingsNavigation: boolean
  videoCache: boolean
  localNovel: boolean
  updater: boolean
  globalShortcuts: boolean
  legacyServices: boolean
}

export interface DesktopNetworkBridge {
  request(options: HttpRequestOptions): Promise<HttpResponse>
  getDohConfig(): Promise<{ active?: boolean, enabled: boolean, endpoint: string } | undefined>
  setDohConfig(config: { enabled: boolean, endpoint: string }): Promise<{ ok: boolean }>
  speedTest(url: string): Promise<unknown>
}

export interface DesktopWindowBridge {
  minimize(): void
  maximize(): void
  close(): void
  isMaximized(): Promise<boolean>
  onMaximizedChange(callback: (value: boolean) => void): Unsubscribe
}

export interface DesktopNovelBridge {
  pickFile(): Promise<{ fileName: string, text: string } | null>
  readText(bookId: string): Promise<string>
  saveText(bookId: string, text: string): Promise<void>
  deleteText(bookId: string): Promise<void>
}

export type DesktopInvokeChannel =
  | `zplayer:${string}` | `zplayer-cache:${string}` | `zplayer-novel:${string}`
  | `pet-window:${string}` | `lyric-window:${string}` | `tvbox:${string}`
  | `tv-pairing:${string}` | `watch-room:${string}` | `shortcuts:${string}`
  | `update:${string}` | 'app:quit' | 'wallpaper-download'

export type DesktopEventChannel =
  | `deep-link:${string}` | `zplayer:ext-collection:${string}` | `update:${string}`
  | 'boss-key:toggle' | 'global-shortcut:action' | 'lyric:update'
  | 'zplayer-cache:download-progress' | `zplayer-cache:mp4:${string}` | `zplayer:torrent:${string}`

/** P1 仅用于收编既有高级服务；新功能不得新增到这里。 */
export interface DesktopLegacyBridge {
  invoke<T = unknown>(channel: DesktopInvokeChannel, data?: unknown): Promise<T>
  on<T = unknown>(channel: DesktopEventChannel, callback: (payload: T) => void): Unsubscribe
}

export interface DesktopBootBridge {
  /** 启动画面完成回调；Electron 实现包 preload 具名方法 bootDone（invoke 'boot:done'）。 */
  done(): Promise<void>
}

export interface DesktopPlatform {
  capabilities: Readonly<DesktopCapabilities>
  network: DesktopNetworkBridge
  window: DesktopWindowBridge
  novel: DesktopNovelBridge
  boot: DesktopBootBridge
  videoCache: VideoCachePlatform
  legacy: DesktopLegacyBridge
}
```

`current.ts`：

```ts
import type { DesktopPlatform } from './types'

let current: DesktopPlatform | null = null

export function setDesktopPlatform(platform: DesktopPlatform): void { current = platform }
export function getDesktopPlatform(): DesktopPlatform {
  if (!current) throw new Error('DesktopPlatform 尚未注入：请先调用 createDesktopApp(platform)')
  return current
}
export function resetDesktopPlatformForTest(): void { current = null }
```

`src/index.ts`：

```ts
export { getDesktopPlatform, setDesktopPlatform } from './platform/current'
export * from './platform/types'
```

- [ ] **Step 5: 验证测试通过**

```bash
pnpm --filter @zplayer/desktop-ui test -- current.test.ts
pnpm --filter @zplayer/desktop-ui typecheck
```

预期：2 个测试通过，类型检查通过。

- [ ] **Step 6: 提交契约包**

```bash
git add packages/desktop-ui pnpm-lock.yaml
git commit -m "feat(desktop): 建立共享 UI 包与平台契约"
```

### Task 2: 用 Electron 适配器实现契约并锁定 IPC 行为

**Files:**
- Modify: `apps/desktop/package.json`
- Create: `apps/desktop/src/platform/electron.ts`
- Test: `apps/desktop/src/platform/electron.test.ts`
- Read: `apps/desktop/electron/preload.cjs`
- Read: `apps/desktop/src/utils/video-cache/fs-adapter.ts`

- [ ] **Step 0: 声明 workspace 依赖**

在 `apps/desktop/package.json` 的 devDependencies 增加 `"@zplayer/desktop-ui": "workspace:*"` 并 `pnpm install`——本任务的类型导入与测试都要解析该包，不能等到 Task 3 Step 5 才声明。

- [ ] **Step 1: 写 Electron 请求与事件契约测试**

```ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElectronPlatform } from './electron'

const invoke = vi.fn()
const on = vi.fn(() => vi.fn())

beforeEach(() => {
  invoke.mockReset(); on.mockClear()
  vi.stubGlobal('window', { electronAPI: {
    invoke, on,
    minimizeWindow: vi.fn(), maximizeWindow: vi.fn(), closeWindow: vi.fn(),
    isMaximized: vi.fn(async () => false), onMaximizedChange: vi.fn(() => vi.fn()),
  } })
})

afterEach(() => vi.unstubAllGlobals())

it('网络请求保持原通道与 payload', async () => {
  invoke.mockResolvedValue({ data: 'ok', statusCode: 200 })
  const platform = createElectronPlatform()
  await platform.network.request({ url: 'https://example.com', method: 'GET', timeout: 6000 })
  expect(invoke).toHaveBeenCalledWith('zplayer:fetch', expect.objectContaining({ url: 'https://example.com', timeout: 6000 }))
})

it('legacy 事件返回真实解绑函数', () => {
  const off = vi.fn(); on.mockReturnValue(off)
  const platform = createElectronPlatform()
  const unsubscribe = platform.legacy.on('boss-key:toggle', () => {})
  unsubscribe()
  expect(off).toHaveBeenCalledOnce()
})
```

- [ ] **Step 2: 验证测试失败**

```bash
pnpm --filter zplayer-desktop test -- electron.test.ts
```

预期：因 `electron.ts` 不存在而失败。

- [ ] **Step 3: 实现 Electron 适配器**

```ts
import type { DesktopPlatform } from '@zplayer/desktop-ui'
import { videoCachePlatform } from '../utils/video-cache/fs-adapter'

export function createElectronPlatform(): DesktopPlatform {
  const api = () => {
    if (!window.electronAPI) throw new Error('Electron preload 未就绪')
    return window.electronAPI
  }
  return {
    capabilities: {
      settingsNavigation: true,
      videoCache: true,
      localNovel: true,
      updater: true,
      globalShortcuts: true,
      legacyServices: true,
    },
    network: {
      request: options => api().invoke('zplayer:fetch', {
        url: options.url,
        method: (options.method || 'GET').toUpperCase(),
        headers: options.headers || {},
        body: options.data,
        timeout: options.timeout || 12000,
        responseType: options.responseType,
      }),
      getDohConfig: () => api().invoke('zplayer:doh:get'),
      setDohConfig: config => api().invoke('zplayer:doh:set', config),
      speedTest: url => api().invoke('zplayer:channel-speed-test', url),
    },
    window: {
      minimize: () => api().minimizeWindow(),
      maximize: () => api().maximizeWindow(),
      close: () => api().closeWindow(),
      isMaximized: () => api().isMaximized(),
      onMaximizedChange: callback => api().onMaximizedChange(callback),
    },
    boot: {
      done: () => api().bootDone(),
    },
    novel: {
      pickFile: async () => {
        const result = await api().invoke('zplayer-novel:local-pick') as { canceled?: boolean, fileName?: string, text?: string } | null
        return !result || result.canceled ? null : { fileName: result.fileName || '', text: result.text || '' }
      },
      readText: async bookId => {
        const result = await api().invoke('zplayer-novel:local-read', { bookId }) as { text?: string }
        return result?.text || ''
      },
      saveText: (bookId, text) => api().invoke('zplayer-novel:local-save', { bookId, text }),
      deleteText: bookId => api().invoke('zplayer-novel:local-delete', { bookId }),
    },
    videoCache: videoCachePlatform,
    legacy: {
      invoke: (channel, data) => api().invoke(channel, data),
      on: (channel, callback) => api().on(channel, callback),
    },
  }
}
```

保留现有 `electron.d.ts`，使适配器成为唯一允许读取 `window.electronAPI` 的生产文件。`network.request` 的数组缓冲区转换仍由 `desktop-ui/api/http.ts` 负责，不在适配器重复解码。

- [ ] **Step 4: 验证测试与 Electron 语法**

```bash
pnpm --filter zplayer-desktop test -- electron.test.ts
pnpm --filter zplayer-desktop check:electron
```

预期：2 个契约测试通过，主进程/preload 语法检查通过。

- [ ] **Step 5: 提交 Electron 适配器**

```bash
git add apps/desktop/src/platform
git commit -m "refactor(desktop): 用 Electron 适配器实现平台契约"
```

### Task 3: 机械搬迁渲染层并恢复 Electron 构建

**Files:**
- Move: `apps/desktop/src/{App.vue,api,audio,boot,components,composables,identify,lyric,main.js,pet,router,stores,style.css,subtitle,types,uni-global.ts,utils,views,vite-env.d.ts,workers}` → `packages/desktop-ui/src/`
- Keep: `apps/desktop/src/platform/`
- Move: `apps/desktop/electron/host-policy.js` → `packages/desktop-ui/src/platform/host-policy.js`
- Move: `apps/desktop/electron/host-policy.d.ts` → `packages/desktop-ui/src/platform/host-policy.d.ts`
- Modify: `apps/desktop/vite.config.js`
- Modify: `apps/desktop/tsconfig.json`
- Modify: `apps/desktop/vitest.config.ts`
- Modify: `apps/desktop/electron/{cache-downloader.js,ipc-fetch-service.js,ipc-fetch-service.test.js}`
- Create: `apps/desktop/src/{main.js,pet/main.js,lyric/main.js,boot/main.ts}`

- [ ] **Step 1: 机械移动文件，不修改业务代码**

```bash
for path in App.vue api audio boot components composables identify lyric main.js pet router stores style.css subtitle types uni-global.ts utils views vite-env.d.ts workers; do
  git mv "apps/desktop/src/$path" "packages/desktop-ui/src/$path"
done
git mv apps/desktop/electron/host-policy.js packages/desktop-ui/src/platform/host-policy.js
git mv apps/desktop/electron/host-policy.d.ts packages/desktop-ui/src/platform/host-policy.d.ts
mkdir -p apps/desktop/src/pet apps/desktop/src/lyric apps/desktop/src/boot apps/desktop/src/types
```

保留 `apps/desktop/src/platform/`。将 `packages/desktop-ui/src/types/electron.d.ts` 移回 `apps/desktop/src/types/electron.d.ts`，Electron 专属声明不得由共享 UI 导出。把适配器中的缓存 import 同步改为 `../../../packages/desktop-ui/src/utils/video-cache/fs-adapter`，避免 `../utils/...` 在移动后成为悬空路径；Task 6 再替换为缓存工厂。

- [ ] **Step 2: 为四个现有 HTML 入口建立薄启动文件**

`apps/desktop/src/main.js`：

```js
import '@zplayer/desktop-ui/entries/main'
```

`apps/desktop/src/pet/main.js`：

```js
import '@zplayer/desktop-ui/entries/pet'
```

`apps/desktop/src/lyric/main.js`：

```js
import '@zplayer/desktop-ui/entries/lyric'
```

`apps/desktop/src/boot/main.ts`：

```ts
import '@zplayer/desktop-ui/entries/boot'
```

本任务仍是旧式副作用启动，Task 4 才改为显式 platform 参数，保证机械搬迁与行为重构分开审查。

- [ ] **Step 3: 更新 alias、源码包预打包和类型路径**

`apps/desktop/vite.config.js`：

```js
resolve: {
  alias: { '@': path.resolve(__dirname, '../../packages/desktop-ui/src') },
  dedupe: ['pinia', 'pinia-plugin-persistedstate', 'vue', 'naive-ui'],
},
optimizeDeps: {
  exclude: ['@zplayer/app-core', '@zplayer/desktop-ui'],
},
```

`apps/desktop/tsconfig.json` 的 paths 与 include 改为：

```json
"paths": { "@/*": ["../../packages/desktop-ui/src/*", "./src/*"] }
```

```json
"include": ["src/**/*.ts", "src/**/*.d.ts", "src/**/*.tsx", "src/**/*.vue", "../../packages/desktop-ui/src/**/*.ts", "../../packages/desktop-ui/src/**/*.d.ts", "../../packages/desktop-ui/src/**/*.tsx", "../../packages/desktop-ui/src/**/*.vue", "electron/**/*.js", "../../packages/shared/src/**/*.d.ts", "../../packages/app-core/src/**/*.d.ts"]
```

`apps/desktop/vitest.config.ts` 的 alias 同时保留入口与共享 UI：

```ts
alias: [
  { find: /^@\/platform\/electron$/, replacement: fileURLToPath(new URL('./src/platform/electron.ts', import.meta.url)) },
  { find: '@', replacement: fileURLToPath(new URL('../../packages/desktop-ui/src', import.meta.url)) },
],
```

`packages/desktop-ui/vitest.config.ts` 保持 `@` 指向自己的 `src`。

- [ ] **Step 4: 保持 host-policy 单一事实源**

以下替换必须精确执行：

```text
packages/desktop-ui/src/api/http.ts:
  ../../electron/host-policy.js → @/platform/host-policy.js

apps/desktop/electron/cache-downloader.js:
  ./host-policy.js → ../../../packages/desktop-ui/src/platform/host-policy.js

apps/desktop/electron/ipc-fetch-service.js:
  ./host-policy.js → ../../../packages/desktop-ui/src/platform/host-policy.js

apps/desktop/electron/ipc-fetch-service.test.js:
  ./host-policy.js → ../../../packages/desktop-ui/src/platform/host-policy.js
```

同步更新注释路径，但不改策略表内容。

- [ ] **Step 5: 声明渲染依赖并安装**

`@zplayer/desktop-ui` 的 workspace 依赖已在 Task 2 Step 0 声明，本步骤只补渲染依赖：

```bash
pnpm --filter @zplayer/desktop-ui add @vicons/ionicons5@^0.13.0 dplayer@^1.27.1 fflate@^0.8.3 gifenc@^1.0.3 hls.js@^1.6.16 md5@^2.3.0 morphicons@^1.7.1 node-html-parser@^7.1.0 qrcode@^1.5.4 socket.io-client@^4.8.1
pnpm --filter @zplayer/desktop-ui add -D @types/md5@^2.3.6 @types/qrcode@^1.5.6 @unocss/vite unocss@^0.65.0
pnpm install
```

`@unocss/vite` 若只由 app 配置使用则留在 shell，不重复加入 desktop-ui dependencies。保留 Electron 包原有依赖，避免本阶段同时改 pansou/hls 资源路径。

- [ ] **Step 6: 验证机械搬迁**

```bash
pnpm --filter @zplayer/desktop-ui test
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop test
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
pnpm --filter zplayer-desktop check:electron
```

预期：与 P0 基线相比无新增失败。手动运行 `pnpm dev:desktop`，验证主窗、宠物、歌词和启动画面均能加载。

- [ ] **Step 7: 提交机械搬迁**

```bash
git add apps/desktop packages/desktop-ui pnpm-lock.yaml
git commit -m "refactor(desktop): 将渲染层迁入共享 desktop-ui 包"
```

### Task 4: 抽出 createDesktopApp 并显式注入平台

**Files:**
- Modify: `packages/desktop-ui/package.json`
- Modify: `packages/desktop-ui/src/main.js` → `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`
- Modify: `packages/desktop-ui/src/index.ts`
- Modify: `apps/desktop/src/main.js`
- Test: `packages/desktop-ui/src/bootstrap/createDesktopApp.test.ts`

- [ ] **Step 1: 写启动顺序测试**

```ts
import { expect, it, vi } from 'vitest'

it('平台注入早于应用 mount', async () => {
  const events: string[] = []
  vi.doMock('@zplayer/shared/core', async importOriginal => ({
    ...await importOriginal<typeof import('@zplayer/shared/core')>(),
    setPlatformHttp: () => events.push('http'),
    setPlatformStorage: () => events.push('storage'),
  }))
  // 测试通过创建函数的最小启动协调器验证顺序，不挂载真实 DOM。
  const { runDesktopBootstrap } = await import('./createDesktopApp')
  runDesktopBootstrap({
    setPlatform: () => events.push('platform'),
    setHttp: () => events.push('http'),
    setStorage: () => events.push('storage'),
  })
  expect(events).toEqual(['platform', 'http', 'storage'])
})
```

为避免为了测试引入完整 Vue DOM，实际实现将启动协调器与 Vue mount 分离；页面集成测试由 Electron 真机烟雾覆盖。

- [ ] **Step 2: 运行测试确认失败**

```bash
pnpm --filter @zplayer/desktop-ui test -- createDesktopApp.test.ts
```

预期：因 `runDesktopBootstrap` 尚未定义而失败。

- [ ] **Step 3: 实现启动协调器和应用工厂**

```ts
export function runDesktopBootstrap(steps: Record<'setPlatform' | 'setHttp' | 'setStorage', () => void>): void {
  steps.setPlatform()
  steps.setHttp()
  steps.setStorage()
}
```

将现有 `main.js` 移到 `bootstrap/createDesktopApp.ts`。把原有 app-core、本地小说、频道探活、Pinia、router、uni shim、`createApp` 与 `mount` 代码原样移入同目录的 `mountDesktopApplication(platform)`；应用工厂只保留以下可审查顺序，不复制第二套装配逻辑：

```ts
export function createDesktopApp(platform: DesktopPlatform) {
  runDesktopBootstrap({
    setPlatform: () => setDesktopPlatform(platform),
    setHttp: () => setPlatformHttp({
      client: new FetchHttpClient(),
      proxyUrl,
      proxyResourceUrl,
      streamRequest,
    }),
    setStorage: () => setPlatformStorage(createLocalStoragePlatform()),
  })
  setVideoCachePlatform(platform.videoCache)
  return mountDesktopApplication(platform)
}
```

`mountDesktopApplication` 必须返回原启动代码创建的 `{ app, pinia, router }`，使调用方能在测试或多窗口入口中清理实例。把现有 localStorage 的 JSON 解析和版本化 Pinia 包装原样提取为 `createLocalStoragePlatform()` 与 `createDesktopPinia()`，不得改变迁移版本或配额异常行为。

`src/index.ts` 增加下列导出，同时从 `packages/desktop-ui/package.json` 删除已不再使用的 `./entries/main` 导出：

```ts
export { createDesktopApp } from './bootstrap/createDesktopApp'
```

`apps/desktop/src/main.js` 改为：

```js
import { createDesktopApp } from '@zplayer/desktop-ui'
import { createElectronPlatform } from './platform/electron'

createDesktopApp(createElectronPlatform())
```

- [ ] **Step 4: 验证启动测试与 Electron 主窗**

```bash
pnpm --filter @zplayer/desktop-ui test -- createDesktopApp.test.ts
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
pnpm dev:desktop
```

预期：启动顺序测试通过；Electron 主窗的源、收藏、历史、音乐状态与 WebDAV 行为不变。

- [ ] **Step 5: 提交应用工厂**

```bash
git add apps/desktop/src/main.js packages/desktop-ui/src
git commit -m "refactor(desktop): 抽出共享桌面应用工厂与平台注入"
```

### Task 5: 移除 shared 与 app-core 的 Electron 嗅探

**Files:**
- Modify: `packages/app-core/package.json`
- Modify: `packages/app-core/src/platform/context.ts`
- Modify: `packages/app-core/src/components/DiscoverRail.vue`
- Modify: `packages/app-core/src/views/Home.vue`
- Test: `packages/app-core/src/platform/context.test.ts`
- Modify: `packages/shared/src/novel/index.ts`
- Modify: `packages/shared/src/weather/composables/locate.ts`
- Modify: `packages/shared/src/novel/tts/edge-transport.ts`
- Modify: `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`
- Test: `packages/shared/src/weather/composables/locate.test.ts`
- Test: `packages/shared/src/novel/tts/edge-transport.test.ts`

- [ ] **Step 1: 为 app-core capability 与 shared TTS 注入写失败测试**

先在 `packages/app-core/package.json` 增加 `"test": "vitest run"` 和 catalog 版本的 Vitest devDependency。`context.test.ts` 通过 `setAppPlatform` 分别注入 `settingsNavigation:false/true`，断言 `getAppPlatform()` 返回对应值；设置入口的实际显示由本任务的 Electron 手工验收覆盖，不为两个条件引入新的组件测试栈。

TTS 测试使用以下公开契约：

```ts
const bridge = {
  open: vi.fn(async () => ({ ok: true, channelId: 'test-channel' })),
  send: vi.fn(async () => ({ ok: true })),
  close: vi.fn(async () => ({ ok: true })),
  onFrame: vi.fn(() => vi.fn()),
}
setEdgeTtsBridge(bridge)
expect(bridgeAvailable()).toBe(true)
expect(detectEdgeTransportKind()).toBe('bridge')
setEdgeTtsBridge(null)
```

天气测试注入 shared `PlatformHttp`，断言请求走 `HttpClient`，并覆盖非 200、无效 JSON 与网络失败降级。

- [ ] **Step 2: 运行测试确认失败**

```bash
pnpm --filter @zplayer/shared test -- edge-transport.test.ts locate.test.ts
pnpm --filter @zplayer/app-core test
```

预期：TTS 因 `setEdgeTtsBridge` 不存在而失败；app-core 测试先因 capability 未定义而无法通过类型检查，新增实现后再运行至通过。

- [ ] **Step 3: 实现 capability 和 HTTP 统一**

`AppPlatformConfig` 增加：

```ts
/** desktop 系壳有设置页；TV/mobile 不注入时隐藏桌面设置深链。 */
settingsNavigation?: boolean
```

`DiscoverRail.vue` 与 `Home.vue` 分别把 Electron 探测替换为：

```ts
const canOpenSettings = getAppPlatform().settingsNavigation === true
```

```ts
const onboardSecondaryLinks = getAppPlatform().settingsNavigation === true
  ? [
      { label: '导入 TVBox 订阅', target: '/settings?section=tvbox' },
      { label: '导入聚合插件', target: '/settings?section=sync' },
    ]
  : []
```

Electron 的 `setAppPlatform` 增加 `settingsNavigation: platform.capabilities.settingsNavigation`。

天气定位删除 `window.electronAPI` 分支，统一调用 shared HTTP：

```ts
const response = await useHttpClient().request({
  url: 'http://ip-api.com/json/?lang=zh-CN&fields=status,regionName,city',
  method: 'GET',
  timeout: 6000,
})
const statusCode = response.statusCode
const body = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
```

保留原 URL 与后续 status/city 校验，避免把平台解耦和上游 HTTP 支持策略混在一次行为变更中。

实现后立即验证桌面真实网络路径：`rg -n "ip-api" apps/desktop/electron/host-policy.js` 确认是否被 hostNeedsIpc 覆盖；未覆盖时 `pnpm dev:desktop` 手工验证天气定位能拿到城市。若渲染层 fetch 因 CORS/明文 http 失败，把 ip-api.com 按「表里加一行」惯例加进 host-policy needsIpc（唯一事实源的既定扩展方式，不算破坏「不改主进程行为」边界）——不要留一条只有 mock 测试护体的路径。

- [ ] **Step 4: 实现 Edge TTS 显式桥注入**

在 shared 定义：

```ts
export interface EdgeTtsBridge {
  open(url: string): Promise<{ ok?: boolean, channelId?: string, error?: string }>
  send(channelId: string, text: string): Promise<{ ok?: boolean, error?: string }>
  close(channelId: string): Promise<unknown>
  onFrame(callback: (payload: BridgeFramePayload) => void): () => void
}

let edgeTtsBridge: EdgeTtsBridge | null = null
export function setEdgeTtsBridge(bridge: EdgeTtsBridge | null): void { edgeTtsBridge = bridge }
```

`bridgeAvailable()` 只检查 `edgeTtsBridge`。`BridgeTransport` 保留现有方法结构：connect 内以 `const result = await bridge.open(url)` 替换原 IPC open；send/close 先执行 `const id = this.channelId` 和 `if (!id) return`，再分别调用 `bridge.send(id, text)`、`bridge.close(id)`；订阅固定为 `this.unsubscribe = bridge.onFrame(payload => this.handleFrame(payload))`。

保留先订阅后 open、pending 帧、身份守卫和错误语义。Electron 平台适配器用原 `zplayer:tts:open/send/close` 与 `onTtsFrame` 实现该接口，不改主进程。`packages/shared/src/novel/index.ts` 显式导出 `setEdgeTtsBridge` 与 `EdgeTtsBridge` 类型。

- [ ] **Step 5: 验证共享层无 Electron 引用**

```bash
pnpm --filter @zplayer/shared test -- edge-transport.test.ts locate.test.ts
rg -n 'electronAPI|window\.electron' packages/shared/src packages/app-core/src
```

预期：测试通过，搜索无结果；注释若含历史 Electron 字样可保留，但不得有可执行调用。

- [ ] **Step 6: 提交共享层解耦**

```bash
git add packages/shared packages/app-core packages/desktop-ui apps/desktop/src/platform
git commit -m "refactor(shared): 移除天气与 TTS 的 Electron 直接耦合"
```

### Task 6: 迁移核心 HTTP、缓存、小说、窗口、更新与快捷键

**Files:**
- Modify: `packages/desktop-ui/src/api/http.ts`
- Modify: `packages/desktop-ui/src/utils/video-cache/fs-adapter.ts`
- Modify: `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`
- Modify: `packages/desktop-ui/src/components/WindowControls.vue`
- Modify: `packages/desktop-ui/src/composables/useAppUpdater.ts`
- Modify: `packages/desktop-ui/src/stores/global-shortcuts.ts`
- Test: `packages/desktop-ui/src/api/http.test.ts`
- Test: `packages/desktop-ui/src/utils/video-cache/__tests__/fs-adapter.test.ts`

- [ ] **Step 1: 扩展契约测试覆盖取消、解绑与错误**

为网络、缓存、窗口、updater、快捷键分别增加以下断言：

```ts
await expect(platform.videoCache.fsIo.cancelDownload('token')).resolves.toBeUndefined()
expect(unsubscribe).toBeTypeOf('function')
await expect(platform.network.request(badOptions)).rejects.toMatchObject({ code: 'network' })
```

测试中的 `badOptions` 使用模拟平台返回的 `DesktopPlatformError('network', 'offline', true)`，不依赖真实断网。Electron 适配器负责把 IPC 错误映射为稳定错误码；UI 不再解析 Electron 的完整错误前缀。

- [ ] **Step 2: 验证新增测试失败**

```bash
pnpm --filter @zplayer/desktop-ui test -- http.test.ts fs-adapter.test.ts
pnpm --filter zplayer-desktop test -- electron.test.ts
```

预期：新增错误映射/取消断言失败，现有通道 payload 断言仍通过。

- [ ] **Step 3: 迁移 HTTP 与 DoH**

`viaIpcFetch` 和 DoH 开关只调用注入平台：

```ts
const result = await getDesktopPlatform().network.request({
  url, method, headers, data: body,
  timeout: options.timeout || 12000,
  responseType: options.responseType,
})
```

```ts
dohReroutePromise ??= getDesktopPlatform().network.getDohConfig()
  .then(cfg => !!cfg?.active)
  .catch(() => false)
```

Electron `network.request` 用 try/catch 包装原 IPC 调用，并统一映射错误：

```ts
function toNetworkPlatformError(error: unknown): DesktopPlatformError {
  const message = error instanceof Error ? error.message : String(error)
  const code = /cancelled|canceled/i.test(message) ? 'cancelled' : 'network'
  return new DesktopPlatformError(code, message, true)
}
```

`classifyFetchRejection` 在 `isHttpError` 之后增加：

```ts
if (err instanceof DesktopPlatformError) {
  const kind = err.message.includes('Request timeout') ? 'timeout' : 'network'
  return new HttpError({ kind, url, raw: err.message })
}
```

保留 `shouldUseIpc`、renderer fetch、base64 转换、脱敏日志及原 HTTP 错误语义。Tauri 在 P2 决定 `shouldUseIpc` 的具体实现，P1 不改 Electron 分流。

- [ ] **Step 4: 将视频缓存适配器改为工厂**

```ts
import type { EpisodeMeta, VideoCachePlatform } from '@zplayer/shared/video-cache'
import type { DesktopCapabilities, DesktopInvokeChannel, DesktopLegacyBridge, DesktopNetworkBridge } from '@/platform/types'
import { getDesktopPlatform } from '@/platform/current'

export function createVideoCachePlatform(
  bridge: DesktopLegacyBridge,
  network: DesktopNetworkBridge,
  capabilities: DesktopCapabilities,
): VideoCachePlatform {
  const invoke = <T>(channel: DesktopInvokeChannel, data?: unknown) => bridge.invoke<T>(channel, data)
  return {
    fsIo: {
      cacheRoot: () => 'zplayer-cache',
      readDiskInfo: () => invoke<{ total: number, free: number }>('zplayer-cache:disk-info')
        .catch(() => ({ total: 0, free: 0 })),
      ensureDir: path => invoke<void>('zplayer-cache:ensure-dir', { path }),
      writeTextFile: (path, content) => invoke<void>('zplayer-cache:write-text', { path, content }),
      readTextFile: path => invoke<string | null>('zplayer-cache:read-text', { path }),
      fileExists: path => invoke<boolean>('zplayer-cache:exists', { path }),
      listDir: path => invoke<string[]>('zplayer-cache:list-dir', { path }),
      removeDirRecursively: path => invoke<void>('zplayer-cache:remove-dir', { path }),
      downloadBinary: (url, destPath, timeoutMs = 30000, token = '', opts) =>
        invoke<number>('zplayer-cache:download', {
          url, path: destPath, timeout: timeoutMs, token, keepPart: opts?.keepPart === true,
        }),
      cancelDownload: token => invoke<void>('zplayer-cache:cancel-download', { token }),
      scanMetas: (rootPath, excludeDirs) =>
        invoke<EpisodeMeta[]>('zplayer-cache:scan-metas', { path: rootPath, excludeDirs }),
    },
    httpIo: {
      fetchText: (url, timeoutMs = 15000) => network.request({ url, method: 'GET', timeout: timeoutMs }),
      headContentType,
    },
    networkIo: { getCurrentNetworkType: async () => 'wifi' },
    ui: { confirmMeteredDownload: async () => true },
    isSupported: () => capabilities.videoCache,
    legacyCacheDirs: () => [],
  }
}

export function moveFile(fromPath: string, toPath: string): Promise<void> {
  return getDesktopPlatform().legacy.invoke<void>('zplayer-cache:move', { from: fromPath, to: toPath })
}

export function openCachePath(logicalPath: string): Promise<string> {
  return getDesktopPlatform().legacy.invoke('zplayer-cache:open-path', { path: logicalPath })
}
```

`toFileUrl` 保持原纯函数与 URL 格式。Electron 适配器先把 `capabilities`、`network`、`legacy` 提为局部常量，再用 `createVideoCachePlatform(legacy, network, capabilities)` 构造 `videoCache`，避免循环引用；窗口、小说和其他字段继续使用 Task 2 的实现。

- [ ] **Step 5: 迁移小说、窗口、updater 与快捷键**

统一使用以下公开调用，不再读取 Electron 全局：

```ts
const platform = getDesktopPlatform()
await platform.novel.readText(bookId)
await platform.novel.saveText(bookId, text)
platform.window.minimize()
platform.window.maximize()
platform.window.close()
const off = platform.window.onMaximizedChange(refresh)
```

为 updater 与 shortcuts 增加领域接口：

```ts
interface DesktopUpdaterBridge {
  status(): Promise<UpdatePayload>
  check(): Promise<UpdatePayload>
  download(): Promise<UpdatePayload>
  cancel(): Promise<UpdatePayload>
  install(): Promise<void>
  onEvent(callback: (payload: UpdatePayload) => void): Unsubscribe
}

interface DesktopShortcutBridge {
  get(): Promise<{ config: GlobalShortcutsConfig, status: Partial<GlobalShortcutRegistrationStatus> }>
  set(config: GlobalShortcutsConfig): Promise<{ ok: boolean, error?: string, config: GlobalShortcutsConfig, status?: Partial<GlobalShortcutRegistrationStatus> }>
}
```

Electron 适配器内部映射原 `update:*`、`shortcuts:get/set` 和六个更新事件；`useAppUpdater` 只保留一个订阅与解绑，不逐项写 Electron 通道。

- [ ] **Step 6: 运行核心契约与现有回归**

```bash
pnpm --filter @zplayer/desktop-ui test
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop test
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
```

预期：无新增失败。手动验证一次受限域 HTTP、缓存下载/取消、本地小说、窗口按钮、更新状态读取与快捷键读取/保存。

- [ ] **Step 7: 提交核心领域迁移**

```bash
git add apps/desktop/src/platform packages/desktop-ui/src
git commit -m "refactor(desktop): 核心平台能力改走强类型契约"
```

### Task 7: 收编高级服务 legacy 面与多窗口入口

**Files:**
- Modify: `packages/desktop-ui/src/platform/types.ts`
- Modify: `packages/desktop-ui/src/pet/main.js`
- Modify: `packages/desktop-ui/src/lyric/main.js`
- Modify: `packages/desktop-ui/src/boot/main.ts`
- Modify: `apps/desktop/src/{pet/main.js,lyric/main.js,boot/main.ts}`
- Modify: `packages/desktop-ui/src/App.vue`
- Modify: 当前包含 `electronAPI` 的 desktop-ui 高级组件、composables 与 views
- Modify: `packages/desktop-ui/src/bootstrap/createDesktopApp.ts`

- [ ] **Step 1: 写 legacy 通道类型测试**

```ts
import { expectTypeOf } from 'vitest'
import type { DesktopInvokeChannel } from './types'

expectTypeOf<'zplayer:torrent:list'>().toMatchTypeOf<DesktopInvokeChannel>()
expectTypeOf<'not-allowed:command'>().not.toMatchTypeOf<DesktopInvokeChannel>()
```

同时用运行时测试验证 Electron legacy 仍调用原 preload 白名单，不在新层额外放开通道。

- [ ] **Step 2: 验证测试与类型断言通过**

```bash
pnpm --filter @zplayer/desktop-ui test
pnpm --filter @zplayer/desktop-ui typecheck
```

预期：合法通道通过、非法通道类型断言通过。若出现既有通道不在模板联合类型中，只补齐与 preload 白名单一致的模板，不增加新的运行时通道。

- [ ] **Step 3: 将全部高级服务调用收编到当前平台**

迁移模式固定为：

```ts
// 迁移前
const result = await window.electronAPI.invoke('zplayer:torrent:list')

// 迁移后
import { getDesktopPlatform } from '@/platform/current'
const result = await getDesktopPlatform().legacy.invoke<TorrentSnapshot[]>('zplayer:torrent:list')
```

事件迁移模式：

```ts
const unsubscribe = getDesktopPlatform().legacy.on<TorrentEventPayload>(
  'zplayer:torrent:event',
  payload => handler(payload),
)
```

专用 `streamFetch`、`onTtsFrame`、`onShareResolve`、TV pairing 和 WebDAV 配置分别提升为 `platform.stream`、`platform.share`、`platform.tvPairing`、`platform.webdav`；不得把它们降回无类型 `any`。先在 `platform/types.ts` 写出这四个接口的契约（照 Task 1 模式：接口 + 错误语义，boot 桥同款），Electron 适配器再实现——不允许先写调用点再倒推类型。现有接口返回类型从各调用文件提取到 `platform/service-types.ts`，由调用方和 Electron 适配器共同引用。

涉及文件由以下命令生成并逐项勾选，不允许遗漏：

```bash
rg -l 'window\.electronAPI|electronAPI\?|electronAPI\.' packages/desktop-ui/src -g '!**/*.test.*' -g '!**/__tests__/**' | sort
```

每个文件只替换桥获取方式，保持通道名、payload、catch、可选降级和业务状态机不变。对原先 `electronAPI` 缺失时静默跳过的路径，改为检查相应 capability；不得因 `getDesktopPlatform()` 已存在就假装高级服务可用。

- [ ] **Step 4: 将宠物、歌词和启动画面改为显式平台入口**

共享入口分别导出：

```ts
export function startPetApp(platform: DesktopPlatform): void {
  setDesktopPlatform(platform)
  // 原 pet/main.js 初始化与事件绑定按原顺序执行
}
```

```ts
export function startLyricApp(platform: DesktopPlatform): void {
  setDesktopPlatform(platform)
  // 原 lyric/main.js 初始化与订阅按原顺序执行
}
```

```ts
export function startBootApp(platform: DesktopPlatform): void {
  setDesktopPlatform(platform)
  // 原 boot/main.ts 初始化；完成时调用 platform.boot.done()
}
```

Electron 三个薄入口分别调用上述函数并传 `createElectronPlatform()`。`platform.boot.done()` 内部仍调用原 `bootDone()`；歌词、宠物使用各自领域桥或 legacy 面，不能读取 `window.electronAPI`。

- [ ] **Step 5: 验证桥接收编与四窗口**

```bash
rg -n 'window\.electronAPI|electronAPI\?|electronAPI\.' packages/desktop-ui/src packages/shared/src packages/app-core/src
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
pnpm dev:desktop
```

预期：搜索无结果；主窗、宠物、歌词、启动画面均工作，音乐状态广播、宠物搜索、AI SSE、歌词更新和 bootDone 不回归。

- [ ] **Step 6: 提交高级服务收编**

```bash
git add apps/desktop/src packages/desktop-ui/src
git commit -m "refactor(desktop): 收编高级服务桥与多窗口平台入口"
```

### Task 8: 添加平台边界防漂、完成 Electron 回归并更新文档

**Files:**
- Create: `scripts/verify-desktop-platform-boundary.mjs`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `AGENTS.md`
- Modify: `CLAUDE.md`
- Modify: `CONTEXT.md`
- Create: `docs/adr/0005-dual-desktop-shell-platform-contracts.md`
- Test: `scripts/verify-desktop-platform-boundary.test.mjs`

- [ ] **Step 1: 写边界检查器的失败测试**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { findForbiddenBridgeReferences } from './verify-desktop-platform-boundary.mjs'

test('UI 中出现 Electron API 时报告文件与行号', () => {
  const hits = findForbiddenBridgeReferences('const x = 1\nwindow.electronAPI.invoke("x")', 'Example.ts')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].line, 2)
})

test('Electron 适配器由调用方显式豁免，不影响扫描函数', () => {
  assert.equal(findForbiddenBridgeReferences('// electronAPI 历史说明', 'Example.ts').length, 0)
})
```

- [ ] **Step 2: 验证测试失败**

```bash
node --test scripts/verify-desktop-platform-boundary.test.mjs
```

预期：因检查器不存在而失败。

- [ ] **Step 3: 实现边界检查器**

```js
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOTS = ['packages/desktop-ui/src', 'packages/shared/src', 'packages/app-core/src']
const SOURCE = new Set(['.ts', '.tsx', '.js', '.jsx', '.vue'])
const FORBIDDEN = /\belectronAPI\b|@tauri-apps\/(?:api|plugin-)/

export function findForbiddenBridgeReferences(text, file) {
  return text.split('\n').flatMap((line, index) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return []
    return FORBIDDEN.test(line) ? [{ file, line: index + 1, text: trimmed }] : []
  })
}

export function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') yield* sourceFiles(full)
    } else if (SOURCE.has(path.extname(entry.name)) && !/\.(?:test|spec)\./.test(entry.name)) {
      yield full
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const failures = ROOTS.flatMap(root => [...sourceFiles(root)].flatMap(file =>
    findForbiddenBridgeReferences(fs.readFileSync(file, 'utf8'), file),
  ))
  if (failures.length) {
    for (const hit of failures) console.error(`${hit.file}:${hit.line} ${hit.text}`)
    process.exitCode = 1
  } else {
    console.log('Desktop platform boundary OK')
  }
}
```

扫描器覆盖所有非测试生产源码，并同时禁止 Electron 与 Tauri 专用 API。唯一 Electron 生产豁免是 `apps/desktop/src/platform/electron.ts`；未来 Tauri 适配器也必须放在 `apps/desktop-tauri`，不能进入这三个共享扫描根。

根 `package.json` 增加：

```json
"verify:desktop-platform": "node --test scripts/verify-desktop-platform-boundary.test.mjs && node scripts/verify-desktop-platform-boundary.mjs"
```

同时把根 `test` 脚本改为 `"turbo run test && pnpm verify:desktop-platform"`——防漂检查进入默认测试管道，而不是孤立脚本。

- [ ] **Step 4: 运行边界检查与完整回归**

```bash
pnpm verify:desktop-platform
pnpm --filter @zplayer/desktop-ui test
pnpm --filter @zplayer/desktop-ui typecheck
pnpm --filter zplayer-desktop check:electron
pnpm --filter zplayer-desktop test
pnpm --filter zplayer-desktop typecheck
pnpm --filter zplayer-desktop build
pnpm build:shared
```

预期：边界检查通过；Electron 与 P0 基线相比无新增失败。已知 `cover.test.ts` 预失败仍单独记录，不能算作通过。

- [ ] **Step 5: 执行 Electron 核心手工验收**

运行 `pnpm dev:desktop`，至少验证：

1. 主窗启动、设置导航、源管理、搜索、详情与播放、天气定位（Task 5 网络路径改动的回归项）。
2. 收藏/历史重启持久化，WebDAV 配置读取与同步。
3. HLS 广告过滤、音乐播放/歌词、小说/漫画阅读。
4. 缓存下载/取消/离线播放、本地小说读取。
5. 宠物、歌词、启动画面、全局快捷键、更新状态读取。
6. Torrent、分享、TV 配对入口的 IPC 通道和错误降级不变；无真实硬件的项目明确记录未做硬件验证。

预期：结果与 P0 功能基线一致；任何行为差异先修复，不进入 P2。

- [ ] **Step 6: 更新架构文档**

README 增加 `packages/desktop-ui` 与双壳职责；CLAUDE 增加：

```markdown
### 桌面双壳平台边界

- 桌面共享渲染层位于 `packages/desktop-ui`，Electron/Tauri 入口只创建平台实现并调用应用工厂。
- UI/shared/app-core 禁止直接读取 `window.electronAPI` 或 Tauri 全局 API。
- 核心能力走领域平台接口；legacy 通道面仅承接 P1 既有高级服务，新功能不得新增 legacy 调用。
- 改平台契约必须同步双端适配器、契约测试与 `pnpm verify:desktop-platform`。
```

CONTEXT 增加 `desktop-platform seam` 和 `legacy service bridge` 的定义；ADR 0005 记录为何不复制前端、为何保留 Electron IPC、为何高级服务在 P5 才领域化。

AGENTS.md 同步（本仓的 agent 架构日志，不更新会误导后续会话）：① host-policy「唯一事实源」位置改为 `packages/desktop-ui/src/platform/host-policy.js`（主进程经相对 import 引用，渲染层 `@/platform/host-policy.js`）；② 登记新包 `packages/desktop-ui` 与双壳边界（UI/shared/app-core 禁止 electronAPI/Tauri API，legacy 通道面只收编 P1 存量）；③ 命令区登记 `pnpm verify:desktop-platform`。

- [ ] **Step 7: 提交防漂与文档**

```bash
git add package.json scripts/verify-desktop-platform-boundary.mjs scripts/verify-desktop-platform-boundary.test.mjs README.md AGENTS.md CLAUDE.md CONTEXT.md docs/adr/0005-dual-desktop-shell-platform-contracts.md
git commit -m "docs: 固化桌面双壳平台边界与防漂检查"
```

## P1 交付物

- `packages/desktop-ui` 可由 Electron/Tauri 两个薄壳复用。
- Electron 适配器承接现有 IPC，主进程协议与用户数据不变。
- UI/shared/app-core 不再直接依赖 Electron API。
- 核心能力有领域契约，高级服务有隔离且受白名单约束的过渡面。
- 自动边界检查、双端契约测试基础与 Electron 全量回归结果齐备。
- P2 只需新增 Tauri 平台实现，不需要再次搬迁页面或复制业务逻辑。
