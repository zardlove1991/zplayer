import { http } from '@zplayer/shared/core'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'

export class T3AlistAdapter implements ICmsAdapter {
  private server: string = ''
  private headers: Record<string, any> = {}
  private startPage: string = '/'
  private showAll: boolean = false
  private isV3: boolean = true
  private pageSize: number = 30
  private initialized: boolean = false

  constructor(url: string, options?: { ext?: string }) {
    // ext contains alist source config; init lazily
  }

  async init(ext: string) {
    let source: any = {}
    try {
      source = JSON.parse(ext)
    } catch {
      if (ext.startsWith('http')) {
        const { data } = await http({ url: ext })
        try { source = JSON.parse(data) } catch { return }
      }
    }

    const server = (source.server || '').replace(/\/+$/, '')
    if (!server) return
    this.server = server
    this.startPage = source.startPage || '/'
    this.showAll = source.showAll || false

    if (source.headers) {
      try { this.headers = JSON.parse(source.headers) } catch { this.headers = {} }
    }

    const params: any = {}
    if (source.params) {
      try { Object.assign(params, JSON.parse(source.params)) } catch {}
    }

    const { data: resp } = await http({
      url: `${this.server}/api/public/settings`,
      headers: this.headers,
    })

    const rawData = resp?.data
    if (Array.isArray(rawData)) {
      this.isV3 = false
      this.pageSize = Number(rawData.find((x: any) => x.key === 'default page size')?.value) || 30
    } else {
      this.isV3 = true
      this.pageSize = Number(rawData?.default_page_size) || 30
    }

    // Login if credentials provided
    if (this.isV3 && source.username && source.password) {
      try {
        const { data: loginResp } = await http({
          url: `${this.server}/api/auth/login`,
          method: 'POST',
          data: { username: source.username, password: source.password },
        })
        const token = loginResp?.data?.token
        if (token) this.headers.Authorization = token
      } catch {}
    }

    this.initialized = true
  }

  async getCategories(): Promise<CmsCategory[]> {
    return [{ id: 'default', name: '默认' }]
  }

  async getVideoList(tid: string, page: number): Promise<CmsVideoList> {
    if (!this.initialized) return { page, pageCount: 0, total: 0, list: [] }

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
    if (!this.initialized) throw new Error('Not initialized')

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
    if (!this.initialized) return { page, pageCount: 0, total: 0, list: [] }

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
    const pic = this.isV3 ? data.thumb : data.thumbnail
    if (pic) return pic
    return this.isFolder(data) ? '' : ''
  }
  private getSize(data: any): string {
    const sizes = ['KB', 'MB', 'GB', 'TB']
    let sz = data.size || 0
    let i = 0
    while (sz >= 1024 && i < sizes.length - 1) { sz /= 1024; i++ }
    return `${sz.toFixed(2)} ${sizes[i]}`
  }
}
