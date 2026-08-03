/**
 * 清洗 CMS 数据源返回的描述文本：
 * 1. 去除 HTML 标签（<p>、<br>、<span> 等）
 * 2. 解码 HTML 实体（&amp;nbsp; &nbsp; &amp; &lt; &gt; 等，支持多重编码）
 * 3. 替换 Unicode 不间断空格 (U+00A0)
 * 4. 合并多余空白
 */
export function cleanDesc(raw: string): string {
  if (!raw) return ''
  let s = raw
  // 去除 HTML 标签
  s = s.replace(/<[^>]*>/g, '')
  // 循环解码 HTML 实体，处理 &amp;nbsp; 这类多重编码
  for (let i = 0; i < 3; i++) {
    const prev = s
    s = s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (s === prev) break // 没有变化就停止
  }
  // 替换 Unicode 不间断空格 (U+00A0)
  s = s.replace(/ /g, ' ')
  // 合并多余空白
  s = s.replace(/[ \t]+/g, ' ')
  s = s.replace(/\n\s*\n/g, '\n')
  return s.trim()
}
