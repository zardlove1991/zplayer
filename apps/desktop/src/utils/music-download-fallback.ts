import type { MusicSong, MusicQuality } from '@zplayer/shared/music'
import { getMusicAdapter, buildSearchKeyword, matchSong } from '@zplayer/shared/music'

const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']

/**
 * 跨源换源取播放地址（下载场景专用，与 useMusicPlayer 的 tryCrossSource 同逻辑）。
 * 竞速模式：所有源同时搜索，率先匹配成功 + 拿到播放地址即返回。
 */
export async function tryCrossSourceForDownload(
  song: MusicSong,
  quality: MusicQuality,
): Promise<{ song: MusicSong, url: string } | null> {
  if (song.isCollection) return null
  if (!song.title) return null
  const keyword = buildSearchKeyword(song)

  const adapters = FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

  if (!adapters.length) return null

  return new Promise((resolve) => {
    let remaining = adapters.length
    let resolved = false
    const done = () => { if (!resolved && --remaining === 0) resolve(null) }

    for (const ad of adapters) {
      ad.search(keyword)
        .then(async (songs) => {
          if (resolved) return
          if (!songs.length) { done(); return }
          const match = matchSong(songs, song, ad.source !== 'bilibili')
          if (!match) { done(); return }
          try {
            const url = await ad.getStreamUrl(match.id, quality)
            if (url && !resolved) {
              resolved = true
              resolve({ song: { ...match }, url })
            }
          } catch { /* next */ }
          done()
        })
        .catch(done)
    }
  })
}
