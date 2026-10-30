// ========== DoH 解析服务（桌面端网络层，2026-10-28） ==========
// 背景：部分采集站域名在污染网络下被系统解析器替换成拦截 IP（80 端口 301 到 js96110
// 反诈页、443 refused），同一域名的真实 IP 全部正常——浏览器能开是因为 Chrome Secure DNS
// 走 DoH，Electron 渲染层 / Node fetch 都走系统解析所以打不开。CLI 端已实现同款（CLI
// src/platform/doh.ts，2026-10-28 实测 doh.pub 返回完整真实 A 记录，dns.alidns.com 也污染）。
//
// 生效路径（配置只在启动时读一次，改完重启生效）：
//   主进程 Node fetch（undici）：setGlobalDispatcher 挂自定义 lookup，覆盖 main.js /
//   cache-downloader / share-server 等所有 global fetch；ipc-fetch-service 的 per-request
//   dispatcher 会绕过 global，需经 getDohConnectOptions() 合并进 connect 选项。
//   渲染层 fetch 走 Chromium network service——曾试过 app.commandLine.appendSwitch
//   （dns-over-https-mode/templates）让 Chromium 层直接 DoH，实测（Electron 40）三模式
//   net.fetch 全部照样拿污染 IP，开关是空操作——所以渲染层不走这里，而是 src/api/http.ts
//   在 web fetch 网络失败时经 zplayer:fetch 降级主进程重试一次（主进程带 DoH）。
//
// lookup 只产 IPv4——undici 默认 IPv6 优先，本机坏 IPv6 时 fetch failed
// （drpy-gateway.js 弃 Node fetch 改 curl 的同一坑）。
//
// 安全面：配置只是"换个 DNS 服务器解析"，不改变 IPC 白名单 / scheme 校验等任何信任边界；
// endpoint 仅接受 https URL（明文 DNS over HTTP 无意义且可被同网络篡改）。
import { lookup as systemLookup } from 'node:dns'
import { createRequire } from 'node:module'
import fs from 'fs'
import path from 'path'
import { app, ipcMain } from 'electron'

export const DEFAULT_DOH_ENDPOINT = 'https://doh.pub/dns-query'

// ========== 纯函数（vitest 直测，无 Electron 依赖） ==========

/** 配置文件口径：缺文件 = 默认启用 doh.pub（污染网络开箱可用；网络干净时 DoH 答案同样正确）。 */
export const DEFAULT_DOH_CONFIG = { enabled: true, endpoint: DEFAULT_DOH_ENDPOINT }

/** 解析并校验 doh-config.json 原文；非法输入回落默认值（配置坏了不能把网络层搞挂）。 */
export function parseDohConfig(raw) {
  if (raw == null) return { ...DEFAULT_DOH_CONFIG }
  try {
    const parsed = JSON.parse(raw)
    const enabled = typeof parsed?.enabled === 'boolean' ? parsed.enabled : DEFAULT_DOH_CONFIG.enabled
    let endpoint = DEFAULT_DOH_ENDPOINT
    if (typeof parsed?.endpoint === 'string' && parsed.endpoint.trim()) {
      const u = new URL(parsed.endpoint.trim())
      if (u.protocol === 'https:') endpoint = u.origin + u.pathname
    }
    return { enabled, endpoint }
  }
  catch {
    return { ...DEFAULT_DOH_CONFIG }
  }
}

export function serializeDohConfig(config) {
  const parsed = parseDohConfig(JSON.stringify(config))
  return JSON.stringify({ enabled: parsed.enabled, endpoint: parsed.endpoint }, null, 2) + '\n'
}

/** DoH JSON 应答（application/dns-json，doh.pub / alidns / dns.google 通用）。 */
function isIpv4(v) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v)
  return !!m && m.slice(1).every(part => Number(part) <= 255)
}

/**
 * DoH 解析 hostname 的全部 IPv4（去重保序，TTL 30s~5min 缓存）。
 * 网络错误 / 非 200 / 空答案 → 返回 []（调用方回退系统解析），不抛。
 */
