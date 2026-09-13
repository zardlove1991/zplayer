/**
 * Novel EPUB export utility
 *
 * 复用 novel-txt-export 的逐章抓取流水线（fetchNovelChapters），把章节正文组装成
 * EPUB3 电子书（无压缩 stored zip，mimetype 第一项）。
 *
 * EPUB 规范要点（均满足）：
 *   - zip 第一项必须是 mimetype，内容 application/epub+zip，stored（不压缩）且无额外字段
 *   - META-INF/container.xml 声明 rootfile 指向 OEBPS/content.opf
 *   - content.opf 声明 package / manifest / spine（含 EPUB3 nav 文档）
 *
 * 自写 mini zip（~100 行，stored 不压缩）避免引入 jszip 等第三方依赖
 * （本项目无 zip 依赖，且离线环境无法安装）。EPUB 允许「stored」压缩
 * 只要「mimetype」 是第一个条目，主流阅读器（Apple Books / 微信读书 / Calibre）均兼容。
 */
import type { INovelAdapter, NovelBook } from '../adapters/types'
import { fetchNovelChapters, sanitizeFileName, encodeUtf8, concatBytes, FAILED_CHAPTER_NOTE, EMPTY_CHAPTER_NOTE, type NovelChapterFetchOptions } from './novel-txt-export'

export interface NovelEpubExportResult {
  /** EPUB 文件字节 */
  bytes: Uint8Array
  /** 建议文件名（如 xxx.epub）*/
  fileName: string
  /** 成功导出章节数*/
  exported: number
  /** 失败章节数*/
  failed: number
  /** 失败章节明细 */
  failedChapters: Array<{ title: string; error: string }>
  /** 成功抓取正文的字符数（导出记录用）*/
  chars: number
}

// ─── ZIP（stored，仅 EPUB 用） ───────────────────────────────

export interface ZipEntry {
  /** zip 内路径（如 OEBPS/chapter-0001.xhtml）*/
  name: string
  data: Uint8Array
}

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[n] = c >>> 0
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Uint8Array → Base64（不依赖 btoa，APP webview / H5 / Node 通用） */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += CHARS[b0 >> 2]
    out += CHARS[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : CHARS[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : CHARS[b2 & 0x3f]
  }
  return out
}

function uint16(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff])
}

function uint32(v: number): Uint8Array {
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff])
}

/** DOS 日期时间（zip 本地头 / 中央目录用） */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear())
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
  }
}

/**
 * 生成单个 entry 的本地文件头 + 文件名 + 数据，以及对应的中央目录记录。
 * 流式导出（novel-stream-export）逐个 append local、暂存 central，收尾时拼 EOCD。
 * createZipStored 内部也走本函数，保证两条路径字节级同构。
 */
export function zipLocalEntry(entry: ZipEntry, offset: number): { local: Uint8Array; central: Uint8Array } {
  const nameBytes = encodeUtf8(entry.name)
  const crc = crc32(entry.data)
  const { time, date } = dosDateTime(new Date())
  const dataLen = entry.data.length

  // Local file header
  const local = concatBytes([
    uint32(0x04034b50),
    uint16(20),      // version needed
    uint16(0),       // flags
    uint16(0),       // method: stored
    uint16(time),
    uint16(date),
    uint32(crc),
    uint32(dataLen),
    uint32(dataLen),
    uint16(nameBytes.length),
    uint16(0),       // extra length
    nameBytes,
    entry.data,
  ])

  // Central directory header
  const central = concatBytes([
    uint32(0x02014b50),
    uint16(20),      // version made by
    uint16(20),      // version needed
    uint16(0),       // flags
    uint16(0),       // method: stored
    uint16(time),
    uint16(date),
    uint32(crc),
    uint32(dataLen),
    uint32(dataLen),
    uint16(nameBytes.length),
    uint16(0),       // extra length
    uint16(0),       // comment length
    uint16(0),       // disk number
    uint16(0),       // internal attrs
    uint32(0),       // external attrs
    uint32(offset),
    nameBytes,
  ])

  return { local, central }
}

/** 中央目录 + EOCD 收尾段。totalBytes = 全部 local 段的字节数（即中央目录的起始 offset）。 */
export function zipCentralEnd(centralParts: Uint8Array[], totalBytes: number, entryCount: number): Uint8Array {
  const centralDir = concatBytes(centralParts)
  // End of central directory
  return concatBytes([
    uint32(0x06054b50),
    uint16(0),                       // disk number
    uint16(0),                       // cd start disk
    uint16(entryCount),              // entries on this disk
    uint16(entryCount),              // total entries
    uint32(centralDir.length),
    uint32(totalBytes),
    uint16(0),                       // comment length
  ])
}

/**
 * 生成 stored（无压缩）zip 字节。保持 entries 顺序 —— EPUB 要求 mimetype 第一项。
 * 所有条目 method=0、无加密、无 extra 字段，满足 EPUB OCF 对 mimetype 的要求。
 */
export function createZipStored(entries: ZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const { local, central } = zipLocalEntry(entry, offset)
    chunks.push(local)
    centralParts.push(central)
    offset += local.length
  }

  return concatBytes([...chunks, zipCentralEnd(centralParts, offset, entries.length)])
}

// ─── XML 组装 ───────────────────────────────────────────────

