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
  /** 海报缩略图（换源侧栏候选卡展示；search 命中自带） */
  pic?: string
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
    /**
     * content script hls.js 流转发（P0-1 CORS 修复，spec docs/EXT-CORS-STREAM-RELAY-SPEC.md）：
     * content script 的 fetch/XHR 以宿主页 origin 发出（host_permissions 不豁免），
     * 每个拉流请求经此消息转发 SW fetch（豁免 CORS + mixed content）。
     */
    | { type: 'relay-fetch'; url: string; responseType: 'text' | 'arraybuffer' }
    /**
     * 一键同步桌面源：探测本机 zplayer 桌面端的源同步桥（契约常量见
     * @zplayer/shared/extension-bridge/contracts），拉 Site[] 整层替换进
     * zplayer:desktop-sites。options 页与接管覆盖层空态共用这一条通道。
     */
    | { type: 'sync-desktop-sites' }
    /** 打开源管理页（content script 无 chrome.runtime.openOptionsPage，经 SW 代开） */
    | { type: 'open-options' }
    /**
     * 收藏/观看记录推送（overlay/player 页在 content/扩展页上下文，无法直连本机桥）：
     * background 用 SW fetch（host_permissions 豁免）探测源桥并 POST /api/collection。
     */
    | { type: 'sync-collection-push' }
    /** 桌面端接力（SW 代发：源桥 HTTP 直连优先，未运行回落 zplayer:// 协议冷启动） */
    | { type: 'relay-desktop-play', url: string, name: string }
    /** 拉桌面在播条目（popup 反向接力；桥不可达回 null） */
    | { type: 'fetch-continue-watch' }

export type RelayFetchResponse =
  /**
   * data：text 形态为响应体字符串；arraybuffer 形态为 base64 字符串——
   * MV3 消息通道 JSON 序列化，ArrayBuffer 直接回传会被化成 {}
   */
  | { ok: true; status: number; data: string }
  | { ok: false; status: number; error: string }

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
  | {
      ok: true
      kind: 'sync-desktop-sites'
      /** 同步落库的源数（过滤后） */
      count: number
      /** 被跳过的条目及原因（emby / 桌面端停用 / 非 http(s)） */
      skipped: { name: string, reason: string }[]
      syncedAt: number
    }
  | { ok: true; kind: 'open-options' }
  | { ok: true; kind: 'relay-desktop-play'; via: 'bridge' | 'protocol' }
  | { ok: true; kind: 'sync-collection-push'; pushed: boolean }
  | { ok: true; kind: 'fetch-continue-watch'; items: import('./desktop-sync').DesktopContinueItem[] }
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

/** 右键菜单动作字面量（SW contextMenus.onClicked 分发） */
export const CONTEXT_MENU_IDS = {
  /** 选中文本 → 打开 popup 搜索该词（popup 经 sessionStorage 词接管） */
  searchSelection: 'zp-search-selection',
  /** 页面任意处 → 接管当前页（等价浮条按钮） */
  takeoverPage: 'zp-takeover-page',
} as const

export function isBackgroundRequest(msg: unknown): msg is BackgroundRequest {
  if (!msg || typeof msg !== 'object') return false
  const type = (msg as { type?: unknown }).type
  return type === 'search' || type === 'resolve-play' || type === 'relay-fetch'
    || type === 'sync-desktop-sites' || type === 'open-options'
    || type === 'sync-collection-push' || type === 'relay-desktop-play'
    || type === 'fetch-continue-watch'
}

export function isTabRequest(msg: unknown): msg is TabRequest {
  if (!msg || typeof msg !== 'object') return false
  const type = (msg as { type?: unknown }).type
  return type === 'get-status' || type === 'takeover'
}
