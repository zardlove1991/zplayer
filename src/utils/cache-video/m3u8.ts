/**
 * m3u8 (HLS) 解析与改写 —— RFC 8216 子集。
 *
 * 解析器是纯函数；不依赖第三方库；处理 BOM/CRLF/相对 URL。
 * 改写器保留主要 header 但不写 EXT-X-KEY（加密集整集拒绝缓存）。
 */

export interface ParsedSegment {
  index: number
  duration: number
  uri: string                 // 已用 baseUrl 解析为绝对 URL
  hasKey: boolean
  keyMethod?: 'AES-128' | 'SAMPLE-AES' | 'NONE'
}

export interface ParsedM3U8 {
  isVOD: boolean              // 有 EXT-X-ENDLIST
  version?: number
  targetDuration: number
  mediaSequence: number
  segments: ParsedSegment[]
}

const stripBom = (s: string) => s.replace(/^﻿/, '')

export function parseM3U8(text: string, baseUrl: string): ParsedM3U8 {
  const raw = stripBom(text).replace(/\r\n/g, '\n').split('\n')
  const result: ParsedM3U8 = {
    isVOD: false,
    targetDuration: 0,
    mediaSequence: 0,
    segments: [],
  }

  let pendingDuration: number | null = null
  let currentKeyMethod: ParsedSegment['keyMethod'] | undefined
  let segIndex = 0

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
    else if (line.startsWith('#EXTINF:')) {
      const m = line.match(/#EXTINF:([0-9.]+)/)
      if (m) pendingDuration = Number(m[1])
    }
    else if (line.startsWith('#')) {
      // 其他注释行忽略
    }
    else {
      // URI 行
      const abs = new URL(line, baseUrl).toString()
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
  return out.join('\n') + '\n'
}