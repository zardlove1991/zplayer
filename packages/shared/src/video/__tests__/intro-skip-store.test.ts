import { beforeEach, describe, expect, it } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useIntroSkipStore } from '../stores/intro-skip'

describe('intro-skip store（番级手动标记）', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('setBehavior 新建条目', () => {
    const s = useIntroSkipStore()
    s.setBehavior('咒术回战|s1', 90)
    const item = s.getSkip('咒术回战|s1')!
    expect(item.head).toBe(90)
    expect(item.tail).toBeUndefined()
  })

  it('setBehavior 部分更新：先标片尾再标片头互不清除', () => {
    const s = useIntroSkipStore()
    s.setBehavior('b|s1', 85)
    s.setBehavior('b|s1', undefined, 500)
    const item = s.getSkip('b|s1')!
    expect(item.head).toBe(85)
    expect(item.tail).toBe(500)
  })

  it('重复标记覆盖同侧、保留另一侧', () => {
    const s = useIntroSkipStore()
    s.setBehavior('c|s1', 85, 500)
    s.setBehavior('c|s1', 95)
    const item = s.getSkip('c|s1')!
    expect(item.head).toBe(95)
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
