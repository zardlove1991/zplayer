// @vitest-environment happy-dom
// 音乐顶栏搜索字段回归：400ms 自动搜索只在 /music/search 宿主页执行——
// 库页等宿主页 searcher=goSearch（导航语义），逐键停顿自动跳页会打断输入（2026-11-15 真机回归）。
// Enter 与联想点击不受路由门控（宿主页靠它们显式触发）。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({ push: vi.fn(), searcher: vi.fn() }))

vi.mock('@zplayer/shared/music', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/music')>()
  // netease suggest 在测试环境零网络：adapter 探测为空 → 字段内 fetcher 兜底空联想
  return { ...actual, getMusicAdapter: () => undefined }
})

const route = reactive({ path: '/music', query: {} })
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push }),
    useRoute: () => route,
  }
})

import MusicSearchField from './MusicSearchField.vue'
import { useMusicSearchTrigger } from '@/composables/useMusicSearchTrigger'

let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  mocks.push.mockReset()
  mocks.searcher.mockReset()
  route.path = '/music'
  const bus = useMusicSearchTrigger()
  bus.keyword.value = ''
  bus.hasSubmitted.value = false
  bus.registerSearcher(mocks.searcher)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
  useMusicSearchTrigger().registerSearcher(null)
})

it('库页输入不自动搜索（防抖被路由门控），Enter 显式触发', async () => {
  wrapper = mount(MusicSearchField)
  await wrapper.get('input').setValue('如果我变成回忆')
  await vi.advanceTimersByTimeAsync(400)

  expect(mocks.searcher).not.toHaveBeenCalled()

  await wrapper.get('input').trigger('keydown', { key: 'Enter' })
  expect(mocks.searcher).toHaveBeenCalledTimes(1)
})

it('搜索页输入停顿 400ms 自动搜索', async () => {
  route.path = '/music/search'
  wrapper = mount(MusicSearchField)
  await wrapper.get('input').setValue('遮天')
  await vi.advanceTimersByTimeAsync(400)

  expect(mocks.searcher).toHaveBeenCalledTimes(1)
})
