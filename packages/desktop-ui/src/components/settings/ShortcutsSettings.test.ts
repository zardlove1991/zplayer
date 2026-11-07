// @vitest-environment happy-dom
// ShortcutsSettings 组件集成测试：真组件 + fake platform shortcuts 桥。
// 组件挂载即 load()，状态 tag 映射 registered/failed/disabled → 可用/被占用或无效/未启用。
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { NMessageProvider } from 'naive-ui'
import { mount, flushPromises } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform, type FakePlatform } from '../../../test/fake-platform'
import ShortcutsSettings from './ShortcutsSettings.vue'
import { DEFAULT_GLOBAL_SHORTCUTS } from '@/stores/global-shortcuts'

let fake: FakePlatform
let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined

function mountPanel() {
  wrapper = mount(NMessageProvider, {
    slots: { default: ShortcutsSettings },
    global: { plugins: [pinia] },
  })
  return wrapper
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  fake = createFakePlatform()
  setDesktopPlatform(fake.platform)
})
afterEach(() => {
  if (wrapper) wrapper.unmount()
  wrapper = undefined
  resetDesktopPlatformForTest()
})

describe('ShortcutsSettings', () => {
  it('挂载即 load：状态 tag 映射 + 输入值来自桥', async () => {
    fake.platform.shortcuts.get = vi.fn(async () => ({
      config: { ...DEFAULT_GLOBAL_SHORTCUTS, playPause: 'CmdOrCtrl+Alt+P' },
      status: { playPause: 'registered', previous: 'failed' },
    }))
    const w = mountPanel()
    await flushPromises()
    const tags = w.findAll('.n-tag').map(t => t.text())
    expect(tags).toContain('可用')
    expect(tags).toContain('被占用或无效')
    const inputs = w.findAll('input').map(i => (i.element as HTMLInputElement).value)
    expect(inputs).toContain('CmdOrCtrl+Alt+P')
  })

  it('保存成功：桥收到新配置 + 成功消息', async () => {
    const setCalls: any[] = []
    fake.platform.shortcuts.set = vi.fn(async (config: any) => {
      setCalls.push(config)
      return { ok: true, config, status: { playPause: 'registered' } }
    })
    const w = mountPanel()
    await flushPromises()
    // 改一个输入值再点保存
    const input = w.findAll('input')[0]!
    await input.setValue('MediaPlayPause')
    const saveBtn = w.findAll('button').find(b => b.text().includes('保存'))!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(setCalls.length).toBe(1)
    expect(setCalls[0]!.playPause).toBe('MediaPlayPause')
    // naive-ui message teleport 到 body，wrapper.text() 覆盖不到
    expect(document.body.textContent).toContain('全局快捷键已保存')
  })

  it('保存失败：回滚为桥返回的原配置 + 错误消息', async () => {
    const previous = { ...DEFAULT_GLOBAL_SHORTCUTS, playPause: 'CmdOrCtrl+Alt+P' }
    fake.platform.shortcuts.set = vi.fn(async () => ({
      ok: false,
      error: '快捷键注册失败：MediaPlayPause',
      config: previous,
      status: { playPause: 'registered' },
    }))
    const w = mountPanel()
    await flushPromises()
    const input = w.findAll('input')[0]!
    await input.setValue('MediaPlayPause')
    const saveBtn = w.findAll('button').find(b => b.text().includes('保存'))!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('快捷键注册失败：MediaPlayPause')
    // 回滚断言：输入框值回到桥返回的 previous
    const values = w.findAll('input').map(i => (i.element as HTMLInputElement).value)
    expect(values).toContain('CmdOrCtrl+Alt+P')
  })
})

