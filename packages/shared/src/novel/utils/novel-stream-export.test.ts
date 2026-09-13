import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { exportNovelToTxt, encodeUtf8, concatBytes, fetchNovelChapters } from './novel-txt-export'
import { exportNovelToHtml } from './novel-html-export'
import { createZipStored, type ZipEntry, buildEpubContainerXml, buildEpubOpf, buildEpubNav, chapterXhtml, epubChapterId, EPUB_CSS, paragraphsToEpubHtml } from './novel-epub-export'
import { createNovelStreamWriter, type NovelStreamWriterMeta } from './novel-stream-export'
import type { INovelAdapter, NovelBook, NovelChapter } from '../adapters/types'

// legacy 全量版与流式版各自调 new Date()（导出时间行 / zip 时间戳），
// 固定系统时钟消除跨秒 flaky，让逐字节对比成立
beforeAll(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T12:00:00'))
})
afterAll(() => {
  vi.useRealTimers()
})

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

const meta: NovelStreamWriterMeta = {
  title: book.title,
  author: book.author,
  sourceName: '测试书源',
  chapters: book.chapters,
}

/** 抓取全本并喂给 writer，按序拼出完整字节（含 patch 原位回填） */
async function assemble(
  format: 'txt' | 'txt-gbk' | 'epub' | 'html',
  adapter: INovelAdapter,
  theBook: NovelBook = book,
): Promise<{ data: Uint8Array, writer: ReturnType<typeof createNovelStreamWriter> }> {
  const writer = createNovelStreamWriter(format, { ...meta, chapters: theBook.chapters })
  const parts: Uint8Array[] = [writer.open()]
  const stats = { exported: 0, failed: 0 }
  await fetchNovelChapters(adapter, theBook.bookId, theBook.chapters, {
    onSlot: (slot, index) => {
      parts.push(writer.writeSlot(slot, index))
      if ('error' in slot) stats.failed++
      else stats.exported++
    },
  })
  const fin = writer.finish({ exported: stats.exported, failed: stats.failed })
  parts.push(fin.tail)
  let data = concatBytes(parts)
  if (fin.patch) data = applyPatch(data, fin.patch)
  return { data, writer }
}

function applyPatch(data: Uint8Array, patch: { offset: number, data: Uint8Array }): Uint8Array {
  const out = new Uint8Array(data)
  out.set(patch.data, patch.offset)
  return out
}

/** 空白归一化：统计行回填用空格补位到预留宽度（HTML 下落在 </div> 前），与 legacy 无补位等价 */
function normSpaces(s: string): string {
  return s.split('\n').map(l => l.replace(/ +</g, '<').trimEnd()).join('\n')
}

// ─── TXT ────────────────────────────────────────────────────

describe('TXT 流式 writer', () => {
  it('与 exportNovelToTxt 全量文本一致（含失败章；仅统计行补位空格差异）', async () => {
    const contents = { c1: '第一段\n\n第二段', c2: new Error('网络错误') as Error, c3: '第三段内容' }
    const legacy = await exportNovelToTxt(makeAdapter(contents), book)
    const { data } = await assemble('txt', makeAdapter(contents))
    expect(normSpaces(new TextDecoder().decode(data))).toBe(normSpaces(legacy.text))
  })

  it('gbk 编码下与 legacy 字节一致', async () => {
    const contents = { c1: '第一段', c2: new Error('挂了') as Error, c3: '第三段内容' }
    const legacy = await exportNovelToTxt(makeAdapter(contents), book, { encoding: 'gbk' })
    const { data, writer } = await assemble('txt-gbk', makeAdapter(contents))
    expect(normSpaces(new TextDecoder('gbk').decode(data))).toBe(normSpaces(new TextDecoder('gbk').decode(legacy.bytes)))
    expect(writer.bytes).toBe(data.length)
  })

  it('patch.offset 指向统计行，回填后统计正确', async () => {
    const contents = { c1: '第一段', c2: new Error('挂了') as Error, c3: '第三段内容' }
    const { data } = await assemble('txt', makeAdapter(contents))
    const text = new TextDecoder().decode(data)
    expect(text).toContain('成功 2 / 失败 1')
    expect(text).not.toContain('      /') // 占位空格已被回填覆盖
  })

  it('全成功书与 legacy 一致（统计行统一为括号形式，零失败也输出成功/失败数）', async () => {
    const contents = { c1: '第一段', c2: '第二段内容', c3: '第三段内容' }
    const legacy = await exportNovelToTxt(makeAdapter(contents), book)
    const { data } = await assemble('txt', makeAdapter(contents))
    expect(normSpaces(new TextDecoder().decode(data))).toBe(normSpaces(legacy.text))
    expect(legacy.text).toContain('成功 3 / 失败 0')
  })

  it('writer.bytes/chars 统计正确', async () => {
    const contents = { c1: '第一段', c2: '第二段内容', c3: '第三段内容' }
    const { writer } = await assemble('txt', makeAdapter(contents))
    expect(writer.chars).toBe(('第一段' + '第二段内容' + '第三段内容').length)
    expect(writer.bytes).toBeGreaterThan(0)
  })
})

// ─── HTML ───────────────────────────────────────────────────

