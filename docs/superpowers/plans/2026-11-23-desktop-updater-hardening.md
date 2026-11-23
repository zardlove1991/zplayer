# 桌面端更新检查加固 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **项目约定优先**：本计划默认由用户自行实施；commit 消息用中文；不自动提交，改完等审核。委托 agent 执行时同样遵守。

**Goal:** 更新失败可回滚可重试、自动检查失败静默、检查 15s 超时、下载停滞 30s watchdog、字节进度、状态机归共享 Pinia store（双壳复用）、更新通道迁 CF R2 根治国内下载卡。

**Architecture:** 状态机唯一真相在 `packages/desktop-ui/src/stores/app-update.ts`；Electron 主进程薄化为原始事实转发；Tauri 壳零改动（capability=false）。契约仅 UpdatePayload +2 可选字段。详见 `docs/superpowers/specs/2026-11-23-desktop-updater-hardening-design.md`（下称 SPEC，§ 引用均指该文档）。

**Tech Stack:** Vue 3 + Pinia（options store）+ vitest（fake-platform / vi.mock / fake timers）+ electron-updater 6.8.9 + electron-builder generic provider + Cloudflare R2 + wrangler@4 + GitHub Actions。

**提交边界（硬约束）：** Task 3 的 store + 4 消费方 + 测试迁移 + 删 composable 必须**同一原子提交**（SPEC §8），中间态编译红。其余 Task 各自独立提交。

---

### Task 1: 契约扩展（SPEC §4.3 / T1）

**Files:**
- Modify: `packages/desktop-ui/src/platform/types.ts:118-126`

- [ ] **Step 1: UpdatePayload 加两个可选字段**

```ts
/** 更新器载荷（store apply 的入参形态，字段全部可选渐进生效） */
export interface UpdatePayload {
  state?: string
  currentVersion?: string
  latestVersion?: string
  releaseNotes?: string
  progress?: number
  error?: string
  portable?: boolean
  downloadedBytes?: number
  totalBytes?: number | null
}
```

`DesktopUpdaterBridge` **一字不动**（check() 签名不变，manual 是 store 参数）。

- [ ] **Step 2: 验证双壳契约零回归**

Run: `pnpm --filter zplayer-desktop-tauri test && pnpm verify:desktop-platform`
Expected: 全绿（Tauri 桩零参箭头函数与可选字段兼容）。

- [ ] **Step 3: Commit**

```bash
git add packages/desktop-ui/src/platform/types.ts
git commit -m "feat(desktop-ui): 更新契约 UpdatePayload 增加字节进度可选字段"
```

---

### Task 2: Electron 主进程薄化 + 测试（SPEC §4.2 / T2+T5，TDD）

**Files:**
- Create: `apps/desktop/electron/update-service.test.ts`
- Modify: `apps/desktop/electron/update-service.js`

- [ ] **Step 1: 写失败测试（6 例，vitest node env）**

```ts
// apps/desktop/electron/update-service.test.ts
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Array<{ channel: string, payload: any }> = []
const handlers: Record<string, (...args: any[]) => void> = {}
const win = { isDestroyed: () => false, webContents: { send: (channel: string, payload: any) => sent.push({ channel, payload }) } }

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', isPackaged: true, getPath: () => '/tmp' },
}))
vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (ev: string, cb: (...args: any[]) => void) => { handlers[ev] = cb },
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(() => Promise.resolve([])),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    currentVersion: '1.0.0',
    logger: null,
  },
}))

import { autoUpdater } from 'electron-updater'
import { app } from 'electron'
import { initAutoUpdater, checkForUpdates, startDownloadUpdate, installUpdate } from './update-service'

beforeEach(() => {
  sent.length = 0
  delete process.env.ZPLAYER_UPDATE_FEED
  vi.mocked(autoUpdater.checkForUpdates).mockReset()
  initAutoUpdater(() => win as any)
  // lastStatus 是模块级变量，跨用例残留（如 checking 挂起态）会触发下一用例的 checking 守卫早退；
  // 用 not-available 事件把原始态 settles 到干净基线
  handlers['update-not-available']?.()
})

describe('update-service 薄壳语义', () => {
  it('download-progress 转发字节', () => {
    handlers['download-progress']({ percent: 42, transferred: 1000, total: 2000 })
    const last = sent.at(-1)!
    expect(last.channel).toBe('update:download-progress')
    expect(last.payload.downloadedBytes).toBe(1000)
    expect(last.payload.totalBytes).toBe(2000)
    expect(last.payload.progress).toBe(42)
  })

  it('下载中 error 广播原始态 downloading', async () => {
    vi.mocked(autoUpdater.checkForUpdates).mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } } as any)
    await checkForUpdates()
    startDownloadUpdate()
    handlers['error'](new Error('net down'))
    const err = sent.find(s => s.channel === 'update:error')!
    expect(err.payload.state).toBe('downloading')
    expect(err.payload.error).toContain('net down')
  })

  it('已下载后 error 广播原始态 downloaded', () => {
    handlers['update-downloaded']({ version: '2.0.0' })
    handlers['error'](new Error('install fail'))
    const err = sent.find(s => s.channel === 'update:error')!
    expect(err.payload.state).toBe('downloaded')
  })

  it('checking 阶段 error 事件抑制广播', () => {
    vi.mocked(autoUpdater.checkForUpdates).mockReturnValue(new Promise(() => {}) as any)
    void checkForUpdates()
    handlers['error'](new Error('check fail'))
    expect(sent.some(s => s.channel === 'update:error')).toBe(false)
  })

  it('checkForUpdates 失败返回 idle+error 且不广播', async () => {
    vi.mocked(autoUpdater.checkForUpdates).mockRejectedValue(new Error('releases.atom 404 not found'))
    const r = await checkForUpdates()
    expect(r.ok).toBe(false)
    expect(r.state).toBe('idle')
    expect(r.error).toContain('zplayer-release')
    expect(sent.some(s => s.channel === 'update:error')).toBe(false)
  })

  it('installUpdate 不写 app.isQuitting 死代码', async () => {
    handlers['update-downloaded']({ version: '2.0.0' })
    const r = installUpdate()
    expect(r.ok).toBe(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect((app as any).isQuitting).toBeUndefined()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter zplayer-desktop test update-service`
