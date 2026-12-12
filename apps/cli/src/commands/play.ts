// apps/cli/src/commands/play.ts
// zplayer play：用桌面端的 share-server 在 CLI 进程里起本机网页播放器（Task 15）。
// 顺序必须是 start() → prepare()（prepare 在服务未启动时拒绝）；默认只绑 127.0.0.1，
// --lan 才开 0.0.0.0（此时链接就是局域网分享链接）。独立子进程承载——MCP 进程随
// AI 客户端关闭而退出，播放页不能跟着失效。空闲一段时间后自动退出。
import type { Command } from 'commander'
import { createAdapter, type Site } from '@zplayer/shared/cli-kit'
import { savePlaybackProgress } from '../config/store'
import { resolveSiteList } from '../core/site-list'
import { createResolveBridge, type PlayContext } from '../play/resolve-bridge'
import { parseEpisodeCompound } from '../probe/episode'
import { createShareServer } from '../../../desktop/electron/share-server.js'
import type { CliIo } from './probe'

const DEFAULT_IDLE_MS = 15 * 60 * 1000

interface PlayArgs {
  site: string
  id: string
  ep: string
  lan: boolean
  json: boolean
  idle: string
}

export function registerPlayCommand(program: Command, io: CliIo): void {
  program.command('play')
    .description('本机网页播放器（默认只监听 127.0.0.1，--lan 才开放局域网）')
    .requiredOption('--site <siteId>', '片单里的源 id')
    .requiredOption('--id <videoId>', '影片 id')
    .option('--ep <n>', '起始集（从 0 计）', '0')
    .option('--lan', '监听 0.0.0.0，手机同 Wi-Fi 可扫码', false)
    .option('--json', 'JSON 输出', false)
    .option('--idle <ms>', '空闲自动退出毫秒数（默认 900000）', String(DEFAULT_IDLE_MS))
    .action(async (args: PlayArgs) => {
      const list = await resolveSiteList({ timeoutMs: 8000 })
      const site = list.sites.find(s => s.id === args.site)
      if (!site) {
        io.stderr(`片单里没有源 ${args.site}；用 zplayer search 找片后再播\n`)
        process.exitCode = 2
        return
      }
      const adapter = createAdapter(site as Site)
      const detail = await adapter.getVideoDetail?.(args.id)
      if (!detail?.playUrls?.length) {
        io.stderr(`取不到影片 ${args.id} 的详情或线路\n`)
        process.exitCode = 2
        return
      }
      const flagIndex = 0
      const playFlags = detail.playFlags ?? []
      const playUrls = detail.playUrls ?? []
      const ctx: PlayContext = { site: site as Site, videoId: args.id, flagIndex, playFlags, playUrls }
      const bridge = createResolveBridge({ timeoutMs: 10_000 })

      // 空闲自动退出：每次有解析 / 进度上报就续期
      const idleMs = Math.max(Number.parseInt(args.idle, 10) || DEFAULT_IDLE_MS, 30_000)
      let idleTimer: ReturnType<typeof setTimeout>
      const touch = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          server.stop()
          io.stderr('[play] 空闲超时，服务已退出\n')
          process.exit(0)
        }, idleMs)
        idleTimer.unref?.()
      }

      const server = createShareServer({
        host: args.lan ? '0.0.0.0' : '127.0.0.1',
        resolveLanAddresses: () => ['127.0.0.1'],
        requestResolve: ({ reqId, shareId, epIndex }) => {
          touch()
          void bridge.requestResolve({ reqId, shareId, epIndex }, (rid, result) => {
            server.onResolveResult(rid, result)
          })
        },
        requestCmd: ({ shareId, cmd }) => {
          touch()
          if (cmd?.type === 'progress' && Number.isInteger(cmd.ep) && Number.isInteger(cmd.t)) {
            savePlaybackProgress({
              siteId: site.id,
              videoId: args.id,
              epIndex: Number(cmd.ep),
              position: Number(cmd.t),
              duration: Number.isInteger(cmd.dur) ? Number(cmd.dur) : 0,
              updatedAt: Date.now(),
            })
          }
        },
      })

      // 必须 start 先于 prepare（prepare 在服务未启动时拒绝）
      const port = await server.start()
      const items = (playUrls[flagIndex] ?? []).map((raw, i) => {
        const parsed = parseEpisodeCompound(raw, i)
        return { name: parsed.name, url: parsed.url }
      })
      const prepared = server.prepare({
        kind: 'video',
        title: detail.name || args.id,
        sourceName: site.name,
        items,
        currentIndex: Math.min(Math.max(Number.parseInt(args.ep, 10) || 0, 0), items.length - 1),
      })
      if (!prepared.ok) {
        server.stop()
        io.stderr(`准备播放页失败：${prepared.error}\n`)
        process.exitCode = 2
        return
      }
      bridge.register(prepared.id, ctx)
      touch()

      const payload = {
        url: prepared.url,
        host: args.lan ? '0.0.0.0' : '127.0.0.1',
        port,
        shareId: prepared.id,
        episodes: items.length,
      }
      if (args.json) io.stdout(`${JSON.stringify(payload, null, 2)}\n`)
      else io.stdout(`本机播放器已启动：${prepared.url}\n${args.lan ? '局域网可访问' : '仅本机可访问（加 --lan 开放局域网）'}\n`)
      // 进程保持存活（定时器已 unref，但 server 监听句柄会让事件循环不退出）
    })
}
