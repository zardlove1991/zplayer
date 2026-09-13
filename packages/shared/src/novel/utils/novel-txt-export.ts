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
 *
 * 抓取流水线抽成 fetchNovelChapters（TXT / EPUB 导出共用），保证两端格式
 * 的抓取行为（限流 / 重试 / 失败容忍 / 取消）完全一致。
 */
import type { INovelAdapter, NovelBook, NovelChapter } from '../adapters/types'

export type NovelTxtEncoding = 'utf-8' | 'gbk'

/** 导出的 TXT 编码：utf-8（默认，跨端通用）/ gbk（兼容旧设备阅读器，so-novel #231） */
export interface NovelTxtExportOptions extends NovelChapterFetchOptions {
  /** TXT 文件编码，默认 utf-8；gbk 需运行环境支持 TextDecoder('gbk') */
  encoding?: NovelTxtEncoding
}

export interface NovelTxtExportResult {
  /** 完整 txt 文本 */
  text: string
  /** 按 encoding 编码后的文件字节（保存/计算文件大小用） */
  bytes: Uint8Array
  /** 实际使用的编码 */
  encoding: NovelTxtEncoding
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

/** UTF-8 编码（手写，不依赖 TextEncoder，APP webview / Node / 浏览器通用） */
export function encodeUtf8(text: string): Uint8Array {  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let code = text.codePointAt(i)!
    if (code > 0xffff) i++
    if (code <= 0x7f) {
      bytes.push(code)
    }
    else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    }
    else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
    else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return Uint8Array.from(bytes)
}

/** 拼接多段字节（导出/流式 writer 共用的低层工具） */
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

// ─── GBK 编码（运行时反向映射表） ───
// 思路：用 TextDecoder('gbk') 解码整个 GBK 双字节区（0x8140-0xFEFE），建立「字符 → GBK 字节」表。
// 首次调用构建一次并缓存；环境不支持 GBK 解码时降级为「ASCII 直写 + 其他替换为 ?」。
let gbkTable: Map<string, number[]> | null = null

function buildGbkTable(): Map<string, number[]> {
  const table = new Map<string, number[]>()
  try {
    if (typeof TextDecoder === 'undefined') return table
    const dec = new TextDecoder('gbk')
    for (let b1 = 0x81; b1 <= 0xfe; b1++) {
      for (let b2 = 0x40; b2 <= 0xfe; b2++) {
        if (b2 === 0x7f) continue
        const bytes = Uint8Array.of(b1, b2)
        const ch = dec.decode(bytes)
        if (ch.length === 1 && !table.has(ch)) table.set(ch, [b1, b2])
      }
    }
  }
  catch { /* 不支持 GBK 解码时回退 */ }
  return table
}

/**
 * 按指定编码把文本编码为字节。
 * - utf-8：标准 UTF-8
 * - gbk：GBK 双字节；ASCII 直写、\n/\r 保留、无法表示的字符替换为 '?'
 */
export function encodeNovelText(text: string, encoding: NovelTxtEncoding = 'utf-8'): Uint8Array {
  if (encoding !== 'gbk') return encodeUtf8(text)
  if (!gbkTable) gbkTable = buildGbkTable()
  const out: number[] = []
  for (const ch of text) {
    if (ch === '\n') { out.push(0x0a); continue }
    if (ch === '\r') { out.push(0x0d); continue }
    const code = ch.codePointAt(0)!
    if (code <= 0x7f) { out.push(code); continue }
    const gbk = gbkTable?.get(ch)
    if (gbk) { out.push(gbk[0]!, gbk[1]!) }
    else { out.push(0x3f) }
  }
  return Uint8Array.from(out)
}

// ─── 共享抓取流水线（TXT / EPUB 复用） ──────────────────────

/** 一章的抓取结果：成功带正文，失败带错误消息 */
export type NovelChapterSlot =
  | { chapter: NovelChapter; content: string }
  | { chapter: NovelChapter; error: string }

