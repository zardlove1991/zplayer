// 桌面源一键同步执行器（SW 上下文跑，被 background onMessage 分派；options/overlay 两入口共用）。
// 链路：并发探测本机端口窗口 → 认 service 标识 → GET /api/sites → mapDesktopSitesPayload
// → saveDesktopSites 整层替换（桌面删除可传播；本地层 zplayer:sites 永不触碰）。
// 端口窗口/服务标识等契约常量单一事实源在 @zplayer/shared/extension-bridge/contracts
//（与桌面服务侧共享，改动即两端同见）；安全姿态（127.0.0.1 / PNA 头）见桥服务注释。
import { BRIDGE_PORT_BASE, BRIDGE_PORT_SPAN, BRIDGE_SERVICE_ID } from '@zplayer/shared/extension-bridge/contracts'
import { mapDesktopSitesPayload, saveDesktopSites } from './sites'

/** 单口探测超时：本机回环 RTT 微秒级，1.5s 只兜端口被防火墙静默丢包的形态 */
const PROBE_TIMEOUT_MS = 1500

export interface DesktopSyncResult {
  count: number
  skipped: { name: string, reason: string }[]
  syncedAt: number
}

interface BridgeHealth {
  ok?: boolean
  service?: string
  sites?: number
}

async function fetchJson(url: string, timeoutMs: number): Promise<{ status: number, body: unknown } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(url, { signal: controller.signal })
    let body: unknown = null
    try {
      body = await resp.json()
    }
    catch { /* 非 JSON（别的服务占了口）当无效 */ }
    return { status: resp.status, body }
  }
  catch {
    return null // 连接拒绝/超时/非 HTTP——端口窗口内常态
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * 探测桌面端桥服务基址：窗口内 20 口并发打 /health，认 service 标识防误认
 * （窗口被其它 localhost 服务占用时不认）。命中返回 http://127.0.0.1:<port>，否则 null。
 */
export async function probeDesktopBridge(): Promise<string | null> {
  const probes = Array.from({ length: BRIDGE_PORT_SPAN }, (_, i) => BRIDGE_PORT_BASE + i).map(async (port) => {
    const r = await fetchJson(`http://127.0.0.1:${port}/health`, PROBE_TIMEOUT_MS)
    if (!r || r.status !== 200) return null
    const body = (r.body && typeof r.body === 'object' ? r.body : {}) as BridgeHealth
    return body.service === BRIDGE_SERVICE_ID ? `http://127.0.0.1:${port}` : null
  })
  for (const base of await Promise.all(probes)) {
    if (base) return base
  }
  return null
}

/**
 * 全链路同步。桌面端未运行/桥未就绪 → 抛「桌面端未运行」语义错误（调用方如实显示）。
 * 桌面端没有任何可收的源（全被 skip）不视为错误——count=0 + skipped 原因如实回。
 */
export async function syncDesktopSites(): Promise<DesktopSyncResult> {
  const base = await probeDesktopBridge()
  if (!base) {
    // 桥服务带 PNA 同意头后 Chrome 155/156 实测可通（win-cdp-sync-probe.mts 真链路验证）；
    // 探测仍失败 = 桌面端没开 / 旧版桌面（无 PNA 头）/ 个别 Chrome 版本的本机访问限制。
    throw new Error('未接通桌面端（确认桌面端已运行且为最新版后重试；仍失败可用桌面端 设置→浏览器插件→复制源清单，到源管理粘贴导入）')
  }
  const r = await fetchJson(`${base}/api/sites`, 5000)
  if (!r || r.status !== 200) {
    throw new Error(`桌面端同步服务响应异常（HTTP ${r ? r.status : 0}）`)
  }
  const payload = (r.body && typeof r.body === 'object' ? r.body : {}) as { sites?: unknown }
  const { sites, skipped } = mapDesktopSitesPayload(payload.sites)
  const syncedAt = Date.now()
  await saveDesktopSites(sites, syncedAt)
  return { count: sites.length, skipped, syncedAt }
}
