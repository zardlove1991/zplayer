import { describe, it, expect } from 'vitest'
import { extractDanmakuTracks, extractVariantUrls } from './playlist-parser'

/**
 * m3u8 弹幕轨道提取测试
 *
 * 覆盖 4 种格式(plan §3.接口设计):
 * 1. #EXT-X-DANMAKU:URI 自定义标准
 * 2. #EXT-X-MEDIA TYPE=SUBTITLES GROUP-ID='dm'... bilibili 系
 * 3. #EXT-X-MEDIA TYPE=DANMAKU... 自部署
 * 4. 启发式:.xml/.json 结尾 + 前行 #EXTINF 时长=0
 */
describe('extractDanmakuTracks', () => {
  const baseUrl = 'https://example.com/video/abc123/master.m3u8'

  describe('#EXT-X-DANMAKU 自定义标准', () => {
    it('提取单条弹幕轨', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000',
        '1080p/index.m3u8',
        '#EXT-X-DANMAKU:https://cdn.example.com/danmu/abc123.xml',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://cdn.example.com/danmu/abc123.xml',
      ])
    })

    it('提取多条弹幕轨', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000',
        '1080p/index.m3u8',
        '#EXT-X-DANMAKU:https://cdn.example.com/danmu/zh-Hans.xml',
        '#EXT-X-DANMAKU:https://cdn.example.com/danmu/en.xml',
        '#EXT-X-DANMAKU:https://cdn.example.com/danmu/comments.xml',
      ].join('\n')
      const result = extractDanmakuTracks(playlist, baseUrl)
      expect(result).toHaveLength(3)
      expect(result).toContain('https://cdn.example.com/danmu/zh-Hans.xml')
      expect(result).toContain('https://cdn.example.com/danmu/en.xml')
    })

    it('相对路径按 baseUrl 解析', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-DANMAKU:danmu/comments.xml',
        '#EXT-X-DANMAKU:./subdir/dm.xml',
      ].join('\n')
      const result = extractDanmakuTracks(playlist, baseUrl)
      expect(result).toContain('https://example.com/video/abc123/danmu/comments.xml')
      expect(result).toContain('https://example.com/video/abc123/subdir/dm.xml')
    })
  })

  describe('#EXT-X-MEDIA TYPE=SUBTITLES bilibili 系', () => {
    it('GROUP-ID 含 dm 识别为弹幕', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="dm",NAME="弹幕",URI="https://cdn.example.com/dm/abc.xml"',
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="中文字幕",URI="https://cdn.example.com/sub/zh.vtt"',
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="dm-en",NAME="English Comments",URI="https://cdn.example.com/dm/en.xml"',
      ].join('\n')
      const result = extractDanmakuTracks(playlist, baseUrl)
      expect(result).toHaveLength(2)
      expect(result).toContain('https://cdn.example.com/dm/abc.xml')
      expect(result).toContain('https://cdn.example.com/dm/en.xml')
      expect(result).not.toContain('https://cdn.example.com/sub/zh.vtt') // 普通字幕不过滤
    })

    it('不区分大小写匹配 GROUP-ID', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="DM",URI="https://cdn.example.com/dm.xml"',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://cdn.example.com/dm.xml',
      ])
    })
  })

  describe('#EXT-X-MEDIA TYPE=DANMAKU 自部署', () => {
    it('TYPE=DANMAKU 全部识别', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=DANMAKU,NAME="弹幕",URI="https://example.com/danmu.xml"',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://example.com/danmu.xml',
      ])
    })
  })

  describe('启发式:.xml/.json 结尾 + 前行 #EXTINF 时长=0', () => {
    it('时长=0 的 .xml 行识别为弹幕轨', () => {
      const playlist = [
        '#EXTM3U',
        '#EXTINF:0,',
        'comments.xml',
        '#EXTINF:8.0,',
        'real-segment-001.ts',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://example.com/video/abc123/comments.xml',
      ])
    })

    it('时长非 0 的 .xml 行不识别(是普通 segment)', () => {
      const playlist = [
        '#EXTM3U',
        '#EXTINF:8.5,',
        'something.xml', // 时长>0,不是弹幕轨
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([])
    })

    it('.json 结尾同样支持', () => {
      const playlist = [
        '#EXTM3U',
        '#EXTINF:0,',
        'dm.json',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://example.com/video/abc123/dm.json',
      ])
    })
  })

  describe('真实 ffzy 风格 playlist(实测无内嵌)', () => {
    it('ffzy 标准 playlist 无内嵌弹幕 → 返回空数组', () => {
      // 用用户提供的真实 URL 测出 ffzy playlist 是普通 m3u8,无 #EXT-X-DANMAKU
      const playlist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=800000,RESOLUTION=1350x1080',
        '2000k/hls/mixed.m3u8',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([])
    })
  })

  describe('边界情况', () => {
    it('空 playlist 返回空数组', () => {
      expect(extractDanmakuTracks('', baseUrl)).toEqual([])
    })

    it('重复 URL 去重保序', () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-DANMAKU:https://cdn.example.com/dm.xml',
        '#EXT-X-DANMAKU:https://cdn.example.com/dm.xml',
        '#EXT-X-DANMAKU:https://cdn.example.com/dm.xml',
      ].join('\n')
      expect(extractDanmakuTracks(playlist, baseUrl)).toEqual([
        'https://cdn.example.com/dm.xml',
      ])
    })

    it('空 playlist 但有 #EXTM3U 头 → 返回空数组', () => {
      expect(extractDanmakuTracks('#EXTM3U\n', baseUrl)).toEqual([])
    })
  })
})

