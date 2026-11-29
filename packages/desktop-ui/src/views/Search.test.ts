// @vitest-environment happy-dom
// 影视搜索页 v2 挂载回归（Search.vue 按 search.html 设计稿重写后的防线）。
// 挂真页面 + 真 shared video store（只 mock 网络边界：fetchDoubanSubjects 豆瓣榜单、
// useFilm().search 单源分页、useCrossSearchSession 会话编排）锁死：
//   1) 发现态：hero + 热播榜墙（豆瓣 fixture 海报卡 + rank 徽标 + 评分条）+ 源状态胶囊
//   2) 聚合搜索：res-top 关键词 + hit 行（关键词 em 高亮 + 源徽标 + meta）+ 失败源重试 chip
//   3) 空态：empty-res + 你可能也喜欢 tiles
//   4) 返回发现：searched 复位 + URL ?q 清除
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { computed, reactive, ref } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}))

const route = reactive({ query: {} as Record<string, string | undefined> })

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
    useRoute: () => route,
  }
})

// naive-ui 半真：组件透传，useMessage 换可控桩
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  return {
    ...actual,
    useMessage: () => ({
      success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(),
      loading: vi.fn(() => ({ destroy: vi.fn(), content: '' })),
    }),
  }
})

// 聚合会话可控桩（会话编排自身有单测；这里锁 Search.vue 的接线面）
const sess = {
  results: ref<unknown[]>([]),
  chips: ref<unknown[]>([]),
  truncated: ref(false),
  loading: ref(false),
  retryingSiteId: ref<string | null>(null),
  run: vi.fn(async () => {
    sess.loading.value = true
    await Promise.resolve()
    if (sess.next.length) sess.results.value = sess.next
    sess.chips.value = sess.nextChips
    sess.loading.value = false
  }),
  retrySource: vi.fn(async () => {}),
  abort: vi.fn(),
  next: [] as unknown[],
  nextChips: [] as unknown[],
}

const DOUBAN = [
  { rank: 1, title: '流浪地球2', rating: 8.3, episodesInfo: '', cover: 'https://img.example.com/db1.jpg' },
  { rank: 2, title: '三体', rating: 9.0, episodesInfo: '30集全', cover: 'https://img.example.com/db2.jpg' },
  { rank: 3, title: '漫长的季节', rating: 9.4, episodesInfo: '12集全', cover: 'https://img.example.com/db3.jpg' },
  { rank: 4, title: '让子弹飞', rating: undefined, episodesInfo: '', cover: '' },
]

const VIDEOS = [
  { id: 'v1', name: '流浪地球2', pic: 'https://img.example.com/p1.jpg', year: '2023', last: 'HD国语' },
  { id: 'v2', name: '流浪地球', pic: '', year: '2019', last: '正片' },
]

// shared/video 部分 mock（importOriginal 保留真实 store/pure 函数）
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/video')>()
  return {
    ...actual,
    fetchDoubanSubjects: vi.fn(async () => DOUBAN),
    useFilm: () => ({
      search: async () => ({ list: VIDEOS, page: 1, pageCount: 1 }),
    }),
    useCrossSearchSession: () => ({
      results: sess.results,
      chips: sess.chips,
      truncated: sess.truncated,
      loading: sess.loading,
      retryingSiteId: sess.retryingSiteId,
      readyCount: computed(() => sess.chips.value.filter((c: any) => c.status !== 'pending').length),
      failedChips: computed(() => sess.chips.value.filter((c: any) => c.status === 'failed')),
      run: sess.run,
      retrySource: sess.retrySource,
      abort: sess.abort,
    }),
  }
})

import Search from './Search.vue'
import { useSiteStore } from '@zplayer/shared/video'

let wrapper: ReturnType<typeof mount> | undefined
let pinia: ReturnType<typeof createPinia> | undefined

function seedSites() {
  const siteStore = useSiteStore()
  siteStore.importSites([
    { id: 's1', name: '源A', url: 'https://a.example.com/api', type: 't1', enabled: true },
    { id: 's2', name: '源B', url: 'https://b.example.com/api', type: 't1', enabled: true },
  ] as any)
}

function seedHistory() {
  localStorage.setItem('zplayer:search-history', JSON.stringify(['流浪地球', '三体']))
}

beforeEach(() => {
  mocks.push.mockReset()
  mocks.replace.mockReset()
  sess.results.value = []
  sess.chips.value = []
  sess.next = []
  sess.nextChips = []
  sess.run.mockClear()
  setActivePinia(createPinia())
  route.query = {}
  localStorage.clear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
})

