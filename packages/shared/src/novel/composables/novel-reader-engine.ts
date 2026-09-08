/**
 * Novel Reader Pagination Engine
 *
 * Converts plain text content into paginated arrays for display.
 * Uses a character-category width table for character width calculation.
 * The widths are pre-measured via `uni.createSelectorQuery` on the page,
 * avoiding `canvas.measureText` (which is ~100ms/call for Chinese on APP renderjs webview).
 *
 * Adapted from eReader's readerLayout.ts with cleaner TypeScript types.
 *
 * Usage:
 *   import { paginate } from '../composables/novel-reader-engine'
 *   const pages = paginate(content, { width: 360, height: 640, fontSize: 16, ... })
 */

// ─── Types ──────────────────────────────────────────────────

/** A single line on a page */
export interface LineItem {
  /** Whether this line is the chapter title */
  isTitle: boolean
  /** Whether text should be justified (两端对齐) */
  center: boolean
  /** Whether this is the first line of a paragraph (for indentation) */
  pFirst: boolean
  /** Paragraph index in the original content */
  pIndex: number
  /** Line index within the paragraph */
  lineIndex: number
  /** The text content of this line */
  text: string
}

/** A page is an ordered array of line items */
export type Page = LineItem[]

/** A page-level bookmark in the reader */
export interface Bookmark {
  chapterIndex: number
  pageIndex: number
  title: string
  time: string
}

export interface PaginateOptions {
  /** Container width in px (content area, excluding padding) */
  width: number
  /** Container height in px (content area, excluding padding and chrome) */
  height: number
  /** Content font size in px */
  fontSize: number
  /** Content line height multiplier (default 1.5) */
  lineHeight?: number
  /** Chapter title text */
  title: string
  /** Title font size in px */
  titleSize: number
  /** Title line height multiplier (default 1.5) */
  titleLineHeight?: number
  /** Title font weight (default 'normal') */
  titleWeight?: string | number
  /** Paragraph top gap in px (default 0) */
  pGap?: number
  /** Title-to-content gap in px (default 0) */
  titleGap?: number
  /** Font family (default 'PingFang SC, sans-serif') */
  fontFamily?: string
  /** First-line indent in characters (default 2) */
  indent?: number
  /** Paragraph separator in source text (default '\n') */
  splitCode?: string
}

interface ResolvedOptions {
  width: number
  height: number
  fontSize: number
  lineHeight: number
  title: string
  titleSize: number
  titleLineHeight: number
  titleWeight: string | number
  pGap: number
  titleGap: number
  fontFamily: string
  indent: number
  splitCode: string
}

// ─── Constants ──────────────────────────────────────────────

/** Standard Chinese character used as the measurement base */
const BASE_CHAR = '阅' // 阅

/**
 * Unicode hex values for 35 ending punctuation characters.
 * Used for line-break avoidance (避头规则).
 */
const END_PUNCT_HEX = new Set([
  'ff0c', '3002', 'ff1a', 'ff1b', 'ff01', 'ff1f', '3001',
  'ff09', '300b', '300d', '3011', '2c', '2e', '3a',
  '3b', '21', '3f', '29', '3e', '7d', '5d',
  '2026', '7e', '25', 'b7', '2019', '201d', '60',
  '2d', '2014', '5f', '7c', '5c', '2f',
])

// ─── Character width table ──────────────────────────────────

/** 字符宽度表（单位：px@10pt 字号）。每次 measureText 按字符类别查表求和。
 *
 *  替代方案来源：参考 yingbing-ReadPage (uni_modules/yingbing-ReadPage/components/yb-text-reader/computed.vue)
 *  它使用 `uni.createSelectorQuery().boundingClientRect()` 测隐藏 text 元素的实际渲染宽度，
 *  按字符类别（中文/小写英文/大写英文/数字/特殊/空格）查表求宽度。完全不走 canvas.measureText，
 *  在 APP 端 webview 也没有性能问题（uni-app 原生 API 走 native text rendering）。
 *
 *  默认值是经验值（接近 CJK 等宽 + 英文半宽），如果父组件测了实际宽度会覆盖。 */
