/**
 * 流式导出 writer —— TXT / HTML / EPUB 三格式的「边抓边写」字节组装器。
 *
 * 配合 fetchNovelChapters 的 onSlot（按 index 严格递增，成功/失败章都到达）使用：
 * 消费端把 open() → 逐章 writeSlot() → finish() 返回的字节段顺序追加写盘，
 * 全程内存只驻留「当前一章 + 少量头部/中央目录」，不再整本堆内存。
 *
 * 统计行处理：TXT / HTML 的「成功 X / 失败 Y」要全部章抓完才知道，
 * open 段写定宽占位，finish 返回 patch { offset, data } 由消费端回写原位，
 * 文件布局与 exportNovelToTxt / exportNovelToHtml 全量版保持一致。
 *
 * EPUB：opf/nav 只依赖章节标题（抓取前已知）随 open 段写入；章节按序追加；
 * finish 尾段 = zip 中央目录 + EOCD。取消时只要把已写 entry 的中央目录补上
 * （用当前 entryCount 调 finish），得到的是「合法但不完整」的 zip，阅读器可打开。
 */
import type { NovelChapter } from '../adapters/types'
import {
  encodeNovelText, encodeUtf8, sanitizeFileName, concatBytes,
  FAILED_CHAPTER_NOTE, EMPTY_CHAPTER_NOTE,
  type NovelChapterSlot, type NovelTxtEncoding,
} from './novel-txt-export'
import { escapeHtml, HTML_CSS, paragraphsToHtml } from './novel-html-export'
import {
  buildEpubContainerXml, buildEpubNav, buildEpubOpf, chapterXhtml, epubChapterId,
  EPUB_CSS, paragraphsToEpubHtml, zipCentralEnd, zipLocalEntry,
  type ZipEntry,
} from './novel-epub-export'

export type NovelStreamFormat = 'txt' | 'txt-gbk' | 'epub' | 'html'

export interface NovelStreamWriterMeta {
  title: string
  author?: string
  /** 书源显示名（TXT 头部「来源：」行 / HTML meta 行） */
  sourceName: string
  /** 完整章节目录（open 段生成 TOC / spine，只读标题） */
  chapters: NovelChapter[]
}

export interface NovelStreamFinishStats {
  exported: number
  failed: number
}

/** 统计行原位回填：把 data 写到已写文件的 offset 处（不改变后续字节的位置） */
export interface NovelStreamPatch {
  offset: number
  data: Uint8Array
}

export interface NovelStreamWriter {
  /** 开头段字节（含 BOM/头部/TOC/opf 等，随实现而异） */
  open(): Uint8Array
  /** 每章段字节（onSlot 有序到达；失败章写占位） */
  writeSlot(slot: NovelChapterSlot, index: number): Uint8Array
  /** 收尾：尾段字节 + 统计行回填（EPUB 无 patch，尾段即中央目录） */
  finish(stats: NovelStreamFinishStats): { tail: Uint8Array; patch?: NovelStreamPatch }
  /** 已产出的物理字节数（open + writeSlot + finish，不含 patch），导出记录用 */
  readonly bytes: number
  /** 成功章节正文累计字符数，导出记录用 */
  readonly chars: number
  /** 建议文件名（已做文件名安全化，含扩展名） */
  readonly fileName: string
}

/** 统计行数字位预留宽度（6 位数字，现实书源不会超过） */
const STAT_PAD = '      '
/** 防御上限：统计数字超过预留宽度时按此值显示 */
const STAT_CLAMP = 999999

/** 把统计行文本补空格到预留字节宽度（数字/空格在 UTF-8 与 GBK 下都是 1 字节，逐字符补齐即可） */
function padStatLine(line: string, reservedBytes: number, encode: (t: string) => Uint8Array): Uint8Array {
  let padded = line
  while (encode(padded).length < reservedBytes) padded += ' '
  return encode(padded)
}

function clampStat(n: number): string {
  return String(Math.min(n, STAT_CLAMP))
}

// ─── TXT ────────────────────────────────────────────────────

