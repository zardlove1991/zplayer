// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'
import { useSettingStore } from '@zplayer/shared/video'
import AggregatePluginSettings from './AggregatePluginSettings.vue'
import { resetAggregatePluginForTest, useAggregatePlugin } from '@/composables/useAggregatePlugin'

vi.mock('@/utils/aggregate-plugin', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/utils/aggregate-plugin')>()
  return { ...mod, loadAggregatePlugin: vi.fn() }
})

import { loadAggregatePlugin } from '@/utils/aggregate-plugin'
const mockLoad = vi.mocked(loadAggregatePlugin)

const Harness = defineComponent({
  setup: () => () => h(NMessageProvider, null, { default: () => h(AggregatePluginSettings) }),
})

beforeEach(() => {
  setActivePinia(createPinia())
  resetAggregatePluginForTest()
  mockLoad.mockReset()
})

it('挂载即上报聚合快照（immediate），表单编辑实时跟进', async () => {
  const w = mount(Harness)
  await flushPromises()
  const first = w.findComponent(AggregatePluginSettings).emitted('aggregateChange')
  expect(first?.[0]).toEqual([{ enabled: false, filename: 'zplayer-aggregate.js' }])
  w.unmount()
})

it('表单编辑实时跟进快照（经输入框，不直接在测试体调 composable）', async () => {
  const w = mount(Harness)
  await flushPromises()
  const comp = w.findComponent(AggregatePluginSettings)
  // useAggregatePlugin 内含 useMessage，只能在组件 setup 里调——测试经 UI 驱动
  await w.get('input[placeholder="zplayer-aggregate.js"]').setValue('my-plugin.js')
  await flushPromises()
  const emitted = comp.emitted('aggregateChange')!
  expect(emitted[emitted.length - 1]).toEqual([{ enabled: false, filename: 'my-plugin.js' }])
  w.unmount()
})

it('单例跨组件共享：另一组件（模拟 SyncSettings）loadIfEnabled 触发拉取', async () => {
  const store = useSettingStore()
  store.updateAggregatePlugin({ enabled: true })
  store.webdavConfig = { url: 'https://dav.example.com', username: 'u', password: 'p', syncPassword: '', remotePath: '/zplayer-sync' }
  resetAggregatePluginForTest()
  mockLoad.mockResolvedValue({
    added: { novel: 1, comic: 0, video: 2, live: 0, music: 0 },
    total: { novel: 1, comic: 0, video: 2, live: 0, music: 0 },
    skipped: { novel: 0, comic: 0, video: 0, live: 0, music: 0 },
  } as any)
  const w = mount(Harness)
  await flushPromises()
  // 探针组件在 setup 里取 composable（useMessage 需组件上下文 + provider），
  // 模拟 SyncSettings 侧跨组件调用同一单例
  let probeApi: ReturnType<typeof useAggregatePlugin> | null = null
  const Probe = defineComponent({
    setup() {
      probeApi = useAggregatePlugin()
      return () => h('div', { class: 'probe' })
    },
  })
  const ProbeHarness = defineComponent({
    setup: () => () => h(NMessageProvider, null, { default: () => h(Probe) }),
  })
  const ph = mount(ProbeHarness)
  await flushPromises()
  await probeApi!.loadIfEnabled()
  expect(mockLoad).toHaveBeenCalledTimes(1)
  ph.unmount()
  w.unmount()
})

