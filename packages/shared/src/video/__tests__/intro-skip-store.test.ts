import { beforeEach, describe, expect, it } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useIntroSkipStore } from '../stores/intro-skip'

describe('intro-skip store（spec §4.2）', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('setAniskip 新建条目并惰性按集写入', () => {
    const s = useIntroSkipStore()
    const ok = s.setAniskip('咒术回战|s1', 40748, 1, { op: { start: 0, end: 90 }, fetchedAt: 1 })
    expect(ok).toBe(true)
    s.setAniskip('咒术回战|s1', 40748, 2, { ed: { start: 1300, end: 1390 }, fetchedAt: 2 })
    const item = s.getSkip('咒术回战|s1')!
    expect(item.malId).toBe(40748)
    expect(item.episodes![1].op).toEqual({ start: 0, end: 90 })
    expect(item.episodes![2].op).toBeUndefined()
    expect(item.episodes![2].ed).toEqual({ start: 1300, end: 1390 })
  })

  it('malId 保险丝：同 key 不同 malId 拒绝覆盖', () => {
    const s = useIntroSkipStore()
    s.setAniskip('进击的巨人|s1', 16498, 1, { op: { start: 0, end: 90 }, fetchedAt: 1 })
    const ok = s.setAniskip('进击的巨人|s1', 99999, 1, { op: { start: 0, end: 60 }, fetchedAt: 2 })
    expect(ok).toBe(false)
    // 先到数据保留
    expect(s.getSkip('进击的巨人|s1')!.malId).toBe(16498)
    expect(s.getSkip('进击的巨人|s1')!.episodes![1].op!.end).toBe(90)
  })

  it('malId 一致时正常覆盖集数据', () => {
    const s = useIntroSkipStore()
    s.setAniskip('a|s1', 1, 1, { fetchedAt: 1 })
    const ok = s.setAniskip('a|s1', 1, 1, { op: { start: 0, end: 88 }, fetchedAt: 2 })
    expect(ok).toBe(true)
    expect(s.getSkip('a|s1')!.episodes![1].op!.end).toBe(88)
  })

  it('setBehavior 部分更新：只学片尾不清 head，只学片头不清 tail', () => {
    const s = useIntroSkipStore()
    s.setBehavior('b|s1', 85) // 点片头按钮
    s.setBehavior('b|s1', undefined, 500) // 之后点片尾按钮
    const item = s.getSkip('b|s1')!
    expect(item.head).toBe(85)
    expect(item.tail).toBe(500)
  })

  it('removeSkip / clearSkips', () => {
    const s = useIntroSkipStore()
    s.setBehavior('c|s1', 90)
    s.removeSkip('c|s1')
    expect(s.getSkip('c|s1')).toBeNull()
    s.setBehavior('d|s1', 90)
    s.clearSkips()
    expect(s.items).toHaveLength(0)
  })
})
