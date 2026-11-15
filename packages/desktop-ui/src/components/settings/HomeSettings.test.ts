// @vitest-environment happy-dom
// 首页设置面板组件集成测试：chips 增删组合 + 归一排序 + 开关回写 store。
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import HomeSettings from './HomeSettings.vue'
import { useHomeHeroStore } from '@/stores/home-hero'

let wrapper: ReturnType<typeof mount> | undefined
let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

function chip(text: string) {
  const el = wrapper!.findAll('.combo-chip').find(node => node.text() === text)
  expect(el, `chip ${text} 应存在`).toBeDefined()
  return el!
}

describe('HomeSettings', () => {
  it('默认选中「电影热门+剧集热门」，chips 渲染全部可选组合', () => {
    wrapper = mount(HomeSettings, { global: { plugins: [pinia] } })
    // DISCOVER_DOUBAN_TAGS：电影 4 + 剧集 5 = 9 个 chip
    expect(wrapper.findAll('.combo-chip')).toHaveLength(9)
    expect(wrapper.findAll('.combo-chip.on')).toHaveLength(2)
    expect(chip('热门').classes()).toContain('on')
  })

  it('点击 chip 增删组合，写入前按 canonical 顺序归一', async () => {
    wrapper = mount(HomeSettings, { global: { plugins: [pinia] } })
    const store = useHomeHeroStore()
    await chip('最新').trigger('click')
    expect(store.combos.map(c => `${c.type}|${c.tag}`)).toEqual(['movie|热门', 'movie|最新', 'tv|热门'])
    await chip('美剧').trigger('click')
    expect(store.combos.map(c => `${c.type}|${c.tag}`)).toEqual(['movie|热门', 'movie|最新', 'tv|热门', 'tv|美剧'])
    // 两个「热门」chip（电影组在前）：点掉电影组的
    await chip('热门').trigger('click')
    expect(store.combos.map(c => `${c.type}|${c.tag}`)).toEqual(['movie|最新', 'tv|热门', 'tv|美剧'])
  })

  it('开关切换直接回写 store.enabled', async () => {
    wrapper = mount(HomeSettings, { global: { plugins: [pinia] } })
    const store = useHomeHeroStore()
    expect(store.enabled).toBe(true)
    await wrapper.find('.n-switch').trigger('click')
    expect(store.enabled).toBe(false)
    await wrapper.find('.n-switch').trigger('click')
    expect(store.enabled).toBe(true)
  })
})
