// packages/shared/src/emby/client.ts
// Emby/Jellyfin API 客户端（纯函数，无 Pinia 依赖，vitest 直测）。
// 走 @zplayer/shared/core 的 HttpClient 注入点（desktop 直连）；契约见 spec §1.1
// （2026-09-29 文档形态，实施期以真实服务器实测校准）。
//
// 认证双兼容：
//   POST {base}/Users/AuthenticateByName
//   header X-Emby-Authorization: MediaBrowser Client="zplayer", Device="...", DeviceId="<id>", Version="..."
//   body { Username, Pw, Password }（Emby 读 Password、Jellyfin 读 Pw——双发）
//   → { AccessToken, User: { Id, Name } }；后续请求带 X-Emby-Token。
import { proxyUrl, useHttpClient } from '../core/http'
import { EmbyError } from './types'
import type { EmbyAuthResult, EmbyItem, EmbyItemsPage, EmbyPlaybackInfo } from './types'

const CLIENT_INFO = 'MediaBrowser Client="zplayer", Device="zplayer-desktop", Version="1.1.8"'

/** 规范化服务器地址：去空白与尾 /；容忍粘贴带 /emby 后缀（保留——部署路径由 normalizeEmbyBase 统一处理） */
export function normalizeEmbyBase(input: string): string {
  const cleaned = input.trim().replace(/\/+$/, '')
  if (!cleaned) throw new EmbyError('未配置服务器地址', 'config')
  if (!/^https?:\/\//i.test(cleaned)) throw new EmbyError('服务器地址需以 http(s):// 开头', 'config')
  return cleaned
}

/** X-Emby-Authorization 头（登录前无 token；登录后附 Token） */
function authHeader(token?: string): string {
  return token
    ? `${CLIENT_INFO}, Token="${token}"`
    : CLIENT_INFO
}

/** 统一请求：base 自动拼 /emby 部署路径容错（404 时重试无 /emby 形态由调用方处理） */
async function request<T>(
  server: { baseUrl: string, accessToken?: string },
  path: string,
  opts: { method?: 'GET' | 'POST', body?: unknown, query?: Record<string, string | number | boolean | undefined> } = {},
): Promise<T> {
  const base = normalizeEmbyBase(server.baseUrl)
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
  }
  const url = `${base}${path}${qs.size ? `?${qs.toString()}` : ''}`
  let res: { data: unknown; statusCode: number }
  try {
    res = await useHttpClient().request<T>({
      url: proxyUrl(url),
      method: opts.method ?? 'GET',
      headers: {
        'X-Emby-Authorization': authHeader(server.accessToken),
        'X-Emby-Token': server.accessToken ?? '',
        'Content-Type': 'application/json',
      },
      data: opts.body,
      timeout: 20_000,
    })
  } catch (err) {
    throw new EmbyError(`服务器连接失败：${err instanceof Error ? err.message : '网络错误'}`, 'network')
  }
  if (res.statusCode === 401) {
    throw new EmbyError('认证失效（token 过期或密码已改），请重新登录服务器', 'auth', { statusCode: 401 })
  }
  if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
    throw new EmbyError(`服务器返回 HTTP ${res.statusCode}`, 'http', { statusCode: res.statusCode })
  }
  return res.data as T
}

/** 登录（Emby body {Username,Password} / Jellyfin {Username,Pw} 双发兼容） */
export async function authenticateByName(
  server: { baseUrl: string, deviceId: string },
  username: string,
  password: string,
): Promise<EmbyAuthResult> {
  const base = normalizeEmbyBase(server.baseUrl)
  const auth = `MediaBrowser Client="zplayer", Device="zplayer-desktop", DeviceId="${server.deviceId}", Version="1.1.8"`
  let res: { data: unknown; statusCode: number }
  try {
    res = await useHttpClient().request<any>({
      url: proxyUrl(`${base}/Users/AuthenticateByName`),
      method: 'POST',
      headers: {
        'X-Emby-Authorization': auth,
        'Content-Type': 'application/json',
      },
      data: { Username: username, Pw: password, Password: password },
      timeout: 20_000,
    })
  } catch (err) {
    throw new EmbyError(`服务器连接失败：${err instanceof Error ? err.message : '网络错误'}`, 'network')
  }
  if (res.statusCode === 401) throw new EmbyError('用户名或密码错误', 'auth', { statusCode: 401 })
  if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
    throw new EmbyError(`服务器返回 HTTP ${res.statusCode}`, 'http', { statusCode: res.statusCode })
  }
  const data = res.data as any
  const accessToken = String(data?.AccessToken ?? '')
  const userId = String(data?.User?.Id ?? '')
  if (!accessToken || !userId) {
    throw new EmbyError('登录响应缺少 AccessToken/User.Id（服务器版本不兼容？）', 'parse')
  }
  // 服务器名（公开端点，无需 token）；失败不阻塞登录
  let serverName: string | undefined
  try {
    const info = await useHttpClient().request<any>({
      url: proxyUrl(`${base}/System/Info/Public`),
      headers: { 'X-Emby-Authorization': auth },
      timeout: 10_000,
    })
    if (info.statusCode >= 200 && info.statusCode < 300 && typeof info.data?.ServerName === 'string' && info.data.ServerName.trim()) {
      serverName = info.data.ServerName.trim()
    }
  } catch { /* 名字取不到就用用户输入 */ }
  return {
    accessToken,
    userId,
    username: String(data?.User?.Name ?? username),
    serverName,
  }
}

