// 渐进式选优器假时钟逐拍测试：searchOne 注入 + vi.useFakeTimers，宽限窗/死线/信箱唤醒
// 全部确定性地逐拍驱动（此前这些时序只能靠 mock adapter 的真实时序碰巧覆盖）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Site } from '@zplayer/shared/video'
import { createProgressiveSearch } from '../background/progressive-search'
import type { SearchHit } from '../shared/messages'

const site = (id: string): Site => ({ id, name: id, url: `https://${id}.example.com/api`, type: 't1', enabled: true })
const hit = (siteId: string, name: string, videoId = 'v1'): SearchHit => ({
  siteId,
  siteName: siteId,
  video: { id: videoId, name, pic: '', year: '', last: '' },
})

type Deferred = { promise: Promise<SearchHit[]>, resolve: (v: SearchHit[]) => void }
function deferred(): Deferred {
  let resolve!: (v: SearchHit[]) => void
  return { promise: new Promise(r => resolve = r), resolve: v => resolve(v) }
}

describe('createProgressiveSearch（假时钟逐拍）', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('精确命中（满分）跳过宽限窗立即就绪', async () => {
    const d = deferred()
    const ps = createProgressiveSearch([site('a')], '测试连续剧', {
      deadlineMs: 5000,
      searchOne: () => d.promise,
    })
    const fv = ps.firstViable()
    d.resolve([hit('a', '测试连续剧')])
    await vi.advanceTimersByTimeAsync(0)
    await fv // 满分命中：未走 700ms 宽限即就绪
    expect(ps.candidates[0]).toMatchObject({ siteId: 'a', score: 100 })
    ps.destroy()
  })

  it('非精确命中走 700ms 宽限：宽限内更优源到位则按分数开试', async () => {
    const d1 = deferred()
    const d2 = deferred()
    const ps = createProgressiveSearch([site('fast'), site('slow')], '测试连续剧', {
      deadlineMs: 5000,
      searchOne: s => (s.id === 'fast' ? d1.promise : d2.promise),
    })
    const fv = ps.firstViable()
    d1.resolve([hit('fast', '测试连续剧之风云再起')]) // 包含匹配（非精确）→ 走宽限
    await vi.advanceTimersByTimeAsync(300)
    d2.resolve([hit('slow', '测试连续剧')]) // 宽限内满分源到位
    await vi.advanceTimersByTimeAsync(400) // 宽限窗结束
    await fv
    expect(ps.candidates[0].siteId).toBe('slow') // 满分源排到第一
    ps.destroy()
  })

  it('死线只丢该源：慢源永不 resolve，快源结果存活且 timedOut 如实', async () => {
    const ps = createProgressiveSearch([site('fast'), site('slow')], '测试连续剧', {
      deadlineMs: 5000,
      searchOne: s => (s.id === 'fast'
        ? Promise.resolve([hit('fast', '测试连续剧')])
        : new Promise<SearchHit[]>(() => {})),
    })
    const fv = ps.firstViable()
    await vi.advanceTimersByTimeAsync(5000)
    await fv
    expect(ps.timedOut).toBe(true)
    expect(ps.searchOver).toBe(true)
    expect(ps.candidates.map(c => c.siteId)).toEqual(['fast'])
    ps.destroy()
  })

  it('waitForNew：尝试期间新源落定会唤醒（不再空转）', async () => {
    const d1 = deferred()
    const d2 = deferred()
    const ps = createProgressiveSearch([site('a'), site('b')], '测试连续剧', {
      deadlineMs: 5000,
      searchOne: s => (s.id === 'a' ? d1.promise : d2.promise),
    })
    d1.resolve([hit('a', '测试连续剧', 'v-a')])
    await ps.firstViable()
    // a 已入队；此时 takeNext 取到 a，模拟 tried 之后的第二轮（无候选可试 → waitForNew）
    const tried = new Set(['a|v-a'])
    const wait = ps.waitForNew()
    d2.resolve([hit('b', '测试连续剧', 'v-b')])
    await vi.advanceTimersByTimeAsync(0)
    await wait // 新候选信号唤醒
    expect(ps.takeNext(tried)?.siteId).toBe('b')
    ps.destroy()
  })

  it('destroy 后停止广播；onCandidates 只在列表增长时触发', async () => {
    const d = deferred()
    const seen: number[] = []
    const ps = createProgressiveSearch([site('a')], '测试连续剧', {
      deadlineMs: 5000,
      searchOne: () => d.promise,
      onCandidates: c => seen.push(c.length),
    })
    d.resolve([hit('a', '测试连续剧')])
    await vi.advanceTimersByTimeAsync(0)
    ps.destroy()
    expect(seen).toEqual([1]) // 只广播一次；destroy 后无增量
    d.resolve([hit('a', '测试连续剧', 'v2')]) // 迟到结果（模拟死线后落定）
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1])
  })

  it('hitCount 含被 0 分过滤的原始条数（失败文案如实报数）', async () => {
    const d = deferred()
    const ps = createProgressiveSearch([site('a')], '完全无关词', {
      deadlineMs: 5000,
      searchOne: () => Promise.resolve([hit('a', '毫不相关的剧名')]),
    })
    await vi.advanceTimersByTimeAsync(0)
    await ps.firstViable
    expect(ps.hitCount).toBe(1)
    expect(ps.candidates).toHaveLength(0) // 0 分被过滤
    ps.destroy()
  })
})
