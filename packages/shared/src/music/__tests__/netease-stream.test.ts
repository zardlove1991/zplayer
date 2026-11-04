import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { pickNeteaseStream } from '../adapters/netease'

describe('pickNeteaseStream', () => {
  it('正常流：透传 url 并强制 https', () => {
    const s = pickNeteaseStream({
      url: 'http://m804.music.126.net/x.mp3',
      gain: -6.2,
      peak: 0.89,
      level: 'lossless',
      type: 'FLAC',
      size: 28_870_000,
    })
    expect(s).not.toBeNull()
    expect(s!.url.startsWith('https://')).toBe(true)
    expect(s!.gain).toBe(-6.2)
    expect(s!.peak).toBe(0.89)
    expect(s!.level).toBe('lossless')
    expect(s!.type).toBe('flac')
    expect(s!.size).toBe(28_870_000)
  })

  it('freeTrialInfo 非 null（VIP 试听片段）判不可播', () => {
    expect(pickNeteaseStream({ url: 'https://x/a.mp3', freeTrialInfo: { start: 0, end: 30000 } })).toBeNull()
  })

  it('freeTrialInfo 为 null 正常可播', () => {
    expect(pickNeteaseStream({ url: 'https://x/a.mp3', freeTrialInfo: null })).not.toBeNull()
  })

  it('无 URL / 空响应判不可播', () => {
    expect(pickNeteaseStream({ url: '', freeTrialInfo: null })).toBeNull()
    expect(pickNeteaseStream(undefined)).toBeNull()
  })

  it('gain/peak 缺省为 undefined（音量均衡回退感知音量）', () => {
    const s = pickNeteaseStream({ url: 'https://x/a.mp3' })
    expect(s!.gain).toBeUndefined()
    expect(s!.peak).toBeUndefined()
    expect(s!.level).toBeUndefined()
  })
})

// ── adapter 级：取流链路的试听拦截 / https 强转 / 降档重试 ────────────
// weapi 老端点响应同样含 freeTrialInfo（/code-review curl 实证），
// 拦截不变量必须覆盖 eapi 与 weapi 两条路径，否则试听 URL 从降级链漏出。

// vi.mock 工厂被提升到 import 之前执行，引用外部变量必须走 vi.hoisted
const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('@zplayer/shared/core', () => ({
  useHttpClient: () => ({ request: requestMock }),
}))

// eslint-disable-next-line import/first
import { NeteaseAdapter } from '../adapters/netease'

/** eapi 响应项（用例内改写；Error = 网络异常） */
let eapiItem: any = null
/** weapi 响应队列：每次调用 shift 一个（调用顺序 = br 降档顺序） */
let weapiQueue: any[] = []

beforeEach(() => {
  // getStreamUrl → buildEapiHeader → useNeteaseDeviceStore()：必须先激活 pinia
  setActivePinia(createPinia())
  eapiItem = null
  weapiQueue = []
  requestMock.mockReset()
  requestMock.mockImplementation(async (opts: any) => {
    if (opts.url.includes('/eapi/')) {
      if (eapiItem instanceof Error)
        throw eapiItem
      return { statusCode: 200, data: { data: [eapiItem] } }
    }
    // weapi 端点：按队列返回（br 在加密 params 内无法从 body 提取）
    return { statusCode: 200, data: { data: [weapiQueue.shift() ?? { url: '' }] } }
  })
})

