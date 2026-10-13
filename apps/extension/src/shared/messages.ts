// popup/options/content ↔ service worker 的消息协议（typed）。
// SW 侧 onMessage 返回异步结果时必须 return true 保活通道（chrome-extensions skill 规则 #5）。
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

export type BackgroundRequest
  = | { type: 'search'; keyword: string }
    | { type: 'resolve-play'; siteId: string; videoId: string; episodeIndex?: number }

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

export function isBackgroundRequest(msg: unknown): msg is BackgroundRequest {
  if (!msg || typeof msg !== 'object') return false
  const type = (msg as { type?: unknown }).type
  return type === 'search' || type === 'resolve-play'
}
