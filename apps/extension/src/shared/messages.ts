// popup/options/content ↔ service worker 的消息协议（typed）。
// SW 侧 onMessage 返回异步结果时必须 return true 保活通道（chrome-extensions skill 规则 #5）。
// 批3 增设两条通道：
//   ① takeover Port（chrome.runtime.connect name='takeover'）——自动选优耗时长，流式回传进度；
//   ② popup ↔ content 的 tab 消息（get-status / takeover）——popup 第二接管入口。
import type { CmsVideo } from '@zplayer/shared/video'

export interface SearchHit {
  siteId: string
  siteName: string
  video: Pick<CmsVideo, 'id' | 'name' | 'pic' | 'year' | 'last'>
}

export interface ResolvePlayEpisode {
  name: string
  /** 复合串拆出的原始集地址（未解析直链） */
  rawUrl: string
}

/** 换源面板候选项（带匹配分数，scoreVideoMatch 产出） */
export interface ScoredCandidate {
  siteId: string
  siteName: string
  videoId: string
  videoName: string
  year?: string
  last?: string
  score: number
}

export type BackgroundRequest
  = | { type: 'search'; keyword: string }
    | {
        type: 'resolve-play'
        siteId: string
        videoId: string
        /** 选集网格点击的显式下标 */
        episodeIndex?: number
        /** 识别出的「第N集」集号（手动换源保持集数，episodeIndex 缺省时对齐用） */
        episodeNumber?: number
      }

export type BackgroundResponse =
  | { ok: true; hits: SearchHit[]; sourceCount: number; timedOut: boolean }
  | {
      ok: true
      kind: 'resolve-play'
      /** 最终可播地址（直链命中 / getPlayUrl 解析 / 播放页抓取后） */
      url: string
      /** 视频标题（候选名） */
      name: string
      episodes: ResolvePlayEpisode[]
      currentIndex: number
      /** url 的最终来源：direct=getPlayUrl 前 DIRECT 命中；playUrl=adapter 解析；playPage=播放页抓取 */
      resolvedVia: 'direct' | 'playUrl' | 'playPage' | 'raw'
    }
  | { ok: false; error: string }

/** takeover Port 消息（content → SW 请求 / SW → content 进度与结果） */
export type TakeoverRequest = { keyword: string; episode?: number }

export type TakeoverPortMessage =
  | { type: 'progress'; tried: number; total: number; siteName: string }
  | { type: 'candidates'; candidates: ScoredCandidate[] }
  | {
      type: 'done'
      ok: true
      url: string
      name: string
      episodes: ResolvePlayEpisode[]
      currentIndex: number
      resolvedVia: 'direct' | 'playUrl' | 'playPage' | 'raw'
      chosen: ScoredCandidate
      candidates: ScoredCandidate[]
    }
  | { type: 'done'; ok: false; error: string; candidates: ScoredCandidate[] }

/** popup ↔ content（经 chrome.tabs.sendMessage 定向 tab） */
export type TabRequest
  = | { type: 'get-status' }
    | { type: 'takeover' }

export interface TabStatusReply {
  recognition: { title: string, episode?: number, confidence: string } | null
  overlayActive: boolean
}

export function isBackgroundRequest(msg: unknown): msg is BackgroundRequest {
  if (!msg || typeof msg !== 'object') return false
  const type = (msg as { type?: unknown }).type
  return type === 'search' || type === 'resolve-play'
}

export function isTabRequest(msg: unknown): msg is TabRequest {
  if (!msg || typeof msg !== 'object') return false
  const type = (msg as { type?: unknown }).type
  return type === 'get-status' || type === 'takeover'
}
