import { describe, expect, it } from 'vitest'
import { filterAdsFromM3u8 } from '@zplayer/shared/video-cache'

// 构造含广告的 m3u8(模拟 ffzy 时长模式 4.87/3.33/6.37/1.73/3.33)
const ffzyUrl = 'https://cdn.ffzy-online2.test/movie/playlist.m3u8'
const normalUrl = 'https://cdn.example.com/movie/playlist.m3u8'

function makeM3u8(durations: number[]): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-MEDIA-SEQUENCE:0']
  durations.forEach((d, i) => {
    lines.push(`#EXTINF:${d},`)
    lines.push(`https://cdn.ffzy-online2.test/seg/${String(i).padStart(5, '0')}.ts`)
  })
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n')
}

describe('cache-video/ad-filter filterAdsFromM3u8', () => {
  it('ffzy 源 + 含广告段(时长模式匹配)→ 移除广告段', () => {
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33, 10.0, 8.5, 9.2])
    const filtered = filterAdsFromM3u8(text, ffzyUrl)
    const extinfCount = (filtered.match(/#EXTINF:/g) || []).length
    expect(extinfCount).toBe(3)
  })

  it('ffzy 源 + 不含广告段(时长不匹配)→ 原样返回', () => {
    const text = makeM3u8([10.0, 8.5, 9.2, 7.0, 6.5])
    const filtered = filterAdsFromM3u8(text, ffzyUrl)
    const extinfCount = (filtered.match(/#EXTINF:/g) || []).length
    expect(extinfCount).toBe(5)
  })

  it('非 ad-CDN(非 ffzy/feifei)→ 不过滤(原样返回)', () => {
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33, 10.0])
    const filtered = filterAdsFromM3u8(text, normalUrl)
    expect(filtered).toBe(text)
  })

  it('无效 URL(提取 hostname 失败)→ 不过滤(安全降级)', () => {
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33])
    const filtered = filterAdsFromM3u8(text, 'not-a-url')
    expect(filtered).toBe(text)
  })
})
