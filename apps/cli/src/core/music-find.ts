// apps/cli/src/core/music-find.ts
// 找歌（第 6 步 CLI 兜底）：没有桌面端时用 CLI 自配的内置音乐平台搜索。
// 引擎与适配器工厂全部 import @zplayer/shared/cli-kit 的纯模块，不复制 shared 逻辑。

import {
  createBuiltinMusicAdapters,
  runMusicSearch,
  type IMusicAdapter,
} from '@zplayer/shared/cli-kit'

export interface MusicSearchOpts {
  limit?: number
  /** 只搜指定平台 key（默认全部内置平台） */
  platforms?: string[]
  /** 单平台超时（毫秒） */
  timeoutMs?: number
  /** 测试注入的适配器清单；生产恒用内置平台，不由模型控制 */
  adapters?: IMusicAdapter[]
}

export interface FoundSong {
  title: string
  artist: string
  album: string
  source: string
  platformName: string
  duration: number
  vip: boolean
}

export interface MusicSearchResult {
  songs: FoundSong[]
  /** failed 只说明平台没返回结果（超时/失败/无结果），不等于平台挂了 */
  coverage: { platforms: number, answered: number, failed: number }
  timedOut: boolean
}

/** 显式平台清单 + 超时 + 出参收口：只回元数据，不回 url / 歌词 / 直链。 */
export async function searchMusic(keyword: string, opts: MusicSearchOpts = {}): Promise<MusicSearchResult> {
  const adapters: IMusicAdapter[] = opts.adapters ?? createBuiltinMusicAdapters(opts.platforms)
  const nameOf = new Map(adapters.map(a => [a.source, a.getDisplayName()]))
  const outcomes: Array<{ source: string, ok: boolean, count: number }> = []
  const result = await runMusicSearch(keyword, adapters, 1, opts.timeoutMs, (outcome) => outcomes.push(outcome))
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50)
  const songs = result.songs.slice(0, limit).map(s => ({
    title: s.title,
    artist: s.artist,
    album: s.album,
    source: s.source,
    platformName: nameOf.get(s.source) ?? s.source,
    duration: s.duration,
    vip: !!s.vip,
  }))
  const answered = outcomes.filter(o => o.ok).length
  const failed = outcomes.length - answered
  return { songs, coverage: { platforms: adapters.length, answered, failed }, timedOut: false }
}
