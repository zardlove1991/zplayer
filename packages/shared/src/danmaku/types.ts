/**
 * 弹幕系统类型定义 —— 跨端共享(desktop/tv/mobile 都可用)
 *
 * 设计原则:
 * - 不依赖任何 UI 框架 / 视频播放器(避免 DPlayer 污染 shared 层)
 * - 提供统一接口 DanmakuClient,本地(localStorage)和远程(弹弹play 协议)实现都遵循
 * - 端内通过适配器(DPlayer backend / yb-video overlay / ...)接入播放器
 */

/** 弹幕条目(DPlayer 协议兼容) */
export interface DanmakuItem {
  /** 出现时间(秒,浮点) */
  time: number
  /** 类型: 0=滚动 1=顶部 2=底部 */
  type?: number
  /** 颜色(0xRRGGBB,默认 0xffffff) */
  color?: number
  /** 发送者 */
  author?: string
  /** 弹幕文本 */
  text: string
}

/** 视频 match 请求(弹弹play 协议 v2) */
export interface MatchRequest {
  /** 文件名(用于纯名称匹配,不需要 hash) */
  fileName: string
  /** 文件 hash(可选,SHA-1 of file content; 在线流无法算) */
  fileHash?: string
  /** 文件大小(字节) */
  fileSize?: number
  /** 视频时长(秒) */
  videoDuration?: number
  /** 匹配模式:hashAndName(默认)/onlyName/hashOnly */
  matchMode?: 'hashAndName' | 'onlyName' | 'hashOnly'
}

/** Match 响应(弹弹play 协议 v2) */
export interface MatchResponse {
  /** 是否匹配成功 */
  isMatched: boolean
  /** 匹配到的番剧/影视 ID(用于后续拉弹幕) */
  matchId?: number
  /** 番剧标题 */
  animeTitle?: string
  /** 集数(如果是剧集类内容) */
  episodeId?: number
  /** 集数标题 */
  episodeTitle?: string
  /** 弹幕总条数 */
  commentCount?: number
  /** 错误信息(未匹配上时返回) */
  errorMessage?: string
}

/** 弹幕 client 统一接口(本地 + 远程实现都遵循) */
export interface DanmakuClient {
  /**
   * 用文件名匹配(纯名称,不需要 fileHash,适合在线流)
   * @returns matchId(用于后续 getComments),null = 未匹配
   */
  matchByName(name: string, durationSec?: number): Promise<string | null>

  /**
   * 拿匹配到的弹幕列表
   * @param matchId matchByName 返回的 id
   */
  getComments(matchId: string): Promise<DanmakuItem[]>

  /**
   * 发送弹幕(本地 backend 持久化到 localStorage;远程 backend 通常不可写)
   * @returns 成功返回 true,失败返回 false
   */
  sendComment(matchId: string, item: Omit<DanmakuItem, 'author'> & { author?: string }): Promise<boolean>
}

/** 创建 client 时的配置 */
export interface CreateDanmakuClientOptions {
  kind: 'local' | 'public' | 'embedded'
  /** 远程 API baseUrl(public 时必填,如 `https://fc.lyz05.cn`) */
  baseUrl?: string
  /** 远程 API 鉴权 token(可选,huangxd-/danmu_api 默认 `87654321`) */
  token?: string
  /** fetch 实现(端可注入,desktop 默认用 window.fetch) */
  fetchImpl?: typeof fetch
  /** localStorage 实现(local 时必填,desktop 传 window.localStorage) */
  storage?: Storage
  /** embedded kind 用:matchByName 返回值(与 localStorage key 体系对齐) */
  matchId?: string
  /** embedded kind 用:getComments 返回这些已 fetch + parse 完成的弹幕条目 */
  entries?: DanmakuItem[]
  /** embedded kind 用:可选,源 URL 留作 future lazy load(本期未启用) */
  sourceUrl?: string
}
