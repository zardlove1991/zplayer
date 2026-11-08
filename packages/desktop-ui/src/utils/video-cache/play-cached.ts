import type { Router } from 'vue-router'
import type { ShowAgg } from '@zplayer/shared/video-cache'
import { useVideoCacheStore } from '@zplayer/shared/video-cache'
import { useSiteStore } from '@zplayer/shared/video'

/**
 * 从缓存列表直接跳播放页。用缓存 entry 的 playUrl 构建 playUrls，
 * 数组下标 = epIndex，保证 Player 的 cache lookup（deriveEpisodeKey）能命中。
 *
 * CacheShowCard 与全局缓存页「全部」tab 的统一行（单一事实源）。
 */
export function playCachedShowViaRoute(show: ShowAgg, router: Router): void {
  const cacheStore = useVideoCacheStore()
  const siteStore = useSiteStore()
  const eps = cacheStore.lookupShow(show.siteId, show.videoId)
  if (!eps.length) return
  const playFlag = eps[0].playFlag
  const maxIndex = Math.max(...eps.map(e => e.epIndex))
  const arr: string[] = new Array(maxIndex + 1).fill('')
  for (const e of eps) {
    arr[e.epIndex] = `${e.epName}$${e.playUrl}`
  }
  const firstCompleted = eps.find(e => e.status === 'completed')
  const startIndex = firstCompleted?.epIndex ?? eps[0].epIndex
  if (siteStore.currentSiteId !== show.siteId) {
    siteStore.setCurrentSite(show.siteId)
  }
  router.push({
    path: '/player',
    query: {
      id: show.videoId,
      name: encodeURIComponent(show.videoName),
      pic: encodeURIComponent(show.pic || ''),
      flag: encodeURIComponent(playFlag),
      index: String(startIndex),
      urls: encodeURIComponent(JSON.stringify(arr)),
    },
  })
}
