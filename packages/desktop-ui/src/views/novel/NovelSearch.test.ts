// @vitest-environment happy-dom
// 小说搜索页挂载回归：3a7a3ca38 六搜索页上收顶栏时，替换 PageHeader import 行误删了
// NovelSearchResultCard 的 import——script setup 未注册组件运行时解析成未知元素，
// 症状 = 结果计数 chip 正常渲染（不依赖该组件）而结果列表整体不可见（真机实拍 118 本书 0 卡）。
// 挂载真页面、经 useNovelSearchTrigger 总线驱动完整搜索链（顶栏字段 → 页面 doSearch → 卡片渲染），
// 锁死「模板用了组件但没 import」这类回归。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  aggregatedSearch: vi.fn(),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push }),
    useRoute: () => route,
  }
})

const route = reactive({ query: {} as Record<string, string | undefined> })

vi.mock('@zplayer/shared/novel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/novel')>()
  return { ...actual, aggregatedSearch: mocks.aggregatedSearch }
})

import NovelSearch from './NovelSearch.vue'
import { useNovelSearchTrigger } from '@/composables/useNovelSearchTrigger'
import type { MergedSearchResult, NovelSearchResult } from '@zplayer/shared/novel'

let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  mocks.push.mockReset()
  mocks.aggregatedSearch.mockReset()
  route.query = {}
  // 总线是模块级单例：keyword/searched 跨用例残留，手动归零
  const bus = useNovelSearchTrigger()
  bus.keyword.value = ''
  bus.searched.value = false
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

function makeResult(index: number): MergedSearchResult {
  const source: NovelSearchResult = {
    site: 'demo',
    bookId: `b${index}`,
    title: '遮天',
    author: '辰东',
    description: '冰冷与黑暗并存的宇宙深处……',
  }
  return {
    key: `遮天::辰东::${index}`,
    title: '遮天',
    author: '辰东',
    description: source.description,
    preferredSite: 'demo',
    primary: source,
    sources: [source],
    sourceCount: 1,
  }
}

it('搜索完成后结果卡片逐条渲染（锁死误删 import 的组件解析回归）', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    mocks.aggregatedSearch.mockResolvedValue({
      results: [makeResult(1), makeResult(2)],
      warnings: {},
    })
    wrapper = mount(NovelSearch, { global: { plugins: [createPinia()] } })

    // 经总线触发搜索（与顶栏字段同一链路）
    const bus = useNovelSearchTrigger()
    bus.keyword.value = '遮天'
    await bus.doSearch()
    await flushPromises()

    expect(mocks.aggregatedSearch).toHaveBeenCalledWith('遮天')
    expect(wrapper.text()).toContain('2 本书')
    const cards = wrapper.findAll('article.result-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.text()).toContain('遮天')
    // 组件解析守卫：任何「模板用了但没 import」都会在这里留下 Vue 告警
    expect(warnSpy.mock.calls.some(args => args.some(a => String(a).includes('Failed to resolve component')))).toBe(false)
  }
  finally {
    vi.restoreAllMocks()
  }
})

it('搜索中显示骨架屏，历史面板在有结果时隐藏', async () => {
  mocks.aggregatedSearch.mockImplementation(() => new Promise(() => {}))
  wrapper = mount(NovelSearch, { global: { plugins: [createPinia()] } })
  const bus = useNovelSearchTrigger()
  bus.keyword.value = '遮天'
  bus.doSearch()
  await flushPromises()

  expect(wrapper.findAll('.skeleton-card')).toHaveLength(5)
  expect(wrapper.find('.history-panel').exists()).toBe(false)
  // 搜索 promise 刻意不 settle：直接卸载页面（loading 卡住的组件实例随卸载丢弃），
  // 不 await pending——await 一个永不 resolve 的 promise 会把测试挂死
  wrapper.unmount()
  wrapper = undefined
})

it('深链 /novel/search?q=遮天：冷启动直接执行搜索', async () => {
  mocks.aggregatedSearch.mockResolvedValue({
    results: [makeResult(1)],
    warnings: {},
  })
  route.query = { q: '遮天' }
  wrapper = mount(NovelSearch, { global: { plugins: [createPinia()] } })
  await flushPromises()

  expect(mocks.aggregatedSearch).toHaveBeenCalledWith('遮天')
  expect(wrapper.findAll('article.result-card')).toHaveLength(1)
})
