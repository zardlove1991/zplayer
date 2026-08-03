import { describe, it, expect } from 'vitest'
import { normalizeNovelKey, pickBestMatch, novelMergeKey } from './match'
import type { NovelSearchResult } from './types'

const mk = (o: Partial<NovelSearchResult>): NovelSearchResult => ({
  site: 'x', bookId: '1', title: '', author: '', ...o,
})

describe('normalizeNovelKey', () => {
  it('trim + lowercase + 折叠空白', () => {
    expect(normalizeNovelKey('  斗破 苍穹  ')).toBe('斗破 苍穹')
    expect(normalizeNovelKey('Harry Potter')).toBe('harry potter')
    expect(normalizeNovelKey(null)).toBe('')
  })
})

describe('novelMergeKey', () => {
  it('跨源合并键', () => {
    expect(novelMergeKey('斗破苍穹', '天蚕土豆')).toBe('斗破苍穹::天蚕土豆')
  })
})

describe('pickBestMatch', () => {
  const cands = [
    mk({ title: '斗破苍穹', author: '天蚕土豆' }),
    mk({ title: '斗破苍穹之无上神域', author: '天蚕土豆' }),
    mk({ title: '凡人修仙传', author: '忘语' }),
  ]
  it('4 级优先级：精确双匹配优先', () => {
    const r = pickBestMatch(cands, '斗破苍穹', '天蚕土豆')
    expect(r?.title).toBe('斗破苍穹')
  })
  it('标题包含 + 作者精确其次', () => {
    const r = pickBestMatch(cands, '斗破', '天蚕土豆')
    expect(r?.title).toBe('斗破苍穹')
  })
  it('无匹配返回 null', () => {
    expect(pickBestMatch(cands, '不存在', '谁')).toBeNull()
  })
})