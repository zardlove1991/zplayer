import type { IMusicAdapter, MusicSong, MusicArtist, ArtistSongPage } from './types'
import { useHttpClient } from '@zplayer/shared/core'
import { UA_PC } from './types'

const KUWO_REFERER = 'http://www.kuwo.cn/'
const KUWO_SEARCH_API = 'https://www.kuwo.cn/search/searchMusicBykeyWord'
const KUWO_CONVERT_SIGN_API = 'https://mobi.kuwo.cn/mobi.s'
const KUWO_ANTI_API = 'https://antiserver.kuwo.cn/anti.s'
const KUWO_LYRIC_API = 'https://m.kuwo.cn/newh5/singles/songinfoandlrc'
const KUWO_PLAY_API = 'https://www.kuwo.cn/api/v1/www/music/playUrl'
const KUWO_BANG_API = 'https://kbangserver.kuwo.cn/ksong.s'
const KUWO_INFO_API = 'https://www.kuwo.cn/api/www/music/musicInfo'
const KUWO_ARTIST_MUSIC_API = 'https://www.kuwo.cn/api/www/artist/artistMusic'

function generateKwToken(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let result = ''
  for (let i = 0; i < 32; i++)
    result += chars[Math.floor(Math.random() * chars.length)]
  return result
}

export class KuwoAdapter implements IMusicAdapter {
  readonly source = 'kuwo'
  private kwToken = generateKwToken()

  getDisplayName(): string {
    return '酷我音乐'
  }

  private buildHeaders(): Record<string, string> {
    return {
      'User-Agent': UA_PC,
      'Referer': KUWO_REFERER,
      'Cookie': `kw_token=${this.kwToken}`,
      'csrf': this.kwToken,
    }
  }

  private async request<T>(url: string, opts?: { data?: any, header?: Record<string, string> }): Promise<T> {
    return useHttpClient().get<T>(url, { params: opts?.data as Record<string, any> | undefined, headers: opts?.header })
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.request<any>(KUWO_SEARCH_API, {
      data: {
        all: keyword,
        pn: 1,
        rn: 30,
        vipver: 1,
        client: 'kt',
        ft: 'music',
        cluster: 0,
        strategy: 2012,
        encoding: 'utf8',
        rformat: 'json',
        mobi: 1,
        issubtitle: 1,
        show_copyright_off: 1,
      },
      header: this.buildHeaders(),
    })

    const songs = data?.data?.list || data?.list || data?.abslist
    if (!Array.isArray(songs)) return []

    return songs.map((s: any) => ({
      id: String(s.MUSICRID?.replace('MUSIC_', '') || s.rid || ''),
      title: s.SONGNAME || s.NAME || s.name || '',
      artist: s.ARTIST || s.FARTIST || s.artist || '',
      album: s.ALBUM || s.album || '',
      cover: s.web_albumpic_short
        ? `https://img2.kuwo.cn/star/albumcover/${s.web_albumpic_short}`
        : (s.albumpic || s.hts_MVPIC || ''),
      duration: Math.floor(s.DURATION || s.duration || 0),
      source: 'kuwo',
      vip: s.payInfo?.feeType?.vip === 1,
    }))
  }

  async getStreamUrl(songId: string): Promise<string> {
    // Method 1: mobi convert_url_with_sign
    const qualities = ['2000kflac', 'flac', '320kmp3', '128kmp3']
    for (const br of qualities) {
      try {
        const url = await this.tryStreamViaSign(songId, br)
        if (url) return url
      }
      catch {}
    }

    // Method 2: playUrl with Secret header
    try {
      const url = await this.tryStreamViaPlayUrl(songId)
      if (url) return url
    }
    catch {}

    // Method 3: antiserver
    try {
      const url = await this.tryStreamViaAnti(songId)
      if (url) return url
    }
    catch {}

    throw new Error('无法获取酷我播放地址')
  }

