// packages/shared/src/drive/types.ts
// 网盘文件源领域类型。与视频域（站点 → 影片 → 线路 → 集）刻意分离：
// 网盘是「账号 → 盘 → 目录 → 文件」，没有集与线路概念。见 docs/adr/0007。
//
// 凭据持久化不在这里：本层只消费调用方传入的 credential 字符串。
// 桌面端由主进程 safeStorage 保管，CLI 由命令行参数/环境变量传入。

export type DriveProviderId = 'quark'

export interface DriveAccount {
  /** zplayer 侧本地账号 id，不依赖远端 uid */
  id: string
  provider: DriveProviderId
  /** 展示名 */
  name: string
  /** 提供方凭据（夸克 = 完整 Cookie 字符串） */
  credential: string
}

export interface DriveEntry {
  provider: DriveProviderId
  accountId: string
  /** 提供方内部盘标识；单盘 provider 固定等于 provider id */
  driveId: string
  fileId: string
  parentFileId: string
  name: string
  type: 'folder' | 'file'
  size: number
  updatedAt?: string
  createdAt?: string
}

export interface DriveListOptions {
  page?: number
  pageSize?: number
}

export interface DriveListResult {
  entries: DriveEntry[]
  total?: number
  hasMore?: boolean
}

export interface DriveSearchOptions {
  pageSize?: number
}

export interface DriveStream {
  url: string
  /** 播放该 URL 必须原样携带的请求头（Cookie / UA / Referer / x-urlp 等） */
  headers: Record<string, string>
  /** 过期时间（毫秒时间戳）；未知时省略 */
  expiresAt?: number
  /** 需要携带凭据的主机后缀白名单（如 ['quark.cn']）；缺省时代理只信任直链精确 host */
  cookieHosts?: string[]
}

export interface DriveProvider {
  readonly id: DriveProviderId
  readonly label: string
  list(account: DriveAccount, parentFileId: string, opts?: DriveListOptions): Promise<DriveListResult>
  get(account: DriveAccount, fileId: string): Promise<DriveEntry>
  search(account: DriveAccount, keyword: string, opts?: DriveSearchOptions): Promise<DriveEntry[]>
  /** 取可播放直链；返回的 headers 必须随请求一起发送 */
  resolveStream(account: DriveAccount, fileId: string): Promise<DriveStream>
}

export type DriveErrorKind = 'auth' | 'http' | 'api' | 'parse' | 'unsupported'

export class DriveError extends Error {
  kind: DriveErrorKind
  statusCode?: number
  providerCode?: string | number

  constructor(message: string, kind: DriveErrorKind, opts?: { statusCode?: number, providerCode?: string | number }) {
    super(message)
    this.name = 'DriveError'
    this.kind = kind
    this.statusCode = opts?.statusCode
    this.providerCode = opts?.providerCode
  }
}