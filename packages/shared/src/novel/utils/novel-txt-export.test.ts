import { describe, it, expect, vi } from 'vitest'
import { exportNovelToTxt, sanitizeFileName, utf8ByteLength, encodeNovelText, encodeUtf8, fetchNovelChapterTextByAdapter, MAX_CHAPTER_PAGES } from './novel-txt-export'
import type { INovelAdapter, NovelBook, NovelChapter } from '../adapters/types'

function makeChapter(id: string, title: string, content: string): NovelChapter {
  return { id, title, url: `https://example.com/chapter/${id}.html` }
}

function makeAdapter(contents: Record<string, string | Error>, delay = 0): INovelAdapter {
  return {
    key: 'test',
    name: '测试书源',
    capabilities: { search: false, detail: false, read: true, rank: false, category: false },
    async getChapterContent(_bookId: string, chapterId: string): Promise<string> {
      if (delay) await new Promise(res => setTimeout(res, delay))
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

describe('exportNovelToTxt', () => {
  it('成功导出全部章节，输出含书名/作者/来源/章节标题与正文', async () => {
    const adapter = makeAdapter({
      c1: '第一段\n\n第二段',
      c2: '第二段内容',
      c3: '第三段内容',
    })
    const res = await exportNovelToTxt(adapter, book)
    expect(res.exported).toBe(3)
    expect(res.failed).toBe(0)
    expect(res.text).toContain('测试之书')
    expect(res.text).toContain('作者：作者甲')
    expect(res.text).toContain('来源：测试书源')
    expect(res.text).toContain('第一章')
    expect(res.text).toContain('第一段')
    expect(res.text).toContain('第二段内容')
    expect(res.text).toContain('第三章')
    // 章节顺序保持目录顺序
    const i1 = res.text.indexOf('第一章')
    const i2 = res.text.indexOf('第二章')
    const i3 = res.text.indexOf('第三章')
    expect(i1).toBeGreaterThan(-1)
    expect(i2).toBeGreaterThan(i1)
    expect(i3).toBeGreaterThan(i2)
  })

  it('单章失败不中断，输出占位并在结果返回明细', async () => {
    const adapter = makeAdapter({
      c1: '第一段',
      c2: new Error('网络错误'),
      c3: '第三段内容',
    })
    const res = await exportNovelToTxt(adapter, book)
    expect(res.exported).toBe(2)
    expect(res.failed).toBe(1)
    expect(res.failedChapters).toHaveLength(1)
    expect(res.failedChapters[0].title).toBe('第二章')
    expect(res.failedChapters[0].error).toContain('网络错误')
    expect(res.text).toContain('【本章抓取失败】')
  })

  it('并发数不超过 concurrency 上限', async () => {
    let active = 0
    let maxActive = 0
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_b, chapterId) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(res => setTimeout(res, 20))
        active--
        return `内容-${chapterId}`
      },
    }
    await exportNovelToTxt(adapter, book, { concurrency: 2 })
    expect(maxActive).toBeLessThanOrEqual(2)
  })

  it('onProgress 按成功章数上报', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' })
    const progress = vi.fn()
    await exportNovelToTxt(adapter, book, { onProgress: progress })
    expect(progress).toHaveBeenCalledTimes(3)
    expect(progress.mock.calls[2]?.[0]).toBe(3)
    expect(progress.mock.calls[2]?.[1]).toBe(3)
  })

  it('onChapter 每章回调一次，可用于流式写文件', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' })
    const onChapter = vi.fn()
    await exportNovelToTxt(adapter, book, { onChapter })
    expect(onChapter).toHaveBeenCalledTimes(3)
    expect(onChapter.mock.calls[0]?.[0]?.id).toBe('c1')
  })

  it('失败后重试成功（retries）', async () => {
    let calls = 0
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_b, chapterId) {
        calls++
        if (chapterId === 'c2' && calls === 1) throw new Error('第一次失败')
        return 'ok'
      },
    }
    const res = await exportNovelToTxt(adapter, book, { retries: 1 })
    expect(res.failed).toBe(0)
    expect(res.exported).toBe(3)
  })

  it('AbortSignal 中止时抛错', async () => {
    const controller = new AbortController()
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' }, 30)
    controller.abort()
    await expect(exportNovelToTxt(adapter, book, { signal: controller.signal })).rejects.toThrow('已取消')
  })

  it('adapter 无 getChapterContent 时抛错', async () => {
    const adapter: INovelAdapter = {
      key: 'no-read',
      name: '只排行榜',
      capabilities: { search: false, detail: false, read: false, rank: true, category: false },
    }
    await expect(exportNovelToTxt(adapter, book)).rejects.toThrow('不支持导出')
  })

  it('无章节时抛错', async () => {
    const adapter = makeAdapter({})
    await expect(exportNovelToTxt(adapter, { ...book, chapters: [] })).rejects.toThrow('没有可导出的章节')
  })

  it('单章超时计入失败且不中断整本导出', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' }, 80)
    const res = await exportNovelToTxt(adapter, book, { chapterTimeout: 20, concurrency: 1 })
    expect(res.failed).toBe(3)
    expect(res.failedChapters[0]?.error).toContain('章节抓取超时')
    expect(res.text).toContain('【本章抓取失败】')
  })

  it('导出中途 abort 立即抛「已取消」', async () => {
    const controller = new AbortController()
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' }, 1000)
    const p = exportNovelToTxt(adapter, book, { signal: controller.signal, chapterTimeout: 5000, concurrency: 1 })
    await new Promise(res => setTimeout(res, 20))
    controller.abort()
    await expect(p).rejects.toThrow('已取消')
  })

  it('getChapterContent 透传 chapter.url', async () => {
    const urls: string[] = []
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_b, _c, url) {
        urls.push(url || '')
        return 'ok'
      },
    }
    await exportNovelToTxt(adapter, book, { concurrency: 1 })
    expect(urls).toEqual(book.chapters.map(c => c.url))
  })

  it('onProgress 在失败时也上报但 done 不增加', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: new Error('网络错误'), c3: 'c' })
    const progress = vi.fn()
    await exportNovelToTxt(adapter, book, { concurrency: 1, onProgress: progress })
    expect(progress).toHaveBeenCalledTimes(3)
    // c1 成功(1/3) → c2 失败(1/3) → c3 成功(2/3)
    expect(progress.mock.calls[0]?.[0]).toBe(1)
    expect(progress.mock.calls[1]?.[0]).toBe(1)
    expect(progress.mock.calls[2]?.[0]).toBe(2)
  })

  it('concurrency 超过上限时被夹到 8', async () => {
    let active = 0
    let maxActive = 0
    const chapters = Array.from({ length: 20 }, (_, i) => makeChapter('c' + i, '第' + i + '章', '内容' + i))
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_b, chapterId) {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(res => setTimeout(res, 5))
        active--
        return '内容-' + chapterId
      },
    }
    await exportNovelToTxt(adapter, { ...book, chapters }, { concurrency: 99 })
    expect(maxActive).toBeLessThanOrEqual(8)
    expect(maxActive).toBeGreaterThan(1)
  })
})

