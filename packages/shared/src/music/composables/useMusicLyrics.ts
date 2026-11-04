import { getMusicAdapter } from '../adapters/factory'
import type { MusicSong } from '../adapters/types'
import type { LyricData } from '../adapters/types'
import { buildSearchKeyword, matchSong, normalizeTitle, primaryArtistOf } from '../match'

export interface LyricLine {
  time: number
  text: string
}

export function parseLyrics(raw: string): LyricLine[] {
  if (!raw) return []
  const lines: LyricLine[] = []
  for (const line of raw.split('\n')) {
    const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/)
    if (match) {
      const time = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / (match[3].length === 3 ? 1000 : 100)
      lines.push({ time, text: match[4].trim() })
    }
  }
  return lines
}

export function findActiveLyricIndex(lines: LyricLine[], currentTime: number): number {
  let idx = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= currentTime) idx = i
    else break
  }
  return idx
}

/**
 * 歌词兜底源优先级（按顺序逐源尝试；B 站无歌词接口，不参与）。
 */
export const LYRIC_FALLBACK_PRIORITY = ['netease', 'qq', 'kuwo', 'kugou', 'migu', 'qianqian']

/** 歌词结果缓存：避免同一首歌反复触发跨源搜索（TTL 10 分钟，容量上限 200）。 */
interface LyricCacheEntry {
  lrc: LyricData
  ts: number
}

const lyricCache = new Map<string, LyricCacheEntry>()
const LYRIC_CACHE_TTL = 10 * 60 * 1000
const LYRIC_CACHE_MAX = 200

function lyricCacheGet(key: string): LyricData | undefined {
  const entry = lyricCache.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.ts > LYRIC_CACHE_TTL) {
    lyricCache.delete(key)
    return undefined
  }
  return entry.lrc
}

function lyricCacheSet(key: string, lrc: LyricData): void {
  if (lyricCache.size >= LYRIC_CACHE_MAX)
    lyricCache.delete(lyricCache.keys().next().value as string)
  lyricCache.set(key, { lrc, ts: Date.now() })
}

/** 清空歌词缓存（测试 / 手动重试时使用）。 */
export function clearLyricCache(): void {
  lyricCache.clear()
  lyricInFlight.clear()
}

// 进行中的歌词请求（按 source:id 去重，避免并发重复搜索）
const lyricInFlight = new Map<string, Promise<LyricData>>()

/**
 * 多源歌词获取（带跨源兜底）——对外入口。
 *
 * 同一首歌的并发调用共享同一个进行中的请求（in-flight 去重），
 * 避免「播放中自动获取」与「全屏打开自动获取」同时触发重复搜索。
 */
export function fetchLyricsWithFallback(song: MusicSong | null | undefined, force = false): Promise<LyricData> {
  if (!song) return Promise.resolve({ rawLrc: '' })
  const key = `${song.source}:${song.id}`
  const pending = lyricInFlight.get(key)
  if (pending) return pending
  const p = doFetchLyrics(song, force).finally(() => {
    lyricInFlight.delete(key)
  })
  lyricInFlight.set(key, p)
  return p
}

/**
 * 多源歌词获取（带跨源兜底）。
 *
 * 流程：
 * 1. 优先取实际播放源（song.source + song.id）的歌词——大多数情况足够；
 * 2. 取不到（源接口失效 / B 站无歌词 / 版权缺失）时，按 LYRIC_FALLBACK_PRIORITY
 *    并发搜索其他源的「标题 + 主歌手」同名歌，命中后取该源歌词；
 * 3. 返回第一个非空 LRC 文本；全部失败返回 ''（播放器显示「暂无歌词」）。
 *
 * 结果带 10 分钟 TTL 缓存：同一首歌重复播放不会重复打搜索接口。
 * force=true 时跳过缓存直接重新拉取（「点击重新获取」手动重试用）。
 */
async function doFetchLyrics(song: MusicSong, force: boolean): Promise<LyricData> {

  // 1. 原源直取（含缓存）
  const primaryKey = `src:${song.source}:${song.id}`
  // 原源正结果缓存命中直接返回；负缓存（''）标记跳过原源请求但不 return——
  // 否则「原源空 + 兜底命中」时第二次调用会被负缓存挡住，兜底歌词丢失（显示「暂无歌词」）
  let primarySkipped = false
  if (!force) {
    const cachedPrimary = lyricCacheGet(primaryKey)
    if (cachedPrimary !== undefined) {
      // yrc-only（weapi 歌词挂了但 YRC 在）也算正结果，不重取不兜底
      if (cachedPrimary.rawLrc || cachedPrimary.yrc) return cachedPrimary
      primarySkipped = true
    }
  }

  let lrc: LyricData = { rawLrc: '' }
  if (!primarySkipped) {
    try {
      lrc = await getMusicAdapter(song.source)?.getLyrics(song.id) || { rawLrc: '' }
    }
    catch {
      lrc = { rawLrc: '' }
    }
    lyricCacheSet(primaryKey, lrc)
    if (lrc.rawLrc.trim() || lrc.yrc) return lrc
  }

  // 合集项/无标题不适合跨源搜索（标题太宽泛，命中无意义）
  if (song.isCollection || !song.title) return { rawLrc: '' }

  // 2. 跨源兜底（含缓存）
  const primaryArtist = primaryArtistOf(song)
  const fallbackKey = `kw:${normalizeTitle(song.title)}|${primaryArtist.toLowerCase()}`
  if (!force) {
    const cachedFallback = lyricCacheGet(fallbackKey)
    if (cachedFallback !== undefined) return cachedFallback
  }

  const keyword = buildSearchKeyword(song)
  if (!keyword) return { rawLrc: '' }

  // 按优先级取候选源（排除原源），并发搜索；Promise.all 保持输入顺序，
  // 故下方遍历仍是优先级顺序——即便低优先级源先返回也不会被抢先选中
  const adapters = LYRIC_FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

  const searched = await Promise.all(
    adapters.map(async (ad) => {
      try {
        return { adapter: ad, songs: await ad.search(keyword) }
      }
      catch {
        return null
      }
    }),
  )

  // 按优先级顺序逐源取歌词，第一个非空即返回
  for (const r of searched) {
    if (!r || !r.songs.length) continue
    const match = matchSong(r.songs, song, true)
    if (!match) continue
    try {
      const text = await r.adapter.getLyrics(match.id)
      if (text.rawLrc.trim() || text.yrc) {
        lyricCacheSet(fallbackKey, text)
        return text
      }
    }
    catch {}
  }

  // 全失败：缓存空结果，10 分钟内不重复搜索（force 时下次重试可绕过）
  lyricCacheSet(fallbackKey, { rawLrc: '' })
  return { rawLrc: '' }
}
