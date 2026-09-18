// packages/shared/src/video/utils/play-page-resolve.ts
// 播放页 URL → 真实流地址解析。CMS 资源站常给无扩展名的「播放页」地址
// （如 https://vv.jisuzyv.com/play/aOYlyyrd），页面是 DPlayer 包装页、真实 m3u8 内嵌其中。
//
// 覆盖的页面形态（新形态按此扩）：
// 1. 绝对地址字面量内嵌（JS 字符串 / HTML 属性，含 &amp; 实体还原）
// 2. 站点相对（/hls/x/index.m3u8）与协议相对（//cdn/x.m3u8）地址，按 page URL 解析
// 3. JS/JSON 转义斜杠形态（https:\/\/...m3u8），扫描前统一还原
// 4. page 本身直出/重定向到 m3u8（content-type mpegurl）：地址即流地址
// 5. JS 动态拼装抓不到字面量时：兜底探测 page + '/index.m3u8'（jisu 固定形态）
// 不支持：iframe 内嵌二层页、加密/混淆页面、APP 逻辑层（无 fetch，调用方自行跳过）。

/** 安全公网 HTTP URL 守卫：仅 http/https，拒绝 localhost/环回/私有/保留地址（防内网探测）。 */
export function isSafeOutboundHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (host === 'localhost' || host === '0.0.0.0' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false
    if (host.includes(':')) return false // IPv6（含 ::1 环回）：保守拒绝
    const quads = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    if (quads) {
      const a = Number(quads[1])
      const b = Number(quads[2])
      if (a === 0 || a === 10 || a === 127) return false
      if (a === 172 && b >= 16 && b <= 31) return false
      if (a === 192 && b === 168) return false
      if (a === 169 && b === 254) return false
      if (a === 100 && b >= 64 && b <= 127) return false
      if (a >= 224) return false // 组播 / 保留段
    }
    return true
  }
  catch {
    return false
  }
}

/** 判定是否媒体直链（与端侧 resolvePlaybackSource 的 DIRECT_MEDIA_URL 同语义）。 */
function isDirectMediaUrl(url: string): boolean {
  return /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i.test(url)
}

/** URL 边界字符：空白 / 引号 / 尖括号 / 圆括号 / 反引号（HTML 属性与 JS 字面量的天然终止符） */
function isUrlBoundary(ch: string): boolean {
  if (ch <= ' ') return true
  return ch === '\'' || ch === '"' || ch === '<' || ch === '>' || ch === '(' || ch === ')' || ch === '`'
}

/**
 * 收集页面里所有以 .{suffix} 结尾（可带 ?query）的地址 token：
 * 锚定后缀出现点 → 左右扫到边界。相对地址（/x、//host/x）也能拿到完整 token，
 * 由调用方按 page URL 解析。刻意不用正则字面量（静态安全扫描会把引号+括号
 * URL 模式误判为命令拼接）。
 */
function collectStreamTokens(text: string, suffix: string): string[] {
  const found: string[] = []
  const lower = text.toLowerCase()
  const needle = '.' + suffix
  let at = lower.indexOf(needle)
  while (at !== -1) {
    const after = at + needle.length
    const chAfter = text[after]
    // 后缀必须完整结束：紧跟边界字符或查询串开头（排除 .m3u8bak 这类误命中）
    if (chAfter === undefined || isUrlBoundary(chAfter) || chAfter === '?') {
      let start = after
      while (start > 0 && !isUrlBoundary(text[start - 1])) start--
      let end = after
      if (chAfter === '?') {
        end++
        while (end < text.length && !isUrlBoundary(text[end])) end++
      }
      if (start < end) found.push(text.slice(start, end))
    }
    at = lower.indexOf(needle, at + 1)
  }
  return found
}

/**
 * 从 HTML 提取内嵌的真实流地址（去重，m3u8 优先于 mp4）。
 * baseUrl 用于解析站点相对（/x.m3u8）与协议相对（//host/x.m3u8）地址；
 * 绝对地址提取不依赖 baseUrl。提取结果统一过出站公网守卫。
 */
