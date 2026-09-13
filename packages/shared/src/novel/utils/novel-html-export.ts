/**
 * Novel HTML export utility
 *
 * 复用 novel-txt-export 的逐章抓取流水线（fetchNovelChapters），把章节正文组装成
 * 单文件 HTML（so-novel 三格式之一：EPUB / TXT / HTML，PDF 依赖重不建议）。
 *
 * 结构：
 *   - 顶部书名 / 作者 / 来源 / 导出时间
 *   - 目录导航（锚点跳转）
 *   - 每章 <h2> + 段落 <p>（正文按空行分段落）
 *   - 失败章节保留标题 + 「【本章抓取失败】」占位，不中断整本
 */
import type { INovelAdapter, NovelBook } from '../adapters/types'
import { fetchNovelChapters, sanitizeFileName, encodeUtf8, FAILED_CHAPTER_NOTE, type NovelChapterFetchOptions } from './novel-txt-export'

export interface NovelHtmlExportResult {
  /** 完整 HTML 文本 */
  html: string
  /** UTF-8 编码后的文件字节 */
  bytes: Uint8Array
  /** 建议文件名（如 xxx.html） */
  fileName: string
  /** 成功导出章节数 */
  exported: number
  /** 失败章节数 */
  failed: number
  /** 失败章节明细 */
  failedChapters: Array<{ title: string; error: string }>
  /** 成功抓取正文字符数（导出记录用） */
  chars: number
}

/** HTML 转义（legacy 与流式 writer 共用） */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 正文 → <p> 段落（空行分段，段内换行折叠为空格，与 EPUB 渲染一致） */
export function paragraphsToHtml(content: string): string {
  if (!content.trim()) return '<p>【本章内容为空】</p>'
  return content
    .split(/\n{2,}/)
    .map(part => part.replace(/\n+/g, ' ').trim())
    .filter(Boolean)
    .map(text => `<p>${escapeHtml(text)}</p>`)
    .join('\n')
}

export const HTML_CSS = `body { max-width: 46em; margin: 0 auto; padding: 1.5em; line-height: 1.8; color: #222; }
h1 { text-align: center; font-size: 1.6em; }
.meta { text-align: center; color: #666; margin-bottom: 1.5em; }
nav.toc { border: 1px solid #ddd; border-radius: 6px; padding: 0.8em 1.2em; margin-bottom: 2em; }
nav.toc ol { margin: 0; padding-left: 1.4em; }
h2 { margin-top: 2em; border-bottom: 1px solid #eee; padding-bottom: 0.3em; }
p { text-indent: 2em; margin: 0.5em 0; text-align: justify; }
p.error { color: #c00; }`

/**
 * 导出整本小说为单文件 HTML。
 * 抓取行为与 exportNovelToTxt 完全一致（同一流水线）。
 */
export async function exportNovelToHtml(
  adapter: INovelAdapter,
  book: NovelBook,
  options: NovelChapterFetchOptions = {},
): Promise<NovelHtmlExportResult> {
  if (!adapter.getChapterContent) {
    throw new Error(`书源「${adapter.name}」不支持导出（无正文读取能力）`)
  }
  if (!book.chapters.length) throw new Error('该书目没有可导出的章节')

  const { slots, exported, failedChapters } = await fetchNovelChapters(adapter, book.bookId, book.chapters, options)
  let chars = 0

  const title = book.title || '未知书名'
  const author = book.author || ''
  const now = new Date().toLocaleString()

  const tocItems = slots
    .map((slot, i) => `      <li><a href="#chapter-${i + 1}">${escapeHtml(slot.chapter.title || `第 ${i + 1} 章`)}</a></li>`)
    .join('\n')

  const chaptersHtml = slots
    .map((slot, i) => {
      const chapterTitle = slot.chapter.title || `第 ${i + 1} 章`
      const contentHtml = 'error' in slot
        ? `<p class="error">${FAILED_CHAPTER_NOTE}</p>`
        : (chars += slot.content.length, paragraphsToHtml(slot.content))
      return `  <h2 id="chapter-${i + 1}">${escapeHtml(chapterTitle)}</h2>\n${contentHtml}`
    })
    .join('\n\n')

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)}</title>
<style>
${HTML_CSS}
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${author ? `作者：${escapeHtml(author)}<br/>` : ''}来源：${escapeHtml(adapter.name)}｜导出时间：${escapeHtml(now)}<br/>
共 ${book.chapters.length} 章（成功 ${exported} / 失败 ${failedChapters.length}）</div>
<nav class="toc">
<ol>
${tocItems}
</ol>
</nav>
${chaptersHtml}
</body>
</html>`

  return {
    html,
    bytes: encodeUtf8(html),
    fileName: sanitizeFileName(title) + '.html',
    exported,
    failed: failedChapters.length,
    failedChapters: failedChapters.map(({ title: t, error }) => ({ title: t, error })),
    chars,
  }
}
