// packages/desktop-ui/src/utils/webdav.ts
// desktop 端 WebDAV 客户端 + SyncTransport 实现。
// 优先走主进程 zplayer:fetch（Node fetch，无 CORS/预检限制）；
// legacy 服务不可用时（如纯浏览器调试 dev server）降级渲染层 fetch。

import type { GitHubConfig, WebDAVConfig } from '@zplayer/shared/core'
import { createGistTransport, scheduleSync, StorageQuotaExceededError, type SyncBackendConfig, type SyncTransport } from '@zplayer/shared/sync'
import { useSettingStore } from '@zplayer/shared/video'
import { getDesktopPlatform } from '@/platform/current'
import { DesktopPlatformError } from '@/platform/types'

/** UTF-8 安全 base64（btoa 只接受 Latin-1，中文账号/密码会抛错）。 */
function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

/** Basic Auth header。 */
export function basicAuth(config: WebDAVConfig): string {
  return `Basic ${utf8ToBase64(`${config.username}:${config.password}`)}`
}

/** 拼完整请求 URL：base + remotePath（中文不编码）+ encodeURIComponent(filename)。 */
export function buildWebDAVUrl(config: WebDAVConfig, filename: string): string {
  return `${config.url}${config.remotePath}/${encodeURIComponent(filename)}`
}

interface RawResponse {
  statusCode: number
  data: any
  /** 条件请求用：服务端 ETag / Date 响应头（主进程或 fetch 透传，可能为 null） */
  etag?: string | null
  date?: string | null
  /** 重定向后的最终 URL（列目录解析相对 href 用；老版本主进程可能不返回） */
  finalUrl?: string | null
}

/**
 * WebDAV 请求统一入口。
 * legacyServices（Electron）：走主进程 zplayer:fetch（Node fetch，无 CORS/预检限制；
 * 否则坚果云等 WebDAV 服务会拒绝渲染层 Chromium 的 OPTIONS 预检）——P2 起通道原样保留。
 * 其他平台（Tauri）：走 platform.network.request（Rust fetch，同样无 CORS/预检），
 * DesktopPlatformError = 请求真失败不降级（避免双请求）；纯浏览器（无桥）降级渲染层 fetch。
 */
