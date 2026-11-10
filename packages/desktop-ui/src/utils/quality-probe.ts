// 画质探测器（批次 C 一级）：拉 master m3u8 头 64KB 解析最高档短边高度。
//
// P4 探测下沉：传输层经 setQualityProbeTransport 注入（createDesktopApp 统一注入
// platform.network.probeFetch 缝——Electron 臂=渲染层 fetch readPrefix、Tauri 臂=
// Rust http_fetch 前缀模式）。未注入（desktop-ui 单测环境）走渲染层 fetch 缺省臂，
// 沿用批次 C 原语义。为什么不用 shared HttpClient（计划明确）：m3u8 头部读取要
// Range 分片前缀 + body reader 读够即断流的连接形态（与 hls.js loader 同款），
// HttpClient 整包抽象拿不到分片前缀语义。
//
// 一级只做 master playlist（多码率源的 STREAM-INF）。单码率源（大量采集站）master
// 里什么都没有，SPS 分片下沉解析是二级（后置）——如实显示「未知」，播放后实测回写。
import { parseBestHeight, useVideoQualityStore } from '@zplayer/shared/video'
import { getDesktopPlatform } from '../platform/current'
import type { PlatformProbeRequest, PlatformProbeResponse } from '../platform/types'
import { rendererProbeFetch } from './probe-fetch'

/** 画质探测传输缝（P4）：probeFetch 同形态函数。 */
export type QualityProbeTransport = (req: PlatformProbeRequest) => Promise<PlatformProbeResponse>

let qualityProbeTransport: QualityProbeTransport | null = null

/** 注入探测传输层（createDesktopApp 统一注入 network.probeFetch；tests 传 null 复位）。 */
export function setQualityProbeTransport(transport: QualityProbeTransport | null): void {
  qualityProbeTransport = transport
}

/** 画质探测可用性：传输层已注入（生产壳恒注入）或平台缺省 forceNetworkBridge!==true
 *  （desktop-ui 单测环境沿用批次 C 原语义，不打断既有单测）。Tauri 壳渲染层 fetch
 *  必 CORS 失败的旧问题随 probeFetch 缝消失（Tauri 臂走 Rust 前缀模式）。 */
export function isQualityProbeAvailable(): boolean {
  if (qualityProbeTransport) return true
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

/** 经注入缝（或渲染层缺省臂）做前缀读取。 */
async function doProbeFetch(req: PlatformProbeRequest): Promise<PlatformProbeResponse> {
  return qualityProbeTransport ? qualityProbeTransport(req) : rendererProbeFetch(req)
}

/** 拉 master m3u8 头部并解析最高档短边高度。 */
export async function probeMasterQuality(url: string, signal?: AbortSignal): Promise<QualityProbeOutcome> {
  try {
    const res = await doProbeFetch({
      url,
      range: `bytes=0-${M3U8_MAX_BYTES - 1}`,
      timeoutMs: QUALITY_PROBE_TIMEOUT_MS,
      maxBytes: M3U8_MAX_BYTES,
      signal,
    })
    if (res.status < 200 || res.status >= 300) {
      // 403/401 防盗链、5xx 网关错误页：如实上报，徽标按原因短标签展示
      return { kind: 'error', error: `HTTP ${res.status}` }
    }
    // 内容嗅探（剥 BOM）：share/<hex> 播放页 HTML / 错误页不是播放清单
    const trimmed = res.bodyText.replace(/^\uFEFF/, '').trimStart()
    if (!trimmed.startsWith('#EXTM3U')) {
      return { kind: 'error', error: '非播放列表内容' }
    }
    const height = parseBestHeight(trimmed)
    return height ? { kind: 'height', height } : { kind: 'unknown' }
  }
  catch (e: any) {
    if (signal?.aborted) return { kind: 'error', error: '已中止' }
    if (typeof e?.message === 'string' && e.message.includes('Request timeout')) {
      return { kind: 'error', error: `请求超时（>${Math.round(QUALITY_PROBE_TIMEOUT_MS / 1000)}s）` }
    }
    return { kind: 'error', error: e?.message || '网络错误' }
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
