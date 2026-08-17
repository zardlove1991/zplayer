import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useNovelExportStore, NOVEL_EXPORT_MAX_RECORDS, NOVEL_EXPORT_KIND_LABELS, formatNovelExportBytes, type NovelExportRecord } from './novel-export'

function makeInput(over: Partial<NovelExportRecord> = {}) {
  return {
    site: 'sourceB',
    sourceName: '飞速中文',
    bookId: 'b1',
    title: '测试书',
    author: '作者',
    kind: 'app' as const,
    fileName: '测试书.txt',
    savedPath: '_doc/novels/测试书.txt',
    bytes: 1024,
    chars: 500,
    chapterTotal: 10,
    chapterExported: 9,
    chapterFailed: 1,
    ...over,
  }
}

describe('novel-export store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('addRecord 后最新记录在最前，字段完整', () => {
    const s = useNovelExportStore()
    const r = s.addRecord(makeInput())
    expect(s.count).toBe(1)
    expect(s.sortedRecords[0].id).toBe(r.id)
    expect(s.sortedRecords[0].savedPath).toBe('_doc/novels/测试书.txt')
    expect(s.sortedRecords[0].createdAt).toBeGreaterThan(0)
  })

  it('按 createdAt 倒序排列（即使乱序写入）', () => {
    const s = useNovelExportStore()
    vi.setSystemTime(1000)
    s.addRecord(makeInput())
    vi.setSystemTime(3000)
    s.addRecord(makeInput())
    vi.setSystemTime(2000)
    s.addRecord(makeInput())
    expect(s.sortedRecords.map(r => r.createdAt)).toEqual([3000, 2000, 1000])
  })

  it('removeRecord / clearRecords', () => {
    const s = useNovelExportStore()
    const r1 = s.addRecord(makeInput())
    const r2 = s.addRecord(makeInput({ title: '第二本' }))
    s.removeRecord(r1.id)
    expect(s.count).toBe(1)
    expect(s.sortedRecords[0].id).toBe(r2.id)
    s.clearRecords()
    expect(s.count).toBe(0)
  })

  it('超过上限自动丢弃最旧记录', () => {
    const s = useNovelExportStore()
    for (let i = 0; i < NOVEL_EXPORT_MAX_RECORDS + 5; i++) {
      s.addRecord(makeInput({ title: `书${i}` }))
    }
    expect(s.count).toBe(NOVEL_EXPORT_MAX_RECORDS)
    // 最新一条一定在
    expect(s.sortedRecords[0].title).toBe(`书${NOVEL_EXPORT_MAX_RECORDS + 4}`)
    // 最旧被丢弃
    expect(s.sortedRecords.some(r => r.title === '书0')).toBe(false)
  })
})

describe('NOVEL_EXPORT_KIND_LABELS / formatNovelExportBytes', () => {
  it('三种导出落点都有显示名', () => {
    expect(NOVEL_EXPORT_KIND_LABELS.h5).toBe('H5 下载')
    expect(NOVEL_EXPORT_KIND_LABELS.app).toBe('App 文档')
    expect(NOVEL_EXPORT_KIND_LABELS.desktop).toBe('桌面另存')
  })

  it('文件大小格式化', () => {
    expect(formatNovelExportBytes(0)).toBe('0 B')
    expect(formatNovelExportBytes(512)).toBe('512 B')
    expect(formatNovelExportBytes(2048)).toBe('2.0 KB')
    expect(formatNovelExportBytes(3 * 1024 * 1024)).toBe('3.00 MB')
  })
})
