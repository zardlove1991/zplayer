// packages/shared/src/drive/providers/quark.ts
// 夸克网盘协议（自研实现）。协议事实来自公开抓包与社区实现（BoxPlayer / OpenList），
// 代码按 zplayer 自己的领域接口重写，不复制上游源码。
//
// 凭据：网页登录后的完整 Cookie，必须同时含 __pus 与 __uid（或 __kps）。
// 请求头：Origin/Referer 固定 pan.quark.cn；列表用浏览器 UA，取链/播放用 quark-cloud-drive UA。
// 播放：download_url 是时间签名直链，必须带 Cookie + UA + Origin/Referer + x-urlp（取链 URL 的 path）。

// 直接引 core/http，不经 core barrel：barrel 会拖进 persist-migrations（pinia/vue），
// 触发 CLI 打包门禁②（esbuild metafile 禁 Vue/Pinia）。同 cli-kit 的裸文件引用约定。
import { http } from '../../core/http'
import type {
  DriveAccount,
  DriveEntry,
  DriveListOptions,
  DriveListResult,
  DriveProvider,
  DriveSearchOptions,
  DriveStream,
} from '../types'
import { DriveError } from '../types'

const DRIVE_BASE = 'https://drive-pc.quark.cn'
const PAN_BASE = 'https://pan.quark.cn'
/** 列表/详情/搜索：网页端 UA */
const API_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
/** 取链/播放：客户端 UA，必须与取链时一致 */
const DOWNLOAD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch'
const REQUEST_TIMEOUT = 20_000
const DEFAULT_PAGE_SIZE = 100

/** 根目录在不同实现里有 '0' / 'quark_root' / 空串三种写法，统一成 '0'。 */
export function normalizeQuarkRoot(parentFileId?: string): string {
  const v = String(parentFileId ?? '').trim()
  return !v || v === 'quark_root' || v === 'root' ? '0' : v
}

function hasCookie(cookies: string, key: string): boolean {
  return cookies.split(';').some((part) => {
    const i = part.indexOf('=')
    return i > 0 && part.slice(0, i).trim() === key && part.slice(i + 1).trim() !== ''
  })
}

/** 夸克网页登录的 Cookie 至少要有 __pus + (__uid | __kps)，缺一即视为未登录。 */
export function isValidQuarkCookie(cookies: string): boolean {
  const c = cookies || ''
  return hasCookie(c, '__pus') && (hasCookie(c, '__uid') || hasCookie(c, '__kps'))
}

/** 保留空值参数的查询串（HttpClient 的 params 会丢掉空串，这里手工拼）。 */
function withQuery(url: string, params: Record<string, string>): string {
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url
}

/** 每次请求都要带的时间戳参数（服务端做防缓存）。 */
function commonParams(): Record<string, string> {
  return {
    pr: 'ucpro',
    fr: 'pc',
    uc_param_str: '',
    __t: String(Date.now()),
    __dt: '1000',
  }
}

function apiHeaders(account: DriveAccount): Record<string, string> {
  return {
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'Origin': PAN_BASE,
    'Referer': `${PAN_BASE}/`,
    'User-Agent': API_UA,
    'Cookie': account.credential,
  }
}

function toIso(value: unknown): string | undefined {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return undefined
  // 秒 / 毫秒都可能出现
  const ms = n > 1e11 ? n : n * 1000
  return new Date(ms).toISOString()
}

function extractList(body: any): any[] {
  const data = body?.data
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.list)) return data.list
  return []
}

function toEntry(item: any, accountId: string): DriveEntry {
  return {
    provider: 'quark',
    accountId,
    driveId: 'quark',
    fileId: String(item?.fid ?? ''),
    parentFileId: String(item?.pdir_fid ?? '0'),
    name: String(item?.file_name ?? ''),
    // file_type: 0 = 文件夹，其余为文件
    type: Number(item?.file_type ?? 1) === 0 ? 'folder' : 'file',
    size: Number(item?.size ?? 0) || 0,
    updatedAt: toIso(item?.updated_at),
    createdAt: toIso(item?.created_at),
  }
}

function parseBody(data: unknown): any {
  if (typeof data !== 'string') return data
  try {
    return JSON.parse(data)
  }
  catch {
    throw new DriveError('夸克响应不是合法 JSON', 'parse')
  }
}

function isAuthFailure(status: number, code: unknown, message: string): boolean {
  if (status === 401 || status === 403) return true
  if (String(code) === '31001' || String(code) === '31023') return true
  return /登录|未授权|token.*(无效|过期)|cookie/i.test(message)
}

async function request(
  account: DriveAccount,
  path: string,
  init: { method?: string, params?: Record<string, string>, data?: unknown } = {},
): Promise<any> {
  if (!isValidQuarkCookie(account.credential)) {
    throw new DriveError('夸克 Cookie 不完整或已失效，请重新登录', 'auth')
  }

  const url = withQuery(`${DRIVE_BASE}/1/clouddrive/${path}`, { ...commonParams(), ...init.params })
  const res = await http<any>({
    url,
    method: init.method ?? 'GET',
    data: init.data,
    headers: apiHeaders(account),
    timeout: REQUEST_TIMEOUT,
  })

  if (res.statusCode !== 200) {
    const kind = res.statusCode === 401 || res.statusCode === 403 ? 'auth' : 'http'
    throw new DriveError(`夸克请求失败（HTTP ${res.statusCode}）`, kind, { statusCode: res.statusCode })
  }

  const body = parseBody(res.data)
  const code = body?.code
  const message = String(body?.message ?? '')
  const failed = body?.status === 'error' || (code !== undefined && code !== 0 && code !== '0')
  if (failed) {
    throw new DriveError(
      message || '夸克接口返回错误',
      isAuthFailure(res.statusCode, code, message) ? 'auth' : 'api',
      { statusCode: res.statusCode, providerCode: code },
    )
  }
  return body
}

