/**
 * 网易云电台 adapter —— 桌面端节目库的第二个 API 型听书源（第一个是 LRTS）。
 *
 * 链路：weapi 加密 POST（复用 music 模块的 netease-crypto）→ HttpClient 注入点。
 * 全部端点免登录（2026-09 逐个 live probe 验证 code=200）：
 * - 分类列表  weapi/djradio/category/get   {} → categories[]
 * - 分类电台  weapi/djradio/hot            { cateId, limit, offset } → djRadios[] + hasMore + count
 * - 电台榜单  weapi/djradio/toplist        {} → toplist[]
 * - 电台搜索  weapi/search/get             { s, type: 1009, limit, offset } → result.djRadios[]
 *                                            （cloudsearch/pc 经 linuxapi 转发对 type=1009 返 400，勿用）
 * - 电台详情  weapi/djradio/v2/get         { id } → data{...}
 * - 节目列表  weapi/dj/program/byradio     { radioId, limit, offset, asc } → programs[] + more + count
 * - 单集 URL  weapi/song/enhance/player/url { ids, br } → data[0].url（时效签名直链，播放时现取不持久化；
 *                                            br 只需报 320000，服务端自动降到资产实际码率）
 *
 * 付费/VIP 节目：URL 为 null → 抛错（第二道门禁），UI 置灰靠 episode.isVip（fee=1 / isPaid）。
 * 不做登录 / 付费解锁。
 */

import type { AudioEpisode, AudioEpisodePage, AudioShow, AudioSourceKind, IAudioAdapter, INeteaseRadioAdapter, NeteaseRadio, NeteaseRadioCategory } from '../types'
import { makeAudioId, parseAudioId } from '../types'
import { encryptWeApi } from '../../music/adapters/netease-crypto'
import { AudioAdapterBase } from './base'

const WEAPI_BASE = 'https://music.163.com/weapi'
const REFERER = 'http://music.163.com/'

/**
 * 与 music/adapters/netease.ts 同款：网易云 IP 信誉库拒全 0/127/255 假 IP，
 * X-Real-IP / X-Forwarded-For 必须伪装真实运营商段。段内末段 1-254 避开网络/广播地址。
 */
const CN_IP_RANGES: Array<[number, number, number]> = [
  [116, 255, 0], [218, 192, 0], [124, 232, 0], [183, 14, 0], [220, 170, 0],
  [112, 96, 0], [113, 200, 0], [123, 138, 0],
  [117, 136, 0], [120, 196, 0], [183, 207, 0], [111, 0, 0],
]

function randomIP(): string {
  const [a, b, c] = CN_IP_RANGES[Math.floor(Math.random() * CN_IP_RANGES.length)]
  const d = Math.floor(Math.random() * 254) + 1
  return `${a}.${b}.${c}.${d}`
}

/** 把 `netease:<radioId>` 切出 radioId（照 lrts.ts bookIdFromId 模式）。 */
export function radioIdFromId(id: string): number {
  const parsed = parseAudioId(id)
  if (!parsed || parsed.kind !== 'netease')
    throw new Error(`不是网易云电台 id：${id}`)
  const radioId = Number(parsed.sourceId)
  if (!Number.isFinite(radioId) || radioId <= 0)
    throw new Error(`网易云电台 id 缺少有效 radioId：${id}`)
  return radioId
}

/** 封面统一 https（weapi 可能回 http:// 或协议相对 //，H5 下 http 混合内容会被拦）。 */
function normalizeCover(url: unknown): string {
  const s = String(url ?? '')
  if (s.startsWith('//'))
    return `https:${s}`
  if (s.startsWith('http://'))
    return `https://${s.slice(7)}`
  return s
}

