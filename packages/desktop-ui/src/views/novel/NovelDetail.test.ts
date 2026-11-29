// @vitest-environment happy-dom
// 小说详情页 v2 挂载回归（NovelDetail.vue 按设计稿 novel-detail.html 重写后的防线）。
// 页面模板面大（hero 三列/阅读卡/目录工具/双列索引/抽屉/同作者作品），任何「模板用了组件但没
// import」或 script/template 接线断裂都会在挂载时炸掉整页——挂真页面 + 真 shared novel store
// （只 mock 网络边界：lookupBook/probeBookSources/probeAuthorWorks/getNovelAdapter 返回假数据）锁死：
//   1) 组件解析守卫（无 Failed to resolve component）+ hero 渲染 + 阅读卡进度模型（36/120 → 30%）
//   2) 目录工具行：搜索命中计数 / 只看未读 / 倒序窗口
//   3) 抽屉开合 + 当前章高亮 + 搜索过滤
//   4) 同作者作品：probe 快照 → 过滤自身 → 卡片点击带 query 跳详情
//   5) lookupBook 失败 → 错误态 + 在其他源搜索兜底
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
    useRoute: () => route,
  }
})

const route = reactive({ query: {} as Record<string, string | undefined> })

// naive-ui 半真：组件原样透传，useMessage 换可控桩
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  const noop = () => vi.fn()
  return {
    ...actual,
    useMessage: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), loading: vi.fn(() => ({ destroy: vi.fn(), content: '' })) }),
  }
})

// 网络边界全部 mock（页面业务不联网）：lookupBook 假书 + probeAuthorWorks 假快照
vi.mock('@zplayer/shared/novel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/novel')>()
  const noop = () => vi.fn()
  const author = '测试作者'
  const makeBook = () => {
    const chapters = Array.from({ length: 120 }, (_, i) => ({ id: `c${i}`, title: `第${i + 1}章`, url: `u${i}` }))
    chapters[12].title = '第13章 魂环探秘'
    chapters[22].title = '第23章 魂环探秘'
    chapters[32].title = '第33章 魂环探秘'
    return {
      site: 's1',
      bookId: 'b1',
      title: '斗破苍穹',
      author,
      status: '连载中',
      lastUpdateTime: '2026-11-20',
      coverUrl: 'https://example.com/cover.jpg',
      tags: ['玄幻', '热血'],
      chapters,
      totalChapters: 120,
    }
  }
  const snapshotFor = () => ({
    results: [
      { key: 'k1', title: '斗破苍穹', author, preferredSite: 's1', primary: { site: 's1', bookId: 'b1', title: '斗破苍穹', author }, sources: [] },
      { key: 'k2', title: '武动乾坤', author, preferredSite: 'w1', primary: { site: 'w1', bookId: 'w-bid', title: '武动乾坤', author }, sources: [] },
    ],
    warnings: {},
  })
  return {
    ...actual,
    lookupBook: vi.fn(async () => ({ book: makeBook(), switched: false, resolvedSite: 's1' })),
    probeBookSources: vi.fn(async () => []),
    probeAuthorWorks: vi.fn(() => {
      const snap = snapshotFor()
      return {
        promise: Promise.resolve(snap),
        subscribe: (cb: (s: unknown) => void) => cb(snap),
      }
    }),
    getNovelAdapter: vi.fn(() => ({ name: '测试源', getChapterContent: noop, getChapterPage: noop })),
  }
})

vi.mock('@/utils/webdav', () => ({ scheduleDataSync: vi.fn() }))
vi.mock('@/utils/novel-cache', () => ({
  downloadNovelBook: vi.fn(),
  cancelNovelBookDownload: vi.fn(),
}))
vi.mock('@/utils/novel-export-stream', () => ({
  canStreamNovelExport: () => false,
  streamExportNovelBook: vi.fn(),
}))
vi.mock('@/composables/useSharePoster', () => ({ useSharePoster: () => ({ openShare: vi.fn(async () => {}) }) }))
vi.mock('@/composables/useFetchImage', () => ({ resolveImageSrc: (u?: string | null) => u || '' }))
vi.mock('@/platform/current', () => ({
  getDesktopPlatform: () => ({
    capabilities: { legacyServices: true, forceNetworkBridge: false, multiWindow: false, globalShortcuts: true, videoCache: true },
  }),
}))