/** 挂载并等豆瓣墙（fetchDoubanSubjects mock）与 immediate route watcher 稳定 */
async function mountPage() {
  wrapper = mount(Search, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

it('发现态：hero + 热播榜墙 + 源状态胶囊', async () => {
  seedSites()
  seedHistory()
  wrapper = await mountPage()
  // hero
  expect(wrapper.find('.hero h1').text()).toContain('想看点什么')
  expect(wrapper.find('.eyebrow').text()).toContain('2 个源')
  // 历史行内链接
  const lnks = wrapper.findAll('.hist .lnk')
  expect(lnks.length).toBe(2)
  expect(lnks[0].text()).toBe('流浪地球')
  // 源状态胶囊
  expect(wrapper.find('.srcbtn').text()).toContain('2 个源 · 全部可用')
  // 热播榜墙：4 张豆瓣卡 + rank 徽标 + 评分
  const cards = wrapper.findAll('.wall .card')
  expect(cards.length).toBe(4)
  expect(cards[0].find('.rank').text()).toBe('01')
  expect(cards[0].find('img').attributes('src')).toContain('db1.jpg')
  expect(cards[3].find('.v').text()).toBe('暂无评分')
  // 本周热播 TOP3 轮播卡
  expect(wrapper.find('.hotspot').exists()).toBe(true)
  expect(wrapper.find('.hs-tx b').text()).toBe('流浪地球2')
})

it('聚合搜索：res-top 关键词 + hit 行 + 失败源重试', async () => {
  seedSites()
  seedHistory()
  wrapper = await mountPage()
  await wrapper.findAll('.hist .lnk')[0].trigger('click')
  await flushPromises()
  expect(mocks.replace).toHaveBeenCalledWith({ path: '/search', query: { q: '流浪地球' } })
  sess.next = [
    { sourceId: 's1', source: '源A', video: VIDEOS[0] },
    { sourceId: 's2', source: '源B', video: VIDEOS[1] },
  ]
  sess.nextChips = [
    { siteId: 's1', siteName: '源A', status: 'ok', count: 2 },
    { siteId: 's2', siteName: '源B', status: 'failed', timedOut: true, count: 0, error: 'timeout' },
  ]
  route.query.q = '流浪地球'
  await flushPromises()
  expect(sess.run).toHaveBeenCalledWith('流浪地球')
  expect(wrapper.find('.res-top h2 em').text()).toBe('流浪地球')
  const meta = wrapper.find('.res-meta').text()
  expect(meta).toContain('2 条结果')
  expect(meta).toContain('来自 1/2 个源')
  expect(meta).toContain('1 源失败')
  const rows = wrapper.findAll('.hit')
  expect(rows.length).toBe(2)
  expect(rows[0].find('.tx b em').text()).toBe('流浪地球')
  expect(rows[0].find('.srcb').text()).toBe('源A')
  expect(rows[0].find('.act').text()).toContain('详情')
  // 失败源收进胶囊 popover：胶囊存在 + 点开有失败行（含重试钮）
  expect(wrapper.find('.res-pill.bad').exists()).toBe(true)
  await wrapper.find('.res-pill.bad').trigger('click')
  await flushPromises()
  const failedRows = wrapper.findAll('.respop .srow')
  expect(failedRows.length).toBe(1)
  expect(failedRows[0].find('.sname').text()).toBe('源B')
  expect(failedRows[0].find('.sre').text()).toContain('重试')
})

it('空态：empty-res + 你可能也喜欢 tiles', async () => {
  seedSites()
  seedHistory()
  wrapper = await mountPage()
  await wrapper.findAll('.hist .lnk')[0].trigger('click')
  await flushPromises()
  route.query.q = '流浪地球'
  await flushPromises()
  sess.next = []
  sess.nextChips = [
    { siteId: 's1', siteName: '源A', status: 'ok', count: 0 },
    { siteId: 's2', siteName: '源B', status: 'failed', timedOut: true, count: 0, error: 'timeout' },
  ]
  route.query.q = '流浪地球X'
  await flushPromises()
  expect(wrapper.find('.empty-res').exists()).toBe(true)
  expect(wrapper.find('.empty-res b').text()).toContain('没有找到')
  const tiles = wrapper.findAll('.tile')
  expect(tiles.length).toBe(4)
  expect(tiles[0].text()).toContain('流浪地球2')
  expect(tiles[0].find('.badge').text()).toBe('★ 8.3')
})

it('返回发现：searched 复位 + URL 清 q', async () => {
  seedSites()
  seedHistory()
  wrapper = await mountPage()
  await wrapper.findAll('.hist .lnk')[0].trigger('click')
  await flushPromises()
  route.query.q = '流浪地球'
  await flushPromises()
  sess.next = [
    { sourceId: 's1', source: '源A', video: VIDEOS[0] },
  ]
  await flushPromises()
  expect(wrapper.find('.results-state').exists()).toBe(true)
  await wrapper.find('.gbtn').trigger('click')
  await flushPromises()
  expect(mocks.replace).toHaveBeenCalledWith({ path: '/search' })
  expect(wrapper.find('.hero').exists()).toBe(true)
  expect(wrapper.find('.res-top').exists()).toBe(false)
})
