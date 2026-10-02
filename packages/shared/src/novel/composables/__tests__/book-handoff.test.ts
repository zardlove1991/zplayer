/**
 * keyed book-handoff 单元测试（2026-10 收编）。
 *
 * 覆盖：键一致性（与 novelMergeKey 对齐，含归一化命中）、peek 不清除、
 * take 清除、无效 sources 过滤、不存在的键返回 null、覆盖写入与不同书互不覆盖。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { novelMergeKey } from '../../adapters/match'
import { peekBookHandoff, setBookHandoff, takeBookHandoff } from '../book-handoff'
import type { NovelSearchResult } from '../../adapters/types'

function mkSource(site: string, bookId: string): NovelSearchResult {
  return { site, bookId, title: '斗破苍穹', author: '天蚕土豆', url: `http://${site}/${bookId}` }
}

beforeEach(() => {
  // 模块级 Map 跨用例共享：每个用例前清场（用不存在的键 take 一次即可全清的替代——直接用唯一键更稳）
  takeBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))
  takeBookHandoff(novelMergeKey('元尊', '天蚕土豆'))
  takeBookHandoff(novelMergeKey('', ''))
})

describe('book-handoff 键一致性（novelMergeKey 对齐）', () => {
  it('写入后用同一 novelMergeKey 键 peek 命中', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    const entry = peekBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))
    expect(entry).not.toBeNull()
    expect(entry!.title).toBe('斗破苍穹')
    expect(entry!.sources).toHaveLength(1)
  })

  it('归一化命中：前后空白 / 大小写差异由 novelMergeKey 折叠（与聚合搜索分组同键）', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    // 旧实现是 title/author 字符串全等，这类输入匹配不上；keyed 后同书必命中
    const entry = peekBookHandoff(novelMergeKey(' 斗破苍穹 ', ' 天蚕土豆 '))
    expect(entry).not.toBeNull()
  })

  it('不同书互不覆盖（键控语义，区别于旧单槽）', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    setBookHandoff({ title: '元尊', author: '天蚕土豆', sources: [mkSource('b', '2')] })
    expect(peekBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))!.sources[0]!.site).toBe('a')
    expect(peekBookHandoff(novelMergeKey('元尊', '天蚕土豆'))!.sources[0]!.site).toBe('b')
  })

  it('同键重复写入以最新为准（覆盖语义）', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('c', '3')] })
    const entry = peekBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))
    expect(entry!.sources).toHaveLength(1)
    expect(entry!.sources[0]!.bookId).toBe('3')
  })
})

describe('book-handoff peek / take 语义', () => {
  it('peek 非破坏性：可重复读（详情页反复进 / lookupBook 兜底重复读）', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    const key = novelMergeKey('斗破苍穹', '天蚕土豆')
    expect(peekBookHandoff(key)).not.toBeNull()
    expect(peekBookHandoff(key)).not.toBeNull() // peek 不清除
  })

  it('take 读后即清：后续 take / peek 返回 null（移动端消费型语义）', () => {
    setBookHandoff({ title: '斗破苍穹', author: '天蚕土豆', sources: [mkSource('a', '1')] })
    const key = novelMergeKey('斗破苍穹', '天蚕土豆')
    expect(takeBookHandoff(key)).not.toBeNull()
    expect(takeBookHandoff(key)).toBeNull()
    expect(peekBookHandoff(key)).toBeNull()
  })

  it('不存在的键：peek / take 都返回 null', () => {
    expect(peekBookHandoff(novelMergeKey('不存在的书', '无名'))).toBeNull()
    expect(takeBookHandoff(novelMergeKey('不存在的书', '无名'))).toBeNull()
  })

  it('空 title + 空 author 也是合法键（:: ），不与有值书混淆', () => {
    setBookHandoff({ title: '', author: '', sources: [mkSource('a', '1')] })
    expect(peekBookHandoff(novelMergeKey('', ''))).not.toBeNull()
    expect(peekBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))).toBeNull()
  })
})

describe('book-handoff 写入过滤', () => {
  it('无效 sources 过滤：缺 bookId / 缺 site / null 条目不写入', () => {
    setBookHandoff({
      title: '斗破苍穹',
      author: '天蚕土豆',
      sources: [
        mkSource('a', '1'), // 有效
        { site: 'b', title: '无 bookId' } as unknown as NovelSearchResult, // 缺 bookId
        { bookId: '3', title: '无 site' } as unknown as NovelSearchResult, // 缺 site
        null as unknown as NovelSearchResult,
      ],
    })
    const entry = peekBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))
    expect(entry!.sources).toHaveLength(1)
    expect(entry!.sources[0]!.site).toBe('a')
  })

  it('未传 sources 写入为空数组；undefined / null 入参安全忽略', () => {
    setBookHandoff({ title: '元尊', author: '天蚕土豆' })
    expect(peekBookHandoff(novelMergeKey('元尊', '天蚕土豆'))!.sources).toEqual([])

    setBookHandoff(undefined as unknown as { title?: string })
    expect(peekBookHandoff(novelMergeKey('元尊', '天蚕土豆'))!.title).toBe('元尊') // 未被冲掉
  })

  it('透传元数据（coverUrl/score/tags 等）随整本书对象保留', () => {
    setBookHandoff({
      title: '斗破苍穹',
      author: '天蚕土豆',
      coverUrl: 'http://img/1.jpg',
      score: '8.5',
      tags: ['玄幻'],
      sources: [mkSource('a', '1')],
    })
    const entry = takeBookHandoff(novelMergeKey('斗破苍穹', '天蚕土豆'))
    expect(entry!.coverUrl).toBe('http://img/1.jpg')
    expect(entry!.score).toBe('8.5')
    expect(entry!.tags).toEqual(['玄幻'])
  })
})
