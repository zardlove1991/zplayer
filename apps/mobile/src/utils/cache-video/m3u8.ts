/**
 * m3u8 (HLS) 解析与改写 —— RFC 8216 子集。
 *
 * 解析器是纯函数；不依赖第三方库；处理 BOM/CRLF/相对 URL。
 * 改写器保留主要 header 但不写 EXT-X-KEY（加密集整集拒绝缓存）。
 *
 * VOD 识别（isVOD=true）条件，按 HLS 规范优先级：
 * 1. 含 `#EXT-X-ENDLIST` —— 终态媒体播放列表
 * 2. 含 `#EXT-X-PLAYLIST-TYPE:VOD` —— 显式 VOD 标记（部分 CDN 会省略 ENDLIST）
 *
 * Master playlist（isMaster=true）识别：
 * - 含至少一条 `#EXT-X-STREAM-INF` 行 + 紧随其后的 URI 行
 * - 变体 URI 收集到 `variants[]`，**不**进 `segments[]`
 * - 常见场景：CDN 的 `index.m3u8` 文件，本质是「码率/分辨率选择表」，
 *   缓存器需要再 fetch 一个变体（通常选 BANDWIDTH 最大的）拿到真正的 media playlist
 *
 * 不识别 `EXT-X-PLAYLIST-TYPE:EVENT` 为 VOD —— event 流片数会随时间增长，
 * 即使当下能下完，缓存的也不是稳定资源，仍按 live 处理。
 */

import { resolveAbsoluteUrl } from './url'

export interface ParsedSegment {
  index: number
  duration: number
  uri: string                 // 已用 baseUrl 解析为绝对 URL
  hasKey: boolean
  keyMethod?: 'AES-128' | 'SAMPLE-AES' | 'NONE'
}

export interface ParsedVariant {
  /** 变体 media playlist 的绝对 URL（已用 baseUrl 解析） */
  uri: string
  /** 来自 #EXT-X-STREAM-INF 的 BANDWIDTH 属性（可选） */
  bandwidth?: number
  /** 来自 #EXT-X-STREAM-INF 的 RESOLUTION 属性（可选，原样保留字符串） */
  resolution?: string
}

export interface ParsedM3U8 {
  isVOD: boolean              // 有 EXT-X-ENDLIST 或 EXT-X-PLAYLIST-TYPE:VOD
  isMaster: boolean           // 是 master playlist（含 #EXT-X-STREAM-INF）
  /** 显式声明的 playlist type。缺省表示 live（按 HLS 规范）。 */
  playlistType?: 'VOD' | 'EVENT'
  version?: number
  targetDuration: number
  mediaSequence: number
  segments: ParsedSegment[]
  /** 仅 master playlist 填充。cache 调用方负责按 bandwidth 选一个 fetch 下一层。 */
  variants: ParsedVariant[]
}

const stripBom = (s: string) => s.replace(/^\uFEFF/, '')

export function parseM3U8(text: string, baseUrl: string): ParsedM3U8 {
  const raw = stripBom(text).replace(/\r\n/g, '\n').split('\n')
  const result: ParsedM3U8 = {
    isVOD: false,
    isMaster: false,
    targetDuration: 0,
    mediaSequence: 0,
    segments: [],
    variants: [],
  }

  let pendingDuration: number | null = null
  let currentKeyMethod: ParsedSegment['keyMethod'] | undefined
  let segIndex = 0

  // master playlist 处理：上一行是 #EXT-X-STREAM-INF 时，下一行的 URI 是变体而非分片
  let pendingVariantAttrs: { bandwidth?: number, resolution?: string } | null = null

  for (const line of raw) {
    if (!line) continue

    if (line.startsWith('#EXT-X-ENDLIST')) {
      result.isVOD = true
    }
    else if (line.startsWith('#EXT-X-VERSION:')) {
      result.version = Number(line.slice('#EXT-X-VERSION:'.length))
    }
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      result.targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length))
    }
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      result.mediaSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length))
    }
    else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      const t = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim().toUpperCase()
      if (t === 'VOD' || t === 'EVENT') {
        result.playlistType = t
        if (t === 'VOD') result.isVOD = true
        // EVENT 不视作 VOD：event 流的段数会随事件推进增长，缓存不是稳定资源
      }
    }
    else if (line.startsWith('#EXT-X-KEY:')) {
      const m = line.match(/METHOD=([^,]+)/)
      if (m) {
        const method = m[1].trim() as ParsedSegment['keyMethod']
        currentKeyMethod = method
        if (method !== 'NONE') {
          // 立即给所有后续段打上 hasKey=true；调用方负责整集拒绝
          for (const s of result.segments) s.hasKey = true
        }
      }
    }
    else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      // master playlist 标记：下一行 URI 是变体 media playlist
      result.isMaster = true
      const attrs = line.slice('#EXT-X-STREAM-INF:'.length)
      const bw = attrs.match(/BANDWIDTH=(\d+)/)
      const res = attrs.match(/RESOLUTION=([^,]+)/)
      pendingVariantAttrs = {
        bandwidth: bw ? Number(bw[1]) : undefined,
        resolution: res ? res[1].trim() : undefined,
      }
    }
    else if (line.startsWith('#EXTINF:')) {
      const m = line.match(/#EXTINF:([0-9.]+)/)
      if (m) pendingDuration = Number(m[1])
    }
    else if (line.startsWith('#')) {
      // 其他注释行忽略
    }
    else {
      // URI 行 —— 用 resolveAbsoluteUrl 而非 `new URL()`：APP 老 webview 没有 URL 全局，
      // 直接 `new URL` 会抛 ReferenceError（详见 ./url.ts 注释）。
      const abs = resolveAbsoluteUrl(line, baseUrl)
      if (pendingVariantAttrs) {
        // master playlist 的变体 media playlist URL
        result.variants.push({
          uri: abs,
          bandwidth: pendingVariantAttrs.bandwidth,
          resolution: pendingVariantAttrs.resolution,
        })
        pendingVariantAttrs = null
      }
      else {
        const hasKey = currentKeyMethod !== undefined && currentKeyMethod !== 'NONE'
        result.segments.push({
          index: segIndex++,
          duration: pendingDuration ?? 0,
          uri: abs,
          hasKey,
          keyMethod: currentKeyMethod,
        })
        pendingDuration = null
      }
    }
  }

  return result
}

export function rewriteM3U8(
  parsed: ParsedM3U8,
  segmentRelPath: (index: number) => string,
): string {
  const out: string[] = ['#EXTM3U']
  if (parsed.version !== undefined) out.push(`#EXT-X-VERSION:${parsed.version}`)
  out.push(`#EXT-X-TARGETDURATION:${parsed.targetDuration}`)
  out.push(`#EXT-X-MEDIA-SEQUENCE:${parsed.mediaSequence}`)

  for (const seg of parsed.segments) {
    out.push(`#EXTINF:${seg.duration},`)
    out.push(segmentRelPath(seg.index))
  }
  if (parsed.isVOD) out.push('#EXT-X-ENDLIST')
  return `${out.join('\n')  }\n`
}
