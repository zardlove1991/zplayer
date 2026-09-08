// 2026-09 审计 2.3 批次回归:数据丢失类修复
//  - t0/t1 json: playUrl 解析的死 catch → resp 无 url 时兜底原 playUrl
//  - t3-appys-v2 parseApis 跨实例共享(生产路径每次新建实例)
//  - hot.ts 豆瓣榜只用 rating.value(count 是人数不是分)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakeHttp = vi.fn()

vi.mock('@zplayer/shared/core', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@zplayer/shared/core')>()
  return { ...mod, http: fakeHttp }
})

const { T0XmlAdapter } = await import('../t0-xml')
const { T1JsonAdapter } = await import('../t1-json')
const { T3AppYsV2Adapter } = await import('../t3-appys-v2')
const { hotSearchAdapters } = await import('../../hot')

beforeEach(() => {
  fakeHttp.mockReset()
})

describe('t0/t1 json: playUrl 兜底(2.3.3)', () => {
  // playUrl 不带媒体扩展名(扩展名会命中 getPlayUrl 的直链提前返回分支)
  const PAGE_URL = 'https://src/play?id=ep1'

  it('t0: resp 无 url 字段 → 返回原 playUrl 而非空地址', async () => {
    fakeHttp.mockResolvedValue({ data: {} })
    const ad = new T0XmlAdapter('http://api', { playUrl: 'json:http://parse' })
    const res = await ad.getPlayUrl('m3u8', PAGE_URL)
    expect(res[0].url).toBe(PAGE_URL)
  })

  it('t0: resp 有 url → 使用解析后地址', async () => {
    fakeHttp.mockResolvedValue({ data: { url: 'https://real/x.m3u8' } })
    const ad = new T0XmlAdapter('http://api', { playUrl: 'json:http://parse' })
    const res = await ad.getPlayUrl('m3u8', PAGE_URL)
    expect(res[0].url).toBe('https://real/x.m3u8')
  })

  it('t1: resp 无 url 字段 → 返回原 playUrl', async () => {
    fakeHttp.mockResolvedValue({ data: {} })
    const ad = new T1JsonAdapter('http://api', { playUrl: 'json:http://parse' })
    const res = await ad.getPlayUrl('m3u8', PAGE_URL)
    expect(res[0].url).toBe(PAGE_URL)
  })
})

describe('t3-appys-v2 parseApis 跨实例(2.3.1)', () => {
  it('实例 A getVideoDetail 填充 parse_api → 新建实例 B getPlayUrl 能拼上解析地址', async () => {
    fakeHttp.mockImplementation(async (opts: any) => {
      const url = String(opts?.url || '')
      if (url.includes('/video_detail')) {
        return {
          data: {
            data: {
              vod_id: 1,
              vod_name: '剧',
              vod_url_with_player: [
                { code: 'm3u8', url: 'https://cdn/ep1.m3u8' },
                { code: 'raw', url: 'https://page/play?id=1', parse_api: 'https://parser/?url=' },
              ],
            },
          },
        }
      }
      if (url.includes('/nav')) return { data: { list: [] } }
      return { data: {} }
    })

    const apiBase = 'https://api.example.com'
    // 详情与播放分属两个实例 —— 模拟生产路径(每次 createAdapter)
    const detailAd = new T3AppYsV2Adapter('x', { ext: apiBase })
    await detailAd.getVideoDetail('1')

    const playAd = new T3AppYsV2Adapter('x', { ext: apiBase })
    // 需要二次解析的线路(raw 线路 URL 无媒体扩展名) → 拼 parse_api 前缀
    const parsed = await playAd.getPlayUrl('raw', 'https://page/play?id=1')
    expect(parsed[0].url).toBe('https://parser/?url=https://page/play?id=1')
    // 已是直链的线路(m3u8)不拼接
    const direct = await playAd.getPlayUrl('m3u8', 'https://cdn/ep1.m3u8')
    expect(direct[0].url).toBe('https://cdn/ep1.m3u8')
  })
})

describe('hot.ts 豆瓣榜评分(2.3.4)', () => {
  it('只用 rating.value;评分人数(count)不再被当成分数', async () => {
    fakeHttp.mockResolvedValue({
      data: {
        subject_collection_items: [
          { id: '1', title: '高分少评', rating: { value: 9.1, count: 1024 }, type: 'movie', cover: { url: '' } },
          { id: '2', title: '低分多评', rating: { count: 999999 }, type: 'movie', cover: { url: '' } },
        ],
      },
    })
    const list = await hotSearchAdapters.douban()
    expect(list[0].name).toBe('高分少评')
    expect(list[0].score).toBe(9.1)
    // count 不再被当分数 → 无 value 的条目 score 为 0,排序沉底
    const low = list.find(i => i.name === '低分多评')
    expect(low?.score).toBe(0)
  })
})
