// packages/shared/src/music/adapters/cli-adapters.ts
// 音乐适配器的纯工厂 + 跨源搜索内核（第 6 步）：零 store / 零 barrel / 零副作用，
// 可进 cli-kit 给 CLI 纯 Node 调用。App 的 factory.ts 转发到这里，行为不变。
//
// 刻意不叫 builtin-*：esbuild gate-3 的路径正则会拦 `(^|/)builtin(/|@|.|$)`，
// 但 builtin-adapters 中的 `-` 不在命中集——仍用 cli-adapters 彻底避开歧义。

import type { IMusicAdapter, MusicSong, SearchResult } from './types'
import { BilibiliAdapter } from './bilibili'
import { KugouAdapter } from './kugou'
import { KuwoAdapter } from './kuwo'
import { MiguAdapter } from './migu'
import { NeteaseAdapter } from './netease'
import { QianqianAdapter } from './qianqian'
import { QqAdapter } from './qq'

/** 按 key 建内置适配器；PlatformHttp 未注入等异常返回 null，下次调用可重试。 */
export function createMusicAdapterByKey(key: string): IMusicAdapter | null {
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
  }
  catch {
    return null
  }
}

/** 建一组内置适配器（默认全部），建不出来的 key 静默丢弃。 */
export function createBuiltinMusicAdapters(keys: readonly string[] = [
  'netease', 'kuwo', 'kugou', 'qq', 'migu', 'bilibili', 'qianqian',
]): IMusicAdapter[] {
  const out: IMusicAdapter[] = []
  for (const key of keys) {
    const adapter = createMusicAdapterByKey(key)
    if (adapter) out.push(adapter)
  }
  return out
}

/**
 * 跨源搜索内核（显式入参版本）：并发所有适配器，逐源失败不连坐，按 source:id 去重。
 * isEnd = 所有源都结束才为 true。不支持 searchPage 的源只在第一页用 search() 兜底。
 */
export async function runMusicSearch(
  keyword: string,
  adapters: readonly IMusicAdapter[],
  page = 1,
  timeoutMs?: number,
  onPlatformDone?: (outcome: { source: string, ok: boolean, count: number }) => void,
): Promise<SearchResult> {
  if (!keyword?.trim() || page < 1) return { songs: [], isEnd: true }
  const withTimeout = async <T>(promise: Promise<T>): Promise<T> => {
    if (!timeoutMs) return promise
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('平台搜索超时')), timeoutMs) }),
      ])
    }
    finally { if (timer) clearTimeout(timer) }
  }
  const results = await Promise.allSettled(adapters.map(async (ad) => {
    let result: SearchResult = { songs: [], isEnd: true }
    let failed = false
    if (ad.searchPage) {
      try { result = await withTimeout(ad.searchPage(keyword, page)) }
      catch { failed = true }
    }
    else if (page === 1) {
      try { result = { songs: (await withTimeout(ad.search(keyword))).slice(0, 20), isEnd: true } }
      catch { failed = true }
    }
    onPlatformDone?.({ source: ad.source, ok: !failed, count: result.songs.length })
    return result
  }))
  const seen = new Set<string>()
  const songs: MusicSong[] = []
  let isEnd = true
  for (const r of results) {
    if (r.status !== 'fulfilled') continue
    if (!r.value.isEnd) isEnd = false
    for (const song of r.value.songs) {
      const key = `${song.source}:${song.id}`
      if (seen.has(key)) continue
      seen.add(key)
      songs.push(song)
    }
  }
  return { songs, isEnd }
}
