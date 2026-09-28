// packages/shared/src/emby/types.ts
// Emby/Jellyfin 个人媒体服务器客户端共享类型（spec：docs/superpowers/specs/2026-09-29-emby-client-design.md）。
// 契约：2026-09-29 官方文档形态（认证 body 双发兼容 Emby/Jellyfin），实施期以真实服务器实测校准。

/** 一台 Emby/Jellyfin 服务器（凭据仅存本机，不进 useSync——隐私红线） */
export interface EmbyServer {
  id: string
  /** 用户可读名（默认取 /System/Info/Public 的 ServerName） */
  name: string
  /** https://emby.example.com:8096（无尾 /；/emby 部署路径由 client 自动兼容） */
  baseUrl: string
  username: string
  /** 登录后回填；401 时清空提示重登（密码不落盘） */
  accessToken?: string
  userId?: string
  /** 稳定设备 id（X-Emby-Authorization 必需，持久化一次） */
  deviceId: string
  /** auto=登录时按响应形态探测；仅影响 auth body 差异（两端字段双发，实际可不区分） */
  serverType: 'auto' | 'emby' | 'jellyfin'
  lastSyncAt?: number
}

export interface EmbyAuthResult {
  accessToken: string
  userId: string
  username: string
  serverName?: string
}

/** /Items 查询返回条目（宽容解析：字段全部可选） */
export interface EmbyItem {
  Id: string
  Name?: string
  Type?: string
  /** Movie/Series/Episode */
  ProductionYear?: number
  Overview?: string
  OfficialRating?: string
  CommunityRating?: number
  /** 媒体库 Views 的类型（movies/tvshows/music...） */
  CollectionType?: string
  /** Series 详情的季 */
  IndexNumber?: number
  ParentIndexNumber?: number
  /** 运行时长（分钟，Emby 形态） */
  RunTimeTicks?: number
  UserData?: {
    Played?: boolean
    PlaybackPositionTicks?: number
  }
  [k: string]: unknown
}

export interface EmbyItemsPage {
  Items: EmbyItem[]
  TotalRecordCount: number
  StartIndex?: number
}

/** PlaybackInfo 的 MediaSources 条目（v1 只消费 DirectStream 形态） */
export interface EmbyMediaSource {
  Id?: string
  /** DirectStream 可用时为 null；需转码时存在 TranscodingUrl */
  Protocol?: string
  Container?: string
  SupportsDirectPlay?: boolean
  SupportsDirectStream?: boolean
  TranscodingUrl?: string
  [k: string]: unknown
}

export interface EmbyPlaybackInfo {
  PlaySessionId?: string
  MediaSources?: EmbyMediaSource[]
}

export type EmbyErrorKind = 'config' | 'auth' | 'http' | 'network' | 'parse'

export class EmbyError extends Error {
  kind: EmbyErrorKind
  statusCode?: number

  constructor(message: string, kind: EmbyErrorKind, opts?: { statusCode?: number }) {
    super(message)
    this.name = 'EmbyError'
    this.kind = kind
    this.statusCode = opts?.statusCode
  }
}
