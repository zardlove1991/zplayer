// apps/cli/src/play/resolve-bridge.ts
// CLI 本机播放器的解析桥（Task 14）：详情 → 线路 → 集 → getPlayUrl → resolveMediaFromPlayPage，
// 与 src/probe/video.ts 的 probePlay 同一条链（不复制 shared 逻辑）。
//
// share-server 的 requestResolve 只给 {reqId, shareId, epIndex}（不带播放地址），
// 本模块按 shareId 查注册进来的播放上下文，解析出地址后经 onResolveResult 回传。
// 播放地址只在 CLI 进程与 /stream 代理之间流动，不进 MCP 出参。

import { createAdapter, resolveMediaFromPlayPage, type Site } from '@zplayer/shared/cli-kit'
import { boundedFetch } from '../platform/node-fetch-client'
import { parseEpisodeCompound } from '../probe/episode'

/** 直链判定（与 probe/video.ts 同口径：有媒体扩展名即不再走播放页解析）。 */
const DIRECT_MEDIA_RE = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

export interface PlayContext {
  site: Site
  videoId: string
  /** 线路下标（详情页同款：0 = 智能默认线路） */
  flagIndex: number
  playFlags: string[]
  playUrls: string[][]
}

export interface ResolvedMedia {
  url: string
  header?: Record<string, string>
}

/** 详情已拿到的上下文里解析某一集。全路径不抛：解析不出返回 null，由调用方回语义化错误。 */
export async function resolveEpisodeMedia(
  ctx: PlayContext,
  epIndex: number,
  timeoutMs = 10_000,
): Promise<ResolvedMedia | null> {
  const flagIndex = Math.min(Math.max(ctx.flagIndex, 0), Math.max(ctx.playUrls.length - 1, 0))
  const raw = ctx.playUrls[flagIndex]?.[epIndex]
  if (!raw) return null
  const parsed = parseEpisodeCompound(raw, epIndex)
  let target = parsed.url
  let header: Record<string, string> | undefined

  const adapter = createAdapter(ctx.site)
  if (adapter.capabilities.playUrl && adapter.getPlayUrl && !DIRECT_MEDIA_RE.test(parsed.url)) {
    try {
      const resolved = await adapter.getPlayUrl(ctx.playFlags[flagIndex] ?? '', parsed.url)
      if (resolved.length) {
        target = resolved[0]!.url
        header = resolved[0]!.header
      }
    }
    catch {
      // 与 probePlay 同口径：解析失败维持原地址，继续走播放页兜底
    }
  }
  if (!DIRECT_MEDIA_RE.test(target)) {
    const viaPage = await resolveMediaFromPlayPage(parsed.url, { timeoutMs, fetchImpl: boundedFetch() })
    if (viaPage) {
      target = viaPage
      header = undefined
    }
  }
  return target ? { url: target, ...(header ? { header } : {}) } : null
}

export interface ResolveRequest {
  reqId: string
  shareId: string
  epIndex: number
}

export interface ResolveResult {
  url?: string
  content?: string
  pages?: string[]
  error?: string
}

export type ResolveResultSink = (reqId: string, result: ResolveResult) => void

/** 解析桥：按 shareId 注册上下文，把 share-server 的解析请求落到 Node 适配器链。 */
export function createResolveBridge(opts: { timeoutMs?: number } = {}) {
  const contexts = new Map<string, PlayContext>()

  return {
    register(shareId: string, ctx: PlayContext): void {
      contexts.set(shareId, ctx)
    },
    unregister(shareId: string): void {
      contexts.delete(shareId)
    },
    /**
     * 直接作为 createShareServer({ requestResolve }) 的回调：
     * 解析完必须调 sink(reqId, result)，否则 share-server 的挂起请求会等到超时。
     */
    async requestResolve(req: ResolveRequest, sink: ResolveResultSink): Promise<void> {
      const ctx = contexts.get(req.shareId)
      if (!ctx) {
        sink(req.reqId, { error: '播放上下文已失效，请重新打开播放页' })
        return
      }
      try {
        const media = await resolveEpisodeMedia(ctx, req.epIndex, opts.timeoutMs)
        if (!media) {
          sink(req.reqId, { error: '这一集没有可用的播放地址' })
          return
        }
        sink(req.reqId, { url: media.url })
      }
      catch (err) {
        sink(req.reqId, { error: err instanceof Error ? err.message : String(err) })
      }
    },
  }
}