/**
 * extractVariantUrls 测试 —— master → variant playlist 递归跟进
 *
 * 真实结构(ffzy / ly166 等):
 *   master.m3u8    →  #EXT-X-STREAM-INF → 2000k/hls/mixed.m3u8 (variant)
 *   variant.m3u8   →  #EXTINF + segment
 * 弹幕 tag 通常在 variant 层,master 层无弹幕时必须跟进 variant
 */
describe('extractVariantUrls', () => {
  const baseUrl = 'https://example.com/video/abc123/master.m3u8'

  it('标准 master playlist 提取 variant URL', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=800000,RESOLUTION=1350x1080',
      '2000k/hls/mixed.m3u8',
    ].join('\n')
    expect(extractVariantUrls(playlist, baseUrl)).toEqual([
      'https://example.com/video/abc123/2000k/hls/mixed.m3u8',
    ])
  })

  it('多 variant(多码率)全部提取', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000',
      'low/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000',
      'high/index.m3u8',
    ].join('\n')
    const result = extractVariantUrls(playlist, baseUrl)
    expect(result).toHaveLength(2)
    expect(result[0]).toContain('low/index.m3u8')
    expect(result[1]).toContain('high/index.m3u8')
  })

  it('variant playlist(无 STREAM-INF)返回空数组', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:8',
      '#EXTINF:8.0,',
      'segment-001.ts',
    ].join('\n')
    expect(extractVariantUrls(playlist, baseUrl)).toEqual([])
  })

  it('绝对 URL 保持原样', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000',
      'https://cdn.example.com/absolute/variant.m3u8',
    ].join('\n')
    expect(extractVariantUrls(playlist, baseUrl)).toEqual([
      'https://cdn.example.com/absolute/variant.m3u8',
    ])
  })

  it('真实 ffzy master playlist 结构', () => {
    // 用户实测 URL 的结构
    const playlist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=800000,RESOLUTION=1350x1080',
      '2000k/hls/mixed.m3u8',
    ].join('\n')
    const result = extractVariantUrls(playlist, 'https://vip.ffzy-play9.com/20260724/45485_abc/index.m3u8?sign=xxx')
    expect(result).toEqual([
      'https://vip.ffzy-play9.com/20260724/45485_abc/2000k/hls/mixed.m3u8',
    ])
  })
})