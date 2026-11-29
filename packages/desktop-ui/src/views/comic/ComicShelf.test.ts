// @vitest-environment happy-dom
// 漫画书架 + 阅读历史合并页挂载回归（ComicShelf.vue 照 NovelShelf.vue 家族重写后的防线）。
// 与 NovelShelf.test.ts 同构：挂真页面 + 真 shared comic store（只 mock vue-router /
// @/utils/webdav / naive-ui 的 message·dialog / @/platform/current），锁死：
//   1) 组件解析守卫（无 Failed to resolve component）+ 书架进度模型（100% 已读完 / 3% 在读 / 未开始）
//   2) ?tab=history 深链时间线分组（本周）与 when 格式、非法 tab 回退书架
//   3) 批量移出（dialog 确认 → store 删除 → sync 触发 → 退出批量）、清空书架
//   4) 排序（zh 书名序 / 进度降序未知垫底）与历史行「继续阅读」路由（authors join 后）
//   5) 分享按钮 capability 门控（legacyServices=false 无分享入口）+ totalChapters 未知不编造百分比
// 漫画特化：authors 是 string[]（join ' / ' 展示与传参）、upsert 由 core/history-upsert
// 新增分支盖 updatedAt=Date.now()（记录必落「本周」，无需手动补时间戳）。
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

// naive-ui 半真：组件原样透传（NPopconfirm/NIcon 正常渲染），只把 useMessage/useDialog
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

// ComicShelf setup 期调 getDesktopPlatform().capabilities.legacyServices（悬浮分享门控），
// 未注入平台会 throw——测试钉 legacyServices: false，顺带锁「无桌面桥时分享入口不渲染」。
vi.mock('@/platform/current', () => ({
  getDesktopPlatform: () => ({ capabilities: { legacyServices: false } }),
}))

import ComicShelf from './ComicShelf.vue'
import ComicShelfTopActions from './ComicShelfTopActions.vue'
import { useComicShelfUi } from './comic-shelf-ui'
import { useComicBookshelfStore, useComicHistoryStore } from '@zplayer/shared/comic'

let wrapper: ReturnType<typeof mount> | undefined
let actionsWrapper: ReturnType<typeof mount> | undefined
let pinia: ReturnType<typeof createPinia> | undefined

/** 种 3 部漫画 2 条历史（真 store action，与真实链路同语义）：
 *  b1 海贼王 1100 章读到末章（1099 → 100% 已读完）/ b2 火影忍者 无历史未开始 /
 *  b3 名侦探柯南 1100 章读到第 36 话（35 → 3% 在读，唯一 reading 态 → hero 选中）。 */
function seedStores() {
  const bookshelf = useComicBookshelfStore()
  const history = useComicHistoryStore()
  bookshelf.addBook({ site: 's1', bookId: 'b1', title: '海贼王', authors: ['尾田荣一郎'] })
  bookshelf.addBook({ site: 's1', bookId: 'b2', title: '火影忍者', authors: ['岸本齐史'] })
  bookshelf.addBook({ site: 's1', bookId: 'b3', title: '名侦探柯南', authors: ['青山刚昌'] })
  history.upsert({ site: 's1', bookId: 'b3', title: '名侦探柯南', authors: ['青山刚昌'], chapterId: 'c36', chapterTitle: '第三十六话', chapterIndex: 35, totalChapters: 1100 })
  history.upsert({ site: 's1', bookId: 'b1', title: '海贼王', authors: ['尾田荣一郎'], chapterId: 'c1100', chapterTitle: '第一千一百话', chapterIndex: 1099, totalChapters: 1100 })
  // comic upsert 走 core/history-upsert：新增分支也盖 updatedAt=Date.now()（2026-11-21 修复），
  // 记录必落「本周」分组，无需像 novel 旧测试那样手动补时间戳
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
  // 顶栏动作组件经 comic-shelf-ui 模块级单例与页面共享 activeTab——测试间必须归位
  useComicShelfUi().activeTab.value = 'shelf'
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
  wrapper = mount(ComicShelf, { global: { plugins: [pinia!] } })
  await flushPromises()
  return wrapper
}