  private async tryStreamViaSign(rid: string, br: string): Promise<string | null> {
    const randomId = `C_APK_guanwang_${Date.now()}${Math.floor(Math.random() * 1000000)}`
    const data = await this.request<any>(KUWO_CONVERT_SIGN_API, {
      data: {
        f: 'web',
        source: 'kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk',
        from: 'PC',
        type: 'convert_url_with_sign',
        br,
        rid,
        user: randomId,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': KUWO_REFERER,
        'Cookie': `kw_token=${this.kwToken}`,
      },
    })
    return data?.data?.url || data?.url || null
  }

  private async tryStreamViaPlayUrl(rid: string): Promise<string | null> {
    const data = await this.request<any>(KUWO_PLAY_API, {
      data: {
        mid: rid,
        type: 'music',
        httpsStatus: 1,
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': KUWO_REFERER,
        'Cookie': 'kw_token=secret_token',
        'Secret': 'kuwo_web_secret',
      },
    })
    const url = data?.data?.url
    return url ? url.replace(/^http:/, 'https:') : null
  }

  private async tryStreamViaAnti(rid: string): Promise<string | null> {
    const data = await this.request<any>(KUWO_ANTI_API, {
      data: {
        format: 'mp3',
        rid,
        response: 'url',
        type: 'convert_url3',
      },
      header: {
        'User-Agent': UA_PC,
        'Referer': 'http://www.kuwo.cn/',
      },
    })
    if (typeof data === 'string' && data.startsWith('http'))
      return data.replace(/^http:/, 'https:')
    return null
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const data = await this.request<any>(KUWO_LYRIC_API, {
        data: { musicId: songId, httpsStatus: 1 },
        header: {
          'User-Agent': UA_PC,
          'Referer': 'http://m.kuwo.cn/',
        },
      })

      const lrclist = data?.data?.lrclist
      if (!Array.isArray(lrclist)) return ''

      return lrclist
        .map((item: any) => {
          const secs = parseFloat(item.time || item.lineLyricTime || 0)
          const m = Math.floor(secs / 60)
          const s = Math.floor(secs) % 60
          const ms = Math.floor((secs - Math.floor(secs)) * 100)
          return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${item.lineLyric}`
        })
        .join('\n')
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.request<any>(KUWO_PLAY_API, {
        data: { mid: id, type: 'music', httpsStatus: 1 },
        header: this.buildHeaders(),
      })
      const d = data?.data
      if (!d) return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'kuwo' }
      return {
        id: String(id),
        title: d.name || d.songName || '',
        artist: d.artist || '',
        album: d.album || '',
        cover: d.pic || d.albumpic || '',
        duration: d.duration || 0,
        source: 'kuwo',
      }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'kuwo' }
    }
  }

  async getHotSongs(limit = 30, bangId = 93): Promise<MusicSong[]> {
    let list: any[] = []
    try {
      const data = await this.request<any>(KUWO_BANG_API, {
        data: {
          from: 'pc',
          fmt: 'json',
          pn: 0,
          rn: limit,
          type: 'bang',
          data: 'content',
          id: bangId,
          show_copyright_off: 0,
          pcbtn: 1,
        },
        header: {
          'User-Agent': UA_PC,
          'Referer': KUWO_REFERER,
        },
      })
      list = Array.isArray(data?.musiclist) ? data.musiclist : []
    }
    catch {
      return []
    }

    // 酷我榜单接口的 musiclist 结构性不含封面字段，需逐首通过单曲信息接口补全
    const songs: MusicSong[] = list.map((s: any) => ({
      id: String(s.id || ''),
      title: s.name || '',
      artist: s.artist || '',
      album: s.album || '',
      cover: '',
      duration: Math.floor(s.duration || 0),
      source: 'kuwo',
      vip: s.payInfo?.feeType?.vip === 1,
    }))

    // 并发补封面，限流避免触发风控；单首失败则保留空封面（不阻塞榜单展示）
    const CONCURRENCY = 8
    for (let i = 0; i < songs.length; i += CONCURRENCY) {
      const batch = songs.slice(i, i + CONCURRENCY)
      await Promise.all(batch.map(async (song) => {
        try {
          const cover = await this.fetchSongCover(song.id)
          if (cover) song.cover = cover
        }
        catch {}
      }))
    }

    return songs
  }

  /** 单曲封面：榜单接口不含封面字段，通过单曲信息接口补全 */
  private async fetchSongCover(rid: string): Promise<string> {
    const data = await this.request<any>(KUWO_INFO_API, {
      data: { mid: rid, httpsStatus: 1 },
      header: this.buildHeaders(),
    })
    const pic = data?.data?.pic || data?.data?.albumpic || ''
    return pic ? pic.replace(/^http:/, 'https:') : ''
  }

  async getHotArtists(limit = 16): Promise<MusicArtist[]> {
    try {
      // 兜底：如果单端点不通，fallback 到从热歌榜取前 N 个歌手
      const hotSongs = await this.getHotSongs(Math.max(limit * 3, 30), 93)
      const seen = new Set<string>()
      const artists: MusicArtist[] = []
      for (const song of hotSongs) {
        const id = song.artist
        if (!id || seen.has(id)) continue
        seen.add(id)
        artists.push({
          id,
          name: id,
          avatar: song.cover || '',
          songCount: 0,
          source: 'kuwo',
        })
        if (artists.length >= limit) break
      }
      return artists
    }
    catch {
      return []
    }
  }

  async getArtistHotSongs(artistId: string, limit = 30, _name?: string): Promise<MusicSong[]> {
    const page = await this.getArtistSongs(artistId, _name, 0, limit)
    return page.songs
  }

  /**
   * 酷我歌手歌曲分页：artistMusic 端点支持 pn/rn 翻页。
   * 失败时首屏降级为热歌榜按歌手名匹配的近似展示。
   */
  async getArtistSongs(artistId: string, _name: string | undefined, offset: number, limit: number): Promise<ArtistSongPage> {
    try {
      const pn = Math.floor(offset / Math.max(limit, 1)) + 1
      const data = await this.request<any>(KUWO_ARTIST_MUSIC_API, {
        data: { artistid: artistId, pn, rn: limit },
        header: this.buildHeaders(),
      })
      const list = Array.isArray(data?.data?.list) ? data.data.list : []
      const total = Number(data?.data?.total || 0)
      const songs = list.slice(0, limit).map((s: any) => ({
        id: String(s.rid || s.id || ''),
        title: s.name || s.songname || '',
        artist: s.artist || s.artistName || '',
        album: s.album || s.albumName || '',
        cover: String(s.pic || s.albumpic || '').replace(/^http:/, 'https:'),
        duration: Math.floor(s.duration || 0),
        source: 'kuwo',
        vip: s.payInfo?.feeType?.vip === 1,
      }))
      const fetched = offset + songs.length
      const hasMore = total > 0 ? fetched < total : songs.length >= limit
      return { songs, nextOffset: hasMore ? fetched : undefined, total }
    }
    catch {
      if (offset > 0) return { songs: [] }
      try {
        // 兜底：用热歌榜做"该歌手热门歌曲"的近似展示。
        // 酷我「按歌手筛选歌曲」端点不稳时，全榜歌曲中按歌手名字段匹配。
        const hotSongs = await this.getHotSongs(50, 93)
        const matched = hotSongs.filter(s => s.artist === artistId).slice(0, limit)
        const fallback = matched.length ? matched : hotSongs.slice(0, limit)
        return { songs: fallback, total: fallback.length }
      }
      catch {
        return { songs: [] }
      }
    }
  }

  async getPlaylistSongs(playlistId: string, limit = 50): Promise<MusicSong[]> {
    try {
      const data = await this.request<any>('https://www.kuwo.cn/api/www/playlist/playListInfo', {
        data: {
          pid: playlistId,
          pn: 0,
          rn: limit,
        },
        header: {
          'User-Agent': UA_PC,
          'Referer': KUWO_REFERER,
        },
      })
      const list = Array.isArray(data?.data?.musicList) ? data.data.musicList : []
      return list.slice(0, limit).map((s: any) => ({
        id: String(s.id || s.rid || ''),
        title: s.name || '',
        artist: s.artist || '',
        album: s.album || '',
        cover: s.pic || '',
        duration: Math.floor(s.duration || 0),
        source: 'kuwo',
        vip: s.payInfo?.feeType?.vip === 1,
      }))
    }
    catch {
      return []
    }
  }
}
