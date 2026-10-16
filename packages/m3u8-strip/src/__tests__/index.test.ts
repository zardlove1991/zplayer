import { describe, it, expect, vi } from 'vitest'
import { resolveRelativeUrl } from '../index'
import { stripM3u8Ads } from '../index'
import { analyzeDiscBlocks } from '../index'
import { stripAdGroupsByDiscontinuity } from '../index'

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
 * analyzeDiscBlocks 分块语义 (双端一致性的地基: ploader 的内联分块必须与这里相同)。
 */
describe('m3u8-ad-strip::analyzeDiscBlocks', () => {
  it('treats #EXT-X-DISCONTINUITY-SEQUENCE as a non-boundary tag', () => {
    const text = ['#EXTM3U', '#EXTINF:4.2,', 'a1.ts', '#EXT-X-DISCONTINUITY-SEQUENCE:3', '#EXTINF:4.2,', 'a2.ts'].join('\n')
    const blocks = analyzeDiscBlocks(text)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].segs).toHaveLength(2)
  })

  it('does not count a DISC before the first segment as a boundary (no empty leading block)', () => {
    const text = ['#EXTM3U', '#EXT-X-DISCONTINUITY', '#EXTINF:4.2,', 'a1.ts', '#EXT-X-DISCONTINUITY', '#EXTINF:4.2,', 'a2.ts'].join('\n')
    const blocks = analyzeDiscBlocks(text)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].segStart).toBe(0)
    expect(blocks[0].segs).toHaveLength(1)
  })

  it('collapses consecutive DISC tags into a single boundary', () => {
    const text = ['#EXTM3U', '#EXTINF:4.2,', 'a1.ts', '#EXT-X-DISCONTINUITY', '#EXT-X-DISCONTINUITY', '#EXTINF:4.2,', 'a2.ts'].join('\n')
    expect(analyzeDiscBlocks(text)).toHaveLength(2)
  })

  it('tracks segStart/totalDur per block', () => {
    const text = ['#EXTM3U', '#EXTINF:4.0,', 'a1.ts', '#EXTINF:6.0,', 'a2.ts', '#EXT-X-DISCONTINUITY', '#EXTINF:2.0,', 'a3.ts'].join('\n')
    const blocks = analyzeDiscBlocks(text)
    expect(blocks[0].segStart).toBe(0)
    expect(blocks[0].totalDur).toBeCloseTo(10)
    expect(blocks[1].segStart).toBe(2)
    expect(blocks[1].totalDur).toBeCloseTo(2)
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

/**
 * DISC 小块脊柱检测 (2026-09-06 play9 实测): ffzy online6 4 段广告块的顺序签名
 * 6.96/3.76/2.80 会被"中段漂移 (4.00/2.56) + 起始旋转 (2.92 开头)"绕过, 改用
 * DISC 包夹 ≤6 段小块 + 块内任意连续三段命中 [6.96±0.15, 4.0±0.35, 2.7±0.35] +
 * 块总时长 10~25s 判整块广告。
 */
describe('m3u8-ad-strip::disc-spine detector (online6 4-seg family)', () => {
  const identityRewrite = (line: string) => line
  const options = {
    baseUrl: 'https://vip.ffzy-play9.test/20260901/x/2000k/hls/mixed.m3u8',
    hostname: 'vip.ffzy-play9.test',
    rewriteUri: identityRewrite,
  }
  const wrap = (pod: string[]) => [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXTINF:6.0,',
    'content-1.ts',
    '#EXT-X-DISCONTINUITY',
    ...pod,
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    'content-2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n')

  it('strips the drifted 4-seg pod 6.96/4.00/2.56/3.84 (middle drifted past tolerance)', () => {
    const result = stripM3u8Ads(wrap([
      '#EXTINF:6.960,', 'ad-1.ts',
      '#EXTINF:4.000,', 'ad-2.ts',
      '#EXTINF:2.560,', 'ad-3.ts',
      '#EXTINF:3.840,', 'ad-4.ts',
    ]), options)
    expect(result).not.toContain('ad-1.ts')
    expect(result).not.toContain('ad-4.ts')
    expect(result).toContain('content-1.ts')
    expect(result).toContain('content-2.ts')
  })

  it('strips the rotated 4-seg pod 2.92/6.96/4.00/2.56 (spine starts mid-block)', () => {
    const result = stripM3u8Ads(wrap([
      '#EXTINF:2.920,', 'ad-1.ts',
      '#EXTINF:6.960,', 'ad-2.ts',
      '#EXTINF:4.000,', 'ad-3.ts',
      '#EXTINF:2.560,', 'ad-4.ts',
    ]), options)
    expect(result).not.toContain('ad-1.ts')
    expect(result).not.toContain('ad-4.ts')
    expect(result).toContain('content-1.ts')
    expect(result).toContain('content-2.ts')
  })

  it('does not strip small DISC content blocks without the 6.96 spine', () => {
    // 块长 + 总时长都满足, 但首段 6.5 偏离 6.96±0.15 → 不判广告
    const result = stripM3u8Ads(wrap([
      '#EXTINF:6.500,', 'keep-1.ts',
      '#EXTINF:4.200,', 'keep-2.ts',
      '#EXTINF:2.600,', 'keep-3.ts',
      '#EXTINF:4.200,', 'keep-4.ts',
    ]), options)
    expect(result).toContain('keep-1.ts')
    expect(result).toContain('keep-4.ts')
  })

  it('does not strip uniform ~4.2s small DISC blocks (feifei-kan-like segmentation)', () => {
    // 2026-07-23 feifei-kan 形态: DISC 均匀切 ~5 段正片 (全部 ~4.2s, 50fps 帧对齐),
    // 无 6.96 脊柱 → 脊柱检测与帧率 fallback 都不能误删
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXTINF:4.200,', 'c-1.ts', '#EXTINF:4.200,', 'c-2.ts', '#EXTINF:4.200,', 'c-3.ts', '#EXTINF:4.200,', 'c-4.ts', '#EXTINF:4.200,', 'c-5.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4.200,', 'c-6.ts', '#EXTINF:4.200,', 'c-7.ts', '#EXTINF:4.200,', 'c-8.ts', '#EXTINF:4.200,', 'c-9.ts', '#EXTINF:4.200,', 'c-10.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4.200,', 'c-11.ts', '#EXTINF:4.200,', 'c-12.ts', '#EXTINF:4.200,', 'c-13.ts', '#EXTINF:4.200,', 'c-14.ts', '#EXTINF:4.200,', 'c-15.ts',
      '#EXT-X-ENDLIST',
    ].join('\n')

    const result = stripM3u8Ads(m3u8, options)
    for (let i = 1; i <= 15; i++) expect(result).toContain(`c-${i}.ts`)
  })

  it('strips all 4 pods (5+4+5+4 = 18 segments) in the real play9 shape', () => {
    const content = (n: number) => Array.from({ length: 5 }, (_, i) => [`#EXTINF:4.200,`, `c${n}-${i}.ts`]).flat()
    const pod5 = (n: number) => ['#EXTINF:4.867,', `p${n}-1.ts`, '#EXTINF:3.333,', `p${n}-2.ts`, '#EXTINF:6.367,', `p${n}-3.ts`, '#EXTINF:2.100,', `p${n}-4.ts`, '#EXTINF:2.967,', `p${n}-5.ts`]
    const podDrift = ['#EXTINF:6.960,', 'pd-1.ts', '#EXTINF:4.000,', 'pd-2.ts', '#EXTINF:2.560,', 'pd-3.ts', '#EXTINF:3.840,', 'pd-4.ts']
    const podRotated = ['#EXTINF:2.920,', 'pr-1.ts', '#EXTINF:6.960,', 'pr-2.ts', '#EXTINF:4.000,', 'pr-3.ts', '#EXTINF:2.560,', 'pr-4.ts']
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      ...content(1), '#EXT-X-DISCONTINUITY', ...pod5(1), '#EXT-X-DISCONTINUITY',
      ...content(2), '#EXT-X-DISCONTINUITY', ...podDrift, '#EXT-X-DISCONTINUITY',
      ...content(3), '#EXT-X-DISCONTINUITY', ...pod5(3), '#EXT-X-DISCONTINUITY',
      ...content(4), '#EXT-X-DISCONTINUITY', ...podRotated, '#EXT-X-DISCONTINUITY',
      ...content(5),
      '#EXT-X-ENDLIST',
    ].join('\n')

    const result = stripM3u8Ads(m3u8, options)
    expect(result).not.toContain('p1-')
    expect(result).not.toContain('pd-')
    expect(result).not.toContain('p3-')
    expect(result).not.toContain('pr-')
    for (let n = 1; n <= 5; n++) {
      for (let i = 0; i < 5; i++) expect(result).toContain(`c${n}-${i}.ts`)
    }
  })
})

