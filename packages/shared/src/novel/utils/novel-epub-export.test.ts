import { describe, it, expect } from 'vitest'
import { createZipStored, exportNovelToEpub, type ZipEntry } from './novel-epub-export'
import { encodeUtf8 } from './novel-txt-export'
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

// ─── 独立 zip 解析（仅测试用，不依赖被测实现） ──────────────

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
}

interface ParsedZipEntry {
  name: string
  method: number
  crc: number
  data: Uint8Array
}

/** 顺序解析本地文件头（stored zip） */
function parseZip(bytes: Uint8Array): ParsedZipEntry[] {
  const entries: ParsedZipEntry[] = []
  let offset = 0
  while (offset + 30 <= bytes.length) {
    if (readU32(bytes, offset) !== 0x04034b50) break
    const method = readU16(bytes, offset + 8)
    const crc = readU32(bytes, offset + 14)
    const csize = readU32(bytes, offset + 18)
    const nameLen = readU16(bytes, offset + 26)
    const extraLen = readU16(bytes, offset + 28)
    const name = new TextDecoder().decode(bytes.slice(offset + 30, offset + 30 + nameLen))
    const data = bytes.slice(offset + 30 + nameLen + extraLen, offset + 30 + nameLen + extraLen + csize)
    entries.push({ name, method, crc, data })
    offset += 30 + nameLen + extraLen + csize
  }
  return entries
}

/** 独立 CRC32（逐位实现，与被测的表驱动实现不同路径） */
function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    c ^= data[i]!
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  return (c ^ 0xffffffff) >>> 0
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

// ─── createZipStored / encodeUtf8 ───────────────────────────

describe('createZipStored', () => {
  it('生成合法 zip：PK 头 + 本地文件按序排列 + EOCD', () => {
    const entries: ZipEntry[] = [
      { name: 'mimetype', data: utf8('application/epub+zip') },
      { name: 'a.txt', data: utf8('hello 中文') },
    ]
    const bytes = createZipStored(entries)
    expect(bytes[0]).toBe(0x50) // P
    expect(bytes[1]).toBe(0x4b) // K
    expect(bytes[2]).toBe(0x03)
    expect(bytes[3]).toBe(0x04)
    const parsed = parseZip(bytes)
    expect(parsed.map(e => e.name)).toEqual(['mimetype', 'a.txt'])
    // EOCD 签名
    expect(readU32(bytes, bytes.length - 22)).toBe(0x06054b50)
  })

  it('条目顺序保持（EPUB mimetype 必须第一项）且 method 为 stored', () => {
    const bytes = createZipStored([
      { name: 'mimetype', data: utf8('application/epub+zip') },
      { name: 'OEBPS/content.opf', data: utf8('<package/>') },
    ])
    const parsed = parseZip(bytes)
    expect(parsed[0]!.name).toBe('mimetype')
    expect(parsed[0]!.method).toBe(0)
    expect(parsed[1]!.name).toBe('OEBPS/content.opf')
    expect(parsed[1]!.method).toBe(0)
  })

  it('CRC 字段与独立实现一致，数据原样存储', () => {
    const bytes = createZipStored([{ name: 'x.txt', data: utf8('中文内容 crc test 🎉') }])
    const parsed = parseZip(bytes)
    expect(parsed[0]!.crc).toBe(crc32(parsed[0]!.data))
    expect(new TextDecoder().decode(parsed[0]!.data)).toBe('中文内容 crc test 🎉')
  })

  it('空 entries 也生成合法 zip（EOCD only）', () => {
    const bytes = createZipStored([])
    expect(readU32(bytes, bytes.length - 22)).toBe(0x06054b50)
    expect(parseZip(bytes)).toHaveLength(0)
  })
})

describe('encodeUtf8', () => {
  it('与 TextEncoder 输出一致（含代理对）', () => {
    const samples = ['', 'ascii', '中文', 'emoji 😀🎉', '混合 mixed 123', 'a中b😀c']
    for (const s of samples) {
      expect(Array.from(encodeUtf8(s))).toEqual(Array.from(utf8(s)))
    }
  })
})

// ─── exportNovelToEpub ─────────────────────────────────────

