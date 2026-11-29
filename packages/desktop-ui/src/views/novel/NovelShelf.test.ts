// @vitest-environment happy-dom
// 小说书架 + 阅读历史合并页挂载回归（NovelShelf.vue 按设计稿 novel-library.html 重写后的防线）。
// 页面模板面大（stats/hero/下划线双 tab/时间线/批量条/双 modal），任何「模板用了组件但没
// import」或 store 接线断裂都会在挂载时炸掉整页——挂真页面 + 真 shared novel store
// （只 mock vue-router / @/utils/webdav / naive-ui 的 message·dialog 为可控桩）锁死：
//   1) 组件解析守卫（无 Failed to resolve component）+ 书架进度模型（36% 在读 / 100% 已读完 / 未开始）
//   2) ?tab=history 深链时间线分组（本周）与 when 格式、非法 tab 回退书架
//   3) 批量移出（dialog 确认 → store 删除 → sync 触发 → 退出批量）、清空历史
//   4) 排序（zh 书名序 / 进度降序）与历史行「继续阅读」路由
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  scheduleDataSync: vi.fn(),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
    useRoute: () => route,
  }
})

const route = reactive({ query: {} as Record<string, string | undefined> })

// naive-ui 半真：组件原样透传（n-modal 默认关闭不渲染内容），只把 useMessage/useDialog
// 换成可控桩——dialog.warning 实现成自动确认（onPositiveClick 同步执行），省掉
// NDialogProvider 挂具；message.success 收进 mocks 供文案断言
vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  const noop = () => vi.fn()
  return {
    ...actual,
    useMessage: () => ({ success: mocks.success, error: noop(), warning: noop(), info: noop(), loading: noop() }),
    useDialog: () => ({ warning: mocks.warning, error: noop(), info: noop(), success: noop() }),
  }
})

vi.mock('@/utils/webdav', () => ({ scheduleDataSync: mocks.scheduleDataSync }))

import NovelShelf from './NovelShelf.vue'
import NovelShelfTopActions from './NovelShelfTopActions.vue'
import { useNovelShelfUi } from './novel-shelf-ui'
import { useNovelBookshelfStore, useNovelHistoryStore } from '@zplayer/shared/novel'

let wrapper: ReturnType<typeof mount> | undefined
let actionsWrapper: ReturnType<typeof mount> | undefined
let pinia: ReturnType<typeof createPinia> | undefined

/** 种 3 本书 2 条历史（真 store action，与真实链路同语义）：
 *  b1 斗破苍穹 100% 已读完 / b2 遮天 无历史未开始 / b3 神墓 36% 在读。 */
function seedStores() {
  const bookshelf = useNovelBookshelfStore()
  const history = useNovelHistoryStore()
  bookshelf.addBook({ site: 's1', bookId: 'b1', title: '斗破苍穹', author: '测试作者' })
  bookshelf.addBook({ site: 's1', bookId: 'b2', title: '遮天', author: '测试作者' })
  bookshelf.addBook({ site: 's1', bookId: 'b3', title: '神墓', author: '测试作者' })
  history.upsert({ site: 's1', bookId: 'b3', title: '神墓', author: '测试作者', chapterId: 'c36', chapterTitle: '第三十六章', chapterIndex: 35, totalChapters: 100 })
  history.upsert({ site: 's1', bookId: 'b1', title: '斗破苍穹', author: '测试作者', chapterId: 'c100', chapterTitle: '第一百章', chapterIndex: 99, totalChapters: 100 })
  // upsert 只在「合并已有条目」分支盖 updatedAt，新增条目不盖章——这里按现实语义补齐
  // 本周时间戳（读者刚翻过），否则 new Date(undefined) 会把记录全落「更早」组且 when 成 NaN
  const now = Date.now()
  for (const h of history.history) h.updatedAt = now
}

beforeEach(() => {
  mocks.push.mockReset()
  mocks.replace.mockReset()
  mocks.success.mockReset()
  mocks.scheduleDataSync.mockReset()
  mocks.warning.mockReset()
  // dialog.warning 桩自动确认：调用即同步执行 onPositiveClick（真实弹层的「点确认」）
  mocks.warning.mockImplementation((opts: any) => {
    opts?.onPositiveClick?.()
  })
  route.query = {}
  // 顶栏动作组件经 novel-shelf-ui 模块级单例与页面共享 activeTab——测试间必须归位
  const ui = useNovelShelfUi()
  ui.activeTab.value = 'shelf'
  ui.showExport.value = false
  ui.showImport.value = false
  pinia = createPinia()
  setActivePinia(pinia)
  seedStores()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  actionsWrapper?.unmount()
  actionsWrapper = undefined
  pinia = undefined
})

