// apps/cli/src/platform/doh.ts
// --dns：用 DoH 解析替代系统解析器，绕过本地 DNS 污染。
// 背景（2026-10-28 实测）：部分采集站域名在当前网络被替换成拦截 IP（80 端口 301 到
// js96110 反诈页、443 refused），而同一域名的真实 IP 全部正常。系统解析器与
// dns.alidns.com 都可能返回污染结果，doh.pub 等公共 DoH 可拿到完整 A 记录。
// 设计：全局 undici dispatcher 挂自定义 lookup —— 所有 fetch（含 adapter / httpProbe）统一生效；
// DoH 端点自身仍走系统解析（否则递归）；解析失败一律回退系统解析，不改变默认行为。
import type { LookupFunction } from 'node:net'
import { lookup as systemLookup } from 'node:dns'
import { Agent, setGlobalDispatcher } from 'undici'
import { boundedFetch } from './node-fetch-client'

export const DEFAULT_DOH_ENDPOINT = 'https://doh.pub/dns-query'

/** DoH JSON 应答（RFC 8484 的 application/dns-json 表示，alidns / doh.pub / dns.google 通用）。 */
interface DohJsonResponse {
  Status?: number
  Answer?: Array<{ name?: string, type?: number, TTL?: number, data?: string }>
}

interface CacheEntry {
  ips: string[]
  expiresAt: number
}

const cache = new Map<string, CacheEntry>()
const MIN_TTL_MS = 30_000
const MAX_TTL_MS = 300_000
/** 负缓存 TTL：失败/空答案短暂记忆，避免 NXDOMAIN 源逐连接重查 DoH。 */
const NEG_TTL_MS = 30_000
/** 端点熔断：DoH 端点连续 N 次网络错误 → 冷却期内全部直接回退系统解析。
 *  场景：doh.pub 被防火墙挡时每个 hostname 首查都付 5s 超时，200 源挂数分钟。 */
const BREAKER_THRESHOLD = 3
const BREAKER_COOLDOWN_MS = 30_000

const endpointHealth = new Map<string, { fails: number, openUntil: number }>()

/** 测试用：清空解析缓存与端点熔断状态。 */
export function clearDohCache(): void {
  cache.clear()
  endpointHealth.clear()
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function isIpv4(v: string): boolean {
  const m = IPV4_RE.exec(v)
  return !!m && m.slice(1).every(part => Number(part) <= 255)
}

/**
 * 通过 DoH 解析 hostname 的全部 IPv4（去重保序）。
 * 网络错误 / 非 200 / 空答案 → 返回 []（调用方决定是否回退系统解析），不抛。
 */
export async function resolveHostIps(
  hostname: string,
  endpoint: string = DEFAULT_DOH_ENDPOINT,
  opts: { timeoutMs?: number } = {},
): Promise<string[]> {
  const key = `${endpoint}|${hostname.toLowerCase()}`
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) return hit.ips

  // 端点熔断冷却期：不逐 hostname 重试 DoH（负缓存与熔断同刻过期，冷却结束一起重试）
  const health = endpointHealth.get(endpoint)
  if (health && health.openUntil > Date.now()) {
    cache.set(key, { ips: [], expiresAt: health.openUntil })
    return []
  }

  const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}name=${encodeURIComponent(hostname)}&type=A`
  try {
    // 响应体上限随进程（MCP 才有）；DoH 应答只有几百字节，包一层是为了「进程内整包读取都有界」没有例外
    const resp = await boundedFetch()(url, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    })
    if (!resp.ok) {
      cache.set(key, { ips: [], expiresAt: Date.now() + NEG_TTL_MS })
      return []
    }
    const body = await resp.json() as DohJsonResponse
    if (body.Status !== undefined && body.Status !== 0) {
      cache.set(key, { ips: [], expiresAt: Date.now() + NEG_TTL_MS })
      return []
    }
    const answers = Array.isArray(body.Answer) ? body.Answer : []
    const ips: string[] = []
    let minTtl = MAX_TTL_MS
    for (const a of answers) {
      // type 1 = A；CNAME(5) / AAAA(28) 跳过（本项目场景只需 IPv4，IPv6 优先反而添乱）
      if (a.type !== 1 || typeof a.data !== 'string' || !isIpv4(a.data)) continue
      if (!ips.includes(a.data)) ips.push(a.data)
      if (typeof a.TTL === 'number') minTtl = Math.min(minTtl, a.TTL * 1000)
    }
    if (!ips.length) {
      cache.set(key, { ips: [], expiresAt: Date.now() + NEG_TTL_MS })
      return []
    }
    endpointHealth.delete(endpoint) // 成功即清零失败计数
    cache.set(key, { ips, expiresAt: Date.now() + Math.min(Math.max(minTtl, MIN_TTL_MS), MAX_TTL_MS) })
    return ips
  }
  catch {
    // 只有网络错误才是端点不可达信号（NXDOMAIN/非 200 是端点正常工作，不走熔断）
    const h = endpointHealth.get(endpoint) ?? { fails: 0, openUntil: 0 }
    h.fails++
    if (h.fails >= BREAKER_THRESHOLD) h.openUntil = Date.now() + BREAKER_COOLDOWN_MS
    endpointHealth.set(endpoint, h)
    cache.set(key, { ips: [], expiresAt: Math.max(Date.now() + NEG_TTL_MS, h.openUntil) })
    return []
  }
}

/**
 * 构造 net.lookup 兼容函数：DoH 有答案 → 返回（options.all 时返回全部，交给 Happy Eyeballs
 * 逐个尝试，污染 IP 连不上会自动落到真实 IP）；无答案 → 系统解析兜底。
 */
export function createDohLookup(
  endpoint: string = DEFAULT_DOH_ENDPOINT,
  opts: { timeoutMs?: number, log?: (msg: string) => void } = {},
): LookupFunction {
  const dohHost = new URL(endpoint).hostname.toLowerCase()
  const lookup: LookupFunction = (hostname, options, callback) => {
    const host = hostname.toLowerCase()
    // DoH 端点自身必须走系统解析：否则查询它的 A 记录时又调用自己，形成递归
    if (host === dohHost) {
      systemLookup(hostname, options as any, callback as any)
      return
    }
    resolveHostIps(hostname, endpoint, opts).then((ips) => {
      if (!ips.length) {
        opts.log?.(`[dns] ${hostname} DoH 无结果，回退系统解析`)
        systemLookup(hostname, options as any, callback as any)
        return
      }
      opts.log?.(`[dns] ${hostname} → ${ips.join(', ')}（DoH）`)
      if ((options as { all?: boolean }).all) {
        (callback as any)(null, ips.map(address => ({ address, family: 4 })))
      }
      else {
        callback(null, ips[0], 4)
      }
    }).catch(() => systemLookup(hostname, options as any, callback as any))
  }
  return lookup
}

/** 进程级安装：之后所有 fetch 都走 DoH 解析。幂等（重复调用以最后一次为准）。 */
export function installDohResolver(
  endpoint: string = DEFAULT_DOH_ENDPOINT,
  opts: { timeoutMs?: number, verbose?: boolean } = {},
): void {
  const log = opts.verbose ? (msg: string) => console.error(msg) : undefined
  setGlobalDispatcher(new Agent({ connect: { lookup: createDohLookup(endpoint, { timeoutMs: opts.timeoutMs, log }) } }))
}