Expected: FAIL（字节字段 undefined / error 态被改写为 'error' / isQuitting 被写入）。

- [ ] **Step 3: 改 update-service.js（7 处，SPEC §4.2）**

3a. `lastStatus` 初始对象加两字段：

```js
let lastStatus = {
  state: 'idle',
  currentVersion: '',
  latestVersion: '',
  releaseNotes: '',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: null,
  error: '',
  portable: false,
}
```

3b. `autoUpdater.on('error')` 整个 handler 替换（原始态路由 + checking 抑制）：

```js
autoUpdater.on('error', (error) => {
  const msg = friendlyUpdateError(error)
  if (lastStatus.state === 'checking') {
    // check 失败由 checkForUpdates 返回值承载，不广播（防 auto 失败后重载再派生错误）
    lastStatus.error = msg
    return
  }
  lastStatus.error = msg
  send('update:error', { ...lastStatus })
})
```

3c. `download-progress` handler 替换：

```js
autoUpdater.on('download-progress', (progress) => {
  lastStatus = {
    ...lastStatus,
    state: 'downloading',
    progress: Math.min(100, Math.max(0, Number(progress && progress.percent) || 0)),
    downloadedBytes: Number(progress && progress.transferred) || 0,
    totalBytes: (progress && Number(progress.total)) || null,
  }
  send('update:download-progress', { ...lastStatus })
})
```

3d. `checkForUpdates` catch 块替换（置 idle，不广播）：

```js
  } catch (err) {
    lastStatus = {
      ...base,
      state: 'idle',
      error: friendlyUpdateError(err),
    }
    return { ok: false, ...lastStatus }
  }
```

（portable/dev 守卫分支、checking 守卫、try 内成功路径全部不动。）

3e. `startDownloadUpdate` promise.catch 替换（'cancelled' 忽略不变）：

```js
      promise.catch((err) => {
        if (!err || (err.message && err.message === 'cancelled')) return
        lastStatus = { ...lastStatus, error: err.message || String(err) }
        send('update:error', { ...lastStatus })
      })
```

外层同步 catch 同样去掉 `state: 'error'` 改写：

```js
  } catch (err) {
    lastStatus = { ...lastStatus, error: err && err.message ? err.message : String(err) }
    send('update:error', { ...lastStatus })
    return { ok: false, ...lastStatus }
  }
```

3f. `installUpdate` 删死代码行：

```js
export function installUpdate() {
  if (isPortable()) return { ok: false, error: '便携版不支持自动更新' }
  if (lastStatus.state !== 'downloaded') return { ok: false, error: '更新尚未下载完成' }
  setImmediate(() => autoUpdater.quitAndInstall(true, true))
  return { ok: true }
}
```

3g. `update-downloaded` handler 不动（state downloaded + progress 100）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter zplayer-desktop test update-service`
Expected: PASS 6/6。

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/electron/update-service.js apps/desktop/electron/update-service.test.ts
git commit -m "refactor(desktop): 更新主进程薄化——原始事实转发、字节进度、check 失败不广播、删 isQuitting 死代码"
```

---

### Task 3: 共享 store + 消费方迁移 + 测试（SPEC §4.1/§4.4/§3.1/§3.2 / T3+T4+T6，原子提交，TDD）

**Files:**
- Create: `packages/desktop-ui/src/stores/app-update.ts`
- Create: `packages/desktop-ui/src/stores/app-update.test.ts`
- Create: `packages/desktop-ui/src/utils/format-bytes.ts`
- Create: `packages/desktop-ui/src/components/settings/AboutSettings.test.ts`
- Modify: `packages/desktop-ui/src/App.vue:108,204-208`
- Modify: `packages/desktop-ui/src/components/TopBarUpdate.vue`
- Modify: `packages/desktop-ui/src/components/Sidebar.vue:19-22`
- Modify: `packages/desktop-ui/src/components/settings/AboutSettings.vue`
- Delete: `packages/desktop-ui/src/composables/useAppUpdater.ts`
- Delete: `packages/desktop-ui/src/composables/useAppUpdater.test.ts`

- [ ] **Step 1: 写 format-bytes 工具（对齐 TorrentFileSelectModal.vue:47-51 形态）**

```ts
// packages/desktop-ui/src/utils/format-bytes.ts
export function formatBytes(n: number): string {
  if (!n) return '0 B'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024).toFixed(0)} KB`
}
```

- [ ] **Step 2: 写失败的 store 测试（18 例）**

```ts
// packages/desktop-ui/src/stores/app-update.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'
import { useAppUpdateStore } from './app-update'

