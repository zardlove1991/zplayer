import type { IMusicAdapter, MusicPlatform, ArtistSongPage, SearchResult, MusicSong } from './types'
import { BUILTIN_MUSIC_SOURCES } from './types'
import { BilibiliAdapter } from './bilibili'
import { KugouAdapter } from './kugou'
import { KuwoAdapter } from './kuwo'
import { MiguAdapter } from './migu'
import { NeteaseAdapter } from './netease'
import { QianqianAdapter } from './qianqian'
import { QqAdapter } from './qq'
import { useMusicPluginStore } from '../pluginEngine/pluginStore'

const adapters: Map<string, IMusicAdapter> = new Map()
let initialized = false
let builtinRegistered = false // 新增：追踪内置 adapter 是否已注册
// O(1) 查找用 Set，避免 resetFactory() 热路径上的 O(n*m) 线性扫描
const builtinSourceSet = new Set<string>(__INCLUDE_DEFAULT_SOURCES__ ? BUILTIN_MUSIC_SOURCES : [])

function register(adapter: IMusicAdapter) {
  adapters.set(adapter.source, adapter)
}

// lazy 注册：避免模块加载时 top-level new adapter（ESM import 链中 factory 加载早于
// main.ts 的 setPlatformHttp 模块代码，top-level new 会调 useHttpClient → 此时 _impl
// 仍 null → 抛"PlatformHttp 未注入"。首次访问时注册，此时 setPlatformHttp 已执行）。
function registerAll() {
  if (initialized) return
  initialized = true
  registerBuiltInAndPlugins()
}

function registerBuiltInAndPlugins() {
  // 内置 adapter：只注册一次（builtinRegistered 防止重复 new）
  if (!builtinRegistered) {
    builtinRegistered = true
    // 空壳模式（默认）：不注册任何内置音乐源，音乐源全部由聚合插件/用户插件导入
    if (__INCLUDE_DEFAULT_SOURCES__) {
      register(new KuwoAdapter())
      register(new NeteaseAdapter())
      register(new KugouAdapter())
      register(new QqAdapter())
      register(new MiguAdapter())
      register(new BilibiliAdapter())
      register(new QianqianAdapter())
    }
  }

  // 插件-based adapter（从 pluginStore 读取已安装并启用的插件）
  // 内置 adapter 优先，同名 source 的插件不覆盖（用户可禁用内置后手动启用插件）
  try {
    const pluginStore = useMusicPluginStore()
    const pluginAdapters = pluginStore.getAllAdapters()
    for (const adapter of pluginAdapters) {
      if (!adapters.has(adapter.source)) {
        register(adapter)
      }
    }
  } catch {
    // pluginStore 未初始化时跳过（Pinia 未安装等）
  }
}

/**
 * 重置 factory 并重新注册所有 adapter。
 * 当插件安装/卸载/启用/禁用时调用，确保新插件立即可用。
 *
 * 优化：内置 adapter 只在首次注册时创建实例，后续重注册跳过。
 */
export function resetFactory() {
  // 只清空插件 adapter，保留内置 adapter
  for (const [source, adapter] of adapters.entries()) {
    if (!builtinSourceSet.has(source)) {
      adapters.delete(source)
    }
  }
  // 重置 initialized 标志，触发重新注册插件
  initialized = false
  registerAll()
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