/**
 * 量子 run-length 检测门控 (2026-09-06): ffzy-play9 正片实测存在 ≥5 段连续 4.000s 的
 * run (片中 6 处 + 片尾 62 段, 码率与正片同分布、不在 DISC 包夹内), 对 ffzy 跑量子检测
 * 会误删 ~7.5 分钟正片。量子检测只对 cdnlz / lz-cdn 域族启用。
 */
describe('m3u8-ad-strip::quantum run-length gate', () => {
  const identityRewrite = (line: string) => line
  // 同一份 5×4.000 + transition 清单, 仅 hostname 不同
  const RUN_M3U8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXTINF:4.000,', 'q1.ts',
    '#EXTINF:4.000,', 'q2.ts',
    '#EXTINF:4.000,', 'q3.ts',
    '#EXTINF:4.000,', 'q4.ts',
    '#EXTINF:4.000,', 'q5.ts',
    '#EXTINF:2.880,', 'q6.ts',
    '#EXTINF:4.000,', 'c1.ts',
    '#EXTINF:4.000,', 'c2.ts',
    '#EXT-X-ENDLIST',
  ].join('\n')
  const opts = (hostname: string) => ({
    baseUrl: `https://${hostname}/x/mixed.m3u8`,
    hostname,
    rewriteUri: identityRewrite,
  })

  it('strips 5×4.000+transition run for cdnlz hostname (quantum family)', () => {
    const result = stripM3u8Ads(RUN_M3U8, opts('cdnlz22.test'))
    expect(result).not.toContain('q1.ts')
    expect(result).not.toContain('q6.ts')
    expect(result).toContain('c1.ts')
    expect(result).toContain('c2.ts')
  })

  it('does NOT strip the same run for ffzy hostname (content misdelete regression)', () => {
    const result = stripM3u8Ads(RUN_M3U8, opts('vip.ffzy-play9.test'))
    for (const seg of ['q1.ts', 'q2.ts', 'q3.ts', 'q4.ts', 'q5.ts', 'q6.ts', 'c1.ts', 'c2.ts']) {
      expect(result).toContain(seg)
    }
  })
})

