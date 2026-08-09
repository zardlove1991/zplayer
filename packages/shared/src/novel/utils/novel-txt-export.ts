/**
 * Novel TXT export utility
 *
 * 逐章抓取（并发限流 + 失败容忍 + 超时/重试），拼成标准 txt 文本：
 *
 *   书名
 *   作者：xxx
 *   来源：xxx
 *   导出时间：...
 *   章节：共 N 章（成功 X / 失败 Y）
 *
 *   ──────────────────────────────
 *   第一章 xxx
 *   （正文，段落以空行分隔）
 *   ──────────────────────────────
 *   ...
 *
 * 用法：
 *   const result = await exportNovelToTxt(adapter, book, {
 *     concurrency: 3,
 *     onProgress: (done, total) => updateLoading(done + '/' + total),
 *   })
 *   // H5 / desktop：Blob 下载 result.text
 *   // APP：通过 onChapter 流式写入文件，或直接写 result.text
 */
import type { INovelAdapter, NovelBook, NovelChapter } from '../adapters/types'

export interface NovelTxtExportOptions {
  /** 并发抓取章节数（默认 3，上限 8） */
  concurrency?: number
  /** 单章超时 ms（默认 20000） */
  chapterTimeout?: number
  /** 失败重试次数（默认 1） */
  retries?: number
  /** 进度回调：done = 已成功章节数，total = 总章节数，currentTitle = 刚处理的章节名 */
  onProgress?: (done: number, total: number, currentTitle: string) => void
  /** 章节回调：每成功抓到一章调用一次（可用于 APP 流式写文件，避免整本占内存） */
  onChapter?: (chapter: NovelChapter, content: string, index: number, total: number) => void
  /** 中止信号（如 AbortController.signal），中止时抛「已取消」 */
  signal?: AbortSignal
}

export interface NovelTxtExportResult {
  /** 完整 txt 文本 */
  text: string
  /** 成功导出章节数 */
  exported: number
  /** 失败章节数 */
  failed: number
  /** 失败章节明细 */
  failedChapters: Array<{ title: string; error: string }>
}

/** 文件名安全化：去掉 Windows / Unix 非法字符与首尾空白 */
export function sanitizeFileName(name: string): string {
  const cleaned = (name || 'novel')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || 'novel'
}

/** 计算字符串按 UTF-8 编码后的字节数（导出文件实际大小，H5/APP/desktop 通用，无需 TextEncoder） */
export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i)!
    if (code > 0xffff) i++ // 代理对（补充平面字符）占 4 字节
    if (code <= 0x7f) bytes += 1
    else if (code <= 0x7ff) bytes += 2
    else if (code <= 0xffff) bytes += 3
    else bytes += 4
  }
  return bytes
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('已取消')
}

/** 归一化章节正文：统一换行、折叠多余空行 */
function normalizeContent(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      if (timer) clearTimeout(timer)
      reject(new Error('已取消'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      reject(new Error('章节抓取超时'))
    }, ms)
    if (signal?.aborted) {
      clearTimeout(timer)
      reject(new Error('已取消'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

const DIVIDER = '─'.repeat(30)

/**
 * 导出整本小说为 txt。
 *
 * - 要求 adapter 具备 getChapterContent（capabilities.read）。
 * - 失败章节不中断整本导出，在对应位置写入「【本章抓取失败】」占位，并在结果中返回明细。
 * - 返回 text 为完整文本；若文本很大，可用 onChapter 回调流式消费。
 */
export async function exportNovelToTxt(
  adapter: INovelAdapter,
  book: NovelBook,
  options: NovelTxtExportOptions = {},
): Promise<NovelTxtExportResult> {
  if (!adapter.getChapterContent) {
    throw new Error(`书源「${adapter.name}」不支持导出（无正文读取能力）`)
  }
  const chapters = book.chapters
  if (!chapters.length) throw new Error('该书籍没有可导出的章节')

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 8))
  const timeout = options.chapterTimeout ?? 20000
  const retries = Math.max(0, options.retries ?? 1)

  type Slot = { chapter: NovelChapter; content: string } | { chapter: NovelChapter; error: string }
  const slots: Slot[] = new Array(chapters.length)
  const failedChapters: Array<{ index: number; title: string; error: string }> = []
  let exported = 0
  let nextIndex = 0

  async function fetchOne(chapter: NovelChapter): Promise<string> {
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
      assertNotAborted(options.signal)
      try {
        return await withTimeout(
          adapter.getChapterContent!(book.bookId, chapter.id, chapter.url),
          timeout,
          options.signal,
        )
      }
      catch (e) {
        lastError = e
        if (options.signal?.aborted) throw e
      }
    }
    throw lastError
  }

  async function worker(): Promise<void> {
    while (true) {
      assertNotAborted(options.signal)
      const idx = nextIndex++
      if (idx >= chapters.length) return
      const chapter = chapters[idx]
      try {
        const content = normalizeContent(await fetchOne(chapter))
        slots[idx] = { chapter, content }
        exported++
        options.onProgress?.(exported, chapters.length, chapter.title)
        options.onChapter?.(chapter, content, idx, chapters.length)
      }
      catch (e) {
        if (options.signal?.aborted) throw e
        const message = (e as Error)?.message || String(e)
        slots[idx] = { chapter, error: message }
        failedChapters.push({ index: idx, title: chapter.title, error: message })
        options.onProgress?.(exported, chapters.length, chapter.title)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, chapters.length) }, () => worker()),
  )

  const sortedFailedChapters = [...failedChapters]
    .sort((a, b) => a.index - b.index)
    .map(({ title, error }) => ({ title, error }))

  const now = new Date()
  const lines: string[] = []
  lines.push(book.title || '未知书名')
  if (book.author) lines.push(`作者：${book.author}`)
  lines.push(`来源：${adapter.name}`)
  lines.push(`导出时间：${now.toLocaleString()}`)
  lines.push(
    failedChapters.length
      ? `章节：共 ${chapters.length} 章（成功 ${exported} / 失败 ${failedChapters.length}）`
      : `章节：共 ${chapters.length} 章`,
  )
  lines.push('')
  lines.push(DIVIDER)
  lines.push('')

  for (const slot of slots) {
    if ('error' in slot) {
      lines.push(slot.chapter.title || '未知章节')
      lines.push('')
      lines.push('【本章抓取失败】')
      lines.push('')
    }
    else {
      lines.push(slot.chapter.title || '未知章节')
      lines.push('')
      lines.push(slot.content || '【本章内容为空】')
      lines.push('')
    }
    lines.push(DIVIDER)
    lines.push('')
  }

  return {
    text: lines.join('\n'),
    exported,
    failed: failedChapters.length,
    failedChapters: sortedFailedChapters,
  }
}
