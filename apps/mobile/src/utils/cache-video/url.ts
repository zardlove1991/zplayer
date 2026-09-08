/**
 * 绝对 URL 解析 —— 与 `new URL(rel, base).toString()` 语义等价，但不依赖 `URL` 全局。
 *
 * 动机：APP 老 webview 的 JS 运行时可能没有 `URL` 构造函数（仅在 H5 / 现代 V8 / Node 有）。
 * 直接 `new URL(...)` 在 APP 端会抛 `ReferenceError: URL is not defined`，导致
 * "缓存此集"整条链路在 APP 上挂掉。这里提供一个纯字符串实现兜底。
 *
 * 行为对照：
 * - 已含 scheme（http/https/...）的 ref → 直接返回 ref
 * - 以 `//` 开头的 protocol-relative → 继承 base 的 protocol
 * - 以 `/` 开头的 absolute-path → 替换 base 的 path 部分
 * - 其他相对路径 → 按 base 的目录 + ref 拼接，并 normalize（处理 `.` / `..`）
 *
 * 不处理：query/fragment 的复杂编码（m3u8 段 URL 不需要）、IDN 域名（CDN 场景用不到）。
 */

const HAS_URL_GLOBAL = typeof (globalThis as any).URL === 'function'

export function resolveAbsoluteUrl(rel: string, base: string): string {
  if (!rel) return base

  // 1) 绝对 URL（已含 scheme）—— 任何 URL 全局/字符串处理都一致
  if (/^[a-z][a-z0-9+.-]*:/i.test(rel)) return rel

  // 2) 协议相对（//cdn.com/x）—— 继承 base 的 protocol
  if (rel.startsWith('//')) {
    const protoEnd = base.indexOf('://')
    if (protoEnd >= 0) return base.slice(0, protoEnd + 1) + rel
    return rel
  }

  // 3) 有 URL 全局时优先用 —— H5 / V8 / Node 上的标准实现
  if (HAS_URL_GLOBAL) {
    try {
      return new (globalThis as any).URL(rel, base).toString()
    }
    catch {
      // 降级到字符串实现
    }
  }

  // 4) 字符串降级实现
  return resolveByString(rel, base)
}

function resolveByString(rel: string, base: string): string {
  // 拆 base：scheme://authority/path?query#fragment
  const m = base.match(/^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(.*)$/i)
  if (!m) return rel // base 不是合法 URL，原样回退（调用方会过滤/报错）

  const scheme = m[1]
  const authority = m[2]
  const basePath = m[3] || '/'
  const suffix = m[4] || ''

  let path: string
  if (rel.startsWith('/')) {
    // 绝对路径：替换 base.path
    path = normalizePath(rel)
  }
  else {
    // 相对路径：相对 base 所在目录（去掉最后一段）
    const lastSlash = basePath.lastIndexOf('/')
    const dir = lastSlash >= 0 ? basePath.slice(0, lastSlash + 1) : '/'
    path = normalizePath(dir + rel)
  }

  return `${scheme  }//${  authority  }${path  }${suffix}`
}

/**
 * Normalize a path: collapse `.` / `..` segments, collapse `//` to `/`.
 * 处理 `..` 越界时停在根目录（与 WHATWG URL 行为一致）。
 */
function normalizePath(p: string): string {
  // 保留前导 `/`
  const leading = p.startsWith('/') ? '/' : ''
  const parts = p.split('/').filter(s => s.length > 0)
  const stack: string[] = []
  for (const seg of parts) {
    if (seg === '.') continue
    if (seg === '..') {
      // 不能跳出根
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop()
      else if (!leading) stack.push('..')
      continue
    }
    stack.push(seg)
  }
  return leading + stack.join('/')
}