/** 顶栏动作组件独立挂载（真壳里它渲染在 App.vue 顶栏，与页面是兄弟组件；
 *  pageNav.actions 缝把页头动作搬去顶栏后，清空交互在这里走） */
async function mountTopActions() {
  actionsWrapper = mount(ComicShelfTopActions, { global: { plugins: [pinia!] } })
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
    expect(chapters).toContain('第一千一百话')
    expect(chapters).toContain('第三十六话')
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

    // hero：最近在读优先（b3 柯南是唯一 reading 态，压过书架第一本兜底）
    expect(w.find('.hero h2').text()).toBe('名侦探柯南')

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
  // 两条记录 updatedAt=Date.now()（history-upsert 盖章）→ 只有「本周」分组，无「更早」
  const labels = w.findAll('.group-head h3').map(h => h.text())
  expect(labels).toContain('本周')
  expect(labels).not.toContain('更早')

  const recs = w.findAll('.rec')
  expect(recs).toHaveLength(2)
  // 进度列：100%（b1 读完）与 3%（b3 在读）都按 totalChapters 换算展示
  const pcts = w.findAll('.rec-prog .pct').map(p => p.text())
  expect(pcts).toHaveLength(2)
  expect(pcts).toContain('3%')
  expect(pcts).toContain('100%')
  // 本周分组 when 格式：周X HH:MM
  const whens = w.findAll('.rec-meta .when').map(p => p.text())
  expect(whens).toHaveLength(2)
  for (const when of whens) {
    expect(when).toMatch(/周[一二三四五六日] \d\d:\d\d/)
  }
  // 行卡删除按钮渲染（NPopconfirm 触发器；确认交互不在挂载测试面内）
  expect(w.findAll('.act-del')).toHaveLength(2)

  // 历史 tab：顶栏动作 = 清空（书架 tab 的「清空书架」不渲染）。
  // 动作组件真壳里渲染在 App.vue 顶栏，测试里独立挂载（模块级单例共享 activeTab）
  const actions = await mountTopActions()
  expect(actions.find('.ta-btn.ta-danger').exists()).toBe(true)
  expect(actions.text()).toContain('清空')
  expect(actions.text()).not.toContain('清空书架')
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

it('批量移出：管理 → 勾选两张卡 → 确认后删 2 部 + 触发同步 + 退出批量', async () => {
  const w = await mountShelf()
  const bookshelf = useComicBookshelfStore()
  expect(bookshelf.books).toHaveLength(3)

  await w.find('.btn-manage').trigger('click')
  expect(w.find('.grid').classes()).toContain('is-batch')

  const picks = w.findAll('.b-pick')
  await picks[0]!.trigger('click')
  await picks[1]!.trigger('click')

  // 勾选 2 部后「移出书架」按钮解除 disabled
  const danger = w.find('.batch-bar .btn-danger')
  expect(danger.attributes('disabled')).toBeUndefined()
  await danger.trigger('click')

  // dialog.warning 确认一次 → 两部真删 + 同步触发 + 成功提示 + 退出批量态
  expect(mocks.warning).toHaveBeenCalledTimes(1)
  expect(bookshelf.books).toHaveLength(1)
  expect(mocks.scheduleDataSync).toHaveBeenCalled()
  expect(mocks.success).toHaveBeenCalledWith('已移出 2 部')
  expect(w.find('.grid').classes()).not.toContain('is-batch')
})

it('清空书架：确认后书架清零 + 清空按钮退场', async () => {
  const w = await mountShelf()
  const bookshelf = useComicBookshelfStore()
  expect(bookshelf.books).toHaveLength(3)

  // 清空钮在顶栏动作组件（独立挂载，模块级单例共享 activeTab）
  const actions = await mountTopActions()
  await actions.find('.ta-btn.ta-danger').trigger('click')

  expect(mocks.warning).toHaveBeenCalledTimes(1)
  expect(bookshelf.books).toHaveLength(0)
  expect(mocks.scheduleDataSync).toHaveBeenCalled()
  expect(mocks.success).toHaveBeenCalledWith('已清空书架')
  // 清空后顶栏按钮随 books.length 退场，hero 落空态
  expect(actions.find('.ta-btn.ta-danger').exists()).toBe(false)
  expect(w.find('.hero h2').text()).toBe('书架还是空的')
})

it('排序切换：按书名 zh 序 / 按进度降序（未知进度垫底）', async () => {
  const w = await mountShelf()
  const select = w.find('.select-wrap select')

  await select.setValue('title')
  // localeCompare zh（拼音序）：海(hai) < 火(huo) < 名(ming)
  expect(w.findAll('.b-card .b-title').map(t => t.text())).toEqual(['海贼王', '火影忍者', '名侦探柯南'])

  await select.setValue('progress')
  // 进度降序：100%（海贼王）> 3%（柯南）> 未知（火影忍者无历史 pct=null 垫底）
  expect(w.findAll('.b-card .b-title').map(t => t.text())).toEqual(['海贼王', '名侦探柯南', '火影忍者'])
})

it('历史行「继续阅读」：路由跳 reader 并携带作者 join 后的 query', async () => {
  route.query = { tab: 'history' }
  const w = await mountShelf()

  const recs = w.findAll('.rec')
  // b1 后 upsert 移到最前
  expect(recs[0]!.find('.rec-title').text()).toBe('海贼王')
  await recs[0]!.find('.act-read').trigger('click')

  expect(mocks.push).toHaveBeenCalledTimes(1)
  const arg = mocks.push.mock.calls[0]![0] as { path: string, query: Record<string, string> }
  expect(arg.path).toBe('/comic/reader')
  expect(arg.query.site).toBe('s1')
  expect(arg.query.bookId).toBe('b1')
  expect(arg.query.chapterId).toBe('c1100')
  // authors 数组按旧页口径 join ' / ' 后进 query
  expect(arg.query.authors).toBe('尾田荣一郎')
})

it('分享按钮门控：legacyServices=false 时卡片不渲染分享入口', async () => {
  const w = await mountShelf()

  // 平台 capabilities 未开 legacyServices：悬浮分享钮与列表行分享钮都不渲染
  expect(w.findAll('.b-share')).toHaveLength(0)
  expect(w.findAll('.b-list-share')).toHaveLength(0)
  // 播放入口不受门控影响（3 张卡都有继续/开始阅读钮）
  expect(w.findAll('.b-play')).toHaveLength(3)
})

it('totalChapters 未知：进度不编造，rec-prog 显示 —', async () => {
  // b2 补一条 totalChapters=0 的历史（阅读时刻目录未知）→ pct=null
  const history = useComicHistoryStore()
  history.upsert({ site: 's1', bookId: 'b2', title: '火影忍者', authors: ['岸本齐史'], chapterId: 'c1', chapterTitle: '第一话', chapterIndex: 0, totalChapters: 0 })

  route.query = { tab: 'history' }
  const w = await mountShelf()

  const recs = w.findAll('.rec')
  expect(recs).toHaveLength(3)
  const pcts = w.findAll('.rec-prog .pct').map(p => p.text())
  expect(pcts).toContain('—')
  expect(pcts).not.toContain('0%')

  // 历史 stats：全部 3 / 本周 3（upsert 盖章）/ 更早 0 / 保留上限 500（MAX_HISTORY 真实常量）
  const stats = w.findAll('.stats .stat')
  expect(stats).toHaveLength(4)
  expect(stats[0]!.text()).toContain('全部记录')
  expect(stats[0]!.text()).toContain('3')
  expect(stats[1]!.text()).toContain('本周')
  expect(stats[1]!.text()).toContain('3')
  expect(stats[2]!.text()).toContain('更早')
  expect(stats[2]!.text()).toContain('0')
  expect(stats[3]!.text()).toContain('保留上限')
  expect(stats[3]!.text()).toContain('500')
})