let fake: ReturnType<typeof createFakePlatform>
let store: ReturnType<typeof useAppUpdateStore>

// fake timers 下 flushPromises 会挂死（VTU 2.5.1 scheduler=setImmediate，被 sinon 假化）；
// advanceTimersByTimeAsync(0) 冲刷微任务 + 0ms 定时器，等效且安全
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  fake = createFakePlatform()
  setDesktopPlatform(fake.platform)
  setActivePinia(createPinia())
  store = useAppUpdateStore()
})
afterEach(() => {
  store.unbind()
  vi.useRealTimers()
  resetDesktopPlatformForTest()
})

/** 把 store 推进到 available（bind + 事件） */
async function toAvailable() {
  store.bind()
  await flush()
  fake.emitUpdaterEvent({ state: 'available', latestVersion: '2.0.0' })
}

describe('app-update store', () => {
  it('bind 只注册一次 onEvent + refresh 拉初始态', async () => {
    fake.platform.updater.status = vi.fn(async () => ({ state: 'idle', currentVersion: '1.0.0' }))
    store.bind()
    store.bind()
    await flush()
    expect(fake.platform.updater.status).toHaveBeenCalledTimes(1)
    expect(store.currentVersion).toBe('1.0.0')
  })

  it('capability off：bind/check/download/install 全 no-op 不触桩', async () => {
    fake.platform.capabilities.updater = false
    store.bind()
    await store.check()
    await store.download()
    await store.install()
    expect(fake.platform.updater.check).not.toHaveBeenCalled()
    expect(store.state).toBe('idle')
  })

  it('事件驱动状态 + pending getter', async () => {
    await toAvailable()
    expect(store.pending).toBe(true)
    fake.emitUpdaterEvent({ state: 'downloading', progress: 42 })
    expect(store.progress).toBe(42)
    fake.emitUpdaterEvent({ state: 'downloaded' })
    expect(store.pending).toBe(true)
    expect(store.progress).toBe(100)
  })

  it('下载失败 → available + failureStage=download（AC1）', async () => {
    await toAvailable()
    await store.download()
    fake.emitUpdaterEvent({ state: 'downloading', error: 'net down' })
    expect(store.state).toBe('available')
    expect(store.failureStage).toBe('download')
    expect(store.error).toBe('net down')
    expect(store.pending).toBe(true)
  })

  it('install 失败载荷不被 downloadActive 守卫吞（AC2/AC6）', async () => {
    store.bind()
    await flush()
    store.$patch({ state: 'downloaded' })
    fake.emitUpdaterEvent({ state: 'downloaded', error: 'install fail' })
    expect(store.state).toBe('downloaded')
    expect(store.failureStage).toBe('install')
    expect(store.installing).toBe(false)
  })

  it('auto check 失败静默（AC3）', async () => {
    fake.platform.updater.check = vi.fn(async () => ({ ok: false, state: 'idle', error: 'boom' }))
    await store.check({ manual: false })
    expect(store.state).toBe('idle')
    expect(store.error).toBe('')
  })

  it('manual check 失败可见（AC4）', async () => {
    fake.platform.updater.check = vi.fn(async () => ({ ok: false, state: 'idle', error: 'boom' }))
    await store.check()
    expect(store.state).toBe('error')
    expect(store.error).toBe('boom')
  })

  it('manual check 15s 超时（AC5）', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise(() => {}))
    const p = store.check()
    await vi.advanceTimersByTimeAsync(15_000)
    await p
    expect(store.state).toBe('error')
    expect(store.error).toContain('超时')
  })

  it('auto check 超时静默（AC5）', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise(() => {}))
    const p = store.check({ manual: false })
    await vi.advanceTimersByTimeAsync(15_000)
    await p
    expect(store.state).toBe('idle')
    expect(store.error).toBe('')
  })

  it('超时后迟到 available 事件被丢弃（AC6）', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise(() => {}))
    const p = store.check()
    await vi.advanceTimersByTimeAsync(15_000)
    await p
    fake.emitUpdaterEvent({ state: 'available', latestVersion: '9.9.9' })
    expect(store.state).toBe('error')
    expect(store.latestVersion).toBe('')
  })

  it('downloaded 短路：check 不打网络（AC7）', async () => {
    store.$patch({ state: 'downloaded' })
    await store.check()
    expect(fake.platform.updater.check).not.toHaveBeenCalled()
  })

  it('watchdog：30s 无进度自动取消 + 回滚（AC9）', async () => {
    await toAvailable()
    await store.download()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.platform.updater.cancel).toHaveBeenCalled()
    expect(store.state).toBe('available')
    expect(store.failureStage).toBe('download')
    expect(store.error).toContain('停滞')
  })

  it('watchdog：进度事件重置定时器不误杀（AC10）', async () => {
    await toAvailable()
    await store.download()
    await vi.advanceTimersByTimeAsync(29_000)
    fake.emitUpdaterEvent({ state: 'downloading', progress: 10, downloadedBytes: 100, totalBytes: 1000 })
    await vi.advanceTimersByTimeAsync(29_000)
    expect(store.state).toBe('downloading')
    expect(store.downloadedBytes).toBe(100)
    expect(store.totalBytes).toBe(1000)
  })

  it('用户 cancel：failureStage=null 区别于 watchdog（AC10）', async () => {
    await toAvailable()
    await store.download()
    await store.cancel()
    expect(store.failureStage).toBeNull()
    expect(store.error).toBe('')
  })

  it('回滚后迟到 progress 被丢弃（AC6）', async () => {
    await toAvailable()
    await store.download()
    await vi.advanceTimersByTimeAsync(30_000)
    fake.emitUpdaterEvent({ state: 'downloading', progress: 50 })
    expect(store.state).toBe('available')
  })

  it('refresh 重派生下载失败态（AC14）', async () => {
    await toAvailable()
    await store.download()
    fake.emitUpdaterEvent({ state: 'downloading', error: 'net down' })
    fake.platform.updater.status = vi.fn(async () => ({ state: 'downloading', error: 'net down' }))
    store.unbind()
    store.bind()
    await flush()
    expect(store.state).toBe('available')
    expect(store.failureStage).toBe('download')
  })

  it('install 守卫 + 调用桥（AC2）', async () => {
    store.$patch({ state: 'downloaded' })
    await store.install()
    expect(fake.platform.updater.install).toHaveBeenCalledTimes(1)
    store.$patch({ state: 'available' })
    await store.install()
    expect(fake.platform.updater.install).toHaveBeenCalledTimes(1)
  })

  it('check 并发守卫：pending 期间二次 check 忽略', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise(() => {}))
    void store.check()
    await store.check()
    expect(fake.platform.updater.check).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm --filter @zplayer/desktop-ui test app-update`
Expected: FAIL（`./app-update` 模块不存在）。

- [ ] **Step 4: 实现 store（完整代码，语义按 SPEC §3.1/§3.2/§4.1）**

```ts
// packages/desktop-ui/src/stores/app-update.ts
import { defineStore } from 'pinia'
import { getDesktopPlatform } from '@/platform/current'
import type { UpdatePayload } from '@/platform/types'

