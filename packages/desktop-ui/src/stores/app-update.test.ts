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
    const caps = fake.platform.capabilities as { updater: boolean }
    caps.updater = false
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
    fake.platform.updater.check = vi.fn(() => new Promise<never>(() => {}))
    const p = store.check()
    await vi.advanceTimersByTimeAsync(15_000)
    await p
    expect(store.state).toBe('error')
    expect(store.error).toContain('超时')
  })

  it('auto check 超时静默（AC5）', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise<never>(() => {}))
    const p = store.check({ manual: false })
    await vi.advanceTimersByTimeAsync(15_000)
    await p
    expect(store.state).toBe('idle')
    expect(store.error).toBe('')
  })

  it('超时后迟到 available 事件被丢弃（AC6）', async () => {
    fake.platform.updater.check = vi.fn(() => new Promise<never>(() => {}))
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
    fake.platform.updater.check = vi.fn(() => new Promise<never>(() => {}))
    void store.check()
    await store.check()
    expect(fake.platform.updater.check).toHaveBeenCalledTimes(1)
  })
})