/**
 * 本地 TXT 小说解析 —— 章节切分 + 文件名元信息（纯函数，无平台依赖）。
 *
 * 切分策略：按行首「第X章/回」标题行切（含汉字/数字序号），切出 <2 个有效章节时
 * 整本退化为单章（title 取文件名）。序号合法性校验防止把正文里的引用行误切
 * （如「在第三章里说过」不在行首不匹配；「第三章」单独成行但后面还有其他文字时
 * 只要行短于 40 字仍视为标题行，容纳「第三章 风云初动」式标题）。
 *
 * 输出为基于同一文本串的 [start, end) 字符偏移（end 不含）——平台层只需持久化
 * 原始文本一份，adapter 按偏移切片，内存/磁盘都只存一份全文。
 */

export interface LocalNovelChapterSlice {
  /** 章节 id（本地书内唯一，按序号生成如 "1"） */
  id: string
  title: string
  /** 正文起始偏移（含） */
  start: number
  /** 正文结束偏移（不含） */
  end: number
}

/** 标题行最长长度——超过视为正文引用行，不切 */
const MAX_TITLE_LEN = 40

/**
 * 行首章节标题：第 + 数字/汉字数字 + 章/回。
 * 「章/回」之后必须跟分隔符（空白/标点）或行尾 —— 容纳「第一章 风起」「第三章（终）」
 * 「第三章」；排除正文行「第一章末尾」「第二天早上」（天非章/回，天然排除）。
 */
const CHAPTER_HEADING_RE = /^\s*第\s*[0-9０-９一二三四五六七八九十百千万零两]+\s*[章回](?=\s|$|[、，.。:：·～\-—_()（）\[\]【】「」『』！!？?])/

/** 规范化文本：去 BOM、CRLF→LF、去行尾空白（切分偏移基于规范化后的文本） */
export function normalizeLocalNovelText(text: string): string {
  return text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n')
}

/** 切分章节。返回按序排列的切片；无法识别章节结构时返回单个整本切片。 */
export function splitLocalNovelChapters(text: string): LocalNovelChapterSlice[] {
  const lines: Array<{ start: number, end: number, text: string }> = []
  let lineStart = 0
  for (;;) {
    const nl = text.indexOf('\n', lineStart)
    const end = nl === -1 ? text.length : nl
    const lineText = text.slice(lineStart, end)
    if (lineText.trim()) lines.push({ start: lineStart, end, text: lineText })
    if (nl === -1) break
    lineStart = nl + 1
  }

  const hits: Array<{ start: number, title: string }> = []
  for (const line of lines) {
    const trimmed = line.text.trim()
    if (trimmed.length <= MAX_TITLE_LEN && CHAPTER_HEADING_RE.test(line.text)) {
      hits.push({ start: line.start, title: trimmed })
    }
  }

  // 少于 2 个标题不认为识别出章节结构（单标题可能是正文巧合），整本单章
  if (hits.length < 2) {
    return [{
      id: '1',
      title: '全文',
      start: 0,
      end: text.length,
    }]
  }

  const slices: LocalNovelChapterSlice[] = []
  for (let i = 0; i < hits.length; i++) {
    // 章节正文 = 标题行结束（跳过标题后的换行）到下一标题行开始；
    // 首章额外并入其之前的全部内容（楔子/序章/简介等不被标题正则识别的前言）
    const bodyStart = text.indexOf('\n', hits[i]!.start)
    const contentStart = bodyStart === -1 ? text.length : bodyStart + 1
    const contentEnd = i + 1 < hits.length ? hits[i + 1]!.start : text.length
    slices.push({
      id: String(i + 1),
      title: hits[i]!.title,
      start: i === 0 ? 0 : contentStart,
      end: contentEnd,
    })
  }
  return slices
}

/**
 * 从文件名提取书名/作者。支持「书名-作者」「书名_作者」「书名（作者）」等常见命名，
 * 提取失败时 author 为空、title 为去扩展名文件名。
 */
export function parseLocalNovelFileName(fileName: string): { title: string, author: string } {
  const base = (fileName || '').replace(/\.(txt|text)$/i, '').trim() || '未命名'
  // （作者）尾缀
  const paren = base.match(/^(.*?)[(（]\s*([^)）]{1,20})\s*[)）]\s*$/)
  if (paren && paren[1]!.trim()) {
    return { title: cleanTitle(paren[1]!), author: paren[2]!.trim() }
  }
  // 书名 - 作者 / 书名_作者（分隔符两侧都非空才算）
  const dash = base.match(/^(.{1,60}?)\s*[-—_]\s*(\S{1,20})$/)
  if (dash && dash[1]!.trim() && dash[2]!.trim()) {
    return { title: cleanTitle(dash[1]!), author: dash[2]!.trim() }
  }
  return { title: cleanTitle(base), author: '' }
}

function cleanTitle(s: string): string {
  return s.replace(/\s+/g, ' ').trim() || '未命名'
}
