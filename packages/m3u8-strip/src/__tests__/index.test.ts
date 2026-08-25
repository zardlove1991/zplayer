import { describe, it, expect } from 'vitest'
import { resolveRelativeUrl } from '../index'
import { stripM3u8Ads } from '../index'

/**
 * resolveRelativeUrl + AI fallback (framerate + prefix) 回归测试。
 *
 * 核心 bug: WHATWG URL Parser 在 `new URL(ref, base).toString()` 时不继承
 * base 的 query string (与 RFC 3986 §5.3 不同)。HLS CDN 把鉴权 token (sign / expire
 * / msisdn) 拼在 master m3u8 URL 的 query 上, variant / segment 写成相对路径,
 * 会导致 variant 请求 403/401 → hls.js 拿不到流 → 播放失败。
 *
 * 修复: 手动合并 base 的 query, master 优先 (variant 自带 token 不被覆盖)。
 * 详细背景见 [[vite-proxy-whatwg-query-no-inherit]] memory。
 */
describe('m3u8-ad-strip::resolveRelativeUrl', () => {
  describe('base without query (no auth to inherit)', () => {
    const BASE = 'https://cdn.example.com/path/index.m3u8'

    it('resolves bare relative ref as-is', () => {
      expect(resolveRelativeUrl('1000k.m3u8', BASE))
        .toBe('https://cdn.example.com/path/1000k.m3u8')
    })

    it('preserves ref own query when base has none', () => {
      expect(resolveRelativeUrl('1000k.m3u8?token=ABC', BASE))
        .toBe('https://cdn.example.com/path/1000k.m3u8?token=ABC')
    })

    it('passes absolute ref through with own query', () => {
      expect(resolveRelativeUrl('https://other.cdn/1000k.m3u8?token=XYZ', BASE))
        .toBe('https://other.cdn/1000k.m3u8?token=XYZ')
    })
  })

  describe('base with query (auth tokens like ffzy sign=)', () => {
    const BASE = 'https://cdn.example.com/path/index.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890'

    it('inherits base query when ref has no query (KEY FIX)', () => {
      // 这是用户报告的 case: ffzy master URL 带 sign=, variant 相对路径无 query,
      // 修复前会丢 sign= → 上游 403。
      expect(resolveRelativeUrl('1000k.m3u8', BASE))
        .toBe('https://cdn.example.com/path/1000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890')
    })

    it('merges base query when ref has its own query (master priority)', () => {
      // master 有 sign/expire, variant 有 msisdn → 三个 key 都在, master 的 sign 不被覆盖
      expect(resolveRelativeUrl('1000k.m3u8?msisdn=xyz', BASE))
        .toBe('https://cdn.example.com/path/1000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890&msisdn=xyz')
    })

    it('does NOT overwrite master key with variant key', () => {
      // variant 自带同名 key (例如自签 token) 不应覆盖 master 的鉴权
      expect(resolveRelativeUrl('1000k.m3u8?sign=HACKER', BASE))
        .toBe('https://cdn.example.com/path/1000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890')
    })

    it('inherits for subpath refs', () => {
      expect(resolveRelativeUrl('v2/2000k.m3u8', BASE))
        .toBe('https://cdn.example.com/path/v2/2000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890')
    })

    it('inherits for ../-relative refs', () => {
      expect(resolveRelativeUrl('../sibling/1000k.m3u8', BASE))
        .toBe('https://cdn.example.com/sibling/1000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890')
    })

    it('inherits for segment .ts refs inside stripped variant', () => {
      // 这是 ad-strip 后 segment URL 的场景: variant URL 带 sign=, segment 相对无 query
      const variantBase = 'https://cdn.example.com/path/1000k.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890'
      expect(resolveRelativeUrl('seg-001.ts', variantBase))
        .toBe('https://cdn.example.com/path/seg-001.ts?sign=48a9e7b20fed88fa92655e57876daa5f&expire=1234567890')
    })
  })

  describe('absolute ref with own query, base with query', () => {
    it('merges base keys not present in ref', () => {
      // ref 指向同一 CDN 但已经是绝对 URL + 自己的 token, master 缺失 key 补上
      expect(
        resolveRelativeUrl(
          'https://cdn.example.com/1000k.m3u8?token=LOCAL',
          'https://cdn.example.com/index.m3u8?sign=ABC',
        ),
      ).toBe('https://cdn.example.com/1000k.m3u8?sign=ABC&token=LOCAL')
    })

    it('does not overwrite ref keys with master keys (master priority)', () => {
      // 同名 key 不被覆盖 — 跟"相对 ref + 自带 query"语义一致
      expect(
        resolveRelativeUrl(
          'https://cdn.example.com/1000k.m3u8?sign=REFTOKEN',
          'https://cdn.example.com/index.m3u8?sign=MASTERTOKEN',
        ),
      ).toBe('https://cdn.example.com/1000k.m3u8?sign=MASTERTOKEN')
    })
  })

  describe('edge cases', () => {
    it('falls back to string concat when base has no authority', () => {
      // base = "http://" (无 authority), URL 全局解析异常 → 走字符串降级,
      // 结果带 3 个斜杠是字符串拼接的 known limitation (此场景在 m3u8 不会触发)
      expect(resolveRelativeUrl('1000k.m3u8', 'http://'))
        .toBe('http:///1000k.m3u8')
    })

    it('handles base with empty query string (?present but empty)', () => {
      // base 有 ? 但 query 为空 → masterQs 为空, 走 parsed.toString() 原样返回
      // (WHATWG URL 会把空 query 的 ? 去掉, 所以结果跟"base 没 query"一致)
      expect(resolveRelativeUrl('1000k.m3u8', 'https://cdn.example.com/index.m3u8?'))
        .toBe('https://cdn.example.com/1000k.m3u8')
    })

    it('handles base with #hash after query (strips hash from masterQs)', () => {
      // base 有 #hash, hash 不应混入 merged query
      expect(
        resolveRelativeUrl('1000k.m3u8', 'https://cdn.example.com/index.m3u8?sign=ABC#anchor'),
      ).toBe('https://cdn.example.com/1000k.m3u8?sign=ABC')
    })

    it('preserves ref #hash when merging query', () => {
      expect(
        resolveRelativeUrl('1000k.m3u8#frag', 'https://cdn.example.com/index.m3u8?sign=ABC'),
      ).toBe('https://cdn.example.com/1000k.m3u8?sign=ABC#frag')
    })
  })

  /**
   * APP 老 webview 缺 URL / URLSearchParams 全局时的降级路径。
   * 这是 "variant 0 全失败: request:fail abort ... Expected URL scheme 'http' or
   * 'https' but was 'file'" 的真因 —— 旧实现 catch 块静默吞错返回原 ref, uni.request
   * 把相对路径当 file:// 处理。
   */
  describe('fallback when URL/URLSearchParams globals are missing (APP webview)', () => {
    it('still resolves relative URIs and merges master query without URL global', async () => {
      const originalURL = (globalThis as any).URL
      // 临时移除 URL 全局, 强制走 resolveByString 降级路径
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (globalThis as any).URL
      try {
        const mod = await import(`../index?cache=${Date.now()}`)
        const resolve = mod.resolveRelativeUrl
        // 带鉴权 query 的 CDN 场景: master 带 sign=, variant 相对路径无 query
        expect(resolve('2000k/hls/mixed.m3u8', 'https://vod.example.com/20260615/45306_b8a54e34/index.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f'))
          .toBe('https://vod.example.com/20260615/45306_b8a54e34/2000k/hls/mixed.m3u8?sign=48a9e7b20fed88fa92655e57876daa5f')
        // 基础相对路径
        expect(resolve('1000k.m3u8', 'https://cdn.example.com/path/index.m3u8?sign=ABC'))
          .toBe('https://cdn.example.com/path/1000k.m3u8?sign=ABC')
        // .. 路径
        expect(resolve('../sibling/1000k.m3u8', 'https://cdn.example.com/path/sub/index.m3u8?sign=ABC'))
          .toBe('https://cdn.example.com/path/sibling/1000k.m3u8?sign=ABC')
        // 绝对路径直接返回 (但合并 master 缺失 key)
        expect(resolve('https://cdn.example.com/1000k.m3u8?token=LOCAL', 'https://cdn.example.com/index.m3u8?sign=ABC'))
          .toBe('https://cdn.example.com/1000k.m3u8?sign=ABC&token=LOCAL')
      }
      finally {
        ;(globalThis as any).URL = originalURL
      }
    })

    it('also falls back when URLSearchParams is missing (older webview)', async () => {
      const originalURL = (globalThis as any).URL
      const originalUSP = (globalThis as any).URLSearchParams
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (globalThis as any).URLSearchParams
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (globalThis as any).URL
      try {
        const mod = await import(`../index?cache=${Date.now()}`)
        const resolve = mod.resolveRelativeUrl
        // 必须正确合并 query, 完全靠 mergeQueryStringsByString 字符串实现
        expect(resolve('2000k.m3u8', 'https://cdn.example.com/path/index.m3u8?sign=ABC&expire=123'))
          .toBe('https://cdn.example.com/path/2000k.m3u8?sign=ABC&expire=123')
      }
      finally {
        ;(globalThis as any).URL = originalURL
        ;(globalThis as any).URLSearchParams = originalUSP
      }
    })
  })
})