interface CharWidths {
  chinese: number  // 中文/全宽字符（CJK）
  lower: number    // 小写英文
  upper: number    // 大写英文
  number: number   // 数字
  space: number    // 空格
  special: number  // 特殊字符（标点等）
  other: number    // 其他
}

const DEFAULT_CHAR_WIDTHS: CharWidths = {
  chinese: 10,
  lower: 5.5,
  upper: 7,
  number: 5.5,
  space: 2.5,
  special: 5,
  other: 10,
}

let _charWidths: CharWidths = { ...DEFAULT_CHAR_WIDTHS }

/** 父组件在页面挂载时通过 `uni.createSelectorQuery` 测出实际宽度后调用此函数覆盖默认值 */
export function setCharWidths(widths: Partial<CharWidths>) {
  _charWidths = { ..._charWidths, ...widths }
}

export function getCharWidths(): CharWidths {
  return { ..._charWidths }
}

function getCharCategory(ch: string): keyof CharWidths {
  if (/[一-龥　-〿＀-￯]/.test(ch)) return 'chinese'  // CJK + 全角标点
  if (/[a-z]/.test(ch)) return 'lower'
  if (/[A-Z]/.test(ch)) return 'upper'
  if (/[0-9]/.test(ch)) return 'number'
  if (/\s/.test(ch)) return 'space'
  if (/[`!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~¡-¿]/.test(ch)) return 'special'
  return 'other'
}

function charWidth(ch: string): number {
  return _charWidths[getCharCategory(ch)]
}

function measureText(text: string, fontSize: number, _fontFamily?: string, _weight?: string | number): number {
  // charWidth 单位是 @10pt，乘以 fontSize/10 缩放
  // 累加所有字符的宽度（CJK 等宽字符近似准确，英文/数字按比例缩小）
  let w = 0
  for (let i = 0; i < text.length; i++) {
    w += charWidth(text[i])
  }
  return w * (fontSize / 10)
}

// ─── Cache ──────────────────────────────────────────────────

interface Cache {
  cWidth: number
  cHeight: number
  cFontSize: number
  // 行距参与 maxLines/remainHeight 计算,必须纳入失效键 —— 否则调行距后分页不重排,
  // 页边界错位/底部溢出/totalPages 不对,进而影响进度记忆(2026-09 审计 2.5.2)
  cLineHeight: number
  cTitleLineHeight: number
  maxChars: number
  maxLines: number
  remainHeight: number
}

let _cache: Cache = {
  cWidth: 0,
  cHeight: 0,
  cFontSize: 0,
  cLineHeight: 0,
  cTitleLineHeight: 0,
  maxChars: 0,
  maxLines: 0,
  remainHeight: 0,
}

/** Per-line height cache: `${pIndex}_${lineIndex}` → height in px */
const _lineH: Record<string, number | string> = {}

// ─── Main export ────────────────────────────────────────────

/**
 * Paginate plain text content into an array of pages.
 *
 * @param content  Plain text with paragraphs separated by `splitCode`
 * @param options  Layout and typography options
 * @returns        Array of pages, each page is an array of LineItem
 */
export function paginate(content: string, options: PaginateOptions): Page[] {
  const opts = resolveOptions(options)

  if (!content) return []
  if (opts.width <= 0 || opts.height <= 0 || opts.fontSize <= 0) return []
  if (opts.title && opts.titleSize <= 0) return []

  // Invalidate cache when dimensions change(含行距,2.5.2)
  if (
    _cache.cWidth !== opts.width || _cache.cHeight !== opts.height
    || _cache.cFontSize !== opts.fontSize
    || _cache.cLineHeight !== opts.lineHeight
    || _cache.cTitleLineHeight !== opts.titleLineHeight
  ) {
    _cache = {
      cWidth: opts.width,
      cHeight: opts.height,
      cFontSize: opts.fontSize,
      cLineHeight: opts.lineHeight,
      cTitleLineHeight: opts.titleLineHeight,
      maxChars: 0,
      maxLines: 0,
      remainHeight: 0,
    }
    for (const k of Object.keys(_lineH)) delete _lineH[k]
  }

  // Resolve font family from root if not specified
  if (!opts.fontFamily || opts.fontFamily === 'sans-serif') {
    try {
      const root = getComputedStyle(document.documentElement)
      if (root.fontFamily) opts.fontFamily = root.fontFamily
    }
    catch {
      opts.fontFamily = 'PingFang SC, sans-serif'
    }
  }

  const lines = splitToLines(content, opts)
  return joinLinesToPages(lines, opts)
}

// ─── Resolve options ────────────────────────────────────────

function resolveOptions(opts: PaginateOptions): ResolvedOptions {
  return {
    width: opts.width,
    height: opts.height,
    fontSize: opts.fontSize,
    lineHeight: opts.lineHeight ?? 1.5,
    title: opts.title ?? '',
    titleSize: opts.titleSize || opts.fontSize,
    titleLineHeight: opts.titleLineHeight ?? 1.5,
    titleWeight: opts.titleWeight ?? 'normal',
    pGap: opts.pGap ?? 0,
    titleGap: opts.titleGap ?? 0,
    fontFamily: opts.fontFamily || 'PingFang SC, sans-serif',
    indent: opts.indent ?? 2,
    splitCode: opts.splitCode || '\n',
  }
}

// ─── Split content into lines ──────────────────────────────

function splitToLines(content: string, opts: ResolvedOptions): LineItem[] {
  // Calculate max chars per line (cached)
  if (!_cache.maxChars) {
    const approx = Math.floor(opts.width / opts.fontSize)
    let testStr = ''
    for (let i = 0; i < approx; i++) testStr += BASE_CHAR
    const fitted = fitTextToWidth(testStr, opts.fontSize, opts.fontFamily)
    _cache.maxChars = fitted.length
  }

  // Split into paragraphs
  const paraRegex = new RegExp(`[${escapeRegex(opts.splitCode)}]+`, 'gim')
  let hasTitle = false

  const paragraphs = content
    .split(paraRegex)
    .map((v, i) => {
      if (i === 0 && v === opts.title) {
        hasTitle = true
        return v
      }
      return trimAll(v)
    })
    .filter(Boolean)

  // Prepend title if not already first paragraph
  if (!hasTitle && opts.title) {
    paragraphs.unshift(opts.title)
  }
  // Remove duplicate title at index 1
  if (opts.title && paragraphs.length > 1 && trimAll(paragraphs[1]) === trimAll(opts.title)) {
    paragraphs.splice(1, 1)
  }

  // Split each paragraph into lines
  let result: LineItem[] = []
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    result = result.concat(paragraphToLines(paragraphs[pIdx], pIdx, _cache.maxChars, opts))
  }
  return result
}

// ─── Split a paragraph into lines ───────────────────────────

function paragraphToLines(text: string, pIndex: number, maxChars: number, opts: ResolvedOptions): LineItem[] {
  const isTitle = text === opts.title
  const lines: LineItem[] = []
  let remaining = text
  let lineNum = 0

  while (remaining) {
    lineNum++
    const isFirstLine = !isTitle && lineNum === 1
    // 段落首行需预留 `indent` 个字符的宽度。可见的首行缩进由模板中的
    // `pFirst` 标志通过 CSS `text-indent` 渲染，因此行文本就是纯正文内容，
    // 不需要占位符（一旦 fitTextExact 重新从 `remaining` 切片，占位符反而
    // 会破坏切片计算，导致首行被截掉开头的几个字符）。
    const available = isFirstLine ? maxChars - opts.indent : maxChars

    let lineText: string
    if (!isTitle && remaining.length <= available) {
      // 一行能放下
      lineText = remaining
      remaining = ''
    }
    else {
      // 精确测量——取出能放入容器宽度的最长切片
      lineText = fitTextExact(
        remaining,
        available,
        isTitle ? opts.titleSize : opts.fontSize,
        opts.fontFamily,
        isTitle ? opts.titleWeight : undefined,
      )
      remaining = remaining.slice(lineText.length)
    }

    let canCenter = true

    // Punctuation avoidance
    if (remaining) {
      const r = handlePunctuation(lineText, remaining)
      lineText = r.line
      remaining = r.remaining
      canCenter = r.canCenter
    }

    // Number/English word breaking
    if (remaining) {
      const r = handleAlphanumeric(lineText, remaining, canCenter)
      lineText = r.line
      remaining = r.remaining
      canCenter = r.canCenter
    }

    // Don't justify title or last line of paragraph
    if (isTitle || !remaining) canCenter = false

    lines.push({
      isTitle,
      center: canCenter,
      pFirst: isFirstLine,
      pIndex,
      lineIndex: lineNum,
      text: lineText,
    })
  }

  return lines
}

// ─── Fit text to container width ────────────────────────────

/** Recursively find the longest string of BASE_CHARs that fits in one line */
function fitTextToWidth(text: string, fontSize: number, fontFamily: string): string {
  const width = _cache.cWidth
  const textWidth = measureText(text, fontSize, fontFamily)

  // 防御：measureText 异常返回 0 时避免无限递归（_charWidths 全 0 / getContext 失败等）
  if (textWidth === 0 && text.length > 0) return text

  if (textWidth === width) return text

  if (textWidth < width) {
    const added = text + BASE_CHAR
    const addedWidth = measureText(added, fontSize, fontFamily)
    if (addedWidth === width) return added
    if (addedWidth > width) return text
    return fitTextToWidth(added, fontSize, fontFamily)
  }

  const trimmed = text.slice(0, -1)
  if (!trimmed) return text
  return fitTextToWidth(trimmed, fontSize, fontFamily)
}

/** Find the exact text slice that fits within the container width */
function fitTextExact(
  text: string,
  sliceLen: number,
  fontSize: number,
  fontFamily: string,
  weight?: string | number,
): string {
  const width = _cache.cWidth
  let line = text.slice(0, sliceLen)
  let lineWidth = measureText(line, fontSize, fontFamily, weight)

  if (lineWidth <= width) return line

  // Trim from right until it fits
  while (line.length > 1 && lineWidth > width) {
    line = line.slice(0, -1)
    lineWidth = measureText(line, fontSize, fontFamily, weight)
  }
  return line
}

// ─── Join lines into pages ──────────────────────────────────

function joinLinesToPages(lines: LineItem[], opts: ResolvedOptions): Page[] {
  if (!lines.length) return []

  // Calculate max lines per page (cached)
  if (!_cache.maxLines) {
    const baseLineH = opts.fontSize * opts.lineHeight
    _cache.remainHeight = (1 / 3) * baseLineH
    _cache.maxLines = Math.floor(opts.height / baseLineH) || 1
  }

  const pages: Page[] = []
  let remaining = lines.slice(0)

  while (remaining.length > 0) {
    const page = extractPage(remaining, _cache.maxLines, opts)
    pages.push(page)
    remaining = remaining.slice(page.length)
  }

  return pages
}

function extractPage(lines: LineItem[], maxLines: number, opts: ResolvedOptions): Page {
  const page: Page = lines.slice(0, maxLines)
  const pageH = calcPageHeight(page, opts)

  let contentH = opts.height
  if (lines[0]?.isTitle) contentH -= opts.titleGap

  // Fits perfectly or close enough
  if (pageH <= contentH + _cache.remainHeight) {
    // Try to squeeze in one more line
    if (lines.length > maxLines) {
      const bigger: Page = lines.slice(0, maxLines + 1)
      const biggerH = calcPageHeight(bigger, opts)
      if (biggerH <= contentH) return bigger
    }
    // Free height cache for the line that got pushed to next page
    if (lines.length > maxLines) freeLineH(lines[maxLines])
    return page
  }

  // Too tall — reduce and retry
  if (maxLines <= 1) return page
  // Free height cache for lines being cut
  for (let i = maxLines - 1; i < maxLines; i++) freeLineH(lines[i])
  return extractPage(lines, maxLines - 1, opts)
}

// ─── Line height calculations ───────────────────────────────

function getLineHeight(line: LineItem, linesIndex: number, opts: ResolvedOptions): number {
  const key = `${line.pIndex}_${line.lineIndex}`
  const cached = _lineH[key]
  if (cached && typeof cached === 'number') return cached

  const size = line.isTitle ? opts.titleSize : opts.fontSize
  const lh = line.isTitle ? opts.titleLineHeight : opts.lineHeight

  let gap = 0
  // Paragraph first line gets extra top gap (skip for first line of page)
  if (!line.isTitle && line.lineIndex === 1 && linesIndex !== 0) {
    gap = opts.pGap
  }

  const h = size * lh + gap
  _lineH[key] = h
  return h
}

function calcPageHeight(lines: LineItem[], opts: ResolvedOptions): number {
  let h = 0
  for (let i = 0; i < lines.length; i++) {
    h += getLineHeight(lines[i], i, opts)
  }
  return h
}

function freeLineH(line: LineItem): void {
  if (!line) return
  const key = `${line.pIndex}_${line.lineIndex}`
  delete _lineH[key]
}

// ─── Punctuation avoidance (避头规则) ───────────────────────

function isEndPunctuation(char: string): boolean {
  if (!char) return false
  return END_PUNCT_HEX.has(char.charCodeAt(0).toString(16))
}

function getTrailingPunctuation(str: string): RegExpMatchArray | null {
  // Matches trailing/ending punctuation - same set as eReader getEndDot
  return str.match(
    /[\uFF0C\u3002\uFF1A\uFF1B\uFF01\uFF1F\u3001\uFF09\u300B\u300D\u3011\u002C\u002E\u003A\u003B\u0021\u003F\u005E\u0029\u003E\u007D\u005D\u2026\u007E\u0025\u00B7\u2019\u201D\u0060\u002D\u2014\u005F\u007C\u005C\u002F\uFF08\u300A\u300C\u3010\u0028\u003C\u007B\u005B\u2018\u201C\u0040\u0023\uFFE5\u0024\u0026]+$/gi,
  )
}

function handlePunctuation(line: string, remaining: string): { line: string; remaining: string; canCenter: boolean } {
  // If next line starts with an ending punctuation mark, push one char from current line
  if (!isEndPunctuation(remaining.charAt(0))) {
    return { line, remaining, canCenter: true }
  }

  let newLine = line.slice(0, -1)
  let newRemaining = line.slice(-1) + remaining

  // Check trailing punctuation on current line
  const trailing = getTrailingPunctuation(line)
  if (trailing && trailing[0].length > 0) {
    let len = trailing[0].length
    // Don't break if 3+ punctuation or almost all punctuation
    if (len >= 3 || len >= line.length - 2) {
      return { line, remaining, canCenter: true }
    }
    len += 1
    newLine = line.slice(0, -len)
    newRemaining = line.slice(-len) + remaining
    return { line: newLine, remaining: newRemaining, canCenter: false }
  }

  return { line: newLine, remaining: newRemaining, canCenter: true }
}

// ─── Number/English word breaking ───────────────────────────

function handleAlphanumeric(line: string, remaining: string, canCenter: boolean): { line: string; remaining: string; canCenter: boolean } {
  const nextChar = remaining.charAt(0)
  let transLen = 0

  if (/\d/.test(nextChar)) {
    const endNum = line.match(/[0-9]+$/)
    if (endNum && endNum[0].length < line.length) {
      transLen = endNum[0].length
    }
  }
  else if (/[a-zA-Z]/.test(nextChar)) {
    const endEn = line.match(/[a-zA-Z]+$/)
    if (endEn && endEn[0].length < line.length) {
      transLen = endEn[0].length
    }
  }

  if (transLen) {
    return {
      line: line.slice(0, -transLen),
      remaining: line.slice(-transLen) + remaining,
      canCenter: false,
    }
  }

  return { line, remaining, canCenter }
}

// ─── Helpers ────────────────────────────────────────────────

function trimAll(str: string): string {
  return str ? String(str).replace(/\s+/g, '') : ''
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