export interface NovelChapterFetchOptions {
  concurrency?: number
  chapterTimeout?: number
  retries?: number
  onProgress?: (done: number, total: number, currentTitle: string) => void
  onChapter?: (chapter: NovelChapter, content: string, index: number, total: number) => void
  /** 有序槽位回调：按 index 严格递增触发，成功与失败章都会到达（失败时 slot 带 error）。
   *  与 onChapter（完成序、只有成功章）不同，本回调可安全用于按序落盘/拼接；
   *  回调返回值不被等待，写入方需自行用 promise 链串行化。 */
  onSlot?: (slot: NovelChapterSlot, index: number, total: number) => void
  signal?: AbortSignal
}

export interface NovelChapterFetchResult {
  /** 按章节原顺序排列的抓取结果 */
  slots: NovelChapterSlot[]
  /** 成功章节数 */
  exported: number
  /** 失败章节数 */
  failed: number
  /** 失败章节明细（按章节顺序） */
  failedChapters: Array<{ index: number; title: string; error: string }>
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('已取消')
}

/** 章内分页单章最大页数保护（与 desktop novel-cache 的 fetchNovelChapterText 同值，防上游异常 totalPages 死循环） */
export const MAX_CHAPTER_PAGES = 500

/** 首次分页探测的诊断日志开关（每次运行只记一条，真机定位用） */
let probeDiagLogged = false

/**
 * 抓取单章完整正文（适配器级，无需 site key）。
 * 优先探测 adapter.getChapterPage（章内分页源，逐页拼全），探测失败或无该能力时
 * 回退 adapter.getChapterContent（规则书源的 next-link 递归，深度通常有上限）。
 * 修复历史行为：纯 getChapterContent 路径对 >10 页的长章会静默截断。
 */
export async function fetchNovelChapterTextByAdapter(
  adapter: INovelAdapter,
  bookId: string,
  chapter: NovelChapter,
): Promise<string> {
  if (chapter.url && typeof adapter.getChapterPage === 'function') {
    const first = await adapter.getChapterPage(chapter.url, 1).catch((e) => {
      if (!probeDiagLogged) console.warn('[novel-export] 首章分页探测异常', (e as Error)?.message)
      return null
    })
    if (!probeDiagLogged) {
      probeDiagLogged = true
      console.log('[novel-export] 首章分页探测', first ? `命中，totalPages=${first.totalPages}` : '未命中，回退整章接口')
    }
    if (first) {
      const parts = [first.content || '']
      const total = Math.min(Math.max(1, first.totalPages || 1), MAX_CHAPTER_PAGES)
      for (let i = 2; i <= total; i++) {
        const page = await adapter.getChapterPage(chapter.url, i)
        if (page?.content) parts.push(page.content)
        else throw new Error(`第 ${i} 页获取失败`)
      }
      return parts.join('\n')
    }
  }
  if (typeof adapter.getChapterContent !== 'function') {
    throw new Error(`书源「${adapter.name}」不支持正文读取`)
  }
  return adapter.getChapterContent(bookId, chapter.id, chapter.url)
}

