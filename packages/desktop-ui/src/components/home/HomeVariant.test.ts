// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  adapter: null as object | null,
  getCategories: vi.fn(),
  getVideoList: vi.fn(),
}))

vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useSource: () => ({ currentAdapter: ref(mocks.adapter) }),
    useFilm: () => ({ getCategories: mocks.getCategories, getVideoList: mocks.getVideoList }),
    useHistoryStore: () => ({ history: [] }),
    useDiscoverStore: () => ({ enabled: true, collapsed: false }),
  }
})
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: vi.fn() }) }
})

import Home from '@zplayer/app-core/views/Home.vue'
import { setAppPlatform } from '@zplayer/app-core/platform/context'

let wrapper: ReturnType<typeof mount> | undefined
const HeroStub = { name: 'HeroStub', template: '<div class="hero-stub">豆瓣轮播</div>' }
const DiscoverStub = { name: 'DiscoverRail', template: '<div class="discover-stub">旧发现</div>' }
const InfiniteStub = { name: 'NInfiniteScroll', template: '<div><slot /></div>' }
const VideoStub = { name: 'VideoCard', props: ['film'], template: '<div class="video-stub">{{ film.name }}</div>' }

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.adapter = null
  mocks.getCategories.mockReset().mockResolvedValue([])
  mocks.getVideoList.mockReset().mockResolvedValue({ list: [], page: 1, pageCount: 1 })
  setAppPlatform({ home: undefined, settingsNavigation: true })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  setAppPlatform({ home: undefined })
})

function mountHome() {
  // Home 用的是 naive-ui 的 NInfiniteScroll，其组件名是 InfiniteScroll；
  // stub 键必须匹配组件名，不能用导入别名，否则拿不到假组件实例。
  return mount(Home, { global: { stubs: { DiscoverRail: DiscoverStub, VideoCard: VideoStub, InfiniteScroll: InfiniteStub, Empty: true, Popover: true } } })
}

it('redesign 渲染 Hero 且不渲染发现与旧页头', () => {
  setAppPlatform({ home: { variant: 'redesign', hero: HeroStub } })
  wrapper = mountHome()
  expect(wrapper.find('.hero-stub').exists()).toBe(true)
  expect(wrapper.find('.discover-stub').exists()).toBe(false)
  expect(wrapper.find('.discover-entry').exists()).toBe(false)
})

it('classic 保留旧发现与页头', () => {
  wrapper = mountHome()
  expect(wrapper.find('.discover-stub').exists()).toBe(true)
  expect(wrapper.find('.page-header').exists()).toBe(true)
  expect(wrapper.find('.hero-stub').exists()).toBe(false)
})

it('redesign 无源渲染重设计空态，CTA 与备选卡经 zplayer-nav 派发', async () => {
  setAppPlatform({ home: { variant: 'redesign', hero: HeroStub }, settingsNavigation: true })
  wrapper = mountHome()
  expect(wrapper.find('.home-empty').exists()).toBe(true)
  expect(wrapper.text()).toContain('添加第一个内容源，开始观影')

  const navEvents: string[] = []
  const onNav = (e: Event) => navEvents.push((e as CustomEvent).detail)
  window.addEventListener('zplayer-nav', onNav)
  await wrapper.get('.empty-primary').trigger('click')
  await wrapper.findAll('.alt-card')[0].trigger('click')
  window.removeEventListener('zplayer-nav', onNav)
  expect(navEvents).toEqual(['/sources', '/settings?section=tvbox'])
})

it('classic 无源保留 n-empty 引导（不渲染重设计空态）', () => {
  wrapper = mountHome()
  expect(wrapper.find('.home-empty').exists()).toBe(false)
  expect(wrapper.html()).toContain('empty-stub')
})

it('redesign 保留下方 CMS 分类、网格与无限滚动', async () => {
  setAppPlatform({ home: { variant: 'redesign', hero: HeroStub } })
  mocks.adapter = {}
  mocks.getCategories.mockResolvedValue([{ id: 'c1', name: '电影' }])
  mocks.getVideoList.mockImplementation((_tid: string, page: number) => Promise.resolve({
    list: [{ id: `v${page}`, name: `CMS影片${page}` }],
    page,
    pageCount: 3,
  }))
  // happy-dom 无布局：固定为「内容已铺满」，避免 onMounted 的补页逻辑抢先加载第二页。
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800)
  wrapper = mountHome()
  await flushPromises()
  expect(wrapper.text()).toContain('电影')
  expect(wrapper.text()).toContain('CMS影片1')
  await wrapper.findComponent(InfiniteStub).vm.$emit('load')
  await flushPromises()
  expect(mocks.getVideoList).toHaveBeenLastCalledWith('', 2)
  expect(wrapper.text()).toContain('CMS影片2')
})
