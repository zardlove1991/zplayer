import type { MusicSong } from './types'
import { UA_MOBILE } from './types'
import { MusicAdapterBase } from './base'

const MIGU_REFERER = 'http://music.migu.cn/'
const MIGU_SEARCH_API = 'http://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do'
const MIGU_LISTEN_API = 'http://app.pd.nf.migu.cn/MIGUM2.0/v1.0/content/sub/listenSong.do'
const MIGU_RESOURCE_API = 'http://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do'
const MIGU_MAGIC_USER_ID = '15548614588710179085069'

export class MiguAdapter extends MusicAdapterBase {
  readonly source = 'migu'

  getDisplayName(): string {
    return '咪咕音乐'
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.get<any>(MIGU_SEARCH_API, {
      params: {
        ua: 'Android_migu',
        version: '5.0.1',
        text: keyword,
        pageNo: 1,
        pageSize: 30,
        searchSwitch: JSON.stringify({
          song: 1, album: 0, singer: 0, tagSong: 0, mvSong: 0, songlist: 0, bestShow: 1,
        }),
      },
      headers: {
        'User-Agent': UA_MOBILE,
        'Referer': MIGU_REFERER,
      },
    })

    const songs = data?.songResultData?.result
    if (!Array.isArray(songs)) return []

    const results: MusicSong[] = []
    for (const item of songs) {
      const song = this.convertItemToSong(item)
      if (song) results.push(song)
    }
    return results
  }

  async getStreamUrl(songId: string): Promise<string> {
    const parts = songId.split('|')
    if (parts.length < 3)
      throw new Error('咪咕歌曲ID格式错误')

    const contentId = parts[0]
    const resourceType = parts[1]
    const formatType = parts[2]

    const formats = [formatType, 'HQ', 'PQ', 'SQ']
    for (const fmt of formats) {
      try {
        const url = await this.tryListenUrl(contentId, resourceType, fmt)
        if (url) return url
      }
      catch {}
    }

    throw new Error('无法获取咪咕播放地址')
  }

  private async tryListenUrl(contentId: string, resourceType: string, toneFlag: string): Promise<string | null> {
    try {
      const data = await this.get<any>(MIGU_LISTEN_API, {
        params: {
          toneFlag,
          netType: '00',
          userId: MIGU_MAGIC_USER_ID,
          ua: 'Android_migu',
          version: '5.1',
          copyrightId: '0',
          contentId,
          resourceType,
          channel: '0',
        },
        headers: {
          'User-Agent': UA_MOBILE,
          'Referer': MIGU_REFERER,
        },
      })

      if (data?.data?.url)
        return data.data.url
      if (data?.url)
        return data.url
      if (typeof data === 'string' && data.startsWith('http'))
        return data
    }
    catch {}
    return null
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const contentId = songId.split('|')[0]
      if (!contentId) return ''

      const data = await this.get<any>(MIGU_RESOURCE_API, {
        params: { resourceId: contentId, resourceType: 2 },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const resources = data?.resource
      if (!resources?.length) return ''

      let lrcUrl = resources[0]?.lrcUrl || resources[0]?.lyricUrl || ''
      if (!lrcUrl) return ''
      lrcUrl = lrcUrl.replace(/^http:/, 'https:')

      const lyricData = await this.get<string>(lrcUrl, {
        headers: { 'User-Agent': UA_MOBILE, 'Referer': 'https://y.migu.cn/' },
      })
      return typeof lyricData === 'string' ? lyricData : ''
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    const contentId = id.split('|')[0] || id
    try {
      const data = await this.get<any>('http://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/queryById.do', {
        params: { resourceType: 2, contentId },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const item = data?.data?.resource || (Array.isArray(data?.resource) ? data.resource[0] : null)
      if (!item)
        return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'migu' }

      return this.convertItemToSong(item) || { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'migu' }
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'migu' }
    }
  }

  private convertItemToSong(item: any): MusicSong | null {
    const name = (item.name || item.songName || '').trim()
    if (!name) return null

    const rateFormats = item.rateFormats || []
    if (rateFormats.length === 0) return null

    const candidates: { index: number, size: number }[] = []
    let duration = 0
    let hasNonVipFormat = false

    for (let i = 0; i < rateFormats.length; i++) {
      const fmt = rateFormats[i]
      const size = Number.parseInt(fmt.androidSize || fmt.size || '0', 10)
      const isVip = (fmt.showTag || []).includes('vip')
      if (!isVip) {
        hasNonVipFormat = true
        candidates.push({ index: i, size })
      }

      if (duration === 0 && size > 0 && fmt.formatType === 'PQ')
        duration = Math.floor((size * 8) / 128000)
    }

    if (candidates.length === 0) {
      for (let i = 0; i < rateFormats.length; i++) {
        const size = Number.parseInt(rateFormats[i].androidSize || rateFormats[i].size || '0', 10)
        candidates.push({ index: i, size })
      }
    }

    if (candidates.length === 0) return null

    candidates.sort((a, b) => b.size - a.size)
    const bestFormat = rateFormats[candidates[0].index]

    const contentId = item.contentId || item.copyrightId || ''
    const resourceType = bestFormat.resourceType || '2'
    const formatType = bestFormat.formatType || 'PQ'

    const artistNames: string[] = []
    const seenArtists = new Set<string>()
    const collectName = (n: string) => {
      const trimmed = (n || '').trim()
      if (trimmed && !seenArtists.has(trimmed)) {
        seenArtists.add(trimmed)
        artistNames.push(trimmed)
      }
    }
    for (const singer of (item.singers || [])) collectName(singer.name)
    for (const artist of (item.artists || [])) collectName(artist.name)
    if (artistNames.length === 0 && item.singer) {
      for (const n of item.singer.split('|')) collectName(n)
    }

    let albumName = (item.album || '').trim()
    if (item.albums?.length > 0 && (item.albums[0].name || '').trim())
      albumName = item.albums[0].name.trim()

    const cover = this.pickImage(item.imgItems || []) || this.pickImage(item.albumImgs || [])

    return {
      id: `${contentId}|${resourceType}|${formatType}`,
      title: name,
      artist: artistNames.join(' / ') || '',
      album: albumName,
      cover,
      duration,
      source: 'migu',
      // 所有音质都标 vip 才算 vip 歌曲
      vip: !hasNonVipFormat,
    }
  }

  private pickImage(items: any[]): string {
    for (const preferred of ['02', '01', '03']) {
      for (const item of items) {
        if (item.imgSizeType === preferred && (item.img || '').trim())
          return item.img
      }
    }
    for (const item of items) {
      if ((item.img || '').trim()) return item.img
    }
    return ''
  }
}
