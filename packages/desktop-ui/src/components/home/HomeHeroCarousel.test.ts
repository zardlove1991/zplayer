// @vitest-environment happy-dom
// Hero 轮播组件集成测试：真组件 + n-carousel（Naive UI，fade）+ 真 home-hero store。
// 2026-11-15 起轮播迁移 n-carousel：autoplay 计算属性承载五路暂停（悬停/聚焦/页面隐藏/
// KeepAlive deactivated/reduced-motion），n-carousel 内部 watchEffect(resetAutoplay) 响应翻转。
// happy-dom 无 ResizeObserver 与 transitionend：前者打桩、built-in Transition 全量 stub，
// 断言只看最终 DOM（当前片 = .n-carousel__slide--current）。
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
import { useHomeHeroStore } from '@/stores/home-hero'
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

class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  setActivePinia(createPinia())
  mocks.fetchDoubanSubjects.mockReset().mockResolvedValue(items)
  mocks.push.mockReset()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (documentHiddenDescriptor) Object.defineProperty(document, 'hidden', documentHiddenDescriptor)
  else Reflect.deleteProperty(document, 'hidden')
  vi.useRealTimers()
})

// happy-dom 没有 CSS 过渡，built-in Transition 的出入场时机不可测——stub 掉看最终 DOM。
const STUBS = { global: { stubs: { transition: true } } }

function setCombos(store: ReturnType<typeof useHomeHeroStore>, combos: Array<{ type: 'movie' | 'tv', tag: string }>) {
  store.combos = combos
}

/** fade 模式所有 slide 常驻 DOM，当前片才带 --current 类——断言只认它。 */
function currentSlide() {
  return wrapper!.get('.n-carousel__slide--current')
}

describe('HomeHeroCarousel', () => {
  it('配置驱动：默认两组合并行加载，按组合顺序铺片轮转', async () => {
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenCalledWith('movie', '热门')
    expect(mocks.fetchDoubanSubjects).toHaveBeenCalledWith('tv', '热门')
    // 每组合取前 5 条 → 2 × 5 = 10 片
    expect(wrapper.findAll('.n-carousel__dot')).toHaveLength(10)
    expect(currentSlide().text()).toContain('豆瓣 · 电影 · 热门')
    expect(currentSlide().text()).toContain('影片1')
    await vi.advanceTimersByTimeAsync(6000)
    expect(currentSlide().text()).toContain('影片2')
    // 悬停暂停
    await wrapper.trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(12000)
    expect(currentSlide().text()).toContain('影片2')
  })

  it('开关关闭时不发请求不渲染，重开恢复', async () => {
    const store = useHomeHeroStore()
    store.enabled = false
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).not.toHaveBeenCalled()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
    store.enabled = true
    await flushPromises()
    expect(mocks.fetchDoubanSubjects).toHaveBeenCalled()
    expect(wrapper.find('.home-hero').exists()).toBe(true)
  })

  it('组合清空时隐藏', async () => {
    const store = useHomeHeroStore()
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(true)
    setCombos(store, [])
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('单组合失败部分降级，全部失败整块隐藏', async () => {
    mocks.fetchDoubanSubjects.mockImplementation((type: string) =>
      type === 'movie' ? Promise.reject(new Error('频控')) : Promise.resolve(items))
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(wrapper.findAll('.n-carousel__dot')).toHaveLength(5)
    expect(currentSlide().text()).toContain('豆瓣 · 剧集 · 热门')
    wrapper.unmount()

    mocks.fetchDoubanSubjects.mockRejectedValue(new Error('频控'))
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('配置变更触发重载，旧轮晚到结果不覆盖', async () => {
    let resolveStale!: (value: typeof items) => void
    const stale = new Promise<typeof items>((resolve) => { resolveStale = resolve })
    mocks.fetchDoubanSubjects.mockImplementationOnce(() => stale).mockResolvedValue(items)
    const store = useHomeHeroStore()
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    // 首轮 movie 挂起（Promise.all 整轮未决）→ 改配置触发新一轮
    setCombos(store, [{ type: 'movie', tag: '豆瓣高分' }])
    await flushPromises()
    expect(currentSlide().text()).toContain('影片1')
    resolveStale(items)
    await flushPromises()
    expect(currentSlide().text()).toContain('影片1')
  })

  it('只有悬停暂停轮播：圆点跳转、聚焦与页面隐藏都照转', async () => {
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    // 10 片 = 电影 5 + 剧集 5；点第 7 片（剧集组第 2 条）
    await wrapper.findAll('.n-carousel__dot')[6]!.trigger('click')
    expect(currentSlide().text()).toContain('豆瓣 · 剧集 · 热门')
    expect(currentSlide().text()).toContain('影片2')
    // 聚焦不暂停（focusin 曾是静默冻结源）
    await wrapper.trigger('focusin')
    await vi.advanceTimersByTimeAsync(6000)
    expect(currentSlide().text()).toContain('影片3')
    // 页面隐藏不暂停（Windows 遮挡即 document.hidden=true；节流由 Chromium 兜底）
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(6000)
    expect(currentSlide().text()).toContain('影片4')
    hidden.mockRestore()
  })

  it('点击查找片源进入跨源搜索', async () => {
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    await wrapper.get('.hero-search').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith('/search?q=%E5%BD%B1%E7%89%871')
  })

  it('KeepAlive deactivated 期间不轮播，激活后保留原项', async () => {
    const show = ref(true)
    const Host = defineComponent({
      components: { HomeHeroCarousel },
      setup: () => ({ show }),
      template: '<KeepAlive><HomeHeroCarousel v-if="show" /></KeepAlive>',
    })
    wrapper = mount(Host, STUBS)
    await flushPromises()
    show.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(12000)
    show.value = true
    await nextTick()
    await flushPromises()
    expect(currentSlide().text()).toContain('影片1')
  })

  it('封面失败退化为渐变，组合清空整块隐藏', async () => {
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    // 懒图窗口挂 slide 0/1 两张图；失败后当前片回退渐变底
    await currentSlide().get('.hero-bg').trigger('error')
    expect(currentSlide().find('.hero-bg').exists()).toBe(false)
    expect(wrapper.find('.home-hero').exists()).toBe(true)
    wrapper.unmount()
    setCombos(useHomeHeroStore(), [])
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    expect(wrapper.find('.home-hero').exists()).toBe(false)
  })

  it('reduced-motion 只去动画不停轮播', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as MediaQueryList)
    wrapper = mount(HomeHeroCarousel, STUBS)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(12000)
    expect(currentSlide().text()).toContain('影片3')
  })
})
