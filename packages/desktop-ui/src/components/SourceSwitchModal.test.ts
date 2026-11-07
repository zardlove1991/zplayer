// @vitest-environment happy-dom
// SourceSwitchModal 组件集成测试：真组件 + mock 的 useSourceSwitch（对齐 useSourceSwitchPanel.test.ts 的 partial mock 模式）。
// teleport stub 让 NModal 内容内联渲染，DOM 断言可行。
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { candidateKey, type SourceSwitchCandidate } from '@zplayer/shared/video'

const mocks = vi.hoisted(() => ({
  searchAlternatives: vi.fn(),
  measureCandidates: vi.fn(),
}))

vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    useSourceSwitch: () => ({
      searchAlternatives: mocks.searchAlternatives,
      measureCandidates: mocks.measureCandidates,
      loadSwitchTarget: vi.fn(),
    }),
  }
})

import SourceSwitchModal from './SourceSwitchModal.vue'

const CAND: SourceSwitchCandidate = {
  siteId: 's1',
  siteName: 'A 站',
  video: { id: 'v1', name: '测试片' },
  score: 100,
}

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined

function mountModal() {
  return mount(SourceSwitchModal, {
    props: {
      filmName: '测试片',
      currentSiteId: 'cur',
      switching: false,
    },
    global: {
      plugins: [pinia],
      stubs: { teleport: true },
    },
  })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  mocks.searchAlternatives.mockReset()
  mocks.measureCandidates.mockReset()
})
afterEach(() => {
  if (wrapper) wrapper.unmount()
  wrapper = undefined
})

describe('SourceSwitchModal', () => {
  it('渲染三阶段：搜索落行 → 测速 → done，行内展示站点/片名/测速 ms', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: true, ms: 120, episodes: 12 }]]))
    const w = mountModal()
    await flushPromises()
    expect(w.find('.source-row').exists()).toBe(true)
    expect(w.text()).toContain('A 站')
    expect(w.text()).toContain('测试片')
    expect(w.text()).toContain('120ms')
    expect(w.text()).toContain('1/1 可用')
  })

  it('点击行 → emit select（候选 + 测速结论）', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: true, ms: 120, episodes: 12 }]]))
    const w = mountModal()
    await flushPromises()
    await w.find('.source-row').trigger('click')
    expect(w.emitted('select')).toBeTruthy()
    const [cand, measure] = w.emitted('select')![0]!
    expect((cand as SourceSwitchCandidate).siteId).toBe('s1')
    expect((measure as any)?.ms).toBe(120)
  })

  it('搜索空结果 → 空态文案', async () => {
    mocks.searchAlternatives.mockResolvedValue([])
    const w = mountModal()
    await flushPromises()
    expect(w.text()).toContain('其他站点没有搜到同款资源')
  })

  it('unmount 触发 dispose：在途测速 signal 被中止', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockImplementation((_c: unknown, opts: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        if (!opts?.signal || opts.signal.aborted) return resolve(new Map())
        opts.signal.addEventListener('abort', () => resolve(new Map()))
      }))
    const w = mountModal()
    await flushPromises()
    await vi.waitFor(() => expect(mocks.measureCandidates).toHaveBeenCalled())
    const signal = (mocks.measureCandidates.mock.calls[0]![1] as { signal: AbortSignal }).signal
    expect(signal.aborted).toBe(false)
    w.unmount()
    wrapper = undefined
    expect(signal.aborted).toBe(true)
  })
})

