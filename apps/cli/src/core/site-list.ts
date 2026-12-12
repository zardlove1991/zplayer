// apps/cli/src/core/site-list.ts
// 找片用的片单解析（spec §1 步骤 1 / Task 7）：桌面端在线 → 上次取到的桌面端片单缓存 → CLI 自配。
//
// 访问桌面端本地桥必须走 node:http 直连固定 127.0.0.1 + 固定端口段，不能用全局 fetch：
// MCP 进程装了地址门禁（src/platform/host-gate.ts），环回地址会被拦；目标地址不由模型控制。
// service 标识用来防误认同一窗口内的其它服务。

import http from 'node:http'
import { createHash } from 'node:crypto'
import type { Site } from '@zplayer/shared/cli-kit'
import {
  loadConfig,
  readDesktopSitesCache,
  writeDesktopSitesCache,
  type CachedSite,
} from '../config/store'
import { checkUrl } from '../platform/host-gate'
import { redactText } from '../redact'
import { mergePacks } from '../providers/merge'
import { createSubscriptionProvider } from '../providers/subscription'
import type { SourceProvider } from '../providers/types'

/** 本地桥端口窗口（与 @zplayer/shared/extension-bridge/contracts 的 extBridge 段一致）。 */
export const DESKTOP_BRIDGE_HOST = '127.0.0.1'
export const DESKTOP_BRIDGE_PORT_START = 29070
export const DESKTOP_BRIDGE_PORT_END = 29089
/** 与 extension-bridge/contracts.ts::BRIDGE_SERVICE_ID 对齐（不 import 以免拖入无关模块图）。 */
const BRIDGE_SERVICE_ID = 'zplayer-ext-bridge'
/** /api/sites 响应体硬上限（防桌面端桥异常返回撑爆内存）。 */
const MAX_BRIDGE_BYTES = 8 * 1024 * 1024

export type SiteOrigin = 'desktop' | 'cache' | 'cli' | 'none'
export type SkipReason = 'emby' | 'drpy' | 'disabled' | 'private'

export interface SkippedCounts {
  emby: number
  drpy: number
  disabled: number
  private: number
}

export interface SiteListResult {
  /** 可参与搜索的源（已过滤） */
  sites: Site[]
  /** 如实反映走的是在线 / 缓存 / CLI 自配，缓存不伪装成在线 */
  origin: SiteOrigin
  /** 片单来源时间：desktop = 拉取时刻；cache = 缓存写入时刻；cli = 本次装配时刻 */
  fetchedAt: number | null
  /** 过滤前的源总数 */
  total: number
  skipped: SkippedCounts
  notes: string[]
}

export interface ResolveSiteListOpts {
  timeoutMs?: number
  /** 跳过桌面端探测（doctor / 测试用） */
  skipDesktop?: boolean
  /** 并发闸超时（探测每个端口的上限） */
  probeTimeoutMs?: number
  /** 测试注入的 provider 列表（替代 subscription + builtin） */
  cliProviders?: SourceProvider[]
  /** 测试把探测限制到假桥所在端口；生产恒用固定窗口，不由模型控制 */
  bridgePorts?: number[]
}

interface HealthBody {
  ok?: boolean
  service?: string
  shell?: string
}

/** node:http 直连取 JSON，带超时与响应体上限。 */
function httpJson<T>(port: number, path: string, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: DESKTOP_BRIDGE_HOST, port, path, method: 'GET', headers: { host: `${DESKTOP_BRIDGE_HOST}:${port}` } },
      (res) => {
        const status = res.statusCode ?? 0
        if (status !== 200) {
          res.resume()
          reject(new Error(`HTTP ${status}`))
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_BRIDGE_BYTES) {
            req.destroy(new Error('响应体过大'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T)
          }
          catch {
            reject(new Error('响应不是合法 JSON'))
          }
        })
        res.on('error', reject)
      },
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    req.end()
  })
}

/** 在固定端口段里找出桌面端桥：/health 报 service 标识的那个端口。 */
export async function probeDesktopBridge(opts: { timeoutMs?: number, ports?: number[] } = {}): Promise<number | null> {
  const perPort = opts.timeoutMs ?? 400
  const ports = opts.ports ?? Array.from(
    { length: DESKTOP_BRIDGE_PORT_END - DESKTOP_BRIDGE_PORT_START + 1 },
    (_, i) => DESKTOP_BRIDGE_PORT_START + i,
  )
  const results = await Promise.all(ports.map(async (port) => {
    try {
      const body = await httpJson<HealthBody>(port, '/health', perPort)
      return body?.ok === true && body.service === BRIDGE_SERVICE_ID ? port : null
    }
    catch {
      return null
    }
  }))
  return results.find(p => p !== null) ?? null
}

function toCachedSite(raw: unknown): CachedSite | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<CachedSite>
  if (typeof s.id !== 'string' || !s.id.trim()
    || typeof s.name !== 'string' || !s.name.trim()
    || typeof s.url !== 'string' || !/^https?:\/\//i.test(s.url)
    || typeof s.type !== 'string' || !s.type.trim()) return null
  return {
    id: s.id.trim(),
    name: s.name.trim(),
    url: s.url,
    type: s.type,
    ...(typeof s.enabled === 'boolean' ? { enabled: s.enabled } : {}),
    ...(s.ext !== undefined ? { ext: s.ext } : {}),
  }
}

