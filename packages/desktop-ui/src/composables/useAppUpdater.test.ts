// @vitest-environment happy-dom
// useAppUpdater 状态机测试（fake platform updater 桥）。
// bind() 用 onMounted/onUnmounted —— 经 @vue/test-utils 挂 host 组件驱动生命周期。
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'
import { useAppUpdater } from './useAppUpdater'

let fake: ReturnType<typeof createFakePlatform>
let updater: ReturnType<typeof useAppUpdater>
let wrapper: ReturnType<typeof mount> | undefined

const Host = defineComponent({
  setup() {
    updater = useAppUpdater()
    return () => null
  },
})

beforeEach(() => {
  fake = createFakePlatform()
  setDesktopPlatform(fake.platform)
})
afterEach(() => {
  if (wrapper) wrapper.unmount()
  wrapper = undefined
  resetDesktopPlatformForTest()
})

describe('useAppUpdater', () => {
  it('mount 触发 bind：onEvent 已注册 + status() 拉初始状态', async () => {
    fake.platform.updater.status = vi.fn(async () => ({ state: 'idle', currentVersion: '1.0.0' }))
    wrapper = mount(Host)
    await flushPromises()
    expect(fake.platform.updater.status).toHaveBeenCalledTimes(1)
    expect(updater.state).toBe('idle')
    expect(updater.currentVersion).toBe('1.0.0')
  })

  it('主进程事件推送驱动状态机', async () => {
    wrapper = mount(Host)
    await flushPromises()
    fake.emitUpdaterEvent({ state: 'available', latestVersion: '2.0.0' })
    expect(updater.state).toBe('available')
    expect(updater.latestVersion).toBe('2.0.0')
    fake.emitUpdaterEvent({ state: 'downloading', progress: 42 })
    expect(updater.progress).toBe(42)
    fake.emitUpdaterEvent({ state: 'downloaded' })
    expect(updater.state).toBe('downloaded')
  })

  it('check() 成功路径：checking 灯亮灭 + apply', async () => {
    wrapper = mount(Host)
    await flushPromises()
    fake.platform.updater.check = vi.fn(async () => ({ state: 'available', latestVersion: '2.0.0' }))
    await updater.check()
    expect(updater.checking).toBe(false)
    expect(updater.state).toBe('available')
    expect(updater.latestVersion).toBe('2.0.0')
    expect(updater.error).toBe('')
  })

  it('check() 失败路径：state=error + error 消息', async () => {
    wrapper = mount(Host)
    await flushPromises()
    fake.platform.updater.check = vi.fn(async () => { throw new Error('网络不可达') })
    await updater.check()
    expect(updater.state).toBe('error')
    expect(updater.error).toBe('网络不可达')
  })

  it('download()：apply 平台返回 payload', async () => {
    wrapper = mount(Host)
    await flushPromises()
    fake.platform.updater.download = vi.fn(async () => ({ state: 'downloading', progress: 10 }))
    await updater.download()
    expect(updater.progress).toBe(10)
  })

  it('capabilities.updater=false：整段 no-op（Tauri 形态）', async () => {
    fake = createFakePlatform({
      capabilities: {
        settingsNavigation: true,
        videoCache: true,
        localNovel: true,
        updater: false,
        globalShortcuts: false,
        legacyServices: false,
        multiWindow: false,
      },
    })
    setDesktopPlatform(fake.platform)
    wrapper = mount(Host)
    await flushPromises()
    expect(fake.platform.updater.status).not.toHaveBeenCalled()
    await updater.check()
    expect(updater.checking).toBe(false)
    expect(updater.state).toBe('idle')
  })

  it('unmount 解绑：事件不再生效', async () => {
    wrapper = mount(Host)
    await flushPromises()
    wrapper.unmount()
    wrapper = undefined
    fake.emitUpdaterEvent({ state: 'available', latestVersion: '9.9.9' })
    await flushPromises()
    expect(updater.state).toBe('idle')
  })
})
