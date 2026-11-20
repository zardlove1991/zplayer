// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../../test/fake-platform'
import SettingsHub from './SettingsHub.vue'
import { SETTINGS_HUBS } from '@/views/settings-sections'

// 测试 hub：两个假 tab（惰性组件 + 事件上报），不依赖真实 section。
// 挂载计数用非响应式模块变量（setup 每次挂载跑一次；KeepAlive 复用时不重跑）——
// 响应式计数在 render 里自增会触发无限重渲染。
let tabAMounts = 0
const TabA = defineComponent({
  name: 'TabA',
  emits: ['navigate'],
  setup(_, { emit }) {
    tabAMounts++
    const count = tabAMounts
    return () => h('div', { class: 'tab-a' }, [
      h('span', `A 挂载 ${count}`),
      h('button', { class: 'a-nav', onClick: () => emit('navigate', 'sources') }, 'nav'),
    ])
  },
})
const TabB = defineComponent({ name: 'TabB', setup: () => () => h('div', { class: 'tab-b' }, 'B') })
// defineAsyncComponent 只认 __esModule / Module 命名空间形态——真实 import() 返回 Module
// 命名空间没问题，手写假 loader 必须带 __esModule 标记，否则整个对象被当成组件定义。
const LazyA = () => Promise.resolve({ __esModule: true, default: TabA })
const LazyB = () => Promise.resolve({ __esModule: true, default: TabB })

beforeEach(() => {
  setActivePinia(createPinia())
  setDesktopPlatform(createFakePlatform().platform)
  tabAMounts = 0
  SETTINGS_HUBS['content-sources'] = [
    { id: 'tab-a', label: '甲', icon: { template: '<i/>' } as any, component: LazyA },
    { id: 'tab-b', label: '乙', icon: { template: '<i/>' } as any, component: LazyB },
  ]
})
afterEach(() => { resetDesktopPlatformForTest(); vi.restoreAllMocks() })

it('渲染可见 tab，默认首个，点击切换且 KeepAlive 保活', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources' } })
  await flushPromises()
  expect(w.findAll('.hub-tab')).toHaveLength(2)
  expect(w.find('.tab-a').exists()).toBe(true)
  await w.findAll('.hub-tab')[1].trigger('click')
  await flushPromises()
  expect(w.find('.tab-b').exists()).toBe(true)
  await w.findAll('.hub-tab')[0].trigger('click')
  await flushPromises()
  // 保活：TabA 重新显示时 setup 不重跑（挂载计数仍为 1）
  expect(w.find('.tab-a').text()).toContain('A 挂载 1')
  expect(tabAMounts).toBe(1)
  w.unmount()
})

it('initialTab 深链直达 + 后续变更切 tab', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources', initialTab: 'tab-b' } })
  await flushPromises()
  expect(w.find('.tab-b').exists()).toBe(true)
  await w.setProps({ initialTab: 'tab-a' })
  await flushPromises()
  expect(w.find('.tab-a').exists()).toBe(true)
  w.unmount()
})

it('tab 事件向上转发（navigate）', async () => {
  const w = mount(SettingsHub, { props: { hubId: 'content-sources' } })
  await flushPromises()
  await w.get('.a-nav').trigger('click')
  expect(w.emitted('navigate')).toEqual([['sources']])
  w.unmount()
})

it('tabProps 按 tab 注入 props', async () => {
  const TabC = defineComponent({ name: 'TabC', props: ['msg'], setup: p => () => h('div', { class: 'tab-c' }, p.msg) })
  SETTINGS_HUBS['content-sources'] = [
    { id: 'tab-c', label: '丙', icon: { template: '<i/>' } as any, component: () => Promise.resolve({ __esModule: true, default: TabC }) },
  ]
  const w = mount(SettingsHub, { props: { hubId: 'content-sources', tabProps: { 'tab-c': { msg: '注入成功' } } } })
  await flushPromises()
  expect(w.find('.tab-c').text()).toBe('注入成功')
  w.unmount()
})
