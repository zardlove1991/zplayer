// apps/cli/src/config/store.ts
// 配置与缓存根。测试经 ZPLAYER_CLI_CONFIG_DIR / ZPLAYER_CLI_CACHE_DIR 重定向，
// 绝不触碰真实用户目录。凭据优先级（spec §10.2）：env > 配置文件。
import { setPlatformStorage, type ComicSourceRule, type NovelSourceRule } from '@zplayer/shared/cli-kit'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SubscriptionEntry {
  id: string
  name: string
  url: string
  kind: 'auto' | 'tvbox' | 'm3u' | 'txt'
}

export interface WebdavConfig {
  endpoint: string
  remotePath: string
  username?: string
  password?: string
  syncPassword?: string
}

export interface CliConfig {
  subscriptions: SubscriptionEntry[]
  webdav?: WebdavConfig
}

export function configDir(): string {
  if (process.env.ZPLAYER_CLI_CONFIG_DIR) return process.env.ZPLAYER_CLI_CONFIG_DIR
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'zplayer-cli')
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'zplayer-cli')
}

export function cacheDir(): string {
  if (process.env.ZPLAYER_CLI_CACHE_DIR) return process.env.ZPLAYER_CLI_CACHE_DIR
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'zplayer-cli', 'cache')
  }
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'zplayer-cli')
}

const configPath = () => join(configDir(), 'config.json')

export function loadConfig(): CliConfig {
  const p = configPath()
  if (!existsSync(p)) return { subscriptions: [] }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    return {
      subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
      webdav: parsed.webdav,
    }
  }
  catch (err) {
    throw new Error(`配置文件不可读（${p}）：${err instanceof Error ? err.message : err}`)
  }
}

function fileMode(p: string): number {
  try {
    return statSync(p).mode & 0o777
  }
  catch {
    return 0o600
  }
}

export function saveConfig(cfg: CliConfig): void {
  mkdirSync(configDir(), { recursive: true })
  const p = configPath()
  const existed = existsSync(p)
  writeFileSync(p, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
  if (process.platform === 'win32') return
  if (!existed) {
    try { chmodSync(p, 0o600) }
    catch { /* 权限失败不阻塞写入 */ }
  }
  else if (fileMode(p) !== 0o600) {
    console.error(`[warn] 配置文件权限过宽（${fileMode(p).toString(8)}），建议 chmod 600 ${p}`)
  }
}

export function addSubscription(url: string, opts: { name?: string, kind?: SubscriptionEntry['kind'] } = {}): SubscriptionEntry {
  const cfg = loadConfig()
  const existing = cfg.subscriptions.find(s => s.url === url)
  if (existing) return existing
  const id = createHash('sha256').update(url).digest('hex').slice(0, 12)
  const entry: SubscriptionEntry = {
    id,
    name: opts.name?.trim() || id,
    url,
    kind: opts.kind ?? 'auto',
  }
  cfg.subscriptions.push(entry)
  saveConfig(cfg)
  return entry
}

export function removeSubscription(idOrUrl: string): boolean {
  const cfg = loadConfig()
  const before = cfg.subscriptions.length
  cfg.subscriptions = cfg.subscriptions.filter(s => s.id !== idOrUrl && s.url !== idOrUrl)
  if (cfg.subscriptions.length === before) return false
  saveConfig(cfg)
  return true
}

export interface ResolvedCredentials {
  webdavUsername?: string
  webdavPassword?: string
  syncPassword?: string
}

export function resolveCredentials(cfg: CliConfig): ResolvedCredentials {
  return {
    webdavUsername: process.env.ZPLAYER_WEBDAV_USERNAME ?? cfg.webdav?.username,
    webdavPassword: process.env.ZPLAYER_WEBDAV_PASSWORD ?? cfg.webdav?.password,
    syncPassword: process.env.ZPLAYER_SYNC_PASSWORD ?? cfg.webdav?.syncPassword,
  }
}

/** 订阅缓存文件：~/.cache/zplayer-cli/subscriptions/<sha256(url)>.json */
export function subscriptionCachePath(url: string): string {
  return join(cacheDir(), 'subscriptions', `${createHash('sha256').update(url).digest('hex')}.json`)
}

/** 桌面端片单缓存：桌面端没开时找片仍能搜。只存站点字段，不存凭据。 */
export interface CachedSite {
  id: string
  name: string
  url: string
  type: string
  enabled?: boolean
  ext?: unknown
}

export interface DesktopSitesCache {
  fetchedAt: number
  sites: CachedSite[]
}

const desktopSitesCachePath = () => join(cacheDir(), 'desktop-sites.json')

export function readDesktopSitesCache(): DesktopSitesCache | undefined {
  const p = desktopSitesCachePath()
  if (!existsSync(p)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as DesktopSitesCache
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !Array.isArray(parsed.sites)) return undefined
    return parsed
  }
  catch {
    return undefined
  }
}