export type UpdaterState = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
export type FailureStage = 'download' | 'install' | null

const CHECK_TIMEOUT_MS = 15_000
const DOWNLOAD_STALL_TIMEOUT_MS = 30_000
const CHECK_TIMEOUT_MSG = '检查更新超时（15 秒），请检查网络后重试'
const STALL_MSG = '下载停滞超过 30 秒，已自动取消，请检查网络后重试'

export const useAppUpdateStore = defineStore('app-update', {
  state: () => ({
    state: 'idle' as UpdaterState,
    currentVersion: '',
    latestVersion: '',
    releaseNotes: '',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: null as number | null,
    error: '',
    failureStage: null as FailureStage,
    checking: false,
    portable: false,
    // 内部态（守卫/定时器/瞬态标记）
    bound: false,
    off: null as null | (() => void),
    stallTimer: null as null | ReturnType<typeof setTimeout>,
    activeCheckGen: null as null | number,
    downloadActive: false,
    installing: false,
    checkManual: true,
    checkGen: 0,
  }),
  getters: {
    pending: s => ['available', 'downloading', 'downloaded'].includes(s.state),
    busy: s => s.state === 'checking' || s.state === 'downloading',
  },
  actions: {
    bind() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.bound) return
      this.bound = true
      this.off = platform.updater.onEvent(p => this.apply(p))
      void this.refresh()
    },
    unbind() {
      this.off?.()
      this.off = null
      this.bound = false
      this.clearStall()
    },
    /** SPEC §3.2 路由优先级：error 分支 → 事实分支（守卫）→ 字段合并 */
    apply(p: UpdatePayload, explicit = false) {
      if (!p || typeof p !== 'object') return
      const guarded = !explicit
      if (p.error) {
        if (p.state === 'downloading') {
          if (guarded && !this.downloadActive) return
          this.clearStall()
          this.downloadActive = false
          this.state = 'available'
          this.failureStage = 'download'
          this.error = p.error
          return
        }
        if (p.state === 'downloaded') {
          // install 失败载荷：不受 downloadActive 守卫（下载早已 settle）
          this.installing = false
          this.state = 'downloaded'
          this.failureStage = 'install'
          this.error = p.error
          return
        }
        if (p.state === 'checking') {
          if (guarded && this.activeCheckGen === null) return
          this.checking = false
          this.activeCheckGen = null
          if (this.checkManual) { this.state = 'error'; this.error = p.error }
          else { this.state = 'idle'; this.error = ''; console.warn('[app-update] auto check failed:', p.error) }
          return
        }
        // 其他（含 idle）：陈旧 check 失败载荷 → 静默（manual 可见性由 check() 返回值保证）
        this.state = 'idle'
        this.error = ''
        return
      }
      if (p.state === 'checking' || p.state === 'available' || p.state === 'not-available') {
        if (guarded && this.activeCheckGen === null) return
      }
      if (p.state === 'downloading') {
        if (guarded && !this.downloadActive) return
        if (explicit) this.downloadActive = true
        this.armStall()
      }
      if (p.state === 'downloaded') {
        if (guarded && !this.downloadActive) return
        this.downloadActive = false
        this.clearStall()
        this.installing = false
      }
      if (p.state) this.state = p.state as UpdaterState
      if (typeof p.currentVersion === 'string') this.currentVersion = p.currentVersion
      if (typeof p.latestVersion === 'string') this.latestVersion = p.latestVersion
      if (typeof p.releaseNotes === 'string') this.releaseNotes = p.releaseNotes
      if (typeof p.progress === 'number') this.progress = p.progress
      if (typeof p.downloadedBytes === 'number') this.downloadedBytes = p.downloadedBytes
      if (p.totalBytes !== undefined) this.totalBytes = p.totalBytes
      if (typeof p.portable === 'boolean') this.portable = p.portable
      if (p.state === 'available' || p.state === 'not-available' || p.state === 'idle') {
        if (this.activeCheckGen !== null) { this.activeCheckGen = null; this.checking = false }
      }
      if (p.state === 'downloaded') this.progress = 100
    },
    async refresh() {
      if (!getDesktopPlatform().capabilities.updater) return
      try { this.apply(await getDesktopPlatform().updater.status(), true) } catch {}
    },
    async check(opts?: { manual?: boolean }) {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.checking) return
      if (this.state === 'downloaded') return
      const manual = opts?.manual !== false
      this.checkManual = manual
      const gen = ++this.checkGen
      this.activeCheckGen = gen
      this.checking = true
      this.state = 'checking'
      this.error = ''
      this.failureStage = null
      let timer: ReturnType<typeof setTimeout> | undefined
      const fail = (msg: string) => {
        if (manual) { this.state = 'error'; this.error = msg }
        else { this.state = 'idle'; this.error = ''; console.warn('[app-update] auto check failed:', msg) }
      }
      try {
        const p = await Promise.race([
          platform.updater.check(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('CHECK_TIMEOUT')), CHECK_TIMEOUT_MS) }),
        ])
        if (gen !== this.checkGen) return
        if (p?.error) fail(p.error)
        else this.apply(p, true)
      } catch (e: any) {
        if (gen !== this.checkGen) return
        fail(e?.message === 'CHECK_TIMEOUT' ? CHECK_TIMEOUT_MSG : (e?.message || '检查更新失败'))
      } finally {
        clearTimeout(timer)
        if (this.activeCheckGen === gen) this.activeCheckGen = null
        if (gen === this.checkGen) this.checking = false
      }
    },
    async download() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.state !== 'available') return
      this.downloadActive = true
      this.failureStage = null
      this.error = ''
      this.armStall()
      try {
        const p: any = await platform.updater.download()
        if (p && p.ok === false) {
          this.downloadActive = false
          this.clearStall()
          this.error = p.error || '下载失败'
          return
        }
        this.apply(p, true)
      } catch {}
    },
    async cancel() {
      if (!getDesktopPlatform().capabilities.updater) return
      this.clearStall()
      this.downloadActive = false
      try { this.apply(await getDesktopPlatform().updater.cancel(), true) } catch {}
      this.failureStage = null
      this.error = ''
    },
    async install() {
      const platform = getDesktopPlatform()
      if (!platform.capabilities.updater || this.state !== 'downloaded') return
      this.installing = true
      this.error = ''
      this.failureStage = null
      try { await platform.updater.install() }
      catch (e: any) {
        this.installing = false
        this.state = 'downloaded'
        this.failureStage = 'install'
        this.error = e?.message || '安装失败'
      }
    },
    armStall() {
      this.clearStall()
      this.stallTimer = setTimeout(() => this.onStall(), DOWNLOAD_STALL_TIMEOUT_MS)
    },
    clearStall() {
      if (this.stallTimer) { clearTimeout(this.stallTimer); this.stallTimer = null }
    },
    onStall() {
      if (!this.downloadActive) return
      this.downloadActive = false
      this.clearStall()
      void getDesktopPlatform().updater.cancel().catch(() => {})
      this.state = 'available'
      this.failureStage = 'download'
      this.error = STALL_MSG
    },
  },
})
```

- [ ] **Step 5: 跑 store 测试确认通过**

Run: `pnpm --filter @zplayer/desktop-ui test app-update`
Expected: PASS 18/18。

- [ ] **Step 6: 迁移 App.vue**

`packages/desktop-ui/src/App.vue`：
- import 替换：`import { useAppUpdater } from './composables/useAppUpdater'` → `import { useAppUpdateStore } from './stores/app-update'`
- `:108` `const startupUpdater = useAppUpdater()` → `const appUpdateStore = useAppUpdateStore()`
- 在既有 onMounted 钩子开头加 `appUpdateStore.bind()`；既有 onUnmounted（若无则新增）加 `appUpdateStore.unbind()`
- `:204-208` 自动检查块替换：

```ts
  // 启动自动检查只提醒，不自动下载；延后启动，避免抢占首屏网络与磁盘 IO。
  if (settingStore.autoCheckUpdates) {
    window.setTimeout(() => {
      if (settingStore.autoCheckUpdates) void appUpdateStore.check({ manual: false })
    }, 3000)
  }
