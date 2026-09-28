/**
 * 网易云电台 adapter 单测 —— 最小 weapi fixture 覆盖解析路径。
 *
 * 响应字段形状按 2026-09-12 live probe 实测构造：
 * - weapi/djradio/category/get → { code:200, categories:[{id,name}] }
 * - weapi/djradio/hot          → { code:200, djRadios:[], hasMore, count }
 * - weapi/djradio/toplist      → { code:200, toplist:[] }
 * - weapi/search/get           → { code:200, result:{ djRadios:[], djRadiosCount } }
 * - weapi/djradio/v2/get       → { code:200, data:{ id,name,dj,picUrl,desc,category,... } }
 * - weapi/dj/program/byradio   → { code:200, programs:[], more, count }
 * - weapi/song/enhance/player/url → { code:200, data:[{ url, type, size, br, fee }] }
 *
 * encryptWeApi 被 mock 成「记录加密前明文 + 返回固定密文对」：
 * weapi 拼参断言直接读明文 payload（比解密真实密文轻量）；form body 形态另测。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── mock netease-crypto：捕获加密前明文 payload ──
const capturedPayloads: string[] = []
vi.mock('../../music/adapters/netease-crypto', () => ({
  encryptWeApi: (text: string) => {
    capturedPayloads.push(text)
    return { params: 'PARAMS', encSecKey: 'ENCSEC' }
  },
}))

import { NeteaseRadioAdapter, programToEpisode, radioIdFromId, showToAudioShow, radioToNeteaseRadio } from './netease-radio'

class FakeHttp {
  lastOpts: any = null
  constructor(private body: any) {}
  async request<T>(opts: any) {
    this.lastOpts = opts
    // 与真实平台 HttpClient 行为对齐：JSON 响应解析成对象再回传；字符串原样（用于非 JSON 场景）
    return { data: this.body, statusCode: 200 } as { data: T, statusCode: number }
  }
}

function makeAdapter(resp: any) {
  const http = new FakeHttp(resp)
  return { adapter: new NeteaseRadioAdapter(http as any), http }
}

/** 取最近一次加密前 payload（JSON 解析）。 */
function lastPayload<T = any>(): T {
  const raw = capturedPayloads[capturedPayloads.length - 1]
  if (!raw) throw new Error('没有捕获到 weapi payload')
  return JSON.parse(raw) as T
}

const RADIO = {
  id: 795072566,
  name: '《孤军》（试听版）',
  dj: { nickname: '涟音艺声' },
  picUrl: 'https://p1.music.126.net/cover.jpg',
  category: '有声书',
  categoryId: 10001,
  programCount: 70,
  subCount: 3200,
  playCount: 999,
}

const PROGRAM = {
  id: 2069694280,
  name: '第1集 孤军',
  createTime: 1602547200000,
  coverUrl: 'http://p2.music.126.net/ep.jpg',
  mainSong: { id: 1486111653, name: '第1集 孤军', fee: 0, duration: 676205 },
}

beforeEach(() => {
  capturedPayloads.length = 0
})

describe('radioIdFromId', () => {
  it('切出 radioId', () => {
    expect(radioIdFromId('netease:795072566')).toBe(795072566)
  })
  it('非 netease id 抛错', () => {
    expect(() => radioIdFromId('lrts:73463570')).toThrowError(/不是网易云电台 id/)
    expect(() => radioIdFromId('https://x')).toThrowError(/不是网易云电台 id/)
  })
  it('radioId 非数字抛错', () => {
    expect(() => radioIdFromId('netease:abc')).toThrowError(/radioId/)
  })
})

