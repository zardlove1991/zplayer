// @vitest-environment happy-dom
// 漫画库聚合容器回归（三页收编为漫画页三 tab）：tab 切换、深链 query 同步、能力隐藏、tab 记忆。
// desktop-ui 无 ESLint 且 vue-tsc 不查未解析组件——挂载级测试是唯一门禁（NovelSearch 事故教训），
// 首个用例附带「Failed to resolve component」告警守卫。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  adapters: [] as Array<{ key: string, name: string, capabilities: Record<string, boolean> }>,
  getComicHome: vi.fn(),
  getComicCategories: vi.fn(),
  getComicCategoryComics: vi.fn(),
  getComicRanking: vi.fn(),
}))

vi.mock('@zplayer/shared/comic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/comic')>()
  return {
    ...actual,
    getAllComicAdapters: () => mocks.adapters,
    getCategoryComicAdapters: () => mocks.adapters.filter(a => a.capabilities.category),
    getComicHome: mocks.getComicHome,
    getComicCategories: mocks.getComicCategories,
    getComicCategoryComics: mocks.getComicCategoryComics,
    getComicRanking: mocks.getComicRanking,
  }
})

const route = reactive({ query: {} as Record<string, string | undefined> })
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
    useRoute: () => route,
  }
})

vi.mock('@/platform/current', () => ({
  getDesktopPlatform: () => ({ capabilities: { legacyServices: false } }),
}))

import Comic from './Comic.vue'
import { NRadioGroup } from 'naive-ui'
import { useComicSearchTrigger } from '@/composables/useComicSearchTrigger'
import { useComicSettingStore } from '@zplayer/shared/comic'

function makeAdapter(key: string, name: string, caps: Partial<Record<'home' | 'category' | 'rank' | 'search', boolean>> = {}) {
  return {
    key,
    name,
    capabilities: { home: true, category: true, rank: true, search: true, ...caps },
  }
}

function makeItem(index: number) {
  return {
    site: 'copy',
    bookId: `b${index}`,
    title: `测试漫画${index}`,
    authors: ['作者'],
    coverUrl: '',
    lastChapter: '第1话',
  }
}

let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  mocks.push.mockReset()
  mocks.replace.mockReset()
  mocks.getComicHome.mockReset().mockResolvedValue({
    weeklyFree: [makeItem(1), makeItem(2)],
    weeklyUpdates: [makeItem(3)],
  })
  mocks.getComicCategories.mockReset().mockResolvedValue([
    { id: 'all', name: '全部' },
    { id: 'love', name: '恋爱' },
  ])
  mocks.getComicCategoryComics.mockReset().mockResolvedValue([makeItem(4)])
  mocks.getComicRanking.mockReset().mockResolvedValue([makeItem(5), makeItem(6), makeItem(7), makeItem(8)])
  mocks.adapters = [makeAdapter('copy', '拷贝源')]
  route.query = {}
  setActivePinia(createPinia())
  const bus = useComicSearchTrigger()
  bus.keyword.value = ''
  const store = useComicSettingStore()
  store.currentTab = 'home'
  store.currentSite = 'copy'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
})

async function mountComic() {
  wrapper = mount(Comic, { global: { stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

it('默认推荐 tab：每周免费/更新双区渲染，三个 tab 按钮齐全', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const w = await mountComic()
    expect(mocks.getComicHome).toHaveBeenCalled()
    expect(w.text()).toContain('每周免费')
    expect(w.text()).toContain('每周更新')
    // 组件解析守卫：模板组件漏 import 会留下 Vue 告警
    expect(warnSpy.mock.calls.some(args => args.some(a => String(a).includes('Failed to resolve component')))).toBe(false)
    // 三个 tab 按钮齐全（全能力源下）
    const labels = w.findAll('.mode-group .n-radio-button').map(b => b.text())
    expect(labels).toEqual(['推荐', '分类', '排行'])
  }
  finally {
    vi.restoreAllMocks()
  }
})

it('点击「分类」radio：分类 tab 渲染 + tab 记忆写入 + URL replace 同步', async () => {
  const w = await mountComic()
  // happy-dom 不合成 label→input 点击，直接对 n-radio-group 发 update:value 模拟用户切换
  w.findComponent(NRadioGroup).vm.$emit('update:value', 'category')
  await flushPromises()

  expect(useComicSettingStore().currentTab).toBe('category')
  expect(mocks.replace).toHaveBeenCalled()
  expect(mocks.getComicCategories).toHaveBeenCalled()
  expect(w.findAll('.category-pill').map(p => p.text())).toEqual(['全部', '恋爱'])
})

it('深链 query tab=ranking：直接渲染排行 tab', async () => {
  route.query = { tab: 'ranking' }
  const w = await mountComic()
  await flushPromises()

  expect(useComicSettingStore().currentTab).toBe('ranking')
  expect(mocks.getComicRanking).toHaveBeenCalledWith(1, 'copy')
  expect(w.find('.rank-no').exists()).toBe(true)
})

it('当前源无 rank 能力：排行 tab 隐藏，深链被夹回推荐', async () => {
  mocks.adapters = [makeAdapter('copy', '拷贝源', { rank: false })]
  route.query = { tab: 'ranking' }
  const w = await mountComic()
  await flushPromises()

  const labels = w.findAll('.mode-group .n-radio-button').map(b => b.text())
  expect(labels).toEqual(['推荐', '分类'])
  expect(useComicSettingStore().currentTab).toBe('home')
  expect(mocks.getComicRanking).not.toHaveBeenCalled()
})
