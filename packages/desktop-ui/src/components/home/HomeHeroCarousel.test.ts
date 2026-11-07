// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'

const mocks = vi.hoisted(() => ({ fetchDoubanSubjects: vi.fn(), push: vi.fn() }))
vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, fetchDoubanSubjects: mocks.fetchDoubanSubjects }
})
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, useRouter: () => ({ push: mocks.push }) }
})

import { defineComponent, nextTick, ref } from 'vue'
import { useDiscoverStore } from '@zplayer/shared/video'
import HomeHeroCarousel from './HomeHeroCarousel.vue'

const items = Array.from({ length: 6 }, (_, index) => ({
  rank: index + 1,
  title: `影片${index + 1}`,
  rating: 8.8,
  cover: `https://img.example/${index + 1}.jpg`,
  episodesInfo: '更新至12集',
}))
let wrapper: ReturnType<typeof mount> | undefined
// happy-dom 的 hidden spy 恢复会留下递归 getter，按原始描述符还原以避免污染后续用例。
const documentHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden')

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  mocks.fetchDoubanSubjects.mockReset().mockResolvedValue(items)
  mocks.push.mockReset()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  if (documentHiddenDescriptor) Object.defineProperty(document, 'hidden', documentHiddenDescriptor)
  else Reflect.deleteProperty(document, 'hidden')
  vi.useRealTimers()
})

describe('HomeHeroCarousel', () => {
  it('截断五条并每六秒切换，悬停暂停', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenCalledWith('movie', '热门')
    expect(wrapper.findAll('.hero-dot')).toHaveLength(5)
    expect(wrapper.text()).toContain('影片1')
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片2')
    await wrapper.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(12000)
    expect(wrapper.text()).toContain('影片2')
  })

  it('点击查找片源进入跨源搜索', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('.hero-search').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith('/search?q=%E5%BD%B1%E7%89%871')
  })

  it('请求失败时卸载 Hero 内容', async () => {
    mocks.fetchDoubanSubjects.mockRejectedValue(new Error('频控'))
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('切到剧集时钳到剧集首标签并重新加载', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('button[aria-pressed="false"]').trigger('click')
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenLastCalledWith('tv', '热门')
  })

  it('旧请求后返回时不会覆盖新分类', async () => {
    let resolveStale!: (value: typeof items) => void
    const stale = new Promise<typeof items>((resolve) => { resolveStale = resolve })
    const latest = items.map((item, index) => ({ ...item, title: `新剧${index + 1}` }))
    mocks.fetchDoubanSubjects
      .mockResolvedValueOnce(items)
      .mockImplementationOnce(() => stale)
      .mockResolvedValueOnce(latest)
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('button[aria-pressed="false"]').trigger('click')
    const store = useDiscoverStore()
    store.doubanType = 'movie'
    await flushPromises()
    expect(wrapper.text()).toContain('新剧1')
    resolveStale(items)
    await flushPromises()
    expect(wrapper.text()).toContain('新剧1')
  })

  it('圆点、焦点和页面隐藏都遵守轮播暂停规则', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.findAll('.hero-dot')[2]!.trigger('click')
    expect(wrapper.text()).toContain('影片3')
    await wrapper.trigger('focusin')
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片3')
    await wrapper.trigger('focusout')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片3')
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(wrapper.text()).toContain('影片4')
  })

  it('KeepAlive deactivated 期间不轮播，激活后保留原项', async () => {
    const show = ref(true)
    const Host = defineComponent({
      components: { HomeHeroCarousel },
      setup: () => ({ show }),
      template: '<KeepAlive><HomeHeroCarousel v-if="show" /></KeepAlive>',
    })
    wrapper = mount(Host)
    await flushPromises()
    show.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(12000)
    show.value = true
    await nextTick()
    await flushPromises()
    expect(wrapper.text()).toContain('影片1')
  })

  it('封面失败退化为渐变，空列表隐藏', async () => {
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await wrapper.get('.hero-bg').trigger('error')
    expect(wrapper.find('.hero-bg').exists()).toBe(false)
    expect(wrapper.find('.home-hero').exists()).toBe(true)
    wrapper.unmount()
    mocks.fetchDoubanSubjects.mockResolvedValue([])
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('reduced-motion 下不自动切换', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as MediaQueryList)
    wrapper = mount(HomeHeroCarousel)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(12000)
    expect(wrapper.text()).toContain('影片1')
  })
})