/** weapi 电台条目 → NeteaseRadio（榜单/分类/搜索三处共用）。 */
export function radioToNeteaseRadio(r: any): NeteaseRadio {
  return {
    id: Number(r.id),
    name: String(r.name ?? ''),
    author: String(r.dj?.nickname ?? ''),
    cover: normalizeCover(r.picUrl),
    desc: r.desc ? String(r.desc) : undefined,
    category: r.category ? String(r.category) : undefined,
    categoryId: r.categoryId != null ? Number(r.categoryId) : undefined,
    programCount: r.programCount != null ? Number(r.programCount) : undefined,
    subCount: r.subCount != null ? Number(r.subCount) : undefined,
    playCount: r.playCount != null ? Number(r.playCount) : undefined,
  }
}

/** NeteaseRadio → AudioShow。medium 按分类名推断（与 LRTS fatherTypeName 策略对齐）。 */
export function showToAudioShow(radio: NeteaseRadio, lastFetchedAt = Date.now()): AudioShow {
  const medium = /有声书|小说|文学|故事|广播剧/.test(radio.category ?? '') ? 'audiobook' : 'podcast'
  return {
    id: makeAudioId('netease', radio.id),
    sourceKind: 'netease' as AudioSourceKind,
    feedUrl: '',
    title: radio.name,
    author: radio.author,
    cover: radio.cover,
    description: radio.desc,
    category: radio.category,
    medium,
    lastFetchedAt,
  }
}

/**
 * weapi 节目（program）→ AudioEpisode。
 * 节目本体不是音频，音频挂在 mainSong（song id）上——fetchPlayUrl 靠它二次取直链。
 * 跳过缺 mainSong.id 的条目（VIP 下架节目常缺，不可播）。
 * isVip：fee=1（VIP，与 music parseSong 语义一致）或节目 isPaid=true。
 */
export function programToEpisode(p: any, showId: string): AudioEpisode | null {
  const songId = p.mainSong?.id
  if (songId == null || p.name == null)
    return null
  return {
    id: String(songId),
    showId,
    title: String(p.name),
    description: p.description ? String(p.description) : undefined,
    // 时效签名直链走 fetchPlayUrl 现取，这里留空（types.ts AudioEpisode.audioUrl 约定）
    audioUrl: '',
    mimeType: 'audio/mpeg',
    durationSec: p.mainSong.duration != null ? Math.round(Number(p.mainSong.duration) / 1000) : undefined,
    pubDate: p.createTime != null ? Number(p.createTime) : undefined,
    artwork: normalizeCover(p.coverUrl) || undefined,
    isVip: p.mainSong.fee === 1 || p.isPaid === true,
  }
}

export class NeteaseRadioAdapter extends AudioAdapterBase implements IAudioAdapter, INeteaseRadioAdapter {
  readonly sourceKind: AudioSourceKind = 'netease'

  /** weapi 加密 POST 合体（encryptWeApi + music netease postRequest 模式）。 */
  private async weApiPost<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const enc = encryptWeApi(JSON.stringify(payload))
    const body = `params=${encodeURIComponent(enc.params)}&encSecKey=${encodeURIComponent(enc.encSecKey)}`
    const res = await this.http.request<T>({
      url: `${WEAPI_BASE}/${path}`,
      method: 'POST',
      data: body,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Referer': REFERER,
        'X-Real-IP': randomIP(),
        'X-Forwarded-For': randomIP(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      timeout: 20000,
    })
    if (res.statusCode < 200 || res.statusCode >= 300)
      throw new Error(`HTTP ${res.statusCode}`)
    const data = res.data as any
    if (typeof data === 'string')
      throw new Error(`网易云电台接口响应非 JSON（前 120 字）：${(data as string).slice(0, 120)}`)
    if (data?.code !== 200)
      throw new Error(`网易云电台接口返回异常 code=${data?.code} msg=${data?.message ?? data?.msg ?? ''}（${path}）`)
    return data
  }

  async fetchToplist(): Promise<NeteaseRadio[]> {
    const d = await this.weApiPost<any>('djradio/toplist', {})
    return Array.isArray(d.toplist) ? d.toplist.map(radioToNeteaseRadio) : []
  }

