import CryptoJS from 'crypto-js'
import { useHttpClient } from '@zplayer/shared/core'
import type { IMusicAdapter, MusicSong, MusicPlaylist, MusicArtist, ArtistSongPage } from './types'
import type { MusicQuality, LyricData, SearchResult } from './types'
import { UA_PC } from './types'

const QQ_SEARCH_REFERER = 'http://m.y.qq.com'
const QQ_DOWNLOAD_REFERER = 'http://y.qq.com'
const QQ_REFERER = 'https://y.qq.com/'
const QQ_SEARCH_API = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp'
const QQ_MUSICU_API = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const QQ_LYRIC_API = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const QQ_SINGER_TRACK_API = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_track_cp.fcg'

/** QQ 音乐常用榜单 topId（musicu.fcg 排行榜模块用） */
const QQ_TOP_IDS: Record<string, number> = {
  hot: 26, // 热歌榜
  new: 27, // 新歌榜
  rise: 4, // 飙升榜
  rap: 19, // 说唱榜
}

function base64Decode(str: string): string {
  return CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Base64.parse(str))
}

/**
 * QQ GetSingerList 的 area 是「单一地区」码，公共契约的 1001=华语 在 QQ 端
 * 拆成内地(1)+港台(2) 两个 area，需要并发拉取后合并。
 */
const ARTIST_REGION_AREAS: Record<number, number[]> = {
  1001: [1, 2], // 华语 = 内地 + 港台
  1002: [3],    // 欧美
  1003: [4],    // 日本
  1004: [5],    // 韩国
}
/** 「全部」= QQ 原生 -100，单次请求即可 */
const ALL_ARTIST_AREAS = [-100]
export class QqAdapter implements IMusicAdapter {
  readonly source = 'qq'

  getDisplayName(): string {
    return 'QQ音乐'
  }

  private async request<T>(url: string, opts?: { data?: any, header?: Record<string, string>, method?: 'GET' | 'POST' }): Promise<T> {
    const method = opts?.method || 'GET'
    const res = await useHttpClient().request<T>({
      url,
      method,
      params: method === 'GET' ? (opts?.data as Record<string, any> | undefined) : undefined,
      data: method === 'POST' ? opts?.data : undefined,
      headers: opts?.header,
    })
    if (res.statusCode >= 200 && res.statusCode < 300) return res.data
    throw new Error(`HTTP ${res.statusCode}`)
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.request<any>(QQ_SEARCH_API, {
      data: {
        w: keyword,
        format: 'json',
        p: 1,
        n: 30,
        cr: 1,
        g_tk: 5381,
        t: 0,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': QQ_SEARCH_REFERER,
      },
    })

    const songs = data?.data?.song?.list
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => this.parseSearchSong(s))
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const n = 30
    const data = await this.request<any>(QQ_SEARCH_API, {
      data: {
        w: keyword,
        format: 'json',
        p: page,
        n,
        cr: 1,
        g_tk: 5381,
        t: 0,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': QQ_SEARCH_REFERER,
      },
    })

