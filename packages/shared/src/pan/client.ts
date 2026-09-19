// packages/shared/src/pan/client.ts
// pansou API 客户端（纯函数，无 Pinia 依赖，vitest 直测）。
// 走 @zplayer/shared/core 的 HttpClient 注入点：desktop 直连（Electron 免 CORS），
// mobile H5 经 proxyUrl 包装走 /__proxy/。
//
// 契约以源码核对 + 实例实测为准（2026-09-19，ghcr.io/fish2018/pansou:latest）：
// - /api/search、/api/check/links 成功响应是 {code:0, message:"success", data:{...}} 信封
//   （README 的扁平 {total,results} 示例已过时；unwrapEnvelope 兼容新旧两种）；
// - results 带 omitempty：0 结果时 data 里只有 total，缺失字段必须视为空数组；
// - datetime 为 RFC3339（time.Time），鉴权 401 是 {error, code:"AUTH_..."} 形态（非 message 信封）；
// - /api/health 为扁平 gin.H（无信封）；AUTH_ENABLED 随部署配置变化（镜像与源码默认值不一致），
//   一律以 health 的 auth_enabled 探测结果为准。

import { proxyUrl, useHttpClient } from '../core'
import { PAN_CLOUD_TYPE_LABELS } from './types'
import type {
  PanCheckItem, PanCheckResult, PanCloudType, PanConfig, PanHealth,
  PanLink, PanLinkState, PanSearchItem, PanSearchResponse,
} from './types'

export type PanErrorKind = 'config' | 'auth' | 'http' | 'network' | 'parse'

export class PanError extends Error {
  kind: PanErrorKind
  statusCode?: number
  body?: unknown

  constructor(message: string, kind: PanErrorKind, opts?: { statusCode?: number; body?: unknown }) {
    super(message)
    this.name = 'PanError'
    this.kind = kind
    this.statusCode = opts?.statusCode
    this.body = opts?.body
  }
}

/** 聚合抓取源较慢（TG + 多插件并发），默认超时放宽 */
export const PAN_SEARCH_TIMEOUT = 20_000
export const PAN_REFRESH_TIMEOUT = 45_000
const HEALTH_TIMEOUT = 10_000
const CHECK_TIMEOUT = 30_000

/**
 * 规范化用户输入的服务地址：去空白与尾部 /、缺协议时补 http://、
 * 仅放行 http/https（自建服务常见 host:port 明文写法）。
 * @throws PanError(kind:'config') 地址为空或协议非法时
 */
export function normalizePanBaseUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, '')
  if (!url) throw new PanError('未配置网盘搜索服务地址', 'config')
  if (!/^https?:\/\//i.test(url)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      throw new PanError('服务地址仅支持 http/https 协议', 'config')
    }
    url = `http://${url}`
  }
  return url
}