```

- [ ] **Step 7: 迁移 TopBarUpdate.vue（script 整段替换）**

```ts
<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { NIcon } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import { useAppUpdateStore } from '../stores/app-update'

// 顶栏更新按钮：发现新版本时出现，点击直达设置关于页；下载中显示进度百分比
const router = useRouter()
const updater = useAppUpdateStore()
const { state, latestVersion, progress } = storeToRefs(updater)

const pending = computed(() => updater.pending)

const title = computed(() => {
  if (state.value === 'downloading') return `新版本 v${latestVersion.value} 下载中 ${Math.round(progress.value)}%`
  if (state.value === 'downloaded') return '新版本已下载完成，重启即可安装'
  return `发现新版本 v${latestVersion.value}，点击查看`
})

const label = computed(() =>
  state.value === 'downloading' ? `${Math.round(progress.value)}%` : '更新',
)

function goAbout() {
  router.push('/settings?section=about')
}
</script>
```

template 中 `updater.state` → `state`（`v-if="updater.state === 'available'"` 的红点行改 `v-if="state === 'available'"`），其余不动。

- [ ] **Step 8: 迁移 Sidebar.vue:19-22**

```ts
import { useAppUpdateStore } from '../stores/app-update'
// 更新红点：有新版本（可下载/下载中/已下载待装）时亮起，点击直达设置关于页
const updater = useAppUpdateStore()
const updatePending = computed(() => updater.pending)
```

（替换原 `useAppUpdater` import 与内联数组；template 不动。）

- [ ] **Step 9: 迁移 AboutSettings.vue**

script 替换：

```ts
<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NProgress, NSwitch } from 'naive-ui'
import { storeToRefs } from 'pinia'
import { useSettingStore } from '@zplayer/shared/video'
import { useAppUpdateStore } from '../../stores/app-update'
import { formatBytes } from '../../utils/format-bytes'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'AboutSettings' })

