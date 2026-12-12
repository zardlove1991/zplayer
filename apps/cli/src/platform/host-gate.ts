// apps/cli/src/platform/host-gate.ts
// MCP 进程专用的出站地址门禁（只在 mcp-main 安装；CLI 不装，局域网 / 本机源照常可探）。
// 为什么装在传输层而不是只校验工具入参：探测会顺着上游返回的地址继续请求（详情页、播放地址、
// 频道流），这些地址由外部站点控制，模型和工具层都看不到。
// 两层拦截，覆盖进程内每一个 fetch（含 shared 里直接调 fetch 的代码）与重定向的每一跳：
//   请求级 interceptor —— 校验协议 + 主机名字面量（字面量 IP 不走 lookup，这层必须有）；
//   连接级 lookup     —— 域名解析出的全部地址里只要有一个不在公网就拒绝（同时挡 DNS rebinding）。
// 分类器（parseIp / classifyIp / checkUrl）是纯函数，与安装逻辑分离；classify / lookup 可注入，
// 测试用替身把回环当公网以走通真实链路。
import { lookup as systemLookup } from 'node:dns'
import type { LookupFunction } from 'node:net'
import { Agent, setGlobalDispatcher } from 'undici'
import type { Dispatcher } from 'undici'

export type IpVerdict = 'public' | 'reserved' | 'fake-ip'
export type HostBlockKind = 'scheme' | 'name' | 'address' | 'fake-ip'

/** 地址被门禁拒绝。code 供鸭子类型判定（esbuild 会改类名，err.name 不可靠）。 */
export class HostBlockedError extends Error {
  readonly code = 'ZP_HOST_BLOCKED'
  readonly kind: HostBlockKind
  constructor(kind: HostBlockKind, message: string) {
    super(message)
    this.name = 'HostBlockedError'
    this.kind = kind
  }
}

export function isHostBlocked(err: unknown): err is HostBlockedError {
  return !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'ZP_HOST_BLOCKED'
}

const CLI_HINT = 'MCP 不探测本机 / 内网 / 保留地址，这类源请改用 CLI（zplayer probe）'
const FAKE_IP_RANGE = '198.18.0.0/15'

// ---------------------------------------------------------------------------
// IP 解析与分类
// ---------------------------------------------------------------------------

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const GROUP_RE = /^[0-9a-fA-F]{1,4}$/

/** 严格点分十进制 IPv4 → 无符号 32 位整数；前导零 / 越段 / 非数字一律 null（按非法处理）。 */
export function parseIpv4(s: string): number | null {
  if (!IPV4_RE.test(s)) return null
  let n = 0
  for (const partStr of s.split('.')) {
    // 前导零有八进制歧义（各解析器口径不一），按非法处理
    if (partStr.length > 1 && partStr[0] === '0') return null
    const part = Number(partStr)
    if (part > 255) return null
    n = n * 256 + part
  }
  return n
}

function parseGroups(str: string): number[] | null {
  if (str === '') return []
  const out: number[] = []
  for (const g of str.split(':')) {
    if (!GROUP_RE.test(g)) return null
    out.push(Number.parseInt(g, 16))
  }
  return out
}

/**
 * IPv6 文本 → 8 个 16 位组。支持 :: 压缩与末段内嵌 IPv4（::ffff:127.0.0.1）；
 * zone id（%eth0）先剥。非法返回 null。
 */
