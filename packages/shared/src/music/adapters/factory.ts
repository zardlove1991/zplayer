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
import { syncBuiltinAdapters as syncBuiltinAdaptersShared } from '../../core/adapter-registry'

const adapters: Map<string, IMusicAdapter> = new Map()
let initialized = false
/** 当前已注册的内置硬编码适配器 key（按 enabledBuiltinKeys 同步）。 */
const _builtinKeys = new Set<string>()

function register(adapter: IMusicAdapter) {
  adapters.set(adapter.source, adapter)
}

/** 按 key 创建内置适配器实例（PlatformHttp 未注入等异常时返回 null，下次访问重试）。 */
function createBuiltinAdapter(key: string): IMusicAdapter | null {
  try {
    switch (key) {
      case 'netease': return new NeteaseAdapter()
      case 'kuwo': return new KuwoAdapter()
      case 'kugou': return new KugouAdapter()
      case 'qq': return new QqAdapter()
      case 'migu': return new MiguAdapter()
      case 'bilibili': return new BilibiliAdapter()
      case 'qianqian': return new QianqianAdapter()
      default: return null
    }
  } catch {
    return null
  }
}

/**
 * 按启用状态同步注册/注销内置硬编码音乐适配器：
 * 按 pluginStore.enabledBuiltinKeys（私有聚合插件 musicBuiltins 写入）注册
 * 每次注册表访问时调用，启用/停用即时生效。
 */
function syncBuiltinAdapters(): void {
  let enabledKeys: string[] = []
  try {
    enabledKeys = useMusicPluginStore().enabledBuiltinKeys
  }
  catch {
    // Pinia not ready (pure Node test env) - skip
    enabledKeys = []
  }
  // diff 启停骨架收编自 core/adapter-registry（与 comic factory 同构，防再次漂移）
  syncBuiltinAdaptersShared({
    adapters,
    builtinKeys: _builtinKeys,
    enabledKeys,
    createBuiltinAdapter,
  })
}

/** 插件-based adapter（从 pluginStore 读取已安装并启用的插件）。 */
function syncPluginAdapters(): void {
  try {
    const pluginStore = useMusicPluginStore()
    const pluginAdapters = pluginStore.getAllAdapters()
    for (const adapter of pluginAdapters) {
      if (!adapters.has(adapter.source)) {
        register(adapter)
      }
    }
  }
  catch {
    // pluginStore 未初始化时跳过（Pinia 未安装等）
  }
}

// lazy 注册：避免模块加载时 top-level new adapter（ESM import 链中 factory 加载早于
// main.ts 的 setPlatformHttp 模块代码，top-level new 会调 useHttpClient → 此时 _impl
// 仍 null → 抛"PlatformHttp 未注入"。首次访问时注册，此时 setPlatformHttp 已执行）。
function registerAll() {
  if (initialized) return
  initialized = true
  syncBuiltinAdapters()
  syncPluginAdapters()
}

/** 每次注册表访问时同步：lazy 首注册 + 内置源启用/停用即时生效。 */
function ensureSources() {
  registerAll()
  syncBuiltinAdapters()
}

/**
 * 重置 factory 并重新注册所有 adapter。
 * 当插件安装/卸载/启用/禁用 / 内置源启用时调用，确保新源立即可用。
 */
export function resetFactory() {
  // 清空全部 adapter（内置按当前启用集重建，插件重建）
  for (const key of [...adapters.keys()]) adapters.delete(key)
  _builtinKeys.clear()
  initialized = false
  registerAll()
}

export function getMusicAdapter(source: string): IMusicAdapter | undefined {
  ensureSources()
  return adapters.get(source)
}

export function getAllMusicPlatforms(): MusicPlatform[] {
  ensureSources()
  return Array.from(adapters.values()).map(a => ({
    source: a.source,
    name: a.getDisplayName(),
  }))
}

export type MusicBrowseCapability
  = 'getHotPlaylists'
  | 'getHotSongs'
  | 'getHotArtists'
  | 'getTopLists'
  | 'getPlaylistSongs'
  | 'getArtistHotSongs'
  | 'getMvList'
  | 'getArtistMvs'
  | 'searchMvs'

/** 音乐浏览页选源：优先 netease；未启用时回退到第一个具备目标能力的源。 */
export function resolveMusicSource(capability: MusicBrowseCapability): string {
  ensureSources()
  const sources = Array.from(adapters.keys())
  if (sources.includes('netease')) return 'netease'
  return sources.find(source => typeof (adapters.get(source) as any)?.[capability] === 'function')
    || 'netease'
}

export async function getHotSongs(source: string, limit = 30, bangId?: number) {
  ensureSources()
  const adapter = adapters.get(source)
  if (!adapter) return []
  if ('getHotSongs' in adapter && typeof (adapter as any).getHotSongs === 'function') {
    try { return await (adapter as any).getHotSongs(limit, bangId) }
    catch { return [] }
  }
  return []
}


export async function getTopLists(source = 'netease'): Promise<import('./types').MusicPlaylist[]> {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getTopLists) return []
  try { return await ad.getTopLists() }
  catch { return [] }
}

export async function getAlbumSongs(source: string, id: string, limit = 100): Promise<MusicSong[]> {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getAlbumSongs) return []
  try { return await ad.getAlbumSongs(id, limit) }
  catch { return [] }
}

export async function getMvList(source = 'netease', offset = 0, limit = 30): Promise<import('./types').MusicMvPage> {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getMvList) return { mvs: [], hasMore: false }
  try { return await ad.getMvList(offset, limit) }
  catch { return { mvs: [], hasMore: false } }
}

export async function getArtistMvs(source = 'netease', artistId: string, offset = 0, limit = 30): Promise<import('./types').MusicMvPage> {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getArtistMvs) return { mvs: [], hasMore: false }
  try { return await ad.getArtistMvs(artistId, offset, limit) }
  catch { return { mvs: [], hasMore: false } }
}

export async function searchMvs(source = 'netease', keyword: string, offset = 0, limit = 30): Promise<import('./types').MusicMvPage> {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.searchMvs) return { mvs: [], hasMore: false }
  try { return await ad.searchMvs(keyword, offset, limit) }
  catch { return { mvs: [], hasMore: false } }
}

export async function getHotPlaylists(source = 'netease', limit = 12) {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getHotPlaylists) return []
  try { return await ad.getHotPlaylists(limit) }
  catch { return [] }
}

/** 按名字搜歌手头像：未指定源时优先 netease，未启用则回退到第一个实现该能力的源。 */
export async function searchArtists(keyword: string, source?: string): Promise<import('./types').MusicArtist[]> {
  ensureSources()
  const ad = source
    ? adapters.get(source)
    : (adapters.get('netease') ?? Array.from(adapters.values()).find(a => typeof a.searchArtists === 'function'))
  if (!ad?.searchArtists) return []
  try { return await ad.searchArtists(keyword) }
  catch { return [] }
}

export async function getHotArtists(source = 'netease', limit = 30, categoryCode?: number, offset = 0) {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getHotArtists) return []
  try { return await ad.getHotArtists(limit, categoryCode, offset) }
  catch { return [] }
}

export async function getArtistHotSongs(id: string, source = 'netease', limit = 30, name?: string) {
  ensureSources()
  const ad = adapters.get(source)
  if (!ad?.getArtistHotSongs) return []
  try { return await ad.getArtistHotSongs(id, limit, name) }
  catch { return [] }
}

export async function getArtistSongs(id: string, source = 'netease', name?: string, offset = 0, limit = 50): Promise<ArtistSongPage | undefined> {
  ensureSources()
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
  ensureSources()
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
