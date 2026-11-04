import { describe, expect, it } from 'vitest'
import { selectCacheEvictions, type CacheMaintenanceItem } from './cache-maintenance'
import { isComicCacheMeta, isNovelCacheMeta } from './cache/types'

const now = Date.parse('2026-08-19T10:00:00+08:00')
const day = 24 * 60 * 60 * 1000

function item(o: Partial<CacheMaintenanceItem> & Pick<CacheMaintenanceItem, 'key'>): CacheMaintenanceItem {
  return {
    mediaType: 'comic',
    site: 'site',
    id: 'book',
    chapterId: 'chapter',
    bookKey: 'site:book',
    bytes: 10,
    updatedAt: now,
    ...o,
  }
}

describe('selectCacheEvictions', () => {
  it('TTL 清理过期章节但保留下载中的书', () => {
    const fresh = item({ key: 'fresh' })
    const stale = item({
      key: 'stale',
      lastAccessedAt: now - 31 * day,
    })
    const active = item({
      key: 'active',
      bookKey: 'site:downloading',
      lastAccessedAt: now - 31 * day,
    })

    const result = selectCacheEvictions(
      [fresh, stale, active],
      { ttlDays: 30, maxBytes: 0 },
      new Set(['comic:site:downloading']),
      now,
    )
    expect(result).toEqual([stale])
  })

  it('LRU 从最久未访问开始清理到容量上限', () => {
    const oldest = item({ key: 'oldest', bytes: 30, lastAccessedAt: now - 3 * day })
    const middle = item({ key: 'middle', bytes: 30, lastAccessedAt: now - 2 * day })
    const newest = item({ key: 'newest', bytes: 30, lastAccessedAt: now - day })

    const result = selectCacheEvictions(
      [newest, middle, oldest],
      { ttlDays: 0, maxBytes: 50 },
      new Set(),
      now,
    )
    expect(result).toEqual([oldest, middle])
  })

  it('TTL 和容量都关闭时不清理', () => {
    const stale = item({ key: 'stale', lastAccessedAt: now - 100 * day })
    expect(selectCacheEvictions([stale], { ttlDays: 0, maxBytes: 0 }, new Set(), now)).toEqual([])
  })
})

describe('reading cache meta guards', () => {
  it('拒绝缺少身份字段的小说 / 漫画 meta', () => {
    expect(isNovelCacheMeta({ mediaType: 'novel', updatedAt: Date.now() })).toBe(false)
    expect(isComicCacheMeta({ mediaType: 'comic', updatedAt: Date.now() })).toBe(false)
  })

  it('接受身份完整的小说 / 漫画 meta', () => {
    expect(isNovelCacheMeta({
      mediaType: 'novel',
      site: 'sourceA',
      bookId: 'b1',
      chapterId: 'c1',
      updatedAt: Date.now(),
    })).toBe(true)
    expect(isComicCacheMeta({
      mediaType: 'comic',
      site: 'copymanga',
      comicId: 'b1',
      chapterId: 'c1',
      updatedAt: Date.now(),
    })).toBe(true)
  })
})