/**
 * 残留哨兵 (2026-09-06): strip 后幸存的 DISC 内部小块 = 疑似新形态广告, 只记录不删。
 * 判据: 混合块结构 (存在 ≥20 段内容巨块) 下巨块间包夹的 3~10 段小块; 均匀分段形态
 * (无巨块) 不判; 已被删的块不算残留。
 */
describe('m3u8-ad-strip::residual suspect sentinel', () => {
  const options = {
    baseUrl: 'https://vip.ffzy-play9.test/x/mixed.m3u8',
    hostname: 'vip.ffzy-play9.test',
    rewriteUri: (line: string) => line,
  }
  const content = (n: number) => Array.from({ length: 25 }, (_, i) => [`#EXTINF:4.200,`, `c${n}-${i}.ts`]).flat()
  const spyWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => {})
  const suspiciousCalls = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.filter(args => args.some(a => String(a).includes('suspicious small DISC blocks')))

  it('logs (but does not strip) a 7-seg new-shape pod that escapes all passes', () => {
    const warn = spyWarn()
    try {
      const m3u8 = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        ...content(1), '#EXT-X-DISCONTINUITY',
        '#EXTINF:5.500,', 'n1.ts', '#EXTINF:4.400,', 'n2.ts', '#EXTINF:3.300,', 'n3.ts',
        '#EXTINF:2.200,', 'n4.ts', '#EXTINF:5.500,', 'n5.ts', '#EXTINF:4.400,', 'n6.ts',
        '#EXTINF:3.300,', 'n7.ts',
        '#EXT-X-DISCONTINUITY',
        ...content(2), '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, options)
      // 只记录不删: 全部段保留
      for (let i = 1; i <= 7; i++) expect(result).toContain(`n${i}.ts`)
      expect(suspiciousCalls(warn)).toHaveLength(1)
    }
    finally {
      warn.mockRestore()
    }
  })

  it('does not flag uniform segmentation without big content blocks', () => {
    const warn = spyWarn()
    try {
      const m3u8 = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        ...content(1).slice(0, 5), '#EXT-X-DISCONTINUITY',
        ...content(2).slice(0, 5), '#EXT-X-DISCONTINUITY',
        ...content(3).slice(0, 5), '#EXT-X-DISCONTINUITY',
        ...content(4).slice(0, 5), '#EXT-X-ENDLIST',
      ].join('\n')

      stripM3u8Ads(m3u8, options)
      expect(suspiciousCalls(warn)).toHaveLength(0)
    }
    finally {
      warn.mockRestore()
    }
  })

  it('does not flag when every small block was already stripped (4-pod shape)', () => {
    const warn = spyWarn()
    try {
      const podDrift = ['#EXTINF:6.960,', 'pd-1.ts', '#EXTINF:4.000,', 'pd-2.ts', '#EXTINF:2.560,', 'pd-3.ts', '#EXTINF:3.840,', 'pd-4.ts']
      const m3u8 = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        ...content(1), '#EXT-X-DISCONTINUITY',
        ...podDrift, '#EXT-X-DISCONTINUITY',
        ...content(2), '#EXT-X-ENDLIST',
      ].join('\n')

      const result = stripM3u8Ads(m3u8, options)
      expect(result).not.toContain('pd-')
      expect(suspiciousCalls(warn)).toHaveLength(0)
    }
    finally {
      warn.mockRestore()
    }
  })
})

