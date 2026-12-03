// packages/shared/src/drive/__tests__/quark.test.ts
// 夸克 provider 单测：Cookie 校验 / 列表 URL 与映射 / 详情 / 搜索 / 取链头 / 错误分类。
// 全部走 HTTP 桩，不发真实网络。
import { beforeEach, describe, expect, it } from 'vitest'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { createQuarkProvider, isValidQuarkCookie, normalizeQuarkRoot } from '../providers/quark'
import type { DriveAccount } from '../types'
import { DriveError } from '../types'

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  lastOptions: HttpRequestOptions | null = null
  calls: HttpRequestOptions[] = []

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.lastOptions = options
    this.calls.push(options)
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

const COOKIE = '__pus=token-value; __uid=12345; __kps=abc'

let fake: FakeHttpClient
let account: DriveAccount

beforeEach(() => {
  fake = new FakeHttpClient()
  setPlatformHttp({ client: fake, proxyUrl: (u: string) => u, proxyResourceUrl: (u: string) => u })
  account = { id: 'acc-1', provider: 'quark', name: '测试账号', credential: COOKIE }
})

describe('normalizeQuarkRoot', () => {
  it('把空串 / quark_root / root 统一成 0', () => {
    expect(normalizeQuarkRoot('')).toBe('0')
    expect(normalizeQuarkRoot(undefined)).toBe('0')
    expect(normalizeQuarkRoot('quark_root')).toBe('0')
    expect(normalizeQuarkRoot('root')).toBe('0')
    expect(normalizeQuarkRoot('fid-abc')).toBe('fid-abc')
  })
})

describe('isValidQuarkCookie', () => {
  it('需要 __pus + (__uid | __kps)', () => {
    expect(isValidQuarkCookie(COOKIE)).toBe(true)
    expect(isValidQuarkCookie('__pus=x; __kps=y')).toBe(true)
    expect(isValidQuarkCookie('__uid=1')).toBe(false)
    expect(isValidQuarkCookie('__pus=; __uid=1')).toBe(false)
    expect(isValidQuarkCookie('')).toBe(false)
  })
})

describe('quark.list', () => {
  it('拼出列表 URL 并映射条目', async () => {
    fake.requestImpl = async () => ({
      statusCode: 200,
      data: {
        status: 200,
        code: 0,
        metadata: { _total: 3 },
        data: {
          list: [
            { fid: 'dir-1', pdir_fid: '0', file_name: '电影', file_type: 0, size: 0, updated_at: 1_700_000_000 },
            { fid: 'file-1', pdir_fid: '0', file_name: 'a.mp4', file_type: 1, size: 1024, updated_at: 1_700_000_000_000 },
          ],
        },
      },
    })

    const result = await createQuarkProvider().list(account, 'root', { page: 1, pageSize: 100 })

    const url = String(fake.lastOptions?.url)
    expect(url.startsWith('https://drive-pc.quark.cn/1/clouddrive/file/sort?')).toBe(true)
    expect(url).toContain('pdir_fid=0')
    expect(url).toContain('_page=1')
    expect(url).toContain('_size=100')
    expect(url).toContain('_sort=file_name%3Aasc')
    expect(url).toContain('__dt=1000')

    const headers = fake.lastOptions?.headers ?? {}
    expect(headers.Cookie).toBe(COOKIE)
    expect(headers.Referer).toBe('https://pan.quark.cn/')
    expect(headers.Origin).toBe('https://pan.quark.cn')
    expect(headers['User-Agent']).toContain('Chrome/126')

    expect(result.total).toBe(3)
    // 第 1 页 × 100 条已覆盖 3 条，没有下一页
    expect(result.hasMore).toBe(false)
    expect(result.entries).toHaveLength(2)
    expect(result.entries[0]).toMatchObject({
      provider: 'quark',
      accountId: 'acc-1',
      fileId: 'dir-1',
      parentFileId: '0',
      name: '电影',
      type: 'folder',
    })
    expect(result.entries[1]).toMatchObject({ fileId: 'file-1', type: 'file', size: 1024 })
    // 秒与毫秒都要归一成 ISO
    expect(result.entries[0].updatedAt).toBe(new Date(1_700_000_000_000).toISOString())
    expect(result.entries[1].updatedAt).toBe(new Date(1_700_000_000_000).toISOString())
  })

  it('空列表且无 total 时不报错', async () => {
    fake.requestImpl = async () => ({ statusCode: 200, data: { status: 200, code: 0, data: {} } })
    const result = await createQuarkProvider().list(account, '0')
    expect(result.entries).toEqual([])
    expect(result.total).toBeUndefined()
    expect(result.hasMore).toBe(false)
  })
})

