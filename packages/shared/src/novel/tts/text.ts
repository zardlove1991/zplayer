/**
 * 听书文本工具：与具体引擎无关的纯函数。
 */

/** 章节正文 → 段落数组（按换行切分，去空行、去首尾空白） */
export function splitParagraphs(text: string): string[] {
  return text.split(/\r?\n+/).map(s => s.trim()).filter(Boolean)
}
