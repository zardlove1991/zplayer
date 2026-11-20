// @vitest-environment happy-dom
// 首页重设计空态（OD home-empty-state.html）：主引导 / 备选路径 emit /
// 「已有源未选中」分支语义 / capability 裁剪。
import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import HomeEmptyState from '@zplayer/app-core/components/HomeEmptyState.vue'

const links = [
  { label: '导入 TVBox 订阅', description: '已有 TVBox、影视仓或 LunaTV 配置？粘贴地址即可接入', target: '/settings?section=tvbox', icon: 'tvbox' as const },
  { label: '导入聚合插件', description: '通过聚合插件，批量导入现成的源合集与订阅', target: '/settings?section=sync', icon: 'plugin' as const },
]

function mountEmpty(props: Record<string, unknown> = {}) {
  return mount(HomeEmptyState, {
    props: { siteCount: 0, unselected: false, ctaLabel: '前往源管理', secondaryLinks: links, ...props },
  })
}

it('空态渲染主引导与备选路径，CTA / 卡片导航 emit 上行', async () => {
  const w = mountEmpty()
  expect(w.text()).toContain('添加第一个内容源，开始观影')
  expect(w.text()).toContain('zplayer 不内置任何内容源。源由你添加，数据只存在你的设备上。')
  expect(w.text()).toContain('支持 JSON CMS · XML 采集 · m3u / txt 清单 · drpy 脚本源')
  const cards = w.findAll('.alt-card')
  expect(cards).toHaveLength(2)
  expect(cards[0].text()).toContain('粘贴地址即可接入')
  expect(cards[1].text()).toContain('批量导入现成的源合集与订阅')

  await w.get('.empty-primary').trigger('click')
  expect(w.emitted('cta')).toHaveLength(1)
  await cards[0].trigger('click')
  await cards[1].trigger('click')
  expect(w.emitted('navigate')).toEqual([['/settings?section=tvbox'], ['/settings?section=sync']])
  w.unmount()
})

it('已有源未选中：只指向侧栏选择，不出添加引导', () => {
  const w = mountEmpty({ siteCount: 3, unselected: true })
  expect(w.text()).toContain('已有 3 个源，去左侧边栏选择一个开始浏览')
  expect(w.text()).not.toContain('不内置任何内容源')
  expect(w.find('.empty-primary').exists()).toBe(false)
  expect(w.find('.alt').exists()).toBe(false)
  w.unmount()
})

it('无次级链接（capability 裁剪）时不渲染备选区', () => {
  const w = mountEmpty({ secondaryLinks: [] })
  expect(w.find('.alt').exists()).toBe(false)
  expect(w.find('.empty-primary').exists()).toBe(true)
  w.unmount()
})