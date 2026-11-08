// @vitest-environment happy-dom
// 顶栏续播：expanded 展示（首页）不改动既有历史去重与恢复链路。
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { useHistoryStore, useSiteStore } from '@zplayer/shared/video'
import TopBarHistory from './TopBarHistory.vue'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  useRouter: () => ({ push: mocks.push }),
}))

function mountHistory(expanded = true) {
  return mount(TopBarHistory, {
    props: { expanded },
    global: {
      stubs: {
        // naive-ui 的组件名是 Popover/Icon；stub 键须匹配组件名而非导入别名。
        Popover: { template: '<div><slot name="trigger" /><slot /></div>' },
        Icon: true,
      },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.push.mockReset()
})

it('expanded 显示文字和真实去重数量', () => {
  const store = useHistoryStore()
  store.history = [
    { id: 'a', siteId: 's1', playFlag: 'f', name: '甲', updatedAt: 2 },
    { id: 'a', siteId: 's1', playFlag: 'f2', name: '甲', updatedAt: 1 },
  ] as any
  const wrapper = mountHistory()
  const button = wrapper.get('button[aria-label^="继续观看"]')
  expect(button.text()).toContain('继续观看')
  expect(button.text()).toContain('1')
  wrapper.unmount()
})

it('非 expanded 只显示图标，不渲染文字与数量', () => {
  const store = useHistoryStore()
  store.history = [{ id: 'a', siteId: 's1', playFlag: 'f', name: '甲', updatedAt: 2 }] as any
  const wrapper = mountHistory(false)
  const button = wrapper.get('button[aria-label="继续观看"]')
  expect(button.text()).not.toContain('继续观看')
  expect(wrapper.find('.tb-history-count').exists()).toBe(false)
  wrapper.unmount()
})

it('无历史仍显示空态入口', () => {
  const wrapper = mountHistory()
  expect(wrapper.text()).toContain('暂无观看记录')
  wrapper.unmount()
})

it('无 playUrls 时回退详情页', async () => {
  const store = useHistoryStore()
  store.history = [{ id: 'a', siteId: 's1', playFlag: 'f', name: '甲', updatedAt: 2, playUrls: [] }] as any
  const wrapper = mountHistory()
  await wrapper.get('.hist-item').trigger('click')
  expect(mocks.push).toHaveBeenCalledWith('/detail/a')
  wrapper.unmount()
})

it('有 playUrls 时切源并进入 Player', async () => {
  const store = useHistoryStore()
  store.history = [{
    id: 'a', siteId: 's1', playFlag: 'f', name: '甲', pic: '', updatedAt: 2,
    episodeIndex: 0, playUrls: ['https://media.example/play.m3u8'],
  }] as any
  const siteStore = useSiteStore()
  const switchSite = vi.spyOn(siteStore, 'setCurrentSite').mockImplementation(() => {})
  const wrapper = mountHistory()
  await wrapper.get('.hist-item').trigger('click')
  expect(switchSite).toHaveBeenCalledWith('s1')
  expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({ path: '/player' }))
  wrapper.unmount()
})