describe('sanitizeFileName', () => {
  it('去掉 Windows/Unix 非法字符', () => {
    expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('abcdefghij')
  })
  it('去除首尾空白并压缩连续空格', () => {
    expect(sanitizeFileName('  我的  小说  ')).toBe('我的 小说')
  })
  it('空值回退 novel', () => {
    expect(sanitizeFileName('')).toBe('novel')
    expect(sanitizeFileName('  ')).toBe('novel')
  })
  it('保留中文与 emoji，去掉非法字符', () => {
    expect(sanitizeFileName('测试:第1章?📖')).toBe('测试第1章📖')
  })
})

describe('encodeNovelText', () => {
  it('utf-8 编码与 encodeUtf8 一致', () => {
    const samples = ['hello world', '中文测试', '混合 mixed 123', 'emoji 🎉📚 测试']
    for (const t of samples) {
      expect(Array.from(encodeNovelText(t, 'utf-8'))).toEqual(Array.from(encodeUtf8(t)))
    }
  })

  it('gbk 中文按双字节编码，ASCII 单字节', () => {
    const bytes = encodeNovelText('中文abc', 'gbk')
    // 中文 GBK 双字节（首字节 0x81-0xfe），ASCII 单字节
    expect(bytes.length).toBe(4 + 3)
    expect(bytes[0]).toBeGreaterThan(0x80)
    expect(bytes[1]).toBeGreaterThan(0x3f)
    expect(bytes[4]).toBe(0x61)
  })

  it('gbk 换行保留 0x0a，无法表示字符替换为 ?', () => {
    const bytes = encodeNovelText('a\nb', 'gbk')
    expect(Array.from(bytes)).toEqual([0x61, 0x0a, 0x62])
    // emoji 不在 GBK 中 → 0x3f
    const withEmoji = encodeNovelText('a🎉b', 'gbk')
    expect(Array.from(withEmoji)).toEqual([0x61, 0x3f, 0x62])
  })

  it('gbk 编码结果可被 TextDecoder(gbk) 还原', () => {
    const dec = new TextDecoder('gbk')
    const text = '第一章 风起于青萍之末，测试 GBK 编码。'
    const bytes = encodeNovelText(text, 'gbk')
    expect(dec.decode(bytes)).toBe(text)
  })
})

