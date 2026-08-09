import { describe, it, expect } from 'vitest'
import { exportNovelToHtml } from './novel-html-export'
import { sanitizeFileName } from './novel-txt-export'
import type { INovelAdapter, NovelBook, NovelChapter } from '../adapters/types'

function makeChapter(id: string, title: string, content: string): NovelChapter {
  return { id, title, url: `https://example.com/chapter/${id}.html` }
}

function makeAdapter(contents: Record<string, string | Error>): INovelAdapter {
  return {
    key: 'test',
    name: '测试书源',
    capabilities: { search: false, detail: false, read: true, rank: false, category: false },
    async getChapterContent(_bookId: string, chapterId: string): Promise<string> {
      const v = contents[chapterId]
      if (v instanceof Error) throw v
      if (v === undefined) throw new Error('未知章节')
      return v
    },
  }
}

const book: NovelBook = {
  site: 'test',
  bookId: 'book-1',
  title: '测试之书',
  author: '作者甲',
  chapters: [
    makeChapter('c1', '第一章', '第一段\n\n第二段'),
    makeChapter('c2', '第二章', '第二段内容'),
    makeChapter('c3', '第三章', '第三段内容'),
  ],
}

describe('exportNovelToHtml', () => {
  it('输出完整 HTML：书名/作者/来源/目录/章节正文', async () => {
    const adapter = makeAdapter({ c1: '第一段\n\n第二段', c2: '第二段内容', c3: '第三段内容' })
    const res = await exportNovelToHtml(adapter, book)
    expect(res.exported).toBe(3)
    expect(res.failed).toBe(0)
    expect(res.html).toContain('<title>测试之书</title>')
    expect(res.html).toContain('作者：作者甲')
    expect(res.html).toContain('测试书源')
    expect(res.html).toContain('id="chapter-1"')
    expect(res.html).toContain('第一章')
    expect(res.html).toContain('<p>第一段</p>\n<p>第二段</p>')
    expect(res.fileName).toBe('测试之书.html')
    expect(res.bytes.length).toBeGreaterThan(0)
    expect(res.chars).toBeGreaterThan(0)
  })

  it('失败章节保留占位且不中断整本', async () => {
    const adapter = makeAdapter({ c1: '第一段', c2: new Error('网络错误'), c3: '第三段内容' })
    const res = await exportNovelToHtml(adapter, book)
    expect(res.exported).toBe(2)
    expect(res.failed).toBe(1)
    expect(res.html).toContain('【本章抓取失败】')
    expect(res.html).toContain('第二章')
    expect(res.html).toContain('第三章')
  })

  it('HTML 特殊字符被转义', async () => {
    const adapter = makeAdapter({ c1: '正文 <b>加粗</b> & 引号"测试"', c2: 'x', c3: 'y' })
    const res = await exportNovelToHtml(adapter, book)
    expect(res.html).not.toContain('<b>加粗</b>')
    expect(res.html).toContain('&lt;b&gt;加粗&lt;/b&gt;')
    expect(res.html).toContain('&amp;')
  })

  it('空章节显示占位', async () => {
    const adapter = makeAdapter({ c1: '   ', c2: 'x', c3: 'y' })
    const res = await exportNovelToHtml(adapter, book)
    expect(res.html).toContain('【本章内容为空】')
  })

  it('不支持正文时抛出', async () => {
    const adapter: INovelAdapter = {
      key: 'no-read',
      name: '只排行',
      capabilities: { search: false, detail: false, read: false, rank: true, category: false },
    }
    await expect(exportNovelToHtml(adapter, book)).rejects.toThrow('不支持导出')
  })

  it('sanitizeFileName 复用于文件名', () => {
    expect(sanitizeFileName('a/b\c:d*e?f"g<h>i|j')).toBe('abcdefghij')
  })
})