    const songs = data?.data?.song?.list
    if (!Array.isArray(songs)) return { songs: [], isEnd: true }
    const total = Number(data?.data?.song?.total_song_num || data?.data?.song?.total || 0)
    return {
      songs: songs.map((s: any) => this.parseSearchSong(s)),
      isEnd: total > 0 ? page * n >= total : songs.length < n,
    }
  }

  private parseSearchSong(s: any): MusicSong {
    return {
      id: s.songmid || String(s.songid),
      title: s.songname || '',
      artist: s.singer?.map((a: any) => a.name).join(',') || '',
      // getArtistSongs 期望 singer_mid、getAlbumSongs 期望 album mid
      artistId: s.singer?.[0]?.mid || undefined,
      albumId: s.albummid || undefined,
      album: s.albumname || '',
      cover: s.albummid
        ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.albummid}.jpg`
        : '',
      duration: Math.floor(s.interval || 0),
      source: 'qq',
      vip: s.pay?.paypayplay === 1 || s.pay?.payplay === 1,
    }
  }

  /** 用户音质 → QQ 音乐文件名前缀 */
  private static readonly QUALITY_PREFIX: Record<MusicQuality, Array<{ prefix: string, ext: string }>> = {
    low: [{ prefix: 'C400', ext: 'm4a' }, { prefix: 'M500', ext: 'mp3' }],
    standard: [{ prefix: 'M500', ext: 'mp3' }, { prefix: 'M800', ext: 'mp3' }],
    high: [{ prefix: 'RS01', ext: 'flac' }, { prefix: 'M800', ext: 'mp3' }],
    super: [{ prefix: 'RS01', ext: 'flac' }, { prefix: 'M800', ext: 'mp3' }],
  }

  async getStreamUrl(songId: string, quality: MusicQuality = 'standard'): Promise<string> {
    const songmid = songId
    const guid = String(Math.floor(Math.random() * 9000000000) + 1000000000)

    const qualityChain = QqAdapter.QUALITY_PREFIX[quality]

    const filenames: string[] = []
    const songmids: string[] = []
    const songtypes: number[] = []

    for (const { prefix, ext } of qualityChain) {
      filenames.push(`${prefix}${songmid}${songmid}.${ext}`)
      songmids.push(songmid)
      songtypes.push(0)
    }

    const requestData = {
      comm: {
        cv: 4747474,
        ct: 24,
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        notice: 0,
        platform: 'yqq.json',
        needNewCode: 1,
        uin: 0,
      },
      req_1: {
        module: 'music.vkey.GetVkey',
        method: 'UrlGetVkey',
        param: {
          guid,
          songmid: songmids,
          songtype: songtypes,
          uin: '0',
          loginflag: 0,
          platform: '20',
          filename: filenames,
        },
      },
    }

    const data = await this.request<any>(QQ_MUSICU_API, {
      method: 'POST',
      data: requestData,
      header: {
        'User-Agent': UA_PC,
        'Referer': QQ_DOWNLOAD_REFERER,
        'Content-Type': 'application/json',
      },
    })

    const midUrlInfo = data?.req_1?.data?.midurlinfo
    if (!midUrlInfo)
      throw new Error('无法获取QQ音乐播放地址')

    for (const expectedFilename of filenames) {
      for (const info of midUrlInfo) {
        if (info.filename === expectedFilename && info.purl)
          return `https://ws.stream.qqmusic.qq.com/${info.purl}`
      }
    }

    throw new Error('无法获取QQ音乐播放地址，该歌曲可能需要 VIP 或受版权保护')
  }

  async getLyrics(songId: string): Promise<LyricData> {
    try {
      const data = await this.request<any>(QQ_LYRIC_API, {
        data: {
          songmid: songId,
          pcachetime: Date.now(),
          g_tk: 5381,
          loginUin: 0,
          hostUin: 0,
          inCharset: 'utf8',
          outCharset: 'utf-8',
          notice: 0,
          platform: 'yqq',
          needNewCode: 0,
          format: 'json',
        },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const lyricBase64 = data?.lyric
      const rawLrc = lyricBase64 ? base64Decode(lyricBase64) : ''
      const translation = data?.trans ? base64Decode(data.trans) : undefined
      return { rawLrc, translation: translation || undefined }
    }
    catch {
      return { rawLrc: '' }
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const reqData = {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.pf_song_detail_svr',
          method: 'get_song_detail_yqq',
          param: { song_mid: id },
        },
      }

      const data = await this.request<any>(QQ_MUSICU_API, {
        data: { format: 'json', data: JSON.stringify(reqData) },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const track = data?.req?.data?.track_info
      if (!track)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qq' }

      return {
        id: track.mid || id,
        title: track.name || '',
        artist: track.singer?.map((a: any) => a.name).join(',') || '',
        album: track.album?.name || '',
        cover: track.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${track.album.mid}.jpg`
          : '',
        duration: Math.floor(track.interval || 0),
        source: 'qq',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'qq' }
    }
  }

  /**
   * QQ 推荐歌单：用 musicu.fcg 的 playlist.PlayListCategory 拉 top N。
   * 返回 playlist 形如 { dirid, dissid, dissname, logo, song_count, ... }。
   */
  async getHotPlaylists(limit = 12): Promise<MusicPlaylist[]> {
    try {
      const data = await this.request<any>(QQ_MUSICU_API, {
        method: 'POST',
        data: JSON.stringify({
          comm: { ct: 19, cv: 1859, uin: '0' },
          playlist: {
            module: 'playlist.PlayListCategory',
            method: 'GetPlaylistByPage',
            param: {
              page: 1,
              pagesize: limit,
              sortId: 1,
              sortType: 1,
              categoryId: 10000000,
              type: -1,
            },
          },
        }),
        header: {
          'User-Agent': UA_PC,
          'Referer': QQ_REFERER,
          'Content-Type': 'application/json',
        },
      })

      const list = Array.isArray(data?.playlist?.data?.v_playlist) ? data.playlist.data.v_playlist : []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.dissid || p.tid || ''),
        name: p.dissname || '',
        cover: p.logo || p.imgurl || '',
        trackCount: p.song_count || 0,
        source: 'qq',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * QQ 榜单：bangId 走字符串（'hot'/'new'/'rise'/'rap'），也兼容数字（直接当 topId）。
   * 不传 bangId 时默认「热歌榜」topId=26。
   */
  async getHotSongs(limit = 30, bangId?: number | string): Promise<MusicSong[]> {
    let topId = 26
    if (typeof bangId === 'string' && QQ_TOP_IDS[bangId]) topId = QQ_TOP_IDS[bangId]
    else if (typeof bangId === 'number') topId = bangId
    try {
      const data = await this.request<any>(QQ_MUSICU_API, {
        method: 'POST',
        data: JSON.stringify({
          comm: { ct: 19, cv: 1859, uin: '0' },
          toplist: {
            module: 'musicTop.TopList',
            method: 'GetDetail',
            param: { topId, offset: 0, num: limit },
          },
        }),
        header: {
          'User-Agent': UA_PC,
          'Referer': QQ_REFERER,
          'Content-Type': 'application/json',
        },
      })

      const songs = data?.toplist?.data?.songList || []
      return songs.slice(0, limit).map((s: any) => ({
        id: s.mid || String(s.id),
        title: s.title || s.name || '',
        artist: s.singer?.map((a: any) => a.name).join(',') || '',
        album: s.album?.name || '',
        cover: s.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.album.mid}.jpg`
          : '',
        duration: Math.floor(s.interval || 0),
        source: 'qq',
        vip: s.pay?.payplay === 1,
      }))
    }
    catch {
      return []
    }
  }

  /**
   * QQ 热门歌手：categoryCode 缺省 = 全部，offset = 第几页起点（sin 参数）。
   *
   * QQ GetSingerList 的 area 是「单一地区」：1=内地 2=港台 3=欧美 4=日本 5=韩国，
   * 没有「华语」这个合并项，-100 才是「全部」。而公共契约的 1001=华语 同时涵盖
   * 内地 + 港台，所以 1001 要并发拉两个 area 再轮转合并（与 netease 的处理一致）。
   */
  async getHotArtists(limit = 30, categoryCode?: number, offset = 0): Promise<MusicArtist[]> {
    // 对外地区码 → QQ area 列表；未知值原样直传（兼容直接传 area 码的调用方）
    const areas = categoryCode === undefined
      ? ALL_ARTIST_AREAS
      : (ARTIST_REGION_AREAS[categoryCode] ?? [categoryCode])
    // 并发拉各 area，按 offset 对齐分页，去重后截断到 limit
    const perArea = Math.ceil(limit / areas.length) + 2
    const lists = await Promise.all(
      areas.map(area => this.fetchArtistsByArea(area, perArea, offset)),
    )
    // 轮转交织各 area，保证「华语」首屏同时覆盖内地与港台，
    // 避免顺序拼接导致内地把港台挤出首屏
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

  /** 单 area 拉取（私有，被 getHotArtists 复用） */
  private async fetchArtistsByArea(area: number, limit: number, offset: number): Promise<MusicArtist[]> {
    try {
      const data = await this.request<any>(QQ_MUSICU_API, {
        method: 'POST',
        data: JSON.stringify({
          comm: { ct: 19, cv: 1859, uin: '0' },
          singerList: {
            module: 'music.MusicinfoSingerListServer',
            method: 'GetSingerList',
            param: {
              area,
              sex: -100,
              genre: -100,
              index: -1,
              sin: offset,
              cur_page: Math.floor(offset / Math.max(limit, 1)) + 1,
            },
          },
        }),
        header: {
          'User-Agent': UA_PC,
          'Referer': QQ_REFERER,
          'Content-Type': 'application/json',
        },
      })

      const list = data?.singerList?.data?.singerlist || []
      return list.slice(0, limit).map((a: any) => ({
        id: a.singer_mid || String(a.singer_id || ''),
        name: a.singer_name || '',
        avatar: a.singer_pic
          ? a.singer_pic.replace('http://', 'https://').replace(/\/mid_/, '/300x300/')
          : '',
        songCount: a.song_num || 0,
        albumCount: a.album_num || 0,
        source: 'qq',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * QQ 歌手热门歌曲：id 是 singer_mid。
   * 端点 fcg_v8_singer_track_cp 返回该歌手全部歌曲（order=listen 按热度倒序）。
   */
  async getArtistHotSongs(id: string, limit = 30): Promise<MusicSong[]> {
    const page = await this.getArtistSongs(id, undefined, 0, limit)
    return page.songs
  }

  /**
   * QQ 歌手歌曲分页：begin/num 直接对应 offset/limit。
   */
  async getArtistSongs(id: string, _name: string | undefined, offset: number, limit: number): Promise<ArtistSongPage> {
    try {
      const data = await this.request<any>(QQ_SINGER_TRACK_API, {
        data: {
          singermid: id,
          order: 'listen',
          num: limit,
          begin: offset,
          songstatus: 1,
        },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const list = data?.data?.tracklist || []
      const total = Number(data?.data?.total || data?.data?.totalnum || 0)
      const songs = list.slice(0, limit).map((s: any) => ({
        id: s.mid || String(s.id || s.songid),
        title: s.title || s.name || '',
        artist: s.singer?.map((a: any) => a.name).join(',') || '',
        artistId: s.singer?.[0]?.mid || undefined,
        album: s.album?.name || '',
        albumId: s.album?.mid || undefined,
        cover: s.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.album.mid}.jpg`
          : '',
        duration: Math.floor(s.interval || 0),
        source: 'qq',
        vip: s.pay?.payplay === 1,
      }))
      const fetched = offset + songs.length
      const hasMore = total > 0 ? fetched < total : songs.length >= limit
      return { songs, nextOffset: hasMore ? fetched : undefined, total }
    }
    catch {
      return { songs: [] }
    }
  }

  /**
   * QQ 专辑歌曲：id 是 album mid（midmid）。
   * 端点：musicu.fcg album.song.GetData，按 albummid 拉取专辑内歌曲。
   */
  async getAlbumSongs(id: string, limit = 100): Promise<MusicSong[]> {
    try {
      const data = await this.request<any>(QQ_MUSICU_API, {
        method: 'POST',
        data: JSON.stringify({
          comm: { ct: 19, cv: 1859, uin: '0' },
          req: {
            module: 'music.musichallAlbum.AlbumSongList',
            method: 'GetSongList',
            param: { albumMid: id, songBegin: 0, songNum: limit, order: 2 },
          },
        }),
        header: {
          'User-Agent': UA_PC,
          'Referer': QQ_REFERER,
          'Content-Type': 'application/json',
        },
      })

      const list = data?.req?.data?.songList || data?.req?.data?.songlist || []
      return list.slice(0, limit).map((s: any) => ({
        id: s.mid || s.songmid || String(s.id || ''),
        title: s.title || s.songname || '',
        artist: s.singer?.map((a: any) => a.name).join(',') || '',
        album: s.album?.name || '',
        cover: s.album?.mid
          ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + s.album.mid + '.jpg'
          : '',
        duration: Math.floor(s.interval || 0),
        source: 'qq',
        vip: s.pay?.payplay === 1,
      }))
    }
    catch {
      return []
    }
  }

  /**
   * QQ 歌单详情：id 是 dissid（QQ 歌单 id）。
   */
  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    try {
      const data = await this.request<any>('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg', {
        data: {
          type: 1,
          json: 1,
          utf8: 1,
          onlysong: 0,
          nosign: 1,
          disstid: id,
          format: 'json',
        },
        header: { 'User-Agent': UA_PC, 'Referer': QQ_REFERER },
      })

      const songs = data?.songlist || []
      return songs.slice(0, limit).map((s: any) => ({
        id: s.mid || String(s.id || s.songid),
        title: s.title || s.name || '',
        artist: s.singer?.map((a: any) => a.name).join(',') || '',
        album: s.album?.name || '',
        cover: s.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.album.mid}.jpg`
          : '',
        duration: Math.floor(s.interval || 0),
        source: 'qq',
        vip: s.pay?.payplay === 1,
      }))
    }
    catch {
      return []
    }
  }
}
