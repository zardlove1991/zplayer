/**
 * m3u8 ad-strip + URI rewrite（桌面端）
 *
 * 算法与主项目 src/utils/m3u8-ad-strip/index.ts 保持一致（H5/APP 双端统一）。
 * 桌面端差异：
 *   - 无 uni 全局 → recordStripMiss / readStripMissLog 用 localStorage
 *   - 无 /__proxy/ → URI 重写只做"相对路径 → 绝对 + 继承 master query"，不包代理前缀
 *
 * 接入方式：hls.js 自定义 loader（见 ad-strip-loader.ts），请求 playlist 时即时 strip，
 * 段请求 (.ts) 走默认 loader 兜底。
 */

// 广告注入器 CDN 白名单 (子串匹配): feifei / ffzy (5 段时长模式) + 量子资源系列
// (cdnlzXX / lz-cdnN)。未来加新域只需往正则里加 token。
const AD_CDN_RE = /feifei|ffzy|cdnlz|lz-cdn/

export function isAdCdn(hostname: string): boolean {
  return AD_CDN_RE.test(hostname)
}

/** 从 URL 提取 hostname（去掉协议 / 端口 / 路径）。 */
export function extractHostname(url: string): string {
  if (!url) return ''
  const m = url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i)
  if (!m) return ''
  const authority = m[1]
  const atIdx = authority.lastIndexOf('@')
  const hostPart = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
  const colonIdx = hostPart.indexOf(':')
  return colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
}

export interface StripOptions {
  baseUrl: string
  hostname: string
  rewriteUri: (line: string) => string
  logTag?: string
}

/**
 * 把 m3u8 文本处理成"无广告段 + URI 已重写"的文本。
 * 算法与主项目 index.ts 完全一致（见其顶部注释，这里不复述细节）。
 */
export function stripM3u8Ads(text: string, opts: StripOptions): string {
  const { baseUrl, hostname, rewriteUri, logTag = 'm3u8-ad-strip' } = opts
  const lines = text.split('\n')

  // 非白名单域: 纯 URI 重写
  if (!isAdCdn(hostname)) return lines.map(rewriteUri).join('\n')

  // AD_PATTERNS[0]: feifei/ffzy —— 匹配只用前 3 段时长签名 (4.87/3.33/6.37, 跨域稳定),
  // 实际 strip 整块 blockLen=5 段 (广告块 ~5 段 / ~20s)。尾部时长会漂移 (1.73/3.33 vs
  // 2.10/2.97), 不作为判据。
  // AD_PATTERNS[1]: ffzy-online6 系 4 段广告块 (DISC 成对包夹, ~17.4s) —— 前 3 段签名
  // 6.96/3.76/2.80, blockLen=4 (2026-08-02 实测 super.ffzy-online6.com)。
  // 见主项目 index.ts AD_PATTERNS 注释。
  const AD_PATTERNS: { pattern: number[], tolerance: number, blockLen: number }[] = [
    { pattern: [4.87, 3.33, 6.37], tolerance: 0.15, blockLen: 5 },
    { pattern: [6.96, 3.76, 2.80], tolerance: 0.15, blockLen: 4 },
  ]

  const extinfIdx: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (/^#EXTINF:/.test(lines[i].trim())) extinfIdx.push(i)
  }

  const extinfDurs: number[] = []
  for (const idx of extinfIdx) {
    const m = lines[idx].trim().match(/^#EXTINF:([0-9.]+)/)
    extinfDurs.push(m ? parseFloat(m[1]) : 999)
  }

  const stripSet = new Set<number>()
  let strippedTotal = 0
  for (let patIdx = 0; patIdx < AD_PATTERNS.length; patIdx++) {
    const { pattern, tolerance, blockLen } = AD_PATTERNS[patIdx]
    for (let i = 0; i <= extinfIdx.length - pattern.length; i++) {
      if (stripSet.has(extinfIdx[i])) continue
      let match = true
      for (let j = 0; j < pattern.length; j++) {
        if (Math.abs(extinfDurs[i + j] - pattern[j]) >= tolerance) { match = false; break }
      }
      if (match) {
        const end = Math.min(i + blockLen, extinfIdx.length)
        for (let k = i; k < end; k++) {
          stripSet.add(extinfIdx[k])
          stripSet.add(extinfIdx[k] + 1)
        }
        strippedTotal += (end - i)
        i = end - 1
      }
    }
  }

  // 量子资源广告块: 动态 run-length 检测。
  // 找连续 ≥ 5 段精确 4.000s 的 run, 若其后紧邻 ≤ 4.000s 的 transition 段 → 整个 run + transition 都是广告。
  const AD_RUN_MIN_LENGTH = 5
  const AD_DUR_TOLERANCE = 0.01
  const AD_TRANSITION_MAX = 4.000 + AD_DUR_TOLERANCE
  let i = 0
  while (i < extinfIdx.length) {
    if (Math.abs(extinfDurs[i] - 4.000) >= AD_DUR_TOLERANCE) { i++; continue }
    let j = i
    while (j < extinfIdx.length && Math.abs(extinfDurs[j] - 4.000) < AD_DUR_TOLERANCE) j++
    const runLen = j - i
    if (runLen < AD_RUN_MIN_LENGTH) { i = j; continue }
    const hasTransition = j < extinfIdx.length && extinfDurs[j] <= AD_TRANSITION_MAX
    if (!hasTransition) { i = j; continue }
    for (let k = i; k <= j; k++) {
      if (!stripSet.has(extinfIdx[k])) {
        stripSet.add(extinfIdx[k])
        stripSet.add(extinfIdx[k] + 1)
        strippedTotal += 1
      }
    }
    i = j + 1
  }

  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (stripSet.has(i)) continue
    out.push(rewriteUri(lines[i]))
  }

  if (strippedTotal > 0) {
    const short = baseUrl.split('?')[0].split('/').pop() || 'm3u8'
    console.log(`[${logTag}] removed ${strippedTotal} ad segments from ${short}`)
  } else if (isAdCdn(hostname)) {
    console.warn(`[${logTag}] 0 segments matched AD_PATTERNS on ${hostname}, possible pattern drift`)
    recordStripMiss(baseUrl, hostname, extinfDurs)
  }

  return out.join('\n')
}

