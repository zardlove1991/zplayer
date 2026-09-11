import { fullCmsCapabilities } from './types'
import { http } from '@zplayer/shared/core'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

/** init 产出的运行时状态(按 ext 指纹模块级共享,同源同凭据天然合理)。 */
interface AlistInitState {
  server: string
  headers: Record<string, any>
  startPage: string
  isV3: boolean
  pageSize: number
  initialized: boolean
}

function emptyState(): AlistInitState {
  return { server: '', headers: {}, startPage: '/', isV3: true, pageSize: 30, initialized: false }
}

async function initAlistSource(ext: string): Promise<AlistInitState> {
  const state = emptyState()
  let source: any = {}
  try {
    source = JSON.parse(ext)
  } catch {
    if (ext.startsWith('http')) {
      const { data } = await http({ url: ext })
      try { source = JSON.parse(data) } catch { return state }
    }
  }

  const server = (source.server || '').replace(/\/+$/, '')
  if (!server) return state
  state.server = server
  state.startPage = source.startPage || '/'

  if (source.headers) {
    try { state.headers = JSON.parse(source.headers) } catch { state.headers = {} }
  }

  const { data: resp } = await http({
    url: `${state.server}/api/public/settings`,
    headers: state.headers,
  })

  const rawData = resp?.data
  if (Array.isArray(rawData)) {
    state.isV3 = false
    state.pageSize = Number(rawData.find((x: any) => x.key === 'default page size')?.value) || 30
  } else {
    state.isV3 = true
    state.pageSize = Number(rawData?.default_page_size) || 30
  }

  // Login if credentials provided
  if (state.isV3 && source.username && source.password) {
    try {
      const { data: loginResp } = await http({
        url: `${state.server}/api/auth/login`,
        method: 'POST',
        data: { username: source.username, password: source.password },
      })
      const token = loginResp?.data?.token
      if (token) state.headers.Authorization = token
    } catch {}
  }

  state.initialized = true
  return state
}

// 构造期 init 按 ext 指纹做模块级缓存 —— factory 每次 new(每翻一页都 createAdapter),
// 无缓存的话 alist 源每页重复打 /api/public/settings + /api/auth/login(2026-09 审查 P2)。
// 失败不缓存,下次可重试;容量封顶 FIFO。
const initStateCache = new Map<string, Promise<AlistInitState>>()
const INIT_CACHE_MAX = 32

function getAlistInit(ext: string): Promise<AlistInitState> {
  const cached = initStateCache.get(ext)
  if (cached) return cached
  const p = initAlistSource(ext).catch((e) => {
    console.warn('[t3-alist] 初始化失败(检查 ext 的 server 地址与网络):', (e as Error)?.message || e)
    initStateCache.delete(ext)
    return emptyState()
  })
  initStateCache.set(ext, p)
  if (initStateCache.size > INIT_CACHE_MAX) {
    const first = initStateCache.keys().next().value
    if (first !== undefined) initStateCache.delete(first)
  }
  return p
}

export class T3AlistAdapter implements ICmsAdapter {
  readonly capabilities = fullCmsCapabilities()
  private server: string = ''
  private headers: Record<string, any> = {}
  private startPage: string = '/'
  private isV3: boolean = true
  private pageSize: number = 30
  private initialized: boolean = false
  private initState?: Promise<AlistInitState>

  constructor(url: string, options?: { ext?: string }) {
    // 构造即初始化(2026-09 审计 P0:此前 init() 无任何调用方,initialized 恒 false,
    // t3-alist 源完全不可用)。init 是异步的(拉 settings/登录),构造器不 await ——
    // 各方法经 ensureReady() 等待初始化完成,未配置 ext 或初始化失败按未初始化降级。
    if (options?.ext) {
      this.initState = getAlistInit(options.ext)
    }
  }

  /** 等待构造期启动的初始化并把共享 state 拷入实例;未配置 ext 或失败 → false(调用方降级)。 */
  private async ensureReady(): Promise<boolean> {
    if (!this.initState) return false
    const s = await this.initState
    if (!s.initialized) return false
    this.server = s.server
    this.headers = s.headers
    this.startPage = s.startPage
    this.isV3 = s.isV3
    this.pageSize = s.pageSize
    this.initialized = true
    return true
  }

