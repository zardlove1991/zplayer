import type { IMusicAdapter, MusicSong, MusicPlaylist, MusicArtist, ArtistSongPage, MvDetail, MusicPlaylistDetail, MusicMvItem, MusicMvPage, MusicSuggestion } from './types'
import type { MusicQuality, LyricData, SearchResult, MusicStreamInfo } from './types'
import { useHttpClient } from '@zplayer/shared/core'
import { UA_PC } from './types'
import { encryptLinux, encryptWeApi, encryptEApi } from './netease-crypto'
import { useNeteaseDeviceStore } from '../stores/netease-device'

const LINUX_API = 'https://music.163.com/api/linux/forward'
const DOWNLOAD_WEAPI = 'https://music.163.com/weapi/song/enhance/player/url'
const DOWNLOAD_EAPI = 'https://interface3.music.163.com/eapi/song/enhance/player/url/v1'
const LYRIC_API = 'https://music.163.com/weapi/song/lyric'
/** eapi song/lyric/v1：逐字歌词（YRC）仅客户端 API 下发 */
const LYRIC_V1_EAPI = 'https://interface3.music.163.com/eapi/song/lyric/v1'
const SONG_DETAIL_API = 'https://music.163.com/weapi/v1/song/detail'
const PLAYLIST_DETAIL_API = 'https://music.163.com/weapi/v6/playlist/detail'
/** 官方榜清单（与移动端 useMusicBrowse 的 OFFICIAL_CHARTS 保持一致；id 即 playlist id） */
const OFFICIAL_TOPLISTS: Array<{ id: string, name: string }> = [
  { id: '3778678', name: '热歌榜' },
  { id: '2884035', name: '新歌榜' },
  { id: '19723756', name: '飙升榜' },
  { id: '2250011882', name: '说唱榜' },
]
const TOP_PLAYLISTS_API = 'https://music.163.com/weapi/personalized/playlist'
const TOP_PLAYLISTS_LIMIT = 12
const ARTIST_LIST_API = 'https://music.163.com/weapi/artist/list'
/** 明文 GET 的歌手搜索（type=100）：返回 artists[].picUrl / img1v1Url，用于按名字取歌手头像 */
const ARTIST_SEARCH_API = 'https://music.163.com/api/search/get/web'
const ARTIST_SONGS_API = 'https://music.163.com/weapi/artist/songs'
const ARTIST_TOP_SONG_API = 'https://music.163.com/weapi/artist/top/song'
const ALBUM_DETAIL_API = 'https://music.163.com/weapi/v1/album/detail'
const MV_DETAIL_API = 'https://music.163.com/weapi/mv/detail'
const MV_ALL_API = 'https://music.163.com/weapi/mv/all'
const ARTIST_MVS_API = 'https://music.163.com/weapi/artist/mvs'
const SEARCH_GET_API = 'https://music.163.com/weapi/search/get'

/**
 * NetEase 歌手分类（weapi/artist/list 的 categoryCode 是「性别 × 地区」子类，不是纯地区）：
 * - 华语：1001 男 / 1002 女 / 1003 组合
 * - 欧美：2001 男 / 2002 女 / 2003 组合
 * - 日本：6001 男 / 6002 女 / 6003 组合
 * - 韩国：7001 男 / 7002 女 / 7003 组合
 *
 * 对外契约（IMusicAdapter）categoryCode 保持「地区」语义：1001=华语、1002=欧美、1003=日本、1004=韩国，
 * 与 migu/kugou 的地区码一致；内部把地区码映射到 3 个子分类并发拉取，
 * 避免「日本 tab 实际是华语组合」「韩国 tab 实际是欧美男歌手」这类错位。
 */
const ARTIST_REGION_SUBCODES: Record<number, number[]> = {
  1001: [1001, 1002, 1003], // 华语
  1002: [2001, 2002, 2003], // 欧美
  1003: [6001, 6002, 6003], // 日本
  1004: [7001, 7002, 7003], // 韩国
}
/** 「全部」= 12 个子分类并发混拉 */
const ALL_ARTIST_SUBCODES = [1001, 1002, 1003, 2001, 2002, 2003, 6001, 6002, 6003, 7001, 7002, 7003]
const REFERER = 'http://music.163.com/'

/**
 * 中国大陆三大运营商公网 IP 段（节选）。参考 go-music-dl utils/ip.go 的做法：
 * 网易云 IP 信誉库会把全 0 / 127 / 255 这类假 IP 直接拒，必须用真实 ISP 段
 * 才能让 X-Forwarded-For / X-Real-IP 伪装"看起来像普通国内用户"。
 *
 * 段内末段用 1-254 随机，避免末段 0（网络地址）/ 255（广播地址）。
 *
 * 历史踩坑：2026-09 实测发现 116.255.0.0/16 被网易风控拉黑（命中后 weapi/mv/detail
 * 返回 brs={}，实测 20 次 3 次命中 ≈15% 失败率），该网段滥用历史被记入信誉库。
 * 已从列表剔除；如遇其他网段被封，由 getMvDetail 的 brs-empty 重试兜底（换 IP 再拉）。
 */