/**
 * AI fallback: stripM3u8Ads 在白名单域 0 命中模式签名时自动走帧率指纹 / 前缀聚类兜底。
 */
describe('m3u8-ad-strip::AI fallback (framerate + prefix)', () => {
  const identityRewrite = (line: string) => line

  describe('SSAI framerate fingerprint', () => {
    it('strips ad block with non-integer-frame durations', () => {
      const m3u8 = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-TARGETDURATION:10',
        '#EXT-X-MEDIA-SEQUENCE:0',
       // 正片 block 1: 4.0s = 整数帧 (24/25/30/50/60fps), 建立主帧率
       '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-001.ts',
       '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-002.ts',
       '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-003.ts',
       '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-004.ts',
        // DISCONTINUITY → 广告 block: 3.01s 在所有 fps 下均非整数帧
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:3.01,',
        'https://cdn.ffzy.test/vod/seg-005.ts',
        '#EXTINF:3.01,',
        'https://cdn.ffzy.test/vod/seg-006.ts',
        // DISCONTINUITY → 正片 block 2
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-007.ts',
        '#EXTINF:4.0,',
       'https://cdn.ffzy.test/vod/seg-008.ts',
        '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, {
        baseUrl: 'https://cdn.ffzy.test/vod/index.m3u8',
        hostname: 'cdn.ffzy.test',
        rewriteUri: identityRewrite,
      })
      expect(result).not.toContain('seg-005')
      expect(result).not.toContain('seg-006')
      expect(result).toContain('seg-001')
      expect(result).toContain('seg-007')
    })

    it('does not strip single-block m3u8', () => {
      const m3u8 = [
        '#EXTM3U',
        '#EXTINF:10.0,',
        'https://cdn.ffzy.test/vod/seg-001.ts',
        '#EXTINF:10.0,',
        'https://cdn.ffzy.test/vod/seg-002.ts',
        '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, {
        baseUrl: 'https://cdn.ffzy.test/vod/index.m3u8',
        hostname: 'cdn.ffzy.test',
        rewriteUri: identityRewrite,
      })
      expect(result).toContain('seg-001')
      expect(result).toContain('seg-002')
    })
  })

  describe('Non-SSAI prefix clustering', () => {
    it('strips segments from deviating CDN prefix', () => {
      const m3u8 = [
        '#EXTM3U',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-001.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-002.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-003.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-004.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-005.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-006.ts',
        '#EXTINF:4.0,',
        'https://ad-injector.net/ads/ad-001.ts',
        '#EXTINF:4.0,',
        'https://ad-injector.net/ads/ad-002.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-007.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/movie/seg-008.ts',
        '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, {
        baseUrl: 'https://cdn.ffzy.test/vod/index.m3u8',
        hostname: 'cdn.ffzy.test',
        rewriteUri: identityRewrite,
      })
      expect(result).not.toContain('ad-injector.net')
      expect(result).toContain('seg-001')
      expect(result).toContain('seg-007')
    })

    it('does not strip when all segments share same prefix', () => {
      const m3u8 = [
        '#EXTM3U',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-001.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-002.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-003.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-004.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-005.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-006.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-007.ts',
        '#EXTINF:6.0,',
        'https://cdn.ffzy.test/vod/seg-008.ts',
        '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, {
        baseUrl: 'https://cdn.ffzy.test/vod/index.m3u8',
        hostname: 'cdn.ffzy.test',
        rewriteUri: identityRewrite,
      })
      expect(result).toContain('seg-001')
      expect(result).toContain('seg-008')
    })
  })
})