export function parseIpv6(input: string): number[] | null {
  let s = input
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  if (!s.includes(':')) return null

  // 末段内嵌 IPv4 → 占最后两组
  let tail: number[] = []
  const lastColon = s.lastIndexOf(':')
  const lastPart = lastColon >= 0 ? s.slice(lastColon + 1) : s
  if (lastPart.includes('.')) {
    const v4 = parseIpv4(lastPart)
    if (v4 === null) return null
    tail = [(v4 >>> 16) & 0xFFFF, v4 & 0xFFFF]
    s = s.slice(0, lastColon + 1)
  }
  const fill = 8 - tail.length

  const dbl = s.indexOf('::')
  if (dbl >= 0) {
    if (dbl !== s.lastIndexOf('::')) return null
    let right = s.slice(dbl + 2)
    if (tail.length && right.endsWith(':')) right = right.slice(0, -1)
    const head = parseGroups(s.slice(0, dbl))
    const rear = parseGroups(right)
    if (!head || !rear || head.length + rear.length >= fill) return null
    return [...head, ...Array<number>(fill - head.length - rear.length).fill(0), ...rear, ...tail]
  }
  if (tail.length && s.endsWith(':')) s = s.slice(0, -1)
  const groups = parseGroups(s)
  if (!groups || groups.length !== fill) return null
  return [...groups, ...tail]
}

export type ParsedIp = { v4: number } | { v6: number[] }

/** 地址文本 → 结构化；括号形态（[::1]）也接受。不是 IP 字面量返回 null。 */
export function parseIp(address: string): ParsedIp | null {
  const s = address.trim().replace(/^\[|\]$/g, '')
  const v4 = parseIpv4(s)
  if (v4 !== null) return { v4 }
  const v6 = parseIpv6(s)
  return v6 ? { v6 } : null
}

/** CIDR → [起始, 结束] 闭区间 */
function cidr(base: string, bits: number): [number, number] {
  const size = 2 ** (32 - bits)
  const lo = Math.floor(parseIpv4(base)! / size) * size
  return [lo, lo + size - 1]
}

/** 非公网 IPv4 段。224.0.0.0–255.255.255.255 = 组播 + 保留 + 广播 */
const RESERVED_V4: Array<[number, number]> = [
  cidr('0.0.0.0', 8), // 本网络
  cidr('10.0.0.0', 8), // 私有
  cidr('100.64.0.0', 10), // CGNAT
  cidr('127.0.0.0', 8), // 环回
  cidr('169.254.0.0', 16), // 链路本地
  cidr('172.16.0.0', 12), // 私有
  cidr('192.0.0.0', 24), // IETF 协议分配
  cidr('192.0.2.0', 24), // 文档示例
  cidr('192.88.99.0', 24), // 6to4 中继（已废弃）
  cidr('192.168.0.0', 16), // 私有
  cidr('198.51.100.0', 24), // 文档示例
  cidr('203.0.113.0', 24), // 文档示例
  cidr('224.0.0.0', 3),
]

export function classifyIpv4(n: number): IpVerdict {
  // 198.18.0.0/15（基准测试段）单独成一类：代理 TUN 的 fake-ip 恰好落在这里，
  // 命中时的提示与「内网地址」不同（解法是 --dns，不是换地址）
  if ((n & 0xFFFE0000) >>> 0 === 0xC6120000) return 'fake-ip'
  for (const [lo, hi] of RESERVED_V4) {
    if (n >= lo && n <= hi) return 'reserved'
  }
  return 'public'
}

export function classifyIpv6(g: number[]): IpVerdict {
  const zeros = (from: number, to: number) => g.slice(from, to).every(x => x === 0)
  const embedded = () => classifyIpv4(g[6] * 65536 + g[7])
  // IPv4 映射（::ffff:a.b.c.d）与已废弃的兼容地址（::a.b.c.d，含 :: 与 ::1）：按内嵌的 IPv4 判
  if (zeros(0, 5) && (g[5] === 0xFFFF || g[5] === 0)) return embedded()
  // NAT64（64:ff9b::/96）：同样按内嵌的 IPv4 判
  if (g[0] === 0x64 && g[1] === 0xFF9B && zeros(2, 6)) return embedded()
  // 全球单播目前只分配在 2000::/3 内；其余（ULA / 链路本地 / 站点本地 / 组播 / 丢弃段）一律非公网
  if ((g[0] & 0xE000) !== 0x2000) return 'reserved'
  // 2001::/23 IETF 协议分配（Teredo / 基准测试 / ORCHID）与 2001:db8::/32 文档段
  if (g[0] === 0x2001 && ((g[1] & 0xFE00) === 0 || g[1] === 0x0DB8)) return 'reserved'
  // 2002::/16：6to4，内嵌 IPv4，整体拒绝
  if (g[0] === 0x2002) return 'reserved'
  // 3fff::/20：文档示例
  if (g[0] === 0x3FFF && (g[1] & 0xF000) === 0) return 'reserved'
  return 'public'
}

