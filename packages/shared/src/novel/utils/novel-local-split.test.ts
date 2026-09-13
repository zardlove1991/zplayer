import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import {
  normalizeLocalNovelText, splitLocalNovelChapters, parseLocalNovelFileName,
} from './novel-local-split'
import { localNovelAdapter } from '../adapters/sites/local'
import { buildLocalNovelImport, LOCAL_NOVEL_SITE } from './novel-local-import'
import {
  useNovelLocalBooksStore, setNovelLocalTextLoader,
  setNovelLocalPlatformIO, importLocalNovelFromPicker,
} from '../stores/novel-local-books'

const sample = [
  '书的开头简介行',
  '第一章 风起',
  '正文一A',
  '正文一B',
  '第二章 云涌',
  '正文二',
  '第三章（终）',
  '正文三',
].join('\n')

describe('normalizeLocalNovelText', () => {
  it('去 BOM、CRLF 归一、去行尾空白', () => {
    const raw = '\ufeff第一行\r\n第二行  \r第三行\n'
    expect(normalizeLocalNovelText(raw)).toBe('第一行\n第二行\n第三行\n')
  })
})

describe('splitLocalNovelChapters', () => {
  it('按「第X章」标题行切分，偏移能还原各章正文；首章并入前言', () => {
    const text = normalizeLocalNovelText(sample)
    const slices = splitLocalNovelChapters(text)
    expect(slices.map(s => s.title)).toEqual(['第一章 风起', '第二章 云涌', '第三章（终）'])
    expect(slices.map(s => s.id)).toEqual(['1', '2', '3'])
    // 首章 start=0：楔子/简介等前言内容并入第一章（含标题行），不丢
    expect(slices[0]!.start).toBe(0)
    expect(text.slice(slices[0]!.start, slices[0]!.end)).toBe('书的开头简介行\n第一章 风起\n正文一A\n正文一B\n')
    expect(text.slice(slices[1]!.start, slices[1]!.end)).toBe('正文二\n')
    expect(text.slice(slices[2]!.start, slices[2]!.end)).toBe('正文三')
  })

  it('无章节标记的整本退化为单章「全文」', () => {
    const text = '就是一段没有章节结构的文本\n第二行'
    const slices = splitLocalNovelChapters(text)
    expect(slices).toHaveLength(1)
    expect(slices[0]!.title).toBe('全文')
    expect(slices[0]!.start).toBe(0)
    expect(slices[0]!.end).toBe(text.length)
  })

  it('正文中的「第三章」引用行不误切（不在行首或带长尾文）', () => {
    const text = '第一章 起点\n他在第三章里说过这句话\n第一章末尾\n第二章 继续\n正文'
    const slices = splitLocalNovelChapters(text)
    expect(slices.map(s => s.title)).toEqual(['第一章 起点', '第二章 继续'])
    expect(text.slice(slices[0]!.start, slices[0]!.end)).toContain('第三章里说过')
  })

  it('「第三章 风云初动」式带空格标题可识别；全角逗号分隔可识别；空行跳过', () => {
    const text = '第一章\n\n正文甲\n\n第 二 章  空格标题\n\n正文乙\n\n第三章，风云初动\n\n正文丙'
    const slices = splitLocalNovelChapters(text)
    expect(slices.map(s => s.title)).toEqual(['第一章', '第 二 章  空格标题', '第三章，风云初动'])
  })
})

describe('parseLocalNovelFileName', () => {
  it('书名-作者 / 书名_作者 / 书名（作者）', () => {
    expect(parseLocalNovelFileName('斗破苍穹-天蚕土豆.txt')).toEqual({ title: '斗破苍穹', author: '天蚕土豆' })
    expect(parseLocalNovelFileName('诡秘之主_爱潜水的乌贼.TXT')).toEqual({ title: '诡秘之主', author: '爱潜水的乌贼' })
    expect(parseLocalNovelFileName('凡人修仙传（忘语）.txt')).toEqual({ title: '凡人修仙传', author: '忘语' })
  })

  it('无作者信息时 author 为空；扩展名剥离', () => {
    expect(parseLocalNovelFileName('某某小说.txt')).toEqual({ title: '某某小说', author: '' })
    expect(parseLocalNovelFileName('.txt')).toEqual({ title: '未命名', author: '' })
  })
})

