
/**
 * useAudioSearchHistoryStore 单元测试 —— 关键词历史增删去重 + 上限。
 *
 * 与 music-search-history 同款契约：add() 去重 + 移到队首，超 MAX_HISTORY=10 截断。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAudioSearchHistoryStore } from './audio-search-history'

beforeEach(() => setActivePinia(createPinia()))

describe('useAudioSearchHistoryStore', () => {
  it('空 keyword 不入栈', () => {
    const s = useAudioSearchHistoryStore()
    s.add('')
    s.add('   ')
    expect(s.history).toEqual([])
  })

  it('add 把关键词加到队首', () => {
    const s = useAudioSearchHistoryStore()
    s.add('赘婿')
    s.add('仙逆')
    expect(s.history).toEqual(['仙逆', '赘婿'])
  })

  it('重复 add 把已存在的移到队首（去重 + 顺序刷新）', () => {
    const s = useAudioSearchHistoryStore()
    s.add('赘婿')
    s.add('仙逆')
    s.add('蛊真人')
    s.add('赘婿')
    expect(s.history).toEqual(['赘婿', '蛊真人', '仙逆'])
  })

  it('keyword 自动 trim', () => {
    const s = useAudioSearchHistoryStore()
    s.add('  赘婿  ')
    expect(s.history).toEqual(['赘婿'])
  })

  it('超过 10 条截断队尾', () => {
    const s = useAudioSearchHistoryStore()
    for (let i = 0; i < 15; i++) s.add(`kw${i}`)
    expect(s.history).toHaveLength(10)
    // 最新添加的 kw14 在队首
    expect(s.history[0]).toBe('kw14')
    // 最早添加的 kw0~kw4 应被截掉
    expect(s.history).not.toContain('kw0')
    expect(s.history).not.toContain('kw4')
    expect(s.history).toContain('kw5')
  })

  it('remove 单条', () => {
    const s = useAudioSearchHistoryStore()
    s.add('a')
    s.add('b')
    s.add('c')
    s.remove('b')
    expect(s.history).toEqual(['c', 'a'])
  })

  it('remove 不存在的 keyword 是 noop', () => {
    const s = useAudioSearchHistoryStore()
    s.add('a')
    s.remove('zzz')
    expect(s.history).toEqual(['a'])
  })

  it('clear 全清', () => {
    const s = useAudioSearchHistoryStore()
    s.add('a')
    s.add('b')
    s.clear()
    expect(s.history).toEqual([])
  })
})