const settingStore = useSettingStore()
const updater = useAppUpdateStore()
const { state, currentVersion, latestVersion, releaseNotes, progress, downloadedBytes, totalBytes, error, failureStage, checking } = storeToRefs(updater)
const updaterAvailable = computed(() => getDesktopPlatform().capabilities.updater)
const bytesLabel = computed(() =>
  totalBytes.value && totalBytes.value > 0
    ? `${formatBytes(downloadedBytes.value)} / ${formatBytes(totalBytes.value)}`
    : '正在下载…',
)
</script>
```

template 改动（逐处）：
- 版本行：`v{{ updater.currentVersion || '1.1.1' }}` → `v{{ currentVersion || '未知版本' }}`
- 最新行：`v-if="updater.latestVersion"` → `v-if="latestVersion"`，插值同步去 `updater.` 前缀
- 检查按钮：`:loading="updater.checking"` → `:loading="checking"`；`:disabled="updater.state === 'downloading' || updater.state === 'downloaded' || !updaterAvailable"` → `:disabled="state === 'downloading' || state === 'downloaded' || !updaterAvailable"`；`@click="updater.check()"` 不变
- downloading 分支：`v-if="updater.state === 'downloading'"` → `v-if="state === 'downloading'"`；内部替换为：

```html
<div v-if="state === 'downloading'" class="update-progress">
  <div class="update-bytes">{{ bytesLabel }}</div>
  <div class="progress-wrap" :class="{ indeterminate: !totalBytes }">
    <n-progress type="line" :percentage="Math.round(progress)" :show-indicator="true" />
  </div>
  <div class="update-actions">
    <n-button size="tiny" secondary @click="updater.cancel()">取消下载</n-button>
  </div>
</div>
```

- downloaded 分支：

```html
<div v-else-if="state === 'downloaded'" class="update-downloaded-wrap">
  <div class="update-downloaded">
    <div class="update-downloaded-text">新版本已下载完成</div>
    <n-button size="small" type="primary" @click="updater.install()">{{ failureStage === 'install' ? '重试安装' : '立即重启安装' }}</n-button>
  </div>
  <div v-if="failureStage === 'install'" class="update-hint update-hint--error">{{ error }}</div>
</div>
```

**注意**：安装错误提示必须包在 downloaded 分支内部——独立 `v-if` 插在 downloaded 与 available 之间会切断 `v-else-if` 链，模板编译直接报错。

- available 分支：

```html
<div v-else-if="state === 'available'" class="update-notes">
  <div class="update-notes-title">发现新版本 v{{ latestVersion }}</div>
  <pre class="update-notes-text">{{ releaseNotes || '暂无更新说明' }}</pre>
  <div v-if="failureStage === 'download'" class="update-hint update-hint--error">{{ error }}</div>
  <div class="update-actions">
    <n-button size="small" type="primary" @click="updater.download()">{{ failureStage === 'download' ? '重试下载' : '下载更新' }}</n-button>
  </div>