/**
 * 0-命中警告门控 (2026-09-06): master 清单没有 #EXTINF 分段, 0 命中是必然,
 * 警告 + recordStripMiss 都是误报噪音; 只有含分段的 variant 才报告 drift。
 */
describe('m3u8-ad-strip::0-hit warning gate', () => {
  const options = {
    baseUrl: 'https://vip.ffzy-play9.test/index.m3u8',
    hostname: 'vip.ffzy-play9.test',
    rewriteUri: (line: string) => line,
  }

  it('does not warn for a master playlist (no #EXTINF segments)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const master = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080',
        '2000k/hls/mixed.m3u8',
      ].join('\n')

      const result = stripM3u8Ads(master, options)
      expect(result).toContain('mixed.m3u8')
      expect(warn).not.toHaveBeenCalled()
    }
    finally {
      warn.mockRestore()
    }
  })

  it('still warns for a variant with segments but no pattern hit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const variant = ['#EXTM3U', '#EXTINF:5.0,', 'seg-001.ts', '#EXT-X-ENDLIST'].join('\n')
      stripM3u8Ads(variant, options)
      expect(warn).toHaveBeenCalled()
    }
    finally {
      warn.mockRestore()
    }
  })
})

/**
 * 批次 C: 通用 DISC 分组层 (实验开关 genericGroups, 仅非白名单域)。
 * 算法 = Kazumi hls_ad_filter 式分组统计 + 主导性守卫 (≥50%)。
 * 守卫红线: 均匀分段形态 (ffzy 52-DISC) Kazumi 原版「首末组 <30s」会确定性切掉
 * 片头片尾 —— 守卫必须整体跳过 (docs/KAZUMI-COMPARATIVE-STUDY-2026-10.md §三)。
 */