const CN_IP_RANGES: Array<[number, number, number]> = [
  // 中国电信
  [218, 192, 0], // 218.192.0.0/16
  [124, 232, 0], // 124.232.0.0/16
  [183, 14, 0], // 183.14.0.0/16
  [220, 170, 0], // 220.170.0.0/16
  // 中国联通
  [112, 96, 0], // 112.96.0.0/16
  [113, 200, 0], // 113.200.0.0/16
  [123, 138, 0], // 123.138.0.0/16
  // 中国移动
  [117, 136, 0], // 117.136.0.0/16
  [120, 196, 0], // 120.196.0.0/16
  [183, 207, 0], // 183.207.0.0/16
  [111, 0, 0], // 111.0.0.0/16
]

function randomIP(): string {
  const [a, b, c] = CN_IP_RANGES[Math.floor(Math.random() * CN_IP_RANGES.length)]
  const d = Math.floor(Math.random() * 254) + 1
  return `${a}.${b}.${c}.${d}`
}

/**
 * eapi 取流响应单项 → 可播流信息；不可播返回 null。
 * 不可播 = 无 URL，或 freeTrialInfo 非 null（无 VIP 会话时网易对 VIP 歌下发
 * 30s 试听地址——绝不能当正常歌播，否则跨源兜底误判成功、用户听 30s 断）。
 * http:// 强制 https://（ATS/cleartext，见 CLAUDE.md 排查经验）。
 */
