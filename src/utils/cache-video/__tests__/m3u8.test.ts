import { describe, it, expect } from 'vitest'
import { parseM3U8, rewriteM3U8 } from '../m3u8'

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

describe('cache-video/m3u8::parseM3U8', () => {
  it('parses VOD and reports isVOD=true', () => {
    const p = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.isVOD).toBe(true)
    expect(p.segments).toHaveLength(2)
    expect(p.segments[0].duration).toBeCloseTo(9.009)
    expect(p.segments[0].uri).toBe('https://cdn.example.com/v/seg0.ts')
    expect(p.segments[0].hasKey).toBe(false)
  })

  it('detects live (no ENDLIST)', () => {
    const p = parseM3U8(SAMPLE_LIVE, 'https://cdn.example.com/v/live.m3u8')
    expect(p.isVOD).toBe(false)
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
    const text = '﻿' + SAMPLE_VOD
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