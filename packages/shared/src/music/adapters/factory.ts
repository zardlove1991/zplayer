import type { IMusicAdapter, MusicPlatform, ArtistSongPage, SearchResult, MusicSong } from './types'
import { BilibiliAdapter } from './bilibili'
import { KugouAdapter } from './kugou'
import { KuwoAdapter } from './kuwo'
import { MiguAdapter } from './migu'
import { NeteaseAdapter } from './netease'
import { QianqianAdapter } from './qianqian'
import { QqAdapter } from './qq'

const adapters: Map<string, IMusicAdapter> = new Map()
let initialized = false

function register(adapter: IMusicAdapter) {
  adapters.set(adapter.source, adapter)
}

// lazy 注册：避免模块加载时 top-level new adapter（ESM import 链中 factory 加载早于
// main.ts 的 setPlatformHttp 模块代码，top-level new 会调 useHttpClient → 此时 _impl
// 仍 null → 抛"PlatformHttp 未注入"。首次访问时注册，此时 setPlatformHttp 已执行）。
function registerAll() {
  if (initialized) return
  initialized = true
  register(new KuwoAdapter())
  register(new NeteaseAdapter())
  register(new KugouAdapter())
  register(new QqAdapter())
  register(new MiguAdapter())
  register(new BilibiliAdapter())
  register(new QianqianAdapter())
}

export function getMusicAdapter(source: string): IMusicAdapter | undefined {
  registerAll()
  return adapters.get(source)
}

export function getAllMusicPlatforms(): MusicPlatform[] {
  registerAll()
  return Array.from(adapters.values()).map(a => ({
    source: a.source,
    name: a.getDisplayName(),
  }))
}

export async function getHotSongs(source: string, limit = 30, bangId?: number) {
  registerAll()
  const adapter = adapters.get(source)
  if (!adapter) return []
  if ('getHotSongs' in adapter && typeof (adapter as any).getHotSongs === 'function') {
    try { return await (adapter as any).getHotSongs(limit, bangId) }
    catch { return [] }
  }
  return []
}


export async function getTopLists(source = 'netease'): Promise<import('./types').MusicPlaylist[]> {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getTopLists) return []
  try { return await ad.getTopLists() }
  catch { return [] }
}

export async function getAlbumSongs(source: string, id: string, limit = 100): Promise<MusicSong[]> {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getAlbumSongs) return []
  try { return await ad.getAlbumSongs(id, limit) }
  catch { return [] }
}

export async function getHotPlaylists(source = 'netease', limit = 12) {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getHotPlaylists) return []
  try { return await ad.getHotPlaylists(limit) }
  catch { return [] }
}

export async function getHotArtists(source = 'netease', limit = 30, categoryCode?: number, offset = 0) {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getHotArtists) return []
  try { return await ad.getHotArtists(limit, categoryCode, offset) }
  catch { return [] }
}

export async function getArtistHotSongs(id: string, source = 'netease', limit = 30, name?: string) {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getArtistHotSongs) return []
  try { return await ad.getArtistHotSongs(id, limit, name) }
  catch { return [] }
}

export async function getArtistSongs(id: string, source = 'netease', name?: string, offset = 0, limit = 50): Promise<ArtistSongPage | undefined> {
  registerAll()
  const ad = adapters.get(source)
  if (!ad?.getArtistSongs) return undefined
  try { return await ad.getArtistSongs(id, name, offset, limit) }
  catch { return { songs: [], nextOffset: undefined } }
}


/**
 * 跨源搜索分页：所有注册音乐源同时搜同一关键词的指定页码，合并结果。
 * isEnd = 所有源都返回 isEnd=true 时才为 true。
 * 不支持 searchPage 的源回退到 search() 单页（始终 isEnd=true）。
 */
export async function crossSourceSearchPage(keyword: string, page: number): Promise<SearchResult> {
  registerAll()
  const platforms = Array.from(adapters.values())
  if (!page || page < 1) page = 1

  const results = await Promise.allSettled(
    platforms.map(async (ad) => {
      if (ad.searchPage) {
        try { return await ad.searchPage(keyword, page) }
        catch { return { songs: [], isEnd: true } as SearchResult }
      }
      // 不支持分页的源：仅第一页用 search() 兜底，后续页返回空
      if (page === 1) {
        try {
          const songs = await ad.search(keyword)
          return { songs: songs.slice(0, 20), isEnd: true } as SearchResult
        }
        catch { return { songs: [], isEnd: true } as SearchResult }
      }
      return { songs: [], isEnd: true } as SearchResult
    }),
  )

  const seen = new Set<string>()
  const merged: MusicSong[] = []
  let allEnd = true

  for (const r of results) {
    if (r.status !== 'fulfilled') { allEnd = true; continue }
    if (!r.value.isEnd) allEnd = false
    for (const s of r.value.songs) {
      const key = `${s.source}:${s.id}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(s)
    }
  }

  return { songs: merged, isEnd: allEnd }
}
