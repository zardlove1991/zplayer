// packages/shared/src/tvbox/types.ts
// TVBox 配置导入共享类型（业务层三端可用，UI 消费方当前仅 desktop）。
// 配置格式契约以真实样本实测为准（2026-09-27，qist/tvbox@0825.json / js.json），
// 详见 docs/superpowers/specs/2026-09-27-tvbox-config-import-design.md §1.1。
import type { IptvSource } from '../live/types'
import type { Site } from '../video/stores/site'

/** TVBox sites[] 原始条目（宽容解析：字段全部可选，未知字段不消费） */
export interface TvboxSiteRaw {
  /** 配置内唯一键（如 "drpy_js_豆瓣"），映射 Site.id 的命名空间成分 */
  key?: string
  name?: string
  type?: number | string
  /** 采集端点 / 爬虫脚本 / drpy 引擎地址；可能带 ";md5;<hex>" 完整性后缀 */
  api?: string
  /** 实测三种形态并存：string（脚本/规则 URL）、object、undefined */
  ext?: string | Record<string, any>
  /** 解析/嗅探 URL：TVBox 里是 sites 顶层字段（不在 ext 内），t1 映射时折叠进 ext */
  playUrl?: string
  searchable?: number
  quickSearch?: number
  filterable?: number
  jar?: string
  [k: string]: unknown
}

/** TVBox lives[] 原始条目 */
export interface TvboxLiveRaw {
  name?: string
  /** 实测 0 = m3u/txt 清单 URL；spider 型直播是其它 type 值 */
  type?: number | string
  /** 清单地址，常见相对路径如 "./list.txt" */
  url?: string
  /** epg 模板如 "http://…/?ch={name}&date={date}"；含 {name} 模板的不导入（与 x-tvg-url 语义不同） */
  epg?: string
  [k: string]: unknown
}

/** 多仓子配置条目（{"urls":[{url,name}…]} 形态） */
export interface TvboxMultiRepoEntry {
  name?: string
  url: string
}

export type ParsedTvboxConfig =
  | { kind: 'single'; sites: TvboxSiteRaw[]; lives: TvboxLiveRaw[] }
  | { kind: 'multi'; entries: TvboxMultiRepoEntry[] }

/** 一个不被导入的源（UI 明细展示，绝不静默丢弃） */
export interface TvboxSkippedEntry {
  key: string
  name: string
  reason: string
}

export interface TvboxSyncResult {
  sitesAdded: number
  sitesUpdated: number
  livesAdded: number
  livesUpdated: number
  skipped: TvboxSkippedEntry[]
  syncedAt: number
}

/** 一条配置订阅（持久化在 tvbox store，仅存本机、不进 useSync） */
export interface TvboxSubscription {
  id: string
  name: string
  url: string
  enabled: boolean
  /** 是否导入点播 sites（默认 true） */
  importSites: boolean
  /** 是否导入直播 lives（默认 true） */
  importLives: boolean
  lastSyncAt?: number
  lastResult?: TvboxSyncResult
  /** 定时自动同步开关。undefined（旧订阅/未设置）视为 false——不静默改变存量行为 */
  autoSync?: boolean
  /** 自动同步间隔（分钟）；缺省 720（12h）。调度层缺省同值 */
  autoSyncIntervalMinutes?: number
}

export type { IptvSource, Site }