/** token 非空时返回 Authorization 头，空 token 返回空对象（避免发出空 Bearer 头） */
export function buildPanHeaders(token: string): Record<string, string> {
  const t = token.trim()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

function extractErrorMessage(body: any): string {
  if (body && typeof body === 'object') {
    // 错误信封 {code:400, message:"..."} 与鉴权中间件 {error:"未授权：...", code:"AUTH_..."} 两种形态
    if (typeof body.message === 'string' && body.message) return body.message
    if (typeof body.error === 'string' && body.error) return body.error
  }
  return ''
}

/**
 * 解开 pansou 的 {code, message, data} 通用信封。
 * 2026-09 实测：新版所有 /api/search、/api/check/links 成功响应均为
 * {code:0, message:"success", data:{...}}（README 的扁平 {total,results} 示例已过时）；
 * 旧版本直接返回扁平结构，这里兼容两种。
 */
function unwrapEnvelope(body: any): any {
  if (
    body && typeof body === 'object' && !Array.isArray(body)
    && 'code' in body && (body as any).code === 0 && 'data' in body
  ) {
    return (body as any).data
  }
  return body
}

/**
 * RFC3339（pansou time.Time 的 JSON 序列化形态，如 2026-09-01T12:00:00Z）→ "YYYY-MM-DD HH:mm"。
 * 解析失败原样返回（兼容个别插件直接给文本日期）。
 */
function formatPanDatetime(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const ms = Date.parse(raw)
  if (Number.isNaN(ms)) return raw
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 判定网盘类型字段（容忍字段名漂移） */
function pickDiskType(raw: any): string | undefined {
  const v = raw?.type ?? raw?.disk_type ?? raw?.diskType ?? raw?.cloud_type ?? raw?.cloudType
  return typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : undefined
}

/** 判定提取码字段（容忍字段名漂移） */
function pickPassword(raw: any): string | undefined {
  const v = raw?.password ?? raw?.pwd ?? raw?.passcode ?? raw?.extract_code
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/**
 * 归一化一条链接：容忍 url/href/link 字段名漂移；无法提取出有效 url 时返回 null。
 * 未知盘类型原样保留（上游新增盘类型时 UI 徽标降级为原文展示）。
 */
export function normalizePanLink(raw: any): PanLink | null {
  if (!raw || typeof raw !== 'object') return null
  const url = raw.url ?? raw.href ?? raw.link
  if (typeof url !== 'string' || !url.trim()) return null
  const link: PanLink = { url: url.trim() }
  link.password = pickPassword(raw)
  link.diskType = pickDiskType(raw)
  if (typeof raw.work_title === 'string' && raw.work_title.trim()) link.workTitle = raw.work_title
  if (typeof raw.note === 'string' && raw.note.trim()) link.note = raw.note
  if (typeof raw.source === 'string' && raw.source.trim()) link.source = raw.source
  link.datetime = formatPanDatetime(raw.datetime)
  return link
}

/** links[] 元素 → PanCheckItem（检测接口入参） */
export function toCheckItem(link: PanLink): PanCheckItem {
  return {
    diskType: link.diskType ?? 'others',
    url: link.url,
    password: link.password,
  }
}

/** 有效性状态 → 展示文案 */
export const PAN_LINK_STATE_LABELS: Record<PanLinkState, string> = {
  ok: '有效',
  bad: '失效',
  locked: '已封禁',
  unsupported: '不支持',
  uncertain: '不确定',
}

function normalizeCheckState(v: any): PanLinkState {
  return v === 'ok' || v === 'bad' || v === 'locked' || v === 'unsupported' ? v : 'uncertain'
}

/** 归一化一条搜索结果（message + links[]）；datetime 由 RFC3339 转显示格式 */
function normalizeSearchItem(raw: any): PanSearchItem {
  const links = Array.isArray(raw?.links)
    ? raw.links.map(normalizePanLink).filter((l: PanLink | null): l is PanLink => l !== null)
    : []
  return {
    messageId: raw?.message_id ?? raw?.messageId,
    channel: typeof raw?.channel === 'string' ? raw.channel : undefined,
    datetime: formatPanDatetime(raw?.datetime),
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : '未命名资源',
    content: typeof raw?.content === 'string' ? raw.content : undefined,
    tags: Array.isArray(raw?.tags) ? raw.tags.filter((t: unknown) => typeof t === 'string') : undefined,
    links,
  }
}

function normalizeSearchResponse(data: any): PanSearchResponse {
  // results 带 omitempty：0 结果时字段直接缺失（实测确认），必须视为空数组而非格式错误
  const results = Array.isArray(data?.results) ? data.results.map(normalizeSearchItem) : []
  const mergedByType: Record<string, PanLink[]> = {}
  const merged = data?.merged_by_type
  if (merged && typeof merged === 'object') {
    for (const [type, links] of Object.entries(merged)) {
      if (Array.isArray(links)) {
        // merged 形态的链接没有 type 字段（类型即分组键），注入后统一归一化
        mergedByType[type] = links
          .map((l: any) => normalizePanLink({ ...l, type }))
          .filter((l: PanLink | null): l is PanLink => l !== null)
      }
    }
  }

  // 异步插件模式（实测）：首响应可能 results 缺失/为空、但 merged_by_type 已有真实链接。
  // 此时从 merged 分组合成展示条目，避免「明明有资源却显示无结果」；
  // total 同步改为合成后的条目数（服务端 total 此场景下是链接数，与卡片数口径不一致）。
  const mergedTypes = Object.keys(mergedByType)
  let total = typeof data?.total === 'number' ? data.total : results.length
  if (!results.length && mergedTypes.length) {
    for (const type of mergedTypes) {
      const links = mergedByType[type]!
      results.push({
        title: `${PAN_CLOUD_TYPE_LABELS[type] ?? type.toUpperCase()}（${links.length} 条）`,
        links,
      })
    }
    total = results.length
  }

  return {
    total,
    results,
    mergedByType: mergedTypes.length ? mergedByType : undefined,
  }
}

export interface PanSearchOptions {
  /** 数据来源，默认 all（TG + 插件） */
  src?: 'all' | 'tg' | 'plugin'
  /** 按盘类型过滤，空数组 = 不过滤 */
  cloudTypes?: PanCloudType[] | string[]
  /** 强制刷新（跳过服务端缓存，重新抓取聚合源，耗时显著变长） */
  refresh?: boolean
  /** 检测请求并发数（默认服务端自定） */
  conc?: number
  timeout?: number
}

/**
 * 网盘资源搜索。POST /api/search（JSON body，数组参数无需序列化歧义）。
 * @throws PanError config/auth/http/network/parse
 */
export async function panSearch(
  config: PanConfig,
  kw: string,
  options: PanSearchOptions = {},
): Promise<PanSearchResponse> {
  const keyword = kw.trim()
  if (!keyword) throw new PanError('搜索关键词不能为空', 'config')
  const baseURL = normalizePanBaseUrl(config.baseURL)

  const body: Record<string, any> = { kw: keyword, res: 'merge', src: options.src ?? 'all' }
  if (options.cloudTypes?.length) body.cloud_types = options.cloudTypes
  if (options.refresh) body.refresh = true
  if (options.conc) body.conc = options.conc

  let res
  try {
    res = await useHttpClient().request<PanSearchResponse>({
      url: proxyUrl(`${baseURL}/api/search`),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...buildPanHeaders(config.token) },
      data: body,
      timeout: options.timeout ?? (options.refresh ? PAN_REFRESH_TIMEOUT : PAN_SEARCH_TIMEOUT),
    })
  }
  catch (err) {
    throw new PanError(err instanceof Error ? err.message : '搜索请求失败', 'network', { body: err })
  }

  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new PanError('服务已开启鉴权，请在设置中填写 Token', 'auth', { statusCode: res.statusCode, body: res.data })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new PanError(
      extractErrorMessage(res.data) || `搜索失败（HTTP ${res.statusCode}）`,
      'http',
      { statusCode: res.statusCode, body: res.data },
    )
  }
  // 非 JSON / 错误页 HTML：data 是 string 且解析不出结构
  if (!res.data || typeof res.data !== 'object') {
    throw new PanError('服务返回内容格式异常（非 JSON）', 'parse', { statusCode: res.statusCode, body: res.data })
  }
  // 2xx 但信封 code 非 0（异常网关包装）
  if ('code' in res.data && typeof res.data.code === 'number' && res.data.code !== 0) {
    throw new PanError(
      extractErrorMessage(res.data) || `搜索失败（code ${res.data.code}）`,
      'http',
      { statusCode: res.statusCode, body: res.data },
    )
  }
  return normalizeSearchResponse(unwrapEnvelope(res.data))
}

/**
 * 批量链接有效性检测。POST /api/check/links。
 * @throws PanError 同 panSearch
 */
export async function panCheckLinks(
  config: PanConfig,
  items: PanCheckItem[],
  timeout = CHECK_TIMEOUT,
): Promise<PanCheckResult[]> {
  if (!items.length) return []
  const baseURL = normalizePanBaseUrl(config.baseURL)

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(`${baseURL}/api/check/links`),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...buildPanHeaders(config.token) },
      data: { items: items.map(i => ({ disk_type: i.diskType, url: i.url, password: i.password })) },
      timeout,
    })
  }
  catch (err) {
    throw new PanError(err instanceof Error ? err.message : '链接检测请求失败', 'network', { body: err })
  }

  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new PanError('服务已开启鉴权，请在设置中填写 Token', 'auth', { statusCode: res.statusCode, body: res.data })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new PanError(
      extractErrorMessage(res.data) || `链接检测失败（HTTP ${res.statusCode}）`,
      'http',
      { statusCode: res.statusCode, body: res.data },
    )
  }
  // 响应为 {code:0, message:"success", data:{results:[...]}} 信封
  const data = unwrapEnvelope(res.data)
  const results = Array.isArray(data?.results) ? data.results : []
  return results.map((r: any, i: number) => ({
    diskType: typeof r?.disk_type === 'string' ? r.disk_type : items[i]?.diskType ?? 'others',
    url: typeof r?.url === 'string' ? r.url : items[i]?.url ?? '',
    password: typeof r?.password === 'string' ? r.password : items[i]?.password,
    state: normalizeCheckState(r?.state),
    summary: typeof r?.summary === 'string' ? r.summary : undefined,
  }))
}