describe('exportNovelToTxt encoding', () => {
  it('返回 bytes 与 encoding，默认 utf-8', async () => {
    const adapter = makeAdapter({ c1: '正文一', c2: '正文二', c3: '正文三' })
    const res = await exportNovelToTxt(adapter, book)
    expect(res.encoding).toBe('utf-8')
    expect(res.bytes).toBeInstanceOf(Uint8Array)
    expect(res.bytes.length).toBe(utf8ByteLength(res.text))
  })

  it('gbk 时 bytes 为 GBK 字节数', async () => {
    const adapter = makeAdapter({ c1: '正文一', c2: '正文二', c3: '正文三' })
    const res = await exportNovelToTxt(adapter, book, { encoding: 'gbk' })
    expect(res.encoding).toBe('gbk')
    const dec = new TextDecoder('gbk')
    // 导出的完整文本（含头部信息）可被 GBK 解码还原
    expect(dec.decode(res.bytes)).toBe(res.text)
  })
})

describe('utf8ByteLength', () => {
  it('ASCII / 中文 / 表情分别按 1/3/4 字节计算', () => {
    expect(utf8ByteLength('abc')).toBe(3)
    expect(utf8ByteLength('中文')).toBe(6)
    expect(utf8ByteLength('a中')).toBe(4)
    expect(utf8ByteLength('😀')).toBe(4) // 补充平面字符（代理对）
    expect(utf8ByteLength('')).toBe(0)
  })

  it('与 TextEncoder 结果一致', () => {
    const samples = ['hello world', '中文测试', '混合 mixed 123', 'emoji 😀🎉 测试']
    for (const s of samples) {
      expect(utf8ByteLength(s)).toBe(new TextEncoder().encode(s).length)
    }
  })
})

// ─── onSlot 有序槽位回调 ────────────────────────────────────

describe('fetchNovelChapters onSlot（有序槽位回调）', () => {
  it('乱序完成时仍按 index 严格递增触发，失败章也按序到达', async () => {
    // c2 立即成功、c1 延迟完成、c3 失败 —— 完成序为 2/1/3，onSlot 必须仍按 0,1,2 送达
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_bookId: string, chapterId: string): Promise<string> {
        if (chapterId === 'c2') return '第二'
        if (chapterId === 'c1') {
          await new Promise(res => setTimeout(res, 30))
          return '第一'
        }
        throw new Error('boom')
      },
    }
    const seen: Array<{ index: number, failed: boolean }> = []
    await exportNovelToTxt(adapter, book, {
      onSlot: (slot, index) => seen.push({ index, failed: 'error' in slot }),
    })
    expect(seen).toEqual([
      { index: 0, failed: false },
      { index: 1, failed: false },
      { index: 2, failed: true },
    ])
  })

  it('失败章不卡洞：首章失败后后续章仍按序送达', async () => {
    const adapter = makeAdapter({
      c1: new Error('挂了'),
      c2: '第二',
      c3: '第三',
    })
    const seen: Array<{ index: number, failed: boolean }> = []
    const res = await exportNovelToTxt(adapter, book, {
      onSlot: (slot, index) => seen.push({ index, failed: 'error' in slot }),
    })
    expect(seen).toEqual([
      { index: 0, failed: true },
      { index: 1, failed: false },
      { index: 2, failed: false },
    ])
    expect(res.failed).toBe(1)
  })
})