/** 解析器返回的地址文本 → 判定；解析不了的文本按非公网处理（fail closed）。 */
export function classifyAddress(address: string): IpVerdict {
  const ip = parseIp(address)
  if (!ip) return 'reserved'
  return 'v4' in ip ? classifyIpv4(ip.v4) : classifyIpv6(ip.v6)
}

// ---------------------------------------------------------------------------
// 主机名 / URL 预检（工具层用；请求级 interceptor 复用同一判定）
// ---------------------------------------------------------------------------

export type HostCheck = { ok: true, host: string } | { ok: false, kind: HostBlockKind, message: string }

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

let activeClassify: ((address: string) => IpVerdict) | undefined

/** 当前已安装门禁所用的判定器（未安装 = 默认真实口径）。工具层预检必须用它：预检放行的与门禁放行的才是同一批。 */
export function activeClassifier(): (address: string) => IpVerdict {
  return activeClassify ?? classifyAddress
}

/**
 * 主机名字面量判定。域名（非 IP 字面量）在这里放行——连接时由 lookup 层按解析结果判。
 * classify 缺省取已安装门禁的判定器。
 */
export function checkHostname(rawHostname: string, classify: (address: string) => IpVerdict = activeClassifier()): HostCheck {
  const host = normalizeHost(rawHostname)
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return { ok: false, kind: 'name', message: `${host} 是本机主机名。${CLI_HINT}` }
  }
  if (!host) return { ok: false, kind: 'name', message: '主机名为空' }
  if (!parseIp(host)) return { ok: true, host }
  const verdict = classify(host)
  if (verdict === 'public') return { ok: true, host }
  const detail = verdict === 'fake-ip' ? `是 fake-ip 段地址（${FAKE_IP_RANGE}）` : '属于本机 / 内网 / 保留地址'
  return { ok: false, kind: 'address', message: `${host} ${detail}。${CLI_HINT}` }
}

/** URL 预检：协议 + 主机名字面量。只做字面量判定——域名解析在连接时由门禁兜住。 */
export function checkUrl(url: string, classify: (address: string) => IpVerdict = activeClassifier()): HostCheck {
  let u: URL
  try {
    u = new URL(url)
  }
  catch {
    return { ok: false, kind: 'scheme', message: 'URL 不合法' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, kind: 'scheme', message: `仅允许 http / https，收到：${u.protocol}` }
  }
  return checkHostname(u.hostname, classify)
}

// ---------------------------------------------------------------------------
// 门禁本体：请求级 interceptor + 连接级 lookup
// ---------------------------------------------------------------------------

export interface HostGateOptions {
  /** 内层解析器（--dns 时为 DoH lookup）；缺省系统解析 */
  lookup?: LookupFunction
  /** 地址判定（测试替身用：把回环当公网以走通真实链路）；缺省 classifyAddress */
  classify?: (address: string) => IpVerdict
  /** 豁免地址校验的主机名。只给 DoH 端点自身用：fake-ip 网络下它的系统解析结果必然落在保留段，
   *  不豁免则 --dns 永远起不来。端点地址来自命令行参数而非模型，豁免不构成绕过面。 */
  exemptHosts?: Iterable<string>
  /** 已启用 --dns：fake-ip 提示文案不同（解法不是「再加 --dns」） */
  dnsEnabled?: boolean
  /** 传输层响应体兜底（undici maxResponseSize，按线路字节计）。只兜「绕过 HttpClient 又没包 boundedFetch」
   *  的 fetch，不能代替精确上限（setMaxBodyBytes）：Node 的 fetch 把超限错误包成通用的连接中断、认不出来，
   *  且不计解压后的体积，HTTP/2 连接上不生效。缺省 DEFAULT_MAX_RESPONSE_BYTES。 */
  maxResponseBytes?: number
}

