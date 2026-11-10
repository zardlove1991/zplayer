// 频道探活传输层（批次 F，P4 探测下沉收编）：渲染层 fetch 实现 shared ChannelProbeTransport。
//
// P4 变化：传输实现统一走 platform.network.probeFetch 缝（Electron 臂=渲染层 fetch
// readPrefix、Tauri 臂=Rust http_fetch 前缀模式 + cancelKey 映射）——两壳共用同一份
// 编排，installChannelProbeTransport 在两壳 createDesktopApp 恒注入。
// 为什么不用 shared HttpClient（与 quality-probe 同理由）：探活需要响应头
// content-type / 跟随重定向的最终 URL / body reader readPrefix 断流形态，
// HttpResponse 只有 data+statusCode 表达不了。
import {
  ChannelProbeTimeoutError,
  setChannelProbeTransport,
} from '@zplayer/shared/live'
import type { ChannelProbeResponse, ChannelProbeTransport } from '@zplayer/shared/live'
import { getDesktopPlatform } from '../platform/current'
import type { DesktopNetworkBridge } from '../platform/types'
import { MANIFEST_MAX_BYTES } from './probe-fetch'

/** 从 Range 头解析读取上限（`bytes=0-131071` → 131072；非法头回 8KB 小前缀）。 */
function rangeLimit(range: string): number {
  const m = range.match(/^bytes=0-(\d+)$/)
  return m ? Number(m[1]) + 1 : 8 * 1024
}

/**
 * 探测桥缝 → shared ChannelProbeTransport 适配：ChannelProbeResponse 与
 * PlatformProbeResponse 字段同名对齐，只做超时错误分类（ChannelProbeTimeoutError
 * 是 shared 探活预算机的语义信号——超时与失败在 UI 有区分文案）。
 */
function makeChannelProbeTransport(network: DesktopNetworkBridge): ChannelProbeTransport {
  return {
    async fetch(url, opts) {
      try {
        const r = await network.probeFetch({
          url,
          // manifest 请求不带 Range（严格截断会把 m3u8 回成 2 字节）
          range: opts.range,
          timeoutMs: opts.timeoutMs,
          maxBytes: opts.range ? rangeLimit(opts.range) : MANIFEST_MAX_BYTES,
          signal: opts.signal,
        })
        const out: ChannelProbeResponse = {
          status: r.status,
          body: r.bodyText,
          contentType: r.contentType,
          finalUrl: r.finalUrl,
          bytesRead: r.bytesRead,
          elapsedMs: r.elapsedMs,
        }
        return out
      }
      catch (e: unknown) {
        if (e instanceof Error && e.message.includes('Request timeout')) throw new ChannelProbeTimeoutError()
        throw e
      }
    },
  }
}

/** 两壳统一注入点（createDesktopApp 调用；平台未注入或缝缺失时跳过——探测入口自然隐藏）。 */
export function installChannelProbeTransport(): void {
  try {
    const network = getDesktopPlatform().network
    if (typeof network.probeFetch !== 'function') return
    setChannelProbeTransport(makeChannelProbeTransport(network))
  }
  catch { /* 平台未注入（desktop-ui 单测环境）——探测入口自然隐藏 */ }
}