export async function resolveHostIps(hostname, endpoint = DEFAULT_DOH_ENDPOINT, opts = {}) {
  const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}name=${encodeURIComponent(hostname)}&type=A`
  try {
    const resp = await fetch(url, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    })
    if (!resp.ok) return []
    const body = await resp.json()
    if (body.Status !== undefined && body.Status !== 0) return []
    const answers = Array.isArray(body.Answer) ? body.Answer : []
    const ips = []
    for (const a of answers) {
      // type 1 = A；CNAME(5) / AAAA(28) 跳过（见文件头：undici IPv6 优先坑，只产 IPv4）
      if (a.type !== 1 || typeof a.data !== 'string' || !isIpv4(a.data)) continue
      if (!ips.includes(a.data)) ips.push(a.data)
    }
    return ips
  }
  catch {
    return []
  }
}

/**
 * net.lookup 兼容函数：DoH 有答案 → 返回（options.all 时给全部，Happy Eyeballs 逐个尝试，
 * 拦截 IP 连不上自动落到真实 IP）；无答案 / 出错 → 系统解析兜底。
 */
export function createDohLookup(endpoint = DEFAULT_DOH_ENDPOINT, opts = {}) {
  const cache = new Map()
  const dohHost = new URL(endpoint).hostname.toLowerCase()
  const deliver = (hostname, options, callback, ips) => {
    if (!ips || !ips.length) {
      opts.log?.(`[doh] ${hostname} 无结果，回退系统解析`)
      systemLookup(hostname, options, callback)
      return
    }
    opts.log?.(`[doh] ${hostname} → ${ips.join(', ')}`)
    if (options?.all) callback(null, ips.map(address => ({ address, family: 4 })))
    else callback(null, ips[0], 4)
  }
  const lookup = (hostname, options, callback) => {
    const host = String(hostname).toLowerCase()
    // DoH 端点自身必须走系统解析：否则查它的 A 记录时又调自己，递归
    if (host === dohHost) {
      systemLookup(hostname, options, callback)
      return
    }
    const hit = cache.get(host)
    if (hit && hit.expiresAt > Date.now()) {
      deliver(hostname, options, callback, hit.ips)
      return
    }
    resolveHostIps(hostname, endpoint, opts).then((ips) => {
      if (ips.length) cache.set(host, { ips, expiresAt: Date.now() + 60_000 })
      deliver(hostname, options, callback, ips)
    }).catch(() => systemLookup(hostname, options, callback))
  }
  return lookup
}

// ========== Electron 胶水（initDohService；模块顶层不可触碰 electron API） ==========

const _rq = createRequire(import.meta.url)

function dohConfigFile() {
  return path.join(app.getPath('userData'), 'doh-config.json')
}

function readDohConfigFromDisk() {
  try {
    return parseDohConfig(fs.readFileSync(dohConfigFile(), 'utf8'))
  }
  catch {
    return { ...DEFAULT_DOH_CONFIG }
  }
}

let currentConfig = { ...DEFAULT_DOH_CONFIG }
let dispatcherInstalled = false

/** 主进程 undici global dispatcher（ipc-fetch-service 等 per-request dispatcher 场景走 getDohConnectOptions 合并）。 */
function installDohDispatcher(endpoint) {
  if (dispatcherInstalled) return
  dispatcherInstalled = true
  const { Agent, setGlobalDispatcher } = _rq('undici')
  setGlobalDispatcher(new Agent({ connect: { lookup: createDohLookup(endpoint) } }))
  console.log('[doh] Node fetch dispatcher 已挂 DoH lookup:', endpoint)
}

/** per-request Agent 合并用：未启用返回 null（调用方保持原 connect 选项不变）。
 *  lookup 按 endpoint 缓存复用：每次新建会让 global dispatcher 与宽松证书 per-request
 *  dispatcher 各持独立 DoH 缓存（同一主机重复查询、重复延迟）。配置随 zplayer:doh:set
 *  更新（needsRestart 提示），endpoint 变了才重建。 */
let cachedLookup = null
export function getDohConnectOptions() {
  if (!currentConfig.enabled || !dispatcherInstalled) return null
  if (!cachedLookup || cachedLookup.endpoint !== currentConfig.endpoint) {
    cachedLookup = { endpoint: currentConfig.endpoint, lookup: createDohLookup(currentConfig.endpoint) }
  }
  return { lookup: cachedLookup.lookup }
}

/** 渲染层降级重试的开关面：zplayer:doh:get 消费，未初始化时按禁用处理。 */
export function getDohConfig() {
  return { ...currentConfig, active: currentConfig.enabled && dispatcherInstalled }
}

/** 启动装配：main.js 模块顶层调用。幂等保护：重复调用直接 return。 */
export function initDohService() {
  if (initDohService._done) return
  initDohService._done = true
  currentConfig = readDohConfigFromDisk()

  if (currentConfig.enabled) {
    installDohDispatcher(currentConfig.endpoint)
    console.log('[doh] enabled:', JSON.stringify(currentConfig))
  }
  else {
    console.log('[doh] disabled by config')
  }

  ipcMain.handle('zplayer:doh:get', () => getDohConfig())

  // 配置只在启动时读（undici dispatcher 是启动期装配），保存后提示用户重启
  ipcMain.handle('zplayer:doh:set', async (_event, config) => {
    const next = parseDohConfig(JSON.stringify(config ?? {}))
    const file = dohConfigFile()
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(file, serializeDohConfig(next), 'utf8')
    currentConfig = next
    return { ok: true, config: next, needsRestart: true }
  })
}
