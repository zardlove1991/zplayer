import { describe, expect, it } from 'vitest'
import { parseM3U8, rewriteM3U8 } from '@zplayer/shared/video-cache'

const SAMPLE_VOD = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
#EXTINF:9.009,
https://cdn.example.com/v/seg1.ts
#EXT-X-ENDLIST
`

const SAMPLE_LIVE = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
`

const SAMPLE_ENCRYPTED = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
#EXT-X-ENDLIST
`

const SAMPLE_RELATIVE = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:9.0,
seg0.ts
#EXTINF:9.0,
seg1.ts
#EXT-X-ENDLIST
`

const SAMPLE_VOD_PLAYLIST_TYPE = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
#EXTINF:9.009,
https://cdn.example.com/v/seg1.ts
`

const SAMPLE_EVENT = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:EVENT
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
`

const SAMPLE_MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=500000
audio/index.m3u8
`

describe('cache-video/m3u8::parseM3U8', () => {
  it('parses VOD and reports isVOD=true', () => {
    const p = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.isVOD).toBe(true)
    expect(p.isMaster).toBe(false)
    expect(p.segments).toHaveLength(2)
    expect(p.segments[0].duration).toBeCloseTo(9.009)
    expect(p.segments[0].uri).toBe('https://cdn.example.com/v/seg0.ts')
    expect(p.segments[0].hasKey).toBe(false)
  })

  it('detects live (no ENDLIST)', () => {
    const p = parseM3U8(SAMPLE_LIVE, 'https://cdn.example.com/v/live.m3u8')
    expect(p.isVOD).toBe(false)
    expect(p.playlistType).toBeUndefined()
  })

  it('treats EXT-X-PLAYLIST-TYPE:VOD as VOD even without ENDLIST', () => {
    // 现实场景：部分 CDN 的 VOD m3u8 用 PLAYLIST-TYPE:VOD 标记但省略 ENDLIST
    // （技术上不符合 RFC 8216，但确实存在）。缓存器要兼容。
    const p = parseM3U8(SAMPLE_VOD_PLAYLIST_TYPE, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.isVOD).toBe(true)
    expect(p.playlistType).toBe('VOD')
    expect(p.segments).toHaveLength(2)
  })

  it('does not treat EXT-X-PLAYLIST-TYPE:EVENT as VOD', () => {
    // event 流的段数会随事件推进增长，缓存非稳定资源
    const p = parseM3U8(SAMPLE_EVENT, 'https://cdn.example.com/v/event.m3u8')
    expect(p.isVOD).toBe(false)
    expect(p.playlistType).toBe('EVENT')
  })

  it('parses master playlist: isMaster=true, variants filled, segments empty', () => {
    const p = parseM3U8(SAMPLE_MASTER, 'https://cdn.example.com/v/index.m3u8')
    expect(p.isMaster).toBe(true)
    expect(p.isVOD).toBe(false) // master 自身既非 VOD 也非 live
    expect(p.segments).toHaveLength(0)
    expect(p.variants).toHaveLength(3)
    expect(p.variants[0]).toEqual({
      uri: 'https://cdn.example.com/v/720p/index.m3u8',
      bandwidth: 1000000,
      resolution: '1280x720',
    })
    expect(p.variants[1].bandwidth).toBe(2500000)
    expect(p.variants[2].bandwidth).toBe(500000)
    // 缺 RESOLUTION 的变体也要能进 list
    expect(p.variants[2].resolution).toBeUndefined()
  })

  it('resolves relative variant URIs against baseUrl', () => {
    const p = parseM3U8(SAMPLE_MASTER, 'https://cdn.example.com/v/index.m3u8')
    expect(p.variants[0].uri).toBe('https://cdn.example.com/v/720p/index.m3u8')
  })

  it('detects encrypted segments', () => {
    const p = parseM3U8(SAMPLE_ENCRYPTED, 'https://cdn.example.com/v/enc.m3u8')
    expect(p.segments).toHaveLength(1)
    expect(p.segments[0].hasKey).toBe(true)
    expect(p.segments[0].keyMethod).toBe('AES-128')
  })

  it('resolves relative URIs against baseUrl', () => {
    const p = parseM3U8(SAMPLE_RELATIVE, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments[0].uri).toBe('https://cdn.example.com/v/seg0.ts')
    expect(p.segments[1].uri).toBe('https://cdn.example.com/v/seg1.ts')
  })

  it('reads version, targetDuration, mediaSequence', () => {
    const p = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.version).toBe(3)
    expect(p.targetDuration).toBe(10)
    expect(p.mediaSequence).toBe(0)
  })

  it('handles CRLF line endings', () => {
    const text = SAMPLE_VOD.replace(/\n/g, '\r\n')
    const p = parseM3U8(text, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments).toHaveLength(2)
  })

  it('strips UTF-8 BOM', () => {
    const text = `﻿${  SAMPLE_VOD}`
    const p = parseM3U8(text, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments).toHaveLength(2)
  })
})

describe('cache-video/m3u8::rewriteM3U8', () => {
  it('rewrites segment URIs to relative paths and preserves headers', () => {
    const parsed = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    const out = rewriteM3U8(parsed, (i) => `segments/${String(i).padStart(5, '0')}.ts`)
    expect(out).toContain('#EXT-X-VERSION:3')
    expect(out).toContain('#EXT-X-TARGETDURATION:10')
    expect(out).toContain('#EXT-X-MEDIA-SEQUENCE:0')
    expect(out).toContain('#EXT-X-ENDLIST')
    expect(out).toContain('segments/00000.ts')
    expect(out).toContain('segments/00001.ts')
    expect(out).not.toContain('cdn.example.com')
  })

  it('does not emit EXT-X-KEY', () => {
    const parsed = parseM3U8(SAMPLE_ENCRYPTED, 'https://cdn.example.com/v/enc.m3u8')
    const out = rewriteM3U8(parsed, i => `segments/${i}.ts`)
    expect(out).not.toContain('EXT-X-KEY')
  })
})