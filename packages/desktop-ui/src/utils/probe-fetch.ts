// 探测桥渲染层实现（P4 探测下沉唯一缝的 Electron 臂）：渲染层 fetch + readPrefix。
// Electron 渲染层直连无 CORS（session.webRequest 注 ACAO）；Tauri 臂在
// apps/desktop-tauri/src/platform/tauri.ts（invoke http_fetch 前缀模式 + cancelKey）。
// desktop-ui/shared/app-core 禁 @tauri-apps/*（verify:desktop-platform 边界检查器）。
import type { PlatformProbeRequest, PlatformProbeResponse } from '../platform/types'

/** channel-probe manifest 请求读上限（探测不拉整段直播流）。 */
export const MANIFEST_MAX_BYTES = 512 * 1024

/**
 * 读响应体前 maxBytes 字节并解码为文本：Range 尽量让服务器只回头部；服务器忽略
 * Range 回整包时，body reader 读够即 cancel 断流（不为几十 MB 的媒体列表买单）。
 * 与 quality-probe/channel-probe 渲染层旧实现同语义（P4 收编唯一实现）。
 */
export async function readResponsePrefix(res: Response, maxBytes: number): Promise<{ body: string, bytesRead: number }> {
  if (!res.body) {
    // 无流式 body 的环境退化（理论不会，Chromium 恒有）
    const text = await res.text()
    return { body: text, bytesRead: text.length }
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let out = ''
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    // 先截再解码：忽略 Range 的服务器单 chunk 可能几 MB，只解码前缀部分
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

/** 渲染层 probeFetch 实现（Electron 网络桥消费）：前缀读取 + 超时/取消 + 重定向落点。 */
export async function rendererProbeFetch(req: PlatformProbeRequest): Promise<PlatformProbeResponse> {
  const start = Date.now()
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort()
  // 已中止的调用短路（审核 P2：批量探活共享 signal 时的滞留监听/定时器）
  if (req.signal?.aborted) throw new Error('Aborted')
  req.signal?.addEventListener('abort', onOuterAbort)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, req.timeoutMs)
  try {
    const headers: Record<string, string> = {}
    if (req.range) headers.Range = req.range
    const resp = await fetch(req.url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    })
    const { body, bytesRead } = await readResponsePrefix(resp, req.maxBytes)
    const out: PlatformProbeResponse = {
      status: resp.status,
      bodyText: body,
      contentType: resp.headers.get('content-type') || undefined,
      finalUrl: resp.url || req.url,
      bytesRead,
      elapsedMs: Date.now() - start,
    }
    // 前缀读完就释放连接（同审计 3.6：上游忽略 Range 时 cancel 防持续拉流）
    try { await resp.body?.cancel() }
    catch { /* 连接已断 */ }
    return out
  }
  catch (e: unknown) {
    if (timedOut) throw new Error('Request timeout')
    throw e
  }
  finally {
    // 批量探活共享 signal：每次探测必须摘除自己的监听（审核 P2：监听器滞留泄漏）
    clearTimeout(timer)
    req.signal?.removeEventListener('abort', onOuterAbort)
  }
}
