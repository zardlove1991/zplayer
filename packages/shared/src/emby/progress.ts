// packages/shared/src/emby/progress.ts
// Emby 服务端播放进度回报：Playing（起播）/ Progress（节流上报位置）/ Stopped（结束并清会话）。
// 会话由 adapter 的 getPlayUrl 成功后 beginEmbyPlayback 建立；Player 的进度收口
// （saveProgress/卸载）调用 reportProgress/reportStopped。Emby PositionTicks = 秒 × 1e7。
import { proxyUrl, useHttpClient } from '../core/http'
import type { EmbyServer } from './types'

interface EmbyPlaybackSession {
  serverId: string
  itemId: string
  playSessionId?: string
  /** 快照必需字段：回报时从 store 重查（token 可能已刷新），查不到则跳过上报 */
}

let session: EmbyPlaybackSession | null = null
let lastReportAt = 0

/** 回报查询钩子：避免 progress.ts 直接依赖 Pinia store（由 store 模块注入） */
let serverResolver: ((serverId: string) => EmbyServer | undefined) | null = null

export function bindEmbyServerResolver(resolver: (serverId: string) => EmbyServer | undefined) {
  serverResolver = resolver
}

function hasActiveSession(): boolean {
  return !!(session && serverResolver?.(session.serverId)?.accessToken && serverResolver(session.serverId)?.userId)
}

async function post(server: EmbyServer, path: string, body: Record<string, unknown>) {
  try {
    await useHttpClient().request({
      url: proxyUrl(`${server.baseUrl.replace(/\/+$/, '')}${path}`),
      method: 'POST',
      headers: {
        'X-Emby-Authorization': `MediaBrowser Client="zplayer", Device="zplayer-desktop", Version="1.1.8", Token="${server.accessToken}"`,
        'X-Emby-Token': server.accessToken ?? '',
        'Content-Type': 'application/json',
      },
      data: body,
      timeout: 8000,
    })
  } catch {
    // 进度上报是尽力而为：静默失败（服务端下次播放会重新同步）
  }
}

/** 起播（adapter getPlayUrl 成功后调用；若已有会话先补发 Stopped） */
export function beginEmbyPlayback(serverId: string, itemId: string, playSessionId?: string) {
  if (session && hasActiveSession()) {
    // 换集：旧会话补 Stopped（位置未知，Emby 以最后 Progress 为准）
    void endEmbyPlayback()
  }
  session = { serverId, itemId, playSessionId }
  const server = serverResolver?.(serverId)
  if (!server?.accessToken || !server.userId) return
  void post(server, '/Sessions/Playing', {
    ItemId: itemId,
    PlaySessionId: playSessionId,
    CanSeek: true,
  })
}

/** 进度上报（Player 进度收口调用；内置 10s 节流）。positionSeconds 为播放头位置。 */
export function embyReportProgress(positionSeconds: number) {
  if (!hasActiveSession()) return
  const now = Date.now()
  if (now - lastReportAt < 10_000) return
  lastReportAt = now
  const server = serverResolver!(session!.serverId)!
  void post(server, '/Sessions/Playing/Progress', {
    ItemId: session!.itemId,
    PlaySessionId: session!.playSessionId,
    PositionTicks: Math.max(0, Math.round(positionSeconds * 1e7)),
    IsPaused: false,
  })
}

/** 结束（组件卸载/移除源时调用）：上报 Stopped 并清会话 */
export async function endEmbyPlayback(positionSeconds?: number) {
  const s = session
  session = null
  if (!s) return
  const server = serverResolver?.(s.serverId)
  if (!server?.accessToken || !server.userId) return
  const body: Record<string, unknown> = { ItemId: s.itemId, PlaySessionId: s.playSessionId }
  if (positionSeconds != null && positionSeconds > 0) body.PositionTicks = Math.round(positionSeconds * 1e7)
  await post(server, '/Sessions/Playing/Stopped', body)
}

/** 当前是否有活跃回报会话（Player 判断是否需要上报用） */
export function isEmbyPlaybackActive(): boolean {
  return hasActiveSession()
}