export function pickNeteaseStream(item: any): MusicStreamInfo | null {
  if (!item || typeof item.url !== 'string' || !item.url)
    return null
  if (item.freeTrialInfo != null)
    return null
  return {
    url: item.url.replace(/^http:\/\//, 'https://'),
    gain: typeof item.gain === 'number' ? item.gain : undefined,
    peak: typeof item.peak === 'number' ? item.peak : undefined,
    level: typeof item.level === 'string' && item.level ? item.level : undefined,
    type: typeof item.type === 'string' ? item.type.toLowerCase() : undefined,
    size: typeof item.size === 'number' ? item.size : undefined,
  }
}

export class NeteaseAdapter implements IMusicAdapter {
  readonly source = 'netease'

  getDisplayName(): string {
    return '网易云音乐'
  }

  private buildHeaders(): Record<string, string> {
    return {
      'User-Agent': UA_PC,
      'Referer': REFERER,
      'X-Real-IP': randomIP(),
      'X-Forwarded-For': randomIP(),
    }
  }

  /**
   * eapi 请求 header（伪装 PC 客户端）。字段对齐 mygo-cloudmusic eapi.go eapiPost：
   * appver/osver/versioncode/channel/resolution 齐全 + deviceId 跨会话稳定。
   * 旧实现把 header 序列化成字符串再嵌入 payload，被外层 JSON.stringify 二次
   * 转义（header: "{\"os\"...}"），服务端大概率当缺省处理——本方法传对象修正。
   */
  private buildEapiHeader(): Record<string, string> {
    return {
      os: 'pc',
      appver: '3.1.17.204416',
      osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
      channel: 'netease',
      deviceId: useNeteaseDeviceStore().ensure(),
      versioncode: '140',
      mobilename: '',
      buildver: String(Math.floor(Date.now() / 1000)),
      resolution: '1920x1080',
      requestId: `${Date.now()}_${String(Date.now() % 10000).padStart(4, '0')}`,
      __csrf: '',
    }
  }

  private async postRequest<T>(url: string, body: string, headers: Record<string, string>): Promise<T> {
    const res = await useHttpClient().request<T>({
      url,
      method: 'POST',
      data: body,
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    if (res.statusCode >= 200 && res.statusCode < 300) return res.data
    throw new Error(`HTTP ${res.statusCode}`)
  }

  private parseSong(s: any): MusicSong {
    return {
      id: String(s.id),
      title: s.name || '',
      artist: s.ar?.map((a: any) => a.name).join(',') || '',
      // ar/al 数组项原生带 id，供歌行跳转歌手/专辑详情页
      artistId: s.ar?.[0]?.id ? String(s.ar[0].id) : undefined,
      album: s.al?.name || '',
      albumId: s.al?.id ? String(s.al.id) : undefined,
      cover: s.al?.picUrl || '',
      duration: Math.floor((s.dt || 0) / 1000),
      source: 'netease',
      // s.mv 是数字 id，0 = 无 MV
      mvId: s.mv ? String(s.mv) : undefined,
      fee: s.fee,
      // fee: 0=免费 1=VIP 4=购买专辑 8=低音质免费
      vip: s.fee === 1 || s.fee === 4,
    }
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const page = await this.fetchSearchPage(keyword, 0, 30)
    return page.songs
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const limit = 30
    const offset = (page - 1) * limit
    const result = await this.fetchSearchPage(keyword, offset, limit)
    return {
      songs: result.songs,
      isEnd: offset + result.songs.length >= result.total || !result.songs.length,
    }
  }

  /** 云搜索分页（歌手详情分页与 search 共用） */
  private async fetchSearchPage(keyword: string, offset: number, limit: number): Promise<{ songs: MusicSong[], total: number }> {
    try {
      const innerParams = {
        method: 'POST',
        url: 'https://music.163.com/api/cloudsearch/pc',
        params: { s: keyword, type: 1, offset, limit },
      }
      const eparams = encryptLinux(JSON.stringify(innerParams))
      const body = `eparams=${encodeURIComponent(eparams)}`
      const data = await this.postRequest<any>(LINUX_API, body, this.buildHeaders())
      const result = data?.result
      return {
        songs: Array.isArray(result?.songs) ? result.songs.map((s: any) => this.parseSong(s)) : [],
        total: Number(result?.songCount || 0),
      }
    }
    catch {
      return { songs: [], total: 0 }
    }
  }

  /** 用户音质偏好 → 网易云 eapi level 名称 */
  private static readonly QUALITY_LEVEL: Record<MusicQuality, string> = {
    low: 'standard',
    standard: 'exhigh',
    high: 'lossless',
    super: 'hires',
  }

  /** 音质 → weapi 降级 bitrate 起始值（eapi 失效时用） */
  private static readonly QUALITY_BITRATE: Record<MusicQuality, number[]> = {
    low: [128000, 192000, 320000],
    standard: [320000, 192000, 128000],
    high: [320000, 192000, 128000],
    super: [320000, 192000, 128000],
  }

  /**
   * 带元数据取流：eapi（含 gain/peak）→ weapi 降级链 → null。
   * getStreamUrl 是它的薄封装（保持 throw 语义，调用方 catch 分支不变）。
   */
  async getStreamInfo(songId: string, quality: MusicQuality = 'standard'): Promise<MusicStreamInfo | null> {
    const eapi = await this.fetchEapiStreamItem(songId, NeteaseAdapter.QUALITY_LEVEL[quality])
    if (eapi)
      return eapi
    // weapi 降级链：fetchWeapiStreamItem 失败抛错，逐档 catch 继续试下一 br
    for (const br of NeteaseAdapter.QUALITY_BITRATE[quality]) {
      try {
        const weapi = await this.fetchWeapiStreamItem(songId, br)
        if (weapi)
          return weapi
      }
      catch {}
    }
    return null
  }

  async getStreamUrl(songId: string, quality: MusicQuality = 'standard'): Promise<string> {
    const info = await this.getStreamInfo(songId, quality)
    if (info?.url)
      return info.url
    throw new Error('无法获取播放地址')
  }

  private async fetchWeapiStreamItem(songId: string, br: number): Promise<MusicStreamInfo | null> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({ ids: [songId], br }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(DOWNLOAD_WEAPI, body, this.buildHeaders())
    // 与 eapi 同一道闸：weapi 端点同样会下发 freeTrialInfo 试听片段（fee=1 无登录
    // / fee=8 高 br 档），拦截后返回 null 让上层 for 循环继续试下一档 br；
    // http→https 强转也与 eapi 路径一致（ATS/cleartext，APP 端明文被静默拦截）
    return pickNeteaseStream(data?.data?.[0])
  }

  /** eapi 取流项；失败返回 null（试听拦截/https 强转由 pickNeteaseStream 统一判定） */
  private async fetchEapiStreamItem(songId: string, level: string): Promise<MusicStreamInfo | null> {
    const payload = JSON.stringify({
      ids: [Number.parseInt(songId, 10)],
      level,
      encodeType: 'flac',
      header: this.buildEapiHeader(),
    })
    const eparams = encryptEApi(DOWNLOAD_EAPI, payload)
    const body = `params=${encodeURIComponent(eparams)}`
    try {
      const data = await this.postRequest<any>(DOWNLOAD_EAPI, body, this.buildHeaders())
      return pickNeteaseStream(data?.data?.[0])
    }
    catch {
      return null
    }
  }

  /**
   * 搜索联想（web API 明文 GET，无需加密——对齐 mygo search_suggest.go；
   * 接口字段 order 是网易的类型权重序，结果按它重排并截 10 条）
   */
  async searchSuggest(keyword: string): Promise<MusicSuggestion[]> {
    try {
      const res = await useHttpClient().request<any>({
        url: `https://music.163.com/api/search/suggest/web?s=${encodeURIComponent(keyword)}`,
        method: 'GET',
        headers: this.buildHeaders(),
      })
      const r = res?.data?.result || {}
      const byKind: Record<string, MusicSuggestion[]> = {}
      byKind.songs = (r.songs || []).map((s: any) => ({
        kind: 'song',
        id: String(s.id),
        name: s.name || '',
        detail: (s.artists || []).map((a: any) => a.name).join(', '),
      }))
      byKind.artists = (r.artists || []).map((a: any) => ({ kind: 'artist', id: String(a.id), name: a.name || '' }))
      byKind.albums = (r.albums || []).map((a: any) => ({ kind: 'album', id: String(a.id), name: a.name || '', detail: a.artist?.name }))
      byKind.playlists = (r.playlists || []).map((p: any) => ({ kind: 'playlist', id: String(p.id), name: p.name || '', detail: p.creator?.nickname }))
      const out: MusicSuggestion[] = []
      for (const k of [...(Array.isArray(r.order) ? r.order : []), 'songs', 'artists', 'albums', 'playlists']) {
        if (byKind[k]) {
          out.push(...byKind[k])
          delete byKind[k] // order 与默认序重叠时只取一次
        }
      }
      return out.slice(0, 10)
    }
    catch {
      return []
    }
  }

  async getLyrics(songId: string): Promise<LyricData> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      id: songId,
      lv: -1,
      tv: -1,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    // yrc 请求不能被 weapi 失败连带吞掉：weapi 挂了 data 为 null，可选链兜出
    // 空 lrc/translation，yrc 原样保留（buildWordLines 直接以 YRC 渲染逐字歌词）
    const [data, yrc] = await Promise.all([
      this.postRequest<any>(LYRIC_API, body, this.buildHeaders()).catch(() => null),
      this.fetchYrc(songId).catch(() => ''),
    ])
    const rawLrc = data?.lrc?.lyric || ''
    const translation = data?.tlyric?.lyric || ''
    return { rawLrc, translation: translation || undefined, yrc: yrc || undefined }
  }

  /** eapi song/lyric/v1 拿逐字歌词（YRC 仅客户端 API 下发）。失败静默空串 */
  private async fetchYrc(songId: string): Promise<string> {
    const payload = JSON.stringify({
      id: Number.parseInt(songId, 10),
      cp: false,
      tv: 0,
      lv: 0,
      rv: 0,
      kv: 0,
      yv: 0,
      ytv: 0,
      yrv: 0,
      header: this.buildEapiHeader(),
    })
    const eparams = encryptEApi(LYRIC_V1_EAPI, payload)
    const body = `params=${encodeURIComponent(eparams)}`
    try {
      const data = await this.postRequest<any>(LYRIC_V1_EAPI, body, this.buildHeaders())
      return typeof data?.yrc?.lyric === 'string' ? data.yrc.lyric : ''
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({ ids: [id] }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(SONG_DETAIL_API, body, this.buildHeaders())
      const songs = data?.songs
      if (songs?.[0]) return this.parseSong(songs[0])
    }
    catch {}
    return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'netease' }
  }

  /**
   * MV 详情（IMusicAdapter.getMvDetail 实现，桌面端「看 MV」入口用）。
   * weapi/mv/detail 的 data.brs 直接携带各清晰度 mp4 直链（wsSecret/wsTime 签名，有时效），
   * 因此调用方每次现取、不要持久化；URL 统一改写 https（CDN 实测支持，规避打包态混合内容拦截）。
   *
   * brs-empty 重试：网易云风控会因 X-Real-IP（CN_IP_RANGES 随机）落在被滥用的网段
   * 而在 code=200 的响应里把 brs 抽空（≈15% 历史失败率，已剔除 116.255.x.x）。
   * 若仍有网段被封，每次重试 buildHeaders() 重新随机 IP，最多 3 次拿不到就按原错误抛出。
   */
  async getMvDetail(mvId: string): Promise<MvDetail> {
    const MAX_ATTEMPTS = 3
    let lastError: Error | null = null
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({ csrf_token: '', id: mvId }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(MV_DETAIL_API, body, this.buildHeaders())
      const mv = data?.data
      if (data?.code !== 200 || !mv)
        throw new Error(`MV 详情获取失败 code=${data?.code ?? '?'}`)

      const urls: Record<string, string> = {}
      for (const [quality, url] of Object.entries(mv.brs || {})) {
        if (typeof url === 'string' && url)
          urls[quality] = url.replace(/^http:/, 'https:')
      }
      if (Object.keys(urls).length) {
        return {
          id: String(mv.id ?? mvId),
          name: mv.name || '',
          artist: mv.artistName || '',
          cover: mv.cover || '',
          duration: Math.floor((mv.duration || 0) / 1000),
          urls,
          playCount: Number(mv.playCount || 0) || undefined,
        }
      }
      // brs 为空：记下错误，下次重试换 IP。code=200 + 空 brs 通常是命中风控黑名单网段。
      lastError = new Error('MV 无可播放地址')
      if (attempt < MAX_ATTEMPTS) {
        await new Promise(r => setTimeout(r, 100 * attempt))
        continue
      }
    }
    throw lastError || new Error('MV 无可播放地址')
  }

  /** mv/first 与 artist/mvs 的条目结构略异（封面 cover vs imgurl），统一映射 */
  private parseMvItem(m: any): MusicMvItem {
    return {
      id: String(m.id),
      name: m.name || '',
      artist: m.artistName || m.artists?.[0]?.name || '',
      artistId: m.artistId ? String(m.artistId) : (m.artists?.[0]?.id ? String(m.artists[0].id) : undefined),
      cover: m.cover || m.imgurl || '',
      duration: Math.floor((m.duration || 0) / 1000),
      playCount: Number(m.playCount || 0) || undefined,
    }
  }

  /**
   * 全部 MV 分页（IMusicAdapter.getMvList 实现，MV 库 tab 滚动加载用）。
   * weapi/mv/all：data 顶层数组 + 顶层 hasMore；区域参数实测不生效，恒传 ''（全部）。
   */
  async getMvList(offset: number, limit = 30): Promise<MusicMvPage> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      area: '',
      limit,
      offset,
      order: true,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(MV_ALL_API, body, this.buildHeaders())
    const list = Array.isArray(data?.data) ? data.data : []
    return { mvs: list.map((m: any) => this.parseMvItem(m)), hasMore: !!data?.hasMore }
  }

  /** 歌手 MV 分页（IMusicAdapter.getArtistMvs 实现，歌手详情页 MV 视图用）。响应的 mvs/hasMore 在顶层 */
  async getArtistMvs(artistId: string, offset: number, limit = 30): Promise<MusicMvPage> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      artistId: Number.parseInt(artistId, 10),
      limit,
      offset,
      total: true,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(ARTIST_MVS_API, body, this.buildHeaders())
    const list = Array.isArray(data?.mvs) ? data.mvs : []
    return { mvs: list.slice(0, limit).map((m: any) => this.parseMvItem(m)), hasMore: !!data?.hasMore }
  }

  /** MV 搜索（IMusicAdapter.searchMvs 实现，搜索页 MV 视图用）。weapi/search/get type=1004，hasMore 由 mvCount 推导 */
  async searchMvs(keyword: string, offset: number, limit = 30): Promise<MusicMvPage> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      csrf_token: '',
      s: keyword,
      type: 1004,
      offset,
      limit,
      total: true,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(SEARCH_GET_API, body, this.buildHeaders())
    const mvs = Array.isArray(data?.result?.mvs) ? data.result.mvs : []
    const total = Number(data?.result?.mvCount || 0)
    return { mvs: mvs.map((m: any) => this.parseMvItem(m)), hasMore: total > 0 ? offset + mvs.length < total : mvs.length >= limit }
  }

  async getHotSongs(limit = 30, playlistId = '3778678'): Promise<MusicSong[]> {
    // playlistId = NetEase 官方榜单/歌单的 playlist id。默认 3778678 = 云音乐热歌榜。
    // 其他常用榜单：2884035(新歌榜) / 19723756(飙升榜) / 5215086867(原创榜)
    try {
      const playlist = await this.fetchWeApiPlaylist(playlistId, limit)
      const tracks = playlist?.tracks || []
      return tracks.slice(0, limit).map((s: any) => this.parseSong(s))
    }
    catch {
      return []
    }
  }

  /** weapi/v6/playlist/detail 请求体（getHotSongs / getPlaylistDetail 共用） */
  private async fetchWeApiPlaylist(playlistId: string, limit: number): Promise<any> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      id: playlistId,
      n: limit,
      s: 0,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    const data = await this.postRequest<any>(PLAYLIST_DETAIL_API, body, this.buildHeaders())
    // netease 业务错误码（如 -460/-301 反爬）抛错让上层知道，不要静默吞
    if (data && typeof data === 'object' && data.code !== undefined && data.code !== 200) {
      throw new Error(`netease.playlist code=${data.code} msg=${data.message || '?'} playlistId=${playlistId}`)
    }
    return data?.playlist || null
  }

  /**
   * 远端歌单详情（IMusicAdapter.getPlaylistDetail 实现，桌面端「从链接导入歌单」用）。
   * 与 getPlaylistSongs 同端点，但把歌单名/封面一并带回（导入本地歌单时用作标题）。
   */
  async getPlaylistDetail(id: string, limit = 200): Promise<MusicPlaylistDetail> {
    const playlist = await this.fetchWeApiPlaylist(id, limit)
    if (!playlist) throw new Error('歌单不存在或已下线')
    const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : []
    return {
      name: playlist.name || '',
      cover: playlist.coverImgUrl || '',
      songs: tracks.slice(0, limit).map((s: any) => this.parseSong(s)),
    }
  }

  async getHotPlaylists(limit = TOP_PLAYLISTS_LIMIT): Promise<MusicPlaylist[]> {
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({
        n: limit,
        limit,
      }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(TOP_PLAYLISTS_API, body, this.buildHeaders())
      if (data && typeof data === 'object' && data.code !== undefined && data.code !== 200) {
        throw new Error(`netease.getHotPlaylists code=${data.code} msg=${data.message || '?'}`)
      }
      const list = data?.result || []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.id || ''),
        name: p.name || '',
        cover: p.picUrl || '',
        trackCount: p.trackCount || 0,
        source: 'netease',
        playCount: typeof p.playCount === 'number' ? p.playCount : undefined,
      }))
    }
    catch {
      return []
    }
  }

  /**
   * 官方榜列表（音乐库「热门榜单」tab 用）。
   * 端点复用 /weapi/v6/playlist/detail（n:1 只取元数据）：榜单 id 即 playlist id，
   * 从 data.playlist 读 name/coverImgUrl/trackCount；单个榜失败过滤掉，不阻塞整组。
   */
  async getTopLists(): Promise<MusicPlaylist[]> {
    const results = await Promise.all(OFFICIAL_TOPLISTS.map(async (chart) => {
      try {
        const { params, encSecKey } = encryptWeApi(JSON.stringify({ id: chart.id, n: 1, s: 0 }))
        const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
        const data = await this.postRequest<any>(PLAYLIST_DETAIL_API, body, this.buildHeaders())
        if (!data || typeof data !== 'object'
          || (data.code !== undefined && data.code !== 200) || !data.playlist) return null
        const pl = data.playlist
        return {
          id: String(pl.id || chart.id),
          name: pl.name || chart.name,
          cover: pl.coverImgUrl || '',
          trackCount: pl.trackCount || 0,
          source: 'netease',
        }
      }
      catch {
        return null
      }
    }))
    return results.filter((p): p is MusicPlaylist => p !== null)
  }

  /**
   * 单个歌单的歌曲列表（歌单详情页用）。
   * 端点与 getHotSongs 相同（都是 /weapi/v6/playlist/detail），仅 playlistId 不同；
   * 因此直接委托给 getHotSongs，避免重复 weapi 加密样板。
   */
  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    return this.getHotSongs(limit, id)
  }

  /**
   * 专辑歌曲列表（专辑详情页用）。
   * 端点：weapi/v1/album/detail，返回 album.songs。
   */
  async getAlbumSongs(id: string, limit = 100): Promise<MusicSong[]> {
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({ id }))
      const body = 'params=' + encodeURIComponent(params) + '&encSecKey=' + encodeURIComponent(encSecKey)
      const data = await this.postRequest<any>(ALBUM_DETAIL_API, body, this.buildHeaders())
      const songs = data?.album?.songs || data?.songs || []
      return songs.slice(0, limit).map((s: any) => this.parseSong(s))
    }
    catch {
      return []
    }
  }

  /**
   * 按名字搜歌手头像（本地/WebDAV 歌手文件夹封面用）。
   * 走明文 GET 的 search/get/web（type=100）：无需 weapi 加密，未登录会话也能用；
   * img1v1Url 是方形头像，picUrl 分辨率更高，优先 1:1 的那张。
   */
  async searchArtists(keyword: string, limit = 10): Promise<MusicArtist[]> {
    const name = keyword.trim()
    if (!name) return []
    try {
      const res = await useHttpClient().request<any>({
        url: `${ARTIST_SEARCH_API}?s=${encodeURIComponent(name)}&type=100&offset=0&limit=${limit}`,
        method: 'GET',
        headers: this.buildHeaders(),
      })
      const list = res?.data?.result?.artists
      if (!Array.isArray(list)) return []
      return list.map((a: any) => ({
        id: String(a.id || ''),
        name: a.name || '',
        alias: Array.isArray(a.alias) && a.alias.length ? a.alias : (Array.isArray(a.alia) ? a.alia : []),
        avatar: this.normalizeArtistAvatar(a.img1v1Url || a.picUrl || ''),
        songCount: Number(a.musicSize || 0),
        albumCount: Number(a.albumSize || 0),
        source: 'netease',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * 热门歌手列表（歌手 tab 数据源）。
   *
   * categoryCode 采用「地区」语义：不传 = 全部，1001 = 华语，1002 = 欧美，1003 = 日本，1004 = 韩国。
   * 每个地区内部映射到 3 个子分类（男 / 女 / 组合）并发拉取 + dedupe，修复两个问题：
   * - 「日本/韩国」tab 拿到的是华语/欧美子分类（1003/1004 实为华语组合/欧美男歌手）；
   * - 「全部」漏掉欧美女/组合和全部日韩（旧实现只混拉了 1001~1004）。
   *
   * offset 翻页按子分类对齐（每个子分类各自跳过 offset 条）；合并采用轮转交织 + 去重，
   * 保证首屏覆盖到每个子分类，最后截断到 limit。
   * 端点：weapi/artist/list，initial=-1 不限首字母，total=true 返 total 字段。
   */
  async getHotArtists(limit = 30, categoryCode?: number, offset = 0): Promise<MusicArtist[]> {
    // 对外地区码 → 网易云子分类码；未知值原样直传（兼容直接传子分类码的调用方）
    const subcodes = categoryCode === undefined
      ? ALL_ARTIST_SUBCODES
      : (ARTIST_REGION_SUBCODES[categoryCode] ?? [categoryCode])
    // 并发拉各子分类，跨子分类按 offset 对齐分页，去重后截断到 limit
    const perCategory = Math.ceil(limit / subcodes.length) + 2
    const lists = await Promise.all(
      subcodes.map(cat => this.fetchArtistsByCategory(cat, perCategory, offset)),
    )
    // 轮转交织各子分类，保证「全部」/地区 tab 首屏覆盖到每个子分类（男/女/组合），
    // 避免顺序拼接导致「全部」前 30 条全是华语+欧美、日韩被挤出首屏
    const seen = new Set<string>()
    const merged: MusicArtist[] = []
    const maxLen = Math.max(...lists.map(list => list.length), 0)
    for (let i = 0; i < maxLen && merged.length < limit; i++) {
      for (const list of lists) {
        const a = list[i]
        if (!a || seen.has(a.id)) continue
        seen.add(a.id)
        merged.push(a)
        if (merged.length >= limit) break
      }
    }
    return merged
  }

  /** 单分类拉取（私有，被 getHotArtists 复用） */
  private async fetchArtistsByCategory(categoryCode: number, limit: number, offset: number): Promise<MusicArtist[]> {
    const { params, encSecKey } = encryptWeApi(JSON.stringify({
      categoryCode,
      initial: -1,
      offset,
      total: true,
      limit,
    }))
    const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
    try {
      const data = await this.postRequest<any>(ARTIST_LIST_API, body, this.buildHeaders())
      const list = data?.artists || []
      return list.slice(0, limit).map((a: any) => ({
        id: String(a.id || ''),
        name: a.name || '',
        // picUrl 是较高分辨率头像；img1v1Url 是 1:1 方形缩略图，缺失时兜底
        avatar: this.normalizeArtistAvatar(a.img1v1Url || a.picUrl || ''),
        songCount: a.musicSize || 0,
        albumCount: a.albumSize || 0,
        source: 'netease',
      }))
    }
    catch {
      return []
    }
  }

  /** 网易云图片 URL 支持 ?param=widthyheight 服务端缩放；
   * 歌手列表卡片只有 ~150px，统一压到 300x300，减少解码/内存/网络开销 */
  private normalizeArtistAvatar(url: string): string {
    // data: URL（IPC 已转成 base64）保持原样，避免污染 data 内容
    if (!url || /^data:/i.test(url)) return url
    try {
      const u = new URL(url)
      u.searchParams.delete('param')
      u.searchParams.set('param', '300y300')
      return u.toString()
    }
    catch {
      return url
    }
  }

  /**
   * 歌手热门歌曲（歌手详情页数据源）。
   *
   * 三段降级链：
   * 1. 主：name 走 search (cloudsearch/pc) — 已知对未登录 session 友好；
   *    在搜索结果里按歌手名过滤出本歌手的歌曲。该路径不依赖 weapi 鉴权，最稳定。
   * 2. 兜 1：weapi/artist/top/song — 老端点，对部分公开歌手仍能命中。
   * 3. 兜 2：weapi/artist/songs — 新端点（带 work_type/order）。
   *
   * why 优先搜索：v1/artist/songs 与 artist/top/song 对未登录会话返回 code: -460/301
   * (NetEase 强校验 MUSIC_U cookie)；而 dev proxy 在 vite.config.ts 显式过滤 cookie
   * 头不转发，所以即使用户浏览器带 cookie 也传不到 NetEase。search 端点最宽松。
   *
   * artistId 来自 getHotArtists 返回的 MusicArtist.id（NetEase 数字 ID 字符串）。
   * name 为可选：没传则跳过搜索阶段直接进 weapi 端点链。
   */
  async getArtistHotSongs(artistId: string, limit = 30, name?: string): Promise<MusicSong[]> {
    const page = await this.getArtistSongs(artistId, name, 0, limit)
    return page.songs
  }

  /**
   * 歌手歌曲分页（歌手详情页「加载更多」用）。
   *
   * 优先走 name 搜索路径（对未登录 session 友好），搜索排空后降级到
   * weapi/artist/top/song 与 weapi/artist/songs。nextOffset 是已消费的
   * 原始搜索游标，undefined 表示没有更多。
   */
  async getArtistSongs(artistId: string, name: string | undefined, offset: number, limit: number): Promise<ArtistSongPage> {
    if (name?.trim()) {
      const page = await this.searchArtistSongsByName(name, limit, offset)
      if (page.songs.length || offset > 0 || page.nextOffset !== undefined)
        return page
    }

    if (offset === 0) {
      const top = await this.tryArtistTopSongs(artistId, limit)
      if (top.songs.length) return top
    }
    return this.tryArtistSongsWeApi(artistId, offset, limit)
  }

  /**
   * 按歌手名搜索多页并过滤出该歌手的作品。
   * 搜索结果里 s.artist 形如 "周杰伦" 或 "周杰伦, 方文山"（多歌手），
   * split 后逐项匹配，命中任一即视为该歌手作品。
   * offset 是「已消费的命中条数」，分页时每页重新从头扫描，保证页码语义一致。
   */
  private async searchArtistSongsByName(name: string, limit: number, offset = 0): Promise<ArtistSongPage> {
    const needle = name.trim()
    if (!needle) return { songs: [] }
    const PAGE = 100
    const MAX_RAW_PAGES = 40
    const matched: MusicSong[] = []
    let rawOffset = 0
    let skip = offset
    let total = 0
    let hasMore = true
    let fetchedPages = 0

    while (matched.length < limit && fetchedPages < MAX_RAW_PAGES) {
      const page = await this.fetchSearchPage(name, rawOffset, PAGE)
      total = page.total
      if (!page.songs.length) {
        hasMore = false
        break
      }
      fetchedPages++
      for (const song of page.songs) {
        if (matched.length >= limit) break
        if (!song.artist) continue
        if (song.artist === needle || song.artist.split(/[,，]/).some(part => part.trim() === needle)) {
          if (skip > 0) {
            skip--
            continue
          }
          matched.push(song)
        }
      }
      rawOffset += page.songs.length
      // 网易云 API 实际返回条数可能少于请求的 PAGE（如请求100只返回~50），
      // 不能用 page.songs.length < PAGE 判断是否还有更多；改为只看 total 和空结果。
      if (total > 0 && rawOffset >= total) {
        hasMore = false
        break
      }
    }

    if (fetchedPages >= MAX_RAW_PAGES && matched.length < limit)
      hasMore = false

    return {
      songs: matched,
      nextOffset: hasMore ? offset + matched.length : undefined,
      total,
    }
  }

  private async tryArtistTopSongs(artistId: string, limit: number): Promise<ArtistSongPage> {
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({ csrf_token: '', id: artistId }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(ARTIST_TOP_SONG_API, body, this.buildHeaders())
      if (data?.code === 200 && Array.isArray(data.songs) && data.songs.length) {
        const songs = data.songs.slice(0, limit).map((s: any) => this.parseSong(s))
        return { songs, total: songs.length }
      }
    }
    catch {}
    return { songs: [] }
  }

  private async tryArtistSongsWeApi(artistId: string, offset: number, limit: number): Promise<ArtistSongPage> {
    try {
      const { params, encSecKey } = encryptWeApi(JSON.stringify({
        csrf_token: '',
        id: artistId,
        work_type: 1,
        order: 'hot',
        offset,
        limit,
      }))
      const body = `params=${encodeURIComponent(params)}&encSecKey=${encodeURIComponent(encSecKey)}`
      const data = await this.postRequest<any>(ARTIST_SONGS_API, body, this.buildHeaders())
      if (data?.code === 200 && Array.isArray(data.songs)) {
        const songs = data.songs.slice(0, limit).map((s: any) => this.parseSong(s))
        const total = Number(data.total || 0)
        const hasMore = total > 0 ? offset + songs.length < total : songs.length >= limit
        return { songs, nextOffset: hasMore ? offset + songs.length : undefined, total }
      }
    }
    catch {}
    return { songs: [] }
  }
}