/** 传输层兜底的缺省值。大于 MCP_MAX_BODY_BYTES（node-fetch-client.ts），精确上限先于它触发。 */
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024

export interface HostGateHandle {
  /** 卸载（测试收尾用）；生产态随进程生命周期常驻 */
  destroy(): Promise<void>
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: any, family?: number) => void

export function createGatedLookup(opts: HostGateOptions): LookupFunction {
  const inner: LookupFunction = opts.lookup ?? (systemLookup as unknown as LookupFunction)
  const classify = opts.classify ?? classifyAddress
  const exempt = new Set(Array.from(opts.exemptHosts ?? [], h => normalizeHost(String(h))))
  return (hostname, options, callback) => {
    const cb = callback as LookupCallback
    const wantAll = !!(options as { all?: boolean } | undefined)?.all
    // 一律要全部地址：任何一个落在非公网段都拒绝，不给 Happy Eyeballs 逐个试的机会
    inner(hostname, { ...(options as Record<string, unknown> | undefined), all: true } as never, (err, address) => {
      // 解析失败原样透传：连接本来就不会发生，模型看到「域名解析失败」比「被拒绝」更准确
      if (err) return cb(err)
      const list: Array<{ address: string, family: number }> = Array.isArray(address)
        ? address.map(a => ({ address: String(a.address), family: Number(a.family) || 4 }))
        : address ? [{ address: String(address), family: 4 }] : []
      const host = normalizeHost(hostname)
      if (!exempt.has(host)) {
        // 空答案按解析失败处理（fail closed）
        if (!list.length) {
          return cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
        }
        for (const a of list) {
          const verdict = classify(a.address)
          if (verdict === 'public') continue
          const target = `${host} → ${a.address}`
          if (verdict === 'fake-ip') {
            return cb(new HostBlockedError('fake-ip', opts.dnsEnabled
              ? `域名 ${target} 仍是 fake-ip 地址（${FAKE_IP_RANGE}）：DoH 对它没有结果，回退到了被接管的系统解析。可换一个 --dns 端点，或改用 CLI（zplayer probe）`
              : `域名 ${target} 是 fake-ip 地址（${FAKE_IP_RANGE}）：本机 DNS 被代理 TUN 接管。请给 zplayer-mcp 加启动参数 --dns（DoH 解析真实地址）`))
          }
          return cb(new HostBlockedError('address', `域名 ${target} 解析到本机 / 内网 / 保留地址。${CLI_HINT}`))
        }
      }
      if (wantAll) return cb(null, list)
      return cb(null, list[0].address, list[0].family)
    })
  }
}

function createRequestGate(classify: (address: string) => IpVerdict): Dispatcher.DispatcherComposeInterceptor {
  return dispatch => (opts, handler) => {
    // fail closed：取不到 origin 就拒绝
    const raw = opts.origin
    const origin = typeof raw === 'string' ? raw : raw instanceof URL ? raw.href : ''
    const verdict = checkUrl(origin, classify)
    if (!verdict.ok) throw new HostBlockedError(verdict.kind, verdict.message)
    return dispatch(opts, handler)
  }
}

/** 进程级安装：之后进程内所有 fetch（含重定向的每一跳）都过门禁。幂等（重复调用以最后一次为准）。 */
export function installHostGate(opts: HostGateOptions = {}): HostGateHandle {
  const classify = opts.classify ?? classifyAddress
  const agent = new Agent({
    connect: { lookup: createGatedLookup({ ...opts, classify }) },
    maxResponseSize: opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
  })
  setGlobalDispatcher(agent.compose(createRequestGate(classify)))
  activeClassify = classify
  return { destroy: () => agent.destroy().then(() => undefined) }
}