  async fetchCategories(): Promise<NeteaseRadioCategory[]> {
    const d = await this.weApiPost<any>('djradio/category/get', {})
    if (!Array.isArray(d.categories))
      return []
    const seen = new Set<number>()
    const out: NeteaseRadioCategory[] = []
    for (const c of d.categories) {
      const id = Number(c?.id)
      const name = c?.name != null ? String(c.name) : ''
      if (!Number.isFinite(id) || id <= 0 || !name || seen.has(id))
        continue
      seen.add(id)
      out.push({ id, name })
    }
    return out
  }

  async fetchCategoryRadios(cateId: number, pageNum = 1, pageSize = 30): Promise<{ radios: NeteaseRadio[], total: number, hasMore: boolean }> {
    const d = await this.weApiPost<any>('djradio/hot', {
      cateId,
      limit: pageSize,
      offset: (pageNum - 1) * pageSize,
    })
    const radios = Array.isArray(d.djRadios) ? d.djRadios.map(radioToNeteaseRadio) : []
    const total = Number(d.count) || radios.length
    // 服务端给 hasMore；字段缺失时按满页兜底（末页恰好满页会多拉一次空页，无害）
    const hasMore = d.hasMore === true || (d.hasMore == null && radios.length >= pageSize)
    return { radios, total, hasMore }
  }

  async searchRadios(keyword: string, pageSize = 30): Promise<NeteaseRadio[]> {
    if (!keyword.trim())
      return []
    const d = await this.weApiPost<any>('search/get', {
      csrf_token: '',
      s: keyword,
      type: 1009,
      limit: pageSize,
      offset: 0,
    })
    const radios = d.result?.djRadios
    return Array.isArray(radios) ? radios.map(radioToNeteaseRadio) : []
  }

  /** IAudioAdapter 入口：`netease:<radioId>` → 电台元数据。 */
  async fetchShow(idOrUrl: string): Promise<AudioShow> {
    const radioId = radioIdFromId(idOrUrl)
    const d = await this.weApiPost<any>('djradio/v2/get', { id: radioId })
    const info = d.data ?? d.djRadio
    if (!info?.name || info?.id == null)
      throw new Error(`网易云电台详情缺少元数据（前 120 字）：${JSON.stringify(d).slice(0, 120)}`)
    return showToAudioShow(radioToNeteaseRadio({ ...info, dj: info.dj }))
  }

  /** IAudioAdapter 入口：电台 → 节目列表分页（时间倒序）。 */
  async fetchEpisodes(idOrUrl: string, pageNum = 1, pageSize = 30): Promise<AudioEpisodePage> {
    const radioId = radioIdFromId(idOrUrl)
    const d = await this.weApiPost<any>('dj/program/byradio', {
      radioId,
      limit: pageSize,
      offset: (pageNum - 1) * pageSize,
      asc: false,
    })
    const showId = makeAudioId('netease', radioId)
    const rawPrograms = Array.isArray(d.programs) ? d.programs : []
    const episodes = rawPrograms
      .map((p: any) => programToEpisode(p, showId))
      .filter((e: AudioEpisode | null): e is AudioEpisode => e !== null)
    const total = Number(d.count) || episodes.length
    // 兜底用原始 programs 长度（过滤后长度在本页有下架节目被剔除时会误判 hasMore=false）
    const hasMore = d.more === true || (d.more == null && rawPrograms.length >= pageSize)
    return { episodes, total, hasMore }
  }

  /** 单集播放直链：song id → 时效签名 mp3。null URL = VIP/无版权，抛错由 UI toast。 */
  async fetchPlayUrl(episode: AudioEpisode): Promise<string> {
    const parsed = parseAudioId(episode.showId)
    if (parsed?.kind !== 'netease')
      throw new Error(`单集不属于网易云电台：${episode.showId}`)
    const d = await this.weApiPost<any>('song/enhance/player/url', {
      ids: [episode.id],
      br: 320000,
    })
    const url = d.data?.[0]?.url
    if (!url)
      throw new Error('无法获取播放地址（节目可能为 VIP 专属或已下架）')
    return normalizeCover(url)
  }
}