export function createQuarkProvider(): DriveProvider {
  return {
    id: 'quark',
    label: '夸克网盘',

    async list(account, parentFileId, opts: DriveListOptions = {}): Promise<DriveListResult> {
      const parent = normalizeQuarkRoot(parentFileId)
      const page = Math.max(1, Math.trunc(opts.page ?? 1))
      const pageSize = Math.max(1, Math.trunc(opts.pageSize ?? DEFAULT_PAGE_SIZE))
      const body = await request(account, 'file/sort', {
        params: {
          pdir_fid: parent,
          _page: String(page),
          _size: String(pageSize),
          _sort: 'file_name:asc',
          _fetch_total: '1',
        },
      })
      const entries = extractList(body).map(item => toEntry(item, account.id))
      const rawTotal = Number(body?.metadata?._total ?? body?.data?.total)
      const total = Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : undefined
      return {
        entries,
        total,
        hasMore: total !== undefined ? page * pageSize < total : entries.length >= pageSize,
      }
    },

    async get(account, fileId): Promise<DriveEntry> {
      const id = String(fileId || '').trim()
      if (!id) throw new DriveError('缺少 fileId', 'api')
      if (normalizeQuarkRoot(id) === '0') {
        return {
          provider: 'quark',
          accountId: account.id,
          driveId: 'quark',
          fileId: '0',
          parentFileId: '',
          name: '根目录',
          type: 'folder',
          size: 0,
        }
      }
      const body = await request(account, 'file', { params: { fids: id } })
      const list = extractList(body)
      const item = list.find(entry => String(entry?.fid) === id) ?? list[0]
      if (!item) throw new DriveError('夸克未返回该文件', 'api')
      return toEntry(item, account.id)
    },

    async search(account, keyword, opts: DriveSearchOptions = {}): Promise<DriveEntry[]> {
      const q = String(keyword || '').trim()
      if (!q) throw new DriveError('搜索关键词为空', 'api')
      const size = Math.max(1, Math.trunc(opts.pageSize ?? DEFAULT_PAGE_SIZE))
      const body = await request(account, 'file/search', {
        params: {
          q,
          _page: '1',
          _size: String(size),
          _fetch_total: '1',
          _sort: 'file_type:desc,updated_at:desc',
          _is_hl: '1',
        },
      })
      return extractList(body).map(item => toEntry(item, account.id))
    },

    async resolveStream(account, fileId): Promise<DriveStream> {
      if (!isValidQuarkCookie(account.credential)) {
        throw new DriveError('夸克 Cookie 不完整或已失效，请重新登录', 'auth')
      }
      const id = String(fileId || '').trim()
      if (!id) throw new DriveError('缺少 fileId', 'api')

      // 取链参数与列表不同（sys/ve/ut/guid），且必须用下载 UA。
      const url = withQuery(`${DRIVE_BASE}/1/clouddrive/file/download`, {
        pr: 'ucpro',
        fr: 'pc',
        sys: 'win32',
        ve: '2.5.56',
        ut: '',
        guid: '',
      })
      const res = await http<any>({
        url,
        method: 'POST',
        data: { fids: [id] },
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Origin': PAN_BASE,
          'Referer': `${PAN_BASE}/`,
          'User-Agent': DOWNLOAD_UA,
          'Cookie': account.credential,
        },
        timeout: REQUEST_TIMEOUT,
      })
      if (res.statusCode !== 200) {
        const kind = res.statusCode === 401 || res.statusCode === 403 ? 'auth' : 'http'
        throw new DriveError(`夸克取链失败（HTTP ${res.statusCode}）`, kind, { statusCode: res.statusCode })
      }

      const body = parseBody(res.data)
      const code = body?.code
      const message = String(body?.message ?? '')
      if (body?.status === 'error' || (code !== undefined && code !== 0 && code !== '0')) {
        throw new DriveError(
          message || '夸克取链返回错误',
          isAuthFailure(res.statusCode, code, message) ? 'auth' : 'api',
          { statusCode: res.statusCode, providerCode: code },
        )
      }

      const downloadUrl = String(body?.data?.[0]?.download_url ?? '')
      if (!/^https?:\/\//i.test(downloadUrl)) {
        throw new DriveError('夸克未返回有效下载地址', 'api')
      }

      return {
        url: downloadUrl,
        headers: {
          'Accept': '*/*',
          'Origin': PAN_BASE,
          'Referer': `${PAN_BASE}/`,
          'User-Agent': DOWNLOAD_UA,
          'Cookie': account.credential,
          // 夸克 OSS 对部分地址校验 x-urlp（取链 URL 的 path）
          'x-urlp': urlPath(downloadUrl),
        },
        // 夸克的 API 与 CDN 都在 *.quark.cn 下；真机若发现 302 落点在其他域再按实际 host 追加，不要整域放行
        cookieHosts: ['quark.cn'],
      }
    },
  }
}

/** 老 WebView 可能没有 URL 构造器（见 memory: uni-app APP webview ES API gaps），做字符串兜底。 */
function urlPath(raw: string): string {
  try {
    return new URL(raw).pathname
  }
  catch {
    const m = /^https?:\/\/[^/]+(\/[^?#]*)?/i.exec(raw)
    return m?.[1] || '/'
  }
}