  async getCategories(): Promise<CmsCategory[]> {
    return [{ id: 'default', name: '默认' }]
  }

  async getVideoList(tid: string, page: number): Promise<CmsVideoList> {
    if (!(await this.ensureReady())) return { page, pageCount: 0, total: 0, list: [] }

    const path = tid === 'default' ? this.startPage : tid
    const apiPath = this.isV3 ? '/api/fs/list' : '/api/public/path'

    const { data: resp } = await http({
      url: `${this.server}${apiPath}`,
      method: 'POST',
      data: {
        path,
        ...(this.isV3 ? { page, per_page: this.pageSize } : { page_num: page, page_size: this.pageSize }),
      },
      headers: this.headers,
    })

    const parent = path.endsWith('/') ? path : `${path}/`
    const rawContent = this.isV3 ? resp?.data?.content : resp?.data?.files?.[0]
    const rawList: any[] = Array.isArray(rawContent) ? rawContent : []

    const list = rawList
      .filter((v: any) => v.name)
      .map((v: any) => ({
        id: parent + v.name + (this.isFolder(v) ? '/' : ''),
        name: (v.name || '').replace(/[$#]/g, '_'),
        pic: this.getPic(v),
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: '',
        last: this.getSize(v),
      }))

    const total = Number(resp?.data?.total) || 0
    return {
      page,
      pageCount: total > 0 ? Math.ceil(total / this.pageSize) : 0,
      total,
      list,
    }
  }

  async getVideoDetail(id: string): Promise<CmsVideoDetail> {
    if (!(await this.ensureReady())) throw new Error('alist 源未初始化(检查 ext 的 server 地址与网络)')

    const apiPath = this.isV3 ? '/api/fs/get' : '/api/public/path'
    const { data: resp } = await http({
      url: `${this.server}${apiPath}`,
      method: 'POST',
      data: { path: id },
      headers: this.headers,
    })

    const v = this.isV3 ? resp?.data : resp?.data?.files?.[0]
    if (!v) throw new Error('Video not found')

    const rawUrl = this.isV3 ? v.raw_url : v.url
    return {
      id: String(v.id ?? id),
      name: v.name ?? '',
      pic: this.getPic(v),
      type: '',
      year: '',
      area: '',
      actor: '',
      director: '',
      desc: '',
      last: this.getSize(v),
      playFlags: ['默认'],
      playUrls: [[rawUrl || '']],
    }
  }

  async getPlayUrl(playFlag: string, playUrl: string): Promise<CmsPlayUrl[]> {
    return [{ url: playUrl }]
  }

  async search(keyword: string, page: number): Promise<CmsVideoList> {
    if (!(await this.ensureReady())) return { page, pageCount: 0, total: 0, list: [] }

    const apiPath = this.isV3 ? '/api/fs/search' : '/api/public/search'
    const { data: resp } = await http({
      url: `${this.server}${apiPath}`,
      method: 'POST',
      data: {
        path: '/',
        keywords: keyword,
        parent: '/',
        page,
        per_page: this.pageSize,
        scope: 0,
      },
      headers: this.headers,
    })

    const rawContent = this.isV3 ? resp?.data?.content : resp?.data?.files?.[0]
    const rawList: any[] = Array.isArray(rawContent) ? rawContent : []

    const list = rawList
      .filter((v: any) => v.name)
      .map((v: any) => ({
        id: `${v.parent}${v.name}`,
        name: (v.name || '').replace(/[$#]/g, '_'),
        pic: this.getPic(v),
        type: '',
        year: '',
        area: '',
        actor: '',
        director: '',
        desc: '',
        last: this.getSize(v),
      }))

    return { page, pageCount: 0, total: rawList.length, list }
  }

  private isFolder(data: any): boolean { return data.type === 1 }
  private getPic(data: any): string {
    return this.isV3 ? data.thumb : data.thumbnail
  }
  private getSize(data: any): string {
    const sizes = ['KB', 'MB', 'GB', 'TB']
    let sz = data.size || 0
    let i = 0
    while (sz >= 1024 && i < sizes.length - 1) { sz /= 1024; i++ }
    return `${sz.toFixed(2)} ${sizes[i]}`
  }
}