describe('m3u8-ad-strip::stale discontinuity cleanup', () => {
  const identityRewrite = (line: string) => line
  const options = {
    baseUrl: 'https://cdn.ffzy.test/vod/index.m3u8',
    hostname: 'cdn.ffzy.test',
    rewriteUri: identityRewrite,
  }
  const AD_BLOCK = [
    '#EXTINF:4.867,',
    'seg-ad1.ts',
    '#EXTINF:3.333,',
    'seg-ad2.ts',
    '#EXTINF:6.367,',
    'seg-ad3.ts',
    '#EXTINF:1.733,',
    'seg-ad4.ts',
    '#EXTINF:3.333,',
    'seg-ad5.ts',
  ].join('\n')

  it('removes a discontinuity that only marked entry into a removed ad', () => {
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:6.0,',
      'seg-001.ts',
      '#EXT-X-DISCONTINUITY',
      AD_BLOCK,
      '#EXTINF:5.0,',
      'seg-002.ts',
      '#EXT-X-ENDLIST',
    ].join('\n')

    const result = stripM3u8Ads(m3u8, options)
    expect(result).not.toContain('seg-ad')
    expect(result).not.toContain('#EXT-X-DISCONTINUITY')
    expect(result).toContain('seg-001.ts')
    expect(result).toContain('seg-002.ts')
  })

  it('removes both ad boundary tags so neighboring main fragments stay in one cc', () => {
    const m3u8 = [
      '#EXTM3U',
      '#EXTINF:6.0,',
      'seg-001.ts',
      '#EXT-X-DISCONTINUITY',
      AD_BLOCK,
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:5.0,',
      'seg-002.ts',
      '#EXT-X-ENDLIST',
    ].join('\n')

    const result = stripM3u8Ads(m3u8, options)
    expect(result).not.toContain('seg-ad')
    expect(result).not.toContain('#EXT-X-DISCONTINUITY')
  })

  it('keeps real discontinuities that do not border removed ads', () => {
    const m3u8 = [
      '#EXTM3U',
      '#EXTINF:6.0,',
      'seg-001.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:5.0,',
      'seg-002.ts',
      AD_BLOCK,
      '#EXTINF:4.0,',
      'seg-003.ts',
      '#EXT-X-ENDLIST',
    ].join('\n')

    const result = stripM3u8Ads(m3u8, options)
    expect(result.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1)
    expect(result.indexOf('seg-001.ts')).toBeLessThan(result.indexOf('#EXT-X-DISCONTINUITY'))
    expect(result.indexOf('#EXT-X-DISCONTINUITY')).toBeLessThan(result.indexOf('seg-002.ts'))
  })
})
