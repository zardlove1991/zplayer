import type { IMusicAdapter, MusicPlatform, ArtistSongPage } from './types'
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