async function mountShelf() {
  wrapper = mount(NovelShelf, { global: { plugins: [pinia!] } })
  await flushPromises()
  return wrapper
}

/** 顶栏动作组件独立挂载（真壳里它渲染在 App.vue 顶栏，与页面是兄弟组件；
 *  pageNav.actions 缝把页头动作搬去顶栏后，清空/导入导出交互在这里走） */
async function mountTopActions() {
  actionsWrapper = mount(NovelShelfTopActions, { global: { plugins: [pinia!] } })
  await flushPromises()
  return actionsWrapper
}

it('书架默认 tab：3 张藏书卡 + 三态标签 + stats 四格 + hero 选中最近在读（组件解析守卫）', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const w = await mountShelf()

    const cards = w.findAll('article.b-card')
    expect(cards).toHaveLength(3)
    // 三态标签各一（按内容断言，不锁卡片顺序——默认排序键含时间戳）
    expect(w.find('.b-tag.is-done').text()).toBe('已读完')
    expect(w.find('.b-tag.is-reading').text()).toBe('在读')
    expect(w.find('.b-tag.is-new').text()).toBe('未开始')
    // 章节行：读过显示章节标题，未开始显示占位文案
    const chapters = cards.map(c => c.find('.b-chapter').text())
    expect(chapters).toContain('第三十六章')
    expect(chapters).toContain('第一百章')
    expect(chapters).toContain('尚未开始阅读')

    // stats 四格：藏书 3 / 在读 1 / 未开始 1 / 已读完 1
    const stats = w.findAll('.stats .stat')
    expect(stats).toHaveLength(4)
    expect(stats[0]!.text()).toContain('藏书')
    expect(stats[0]!.text()).toContain('3')
    expect(stats[1]!.text()).toContain('在读')
    expect(stats[1]!.text()).toContain('1')
    expect(stats[2]!.text()).toContain('未开始')
    expect(stats[2]!.text()).toContain('1')
    expect(stats[3]!.text()).toContain('已读完')
    expect(stats[3]!.text()).toContain('1')

    // hero：最近在读优先（b3 神墓是唯一 reading 态，压过书架第一本兜底）
    expect(w.find('.hero h2').text()).toBe('神墓')

    // 组件解析守卫：任何「模板用了但没 import」都会在这里留下 Vue 告警
    expect(warnSpy.mock.calls.some(args => args.some(a => String(a).includes('Failed to resolve component')))).toBe(false)
  }
  finally {
    vi.restoreAllMocks()
  }
})

it('深链 ?tab=history：时间线本周分组 + rec 行进度与 when 格式 + 清空按钮', async () => {
  route.query = { tab: 'history' }
  const w = await mountShelf()

  expect(w.find('.timeline').exists()).toBe(true)
  // 两条记录都在本周末补盖时间戳 → 只有「本周」分组，无「更早」
  const labels = w.findAll('.group-head h3').map(h => h.text())
  expect(labels).toContain('本周')
  expect(labels).not.toContain('更早')

  const recs = w.findAll('.rec')
  expect(recs).toHaveLength(2)
  // 进度列：100%（b1 读完）与 36%（b3 在读）都按 totalChapters 换算展示
  const pcts = w.findAll('.rec-prog .pct').map(p => p.text())
  expect(pcts).toHaveLength(2)
  expect(pcts).toContain('36%')
  expect(pcts).toContain('100%')
  // 本周分组 when 格式：周X HH:MM
  const whens = w.findAll('.rec-meta .when').map(p => p.text())
  expect(whens).toHaveLength(2)
  for (const when of whens) {
    expect(when).toMatch(/周[一二三四五六日] \d\d:\d\d/)
  }
  // 行卡删除按钮渲染（NPopconfirm 触发器；确认交互不在挂载测试面内）
  expect(w.findAll('.act-del')).toHaveLength(2)

  // 历史 tab：顶栏动作 = 清空（书架 tab 的四个动作按钮不渲染）。
  // 动作组件真壳里渲染在 App.vue 顶栏，测试里独立挂载（模块级单例共享 activeTab）
  const actions = await mountTopActions()
  expect(actions.find('.ta-btn.ta-danger').exists()).toBe(true)
  expect(actions.text()).toContain('清空')
  expect(actions.text()).not.toContain('导出记录')
})

