// 画质探测器（批次 C 一级）：渲染层原生 fetch 拉 master m3u8 头 64KB 解析最高档短边高度。
//
// 为什么不用 shared HttpClient（计划明确）：m3u8 头部读取要 Range 分片前缀 + body
// reader 读够即断流的连接形态（与 hls.js loader 同款），HttpClient 整包抽象拿不到
// 分片前缀语义。Electron 渲染层 fetch 直连无 CORS；TV 接入时（批次 D 后）下沉
// app-core 同一实现，真机 CapacitorHttp 态 fetch 会撞 CORS——届时如实标「未测到」。
//
// 一级只做 master playlist（多码率源的 STREAM-INF）。单码率源（大量采集站）master
// 里什么都没有，SPS 分片下沉解析是二级（后置）——如实显示「未知」，播放后实测回写。
import { parseBestHeight, useVideoQualityStore } from '@zplayer/shared/video'
import { getDesktopPlatform } from '../platform/current'

/** 画质探测可用性：forceNetworkBridge 壳（Tauri）渲染层 fetch 必 CORS 失败、结论以
 *  「失败」短 TTL 落库误导徽标——入口直接关死（徽标停在「未测到」琥珀态，不落库）。
 *  P4 探测下沉走 Rust 桥后放开。平台未注入（仅 desktop-ui 单测环境，生产壳恒注入）
 *  沿用可用语义，不打断既有单测。 */
export function isQualityProbeAvailable(): boolean {
  try {
    return getDesktopPlatform().capabilities.forceNetworkBridge !== true
  }
  catch {
    return true
  }
}

/** m3u8 读取上限：master playlist 通常 < 1KB，64KB 足够且不为整包买单。 */
const M3U8_MAX_BYTES = 64 * 1024
/** 单条探测死线。 */
export const QUALITY_PROBE_TIMEOUT_MS = 8000

/** 直链/媒体分片扩展名：没有播放清单可解析，直接判「未知」不浪费请求。 */
const DIRECT_MEDIA_RE = /\.(mp4|mkv|webm|flv|ts|mpd)(?:[?#]|$)/i

export type QualityProbeOutcome
  = | { kind: 'height', height: number }
    | { kind: 'unknown' }
    | { kind: 'error', error: string }

/**
 * 读响应体前 N 字节：Range 尽量让服务器只回头部；服务器忽略 Range 回整包时，
 * body reader 读够即 cancel 断流（不为几十 MB 的媒体列表买单）。
 */
async function readPrefix(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    // 无流式 body 的环境退化（理论不会，Chromium 恒有）
    return await res.text()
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
  return out
}

/** 拉 master m3u8 头部并解析最高档短边高度。 */
export async function probeMasterQuality(url: string, signal?: AbortSignal): Promise<QualityProbeOutcome> {
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort()
  signal?.addEventListener('abort', onOuterAbort)
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, QUALITY_PROBE_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=0-${M3U8_MAX_BYTES - 1}` },
      signal: controller.signal,
    })
    if (!res.ok) {
      // 403/401 防盗链、5xx 网关错误页：如实上报，徽标按原因短标签展示
      return { kind: 'error', error: `HTTP ${res.status}` }
    }
    const text = await readPrefix(res, M3U8_MAX_BYTES)
    // 内容嗅探（剥 BOM）：share/<hex> 播放页 HTML / 错误页不是播放清单
    const trimmed = text.replace(/^\uFEFF/, '').trimStart()
    if (!trimmed.startsWith('#EXTM3U')) {
      return { kind: 'error', error: '非播放列表内容' }
    }
    const height = parseBestHeight(trimmed)
    return height ? { kind: 'height', height } : { kind: 'unknown' }
  }
  catch (e: any) {
    if (timedOut) return { kind: 'error', error: `请求超时（>${Math.round(QUALITY_PROBE_TIMEOUT_MS / 1000)}s）` }
    if (signal?.aborted) return { kind: 'error', error: '已中止' }
    return { kind: 'error', error: e?.message || '网络错误' }
  }
  finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
  }
}

/**
 * 候选探测入口：播放地址 → QualityEntry（写缓存用的完整形态）。
 * - 直链（mp4 等）不浪费请求，直接「未知」；
 * - 播放页 HTML（中转页）会走到内容嗅探判 error——一级不做 play-page 解析（播放链已有）。
 */
export async function probeQualityEntry(playUrl: string | undefined, signal?: AbortSignal) {
  const timestamp = Date.now()
  if (!playUrl || DIRECT_MEDIA_RE.test(playUrl)) {
    return { from: 'probe' as const, timestamp }
  }
  const out = await probeMasterQuality(playUrl, signal)
  if (out.kind === 'height') return { from: 'probe' as const, height: out.height, timestamp }
  if (out.kind === 'unknown') return { from: 'probe' as const, timestamp }
  return { from: 'probe' as const, error: out.error, timestamp }
}

/**
 * 播放实测回写（from:'play'）：video.videoHeight 是解码出来的真实分辨率。
 * loadedmetadata 时已就绪；ABR 升档时经 resize 事件再次上报（merge 规则取 max）。
 * 返回解绑函数（换集 destroyPlayer 时调用）。
 */
export function bindPlaybackQuality(
  video: HTMLVideoElement,
  ctx: () => { siteId: string, vodId: string },
): () => void {
  const store = useVideoQualityStore()
  const report = () => {
    const height = video.videoHeight
    if (!height || height <= 0) return
    const { siteId, vodId } = ctx()
    if (!siteId || !vodId) return
    store.record(siteId, vodId, { from: 'play', height, timestamp: Date.now() })
  }
  report()
  video.addEventListener('resize', report)
  return () => video.removeEventListener('resize', report)
}
