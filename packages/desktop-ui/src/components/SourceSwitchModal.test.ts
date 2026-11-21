// @vitest-environment happy-dom
// SourceSwitchModal 组件集成测试：真组件 + mock 的 useSourceSwitch 与 quality-probe；teleport stub 让 NModal 内容内联渲染。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { useVideoQualityStore, type CandidateMeasure, type SourceSwitchCandidate } from '@zplayer/shared/video'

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

// quality-probe 真实现会经平台 probeFetch 拉网络前缀，测试环境直接标不可用（面板跳过补探）。
vi.mock('../utils/quality-probe', () => ({
  isQualityProbeAvailable: () => false,
  probeQualityEntry: vi.fn(),
}))

import SourceSwitchModal from './SourceSwitchModal.vue'

const CAND: SourceSwitchCandidate = {
  siteId: 's1',
  siteName: 'A 站',
  video: { id: 'v1', name: '测试片' },
  score: 100,
}

const CAND_LOW: SourceSwitchCandidate = {
  siteId: 's2',
  siteName: 'B 站',
  video: { id: 'v2', name: '测试片 2' },
  score: 50,
}

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined

function mountModal(props: { episodeLabel?: string, switching?: boolean } = {}) {
  const w = mount(SourceSwitchModal, {
    props: {
      filmName: '测试片',
      currentSiteId: 'cur',
      switching: false,
      ...props,
    },
    global: {
      plugins: [pinia],
      stubs: { teleport: true },
    },
  })
  wrapper = w
  return w
}

/** 行序 = data-key 序（candidateKey 'siteId|vodId'）。 */
function rowKeys(w: ReturnType<typeof mount>): Array<string | undefined> {
  return w.findAll('.ssw-row').map(n => n.attributes('data-key'))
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
  it('渲染三阶段：搜索落行 → 测速 → done', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: true, ms: 120, episodes: 12 }]]))
    const w = mountModal({ episodeLabel: '第219集' })
    await flushPromises()
    expect(w.find('.ssw-row').exists()).toBe(true)
    // 站点徽章只渲染前两字（'A 站' → 'A '），完整站名挂在 title 上
    expect(w.find('.ssw-badge').attributes('title')).toBe('A 站')
    expect(w.text()).toContain('测试片')
    expect(w.text()).toContain('120ms')
    expect(w.text()).toContain('1 / 1 源可用')
    expect(w.text()).toContain('第219集')
    expect(w.text()).toContain('选集自动对齐')
    expect(w.text()).toContain('完全匹配')
    expect(w.find('.ssw-match.ok').exists()).toBe(true)
  })

  it('点击行 → emit select；点击切换按钮同样触发', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: true, ms: 120, episodes: 12 }]]))
    const w = mountModal()
    await flushPromises()
    await w.find('.ssw-row').trigger('click')
    expect(w.emitted('select')).toBeTruthy()
    const [cand, measure] = w.emitted('select')![0] as [SourceSwitchCandidate, CandidateMeasure | undefined]
    expect(cand.siteId).toBe('s1')
    expect(measure?.ms).toBe(120)
    // 清空后再点行内「切换」按钮，同样 emit select（测速结论随行带出）
    const prev = w.emitted('select')
    if (prev) prev.length = 0
    await w.find('.ssw-play').trigger('click')
    const again = w.emitted('select')!
    expect(again).toHaveLength(1)
    const [cand2, measure2] = again[0] as [SourceSwitchCandidate, CandidateMeasure | undefined]
    expect(cand2.siteId).toBe('s1')
    expect(measure2?.ms).toBe(120)
  })

  it('搜索空结果 → 空态文案', async () => {
    mocks.searchAlternatives.mockResolvedValue([])
    const w = mountModal()
    await flushPromises()
    expect(w.text()).toContain('其他站点没有搜到同款资源')
  })

  it('unmount 触发 dispose：在途测速 signal 被中止', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    // measure 挂起直到 signal abort（模拟慢源），abort 后返回空 map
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

  it('画质排序：画质模式把高分辨率排前，延迟模式按 ms 升序', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND, CAND_LOW])
    let resolveMeasure!: (m: Map<string, { ok: boolean, ms: number, episodes?: number }>) => void
    mocks.measureCandidates.mockImplementation(() => new Promise((r) => { resolveMeasure = r }))
    const w = mountModal()
    await flushPromises()
    // 画质结论走真实 store（不在 mock 面）：测速决出前先写缓存，行创建时刷新读取
    const q = useVideoQualityStore()
    q.record('s1', 'v1', { from: 'probe', height: 1080, timestamp: Date.now() })
    q.record('s2', 'v2', { from: 'probe', height: 480, timestamp: Date.now() })
    resolveMeasure(new Map([
      ['s1|v1', { ok: true, ms: 900 }],
      ['s2|v2', { ok: true, ms: 100 }],
    ]))
    await flushPromises()
    // 延迟模式（默认）：s2 100ms < s1 900ms
    expect(rowKeys(w)).toEqual(['s2|v2', 's1|v1'])
    // 切画质模式：s1 1080P > s2 480P
    await w.findAll('.ssw-seg button')[1]!.trigger('click')
    await flushPromises()
    expect(rowKeys(w)).toEqual(['s1|v1', 's2|v2'])
  })

  it('只看完全匹配过滤 + 计数文案', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND, CAND_LOW])
    mocks.measureCandidates.mockResolvedValue(new Map([
      ['s1|v1', { ok: true, ms: 100 }],
      ['s2|v2', { ok: true, ms: 100 }],
    ]))
    const w = mountModal()
    await flushPromises()
    expect(w.findAll('.ssw-row')).toHaveLength(2)
    expect(w.text()).toContain('共 2 个来源')
    await w.find('.ssw-filter input').setValue(true)
    expect(w.findAll('.ssw-row')).toHaveLength(1)
    expect(w.findAll('.ssw-row')[0]!.attributes('data-key')).toBe('s1|v1')
    expect(w.text()).toContain('共 1 个来源')
  })
})