describe('HTML 流式 writer', () => {
  it('与 exportNovelToHtml 全量文本一致（仅统计行补位空格差异）', async () => {
    const contents = { c1: '第一段\n\n第二段', c2: new Error('网络错误') as Error, c3: '第三段内容' }
    const legacy = await exportNovelToHtml(makeAdapter(contents), book)
    const { data } = await assemble('html', makeAdapter(contents))
    expect(normSpaces(new TextDecoder().decode(data))).toBe(normSpaces(legacy.html))
  })

  it('TOC 在正文之前，统计行回填正确，文档闭合', async () => {
    const contents = { c1: '第一段', c2: '第二段内容', c3: '第三段内容' }
    const { data } = await assemble('html', makeAdapter(contents))
    const html = new TextDecoder().decode(data)
    expect(html.indexOf('<nav class="toc">')).toBeGreaterThan(-1)
    expect(html.indexOf('<nav class="toc">')).toBeLessThan(html.indexOf('<h2 id="chapter-1">'))
    expect(html).toContain('成功 3 / 失败 0')
    expect(html.trimEnd().endsWith('</html>')).toBe(true)
  })
})

// ─── EPUB ───────────────────────────────────────────────────

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}
function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
}

interface ParsedEntry { name: string, crc: number, data: Uint8Array }

/** 顺序解析 stored zip 的本地条目（忽略时间戳差异，按 name/crc/data 对比） */
function parseZipLocals(bytes: Uint8Array): ParsedEntry[] {
  const entries: ParsedEntry[] = []
  let offset = 0
  while (offset + 30 <= bytes.length && readU32(bytes, offset) === 0x04034b50) {
    const method = readU16(bytes, offset + 8)
    if (method !== 0) break
    const crc = readU32(bytes, offset + 14)
    const size = readU32(bytes, offset + 22)
    const nameLen = readU16(bytes, offset + 26)
    const extraLen = readU16(bytes, offset + 28)
    const nameStart = offset + 30
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen))
    const dataStart = nameStart + nameLen + extraLen
    entries.push({ name, crc, data: bytes.subarray(dataStart, dataStart + size) })
    offset = dataStart + size
  }
  return entries
}

describe('EPUB 流式 writer', () => {
  it('与 createZipStored 同 entries 的结构一致（name/crc/data 逐项相等）', async () => {
    const contents: Record<string, string> = { c1: '第一段\n\n第二段', c2: '第二段内容', c3: '第三段内容' }
    const { data } = await assemble('epub', makeAdapter(contents))

    // 等价 entries 手工构建（与 writer open/writeSlot 相同规则）
    const chapterEntries: ZipEntry[] = book.chapters.map((c, i) => ({
      name: `OEBPS/${epubChapterId(i)}.xhtml`,
      data: encodeUtf8(chapterXhtml(c.title, paragraphsToEpubHtml(contents[c.id] ?? ''))),
    }))
    const entries: ZipEntry[] = [
      { name: 'mimetype', data: encodeUtf8('application/epub+zip') },
      { name: 'META-INF/container.xml', data: encodeUtf8(buildEpubContainerXml()) },
      { name: 'OEBPS/content.opf', data: encodeUtf8(buildEpubOpf({ title: book.title, author: book.author || '', chapterCount: book.chapters.length })) },
      { name: 'OEBPS/nav.xhtml', data: encodeUtf8(buildEpubNav({ title: book.title, chapterTitles: book.chapters.map((c, i) => c.title || `第${i + 1} 章`) })) },
      { name: 'OEBPS/style.css', data: encodeUtf8(EPUB_CSS) },
      ...chapterEntries,
    ]
    const reference = parseZipLocals(createZipStored(entries))
    const got = parseZipLocals(data)

    expect(got.map(e => e.name)).toEqual(reference.map(e => e.name))
    // content.opf 含随机 uuid（每次构建必然不同），排除出逐字节对比，单独断言结构
    const comparable = (e: ParsedEntry) => e.name !== 'OEBPS/content.opf'
    expect(got.filter(comparable).map(e => e.crc)).toEqual(reference.filter(comparable).map(e => e.crc))
    expect(got.filter(comparable).map(e => Array.from(e.data)))
      .toEqual(reference.filter(comparable).map(e => Array.from(e.data)))
    const opf = new TextDecoder().decode(got.find(e => e.name === 'OEBPS/content.opf')!.data)
    expect(opf).toContain('<itemref idref="chapter-0001"/>')
    expect(opf).toContain('<itemref idref="chapter-0003"/>')
    // mimetype 必须是 zip 第一项
    expect(got[0]!.name).toBe('mimetype')
  })

  it('取消场景：只写部分章节时 finish 仍产出合法 zip（EOCD 计数正确）', async () => {
    const writer = createNovelStreamWriter('epub', meta)
    const parts: Uint8Array[] = [writer.open()]
    const adapter = makeAdapter({ c1: '第一段', c2: '第二段内容', c3: '第三段内容' })
    // 模拟中途取消：只写前 2 章
    const slots = await fetchNovelChapters(adapter, book.bookId, book.chapters.slice(0, 2), {})
    slots.slots.forEach((slot, i) => parts.push(writer.writeSlot(slot, i)))
    const fin = writer.finish({ exported: 2, failed: 0 })
    parts.push(fin.tail)
    const data = concatBytes(parts)

    const entries = parseZipLocals(data)
    expect(entries).toHaveLength(7) // mimetype + container + opf + nav + css + 2 章
    const eocdOffset = data.length - 22
    expect(readU32(data, eocdOffset)).toBe(0x06054b50)
    expect(readU16(data, eocdOffset + 10)).toBe(7)
  })

  it('失败章写入占位段落', async () => {
    const contents = { c1: '第一段', c2: new Error('挂了') as Error, c3: '第三段内容' }
    const { data } = await assemble('epub', makeAdapter(contents))
    const entries = parseZipLocals(data)
    const chapter2 = entries.find(e => e.name === 'OEBPS/chapter-0002.xhtml')
    expect(chapter2).toBeTruthy()
    expect(new TextDecoder().decode(chapter2!.data)).toContain('【本章抓取失败】')
  })
})
