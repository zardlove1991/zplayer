/**
 * novel-history store 单元测试（spec §6.1 cases 7-9: migrateRecord）
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useNovelHistoryStore } from '../novel-history'

describe('novel-history migrateRecord', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 清空历史
    const store = useNovelHistoryStore()
    store.clearHistory()
  })

  function addEntry(store: ReturnType<typeof useNovelHistoryStore>, site: string, bookId: string, title = '测试书', author = '测试作者') {
    store.upsert({
      site,
      bookId,
      title,
      author,
      chapterId: 'ch1',
      chapterTitle: '第一章',
      chapterIndex: 0,
      totalChapters: 100,
    })
  }

  it('1. migrateRecord 旧 key → 新 key（新 key 不存在）', () => {
    const store = useNovelHistoryStore()
    addEntry(store, 'biquge1', '43/43715', '斗破苍穹', '天蚕土豆')

    store.migrateRecord('biquge1', '43/43715', 'fsshu', '275', {
      title: '斗破苍穹', author: '天蚕土豆',
    })

    // 旧 key 应被删除
    expect(store.getLastChapter('biquge1', '43/43715')).toBeNull()
    // 新 key 应存在
    const last = store.getLastChapter('fsshu', '275')
    expect(last).not.toBeNull()
    expect(last!.chapterTitle).toBe('第一章')
    // 记录应在最前
    expect(store.history[0].site).toBe('fsshu')
    expect(store.history[0].bookId).toBe('275')
  })

  it('2. migrateRecord 旧 key → 新 key（新 key 已存在，合并 chapterProgressMap）', () => {
    const store = useNovelHistoryStore()
    addEntry(store, 'biquge1', '43/43715', '斗破苍穹', '天蚕土豆')
    // 在新 key 先插一条已有记录
    store.upsert({
      site: 'fsshu',
      bookId: '275',
      title: '斗破苍穹（旧）',
      author: '天蚕土豆',
      chapterId: 'ch2',
      chapterTitle: '第二章',
      chapterIndex: 1,
      totalChapters: 100,
    })
    // 给旧记录加 chapterProgressMap
    store.saveChapterProgress('biquge1', '43/43715', 'ch1', 0.5)
    store.saveChapterProgress('fsshu', '275', 'ch2', 0.3)

    store.migrateRecord('biquge1', '43/43715', 'fsshu', '275', {
      title: '斗破苍穹（新）', author: '天蚕土豆',
    })

    // 旧 key 应被删除
    expect(store.getLastChapter('biquge1', '43/43715')).toBeNull()
    // 新 key：title 应为新 meta
    expect(store.history[0].title).toBe('斗破苍穹（新）')
    // chapterProgressMap 应合并
    const progress1 = store.getChapterProgress('fsshu', '275', 'ch1')
    expect(progress1).toBe(0.5) // 来自旧记录
    const progress2 = store.getChapterProgress('fsshu', '275', 'ch2')
    expect(progress2).toBe(0.3) // 原有，不覆盖
    // 去重：只有 1 条 fsshu:275
    const fsshuEntries = store.history.filter(h => h.id === 'fsshu:275')
    expect(fsshuEntries.length).toBe(1)
  })

  it('3. migrateRecord 旧记录不存在（幂等，不抛错）', () => {
    const store = useNovelHistoryStore()

    expect(() => {
      store.migrateRecord('nonexistent', '123', 'fsshu', '999', {
        title: '不存在', author: '无',
      })
    }).not.toThrow()

    // 新 key 不应被意外创建
    expect(store.getLastChapter('fsshu', '999')).toBeNull()
  })
})