describe('NeteaseRadioAdapter.fetchShow', () => {
  it('v2/get data → AudioShow（id=netease:<radioId>，有声书分类 medium=audiobook）', async () => {
    const { adapter, http } = makeAdapter({ code: 200, data: { ...RADIO, desc: '抗战谍杀' } })
    const show = await adapter.fetchShow('netease:795072566')
    expect(show.id).toBe('netease:795072566')
    expect(show.sourceKind).toBe('netease')
    expect(show.feedUrl).toBe('')
    expect(show.title).toBe('《孤军》（试听版）')
    expect(show.author).toBe('涟音艺声')
    expect(show.medium).toBe('audiobook')
    expect(show.lastFetchedAt).toBeGreaterThan(0)
    // weapi POST 形态断言
    expect(http.lastOpts.url).toContain('https://music.163.com/weapi/djradio/v2/get')
    expect(http.lastOpts.method).toBe('POST')
    expect(http.lastOpts.data).toContain('params=PARAMS')
    expect(http.lastOpts.data).toContain('encSecKey=ENCSEC')
    expect(http.lastOpts.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(http.lastOpts.headers.Referer).toBe('http://music.163.com/')
    expect(lastPayload()).toMatchObject({ id: 795072566 })
  })

  it('非 netease id 抛错', async () => {
    const { adapter } = makeAdapter({ code: 200, data: RADIO })
    await expect(adapter.fetchShow('rss:https://x')).rejects.toThrowError(/不是网易云电台 id/)
  })

  it('缺电台元数据抛错', async () => {
    const { adapter } = makeAdapter({ code: 200, data: {} })
    await expect(adapter.fetchShow('netease:1')).rejects.toThrowError(/缺少元数据/)
  })

  it('code 非 200 抛业务错', async () => {
    const { adapter } = makeAdapter({ code: 301, message: '需要登录' })
    await expect(adapter.fetchShow('netease:1')).rejects.toThrowError(/code=301/)
  })

  it('响应非 JSON 抛错（带片段）', async () => {
    const { adapter } = makeAdapter('<html>blocked</html>')
    await expect(adapter.fetchShow('netease:1')).rejects.toThrowError(/响应非 JSON/)
  })
})

describe('NeteaseRadioAdapter.fetchEpisodes', () => {
  it('programs → episodes（id=mainSong.id，audioUrl 空，durationSec=ms→s，VIP 判定）', async () => {
    const vipProgram = { ...PROGRAM, id: 2, mainSong: { id: 200, fee: 1, duration: 1000 } }
    const noSong = { id: 3, name: '已下架（无 mainSong）' }
    const { adapter, http } = makeAdapter({ code: 200, programs: [PROGRAM, vipProgram, noSong], more: true, count: 70 })
    const page = await adapter.fetchEpisodes('netease:795072566', 1, 30)
    expect(page.episodes.length).toBe(2) // 无 mainSong 的跳过
    expect(page.total).toBe(70)
    expect(page.hasMore).toBe(true)
    const [free, vip] = page.episodes
    expect(free.id).toBe('1486111653')
    expect(free.showId).toBe('netease:795072566')
    expect(free.audioUrl).toBe('')
    expect(free.mimeType).toBe('audio/mpeg')
    expect(free.durationSec).toBe(676) // 676205ms → 676s
    expect(free.pubDate).toBe(1602547200000)
    expect(free.artwork).toBe('https://p2.music.126.net/ep.jpg') // http 封面升级 https
    expect(free.isVip).toBe(false)
    expect(vip.isVip).toBe(true) // fee=1
    expect(http.lastOpts.url).toContain('weapi/dj/program/byradio')
    expect(lastPayload()).toMatchObject({ radioId: 795072566, limit: 30, offset: 0, asc: false })
  })

  it('第 2 页 offset 正确', async () => {
    const { adapter } = makeAdapter({ code: 200, programs: [], more: false, count: 70 })
    await adapter.fetchEpisodes('netease:795072566', 3, 30)
    expect(lastPayload()).toMatchObject({ offset: 60 })
  })

  it('isPaid=true 也判 VIP', () => {
    const ep = programToEpisode({ ...PROGRAM, mainSong: { ...PROGRAM.mainSong, fee: 0 }, isPaid: true }, 'netease:1')
    expect(ep?.isVip).toBe(true)
  })

  it('more 缺失时按满页兜底 hasMore', async () => {
    const programs = Array.from({ length: 2 }, (_, i) => ({ ...PROGRAM, id: i, mainSong: { ...PROGRAM.mainSong, id: i } }))
    const { adapter } = makeAdapter({ code: 200, programs })
    const page = await adapter.fetchEpisodes('netease:1', 1, 2)
    expect(page.hasMore).toBe(true) // 2 >= pageSize 2
  })
})

describe('NeteaseRadioAdapter.fetchToplist / fetchCategories / fetchCategoryRadios / searchRadios', () => {
  it('toplist → NeteaseRadio[]', async () => {
    const { adapter } = makeAdapter({ code: 200, toplist: [RADIO] })
    const radios = await adapter.fetchToplist()
    expect(radios.length).toBe(1)
    expect(radios[0].name).toBe('《孤军》（试听版）')
    expect(radios[0].author).toBe('涟音艺声')
  })

  it('toplist 空数据降级 []', async () => {
    const { adapter } = makeAdapter({ code: 200 })
    expect(await adapter.fetchToplist()).toEqual([])
  })

  it('category/get → 分类数组（缺 id/name 跳过 + 去重）', async () => {
    const { adapter } = makeAdapter({
      code: 200,
      categories: [{ id: 10001, name: '有声书' }, { id: 10001, name: '有声书' }, { name: '坏数据' }, { id: 3, name: '情感' }],
    })
    const cats = await adapter.fetchCategories()
    expect(cats).toEqual([{ id: 10001, name: '有声书' }, { id: 3, name: '情感' }])
  })

  it('djradio/hot 分页拼参 + hasMore/count', async () => {
    const { adapter, http } = makeAdapter({ code: 200, djRadios: [RADIO], hasMore: true, count: 700 })
    const page = await adapter.fetchCategoryRadios(10001, 3, 30)
    expect(page.radios.length).toBe(1)
    expect(page.total).toBe(700)
    expect(page.hasMore).toBe(true)
    expect(http.lastOpts.url).toContain('weapi/djradio/hot')
    expect(lastPayload()).toMatchObject({ cateId: 10001, limit: 30, offset: 60 })
  })

  it('search/get type=1009 → result.djRadios', async () => {
    const { adapter, http } = makeAdapter({ code: 200, result: { djRadios: [RADIO], djRadiosCount: 1 } })
    const radios = await adapter.searchRadios('三国演义')
    expect(radios.length).toBe(1)
    expect(http.lastOpts.url).toContain('weapi/search/get')
    expect(lastPayload()).toMatchObject({ s: '三国演义', type: 1009, limit: 30, offset: 0 })
  })

  it('search 空关键词不调网络', async () => {
    const { adapter, http } = makeAdapter({ code: 200, result: {} })
    expect(await adapter.searchRadios('  ')).toEqual([])
    expect(http.lastOpts).toBeNull()
    expect(capturedPayloads.length).toBe(0)
  })
})

describe('NeteaseRadioAdapter.fetchPlayUrl', () => {
  it('data[0].url → 直链（http 升级 https）', async () => {
    const { adapter } = makeAdapter({ code: 200, data: [{ id: 1486111653, url: 'http://m8.music.126.net/x.mp3', code: 200 }] })
    const url = await adapter.fetchPlayUrl({ id: '1486111653', showId: 'netease:795072566', title: 'x', audioUrl: '', mimeType: 'audio/mpeg' })
    expect(url).toBe('https://m8.music.126.net/x.mp3')
    expect(lastPayload()).toMatchObject({ ids: ['1486111653'], br: 320000 })
  })

  it('url null 抛 VIP/下架错', async () => {
    const { adapter } = makeAdapter({ code: 200, data: [{ id: 1, url: null, code: 404 }] })
    await expect(adapter.fetchPlayUrl({ id: '1', showId: 'netease:1', title: 'x', audioUrl: '', mimeType: 'audio/mpeg' }))
      .rejects.toThrowError(/VIP 专属或已下架/)
  })

  it('非 netease showId 抛错', async () => {
    const { adapter } = makeAdapter({ code: 200, data: [{ url: 'https://x' }] })
    await expect(adapter.fetchPlayUrl({ id: '1', showId: 'rss:https://x', title: 'x', audioUrl: '', mimeType: 'audio/mpeg' }))
      .rejects.toThrowError(/不属于网易云电台/)
  })
})

describe('纯函数映射', () => {
  it('showToAudioShow：非有声书分类 medium=podcast', () => {
    const show = showToAudioShow(radioToNeteaseRadio({ ...RADIO, category: '创作翻唱' }))
    expect(show.medium).toBe('podcast')
  })
  it('showToAudioShow：无分类回退 podcast', () => {
    const show = showToAudioShow(radioToNeteaseRadio({ ...RADIO, category: undefined }))
    expect(show.medium).toBe('podcast')
  })
  it('radioToNeteaseRadio：协议相对 // 封面升级 https', () => {
    const radio = radioToNeteaseRadio({ ...RADIO, picUrl: '//p1.music.126.net/c.jpg' })
    expect(radio.cover).toBe('https://p1.music.126.net/c.jpg')
  })
})