function escapeXml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 随机 UUID（content.opf 的 dc:identifier）*/
function randomUuid(): string {
  const hex = '0123456789abcdef'
  let s = ''
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-'
    else if (i === 14) s += '4'
    else if (i === 19) s += '89ab'[Math.floor(Math.random() * 4)]
    else s += hex[Math.floor(Math.random() * 16)]
  }
  return s
}

/** 章节正文（纯文本）→ 段落 HTML；空正文给占位*/
export function paragraphsToEpubHtml(content: string): string {
  if (!content) return `<p>${EMPTY_CHAPTER_NOTE}</p>`
  return content
    .split(/\n{2,}/)
    .map(part => part.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
    .map(text => `<p>${escapeXml(text)}</p>`)
    .join('\n')
}

export function chapterXhtml(title: string, bodyHtml: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
<h1>${escapeXml(title)}</h1>
${bodyHtml}
</body>
</html>`
}

export const EPUB_CSS = `h1 { text-align: center; font-size: 1.4em; margin: 1em 0; }
p { text-indent: 2em; line-height: 1.7; margin: 0.5em 0; text-align: justify; }`

/** 章节条目 id/文件名规则：chapter-0001.xhtml（legacy 与流式共用，保证 spine/nav 一致） */
export function epubChapterId(index: number): string {
  return `chapter-${String(index + 1).padStart(4, '0')}`
}

export function buildEpubContainerXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
}

/** content.opf：manifest/spine 只依赖章节数与固定 id 规则，抓取前即可生成（流式 open 段用） */
export function buildEpubOpf(opts: { title: string; author: string; chapterCount: number }): string {
  const manifestItems: string[] = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="css" href="style.css" media-type="text/css"/>',
  ]
  const spineRefs: string[] = []
  for (let i = 0; i < opts.chapterCount; i++) {
    const id = epubChapterId(i)
    manifestItems.push(`    <item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`)
    spineRefs.push(`    <itemref idref="${id}"/>`)
  }
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:${randomUuid()}</dc:identifier>
    <dc:title>${escapeXml(opts.title)}</dc:title>
    ${opts.author ? `<dc:creator>${escapeXml(opts.author)}</dc:creator>` : ''}
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">${escapeXml(modified)}</meta>
  </metadata>
  <manifest>
${manifestItems.join('\n')}
  </manifest>
  <spine>
${spineRefs.join('\n')}
  </spine>
</package>`
}

/** nav.xhtml：只依赖书名与章节标题列表（抓取前已知），流式 open 段用 */
export function buildEpubNav(opts: { title: string; chapterTitles: string[] }): string {
  const items = opts.chapterTitles
    .map((t, i) => `      <li><a href="${epubChapterId(i)}.xhtml">${escapeXml(t)}</a></li>`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(opts.title)}</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>${escapeXml(opts.title)}</h1>
<ol>
${items.join('\n')}
</ol>
</nav>
</body>
</html>`
}

/**
 * 导出整本小说为 EPUB 文件字节。
 *
 * - 抓取行为与 exportNovelToTxt 完全一致（同一流水线）。
 * - 失败章节在 epub 中保留标题 + 「【本章抓取失败】」占位，不中断整本。
 * - 返回 bytes 可直接写入文件 / 触发 Blob 下载。
 */
export async function exportNovelToEpub(
  adapter: INovelAdapter,
  book: NovelBook,
  options: NovelChapterFetchOptions = {},
): Promise<NovelEpubExportResult> {
  if (!adapter.getChapterContent) {
    throw new Error(`书源「${adapter.name}」不支持导出（无正文读取能力）`)
  }
  if (!book.chapters.length) throw new Error('该书籍没有可导出的章节')

  const { slots, exported, failedChapters } = await fetchNovelChapters(adapter, book.bookId, book.chapters, options)
  let chars = 0

  const title = book.title || '未知书名'
  const author = book.author || ''

  const chapterEntries: ZipEntry[] = []

  slots.forEach((slot, i) => {
    const id = epubChapterId(i)
    const file = `${id}.xhtml`
    const chapterTitle = slot.chapter.title || `第${i + 1} 章`
    const bodyHtml = 'error' in slot
      ? `<p>${FAILED_CHAPTER_NOTE}</p>`
      : (chars += slot.content.length, paragraphsToEpubHtml(slot.content))
    chapterEntries.push({ name: `OEBPS/${file}`, data: encodeUtf8(chapterXhtml(chapterTitle, bodyHtml)) })
  })

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: encodeUtf8('application/epub+zip') },
    { name: 'META-INF/container.xml', data: encodeUtf8(buildEpubContainerXml()) },
    { name: 'OEBPS/content.opf', data: encodeUtf8(buildEpubOpf({ title, author, chapterCount: book.chapters.length })) },
    {
      name: 'OEBPS/nav.xhtml',
      data: encodeUtf8(buildEpubNav({ title, chapterTitles: book.chapters.map((c, i) => c.title || `第${i + 1} 章`) })),
    },
    { name: 'OEBPS/style.css', data: encodeUtf8(EPUB_CSS) },
    ...chapterEntries,
  ]

  return {
    bytes: createZipStored(entries),
    fileName: sanitizeFileName(title) + '.epub',
    exported,
    failed: failedChapters.length,
    failedChapters: failedChapters.map(({ title: t, error }) => ({ title: t, error })),
    chars,
  }
}
