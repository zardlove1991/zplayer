// 频道探活传输层（批次 F）：渲染层原生 fetch 实现 shared ChannelProbeTransport。
//
// 为什么不用 shared HttpClient（与 quality-probe 同理由）：探活需要响应头
// content-type / 跟随重定向的最终 URL / body reader 读前缀即断流的连接形态，
// HttpResponse 只有 data+statusCode 表达不了。Electron 渲染层 fetch 直连无 CORS
//（main 的 onHeadersReceived 注入 ACAO）；离线 webview / SSR 页不适用——transport
// 只在 desktop main.js 顶层注入。
import {
  ChannelProbeTimeoutError,
  setChannelProbeTransport,
} from '@zplayer/shared/live'
import type { ChannelProbeResponse, ChannelProbeTransport } from '@zplayer/shared/live'

/** manifest 读取上限：master/media playlist 通常 < 100KB，512KB 防御性上限不为整包买单。 */
const MANIFEST_MAX_BYTES = 512 * 1024

/** 从 Range 头解析读取上限（`bytes=0-131071` → 131072；非法头回 8KB 小前缀）。 */
function rangeLimit(range: string): number {
  const m = range.match(/^bytes=0-(\d+)$/)
  return m ? Number(m[1]) + 1 : 8 * 1024
}

/**
 * 读响应体前缀并断流：服务器忽略 Range 回整包时（部分 IPTV 网关），读到上限即
 * reader.cancel()——不为几十 MB 的 ts 整段买单（2026-09 审计 3.6 同款教训）。
 * 返回 [文本前缀（manifest 判定用；二进制分片只取长度）, 实读字节数]。
 */
async function readPrefix(
  res: Response,
  maxBytes: number,
): Promise<{ body: string, bytesRead: number }> {
  if (!res.body) {
    const text = await res.text()
    return { body: text.slice(0, maxBytes), bytesRead: text.length }
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let out = ''
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const take = Math.min(value.byteLength, maxBytes - received)
    out += decoder.decode(take === value.byteLength ? value : value.slice(0, take), { stream: true })
    received += value.byteLength
    if (received >= maxBytes) {
      try { await reader.cancel() }
      catch { /* 连接已断 */ }
      break
    }
  }
  return { body: out, bytesRead: received }
}

const channelProbeTransport: ChannelProbeTransport = {
  async fetch(url, opts) {
    const start = Date.now()
    const controller = new AbortController()
    const onOuterAbort = () => controller.abort()
    opts.signal?.addEventListener('abort', onOuterAbort)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, opts.timeoutMs)
    try {
      const headers: Record<string, string> = {}
      // manifest 请求不带 Range（严格截断会把 m3u8 回成 2 字节）
      if (opts.range) headers.Range = opts.range
      const resp = await fetch(url, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      })
      const limit = opts.range ? rangeLimit(opts.range) : MANIFEST_MAX_BYTES
      const { body, bytesRead } = await readPrefix(resp, limit)
      const out: ChannelProbeResponse = {
        status: resp.status,
        body,
        contentType: resp.headers.get('content-type') || undefined,
        finalUrl: resp.url || url,
        bytesRead,
        elapsedMs: Date.now() - start,
      }
      // 前缀读完就释放连接（同审计 3.6：上游忽略 Range 时 cancel 防持续拉流）
      try { await resp.body?.cancel() }
      catch { /* 连接已断 */ }
      return out
    }
    catch (e: unknown) {
      if (timedOut) throw new ChannelProbeTimeoutError()
      throw e
    }
    finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onOuterAbort)
    }
  },
}

export function installChannelProbeTransport(): void {
  setChannelProbeTransport(channelProbeTransport)
}