import NovelDetail from './NovelDetail.vue'
import { useNovelBookshelfStore, useNovelHistoryStore } from '@zplayer/shared/novel'

let wrapper: ReturnType<typeof mount> | undefined
let pinia: ReturnType<typeof createPinia> | undefined

/** 种阅读历史：读到第 36 章（index 35）/ 共 120 章 → 进度 30% */
function seedHistory() {
  const history = useNovelHistoryStore()
  history.upsert({
    site: 's1', bookId: 'b1', title: '斗破苍穹', author: '测试作者',
    chapterId: 'c35', chapterTitle: '第36章', chapterIndex: 35, totalChapters: 120,
  })
}

beforeEach(() => {
  mocks.push.mockReset()
  setActivePinia(createPinia())
  route.query = { site: 's1', routeSeed: undefined, bookId: 'b1', title: '斗破苍穹', author: '测试作者' }
  // happy-dom 无 scrollIntoView（抽屉自动滚到当前章）
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    ;(Element.prototype as any).scrollIntoView = () => {}
  }
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  document.body.innerHTML = ''
})

/** 挂载并等 load() 完成 */
async function mountPage() {
  wrapper = mount(NovelDetail, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

it('骨架屏形态：loading 态渲染书形/阅读卡骨架占位（修复过塌 0 高与玻璃底盖 shimmer）', async () => {
  // lookupBook 永不 resolve → 页面停在 loading，骨架持续渲染
  const { lookupBook } = await import('@zplayer/shared/novel')
  vi.mocked(lookupBook as any).mockImplementationOnce(() => new Promise(() => {}))
  wrapper = mount(NovelDetail, { attachTo: document.body })
  // 骨架关键形态类：书形（aspect-ratio 撑高）与阅读卡（强制 shimmer 底）必须在
  expect(wrapper.find('.hero--skeleton').exists()).toBe(true)
  const book = wrapper.find('.skel-book')
  expect(book.exists()).toBe(true)
  expect(book.classes()).toContain('nv-skel')
  const card = wrapper.find('.skel-rcard')
  expect(card.exists()).toBe(true)
  expect(card.classes()).toContain('nv-skel')
  // 目录骨架行同构（auto-fill 网格直排）
  expect(wrapper.findAll('.index .nv-skel').length).toBeGreaterThanOrEqual(20)
  // 真实内容不渲染
  expect(wrapper.find('.nd-title').exists()).toBe(false)
})

it('挂载守卫：hero 渲染 + 无组件解析失败警告 + 阅读卡进度 36/120→30%', async () => {
  seedHistory()
  const warnings: string[] = []
  const origWarn = console.warn
  console.warn = (msg: string) => { warnings.push(String(msg)) }
  try {
    wrapper = await mountPage()
    expect(warnings.join('\n')).not.toContain('Failed to resolve component')
    // hero
    expect(wrapper.find('.nd-title').text()).toBe('斗破苍穹')
    expect(wrapper.find('.eyebrow').text()).toContain('测试源')
    expect(wrapper.find('.hmeta').text()).toContain('120 章')
    expect(wrapper.find('.hmeta').text()).toContain('连载中')
    // 阅读卡进度模型
    expect(wrapper.find('.dial b').text()).toBe('30%')
    expect(Number(wrapper.find('.dial').attributes('style')!.match(/--p:\s*(\d+)/)?.[1])).toBe(30)
    expect(wrapper.find('.rc-txt b').text()).toBe('36 / 120 章')
    expect(wrapper.find('.rc-ch b').text()).toBe('第36章')
    expect(wrapper.find('.cta').text()).toContain('继续阅读')
    // 目录计数与已读态
    expect(wrapper.find('.dir-hd .cnt').text()).toBe('共 120 章 · 已读 36')
    const nowRow = wrapper.findAll('.ch').find(r => r.classes().includes('is-now'))
    expect(nowRow).toBeTruthy()
    expect(nowRow!.find('.n').text()).toBe('36')
    const readRows = wrapper.findAll('.ch.is-read')
    expect(readRows.length).toBe(36)
  }
  finally {
    console.warn = origWarn
  }
})

it('目录工具行：搜索命中计数 / 只看未读 / 倒序窗口', async () => {
  seedHistory()
  wrapper = await mountPage()
  // 搜索：3 章命中「魂环」
  const input = wrapper.find('.fld input')
  await input.setValue('魂环')
  expect(wrapper.find('.dir-hd .cnt').text()).toBe('找到 3 章')
  // 只看未读（已读 36 → 未读 84）
  await input.setValue('')
  const tog = wrapper.find('.tog')
  await tog.trigger('click')
  expect(wrapper.find('.dir-hd .cnt').text()).toBe('未读 84 章')
  await tog.trigger('click')
  // 倒序：窗口 = 后 100 反转，首行序号 120
  const seg = wrapper.find('.seg')
  const segBtns = seg.findAll('button')
  await segBtns[1].trigger('click')
  expect(wrapper.find('.index .ch .n').text()).toBe('120')
})

it('抽屉：查看全部打开 + 当前章高亮 + 搜索过滤 + 关闭', async () => {
  seedHistory()
  wrapper = await mountPage()
  // 120 > 100 → 查看全部按钮存在
  const more = wrapper.find('.dir-foot .more')
  expect(more.exists()).toBe(true)
  await more.trigger('click')
  await flushPromises()
  const drawer = document.body.querySelector('.drawer')!
  expect(drawer.className).toContain('is-on')
  const rows = drawer.querySelectorAll('.dw-row')
  expect(rows.length).toBe(120)
  const nowRows = drawer.querySelectorAll('.dw-row.is-now')
  expect(nowRows.length).toBe(1)
  // 抽屉搜索过滤
  const dwInput = drawer.querySelector('.dw-fld input') as HTMLInputElement
  dwInput.value = '魂环'
  dwInput.dispatchEvent(new Event('input'))
  await flushPromises()
  expect(drawer.querySelectorAll('.dw-row').length).toBe(3)
  // 关闭
  const closeBtn = drawer.querySelector('.dw-x') as HTMLButtonElement
  closeBtn.click()
  await flushPromises()
  expect(drawer.className).not.toContain('is-on')
})

it('同作者作品：过滤自身 + 卡片点击带 query 跳详情', async () => {
  wrapper = await mountPage()
  const works = wrapper.findAll('.work')
  expect(works.length).toBe(1) // 自身（斗破苍穹）被 mergeKey 过滤，只剩武动乾坤
  expect(works[0].text()).toContain('武动乾坤')
  await works[0].trigger('click')
  expect(mocks.push).toHaveBeenCalledWith({
    path: '/novel/detail',
    query: { site: 'w1', bookId: 'w-bid', title: '武动乾坤', author: '测试作者' },
  })
})

it('lookupBook 失败 → 错误态 + 在其他源搜索兜底', async () => {
  const { lookupBook } = await import('@zplayer/shared/novel')
  vi.mocked(lookupBook as any).mockRejectedValueOnce(new Error('源挂了'))
  wrapper = await mountPage()
  expect(wrapper.find('.error-state').exists()).toBe(true)
  expect(wrapper.find('.error-state').text()).toContain('斗破苍穹')
  await wrapper.find('.error-state button').trigger('click')
  expect(mocks.push).toHaveBeenCalledWith({ path: '/novel/search', query: { q: '斗破苍穹' } })
})
