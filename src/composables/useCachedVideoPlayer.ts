import { useVideoCacheStore } from '@/stores/video-cache'
import { m3u8LocalManifestPath, htmlLocalIndexPath } from '@/utils/cache-video'

export type PlaybackSource = {
  type: 'hls' | 'webview' | 'online'
  url: string
  source: 'cache' | 'online'
  entryKey?: string
}

// #ifdef APP-PLUS
declare const plus: any
// #endif

/**
 * 播放源决策 —— 给 player/index.vue 在加载剧集时调用。
 *
 * 命中缓存 → 返回本地 file:// URL（带 type 区分 hls / webview）
 * 未命中 → 返回原始在线 URL
 *
 * 注意:返回的 url 是"立即可用"的播放地址,player 直接用它替换 :src。
 */
export function useCachedVideoPlayer() {
  const store = useVideoCacheStore()

  function resolve(siteId: string, videoId: string, epKey: string, onlineUrl: string): PlaybackSource {
    // #ifdef APP-PLUS
    const entry = store.lookup(siteId, videoId, epKey)
    if (entry && entry.status === 'completed') {
      store.touchAccess(siteId, videoId, epKey)
      if (entry.type === 'm3u8') {
        const localPath = m3u8LocalManifestPath(siteId, videoId, epKey)
        return {
          type: 'hls',
          url: plus.io.convertLocalFileSystemURL(localPath),
          source: 'cache',
          entryKey: entry.key,
        }
      }
      else {
        const localPath = htmlLocalIndexPath(siteId, videoId, epKey)
        return {
          type: 'webview',
          url: plus.io.convertLocalFileSystemURL(localPath),
          source: 'cache',
          entryKey: entry.key,
        }
      }
    }
    // #endif
    return { type: 'hls', url: onlineUrl, source: 'online' }
  }

  return { resolve }
}