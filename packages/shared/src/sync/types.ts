// SyncSnapshot —— 跨端数据快照格式。上传/下载的都是这个结构。

export interface SyncSnapshot {
  version: 2
  /** 上传方的设备标识（仅用于诊断冲突，不影响合并逻辑）。 */
  deviceId: string
  /** 快照生成时间（ms）。标量 store 用此做 LWW。 */
  exportedAt: number
  stores: SyncStores
  /** 删除墓碑：storeKey → itemKey → deletedAt。v2 新增，v1 快照没有。 */
  deleted?: Record<string, Record<string, number>>
  /** 标量字段各自的更新时间：storeKey → field → ts。v2 新增。 */
  scalarTs?: Record<string, Record<string, number>>
}

/**
 * 每个 store 的序列化数据。所有字段可选 —— 旧版快照可能缺某些 store。
 * 类型保持宽松（Record<string, any>），合并逻辑在 useSync 里显式处理类型。
 */
export interface SyncStores {
  site?: { sites: any[]; currentSiteId?: string }
  favorite?: { favorites: any[] }
  history?: { history: any[] }
  player?: Record<string, any>
  setting?: Record<string, any>
  'novel-bookshelf'?: { books: any[] }
  'novel-history'?: { history: any[] }
  'novel-source'?: { customRules: any[] }
  'novel-bookmark'?: { bookmarks: any[] }
  'novel-setting'?: Record<string, any>
  'music-favorite'?: { favorites: any[] }
  'music-history'?: { history: any[] }
  'music-search-history'?: { history: string[] }
  'music-playlist'?: { playlists: any[] }
  'comic-bookshelf'?: { books: any[] }
  'comic-history'?: { history: any[] }
  'comic-setting'?: Record<string, any>
  'intro-skip'?: { items: any[] }
  /** 频道收藏（批次 F）：最近观看刻意不在快照里（设备本地） */
  'live-favorite'?: { favorites: any[] }
  [key: string]: any
}

/** 合并结果统计。 */
export interface MergeStats {
  added: number
  updated: number
  unchanged: number
}

export interface SyncResult {
  pulled: MergeStats
  pushed: boolean
  message: string
}
