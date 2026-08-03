import type { IMusicAdapter, MusicPlatform } from './types'
import { BilibiliAdapter } from './bilibili'
import { KugouAdapter } from './kugou'
import { KuwoAdapter } from './kuwo'
import { MiguAdapter } from './migu'
import { NeteaseAdapter } from './netease'
import { QianqianAdapter } from './qianqian'
import { QqAdapter } from './qq'

const adapters: Map<string, IMusicAdapter> = new Map()

function register(adapter: IMusicAdapter) {
  adapters.set(adapter.source, adapter)
}

register(new KuwoAdapter())
register(new NeteaseAdapter())
register(new KugouAdapter())
register(new QqAdapter())
register(new MiguAdapter())
register(new BilibiliAdapter())
register(new QianqianAdapter())

export function getMusicAdapter(source: string): IMusicAdapter | undefined {
  return adapters.get(source)
}

export function getAllMusicPlatforms(): MusicPlatform[] {
  return Array.from(adapters.values()).map(a => ({
    source: a.source,
    name: a.getDisplayName(),
  }))
}

export async function getHotSongs(source: string, limit = 30, bangId?: number) {
  const adapter = adapters.get(source)
  if (!adapter) return []
  if ('getHotSongs' in adapter && typeof (adapter as any).getHotSongs === 'function') {
    try { return await (adapter as any).getHotSongs(limit, bangId) }
    catch { return [] }
  }
  return []
}

export async function getHotPlaylists(source = 'netease', limit = 12) {
  const ad = adapters.get(source)
  if (!ad?.getHotPlaylists) return []
  try { return await ad.getHotPlaylists(limit) }
  catch { return [] }
}

export async function getHotArtists(source = 'netease', limit = 30, categoryCode?: number, offset = 0) {
  const ad = adapters.get(source)
  if (!ad?.getHotArtists) return []
  try { return await ad.getHotArtists(limit, categoryCode, offset) }
  catch { return [] }
}

export async function getArtistHotSongs(id: string, source = 'netease', limit = 30, name?: string) {
  const ad = adapters.get(source)
  if (!ad?.getArtistHotSongs) return []
  try { return await ad.getArtistHotSongs(id, limit, name) }
  catch { return [] }
}