export function writeDesktopSitesCache(sites: CachedSite[]): DesktopSitesCache {
  const cache: DesktopSitesCache = { fetchedAt: Date.now(), sites }
  mkdirSync(cacheDir(), { recursive: true })
  writeFileSync(desktopSitesCachePath(), `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
  return cache
}

/** 本机播放进度：H5 播放页上报，供「接着看」使用；只存本机，不进 MCP 出参。 */
export interface PlaybackProgress {
  siteId: string
  videoId: string
  epIndex: number
  position: number
  duration: number
  updatedAt: number
}

const playbackProgressPath = () => join(cacheDir(), 'playback-progress.json')

export function readPlaybackProgress(): Record<string, PlaybackProgress> {
  const p = playbackProgressPath()
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Record<string, PlaybackProgress>
  }
  catch {
    return {}
  }
}

export function savePlaybackProgress(progress: PlaybackProgress): void {
  const all = readPlaybackProgress()
  all[`${progress.siteId}|${progress.videoId}`] = progress
  mkdirSync(cacheDir(), { recursive: true })
  writeFileSync(playbackProgressPath(), `${JSON.stringify(all, null, 2)}\n`, 'utf8')
}

/** 追更清单（MCP 唯一写入面 track_title 的目标）：只存定位与上次集数，不存播放地址。 */
export interface WatchlistEntry {
  siteId: string
  videoId: string
  name: string
  lastEpisodes: number
  addedAt: number
  updatedAt: number
}

const watchlistPath = () => join(configDir(), 'watchlist.json')

export function readWatchlist(): WatchlistEntry[] {
  const p = watchlistPath()
  if (!existsSync(p)) return []
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))
    return Array.isArray(parsed) ? parsed as WatchlistEntry[] : []
  }
  catch {
    return []
  }
}

export function upsertWatchlist(entry: Omit<WatchlistEntry, 'addedAt' | 'updatedAt'>): WatchlistEntry {
  const list = readWatchlist()
  const existing = list.find(e => e.siteId === entry.siteId && e.videoId === entry.videoId)
  if (existing) {
    existing.name = entry.name
    existing.updatedAt = Date.now()
    writeFileSync(watchlistPath(), `${JSON.stringify(list, null, 2)}\n`, 'utf8')
    return existing
  }
  const created: WatchlistEntry = { ...entry, addedAt: Date.now(), updatedAt: Date.now() }
  list.push(created)
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(watchlistPath(), `${JSON.stringify(list, null, 2)}\n`, 'utf8')
  return created
}

export function removeWatchlist(siteId: string, videoId: string): boolean {
  const list = readWatchlist()
  const next = list.filter(e => !(e.siteId === siteId && e.videoId === videoId))
  if (next.length === list.length) return false
  writeFileSync(watchlistPath(), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return true
}

/** 助手接口 token：只存本机，POSIX 下 0600；撤销即删文件。 */
const assistantTokenPath = () => join(configDir(), 'assistant-token.json')

export function readAssistantToken(): string | null {
  const p = assistantTokenPath()
  if (!existsSync(p)) return null
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as { token?: string }
    return typeof parsed.token === 'string' && parsed.token ? parsed.token : null
  }
  catch {
    return null
  }
}

export function saveAssistantToken(token: string): void {
  mkdirSync(configDir(), { recursive: true })
  const p = assistantTokenPath()
  writeFileSync(p, `${JSON.stringify({ token }, null, 2)}\n`, 'utf8')
  if (process.platform !== 'win32') {
    try { chmodSync(p, 0o600) }
    catch { /* 权限失败不阻塞配对 */ }
  }
}

export function clearAssistantToken(): void {
  const p = assistantTokenPath()
  if (existsSync(p)) rmSync(p, { force: true })
}

// ─── 读物规则（小说 / 漫画共用） ──
// 规则可能含 cookies：单独文件落盘、POSIX 0600；出参永不回规则全文。
// 小说与漫画只差规则类型和文件名，读写 / LWW 去重 / 移除只有这一份实现。

interface RuleLike {
  name: string
  origin: string
  updatedAt?: number
}

export interface RulesImportResult {
  /** 实际写入条数（新增 + 内容变化的更新） */
  written: number
  added: number
  updated: number
  /** 因 LWW 更旧 / 内容未变而跳过的条数 */
  skipped: number
  total: number
}

function readRules<T extends RuleLike>(path: string): T[] {
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(parsed) ? parsed as T[] : []
  }
  catch {
    return []
  }
}

function writeRules<T extends RuleLike>(rules: T[], path: string): void {
  mkdirSync(configDir(), { recursive: true })
  const existed = existsSync(path)
  writeFileSync(path, `${JSON.stringify(rules, null, 2)}\n`, 'utf8')
  if (process.platform === 'win32') return
  if (!existed || fileMode(path) !== 0o600) {
    try { chmodSync(path, 0o600) }
    catch { /* 权限失败不阻塞写入（与 saveConfig 同口径） */ }
  }
}

/**
 * 按 origin + LWW（updatedAt）合并导入规则，与桌面端 store 的 importRules 同一口径：
 * 同 origin 不早于现有规则则整体替换；无 updatedAt 且内容未变则跳过（避免重复导入被误判为新增）。
 * 始终给落盘规则补 updatedAt，保证后续 LWW 可比较。
 */
function importRules<T extends RuleLike>(path: string, incoming: readonly T[]): RulesImportResult {
  const rules = readRules<T>(path)
  let added = 0
  let updated = 0
  let skipped = 0
  for (const raw of incoming || []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name || typeof raw.origin !== 'string' || !raw.origin) {
      skipped++
      continue
    }
    const incomingAt = raw.updatedAt || Date.now()
    const idx = rules.findIndex(r => r.origin === raw.origin)
    if (idx > -1) {
      const existingAt = rules[idx].updatedAt || 0
      if (incomingAt < existingAt) { skipped++; continue }
      const existing = { ...rules[idx] }
      delete existing.updatedAt
      const next = { ...raw }
      delete next.updatedAt
      if (JSON.stringify(existing) === JSON.stringify(next)) { skipped++; continue }
      rules[idx] = { ...raw, updatedAt: incomingAt }
      updated++
      continue
    }
    rules.push({ ...raw, updatedAt: incomingAt })
    added++
  }
  writeRules(rules, path)
  return { written: added + updated, added, updated, skipped, total: rules.length }
}

function removeRule(path: string, origin: string): boolean {
  const rules = readRules(path)
  const next = rules.filter(r => r.origin !== origin)
  if (next.length === rules.length) return false
  writeRules(next, path)
  return true
}

// ─── 小说书源规则 ──

const novelRulesPath = () => join(configDir(), 'novel-rules.json')
export type NovelRulesImportResult = RulesImportResult

/** 读取本机导入的小说书源规则；文件缺失 / 损坏按空清单处理，不阻塞找书。 */
export function readNovelRules(): NovelSourceRule[] {
  return readRules<NovelSourceRule>(novelRulesPath())
}

export function importNovelRules(incoming: readonly NovelSourceRule[]): NovelRulesImportResult {
  return importRules(novelRulesPath(), incoming)
}

export function removeNovelRule(origin: string): boolean {
  return removeRule(novelRulesPath(), origin)
}

// ─── 漫画源规则 ──

const comicRulesPath = () => join(configDir(), 'comic-rules.json')
export type ComicRulesImportResult = RulesImportResult

/** 读取本机导入的漫画源规则；文件缺失 / 损坏按空清单处理，不阻塞找漫画。 */
export function readComicRules(): ComicSourceRule[] {
  return readRules<ComicSourceRule>(comicRulesPath())
}

export function importComicRules(incoming: readonly ComicSourceRule[]): ComicRulesImportResult {
  return importRules(comicRulesPath(), incoming)
}

export function removeComicRule(origin: string): boolean {
  return removeRule(comicRulesPath(), origin)
}

/** 把 shared 的平台存储接到 CLI 配置目录（网易 deviceId 等纯模块需要跨会话稳定）。 */
const platformStoragePath = () => join(configDir(), 'platform-storage.json')

export function installNodePlatformStorage(): void {
  const read = (): Record<string, unknown> => {
    const p = platformStoragePath()
    if (!existsSync(p)) return {}
    try { return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown> }
    catch { return {} }
  }
  setPlatformStorage({
    getSync: <T>(key: string) => read()[key] as T ?? null,
    setSync: (key: string, value: unknown) => {
      const all = read()
      all[key] = value
      mkdirSync(configDir(), { recursive: true })
      writeFileSync(platformStoragePath(), `${JSON.stringify(all, null, 2)}\n`, 'utf8')
    },
    removeSync: (key: string) => {
      const all = read()
      delete all[key]
      writeFileSync(platformStoragePath(), `${JSON.stringify(all, null, 2)}\n`, 'utf8')
    },
  })
}