describe('buildLocalNovelImport + LocalNovelAdapter', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('导入后 adapter 可取详情与章节正文；同内容重导幂等', async () => {
    const first = buildLocalNovelImport('测试书-作者甲.txt', sample)
    expect(first.duplicated).toBe(false)
    expect(first.meta.title).toBe('测试书')
    expect(first.meta.author).toBe('作者甲')
    expect(first.meta.chapters).toHaveLength(3)

    const store = useNovelLocalBooksStore()
    expect(store.getBook(first.meta.bookId)).toBeTruthy()

    const again = buildLocalNovelImport('换个名字.txt', sample)
    expect(again.duplicated).toBe(true)
    expect(again.meta.bookId).toBe(first.meta.bookId)

    const detail = await localNovelAdapter.getBookDetail!(first.meta.bookId)
    expect(detail.site).toBe(LOCAL_NOVEL_SITE)
    expect(detail.title).toBe('测试书')
    expect(detail.chapters).toHaveLength(3)

    // 文本经注入 loader 提供（模拟平台层已持久化）
    setNovelLocalTextLoader(async (bookId) => {
      expect(bookId).toBe(first.meta.bookId)
      return normalizeLocalNovelText(sample)
    })
    const content = await localNovelAdapter.getChapterContent!(first.meta.bookId, '2')
    expect(content).toBe('正文二')
  })

  it('空内容导入抛错；文本丢失时章节读取报语义化错误', async () => {
    expect(() => buildLocalNovelImport('空.txt', '   \n  ')).toThrow('文件内容为空')

    buildLocalNovelImport('有书.txt', sample)
    setNovelLocalTextLoader(async () => '')
    await expect(localNovelAdapter.getChapterContent!(useNovelLocalBooksStore().books[Object.keys(useNovelLocalBooksStore().books)[0]]!.bookId, '1'))
      .rejects.toThrow('本地书文件丢失')
  })
})

// ─── importLocalNovelFromPicker 编排 ────────────────────────

describe('importLocalNovelFromPicker 编排', () => {
  let savedTexts: Record<string, string>
  let saveCalls: number
  let failSave: boolean

  beforeEach(() => {
    setActivePinia(createPinia())
    savedTexts = {}
    saveCalls = 0
    failSave = false
    setNovelLocalTextLoader(async bookId => savedTexts[bookId] || '')
    setNovelLocalPlatformIO({
      pickFile: async () => ({ fileName: '测试书-作者甲.txt', text: sample }),
      saveText: async (bookId, text) => {
        if (failSave) throw new Error('磁盘已满')
        saveCalls++
        savedTexts[bookId] = text
      },
      deleteText: async (bookId) => {
        delete savedTexts[bookId]
      },
    })
  })

  it('导入成功上书架；同内容重导走 duplicate 且不重写全文', async () => {
    const first = await importLocalNovelFromPicker()
    expect(first.status).toBe('imported')
    expect(first.meta!.chapters).toHaveLength(3)
    expect(saveCalls).toBe(1)

    const { useNovelBookshelfStore } = await import('../stores/novel-bookshelf')
    expect(useNovelBookshelfStore().isBookmarked('local', first.meta!.bookId)).toBe(true)

    const second = await importLocalNovelFromPicker()
    expect(second.status).toBe('duplicate')
    expect(second.meta!.bookId).toBe(first.meta!.bookId)
    expect(saveCalls).toBe(1) // 重导不重写
  })

  it('saveText 失败回滚新导入的索引，不误删已有旧书', async () => {
    const first = await importLocalNovelFromPicker()
    expect(first.status).toBe('imported')

    // 模拟换了个文件名但内容不同、saveText 失败
    setNovelLocalPlatformIO({
      pickFile: async () => ({ fileName: '另一本.txt', text: '第一章 另一本\n正文' }),
      saveText: async () => { throw new Error('磁盘已满') },
      deleteText: async () => {},
    })
    const second = await importLocalNovelFromPicker()
    expect(second.status).toBe('canceled')
    expect(second.error).toContain('磁盘已满')
    // 已有旧书的索引完好
    expect(useNovelLocalBooksStore().getBook(first.meta!.bookId)).toBeTruthy()
  })
})