/** 分享页 HTML 的死亡标记（取消的分享会被上游重定向到同一错误页） */
const DEAD_PAGE_MARKERS = ['分享已取消', '已被取消', '分享不存在', '分享已过期', '已失效', '链接不存在', '页面不存在']
/** 分享页 HTML 的存活标记：命中则视为可用（优先级高于死亡标记，避免误杀） */
const ALIVE_PAGE_MARKERS = ['保存到网盘', '提取文件', '输入提取码', '提取码']
const SNIFF_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

/** 已知网盘分享域：页面嗅探只对这些域做，限制误杀面（泛化的死亡标记在其他站点不可靠） */
const SHARE_HOST_RE = /(^|\.)(pan\.baidu\.com|pan\.quark\.cn|drive\.uc\.cn|alipan\.com|aliyundrive\.com|115\.com|115cdn\.com|123pan\.com|123684\.com|cloud\.189\.cn|caiyun\.139\.com|pikpak\.com|mypikpak\.com|pan\.xunlei\.com|share\.weiyun\.com)$/i

/**
 * 分享页 HTML 嗅探：GET 分享链接并匹配死亡/存活标记，用于检测接口判 uncertain 的
 * 链接二级补判（典型：百度 need verify——接口要人机验证，但页面是服务端渲染的）。
 * 返回 true=页面有死亡标记 / false=有存活标记 / null=无法判定（网络失败、非 200、
 * 非已知网盘域、无标记、非 http(s)）。**只在确认 uncertain 之后调用**，绝不对 ok 的链接做嗅探。
 */
