import type { MusicSong, MusicPlaylist, MusicArtist, ArtistSongPage } from './types'
import type { MusicQuality, LyricData, SearchResult } from './types'
import { UA_MOBILE } from './types'
import { MusicAdapterBase } from './base'

const MIGU_REFERER = 'http://music.migu.cn/'
const MIGU_SEARCH_API = 'https://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do'
const MIGU_LISTEN_API = 'https://app.pd.nf.migu.cn/MIGUM2.0/v1.0/content/sub/listenSong.do'
const MIGU_RESOURCE_API = 'https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do'
const MIGU_PLAYLIST_DETAIL_API = 'https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/listenPlaylist.do'
/** 咪咕 web 前端推荐歌单端点（不走 MIGUM2.0 mobile 协议） */
const MIGU_PLAYLIST_HOT_API = 'https://music.migu.cn/webfront/playlist/findAllPlayList.do'
const MIGU_MAGIC_USER_ID = '15548614588710179085069'

export class MiguAdapter extends MusicAdapterBase {
  readonly source = 'migu'

  getDisplayName(): string {
    return '咪咕音乐'
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const page = await this.fetchSearchPage(keyword, 1, 30)
    return page.songs
  }

  async searchPage(keyword: string, page: number): Promise<SearchResult> {
    const pageSize = 30
    const result = await this.fetchSearchPage(keyword, page, pageSize)
    return {
      songs: result.songs,
      isEnd: page * pageSize >= result.total || !result.songs.length,
    }
  }

  private async fetchSearchPage(keyword: string, pageNo: number, pageSize: number): Promise<{ songs: MusicSong[], total: number }> {
    const data = await this.get<any>(MIGU_SEARCH_API, {
      params: {
        ua: 'Android_migu',
        version: '5.0.1',
        text: keyword,
        pageNo,
        pageSize,
        searchSwitch: JSON.stringify({
          song: 1, album: 0, singer: 0, tagSong: 0, mvSong: 0, songlist: 0, bestShow: 1,
        }),
      },
      headers: {
        'User-Agent': UA_MOBILE,
        'Referer': MIGU_REFERER,
      },
    })

    const raw = data?.songResultData
    const list = Array.isArray(raw?.result) ? raw.result : []
    const results: MusicSong[] = []
    for (const item of list) {
      const song = this.convertItemToSong(item)
      if (song) results.push(song)
    }
    return {
      songs: results,
      total: Number(raw?.totalCount || raw?.resultcount || 0),
    }
  }

  /** 用户音质 → 咪咕 toneFlag 优先顺序（从高到低排列） */
  private static readonly QUALITY_TONE: Record<MusicQuality, string[]> = {
    low: ['PQ', 'HQ', 'SQ'],
    standard: ['HQ', 'PQ', 'SQ'],
    high: ['SQ', 'HQ', 'PQ'],
    super: ['SQ', 'HQ', 'PQ'],
  }