</div>
```

- not-available / error / idle 分支：`updater.state` → `state`、`updater.error` → `error`，文案不动。
- style 追加：

```css
.update-bytes { font-size: 12px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.update-downloaded-wrap { display: flex; flex-direction: column; gap: 8px; }
.progress-wrap.indeterminate { position: relative; overflow: hidden; }
.progress-wrap.indeterminate::after {
  content: ''; position: absolute; inset: 0; width: 34%;
  background: color-mix(in oklab, var(--accent) 35%, transparent);
  animation: update-download 1.2s ease-in-out infinite;
}
@keyframes update-download { from { transform: translateX(-110%); } to { transform: translateX(310%); } }
```

- [ ] **Step 10: 写 AboutSettings 组件测试（5 例）**

```ts
// packages/desktop-ui/src/components/settings/AboutSettings.test.ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import { useAppUpdateStore } from '../../stores/app-update'
import AboutSettings from './AboutSettings.vue'

let fake: ReturnType<typeof createFakePlatform>
beforeEach(() => {
  fake = createFakePlatform()
  setDesktopPlatform(fake.platform)
  setActivePinia(createPinia())
})
afterEach(() => resetDesktopPlatformForTest())

function mountWith(patch: Record<string, unknown>) {
  const store = useAppUpdateStore()
  store.$patch(patch)
  return mount(AboutSettings)
}

describe('AboutSettings 更新 UI', () => {
  it('下载失败显示重试下载 + 错误文本', () => {
    const w = mountWith({ state: 'available', latestVersion: '2.0.0', failureStage: 'download', error: 'net down' })
    expect(w.text()).toContain('重试下载')
    expect(w.text()).toContain('net down')
  })
  it('安装失败显示重试安装', () => {
    const w = mountWith({ state: 'downloaded', failureStage: 'install', error: 'install fail' })
    expect(w.text()).toContain('重试安装')
  })
  it('下载中显示字节文本', () => {
    const w = mountWith({ state: 'downloading', downloadedBytes: 12.3 * 1024 ** 2, totalBytes: 45.6 * 1024 ** 2, progress: 27 })
    expect(w.text()).toContain('12.3 MB / 45.6 MB')
  })
  it('total 未知显示正在下载 + indeterminate', () => {
    const w = mountWith({ state: 'downloading', totalBytes: null })
    expect(w.text()).toContain('正在下载…')
    expect(w.find('.progress-wrap.indeterminate').exists()).toBe(true)
  })
  it('版本空态不显示假版本', () => {
    const w = mountWith({ currentVersion: '' })
    expect(w.text()).toContain('未知版本')
    expect(w.text()).not.toContain('1.1.1')
  })
})
```

- [ ] **Step 11: 删除 composable 与旧测试**

```bash
git rm packages/desktop-ui/src/composables/useAppUpdater.ts packages/desktop-ui/src/composables/useAppUpdater.test.ts
```

确认全仓无残留引用：`grep -rn "useAppUpdater" packages apps --include="*.ts" --include="*.vue" | grep -v node_modules | grep -v dist`
Expected: 零命中（platform/types.ts 注释里的历史提及可顺手更新为 store）。

- [ ] **Step 12: 全量验证**

Run: `pnpm --filter @zplayer/desktop-ui test && pnpm --filter zplayer-desktop-tauri test && pnpm verify:desktop-platform`
Expected: 全绿（store 18 + 组件 5 + 既有迁移用例；Tauri 零改动跑绿）。

- [ ] **Step 13: 原子提交（store + 消费方 + 测试 + 删除，一个 commit）**

```bash
git add packages/desktop-ui/src/stores/app-update.ts packages/desktop-ui/src/stores/app-update.test.ts \
  packages/desktop-ui/src/utils/format-bytes.ts \
  packages/desktop-ui/src/components/settings/AboutSettings.vue packages/desktop-ui/src/components/settings/AboutSettings.test.ts \
  packages/desktop-ui/src/App.vue packages/desktop-ui/src/components/TopBarUpdate.vue packages/desktop-ui/src/components/Sidebar.vue
git commit -m "feat(desktop-ui): 更新状态机归共享 Pinia store——失败回滚重试/manual 分流/超时/watchdog/字节进度，四消费方迁移" -- \
  packages/desktop-ui/src/stores/app-update.ts packages/desktop-ui/src/stores/app-update.test.ts \
  packages/desktop-ui/src/utils/format-bytes.ts \
  packages/desktop-ui/src/components/settings/AboutSettings.vue packages/desktop-ui/src/components/settings/AboutSettings.test.ts \
  packages/desktop-ui/src/App.vue packages/desktop-ui/src/components/TopBarUpdate.vue packages/desktop-ui/src/components/Sidebar.vue \
  packages/desktop-ui/src/composables/useAppUpdater.ts packages/desktop-ui/src/composables/useAppUpdater.test.ts
```

（`git rm` 已暂存的删除随本次 commit 一并落地；commit 用 `-- <path>` 限定，不裹挟其他改动。）

---

### Task 4: publish 切 generic feed（SPEC §4.6 / T7）

**Files:**
- Modify: `apps/desktop/package.json:126-130`

**前置**：Task 5 基建完成、真实域名确定。域名未定前本 Task 阻塞（占位符不能进发布构建）。

- [ ] **Step 1: publish 段替换**

```json
    "publish": {
      "provider": "generic",
      "url": "https://updates.<你的真实域名>/electron/"
    }
```

- [ ] **Step 2: 验证生成的 app-update.yml（AC18）**

Run: `pnpm build:win`（或 `pnpm build:mac`，按本机平台）
Expected: `apps/desktop/release/app-update.yml`（或 mac 对应产物）内 `provider: generic`、`url: https://updates.<域名>/electron/`。

- [ ] **Step 3: Commit**

```bash
git add apps/desktop/package.json
git commit -m "feat(desktop): 更新 feed 切换 generic provider 指向 R2 自定义域名"
```

---

### Task 5: R2 基建 checklist（SPEC §4.6 / T8，用户手动，可与 Task 2/3 并行）

- [ ] 域名接入 Cloudflare（**workers.dev 被墙不可用**）
- [ ] 创建 R2 bucket `zplayer-updates`
- [ ] R2 → Settings → Custom Domains 绑定 `updates.<域名>`
- [ ] CF Cache Rules：URI path ends with `.yml` → `no-cache`；其余 → `public, max-age=31536000, immutable`
- [ ] CI 仓库 secrets：`CLOUDFLARE_API_TOKEN`（R2 edit）+ `CLOUDFLARE_ACCOUNT_ID`
- [ ] 验证：`curl -I https://updates.<域名>/electron/latest.yml`（此时 404 正常，Task 6 首发后复验 200 + no-cache）

---

### Task 6: CI 镜像步骤（SPEC §4.6 / T9）

**Files:**
- Modify: `.github/workflows/release.yml`（win upload 步 :323-336 之后、mac upload 步 :308-321 之后）

**硬约束**：`gh release upload` / draft / publish 既有步骤**一字不动**（老客户端迁移链，AC20）。

- [ ] **Step 1: Windows upload 步之后插入**

```yaml
      - name: Mirror Windows assets to R2
        if: matrix.target == 'win' && startsWith(github.ref, 'refs/tags/v')
        shell: bash
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          set -euo pipefail
          npx wrangler@4 r2 object put zplayer-updates/electron/latest.yml --file=apps/desktop/release/latest.yml
          for f in apps/desktop/release/*.exe apps/desktop/release/*.exe.blockmap; do
            npx wrangler@4 r2 object put "zplayer-updates/electron/$(basename "$f")" --file="$f"
          done
```

- [ ] **Step 2: macOS upload 步之后插入**

```yaml
      - name: Mirror macOS assets to R2
        if: matrix.target == 'mac' && startsWith(github.ref, 'refs/tags/v')
        shell: bash
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          set -euo pipefail
          npx wrangler@4 r2 object put zplayer-updates/electron/latest-mac.yml --file=apps/desktop/release/latest-mac.yml
          for f in apps/desktop/release/*.dmg apps/desktop/release/*.dmg.blockmap; do
            npx wrangler@4 r2 object put "zplayer-updates/electron/$(basename "$f")" --file="$f"
          done
```

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/release.yml
git commit -m "ci(release): 发布资产镜像到 R2 更新通道（保留 GitHub Release 老客户端迁移链）"
```

---

### Task 7: 全量门禁 + 真机 QA（SPEC §6 / T10）

- [ ] **Step 1: 全量测试 + 门禁**

Run: `pnpm test`
Expected: turbo 全包绿 + `verify:desktop-platform` 绿。

- [ ] **Step 2: 发一个测试 tag 验证 CI 镜像（AC19）**

推 `vX.Y.Z-beta.1` 测试 tag → CI 完成后：
Run: `curl -I https://updates.<域名>/electron/latest.yml`
Expected: 200 + `cache-control: no-cache`；下载资产 sha512 与 GitHub Release 同版本资产一致（`shasum -a 512` 对比）。

- [ ] **Step 3: 真机 QA 8 项（SPEC §6 checklist 逐项勾选）**

1. Win：检查 → 下载 → 取消 → 重试 → 安装成功（R2 feed）
2. Win：制造完全停滞 → 30s watchdog → 重试
3. Win：UAC 取消 → 记录已知限制行为
4. Mac：检查 → 下载（R2）→ 人工 dmg 安装正常（自动安装不可用是既有状态）
5. dev：ZPLAYER_UPDATE_FEED 指向本地目录 → 检查/下载/守卫文案
6. Tauri 壳：启动无异常、关于页「未知版本」、更新按钮 disabled
7. 老客户端（旧 GitHub-feed 包）：检查能看到新版
8. `curl -I` 缓存头复验

- [ ] **Step 4: 收尾 type-check（项目约定：实现期间跳过，收尾才跑）**

Run: `pnpm type-check`
Expected: 本次改动文件零新增错误（既有噪音对照 memory 记录甄别）。

---

## Self-Review 记录

- **Spec 覆盖**：AC1-21 → Task 2（AC8 转发/13 原始态/16/17）、Task 3（AC1-14/21）、Task 4（AC18）、Task 6（AC19/20）、Task 7（AC15/16/19/20 复验）；SPEC §4.7 Tauri 预留本轮零代码（Task 3 Step 12 跑绿验证）。无缺口。
- **类型一致性**：`apply(p, explicit)` / `failureStage` / `downloadActive` / `activeCheckGen` / `formatBytes` 命名在 store、测试、消费方间已核对一致；UpdatePayload 字段与 Task 1 定义一致。
- **占位符扫描**：唯一占位是 Task 4 域名（基建产出，Task 5 前置阻塞已声明），非计划缺陷。
- **第二轮真审（对照仓库/安装源码验证，2026-11-23）**：修复 3 个实 bug——① store 测试 `flushPromises` 在 `vi.useFakeTimers` 下挂死（VTU 2.5.1 `scheduler=setImmediate`，被 sinon 假化）→ 改 `advanceTimersByTimeAsync(0)`；② 主进程测试 `lastStatus` 模块级残留（checking 挂起态触发下一用例守卫早退）→ beforeEach 用 not-available 事件 settles 基线 + 清 ZPLAYER_UPDATE_FEED；③ AboutSettings 安装错误提示独立 `v-if` 切断 `v-else-if` 链（编译错误）→ 包进 downloaded 分支。另同步 SPEC §3.2：explicit apply 收到 downloading 事实时重臂 `downloadActive`（refresh 重绑恢复 watchdog 管辖）。
