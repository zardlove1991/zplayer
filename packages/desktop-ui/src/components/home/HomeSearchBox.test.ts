// @vitest-environment happy-dom
// 顶栏搜索框：Enter 跨源搜索 + 全局 Ctrl/Cmd+K 回首页聚焦。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))
const route = reactive({ name: 'Home' })
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: mocks.push }), useRoute: () => route }
})
import HomeSearchBox from './HomeSearchBox.vue'

let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => { route.name = 'Home'; mocks.push.mockReset() })
afterEach(() => { wrapper?.unmount(); wrapper = undefined })

it('Enter 提交非空搜索', async () => {
  wrapper = mount(HomeSearchBox)
  await wrapper.get('input').setValue('  炼气十万年  ')
  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  expect(mocks.push).toHaveBeenCalledWith({ path: '/search', query: { q: '炼气十万年' } })
})

it('空白关键词不跳转', async () => {
  wrapper = mount(HomeSearchBox)
  await wrapper.get('input').setValue('   ')
  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  expect(mocks.push).not.toHaveBeenCalled()
})

it('Ctrl+K 在非首页先回首页再聚焦', async () => {
  route.name = 'Settings'
  wrapper = mount(HomeSearchBox)
  const input = wrapper.get('input')
  const focus = vi.spyOn(input.element, 'focus')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
  await flushPromises()
  expect(mocks.push).toHaveBeenCalledWith('/')
  expect(focus).toHaveBeenCalled()
})

it('Cmd+K 在首页直接聚焦且不重复导航', async () => {
  wrapper = mount(HomeSearchBox)
  const input = wrapper.get('input')
  const focus = vi.spyOn(input.element, 'focus')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))
  await flushPromises()
  expect(mocks.push).not.toHaveBeenCalled()
  expect(focus).toHaveBeenCalled()
})