  async getStreamUrl(songId: string, quality: MusicQuality = 'standard'): Promise<string> {
    const parts = songId.split('|')
    if (parts.length < 3)
      throw new Error('咪咕歌曲ID格式错误')

    const contentId = parts[0]
    const resourceType = parts[1]
    const formatType = parts[2]

    const preferred = MiguAdapter.QUALITY_TONE[quality]
    // 原始 formatType 放首位（歌曲自带的默认音质），再按用户偏好补齐
    const seen = new Set([formatType])
    const formats = [formatType, ...preferred.filter(f => !seen.has(f) && seen.add(f))]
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

  async getLyrics(songId: string): Promise<LyricData> {
    try {
      const contentId = songId.split('|')[0]
      if (!contentId) return { rawLrc: '' }

      const data = await this.get<any>(MIGU_RESOURCE_API, {
        params: { resourceId: contentId, resourceType: 2 },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const resources = data?.resource
      if (!resources?.length) return { rawLrc: '' }

      let lrcUrl = resources[0]?.lrcUrl || resources[0]?.lyricUrl || ''
      if (!lrcUrl) return { rawLrc: '' }
      lrcUrl = lrcUrl.replace(/^http:/, 'https:')

      const lyricData = await this.get<string>(lrcUrl, {
        headers: { 'User-Agent': UA_MOBILE, 'Referer': 'https://y.migu.cn/' },
      })
      const rawLrc = typeof lyricData === 'string' ? lyricData : ''
      return { rawLrc }
    }
    catch {
      return { rawLrc: '' }
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    const contentId = id.split('|')[0] || id
    try {
      const data = await this.get<any>('https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/queryById.do', {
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

    // 歌手/专辑 id（migu 搜索响应原生携带，供歌行跳转详情页）
    const rawArtistId = item.singers?.[0]?.id || item.artists?.[0]?.id
    const rawAlbumId = item.albums?.[0]?.id

    const cover = this.pickImage(item.imgItems || []) || this.pickImage(item.albumImgs || [])

    return {
      id: `${contentId}|${resourceType}|${formatType}`,
      title: name,
      artist: artistNames.join(' / ') || '',
      artistId: rawArtistId ? String(rawArtistId) : undefined,
      album: albumName,
      albumId: rawAlbumId ? String(rawAlbumId) : undefined,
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

  /**
   * Migu 推荐歌单：先用 web 前端 findAllPlayList 拿热门歌单，
   * 失败兜底走 search_all.do songlist=1。
   */
  async getHotPlaylists(limit = 12): Promise<MusicPlaylist[]> {
    // 主路径：web 前端 API
    try {
      const data = await this.get<any>(MIGU_PLAYLIST_HOT_API, {
        params: {
          type: 1,
          pageNo: 1,
          pageSize: limit,
        },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.playList) ? data.playList : [])
      if (list.length) {
        return list.slice(0, limit).map((p: any) => ({
          id: String(p.id || p.playListId || p.playlistId || ''),
          name: p.name || p.title || p.playListName || '',
          cover: p.img || p.cover || p.image || '',
          trackCount: p.musicNum || p.songCount || p.musicCount || 0,
          source: 'migu',
        }))
      }
    }
    catch {
      // 继续走兜底
    }

    // 兜底：search 端点搜「热门」+ songlist=1
    try {
      const data = await this.get<any>(MIGU_SEARCH_API, {
        params: {
          ua: 'Android_migu',
          version: '5.0.1',
          text: '热门',
          pageNo: 1,
          pageSize: limit,
          searchSwitch: JSON.stringify({
            song: 0, album: 0, singer: 0, tagSong: 0, mvSong: 0, songlist: 1, bestShow: 1,
          }),
        },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const list = Array.isArray(data?.songlistResultData?.result) ? data.songlistResultData.result : []
      return list.slice(0, limit).map((p: any) => ({
        id: String(p.id || p.playListId || ''),
        name: p.name || p.title || '',
        cover: p.img || p.cover || '',
        trackCount: p.musicNum || p.songCount || 0,
        source: 'migu',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * Migu 榜单/新歌：通过 search_all.do 搜「热歌榜 / 新歌榜」名拿回近似 top。
   * bangId 不传 = 新歌速递（搜「新歌」），bangId='hot' = 搜「热歌榜」。
   *
   * 端点不严格对应「榜单 ID」，探测阶段先用此方案验证连通性，
   * 后续如能拿到 migu chartId 再切到专有榜单端点。
   */
  async getHotSongs(limit = 30, bangId?: number | string): Promise<MusicSong[]> {
    const text = typeof bangId === 'string' && bangId === 'hot' ? '热歌榜' : '新歌'
    try {
      const data = await this.get<any>(MIGU_SEARCH_API, {
        params: {
          ua: 'Android_migu',
          version: '5.0.1',
          text,
          pageNo: 1,
          pageSize: limit,
          searchSwitch: JSON.stringify({
            song: 1, album: 0, singer: 0, tagSong: 0, mvSong: 0, songlist: 0, bestShow: 1,
          }),
        },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const songs = Array.isArray(data?.songResultData?.result) ? data.songResultData.result : []
      const out: MusicSong[] = []
      for (const item of songs) {
        const song = this.convertItemToSong(item)
        if (song) out.push(song)
        if (out.length >= limit) break
      }
      return out
    }
    catch {
      return []
    }
  }

  /**
   * Migu 热门歌手：通过 search_all.do 搜歌手分类名（如「华语歌手」「欧美歌手」）。
   * categoryCode 1001-1004 映射到 text。
   * offset 暂用 pageNo 模拟（无原生分页接口）。
   */
  async getHotArtists(limit = 30, categoryCode?: number, offset = 0): Promise<MusicArtist[]> {
    const map: Record<number, string> = {
      1001: '华语歌手',
      1002: '欧美歌手',
      1003: '日本歌手',
      1004: '韩国歌手',
    }
    const text = categoryCode !== undefined ? (map[categoryCode] || '歌手') : '歌手'
    try {
      const data = await this.get<any>(MIGU_SEARCH_API, {
        params: {
          ua: 'Android_migu',
          version: '5.0.1',
          text,
          pageNo: Math.floor(offset / Math.max(limit, 1)) + 1,
          pageSize: limit,
          searchSwitch: JSON.stringify({
            song: 0, album: 0, singer: 1, tagSong: 0, mvSong: 0, songlist: 0, bestShow: 1,
          }),
        },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const list = Array.isArray(data?.singerResultData?.result) ? data.singerResultData.result : []
      return list.slice(0, limit).map((a: any) => ({
        id: String(a.id || a.singerId || ''),
        name: a.name || a.singerName || '',
        avatar: a.img || a.pic || '',
        songCount: a.musicNum || a.songCount || 0,
        albumCount: a.albumNum || 0,
        source: 'migu',
      }))
    }
    catch {
      return []
    }
  }

  /**
   * Migu 歌手热门歌曲：按歌手名搜歌曲后过滤（与 kuwo/kugou 一致的兜底思路）。
   * name 必传；id 可用作占位（migu 不依赖歌手 id 端点）。
   */
  async getArtistHotSongs(_id: string, limit = 30, name?: string): Promise<MusicSong[]> {
    const page = await this.getArtistSongs(_id, name, 0, limit)
    return page.songs
  }

  /**
   * 咪咕歌手歌曲分页：按歌手名搜索多页并过滤。
   * offset 是「已消费的命中条数」，每页从头扫描，保证页码语义一致。
   */
  async getArtistSongs(_id: string, name: string | undefined, offset: number, limit: number): Promise<ArtistSongPage> {
    if (!name) return { songs: [] }
    const needle = name.trim()
    const PAGE = 30
    const MAX_PAGES = 40
    const matched: MusicSong[] = []
    let pageNo = 1
    let skip = offset
    let total = 0
    let hasMore = true
    let fetchedPages = 0

    while (matched.length < limit && fetchedPages < MAX_PAGES) {
      const page = await this.fetchSearchPage(needle, pageNo, PAGE)
      total = page.total
      if (!page.songs.length) {
        hasMore = false
        break
      }
      fetchedPages++
      for (const song of page.songs) {
        if (matched.length >= limit) break
        const singers = (song.artist || '').split(/[,，]/).map(part => part.trim())
        if (song.artist?.includes(needle) || singers.includes(needle)) {
          if (skip > 0) {
            skip--
            continue
          }
          matched.push(song)
        }
      }
      if (total > 0 && pageNo * PAGE >= total) {
        hasMore = false
        break
      }
      pageNo++
    }

    if (fetchedPages >= MAX_PAGES && matched.length < limit)
      hasMore = false

    return { songs: matched, nextOffset: hasMore ? offset + matched.length : undefined, total }
  }

  /**
   * Migu 歌单详情：id 是 playlist id。
   * 端点 listenPlaylist.do 拉歌单歌曲列表。
   */
  async getPlaylistSongs(id: string, limit = 100): Promise<MusicSong[]> {
    try {
      const data = await this.get<any>(MIGU_PLAYLIST_DETAIL_API, {
        params: {
          ua: 'Android_migu',
          version: '5.0.1',
          playListId: id,
          pageNo: 1,
          pageSize: limit,
          type: 1,
        },
        headers: { 'User-Agent': UA_MOBILE, 'Referer': MIGU_REFERER },
      })

      const songs = Array.isArray(data?.data?.list) ? data.data.list : []
      const out: MusicSong[] = []
      for (const item of songs) {
        const song = this.convertItemToSong(item)
        if (song) out.push(song)
        if (out.length >= limit) break
      }
      return out
    }
    catch {
      return []
    }
  }
}