// ─── fetchNovelChapterTextByAdapter（分页探测统一） ──────────

describe('fetchNovelChapterTextByAdapter', () => {
  const chapter = makeChapter('c1', '第一章', 'x')

  function makePageAdapter(pages: ((page: number) => string) | null, totalPages?: number) {
    let calls = 0
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(): Promise<string> {
        return '整章内容'
      },
      async getChapterPage(_url: string, page: number): Promise<{ content: string, totalPages: number }> {
        calls++
        if (!pages) throw new Error('page fail')
        return { content: pages(page), totalPages: totalPages ?? 1 }
      },
    }
    return { adapter, getCalls: () => calls }
  }

  it('分页源按 totalPages 拼全各页', async () => {
    const { adapter } = makePageAdapter(page => `第${page}页`, 3)
    const text = await fetchNovelChapterTextByAdapter(adapter, 'book-1', chapter)
    expect(text).toBe('第1页\n第2页\n第3页')
  })

  it('第 1 页探测失败时回退整章接口', async () => {
    const { adapter } = makePageAdapter(null)
    const text = await fetchNovelChapterTextByAdapter(adapter, 'book-1', chapter)
    expect(text).toBe('整章内容')
  })

  it('章节无 url 时直接走整章接口，不发探测请求', async () => {
    const { adapter, getCalls } = makePageAdapter(page => `第${page}页`, 2)
    const text = await fetchNovelChapterTextByAdapter(adapter, 'book-1', { id: 'c1', title: '第一章' })
    expect(text).toBe('整章内容')
    expect(getCalls()).toBe(0)
  })

  it('adapter 无 getChapterPage 能力时行为与旧版一致', async () => {
    const adapter = makeAdapter({ c1: '整章内容' })
    const text = await fetchNovelChapterTextByAdapter(adapter, 'book-1', chapter)
    expect(text).toBe('整章内容')
  })

  it('totalPages 超过 MAX_CHAPTER_PAGES 时被钳制，不死循环', async () => {
    const { adapter, getCalls } = makePageAdapter(page => `第${page}页`, 5000)
    const text = await fetchNovelChapterTextByAdapter(adapter, 'book-1', chapter)
    expect(getCalls()).toBe(MAX_CHAPTER_PAGES)
    expect(text).toContain(`第${MAX_CHAPTER_PAGES}页`)
    expect(text).not.toContain('第501页')
  })

  it('中途页内容为空时抛「第 N 页获取失败」', async () => {
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(): Promise<string> {
        return '整章内容'
      },
      async getChapterPage(_url: string, page: number): Promise<{ content: string, totalPages: number }> {
        if (page === 2) return { content: '', totalPages: 3 }
        return { content: `第${page}页`, totalPages: 3 }
      },
    }
    await expect(fetchNovelChapterTextByAdapter(adapter, 'book-1', chapter)).rejects.toThrow('第 2 页获取失败')
  })

  it('exportNovelToTxt 经分页探测拿到完整长章（修复 >10 页截断）', async () => {
    const pages = Array.from({ length: 15 }, (_, i) => `段${i + 1}`)
    const adapter: INovelAdapter = {
      key: 'test',
      name: '测试书源',
      capabilities: { search: false, detail: false, read: true, rank: false, category: false },
      async getChapterContent(_bookId: string, chapterId: string): Promise<string> {
        // 模拟规则源 next-link 递归上限：只有前 10 页
        return pages.slice(0, 10).join('\n')
      },
      async getChapterPage(_url: string, page: number): Promise<{ content: string, totalPages: number }> {
        return { content: pages[page - 1]!, totalPages: pages.length }
      },
    }
    const single = { ...book, chapters: [makeChapter('c1', '第一章', 'x')] }
    const res = await exportNovelToTxt(adapter, single)
    expect(res.text).toContain('段15')
  })
})