describe('NeteaseAdapter 取流链路拦截', () => {
  const adapter = new NeteaseAdapter()

  it('weapi 全档均试听 → getStreamUrl throw（跨源兜底才能接手）', async () => {
    eapiItem = { url: 'https://trial/eapi.mp3', freeTrialInfo: { start: 0, end: 30000 } }
    weapiQueue = [
      { url: 'https://trial/320k.mp3', freeTrialInfo: { start: 0, end: 30000 } },
      { url: 'https://trial/192k.mp3', freeTrialInfo: { start: 0, end: 30000 } },
      { url: 'https://trial/128k.mp3', freeTrialInfo: { start: 0, end: 30000 } },
    ]
    await expect(adapter.getStreamUrl('1', 'standard')).rejects.toThrow('无法获取播放地址')
    // 三档 br 都试过（拦截不提前放弃）
    expect(requestMock.mock.calls.filter((c: any[]) => !c[0].url.includes('/eapi/'))).toHaveLength(3)
  })

  it('weapi 高档试听、低档完整 → 拦截后降档拿到完整 URL（fee=8 场景）', async () => {
    eapiItem = new Error('eapi down')
    weapiQueue = [
      { url: 'https://trial/320k.mp3', freeTrialInfo: { start: 0, end: 30000 } },
      { url: 'https://full/128k.mp3', freeTrialInfo: null },
    ]
    await expect(adapter.getStreamUrl('1', 'standard')).resolves.toBe('https://full/128k.mp3')
  })

  it('weapi 下发 http:// CDN 地址 → 强转 https 返回（ATS/cleartext 防线）', async () => {
    eapiItem = new Error('eapi down')
    weapiQueue = [{ url: 'http://m804.music.126.net/x.mp3', freeTrialInfo: null }]
    await expect(adapter.getStreamUrl('1', 'standard')).resolves.toBe('https://m804.music.126.net/x.mp3')
  })
})

describe('NeteaseAdapter.getStreamInfo（T3：带元数据取流）', () => {
  const adapter = new NeteaseAdapter()

  it('eapi 命中：返回 url + gain/peak/level（6 键全等）', async () => {
    eapiItem = { url: 'https://a/x.flac', gain: -7.13, peak: 0.51, level: 'lossless', freeTrialInfo: null }
    const info = await adapter.getStreamInfo('299', 'high')
    expect(info).toEqual({
      url: 'https://a/x.flac',
      gain: -7.13,
      peak: 0.51,
      level: 'lossless',
      type: undefined,
      size: undefined,
    })
  })

  it('eapi 返回试听片段 → 回落 weapi 降级链（无 gain）', async () => {
    eapiItem = { url: 'https://trial/x.mp3', freeTrialInfo: { start: 0, end: 30000 } }
    weapiQueue = [{ url: 'https://weapi/fallback.mp3', freeTrialInfo: null }]
    const info = await adapter.getStreamInfo('1', 'standard')
    expect(info!.url.startsWith('https://weapi/')).toBe(true)
    expect(info!.gain).toBeUndefined()
  })

  it('eapi 网络异常 → weapi 降级链兜底', async () => {
    eapiItem = new Error('HTTP 500')
    weapiQueue = [{ url: 'https://weapi/fallback.mp3', freeTrialInfo: null }]
    const info = await adapter.getStreamInfo('1', 'standard')
    expect(info!.url.startsWith('https://weapi/')).toBe(true)
  })

  it('全链失败返回 null；getStreamUrl 对应 throw', async () => {
    eapiItem = new Error('HTTP 500')
    weapiQueue = [] // beforeEach 兜底响应 { url: '' } → 全链不可播
    await expect(adapter.getStreamInfo('1', 'standard')).resolves.toBeNull()
    await expect(adapter.getStreamUrl('1', 'standard')).rejects.toThrow('无法获取播放地址')
  })
})

describe('NeteaseAdapter.getLyrics（yrc 不被 weapi 失败连带吞掉）', () => {
  const adapter = new NeteaseAdapter()

  it('weapi 歌词失败 → 保留 eapi 拉到的 YRC（rawLrc 空、yrc 在）', async () => {
    const YRC = '[10200,6000](10200,600,0)一'
    requestMock.mockImplementation(async (opts: any) => {
      if (opts.url.includes('/eapi/'))
        return { statusCode: 200, data: { yrc: { lyric: YRC } } }
      throw new Error('HTTP 500') // weapi song/lyric 端点失败
    })
    const lyric = await adapter.getLyrics('1')
    expect(lyric.rawLrc).toBe('')
    expect(lyric.translation).toBeUndefined()
    expect(lyric.yrc).toBe(YRC)
  })
})