export function extractStreamUrlsFromHtml(html: string, baseUrl?: string): string[] {
  // JS/JSON 字符串里斜杠常转义为 \/（真实 URL 不含 \/），扫描前统一还原
  const text = html.split('\\/').join('/')
  let pageOrigin = ''
  let pageProtocol = ''
  if (baseUrl?.startsWith('http')) {
    try {
      const parsed = new URL(baseUrl)
      pageOrigin = parsed.origin
      pageProtocol = parsed.protocol
    }
    catch {}
  }

  for (const suffix of ['m3u8', 'mp4']) {
    const resolved: string[] = []
    for (const token of collectStreamTokens(text, suffix)) {
      // HTML 属性里 query 的 & 写作 &amp;，还原成真实地址
      const url = token.split('&amp;').join('&')
      let full: string | null = null
      if (url.startsWith('https://') || url.startsWith('http://')) {
        full = url
      }
      else if (pageOrigin && url.startsWith('//')) {
        full = pageProtocol + url
      }
      else if (pageOrigin && url.startsWith('/')) {
        full = pageOrigin + url
      }
      // 其余形态（page-relative 裸文件名等）上下文不明，跳过
      if (full && isSafeOutboundHttpUrl(full) && !resolved.includes(full))
        resolved.push(full)
    }
    if (resolved.length) return resolved
  }
  return []
}

export interface PlayPageResolveOptions {
  /** 端内注入的 fetch（TV dev 需传走 /__proxy/ 的包装）；缺省用全局 fetch */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>
  /** 抓页超时，默认 8s */
  timeoutMs?: number
}

/**
 * 播放页地址 → 真实流地址。
 * 已是直链、非公网 http(s)、无 fetch、抓取失败或未提取到流地址时返回 null——
 * 调用方维持原地址走既有路径（createDPlayerLoader 对无扩展名地址会按 HLS 尝试）。
 * 提取出的流地址同样过公网守卫，防止 CMS 页面内嵌内网地址借播放器探测。
 */
export async function resolveMediaFromPlayPage(
  pageUrl: string,
  opts: PlayPageResolveOptions = {},
): Promise<string | null> {
  if (!pageUrl || isDirectMediaUrl(pageUrl)) return null
  if (!isSafeOutboundHttpUrl(pageUrl)) return null
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? (url, init) => fetch(url, init) : undefined)
  if (!fetchImpl) return null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000)
  try {
    const resp = await fetchImpl(pageUrl, { signal: controller.signal, redirect: 'follow' })
    if (!resp.ok) return null
    const contentType = (resp.headers.get('content-type') || '').toLowerCase()
    // page 本身直出/重定向到 m3u8（有些源用无扩展名地址直接吐流）：地址即流地址
    if (contentType.includes('mpegurl')) return pageUrl
    // 只对文本形态读体：提取正则漏判的媒体直链（.avi/.wmv 等）流进这里时，
    // 不能把整个媒体文件拉进内存再返回 null
    if (contentType && !(contentType.includes('text/') || contentType.includes('html') || contentType.includes('javascript') || contentType.includes('json')))
      return null
    const html = await resp.text()
    const streams = extractStreamUrlsFromHtml(html, pageUrl)
    if (streams.length) return streams[0]

    // 兜底：jisu 系固定形态 page + '/index.m3u8'（页面可能 JS 动态拼装、字面量抓不到）。
    // 用 content-type 探测验证（GET + mpegurl 判定），不是就放弃
    const guess = pageUrl.endsWith('/') ? pageUrl + 'index.m3u8' : pageUrl + '/index.m3u8'
    if (!pageUrl.includes('?') && isSafeOutboundHttpUrl(guess)) {
      const probe = await fetchImpl(guess, { signal: controller.signal, redirect: 'follow' })
      if (probe.ok && (probe.headers.get('content-type') || '').toLowerCase().includes('mpegurl'))
        return guess
    }
    return null
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
  }
}