async function webdavRequest(opts: {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  timeout?: number
}): Promise<RawResponse> {
  if (getDesktopPlatform().capabilities.legacyServices) {
    return (await getDesktopPlatform().legacy.invoke('zplayer:fetch', {
      url: opts.url,
      method: opts.method,
      headers: opts.headers,
      body: opts.body,
      timeout: opts.timeout || 12000,
    })) as RawResponse
  }

  try {
    return (await getDesktopPlatform().network.request({
      url: opts.url,
      method: opts.method,
      headers: opts.headers,
      data: opts.body,
      timeout: opts.timeout || 12000,
    })) as RawResponse
  }
  catch (err) {
    // forceNetworkBridge 壳（Tauri）抛 DPE = 请求真失败，不降级（避免双请求）；
    // Electron 纯浏览器场景：适配器把「preload 未就绪」也包成 DPE，但 forceNetworkBridge=false
    // → 按无桥处理，降级渲染层 fetch（审核 R1-P1：判据必须按桥能力而非错误类型）
    if (err instanceof DesktopPlatformError && getDesktopPlatform().capabilities?.forceNetworkBridge === true) throw err
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeout || 12000)
  try {
    const resp = await fetch(opts.url, {
      method: opts.method,
      headers: opts.headers,
      body: opts.body,
      signal: controller.signal,
    })
    const contentType = resp.headers.get('content-type') || ''
    const data = contentType.includes('application/json')
      ? await resp.json()
      : await resp.text()
    return {
      statusCode: resp.status,
      data,
      etag: resp.headers.get('etag'),
      date: resp.headers.get('date'),
      finalUrl: resp.url,
    }
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * 测试 WebDAV 连接（OPTIONS）。成功 true，失败抛 Error。
 */
export async function testWebDAV(config: WebDAVConfig): Promise<boolean> {
  if (!config.url) throw new Error('请填写 WebDAV 地址')

  const target = `${config.url}${config.remotePath}`
  let resp: RawResponse
  try {
    resp = await webdavRequest({
      url: target,
      method: 'OPTIONS',
      headers: { Authorization: basicAuth(config) },
      timeout: 10000,
    })
  } catch (err) {
    throw new Error(`无法连接：${(err as Error).message}`)
  }

  if (resp.statusCode >= 200 && resp.statusCode < 300) return true
  if (resp.statusCode === 401) throw new Error('账号或密码错误')
  if (resp.statusCode === 403) throw new Error('无访问权限')
  throw new Error(`连接失败 HTTP ${resp.statusCode}`)
}

/**
 * 上次见到的远程文件 ETag，按「服务器+目录+文件名」分桶（会话级，重启即失效退化为全量 GET）。
 * GET 带 If-None-Match → 服务端未变回 304 无 body，省掉重复下载（坚果云下载额度 3GB/月）。
 * 校验器是服务端发的 opaque token，无本地时钟偏差问题；
 * 换账号/换目录后旧 ETag 必然 mismatch → 200 全量，天然自愈无需失效逻辑。
 * 按文件分桶的原因：同步快照与聚合插件 bundle 是两个资源，共用一个槽会互相串号
 * （拿 A 文件的 ETag 去问 B 文件 → 永远 miss，304 省流失效）。
 */
const lastRemoteETags = new Map<string, string>()

function rememberRemoteETag(url: string, resp: RawResponse): void {
  lastRemoteETags.set(url, resp.etag || '')
}

/** PUT 上传文本（JSON 快照）。成功 true，失败抛 Error。 */
export async function putWebDAVText(
  config: WebDAVConfig,
  filename: string,
  content: string,
): Promise<boolean> {
  const url = buildWebDAVUrl(config, filename)
  let resp: RawResponse
  try {
    resp = await webdavRequest({
      url,
      method: 'PUT',
      headers: {
        Authorization: basicAuth(config),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: content,
      timeout: 15000,
    })
  } catch (err) {
    throw new Error(`上传请求失败：${(err as Error).message}`)
  }

  if (resp.statusCode === 200 || resp.statusCode === 201 || resp.statusCode === 204) {
    // PUT 后远端内容已变：用新 ETag 更新（服务端若不返回则清空，下次 GET 全量校准）
    rememberRemoteETag(url, resp)
    return true
  }
  if (resp.statusCode === 401) throw new Error('账号或密码错误')
  if (resp.statusCode === 507) throw new StorageQuotaExceededError()
  if (resp.statusCode === 403) {
    // 区分「无权限」vs「配额已满」。坚果云免费版限每月上传流量 1GB，超了返回 403，
    // body 文案是中文（流量/空间/容量类），英文关键词兜底其他 WebDAV 服务。
    const bodyText = typeof resp.data === 'string'
      ? resp.data
      : (resp.data ? JSON.stringify(resp.data) : '')
    if (/quota|storage|space|流量|空间|容量|已满|用完/i.test(bodyText)) {
      throw new StorageQuotaExceededError()
    }
    throw new Error('无写入权限')
  }
  throw new Error(`上传失败 HTTP ${resp.statusCode}`)
}

/**
 * GET 下载文本（JSON 快照 / 聚合插件 bundle）。
 * 返回内容字符串；文件不存在返回 null；**304 未变返回 ''** ——
 * 两者都 falsy，既有「无数据」调用方行为不变；插件轮询路径据此区分
 * （null = 缺文件需报错，'' = 无变化静默跳过）。
 */
export async function getWebDAVText(
  config: WebDAVConfig,
  filename: string,
  opts: { fresh?: boolean } = {},
): Promise<string | null> {
  const url = buildWebDAVUrl(config, filename)
  const headers: Record<string, string> = { Authorization: basicAuth(config) }
  // fresh（「仅下载」恢复）必须全量：绕过条件请求，否则 304 会被误判为"远程没有快照"
  const cached = lastRemoteETags.get(url) || ''
  if (cached && !opts.fresh) headers['If-None-Match'] = cached

  let resp: RawResponse
  try {
    resp = await webdavRequest({
      url,
      method: 'GET',
      headers,
      timeout: 15000,
    })
  } catch (err) {
    // 网络/超时/DNS 错误不能当成"远程没有文件"，否则双向同步会用本地快照覆盖远程。
    throw new Error(`下载请求失败：${(err as Error).message}`)
  }

  // 304 = 远端与上次一致（ETag 校验器命中）。返回 ''（而非 null）：
  // 插件轮询路径借此区分「未变化」（静默跳过）与「缺文件」（报错）
  if (resp.statusCode === 304) return ''
  if (resp.statusCode === 200) {
    rememberRemoteETag(url, resp)
    return typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data)
  }
  if (resp.statusCode === 404) return null
  if (resp.statusCode === 401) throw new Error('账号或密码错误')
  throw new Error(`下载失败 HTTP ${resp.statusCode}`)
}

/** MKCOL 创建远程目录（幂等：已存在时 405 视作成功）。 */
export async function ensureWebDAVDir(config: WebDAVConfig): Promise<void> {
  const target = `${config.url}${config.remotePath}`
  let resp: RawResponse
  try {
    resp = await webdavRequest({
      url: target,
      method: 'MKCOL',
      headers: { Authorization: basicAuth(config) },
      timeout: 10000,
    })
  } catch (err) {
    throw new Error(`创建远程目录失败：${(err as Error).message}`)
  }
  if (resp.statusCode === 201 || resp.statusCode === 405) return
  if (resp.statusCode === 401) throw new Error('账号或密码错误')
  // 其他非致命错误不抛出，让后续 PUT 自己报错
}

/** 创建 desktop 端 WebDAV SyncTransport 实现，适配 shared/sync 的 useSync。 */
export function createWebDAVTransport(): SyncTransport {
  // SyncTransport 接口已放宽为 SyncBackendConfig 联合；本工厂只产 WebDAV 后端，入口收窄安全
  const narrow = (config: SyncBackendConfig): WebDAVConfig => config as WebDAVConfig
  return {
    testConnection: (config) => testWebDAV(narrow(config)),
    upload: async (config, filename, content) => {
      await putWebDAVText(narrow(config), filename, content)
    },
    download: (config, filename, opts) => getWebDAVText(narrow(config), filename, opts),
    ensureDir: (config) => ensureWebDAVDir(narrow(config)),
  }
}

/**
 * 按当前同步后端设置取 transport。全桌面同步触发点（scheduleDataSync 的 ~40 个调用方、
 * App.vue 启动自动同步、Settings 手动同步）都经此分发，切换后端只动 setting store。
 */
export function createSyncTransport(): SyncTransport {
  const settingStore = useSettingStore()
  return settingStore.syncBackend === 'gist' ? createGistTransport() : createWebDAVTransport()
}

/** 关键操作后的延迟同步入口：防抖合并 + 串行双向同步（见 shared useSync.scheduleSync）。 */
export function scheduleDataSync(): void {
  scheduleSync(createSyncTransport())
}

const SYNC_CONFIG_FALLBACK_KEY = 'zplayer:webdav-config'

/**
 * 把 WebDAV 配置写入主进程 userData 文件（不随 localStorage 清空丢失）。
 * 清空站点数据/应用缓存后，启动时仍可据此自动同步恢复。
 */
/** WebDAV 目录条目（媒体库浏览用） */
export interface WebDAVDirEntry {
  /** 相对目录的路径（/开头，已解码），目录以 / 结尾 */
  href: string
  name: string
  isDir: boolean
  size?: number
}

/**
 * PROPFIND 列目录（Depth:1）。XML 解析安全前置：含 DOCTYPE 声明直接拒绝
 * （内部实体/billion-laughs 防护，2026-09-29 Mimosa 约束），再用 DOMParser
 * 常规解析（DOMParser 不解析外部实体）。
 */
export async function listWebDAVDir(config: WebDAVConfig, dirPath = ''): Promise<WebDAVDirEntry[]> {
  const base = config.url.replace(/\/+$/, '')
  const target = `${base}${config.remotePath}${dirPath}`
  const requestUrl = target.endsWith('/') ? target : `${target}/`
  const reqOpts = {
    method: 'PROPFIND',
    headers: {
      Authorization: basicAuth(config),
      Depth: '1',
      'Content-Type': 'application/xml',
    },
    body: '<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:resourcetype/><D:getcontentlength/></D:prop></D:propfind>',
    timeout: 15000,
  }
  let res = await webdavRequest({ url: requestUrl, ...reqOpts })
  let usedUrl = requestUrl
  // 部分 NAS（实测极空间）对集合路径末尾斜杠敏感：带斜杠 404、不带才认。
  // 只在子目录 404 时换一种写法重试一次，根目录不折腾。
  if (res.statusCode === 404) {
    let pathname = ''
    try { pathname = new URL(requestUrl).pathname } catch { /* 忽略 */ }
    const alt = requestUrl.replace(/\/+$/, '')
    if (pathname && pathname !== '/' && alt !== requestUrl) {
      usedUrl = alt
      res = await webdavRequest({ url: alt, ...reqOpts })
    }
  }
  if (res.statusCode === 401) throw new Error('WebDAV 认证失败（401），请检查账号密码')
  if (res.statusCode >= 400) {
    // 带上路径，方便判断是根目录还是子目录拼错（不涉及凭据）
    let pathname = ''
    try { pathname = new URL(target).pathname } catch { /* 忽略 */ }
    throw new Error(`WebDAV 目录读取失败：HTTP ${res.statusCode}${pathname ? `（${pathname}）` : ''}`)
  }
  const xml = String(res.data ?? '')
  if (/<!DOCTYPE/i.test(xml)) throw new Error('WebDAV 响应含 DOCTYPE 声明，已拒绝解析')

  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  const norm = (s: string) => s.replace(/\/+$/, '') // 不同服务器回带/不带尾斜杠，比较前统一去掉
  // href 可能是绝对 URL / 服务器绝对路径 / 相对路径（RFC 4918 都允许），统一按
  // 「服务端实际响应的 URL」解析（重定向后以 finalUrl 为准），再剥掉账号 URL 自带的
  // 路径前缀：条目 href 一律相对账号 URL，调用方直接拿去拼下一层。
  // 之前把 href 直接当账号相对路径用，导致两种「根目录能列、点进去 404」：
  //   a) 账号地址自带路径（坚果云 /dav/）时一级目录被拼成 /dav/dav/…
  //   b) 服务端回相对 href（download/）时集合前缀丢失，PROPFIND 打到 /download
  const resolveBase = res.finalUrl || usedUrl
  const selfPath = pathnameOf(resolveBase)
  const accountPath = pathnameOf(config.url)
  const responses = [...doc.getElementsByTagName('*')].filter(el => el.localName === 'response')
  const entries: WebDAVDirEntry[] = []
  for (const r of responses) {
    const hrefEl = [...r.children].find(c => c.localName === 'href')
    if (!hrefEl) continue
    const rawHref = hrefEl.textContent ?? ''
    const decoded = hrefToPath(rawHref, resolveBase)
    // 跳过目录本身（Depth:1 会回含自身）；按实际响应 URL 比较，无尾斜杠/重定向写法都归一
    if (selfPath && norm(decoded) === norm(selfPath)) continue
    const isDir = [...r.getElementsByTagName('*')].some(el => el.localName === 'collection')
    const displayName = [...r.getElementsByTagName('*')].find(el => el.localName === 'displayname')?.textContent ?? ''
    const sizeEl = [...r.getElementsByTagName('*')].find(el => el.localName === 'getcontentlength')
    // 相对账号 URL 的路径；目录补尾 /
    let rel = decoded.startsWith('/') ? decoded : `/${decoded}`
    rel = stripAccountPath(rel, accountPath)
    const name = (displayName && displayName.trim()) || rel.split('/').filter(Boolean).pop() || decoded
    entries.push({
      // 只有目录补尾斜杠；文件补了会让「是否目录」的判断和播放路径都变味
      href: isDir && !rel.endsWith('/') ? `${rel}/` : rel,
      name,
      isDir,
      size: sizeEl ? parseInt(sizeEl.textContent ?? '0', 10) || undefined : undefined,
    })
  }
  return entries
}

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

/** URL 的 pathname（百分号解码）；解析失败返回空串 */
function pathnameOf(url: string): string {
  try { return decodeHref(new URL(url).pathname) } catch { return '' }
}

/**
 * 剥掉账号 URL 自带的路径前缀，让条目 href 统一相对账号 URL。
 * 有边界检查：前缀 /dav 不能误伤 /davos。
 */
function stripAccountPath(path: string, accountPath: string): string {
  const prefix = accountPath.replace(/\/+$/, '')
  if (!prefix || prefix === '/') return path
  if (path === prefix) return '/'
  if (path.startsWith(`${prefix}/`)) return path.slice(prefix.length) || '/'
  return path
}

/**
 * 服务端 href 归一：绝对 URL / 服务器绝对路径 / 相对路径都可能出现，
 * 一律按「实际响应 URL」解析成 pathname，再去掉 query/hash、百分号解码。
 * 绝对 URL 直接取 pathname；相对 href 必须按响应 URL 解析（否则集合前缀丢失 → 404）。
 */
function hrefToPath(raw: string, resolveBase: string): string {
  let href = raw.trim()
  try {
    href = /^[a-z][a-z\d+.-]*:\/\//i.test(href)
      ? new URL(href).pathname
      : new URL(href, resolveBase).pathname
  }
  catch { /* 解析失败保持原样 */ }
  href = href.split(/[?#]/)[0]
  return decodeHref(href)
}

/** WebDAV 文件是否大概率可播（扩展名白名单，供浏览 UI 过滤） */
export const WEBDAV_VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.ts'])

/** 音乐文件白名单：NAS 的曲库目录同样应该可见、可播（<video> 元素能播纯音频）。 */
export const WEBDAV_AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.ape', '.wma'])

/** 图片白名单：浏览器 <img> 直出缩略图，点开走全屏预览（不进播放舞台）。 */
export const WEBDAV_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif'])

export async function persistWebDAVConfig(config: WebDAVConfig): Promise<void> {
  // 凭据走领域桥（Electron=主进程 userData 文件，通道与 legacy 形态逐字节一致；
  // Tauri=appData JSON；桥不可用（纯浏览器）降级 localStorage）
  try {
    await getDesktopPlatform().credentialStore.set('webdav', config)
    return
  }
  catch { /* 纯浏览器：无凭据桥 */ }
  try {
    localStorage.setItem(SYNC_CONFIG_FALLBACK_KEY, JSON.stringify(config))
  }
  catch {
    // 隐私模式等场景忽略
  }
}

/** 从 userData 文件读取持久化 WebDAV 配置（无则 null）。 */
export async function loadPersistedWebDAVConfig(): Promise<WebDAVConfig | null> {
  try {
    const saved = await getDesktopPlatform().credentialStore.get('webdav')
    return saved && saved.url ? saved as WebDAVConfig : null
  }
  catch {
    return null
  }
}

const GITHUB_CONFIG_FALLBACK_KEY = 'zplayer:github-config'

/**
 * 把 GitHub Gist 配置写入主进程 userData（独立文件独立键，不与 WebDAV 备份交叉）。
 * 启动时 loadPersistedGitHubConfig 恢复，清空 localStorage 后仍可自动同步。
 */
export async function persistGitHubConfig(config: GitHubConfig): Promise<void> {
  // 同 persistWebDAVConfig：领域桥优先，纯浏览器降级 localStorage
  try {
    await getDesktopPlatform().credentialStore.set('github', config)
    return
  }
  catch { /* 纯浏览器：无凭据桥 */ }
  try {
    localStorage.setItem(GITHUB_CONFIG_FALLBACK_KEY, JSON.stringify(config))
  }
  catch {
    // 隐私模式等场景忽略
  }
}

/** 从 userData 文件读取持久化 GitHub 配置（无则 null）。判据是 token。 */
export async function loadPersistedGitHubConfig(): Promise<GitHubConfig | null> {
  try {
    const saved = await getDesktopPlatform().credentialStore.get('github')
    return saved && saved.token ? saved as GitHubConfig : null
  }
  catch {
    return null
  }
}

// ── WebDAV 媒体墙账号持久化（P0-3：凭据不再落 localStorage 明文） ──
// 账号（含密码）走平台凭据桥：Electron=主进程 userData 文件 + safeStorage 加密；
// Tauri=appData 文件 + DPAPI 信封（同 sync 配置的既有范式）。
// 纯浏览器（无凭据桥）降级只存非敏感字段——密码一律不落 localStorage。
const DAV_MEDIA_FALLBACK_KEY = 'zplayer:dav-media-accounts'
/** 老版本把含明文密码的账号写在这个键（2026-12-05 迁移源） */
const LEGACY_DAV_ACCOUNTS_KEY = '__webdav_media_accounts__'

export interface DavMediaAccountRecord {
  name: string
  accId: string
  url: string
  username: string
  password: string
  remotePath: string
}

/** 持久化去向：secure=已进系统加密存储；fallback=无凭据桥，只存了非敏感字段。 */
export type DavMediaPersistMode = 'secure' | 'fallback'

/** 只读加密存储里的账号（不读 localStorage 降级档）：迁移时用来判断是否已搬过。 */
async function loadSecureDavMediaAccounts(): Promise<DavMediaAccountRecord[] | null> {
  try {
    const saved = await getDesktopPlatform().credentialStore.get('dav-media')
    return Array.isArray(saved) && saved.length ? saved as DavMediaAccountRecord[] : null
  }
  catch {
    return null
  }
}

export async function persistDavMediaAccounts(list: DavMediaAccountRecord[]): Promise<DavMediaPersistMode> {
  try {
    await getDesktopPlatform().credentialStore.set('dav-media', list)
    return 'secure'
  }
  catch { /* 纯浏览器：无凭据桥 */ }
  try {
    // 降级路径绝不落密码明文：只留地址/账号/显示名，密码每次重填
    const slim = list.map(({ name, accId, url, username, remotePath }) => ({ name, accId, url, username, remotePath, password: '' }))
    localStorage.setItem(DAV_MEDIA_FALLBACK_KEY, JSON.stringify(slim))
  }
  catch {
    // 隐私模式等场景忽略
  }
  return 'fallback'
}

/** 凭据桥是否可用（决定 UI 能不能宣称「加密保存」） */
export async function probeDavMediaPersistMode(): Promise<DavMediaPersistMode> {
  try {
    await getDesktopPlatform().credentialStore.get('dav-media')
    return 'secure'
  }
  catch {
    return 'fallback'
  }
}

export async function loadPersistedDavMediaAccounts(): Promise<DavMediaAccountRecord[] | null> {
  const secure = await loadSecureDavMediaAccounts()
  if (secure) return secure
  try {
    const raw = localStorage.getItem(DAV_MEDIA_FALLBACK_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length ? parsed as DavMediaAccountRecord[] : null
  }
  catch {
    return null
  }
}

/**
 * 老版本把含明文密码的账号写在 localStorage（__webdav_media_accounts__）。
 * 一次性搬进加密存储并删掉明文残留；只有确实写进了加密存储才删旧键，
 * 否则（无凭据桥的纯浏览器）保留原档，避免用户直接丢密码。
 */
export async function migrateLegacyDavMediaAccounts(): Promise<boolean> {
  let raw: string | null = null
  try { raw = localStorage.getItem(LEGACY_DAV_ACCOUNTS_KEY) } catch { return false }
  if (!raw) return false
  let legacy: unknown = null
  try { legacy = JSON.parse(raw) } catch { legacy = null }
  try {
    if (Array.isArray(legacy) && legacy.length) {
      const existing = await loadSecureDavMediaAccounts()
      if (!existing || !existing.length) {
        const records: DavMediaAccountRecord[] = legacy
          .map(item => ({
            name: String(item?.name || ''),
            accId: String(item?.accId || ''),
            url: String(item?.url || ''),
            username: String(item?.username || ''),
            password: String(item?.password || ''),
            remotePath: String(item?.remotePath || '/'),
          }))
          .filter(item => item.url && item.username)
        if (records.length && (await persistDavMediaAccounts(records)) !== 'secure') return false
      }
    }
  }
  catch {
    return false
  }
  try { localStorage.removeItem(LEGACY_DAV_ACCOUNTS_KEY) } catch { /* 忽略 */ }
  return true
}

