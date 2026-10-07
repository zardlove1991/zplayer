// video-cache 共享类型 —— C11 收编：两端 fs.ts / stores/video-cache.ts 里的重复定义上提。
// **字段集与两端原定义逐字段一致**（结构化兼容让端侧暂留的 fs.ts 本地定义可无缝互操作）；
// 数据兼容红线在 paths.ts（目录名派生），本文件只约束内存/JSON 形状，勿加删字段。

/** _meta.json 的 status 取值（磁盘 source of truth 的状态枚举）。 */
export type EpisodeStatus = 'downloading' | 'completed' | 'partial' | 'corrupted' | 'failed'

/** store entry 的 status 取值（= EpisodeStatus + 排队态）。 */
export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'
  | 'queued'

/** _meta.json 内容 —— 单集磁盘元信息，启动 reconcile 的校准对象。 */
export interface EpisodeMeta {
  /** schema 版本,未来字段演进时用。当前 = EPISODE_META_SCHEMA_VERSION */
  schemaVersion: number
  // === 身份字段(从 store entry 镜像)===
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  playFlag: string
  playUrl: string
  /** CMS 源站封面 URL(外网),CacheItem 渲染时优先读本地 _cover.jpg,缺失走这个 */
  pic?: string
  type: 'm3u8' | 'html'
  // === 续下字段 ===
  status: EpisodeStatus
  segmentCount?: number
  downloadedSegments?: number
  totalBytes?: number
  /** m3u8 段 URI 列表(仅 type=m3u8)。续下时跟新 m3u8 对比,不一致全删重下。 */
  segmentUris?: string[]
  // === 时间戳 ===
  startedAt: number
  completedAt?: number
  updatedAt: number
  /** 中断原因(供 UI 文案):'user'=主动取消,'network'=网络中断,'wifi'=scope B 流量保护
   *  （mobile 实际会把 'wifi' 写进 _meta.json —— 类型按真实磁盘格式收口，字节不变），
   *  null=非中断 */
  interruptReason?: 'user' | 'network' | 'wifi' | null
  error?: string
}

/** 视频缓存 store 的单集条目。 */
export interface CachedEpisode {
  key: string
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  /** playFlag 值,用于列表页直接跳播放页时 derive adjacent epKey */
  playFlag: string
  /** 该集真实播放 URL,列表页 tap 直跳播放页兜底用 */
  playUrl: string
  /** CMS 源站给的封面图 URL（外网）。下载时一并缓存到本地 _cover.jpg,
   *  CacheItem 渲染时优先用本地路径,缺失再走 proxyResourceUrl 实时拉。 */
  pic?: string
  type: 'm3u8' | 'html'
  status: CacheStatus
  totalBytes: number
  cachedBytes: number
  segmentCount?: number
  downloadedSegments?: number
  startedAt: number
  updatedAt: number
  lastAccessedAt: number
  /** 断点续下:区分中断原因(供 UI 文案)。null 表示非中断状态(下载中/已完成/不完整但没标中断)。
   *  - 'user': 用户主动取消 → toast "已暂停,下次可继续"
   *  - 'network': 网络/超时自动中断 → toast "网络中断,已暂停可续下"
   *  - 'wifi': scope B 触发——下载中 WiFi→移动网络切换，pauseAllForWifi 自动暂停 */
  interruptReason?: 'user' | 'network' | 'wifi' | null
  error?: string
  /** 速率采样(EMA 平滑后的瞬时字节/秒)。onProgress 每段完成时更新,CacheItem 用来显示
   *  当前下载速率。completed/partial/queued/failed 等非下载中状态为 undefined。 */
  recentSpeedBps?: number
  /** 上次速率采样的时间戳(ms)。配合 lastSpeedTickBytes 算瞬时速率。 */
  lastSpeedTickAt?: number
  /** 上次速率采样时的 cachedBytes 快照。dt >= 0.3s 才重新算,避免抖动。 */
  lastSpeedTickBytes?: number
}
