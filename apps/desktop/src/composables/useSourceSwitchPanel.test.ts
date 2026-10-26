// 换源面板编排单测（批次 C，审查 R1 修复的锁定）：dispose 中止主轮 + 单源重测在途。
// partial mock：useSourceSwitch 打桩，纯函数与 quality 用真实实现。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useVideoQualityStore, type SourceSwitchCandidate } from '@zplayer/shared/video'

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

import { useSourceSwitchPanel } from './useSourceSwitchPanel'

const CAND: SourceSwitchCandidate = {
  siteId: 's1',
  siteName: 'A 站',
  video: { id: 'v1', name: '测试片' },
  score: 100,
}

beforeEach(() => {
  setActivePinia(createPinia())
  mocks.searchAlternatives.mockReset()
  mocks.measureCandidates.mockReset()
})

describe('useSourceSwitchPanel dispose 契约（审查 R1）', () => {
  it('测速在途时 dispose：主轮 signal 被 abort', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    // measure 挂起直到 signal abort（模拟慢源），abort 后返回空 map
    mocks.measureCandidates.mockImplementation((_c: unknown, opts: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        if (!opts?.signal || opts.signal.aborted) return resolve(new Map())
        opts.signal.addEventListener('abort', () => resolve(new Map()))
      }))
    const panel = useSourceSwitchPanel(() => ({ filmName: '测试片', currentSiteId: 'cur' }))

    const runP = panel.run()
    await vi.waitFor(() => expect(mocks.measureCandidates).toHaveBeenCalled())
    const signal = (mocks.measureCandidates.mock.calls[0]![1] as { signal: AbortSignal }).signal
    expect(signal.aborted).toBe(false)

    panel.dispose()
    expect(signal.aborted).toBe(true)
    await runP
  })

  it('单源重测在途时 dispose：局部 controller 一并被中止（不只主轮）', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockImplementation((cands: SourceSwitchCandidate[]) =>
      Promise.resolve(new Map(cands.map(c => [`s1|v1`, { ok: true, ms: 100, episodes: 3 } as const]))))
    const panel = useSourceSwitchPanel(() => ({ filmName: '测试片', currentSiteId: 'cur' }))

    await panel.run()
    expect(panel.phase.value).toBe('done')
    // 画质探测直链短路（playUrl undefined → unknown entry），不依赖网络

    // 第二次 measure（retest）挂起等 abort
    mocks.measureCandidates.mockImplementationOnce((_c: unknown, opts: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        if (!opts?.signal || opts.signal.aborted) return resolve(new Map())
        opts.signal.addEventListener('abort', () => resolve(new Map()))
      }))
    const row = panel.rows.value[0]!
    const retestP = panel.retest(row)
    await vi.waitFor(() => expect(mocks.measureCandidates).toHaveBeenCalledTimes(2))
    const retestSignal = (mocks.measureCandidates.mock.calls[1]![1] as { signal: AbortSignal }).signal

    panel.dispose()
    expect(retestSignal.aborted).toBe(true)
    await retestP
    expect(panel.retestingKey.value).toBe('')
  })
})

describe('useSourceSwitchPanel retryQuality 缓存不污染', () => {
  it('无可探地址（测速失败/未测）不写「未知」长结论——30 天 TTL 会饿死后续批量重探', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: false, error: '超时' }]]))
    const panel = useSourceSwitchPanel(() => ({ filmName: '测试片', currentSiteId: 'cur' }))
    await panel.run()

    const store = useVideoQualityStore()
    store.record('s1', 'v1', { from: 'probe', error: 'HTTP 403', timestamp: Date.now() })
    await panel.retryQuality(panel.rows.value[0]!)
    // 无 playUrl 的 retry 是 no-op：失败结论原样保留，不被「未知」占位顶掉
    expect(store.get('s1', 'v1')?.error).toBe('HTTP 403')
  })

  it('在途中止不落库：「已中止」不是探测结论，不覆盖既有结论', async () => {
    mocks.searchAlternatives.mockResolvedValue([CAND])
    mocks.measureCandidates.mockResolvedValue(new Map([['s1|v1', { ok: false, error: '超时' }]]))
    const panel = useSourceSwitchPanel(() => ({ filmName: '测试片', currentSiteId: 'cur' }))
    await panel.run()

    const store = useVideoQualityStore()
    store.record('s1', 'v1', { from: 'probe', error: 'HTTP 403', timestamp: Date.now() })
    // 行上有可探地址（直链 mp4 让 probeQualityEntry 同步短路「未知」，不发网络请求），
    // 模拟「先前测速成功过、重测失败」的行：retry 探的是 measure.playUrl
    const row = panel.rows.value[0]!
    row.measure = { ok: true, ms: 100, episodes: 3, playUrl: 'https://cdn.example.com/a.mp4' }

    const p = panel.retryQuality(row)
    panel.dispose() // 关面板：主轮 signal 中止在途 retry
    await p
    expect(store.get('s1', 'v1')?.error).toBe('HTTP 403') // 未被中止结论覆盖
  })
})