it('非法 ?tab= 回退书架面板：stats 在、时间线不在', async () => {
  route.query = { tab: 'bogus' }
  const w = await mountShelf()

  expect(w.find('.timeline').exists()).toBe(false)
  const stats = w.findAll('.stats .stat')
  expect(stats).toHaveLength(4)
  expect(stats[0]!.text()).toContain('藏书')
  expect(stats[0]!.text()).toContain('3')
})

it('批量移出：管理 → 勾选两张卡 → 确认后删 2 本 + 触发同步 + 退出批量', async () => {
  const w = await mountShelf()
  const bookshelf = useNovelBookshelfStore()
  expect(bookshelf.books).toHaveLength(3)

  await w.find('.btn-manage').trigger('click')
  expect(w.find('.grid').classes()).toContain('is-batch')

  const picks = w.findAll('.b-pick')
  await picks[0]!.trigger('click')
  await picks[1]!.trigger('click')

  // 勾选 2 本后「移出书架」按钮解除 disabled
  const danger = w.find('.batch-bar .btn-danger')
  expect(danger.attributes('disabled')).toBeUndefined()
  await danger.trigger('click')

  // dialog.warning 确认一次 → 两本真删 + 同步触发 + 成功提示 + 退出批量态
  expect(mocks.warning).toHaveBeenCalledTimes(1)
  expect(bookshelf.books).toHaveLength(1)
  expect(mocks.scheduleDataSync).toHaveBeenCalled()
  expect(mocks.success).toHaveBeenCalledWith('已移出 2 本')
  expect(w.find('.grid').classes()).not.toContain('is-batch')
})

it('历史 tab 清空：确认后历史清零 + tab 计数 pill 归 0 + 清空按钮退场', async () => {
  route.query = { tab: 'history' }
  const w = await mountShelf()
  const historyStore = useNovelHistoryStore()
  expect(historyStore.history).toHaveLength(2)

  // 清空钮在顶栏动作组件（独立挂载，模块级单例共享 activeTab）
  const actions = await mountTopActions()
  await actions.find('.ta-btn.ta-danger').trigger('click')

  expect(mocks.warning).toHaveBeenCalledTimes(1)
  expect(historyStore.history).toHaveLength(0)
  expect(mocks.scheduleDataSync).toHaveBeenCalled()
  // tabs 上的历史计数 pill 同步归 0
  const historyTab = w.findAll('.tab')[1]!
  expect(historyTab.find('.n').text()).toBe('0')
  // 清空后顶栏按钮随 history.length 退场
  expect(actions.find('.ta-btn.ta-danger').exists()).toBe(false)
})

it('排序切换：按书名 zh 序 / 按进度降序（未知进度垫底）', async () => {
  const w = await mountShelf()
  const select = w.find('.select-wrap select')

  await select.setValue('title')
  // localeCompare zh（拼音序）：斗 < 神 < 遮
  expect(w.findAll('.b-card .b-title').map(t => t.text())).toEqual(['斗破苍穹', '神墓', '遮天'])

  await select.setValue('progress')
  // 进度降序：100% > 36% > 未知（遮天无历史 pct=null 垫底）
  expect(w.findAll('.b-card .b-title').map(t => t.text())).toEqual(['斗破苍穹', '神墓', '遮天'])
})

it('历史行「继续阅读」：路由跳 reader 并携带书籍定位 query', async () => {
  route.query = { tab: 'history' }
  const w = await mountShelf()

  const recs = w.findAll('.rec')
  // b1 后 upsert 移到最前
  expect(recs[0]!.find('.rec-title').text()).toBe('斗破苍穹')
  await recs[0]!.find('.act-read').trigger('click')

  expect(mocks.push).toHaveBeenCalledTimes(1)
  const arg = mocks.push.mock.calls[0]![0] as { path: string, query: Record<string, string> }
  expect(arg.path).toBe('/novel/reader')
  expect(arg.query.site).toBe('s1')
  expect(arg.query.bookId).toBe('b1')
  expect(arg.query.chapterId).toBe('c100')
})