// === 0-命中现场留档 (localStorage 版, 主项目用 uni.getStorageSync) ===
const STRIP_MISS_KEY = '__m3u8_strip_miss_log__'
const STRIP_MISS_MAX = 20

function recordStripMiss(baseUrl: string, hostname: string, extinfDurs: number[]): void {
  try {
    const entry = {
      t: Date.now(),
      baseUrl: baseUrl.slice(0, 256),
      hostname,
      durs: extinfDurs.slice(0, 400),
    }
    let log: any[] = []
    try {
      const raw = localStorage.getItem(STRIP_MISS_KEY)
      if (raw) log = JSON.parse(raw) || []
    } catch {}
    log.unshift(entry)
    if (log.length > STRIP_MISS_MAX) log = log.slice(0, STRIP_MISS_MAX)
    try { localStorage.setItem(STRIP_MISS_KEY, JSON.stringify(log)) } catch {}
  } catch {}
}

export function readStripMissLog(): any[] {
  try {
    const raw = localStorage.getItem(STRIP_MISS_KEY)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

export function clearStripMissLog(): void {
  try { localStorage.removeItem(STRIP_MISS_KEY) } catch {}
}

// === URI 重写 ===
/**
 * 桌面端 URI 重写: 相对路径 → 绝对 URL (保留 master query 鉴权 token)。
 * 幂等: 已是绝对 URL 原样返回。
 */
export function defaultRewriteUri(line: string, baseUrl: string): string {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return line
  return resolveRelativeUrl(trimmed, baseUrl)
}

/**
 * 解析相对 URL, 保留 base 的 query string。
 * WHATWG `new URL(ref, base)` 不继承 base query (与 RFC 3986 §5.3 不同),
 * ffzy 系 master 的 sign= 等鉴权 token 在 variant/segment 上必须显式合并。
 * 见主项目 index.ts::resolveRelativeUrl 完整注释。
 */
export function resolveRelativeUrl(ref: string, baseUrl: string): string {
  const trimmedRef = ref.trim()
  if (!trimmedRef) return ref

  let absolute: string
  try {
    absolute = new URL(trimmedRef, baseUrl).toString()
  } catch {
    return ref
  }

  const masterQsIdx = baseUrl.indexOf('?')
  if (masterQsIdx === -1) return absolute

  const masterQs = baseUrl.slice(masterQsIdx + 1).split('#')[0]
  if (!masterQs) return absolute

  const queryIdx = absolute.indexOf('?')
  const hashIdx = absolute.indexOf('#')
  let absolutePath: string
  let variantQs: string
  let absHash: string
  if (queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx)) {
    absolutePath = absolute.slice(0, queryIdx)
    if (hashIdx > queryIdx) {
      variantQs = absolute.slice(queryIdx + 1, hashIdx)
      absHash = absolute.slice(hashIdx)
    } else {
      variantQs = absolute.slice(queryIdx + 1)
      absHash = ''
    }
  } else if (hashIdx >= 0) {
    absolutePath = absolute.slice(0, hashIdx)
    variantQs = ''
    absHash = absolute.slice(hashIdx)
  } else {
    absolutePath = absolute
    variantQs = ''
    absHash = ''
  }

  const merged = new URLSearchParams(masterQs)
  if (variantQs) {
    for (const [k, v] of new URLSearchParams(variantQs)) {
      if (!merged.has(k)) merged.set(k, v)
    }
  }
  const qs = merged.toString()
  return qs ? `${absolutePath}?${qs}${absHash}` : `${absolutePath}${absHash}`
}

/** URL → 短 hash (诊断留档文件名用)。 */
export function hashUrl(url: string): string {
  let h = 0
  for (let i = 0; i < url.length; i++) {
    h = ((h << 5) - h) + url.charCodeAt(i)
    h |= 0
  }
  return Math.abs(h).toString(36).padStart(7, '0')
}
