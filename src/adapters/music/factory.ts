import type { IMusicAdapter, MusicPlatform } from './types'
import { KuwoAdapter } from './kuwo'

const adapters: Map<string, IMusicAdapter> = new Map()

function register(adapter: IMusicAdapter) {
  adapters.set(adapter.source, adapter)
}

register(new KuwoAdapter())

export function getMusicAdapter(source: string): IMusicAdapter | undefined {
  return adapters.get(source)
}

export function getAllMusicPlatforms(): MusicPlatform[] {
  return Array.from(adapters.values()).map(a => ({
    source: a.source,
    name: a.getDisplayName(),
  }))
}

export async function getHotSongs(source: string, limit = 30) {
  const adapter = adapters.get(source)
  if (!adapter) return []
  if ('getHotSongs' in adapter && typeof (adapter as any).getHotSongs === 'function')
    return (adapter as any).getHotSongs(limit)
  return []
}