const TXT_DIVIDER = '─'.repeat(30)

export function createTxtStreamWriter(encoding: NovelTxtEncoding, meta: NovelStreamWriterMeta): NovelStreamWriter {
  const encode = (t: string) => encodeNovelText(t, encoding)
  let statsOffset = 0
  let statLine = ''
  let bytes = 0
  let chars = 0

  return {
    get bytes() { return bytes },
    get chars() { return chars },
    get fileName() { return sanitizeFileName(meta.title) + '.txt' },

    open() {
      const total = meta.chapters.length
      const headLines = [meta.title || '未知书名']
      if (meta.author) headLines.push(`作者：${meta.author}`)
      headLines.push(`来源：${meta.sourceName}`)
      headLines.push(`导出时间：${new Date().toLocaleString()}`)
      // BOM 只属于文件第一个字节（GBK 不带 BOM，与 main.js 既有行为一致）
      const prefixText = (encoding === 'gbk' ? '' : '\ufeff') + headLines.join('\n') + '\n'
      statLine = `章节：共 ${total} 章（成功 ${STAT_PAD} / 失败 ${STAT_PAD}）`
      statsOffset = encode(prefixText).length
      // 分段边界与 legacy lines.join('\n') 对齐：头部止于 DIVIDER（不带换行），
      // 每章块以 '\n\n' 起头，收尾统一补最后那个换行
      const text = prefixText + statLine + '\n\n' + TXT_DIVIDER
      const data = encode(text)
      bytes += data.length
      return data
    },

    writeSlot(slot, _index) {
      const title = slot.chapter.title || '未知章节'
      const body = 'error' in slot
        ? FAILED_CHAPTER_NOTE
        : (chars += slot.content.length, slot.content || EMPTY_CHAPTER_NOTE)
      const data = encode(`\n\n${title}\n\n${body}\n\n${TXT_DIVIDER}`)
      bytes += data.length
      return data
    },

    finish(stats) {
      const real = `章节：共 ${meta.chapters.length} 章（成功 ${clampStat(stats.exported)} / 失败 ${clampStat(stats.failed)}）`
      // patch 是原位替换（占位与回填等宽），不改变文件长度，不计入 bytes
      const patch: NovelStreamPatch = {
        offset: statsOffset,
        data: padStatLine(real, encode(statLine).length, encode),
      }
      const tail = encode('\n')
      bytes += tail.length
      return { tail, patch }
    },
  }
}

// ─── HTML ───────────────────────────────────────────────────