describe('quark.get', () => {
  it('根目录直接返回合成条目，不发请求', async () => {
    const entry = await createQuarkProvider().get(account, '0')
    expect(entry).toMatchObject({ fileId: '0', type: 'folder', name: '根目录' })
    expect(fake.calls).toHaveLength(0)
  })

  it('按 fids 取详情并选中所求项', async () => {
    fake.requestImpl = async () => ({
      statusCode: 200,
      data: {
        status: 200,
        code: 0,
        data: [
          { fid: 'other', pdir_fid: '0', file_name: 'other.mp4', file_type: 1 },
          { fid: 'file-9', pdir_fid: 'dir-1', file_name: 'target.mkv', file_type: 1, size: 2048 },
        ],
      },
    })
    const entry = await createQuarkProvider().get(account, 'file-9')
    expect(String(fake.lastOptions?.url)).toContain('fids=file-9')
    expect(entry.fileId).toBe('file-9')
    expect(entry.name).toBe('target.mkv')
    expect(entry.parentFileId).toBe('dir-1')
  })

  it('找不到文件抛 api 错误', async () => {
    fake.requestImpl = async () => ({ statusCode: 200, data: { status: 200, code: 0, data: [] } })
    await expect(createQuarkProvider().get(account, 'missing')).rejects.toMatchObject({ kind: 'api' })
  })
})

describe('quark.search', () => {
  it('关键词进 q 参数', async () => {
    fake.requestImpl = async () => ({ statusCode: 200, data: { status: 200, code: 0, data: { list: [] } } })
    await createQuarkProvider().search(account, '三体 2023', { pageSize: 20 })
    const url = String(fake.lastOptions?.url)
    expect(url).toContain('/file/search?')
    expect(url).toContain('q=%E4%B8%89%E4%BD%93%202023')
    expect(url).toContain('_size=20')
  })
})

describe('quark.resolveStream', () => {
  it('取链用 POST + 下载 UA，播放头带 x-urlp', async () => {
    fake.requestImpl = async () => ({
      statusCode: 200,
      data: {
        status: 200,
        code: 0,
        data: [{ download_url: 'https://cdn.example.com/path/to/file.mp4?sign=abc' }],
      },
    })

    const stream = await createQuarkProvider().resolveStream(account, 'file-1')
    const opts = fake.lastOptions

    expect(opts?.method).toBe('POST')
    expect(String(opts?.url)).toContain('/file/download?')
    expect(String(opts?.url)).toContain('sys=win32')
    expect(String(opts?.url)).toContain('ve=2.5.56')
    expect(opts?.data).toEqual({ fids: ['file-1'] })
    expect(opts?.headers?.['User-Agent']).toContain('quark-cloud-drive')

    expect(stream.url).toBe('https://cdn.example.com/path/to/file.mp4?sign=abc')
    expect(stream.headers.Cookie).toBe(COOKIE)
    expect(stream.headers['x-urlp']).toBe('/path/to/file.mp4')
    expect(stream.headers.Referer).toBe('https://pan.quark.cn/')
    expect(stream.headers['User-Agent']).toContain('quark-cloud-drive')
    expect(stream.headers['Content-Type']).toBeUndefined()
  })
})

describe('错误分类', () => {
  it('Cookie 不完整时不发请求，直接抛 auth', async () => {
    const bad = { ...account, credential: '__uid=1' }
    await expect(createQuarkProvider().list(bad, '0')).rejects.toMatchObject({ kind: 'auth' })
    expect(fake.calls).toHaveLength(0)
  })

  it('HTTP 401 归为 auth', async () => {
    fake.requestImpl = async () => ({ statusCode: 401, data: '' })
    await expect(createQuarkProvider().list(account, '0')).rejects.toMatchObject({ kind: 'auth', statusCode: 401 })
  })

  it('业务 code 非 0 归为 api 并保留 providerCode', async () => {
    fake.requestImpl = async () => ({ statusCode: 200, data: { status: 'error', code: 23001, message: '参数错误' } })
    const err = await createQuarkProvider().list(account, '0').catch(e => e)
    expect(err).toBeInstanceOf(DriveError)
    expect(err.kind).toBe('api')
    expect(err.providerCode).toBe(23001)
    expect(err.message).toBe('参数错误')
  })
})