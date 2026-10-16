/**
 * 截图识片解析器单测（批次 G）——纯函数锁定外部契约映射。
 * trace.moe fixture = 2026-10-15 curl 实测真实形状（icon.png 误命中两条动画）；
 * Vision fixture = v1 REST 文档形态（无 key，待用户实测校准的标注同源）。
 */
import { describe, expect, it, vi } from 'vitest'
import { cleanTraceMoeTitle, fmtTimestamp, parseTraceMoeResponse } from '../trace-moe'
import { parseVisionResponse } from '../google-vision'
import { runFrameIdentify, IDENTIFY_TIMEOUT_MS, type FrameIdentifyProvider } from '../index'

describe('runFrameIdentify 注册表（审核补：单方失败/超时/未配置不拖垮）', () => {
  const ok: FrameIdentifyProvider = {
    id: 'ok', label: '可用方',
    available: () => true,
    identify: async () => [{ provider: 'ok', title: '命中' }],
  }
  const bad: FrameIdentifyProvider = {
    id: 'bad', label: '失败方',
    available: () => true,
    identify: async () => { throw new Error('网络错误') },
  }
  const off: FrameIdentifyProvider = {
    id: 'off', label: '未配置',
    available: () => false,
    identify: async () => [],
  }

  it('未配置方不参与；失败方以 error 回报不 reject 整体；成功方结果正常', async () => {
    const out = await runFrameIdentify([ok, bad, off], new Uint8Array([1]))
    expect(out).toHaveLength(2) // off 不参与
    expect(out.find(g => g.provider === 'bad')!.error).toBe('网络错误')
    expect(out.find(g => g.provider === 'ok')!.results[0].title).toBe('命中')
  })

  it('超时保护：永挂提供方被 30s 预算打断成 error，不卡死整体收尾', async () => {
    vi.useFakeTimers()
    try {
      const slow: FrameIdentifyProvider = {
        id: 'slow', label: '慢方',
        available: () => true,
        identify: () => new Promise<never>(() => { /* 永挂 */ }),
      }
      const p = runFrameIdentify([slow, ok], new Uint8Array([1]))
      const assertion = p.then((out) => {
        expect(out.find(g => g.provider === 'slow')!.error).toBe('timeout')
        expect(out.find(g => g.provider === 'ok')!.results[0].title).toBe('命中')
      })
      await vi.advanceTimersByTimeAsync(IDENTIFY_TIMEOUT_MS + 100)
      await assertion
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('trace-moe 解析', () => {
  const FIXTURE = {
    quota: 100,
    quotaUsed: 0,
    frameCount: 1734957789,
    error: '',
    result: [
      {
        anilist: 195600,
        filename: '[SubsPlease] Yomi no Tsugai - 03v2 (720p) [63CA236E].mkv',
        episode: 3,
        episode_start: 3,
        episode_end: 3,
        from: 796.296,
        at: 796.505,
        to: 796.588,
        duration: 1420.016,
        similarity: 0.8949711444331151,
        video: 'https://api.trace.moe/video/nKD80OobHrUs102SEWuummu',
        image: 'https://api.trace.moe/image/nKD80OobHrUs102SEWuummu',
      },
      {
        anilist: 8129,
        filename: '[DmzJ][Kuragehime][02][x264_AAC][BDRip][Full-HD].mp4',
        episode: 2,
        from: 1110.1094,
        similarity: 0.35, // 低相似度应被过滤
        video: 'https://api.trace.moe/video/nPYM0S2HkrUs',
      },
    ],
  }

  it('过滤低相似度；标题清洗；集数/时间/相似度拼 subtitle；预览/链接透传', () => {
    const out = parseTraceMoeResponse(FIXTURE)
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe('Yomi no Tsugai')
    expect(out[0].subtitle).toBe('第 3 集 · 13:16 · 89%')
    expect(out[0].imageUrl).toContain('api.trace.moe/image/')
    expect(out[0].webUrl).toContain('api.trace.moe/video/')
  })

  it('error 字段非空 → 抛可读错误（HTTP 200 的业务失败路径）', () => {
    expect(() => parseTraceMoeResponse({ error: 'Failed to process image' })).toThrow('Failed to process image')
  })

  it('标题清洗边界：裸数字尾巴是片名不剥；全括号形态取最长内容段（冒烟实测 DmzJ/Naruto 命名）', () => {
    expect(cleanTraceMoeTitle('[SubsPlease] Yomi no Tsugai - 03v2 (720p) [63CA236E].mkv')).toBe('Yomi no Tsugai')
    expect(cleanTraceMoeTitle("Ocean's 12.mp4")).toBe("Ocean's 12")
    expect(cleanTraceMoeTitle('[DmzJ][Kuragehime][02][x264_AAC][BDRip][Full-HD].mp4')).toBe('Kuragehime')
    expect(cleanTraceMoeTitle('[XFSUB][Naruto Shippuuden][673_453][BIG5][x264 1280x720 AAC].mp4')).toBe('Naruto Shippuuden')
    expect(cleanTraceMoeTitle('[63CA236E8F2A][0123456789AB].mp4')).toBe('[63CA236E8F2A][0123456789AB].mp4'.replace(/\.[a-z0-9]{2,4}$/i, ''))
    expect(fmtTimestamp(796.296)).toBe('13:16')
    expect(fmtTimestamp(undefined)).toBe('')
  })
})

describe('google-vision 解析', () => {
  const FIXTURE = {
    responses: [{
      webDetection: {
        bestGuessLabels: [{ label: '海扁王 Kick-Ass (2010)' }, { label: 'kick ass movie' }],
        webEntities: [
          { description: 'Kick-Ass', score: 0.85 },
          { description: '2010 film', score: 0.7 },
          { description: '噪声项', score: 0.2 },
        ],
        pagesWithMatchingImages: [
          { url: 'https://fan.example/kick-ass-still', title: 'Kick-Ass 剧照页' },
          { url: 'https://blog.example/post/1' },
        ],
      },
    }],
  }

  it('best guess 优先 + 高置信实体（低分过滤/去重）+ 匹配页面（title 缺省用 host）', () => {
    const out = parseVisionResponse(FIXTURE)
    expect(out[0].title).toBe('海扁王 Kick-Ass (2010)')
    expect(out.some(r => r.title === '噪声项')).toBe(false)
    expect(out.some(r => r.title === 'Kick-Ass' && r.similarity === 0.85)).toBe(true)
    const page = out.find(r => r.subtitle === '匹配页面')!
    expect(page.webUrl).toBe('https://fan.example/kick-ass-still')
    const page2 = out.filter(r => r.subtitle === '匹配页面')[1]
    expect(page2.title).toBe('blog.example')
  })

  it('responses[0].error → 抛可读错误；空 webDetection → []', () => {
    expect(() => parseVisionResponse({ responses: [{ error: { message: 'API key not valid' } }] })).toThrow('API key not valid')
    expect(parseVisionResponse({})).toEqual([])
  })
})