/** 归一化章节正文：统一换行、折叠多余空行 */
export function normalizeNovelContent(text: string): string {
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

/**
 * 逐章并发抓取正文（限流 + 失败容忍 + 超时/重试）。
 * - 失败章节不中断整本导出，在 slots 对应位置写入 error，并返回失败明细。
 * - 成功章节的 content 已归一化（统一换行 / 折叠空行）。
 * - onProgress / onChapter 与 exportNovelToTxt 语义一致。
 */
export async function fetchNovelChapters(
  adapter: INovelAdapter,
  bookId: string,
  chapters: NovelChapter[],
  options: NovelChapterFetchOptions = {},
): Promise<NovelChapterFetchResult> {
  if (!adapter.getChapterContent) {
    throw new Error(`书源「${adapter.name}」不支持导出（无正文读取能力）`)
  }
  if (!chapters.length) throw new Error('该书籍没有可导出的章节')

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 8))
  const timeout = options.chapterTimeout ?? 20000
  const retries = Math.max(0, options.retries ?? 1)

  const slots: NovelChapterSlot[] = new Array(chapters.length)
  const failedChapters: Array<{ index: number; title: string; error: string }> = []
  let exported = 0
  let nextIndex = 0
  // onSlot 有序递送：乱序完成的章先入 pending，head 之前的全部到齐才按序冲刷。
  // 失败章同样入队（消费端据 'error' in slot 写占位），保证永不卡洞。
  const pending = new Map<number, NovelChapterSlot>()
  let delivered = 0

  function deliver(idx: number, slot: NovelChapterSlot): void {
    if (!options.onSlot) return
    pending.set(idx, slot)
    while (pending.has(delivered)) {
      const next = pending.get(delivered)!
      pending.delete(delivered)
      options.onSlot(next, delivered, chapters.length)
      delivered++
    }
  }

  async function fetchOne(chapter: NovelChapter): Promise<string> {
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
      assertNotAborted(options.signal)
      try {
        return await withTimeout(
          fetchNovelChapterTextByAdapter(adapter, bookId, chapter),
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
        const content = normalizeNovelContent(await fetchOne(chapter))
        const slot: NovelChapterSlot = { chapter, content }
        slots[idx] = slot
        exported++
        deliver(idx, slot)
        options.onProgress?.(exported, chapters.length, chapter.title)
        options.onChapter?.(chapter, content, idx, chapters.length)
      }
      catch (e) {
        if (options.signal?.aborted) throw e
        const message = (e as Error)?.message || String(e)
        console.warn('[novel-export] 章节抓取失败', idx, chapter.title, message)
        const slot: NovelChapterSlot = { chapter, error: message }
        slots[idx] = slot
        deliver(idx, slot)
        failedChapters.push({ index: idx, title: chapter.title, error: message })
        options.onProgress?.(exported, chapters.length, chapter.title)
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, chapters.length) }, () => worker()),
  )

  return {
    slots,
    exported,
    failed: failedChapters.length,
    failedChapters: [...failedChapters].sort((a, b) => a.index - b.index),
  }
}

const DIVIDER = '─'.repeat(30)

/** 失败/空正文的占位文案（legacy 与流式 writer 共用，保证产物一致） */
export const FAILED_CHAPTER_NOTE = '【本章抓取失败】'
export const EMPTY_CHAPTER_NOTE = '【本章内容为空】'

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
  if (!book.chapters.length) throw new Error('该书籍没有可导出的章节')

  const { slots, exported, failedChapters } = await fetchNovelChapters(adapter, book.bookId, book.chapters, options)

  const now = new Date()
  const lines: string[] = []
  lines.push(book.title || '未知书名')
  if (book.author) lines.push(`作者：${book.author}`)
  lines.push(`来源：${adapter.name}`)
  lines.push(`导出时间：${now.toLocaleString()}`)
  lines.push(`章节：共 ${book.chapters.length} 章（成功 ${exported} / 失败 ${failedChapters.length}）`)
  lines.push('')
  lines.push(DIVIDER)
  lines.push('')

  for (const slot of slots) {
    if ('error' in slot) {
      lines.push(slot.chapter.title || '未知章节')
      lines.push('')
      lines.push(FAILED_CHAPTER_NOTE)
      lines.push('')
    }
    else {
      lines.push(slot.chapter.title || '未知章节')
      lines.push('')
      lines.push(slot.content || EMPTY_CHAPTER_NOTE)
      lines.push('')
    }
    lines.push(DIVIDER)
    lines.push('')
  }

  const text = lines.join('\n')
  const encoding = options.encoding ?? 'utf-8'
  return {
    text,
    bytes: encodeNovelText(text, encoding),
    encoding,
    exported,
    failed: failedChapters.length,
    failedChapters: failedChapters.map(({ title, error }) => ({ title, error })),
  }
}
