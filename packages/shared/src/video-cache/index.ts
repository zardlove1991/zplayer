// @zplayer/shared/video-cache —— 视频缓存共享层（C11 收编）。
// commit 1：纯函数（paths/url/m3u8/html/ad-filter/reconcile）+ 类型 + store + 平台注入点。
// commit 2：机制层（fs-core/persist/queue/enqueue/cover/network/probe）。
// commit 3：编排层 useVideoCache + ui/isSupported/legacyCacheDirs 缝。
import * as types from './types'
import * as platform from './platform'
import * as paths from './paths'
import * as url from './url'
import * as m3u8 from './m3u8'
import * as html from './html'
import * as adFilter from './ad-filter'
import * as reconcile from './reconcile'
import * as fsCore from './fs-core'
import * as network from './network'
import * as probe from './probe'
import * as store from './stores/video-cache'

export type {
  CacheStatus,
  CachedEpisode,
  EpisodeMeta,
  EpisodeStatus,
} from './types'
export {
  getVideoCachePlatform,
  resetVideoCachePlatformForTests,
  setVideoCachePlatform,
  type VideoCacheFsIo,
  type VideoCacheHttpIo,
  type VideoCacheNetworkIo,
  type VideoCachePlatform,
} from './platform'
export * from './paths'
export * from './url'
export * from './m3u8'
export * from './html'
export * from './ad-filter'
export * from './reconcile'
export * from './fs-core'
export * from './persist'
export * from './queue'
export * from './enqueue'
export * from './cover'
export * from './network'
export * from './probe'
export { useVideoCacheStore } from './stores/video-cache'
export { useVideoCache, CANCELLED_REASON } from './use-video-cache'
export type { BatchController, ShowAgg } from './use-video-cache'

// namespace 聚合（命名冲突排查用；常规消费直接用具名导出）
export { types, platform, paths, url, m3u8, html, adFilter, reconcile, fsCore, network, probe, store }