export async function sniffSharePageDead(url: string, timeout = 8000): Promise<boolean | null> {
  if (!/^https?:\/\//i.test(url)) return null
  let host = ''
  try {
    host = new URL(url).hostname
  }
  catch {
    return null
  }
  if (!SHARE_HOST_RE.test(host)) return null
  let res
  try {
    res = await useHttpClient().request<string>({
      url: proxyUrl(url),
      method: 'GET',
      headers: { 'user-agent': SNIFF_UA, accept: 'text/html,application/xhtml+xml' },
      timeout,
    })
  }
  catch {
    return null
  }
  if (res.statusCode !== 200 || typeof res.data !== 'string') return null
  // 存活标记优先：页面模板同时含两类文案时宁可保留展示（误杀比漏放更伤）
  if (ALIVE_PAGE_MARKERS.some(m => res.data.includes(m))) return false
  if (DEAD_PAGE_MARKERS.some(m => res.data.includes(m))) return true
  return null
}

export interface PanLoginResult {
  token: string
  expiresAt?: number
  username?: string
}

/**
 * 账号密码换 JWT Token（仅服务端 AUTH_ENABLED=true 时需要）。POST /api/auth/login。
 * 注意：登录成功响应是**扁平** {token, expires_at, username}（实测确认，不套信封），
 * unwrapEnvelope 对无 code 键的 body 原样返回，两种形态天然兼容。
 * @throws PanError config（缺账号）/ auth（401 账号密码错）/ http（403=服务未开鉴权）
 */
export async function panLogin(
  config: PanConfig,
  username: string,
  password: string,
  timeout = 10_000,
): Promise<PanLoginResult> {
  const baseURL = normalizePanBaseUrl(config.baseURL)
  if (!username.trim() || !password) throw new PanError('请输入服务账号和密码', 'config')

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(`${baseURL}/api/auth/login`),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { username: username.trim(), password },
      timeout,
    })
  }
  catch (err) {
    throw new PanError(err instanceof Error ? err.message : '登录请求失败', 'network', { body: err })
  }

  if (res.statusCode === 401) {
    throw new PanError(extractErrorMessage(res.data) || '账号或密码错误', 'auth', { statusCode: res.statusCode, body: res.data })
  }
  if (res.statusCode === 403) {
    throw new PanError('服务端未开启鉴权，无需获取 Token', 'http', { statusCode: res.statusCode, body: res.data })
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new PanError(
      extractErrorMessage(res.data) || `登录失败（HTTP ${res.statusCode}）`,
      'http',
      { statusCode: res.statusCode, body: res.data },
    )
  }
  const data = unwrapEnvelope(res.data)
  if (typeof data?.token !== 'string' || !data.token) {
    throw new PanError('登录响应缺少 token', 'parse', { statusCode: res.statusCode, body: res.data })
  }
  return {
    token: data.token,
    expiresAt: typeof data.expires_at === 'number' ? data.expires_at : undefined,
    username: typeof data.username === 'string' ? data.username : undefined,
  }
}

/**
 * 健康检查。GET /api/health，无需鉴权。
 * 401/403 也归一化为 authEnabled: true（说明开着鉴权），不 throw——设置页用它做「测试连接」。
 * @throws PanError network/http（连接失败 / 非 2xx 且非 401/403）
 */
export async function panHealth(config: PanConfig, timeout = HEALTH_TIMEOUT): Promise<PanHealth> {
  const baseURL = normalizePanBaseUrl(config.baseURL)

  let res
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(`${baseURL}/api/health`),
      method: 'GET',
      headers: buildPanHeaders(config.token),
      timeout,
    })
  }
  catch (err) {
    throw new PanError(err instanceof Error ? err.message : '连接失败，请检查服务地址', 'network', { body: err })
  }

  if (res.statusCode === 401 || res.statusCode === 403) return { authEnabled: true }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new PanError(`服务异常（HTTP ${res.statusCode}）`, 'http', { statusCode: res.statusCode, body: res.data })
  }
  const authEnabled = res.data?.auth_enabled === true || res.data?.authEnabled === true
  return { authEnabled }
}
