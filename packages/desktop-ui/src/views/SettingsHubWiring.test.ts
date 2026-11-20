// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'

const mocks = vi.hoisted(() => ({ query: { section: 'tvbox' } as Record<string, string> }))
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRoute: () => ({ query: mocks.query }), useRouter: () => ({ push: vi.fn() }) }
})

import Settings from './Settings.vue'
import SettingsHub from '@/components/settings/SettingsHub.vue'
import { NMessageProvider } from 'naive-ui'
import { defineComponent, h } from 'vue'

// hub tab（TvboxSettings 等用 useMessage）需 NMessageProvider 祖先；App.vue 全局有，
// 测试里手动垫。
const Harness = defineComponent({
  setup: () => () => h(NMessageProvider, null, { default: () => h(Settings) }),
})

beforeEach(() => {
  setActivePinia(createPinia())
  setDesktopPlatform(createFakePlatform().platform)
  mocks.query = { section: 'tvbox' }
})
afterEach(() => resetDesktopPlatformForTest())

it('深链 ?section=tvbox 落 content-sources hub 的 tvbox tab', async () => {
  const w = mount(Harness)
  await flushPromises()
  const hub = w.findComponent(SettingsHub)
  expect(hub.exists()).toBe(true)
  expect(hub.props('hubId')).toBe('content-sources')
  expect(hub.props('initialTab')).toBe('tvbox')
  w.unmount()
})

it('旧 ?section=sources 深链同样落 hub', async () => {
  mocks.query = { section: 'sources' }
  const w = mount(Harness)
  await flushPromises()
  expect(w.findComponent(SettingsHub).props('initialTab')).toBe('sources')
  w.unmount()
})