describe('m3u8-ad-strip::generic DISC-group layer', () => {
  const identityRewrite = (line: string) => line
  const opts = (hostname: string, generic = false) => ({
    baseUrl: `https://${hostname}/x/mixed.m3u8`,
    hostname,
    rewriteUri: identityRewrite,
    genericGroups: generic,
  })
  const segs = (t: string, name: string) => (t.match(new RegExp(`^${name}`, 'gm')) || []).length

  const prePostRoll = [
    '#EXTM3U', '#EXT-X-VERSION:3',
    '#EXTINF:2.0,', 'pre1.ts', '#EXTINF:2.0,', 'pre2.ts', '#EXTINF:2.0,', 'pre3.ts', '#EXTINF:2.0,', 'pre4.ts',
    '#EXT-X-DISCONTINUITY',
    ...Array.from({ length: 200 }, (_, i) => ['#EXTINF:4.2,', `main-${i}.ts`] as const).flat(),
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,', 'post1.ts', '#EXTINF:5.0,', 'post2.ts', '#EXTINF:5.0,', 'post3.ts',
    '#EXT-X-ENDLIST',
  ].join('\n')

  it('默认关:非白名单域纯 URI 重写,零段被删', () => {
    const out = stripM3u8Ads(prePostRoll, opts('unknown-ad-cdn.test'))
    expect(out).toContain('pre1.ts')
    expect(out).toContain('post3.ts')
    expect(segs(out, 'main-')).toBe(200)
  })

  it('开启:主导块 + 首末贴片被删(4+3 段),主导块完整保留', () => {
    const out = stripM3u8Ads(prePostRoll, opts('unknown-ad-cdn.test', true))
    expect(out).not.toContain('pre1.ts')
    expect(out).not.toContain('post3.ts')
    expect(segs(out, 'main-')).toBe(200)
  })

  it('开启:均匀 52-DISC 正片形态零误删(主导性守卫第一红线)', () => {
    const uniform = [
      '#EXTM3U', '#EXT-X-VERSION:3',
      ...Array.from({ length: 52 }, (_, g) => [
        ...Array.from({ length: 5 }, (_, s) => ['#EXTINF:4.200,', `u${g}-${s}.ts`] as const).flat(),
        '#EXT-X-DISCONTINUITY',
      ] as const).flat(),
      '#EXT-X-ENDLIST',
    ].join('\n')
    const out = stripM3u8Ads(uniform, opts('unknown-ad-cdn.test', true))
    expect(segs(out, 'u')).toBe(260)
  })

  it('开启:中插 SSAI 无主导块不判定(守卫保守取舍)', () => {
    const ssai = [
      '#EXTM3U', '#EXT-X-VERSION:3',
      ...Array.from({ length: 100 }, (_, i) => ['#EXTINF:4.2,', `c1-${i}.ts`] as const).flat(),
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:2.0,', 'ad1.ts', '#EXTINF:2.0,', 'ad2.ts',
      '#EXT-X-DISCONTINUITY',
      ...Array.from({ length: 100 }, (_, i) => ['#EXTINF:4.2,', `c2-${i}.ts`] as const).flat(),
      '#EXT-X-ENDLIST',
    ].join('\n')
    const out = stripM3u8Ads(ssai, opts('unknown-ad-cdn.test', true))
    expect(out).toContain('ad1.ts')
  })

  it('开启:白名单域不受影响,仍走精确签名链(play9 4pod 构造性零回归)', () => {
    const play9 = [
      '#EXTM3U', '#EXT-X-VERSION:3',
      ...Array.from({ length: 5 }, (_, i) => ['#EXTINF:4.200,', `k1-${i}.ts`] as const).flat(),
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4.867,', 'p1.ts', '#EXTINF:3.333,', 'p2.ts', '#EXTINF:6.367,', 'p3.ts', '#EXTINF:2.100,', 'p4.ts', '#EXTINF:2.967,', 'p5.ts',
      '#EXT-X-DISCONTINUITY',
      ...Array.from({ length: 5 }, (_, i) => ['#EXTINF:4.200,', `k2-${i}.ts`] as const).flat(),
      '#EXT-X-ENDLIST',
    ].join('\n')
    const off = stripM3u8Ads(play9, opts('vip.ffzy-play9.test'))
    const on = stripM3u8Ads(play9, opts('vip.ffzy-play9.test', true))
    expect(off).toBe(on)
    expect(on).not.toContain('p1.ts')
  })

  it('stripAdGroupsByDiscontinuity 核心:无 DISC 单组 / 两组 50/50 均 no-op', () => {
    expect(stripAdGroupsByDiscontinuity(analyzeDiscBlocks('#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts'), new Set())).toBe(0)
    const halfHalf = '#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:4,\nc.ts\n#EXTINF:4,\nd.ts'
    expect(stripAdGroupsByDiscontinuity(analyzeDiscBlocks(halfHalf), new Set())).toBe(0)
  })
})