/** 媒体库（Views）→ adapter 分类 */
export async function fetchViews(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
): Promise<EmbyItemsPage> {
  const data = await request<any>(server, `/Users/${userId}/Views`)
  return { Items: Array.isArray(data?.Items) ? data.Items : [], TotalRecordCount: Number(data?.TotalRecordCount) || 0 }
}

/** Items 查询（列表/搜索/继续观看共用）：宽容解析 + 分页 */
export async function fetchItems(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
  query: {
    parentId?: string
    searchTerm?: string
    sortBy?: string
    sortOrder?: 'Ascending' | 'Descending'
    includeItemTypes?: string
    fields?: string
    startIndex?: number
    limit?: number
    filters?: string
    recursive?: boolean
  },
): Promise<EmbyItemsPage> {
  const data = await request<any>(server, `/Users/${userId}/Items`, {
    query: {
      ParentId: query.parentId,
      SearchTerm: query.searchTerm,
      SortBy: query.sortBy ?? 'SortName',
      SortOrder: query.sortOrder ?? 'Ascending',
      IncludeItemTypes: query.includeItemTypes,
      Fields: query.fields ?? 'ProductionYear,Overview,UserData',
      Recursive: query.recursive,
      StartIndex: query.startIndex,
      Limit: query.limit ?? 50,
      Filters: query.filters,
    },
  })
  return { Items: Array.isArray(data?.Items) ? data.Items : [], TotalRecordCount: Number(data?.TotalRecordCount) || 0 }
}

/** 单条详情 */
export async function fetchItemById(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
  itemId: string,
): Promise<any> {
  return request<any>(server, `/Users/${userId}/Items/${itemId}`)
}

/** Series 的季 */
export async function fetchSeasons(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
  seriesId: string,
): Promise<EmbyItem[]> {
  const data = await request<any>(server, `/Shows/${seriesId}/Seasons`, {
    query: { userId, Fields: 'IndexNumber' },
  })
  return Array.isArray(data?.Items) ? data.Items : []
}

/** 季的集 */
export async function fetchEpisodes(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
  seriesId: string,
  seasonId: string,
): Promise<EmbyItem[]> {
  const data = await request<any>(server, `/Shows/${seriesId}/Episodes`, {
    query: { userId, SeasonId: seasonId, Fields: 'Overview,UserData' },
  })
  return Array.isArray(data?.Items) ? data.Items : []
}

/** Electron <video> 实际支持的容器/编解码白名单：让服务器对真不支持的媒体返回
 *  TranscodingUrl（否则交白卷时服务器对一切报 direct-play-ok，转码守卫永不触发
 *  ——2026-09-29 审查 Important 1） */
const DEVICE_PROFILE = {
  MaxStreamingBitrate: 1_000_000_000,
  DirectPlayProfiles: [
    { Container: 'mp4,m4v,mov,webm', Type: 'Video', VideoCodec: 'h264,hevc,vp9,av1', AudioCodec: 'aac,mp3,flac,opus,vorbis' },
    { Container: 'mkv', Type: 'Video', VideoCodec: 'h264,hevc,vp9,av1', AudioCodec: 'aac,mp3,flac,opus,vorbis' },
    { Container: 'mp3,m4a,flac,wav,ogg', Type: 'Audio' },
  ],
  TranscodingProfiles: [],
}

/** PlaybackInfo（带 DeviceProfile：DirectStream 优先，需转码的媒体服务器会回 TranscodingUrl） */
export async function fetchPlaybackInfo(
  server: { baseUrl: string, accessToken?: string },
  userId: string,
  itemId: string,
): Promise<EmbyPlaybackInfo> {
  const data = await request<any>(server, `/Items/${itemId}/PlaybackInfo`, {
    method: 'POST',
    query: { UserId: userId },
    body: { UserId: userId, AutoOpenLiveStream: true, MaxStreamingBitrate: 1_000_000_000, DeviceProfile: DEVICE_PROFILE },
  })
  return {
    PlaySessionId: typeof data?.PlaySessionId === 'string' ? data.PlaySessionId : undefined,
    MediaSources: Array.isArray(data?.MediaSources) ? data.MediaSources : [],
  }
}

/** 海报 URL（无需 token；封面尺寸控制用 maxWidth） */
export function embyImageUrl(baseUrl: string, itemId: string, maxWidth = 400): string {
  return `${normalizeEmbyBase(baseUrl)}/Items/${itemId}/Images/Primary?maxWidth=${maxWidth}`
}

/** DirectStream 播放直链（v1：Static=true 原流） */
export function embyStreamUrl(
  server: { baseUrl: string, accessToken?: string },
  itemId: string,
  mediaSourceId: string,
): string {
  return `${normalizeEmbyBase(server.baseUrl)}/Videos/${itemId}/stream?Static=true&MediaSourceId=${encodeURIComponent(mediaSourceId)}&api_key=${encodeURIComponent(server.accessToken ?? '')}`
}