export function createHtmlStreamWriter(meta: NovelStreamWriterMeta): NovelStreamWriter {
  let statsOffset = 0
  let statLine = ''
  let bytes = 0
  let chars = 0

  return {
    get bytes() { return bytes },
    get chars() { return chars },
    get fileName() { return sanitizeFileName(meta.title) + '.html' },

    open() {
      const total = meta.chapters.length
      const author = meta.author || ''
      const headBefore = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(meta.title)}</title>
<style>
${HTML_CSS}
</style>
</head>
<body>
<h1>${escapeHtml(meta.title)}</h1>
<div class="meta">${author ? `作者：${escapeHtml(author)}<br/>` : ''}来源：${escapeHtml(meta.sourceName)}｜导出时间：${escapeHtml(new Date().toLocaleString())}<br/>
`
      statLine = `共 ${total} 章（成功 ${STAT_PAD} / 失败 ${STAT_PAD}）`
      statsOffset = encodeUtf8(headBefore).length
      const tocItems = meta.chapters
        .map((c, i) => `      <li><a href="#chapter-${i + 1}">${escapeHtml(c.title || `第 ${i + 1} 章`)}</a></li>`)
        .join('\n')
      const headAfter = `</div>
<nav class="toc">
<ol>
${tocItems}
</ol>
</nav>
`
      const data = encodeUtf8(headBefore + statLine + headAfter)
      bytes += data.length
      return data
    },

    writeSlot(slot, index) {
      const chapterTitle = slot.chapter.title || `第 ${index + 1} 章`
      const contentHtml = 'error' in slot
        ? `<p class="error">${FAILED_CHAPTER_NOTE}</p>`
        : (chars += slot.content.length, paragraphsToHtml(slot.content))
      const block = `  <h2 id="chapter-${index + 1}">${escapeHtml(chapterTitle)}</h2>\n${contentHtml}`
      // legacy 用 '\n\n' 连接相邻章节块，首章前不加
      const sep = index === 0 ? '' : '\n\n'
      const data = encodeUtf8(sep + block)
      bytes += data.length
      return data
    },

    finish(stats) {
      const real = `共 ${meta.chapters.length} 章（成功 ${clampStat(stats.exported)} / 失败 ${clampStat(stats.failed)}）`
      // patch 是原位替换（占位与回填等宽），不改变文件长度，不计入 bytes
      const patch: NovelStreamPatch = {
        offset: statsOffset,
        data: padStatLine(real, encodeUtf8(statLine).length, encodeUtf8),
      }
      const tail = encodeUtf8('\n</body>\n</html>')
      bytes += tail.length
      return { tail, patch }
    },
  }
}

// ─── EPUB ───────────────────────────────────────────────────

export function createEpubStreamWriter(meta: NovelStreamWriterMeta): NovelStreamWriter {
  let bytes = 0
  let chars = 0
  const centralParts: Uint8Array[] = []
  let offset = 0
  let entryCount = 0

  const addEntry = (entry: ZipEntry): Uint8Array => {
    const { local, central } = zipLocalEntry(entry, offset)
    centralParts.push(central)
    offset += local.length
    entryCount++
    bytes += local.length
    return local
  }

  return {
    get bytes() { return bytes },
    get chars() { return chars },
    get fileName() { return sanitizeFileName(meta.title) + '.epub' },

    open() {
      const title = meta.title || '未知书名'
      const author = meta.author || ''
      const chapterTitles = meta.chapters.map((c, i) => c.title || `第${i + 1} 章`)
      // mimetype 必须是 zip 第一项；opf/nav 只依赖标题与章节数，抓取前即可写入
      const locals = [
        addEntry({ name: 'mimetype', data: encodeUtf8('application/epub+zip') }),
        addEntry({ name: 'META-INF/container.xml', data: encodeUtf8(buildEpubContainerXml()) }),
        addEntry({ name: 'OEBPS/content.opf', data: encodeUtf8(buildEpubOpf({ title, author, chapterCount: meta.chapters.length })) }),
        addEntry({ name: 'OEBPS/nav.xhtml', data: encodeUtf8(buildEpubNav({ title, chapterTitles })) }),
        addEntry({ name: 'OEBPS/style.css', data: encodeUtf8(EPUB_CSS) }),
      ]
      return concatBytes(locals)
    },

    writeSlot(slot, index) {
      const id = epubChapterId(index)
      const chapterTitle = slot.chapter.title || `第${index + 1} 章`
      const bodyHtml = 'error' in slot
        ? `<p>${FAILED_CHAPTER_NOTE}</p>`
        : (chars += slot.content.length, paragraphsToEpubHtml(slot.content))
      return addEntry({ name: `OEBPS/${id}.xhtml`, data: encodeUtf8(chapterXhtml(chapterTitle, bodyHtml)) })
    },

    finish() {
      // 尾段 = 中央目录 + EOCD。取消路径同样调用（以当前 entryCount 收尾），
      // 得到合法但不完整的 zip，阅读器可打开看到已抓到的章节。
      const tail = zipCentralEnd(centralParts, offset, entryCount)
      bytes += tail.length
      return { tail }
    },
  }
}

// ─── 工厂 ───────────────────────────────────────────────────

export function createNovelStreamWriter(format: NovelStreamFormat, meta: NovelStreamWriterMeta): NovelStreamWriter {
  if (format === 'epub') return createEpubStreamWriter(meta)
  if (format === 'html') return createHtmlStreamWriter(meta)
  return createTxtStreamWriter(format === 'txt-gbk' ? 'gbk' : 'utf-8', meta)
}
