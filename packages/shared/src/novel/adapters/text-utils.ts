/**
 * 规则书源正文处理的纯函数工具（无 DOM 依赖，便于单测）。
 *
 * 语义对齐 so-novel 的 ChapterFilter / ChapterFormatter：
 *   - decodeQsbsBase64: 解码 qsbs.bb('...') base64 脚本（特定规则站正文），并剥离包裹的 <script> 块
 *   - applyFilterTxt:   按正则删除正文中的广告/站点尾巴（作用于含标签的原始 HTML）
 *   - normalizeParagraphHtml: 把段落分隔（<br> / 闭合标签 / paragraphTag）归一化为 \n
 */

/** 标准 base64 → UTF-8 字符串（不依赖 atob/Buffer，兼容 uni-app 各端） */
export function base64DecodeUtf8(input: string): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const clean = input.replace(/[^A-Za-z0-9+/=]/g, '')
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const ch of clean) {
    if (ch === '=') break
    buffer = (buffer << 6) | chars.indexOf(ch)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  const arr = Uint8Array.from(bytes)
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(arr)
  }
  // TextDecoder 不可用时的兜底实现（三字节/四字节 UTF-8 解码）
  let out = ''
  for (let i = 0; i < arr.length;) {
    const c1 = arr[i]
    if (c1 < 0x80) { out += String.fromCharCode(c1); i += 1 }
    else if (c1 < 0xe0) { out += String.fromCharCode(((c1 & 0x1f) << 6) | (arr[i + 1] & 0x3f)); i += 2 }
    else if (c1 < 0xf0) {
      out += String.fromCharCode(((c1 & 0x0f) << 12) | ((arr[i + 1] & 0x3f) << 6) | (arr[i + 2] & 0x3f))
      i += 3
    }
    else {
      out += String.fromCharCode(((c1 & 0x07) << 18) | ((arr[i + 1] & 0x3f) << 12) | ((arr[i + 2] & 0x3f) << 6) | (arr[i + 3] & 0x3f))
      i += 4
    }
  }
  return out
}

/**
 * 解码特定规则站等站点的 qsbs base64 正文：
 * `<script>document.writeln(qsbs.bb('...'))</script>` → 解码后的 HTML 文本。
 *
 * 与 so-novel 的 sourcePost/sourceScript 规则一致：整个「仅含 writeln 调用」的 <script> 块被
 * 替换为解码内容；其余 <script> 块（qsbs 定义等 JS）直接剥离 —— node-html-parser 的
 * textContent 会把 script 内容当作文本返回，必须清掉，否则解码器 JS 会混入正文。
 */
export function decodeQsbsBase64(html: string): string {
  if (!html || !html.includes('qsbs.bb')) return html
  const decoded = html.replace(
    /<script[^>]*>([\s\S]*?)<\/script>/gi,
    (_whole, inner: string) => {
      const m = /^\s*document\.writeln\(\s*qsbs\.bb\('([^']+)'\)\s*\)\s*;?\s*$/.exec(inner)
      return m ? base64DecodeUtf8(m[1]) : ''
    },
  )
  // 兜底：裸 writeln 调用（未包在 <script> 中）
  return decoded.replace(
    /document\.writeln\(\s*qsbs\.bb\('([^']+)'\)\s*\)/gi,
    (_match, b64: string) => base64DecodeUtf8(b64),
  )
}

/** 按 filterTxt 正则删除正文中的广告文本（so-novel filterTxt 语义，作用于含标签的原始 HTML） */
export function applyFilterTxt(text: string, filterTxt?: string): string {
  if (!filterTxt || !text) return text
  try {
    return text.replace(new RegExp(filterTxt, 'g'), '')
  }
  catch {
    return text
  }
}

/**
 * 剥掉 <script>/<style> 块（连同内容），防止 node-html-parser 的 textContent
 * 把脚本代码当作文本混入正文。decodeQsbsBase64 已处理 qsbs 站点的 script；
 * 此函数兜底其余站点正文容器内的统计/广告脚本。
 */
export function stripScriptStyle(html: string): string {
  if (!html) return html
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
}

export interface ParagraphNormalizeOptions {
  /** so-novel paragraphTag：段落分隔正则（如 '<br>+'） */
  paragraphTag?: string
  /** so-novel paragraphTagClosed：正文为闭合段落标签（如 <p>段落</p>） */
  paragraphTagClosed?: boolean
  /** 旧 schema lineBreak: 'br' */
  lineBreak?: 'br'
}

/**
 * 把正文容器的 innerHTML 归一化为「段间一个 \n」的 HTML 文本。
 * 优先级：paragraphTag > paragraphTagClosed > br。
 */
export function normalizeParagraphHtml(innerHtml: string, opts: ParagraphNormalizeOptions): string {
  if (!innerHtml) return ''

  if (opts.paragraphTag) {
    try {
      return innerHtml.replace(new RegExp(opts.paragraphTag, 'g'), '\n')
    }
    catch {
      // 非法正则回退到 <br> 处理
    }
  }

  if (opts.paragraphTagClosed) {
    // 对齐 so-novel：非 <p> 闭合标签统一视为段落分隔（<span>段落</span> → 段落），<br> 同样换行
    return innerHtml
      .replace(/<\/[a-zA-Z][\w-]*>/g, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
  }

  // lineBreak: 'br' / 默认 br 分句
  return innerHtml.replace(/<br\s*\/?>/gi, '\n')
}