/** 桌面端在线：取 /api/sites 并落缓存；失败返回 null，由调用方回退缓存 / CLI。 */
async function fetchDesktopSites(port: number, timeoutMs: number): Promise<{ sites: CachedSite[], fetchedAt: number } | null> {
  try {
    const body = await httpJson<{ ok?: boolean, sites?: unknown[] }>(port, '/api/sites', timeoutMs)
    if (!body?.ok || !Array.isArray(body.sites)) return null
    const sites = body.sites.map(toCachedSite).filter((s): s is CachedSite => s !== null)
    const cache = writeDesktopSitesCache(sites)
    return { sites, fetchedAt: cache.fetchedAt }
  }
  catch {
    return null
  }
}

/**
 * CLI 自配片单：默认只跑用户登记的订阅（builtin 私有清单不进 MCP 包，CLI 子命令可经
 * cliProviders 显式注入）。合并去重与 probe 同一套供应方。
 */
async function loadCliSites(opts: ResolveSiteListOpts): Promise<{ sites: Site[], notes: string[] }> {
  const cfg = loadConfig()
  const providers = opts.cliProviders ?? [
    createSubscriptionProvider(cfg.subscriptions, { refresh: false, timeoutMs: opts.timeoutMs ?? 10_000 }),
  ]
  const packs: Array<{ id: 'subscription' | 'builtin' | 'webdav', pack: any }> = []
  const notes: string[] = []
  for (const provider of providers) {
    try {
      const result = await provider.load({ refresh: false, timeoutMs: opts.timeoutMs ?? 10_000 })
      packs.push({ id: provider.id as 'subscription' | 'builtin' | 'webdav', pack: result.pack })
      notes.push(...result.notes)
    }
    catch (err) {
      notes.push(`片单 ${provider.id} 加载失败：${redactText(err instanceof Error ? err.message : String(err))}`)
    }
  }
  return { sites: mergePacks(packs).video, notes }
}

/** 过滤口径：Emby 无凭据 / drpy 无本地引擎网关 / 停用 / 非公网直连地址。 */
export function skipReasonOf(site: { type: string, url: string, enabled?: boolean }): SkipReason | null {
  if (site.type === 'emby') return 'emby'
  if (site.type.startsWith('t4-drpy')) return 'drpy'
  if (site.enabled === false) return 'disabled'
  if (!checkUrl(site.url).ok) return 'private'
  return null
}

function filterSites(sites: CachedSite[]): { sites: Site[], skipped: SkippedCounts } {
  const skipped: SkippedCounts = { emby: 0, drpy: 0, disabled: 0, private: 0 }
  const kept: Site[] = []
  for (const site of sites) {
    const reason = skipReasonOf(site)
    if (reason) skipped[reason]++
    else kept.push(site as Site)
  }
  return { sites: kept, skipped }
}

/**
 * 三态解析找片片单。任何一态失败都不抛，按「在线 → 缓存 → CLI」回退，
 * 并如实给出 origin / fetchedAt，禁止把缓存伪装成在线。
 */
export async function resolveSiteList(opts: ResolveSiteListOpts = {}): Promise<SiteListResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000
  const notes: string[] = []
  let chosen: CachedSite[] = []
  let origin: SiteOrigin = 'none'
  let fetchedAt: number | null = null

  const skipDesktop = opts.skipDesktop || process.env.ZPLAYER_CLI_SKIP_DESKTOP === '1'
  if (!skipDesktop) {
    const port = await probeDesktopBridge({ timeoutMs: opts.probeTimeoutMs ?? 400, ports: opts.bridgePorts })
    if (port !== null) {
      const online = await fetchDesktopSites(port, timeoutMs)
      if (online && online.sites.length) {
        chosen = online.sites
        origin = 'desktop'
        fetchedAt = online.fetchedAt
      }
      else {
        notes.push('桌面端在线但没有可用片单，尝试本机缓存与 CLI 片单')
      }
    }
  }

  if (!chosen.length) {
    const cached = readDesktopSitesCache()
    if (cached?.sites.length) {
      chosen = cached.sites
      origin = 'cache'
      fetchedAt = cached.fetchedAt
      notes.push('桌面端未在线，使用上次取到的片单缓存')
    }
  }

  if (!chosen.length) {
    const cli = await loadCliSites(opts)
    chosen = cli.sites
    origin = 'cli'
    fetchedAt = Date.now()
    notes.push(...cli.notes)
  }

  const { sites, skipped } = filterSites(chosen)
  if (!chosen.length) {
    origin = 'none'
    fetchedAt = null
    notes.push('没有可用片单：在桌面端添加源，或用 `zplayer source add <url>` 登记订阅')
  }

  // 片单校验/去重指纹（notes 仅供诊断，不进播放地址）
  const fingerprint = createHash('sha256')
    .update(chosen.map(s => `${s.type}|${s.url}`).sort().join('\n'))
    .digest('hex')
    .slice(0, 12)
  notes.push(`片单指纹 ${fingerprint}`)

  return { sites, origin, fetchedAt, total: chosen.length, skipped, notes }
}