describe('exportNovelToEpub', () => {
  it('成功导出：mimetype 第一项、容器/OPF/nav/CSS/章节齐全', async () => {
    const adapter = makeAdapter({ c1: '第一段\n\n第二段', c2: '第二段内容', c3: '第三段内容' })
    const res = await exportNovelToEpub(adapter, book)

    expect(res.exported).toBe(3)
    expect(res.failed).toBe(0)
    expect(res.failedChapters).toHaveLength(0)
    expect(res.fileName).toBe('测试之书.epub')

    const bytes = res.bytes
    expect(bytes[0]).toBe(0x50)
    expect(bytes[1]).toBe(0x4b)
    const entries = parseZip(bytes)
    const names = entries.map(e => e.name)

    // mimetype 必须第一项、stored、内容精确无换行
    expect(names[0]).toBe('mimetype')
    expect(entries[0]!.method).toBe(0)
    expect(new TextDecoder().decode(entries[0]!.data)).toBe('application/epub+zip')

    expect(names).toContain('META-INF/container.xml')
    expect(names).toContain('OEBPS/content.opf')
    expect(names).toContain('OEBPS/nav.xhtml')
    expect(names).toContain('OEBPS/style.css')
    expect(names).toContain('OEBPS/chapter-0001.xhtml')
    expect(names).toContain('OEBPS/chapter-0003.xhtml')
  })

  it('container.xml 指向 OEBPS/content.opf', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' })
    const { bytes } = await exportNovelToEpub(adapter, book)
    const container = new TextDecoder().decode(parseZip(bytes).find(e => e.name === 'META-INF/container.xml')!.data)
    expect(container).toContain('urn:oasis:names:tc:opendocument:xmlns:container')
    expect(container).toContain('full-path="OEBPS/content.opf"')
  })

  it('content.opf 含书名/作者/manifest/spine/nav', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' })
    const { bytes } = await exportNovelToEpub(adapter, book)
    const opf = new TextDecoder().decode(parseZip(bytes).find(e => e.name === 'OEBPS/content.opf')!.data)
    expect(opf).toContain('<dc:title>测试之书</dc:title>')
    expect(opf).toContain('<dc:creator>作者甲</dc:creator>')
    expect(opf).toContain('properties="nav"')
    expect(opf).toContain('<itemref idref="chapter-0001"/>')
    expect(opf).toContain('<itemref idref="chapter-0003"/>')
  })

  it('章节正文为段落 HTML，空行合并、特殊字符转义', async () => {
    const adapter = makeAdapter({ c1: '第一段\n\n第二段', c2: 'a < b & c > d', c3: 'c' })
    const { bytes } = await exportNovelToEpub(adapter, book)
    const xhtml = new TextDecoder().decode(parseZip(bytes).find(e => e.name === 'OEBPS/chapter-0001.xhtml')!.data)
    expect(xhtml).toContain('<h1>第一章</h1>')
    expect(xhtml).toContain('<p>第一段</p>')
    expect(xhtml).toContain('<p>第二段</p>')
    const esc = new TextDecoder().decode(parseZip(bytes).find(e => e.name === 'OEBPS/chapter-0002.xhtml')!.data)
    expect(esc).toContain('a &lt; b &amp; c &gt; d')
  })

  it('nav.xhtml 含章节目录', async () => {
    const adapter = makeAdapter({ c1: 'a', c2: 'b', c3: 'c' })
    const { bytes } = await exportNovelToEpub(adapter, book)
    const nav = new TextDecoder().decode(parseZip(bytes).find(e => e.name === 'OEBPS/nav.xhtml')!.data)
    expect(nav).toContain('epub:type="toc"')
    expect(nav).toContain('第一章')
    expect(nav).toContain('第三章')
    expect(nav).toContain('href="chapter-0003.xhtml"')
  })

  it('单章失败不中断，EPUB 内保留标题 + 占位，结果返回明细', async () => {
    const adapter = makeAdapter({ c1: '第一段', c2: new Error('网络错误'), c3: '第三段内容' })
    const res = await exportNovelToEpub(adapter, book)
    expect(res.exported).toBe(2)
    expect(res.failed).toBe(1)
    expect(res.failedChapters[0]?.title).toBe('第二章')
    expect(res.failedChapters[0]?.error).toContain('网络错误')

    const xhtml = new TextDecoder().decode(parseZip(res.bytes).find(e => e.name === 'OEBPS/chapter-0002.xhtml')!.data)
    expect(xhtml).toContain('<h1>第二章</h1>')
    expect(xhtml).toContain('【本章抓取失败】')
  })

  it('文件名为书名 + .epub，非法字符被清理', async () => {
    const adapter = makeAdapter({ c1: 'a' })
    const dirtyBook = { ...book, title: '书名/测试:第1?章*', chapters: [book.chapters[0]!] }
    const res = await exportNovelToEpub(adapter, dirtyBook)
    expect(res.fileName).toBe('书名测试第1章.epub')
  })

  it('adapter 无 getChapterContent 时抛错', async () => {
    const adapter: INovelAdapter = {
      key: 'no-read',
      name: '只排行榜',
      capabilities: { search: false, detail: false, read: false, rank: true, category: false },
    }
    await expect(exportNovelToEpub(adapter, book)).rejects.toThrow('不支持导出')
  })

  it('无章节时抛错', async () => {
    const adapter = makeAdapter({})
    await expect(exportNovelToEpub(adapter, { ...book, chapters: [] })).rejects.toThrow('没有可导出的章节')
  })
})