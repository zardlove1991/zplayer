// packages/shared/src/pan/__tests__/pan-client.test.ts
// pan client 单测：地址规范化 / 请求头 / 链接归一化 / 搜索与检测的 URL、参数、错误映射 / 竞态守卫。
// 响应夹具按真实契约构造：2026-09-19 对 ghcr.io/fish2018/pansou:latest 实测 + 源码（model/response.go）
// 核对——成功响应为 {code:0, message:"success", data:{...}} 信封（README 的扁平示例已过时），
// results 带 omitempty（0 结果时字段缺失），datetime 为 RFC3339，鉴权 401 走 {error, code:"AUTH_..."} 形态。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import {
  PanError, buildPanHeaders, normalizePanBaseUrl, normalizePanLink,
  panCheckLinks, panHealth, panLogin, panSearch,
} from '../client'
import { invalidatePanHealthCache, usePanSearch } from '../composables/usePanSearch'
import { usePanStore } from '../stores/pan'

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({
    data: {},
    statusCode: 200,
  })

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

const fake = new FakeHttpClient()

/** RFC3339 → 本地显示串（与 client.formatPanDatetime 同一 Date 管线，测试不固定时区） */
function fmtLocal(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// data 层（pansou model.SearchResponse 形态）
const pansouSearchData = {
  total: 1,
  results: [
    {
      message_id: '123',
      unique_id: 'tg:123',
      channel: 'tgsearchers3',
      datetime: '2026-09-01T12:00:00Z',
      title: '某电影 4K 合集',
      content: '夸克+百度',
      tags: ['电影'],
      links: [
        { type: 'quark', url: 'https://pan.quark.cn/s/abc', password: '8x2k', datetime: '2026-09-01T12:00:00Z' },
        { type: 'baidu', url: 'https://pan.baidu.com/s/xyz', password: 'yx3a', work_title: '第二部' },
      ],
    },
  ],
  merged_by_type: {
    quark: [
      { url: 'https://pan.quark.cn/s/abc', password: '8x2k', note: '4K 合集', datetime: '2026-09-01T12:00:00Z', source: 'tg:tgsearchers3' },
    ],
  },
}

// 信封形态（新版实际响应）
const pansouSearchBody = { code: 0, message: 'success', data: pansouSearchData }

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  // 健康检查缓存是模块级，按 地址|token 键控；清掉防用例间污染
  invalidatePanHealthCache()
})

describe('normalizePanBaseUrl', () => {
  it('去尾斜杠 / 补 http:// 协议', () => {
    expect(normalizePanBaseUrl('http://192.168.1.10:8888/')).toBe('http://192.168.1.10:8888')
    expect(normalizePanBaseUrl('  192.168.1.10:8888  ')).toBe('http://192.168.1.10:8888')
    expect(normalizePanBaseUrl('https://pansou.example.com//')).toBe('https://pansou.example.com')
  })

  it('空地址 / 非 http 协议抛 config 类 PanError', () => {
    expect(() => normalizePanBaseUrl('  ')).toThrowError(PanError)
    try {
      normalizePanBaseUrl('ftp://x')
    }
    catch (err) {
      expect((err as PanError).kind).toBe('config')
    }
  })
})

describe('buildPanHeaders', () => {
  it('空 token 不产出 Authorization 头', () => {
    expect(buildPanHeaders('')).toEqual({})
    expect(buildPanHeaders('  ')).toEqual({})
  })
  it('非空 token 产出 Bearer 头', () => {
    expect(buildPanHeaders(' tk1 ')).toEqual({ Authorization: 'Bearer tk1' })
  })
})

describe('normalizePanLink', () => {
  it('按 pansou Link 结构归一化：type/password/work_title/datetime(RFC3339→显示串)', () => {
    const link = normalizePanLink({ type: 'QUARK', url: 'https://a.cn/s/1', password: ' ab12 ', work_title: '第一季', datetime: '2026-09-01T12:00:00Z', note: '全集', source: 'tg:x' })
    expect(link).toMatchObject({
      url: 'https://a.cn/s/1',
      password: 'ab12',
      diskType: 'quark',
      workTitle: '第一季',
      note: '全集',
      source: 'tg:x',
      datetime: fmtLocal('2026-09-01T12:00:00Z'),
    })
  })
  it('容忍字段名漂移与无法解析的日期（原样保留）', () => {
    expect(normalizePanLink({ href: 'https://a.cn/s/2', pwd: 'zz', disk_type: 'baidu' })?.diskType).toBe('baidu')
    // 纯日期串其实可被 Date.parse 解析（按 UTC 0 点）；真正解析不了的文本原样保留
    expect(normalizePanLink({ url: 'https://a.cn/s/3', datetime: '3天前' })?.datetime).toBe('3天前')
  })
  it('无有效 url 返回 null', () => {
    expect(normalizePanLink(null)).toBeNull()
    expect(normalizePanLink({ url: '  ' })).toBeNull()
    expect(normalizePanLink({})).toBeNull()
  })
})

describe('panSearch', () => {
  it('POST /api/search 携带 kw/res/cloud_types，解信封并归一化（含 merged_by_type 注入分组键为类型）', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const res = await panSearch(
      { baseURL: 'http://192.168.1.10:8888', token: 'tk' },
      '  速度与激情 ',
      { cloudTypes: ['quark', 'baidu'] },
    )

    expect(captured!.url).toBe('http://192.168.1.10:8888/api/search')
    expect(captured!.method).toBe('POST')
    expect(captured!.headers!.Authorization).toBe('Bearer tk')
    expect(captured!.data).toMatchObject({
      kw: '速度与激情',
      res: 'merge',
      src: 'all',
      cloud_types: ['quark', 'baidu'],
    })
    expect(res.total).toBe(1)
    expect(res.results[0]!.title).toBe('某电影 4K 合集')
    expect(res.results[0]!.datetime).toBe(fmtLocal('2026-09-01T12:00:00Z'))
    expect(res.results[0]!.links).toHaveLength(2)
    expect(res.results[0]!.links[0]).toMatchObject({ url: 'https://pan.quark.cn/s/abc', password: '8x2k', diskType: 'quark' })
    expect(res.results[0]!.links[1]).toMatchObject({ url: 'https://pan.baidu.com/s/xyz', password: 'yx3a', diskType: 'baidu', workTitle: '第二部' })
    expect(res.mergedByType?.quark).toHaveLength(1)
    expect(res.mergedByType?.quark?.[0]).toMatchObject({ diskType: 'quark', note: '4K 合集', source: 'tg:tgsearchers3' })
  })

  it('兼容旧版扁平响应（无信封）', async () => {
    fake.requestImpl = async () => ({ data: pansouSearchData, statusCode: 200 })
    const res = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw')
    expect(res.results).toHaveLength(1)
  })

  it('0 结果：results 字段缺失（omitempty）返回空数组而非报错', async () => {
    // 实测夹具：{"code":0,"message":"success","data":{"total":0}}
    fake.requestImpl = async () => ({ data: { code: 0, message: 'success', data: { total: 0 } }, statusCode: 200 })
    const res = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw')
    expect(res.total).toBe(0)
    expect(res.results).toEqual([])
  })

  it('异步插件模式：results 空但 merged_by_type 有链接 → 合成展示条目', async () => {
    // 2026-09-19 本地实例实测形态：total:6, results 缺失, merged_by_type 已有真实链接
    fake.requestImpl = async () => ({
      data: {
        code: 0,
        message: 'success',
        data: {
          total: 6,
          merged_by_type: {
            quark: [{ url: 'https://pan.quark.cn/s/1', password: 'ab', note: 'n1' }],
            baidu: [{ url: 'https://pan.baidu.com/s/2', password: 'cd' }],
          },
        },
      },
      statusCode: 200,
    })
    const res = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw')
    // total 同步改为合成后的条目数（2 组），与服务端返回的链接数口径区分
    expect(res.total).toBe(2)
    expect(res.results).toHaveLength(2)
    expect(res.results[0]).toMatchObject({ title: '夸克网盘（1 条）' })
    expect(res.results[0]!.links[0]).toMatchObject({ url: 'https://pan.quark.cn/s/1', diskType: 'quark' })
    expect(res.results[1]!.links[0]).toMatchObject({ url: 'https://pan.baidu.com/s/2', diskType: 'baidu' })
  })

  it('401（鉴权中间件 {error, code:"AUTH_..."} 形态）→ auth 类错误并透传 error 文案', async () => {
    fake.requestImpl = async () => ({
      data: { error: '未授权：缺少认证令牌', code: 'AUTH_TOKEN_MISSING' },
      statusCode: 401,
    })
    const err = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw').catch(e => e)
    expect(err).toBeInstanceOf(PanError)
    expect((err as PanError).kind).toBe('auth')
    expect((err as PanError).message).toContain('Token')
  })

  it('非 2xx 错误信封（{code:400, message}）→ http 类错误', async () => {
    fake.requestImpl = async () => ({ data: { code: 400, message: '关键词不能为空' }, statusCode: 400 })
    const err = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw').catch(e => e)
    expect((err as PanError).kind).toBe('http')
    expect((err as PanError).message).toContain('关键词不能为空')
  })

  it('2xx 但信封 code 非 0 → http 类错误', async () => {
    fake.requestImpl = async () => ({ data: { code: 500, message: '搜索失败: upstream' }, statusCode: 200 })
    const err = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw').catch(e => e)
    expect((err as PanError).kind).toBe('http')
  })

  it('非 JSON 响应 → parse 类错误', async () => {
    fake.requestImpl = async () => ({ data: '<html>502</html>' as any, statusCode: 200 })
    const err = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw').catch(e => e)
    expect((err as PanError).kind).toBe('parse')
  })

  it('传输层抛错 → network 类错误', async () => {
    fake.requestImpl = async () => {
      throw new Error('fetch failed')
    }
    const err = await panSearch({ baseURL: 'http://x:8888', token: '' }, 'kw').catch(e => e)
    expect((err as PanError).kind).toBe('network')
  })

  it('空关键词不发请求直接抛 config', async () => {
    let called = false
    fake.requestImpl = async () => {
      called = true
      return { data: pansouSearchBody, statusCode: 200 }
    }
    await expect(panSearch({ baseURL: 'http://x:8888', token: '' }, '  ')).rejects.toThrowError(PanError)
    expect(called).toBe(false)
  })
})

describe('panCheckLinks', () => {
  it('POST items（snake_case 入参），解信封取 data.results 并归一化 state', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return {
        data: {
          code: 0,
          message: 'success',
          data: { results: [{ disk_type: 'quark', url: 'https://pan.quark.cn/s/abc', state: 'ok', cache_hit: true }] },
        },
        statusCode: 200,
      }
    }

    const results = await panCheckLinks(
      { baseURL: 'http://x:8888', token: '' },
      [{ diskType: 'quark', url: 'https://pan.quark.cn/s/abc', password: '8x2k' }],
    )

    expect(captured!.url).toBe('http://x:8888/api/check/links')
    expect(captured!.data).toEqual({
      items: [{ disk_type: 'quark', url: 'https://pan.quark.cn/s/abc', password: '8x2k' }],
    })
    expect(results[0]).toMatchObject({ diskType: 'quark', state: 'ok' })
  })

  it('空 items 不发请求', async () => {
    let called = false
    fake.requestImpl = async () => {
      called = true
      return { data: {}, statusCode: 200 }
    }
    const results = await panCheckLinks({ baseURL: 'http://x:8888', token: '' }, [])
    expect(results).toEqual([])
    expect(called).toBe(false)
  })
})

describe('panLogin', () => {
  it('登录成功解信封取 token/expires_at/username', async () => {
    let captured: HttpRequestOptions | undefined
    fake.requestImpl = async (options) => {
      captured = options
      return {
        data: { code: 0, message: 'success', data: { token: 'jwt-abc', expires_at: 1730000000, username: 'admin' } },
        statusCode: 200,
      }
    }

    const result = await panLogin({ baseURL: 'http://x:8888', token: '' }, ' admin ', 'pw123')

    expect(captured!.url).toBe('http://x:8888/api/auth/login')
    expect(captured!.data).toEqual({ username: 'admin', password: 'pw123' })
    expect(result).toEqual({ token: 'jwt-abc', expiresAt: 1730000000, username: 'admin' })
  })

  it('兼容扁平登录响应（实测：/api/auth/login 不套信封）', async () => {
    fake.requestImpl = async () => ({
      data: { token: 'jwt-flat', expires_at: 1730000000, username: 'admin' },
      statusCode: 200,
    })
    const result = await panLogin({ baseURL: 'http://x:8888', token: '' }, 'admin', 'pw')
    expect(result.token).toBe('jwt-flat')
  })

  it('401（账号密码错）→ auth 类错误透传服务端文案；403 → 服务未开鉴权', async () => {
    fake.requestImpl = async () => ({ data: { error: '用户名或密码错误' }, statusCode: 401 })
    const err1 = await panLogin({ baseURL: 'http://x:8888', token: '' }, 'a', 'b').catch(e => e)
    expect((err1 as PanError).kind).toBe('auth')
    expect((err1 as PanError).message).toContain('密码错误')

    fake.requestImpl = async () => ({ data: { error: '认证功能未启用' }, statusCode: 403 })
    const err2 = await panLogin({ baseURL: 'http://x:8888', token: '' }, 'a', 'b').catch(e => e)
    expect((err2 as PanError).kind).toBe('http')
    expect((err2 as PanError).message).toContain('未开启鉴权')
  })

  it('缺账号密码不发请求抛 config', async () => {
    let called = false
    fake.requestImpl = async () => {
      called = true
      return { data: {}, statusCode: 200 }
    }
    await expect(panLogin({ baseURL: 'http://x:8888', token: '' }, '', '')).rejects.toThrowError(PanError)
    expect(called).toBe(false)
  })
})

describe('panHealth', () => {
  it('正常返回归一化 authEnabled（health 为扁平 gin.H，无信封）', async () => {
    fake.requestImpl = async () => ({
      data: { status: 'ok', auth_enabled: false, plugins_enabled: true, channels: ['tgsearchers3'] },
      statusCode: 200,
    })
    const health = await panHealth({ baseURL: 'http://x:8888', token: '' })
    expect(health).toEqual({ authEnabled: false })
  })

  it('401/403 归一化为 authEnabled: true 而非抛错', async () => {
    fake.requestImpl = async () => ({ data: { error: '未授权：缺少认证令牌' }, statusCode: 401 })
    const health = await panHealth({ baseURL: 'http://x:8888', token: '' })
    expect(health).toEqual({ authEnabled: true })
  })
})

describe('usePanSearch 竞态与历史', () => {
  it('搜索落地后自动批量检测，失效链接写入 checkedStates（视图层据此过滤）', async () => {
    fake.requestImpl = async (options) => {
      if (options.url.endsWith('/api/health')) {
        return { data: { status: 'ok', auth_enabled: false }, statusCode: 200 }
      }
      if (options.url.endsWith('/api/check/links')) {
        return {
          data: {
            code: 0,
            message: 'success',
            data: { results: [{ disk_type: 'quark', url: 'https://pan.quark.cn/s/abc', state: 'bad' }] },
          },
          statusCode: 200,
        }
      }
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('kw')
    // 自动检测是后台任务（不阻塞结果展示），轮询等它落地
    await vi.waitFor(() => {
      expect(ctx.checkedStates.value['quark|https://pan.quark.cn/s/abc']).toBe('bad')
    })
  })

  it('uncertain + summary 死亡关键词 → 直接判 bad（不发页面嗅探请求）', async () => {
    const urls: string[] = []
    fake.requestImpl = async (options) => {
      urls.push(options.url)
      if (options.url.endsWith('/api/health')) {
        return { data: { status: 'ok', auth_enabled: false }, statusCode: 200 }
      }
      if (options.url.endsWith('/api/check/links')) {
        return {
          data: {
            code: 0,
            message: 'success',
            data: { results: [{ disk_type: 'baidu', url: 'https://pan.baidu.com/s/1x', state: 'uncertain', summary: '分享已取消' }] },
          },
          statusCode: 200,
        }
      }
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('kw')
    await vi.waitFor(() => {
      expect(ctx.checkedStates.value['baidu|https://pan.baidu.com/s/1x']).toBe('bad')
    })
    // summary 快判命中，不应触发页面嗅探（嗅探 URL 是分享链接本身，非 /api/）
    expect(urls.some(u => u.startsWith('https://pan.baidu.com'))).toBe(false)
  })

  it('uncertain + summary 无信息（need verify）→ 嗅探页面死亡标记判 bad', async () => {
    fake.requestImpl = async (options) => {
      if (options.url.endsWith('/api/health')) {
        return { data: { status: 'ok', auth_enabled: false }, statusCode: 200 }
      }
      if (options.url.endsWith('/api/check/links')) {
        return {
          data: {
            code: 0,
            message: 'success',
            data: { results: [{ disk_type: 'baidu', url: 'https://pan.baidu.com/s/1dead', state: 'uncertain', summary: 'need verify' }] },
          },
          statusCode: 200,
        }
      }
      if (options.url.startsWith('https://pan.baidu.com/s/')) {
        return { data: '<html>百度网盘 页面不存在</html>', statusCode: 200 }
      }
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('kw')
    await vi.waitFor(() => {
      expect(ctx.checkedStates.value['baidu|https://pan.baidu.com/s/1dead']).toBe('bad')
    })
  })

  it('嗅探到存活标记 → 保持 uncertain（不误杀有效链接）', async () => {
    fake.requestImpl = async (options) => {
      if (options.url.endsWith('/api/health')) {
        return { data: { status: 'ok', auth_enabled: false }, statusCode: 200 }
      }
      if (options.url.endsWith('/api/check/links')) {
        return {
          data: {
            code: 0,
            message: 'success',
            data: { results: [{ disk_type: 'baidu', url: 'https://pan.baidu.com/s/1alive', state: 'uncertain', summary: 'need verify' }] },
          },
          statusCode: 200,
        }
      }
      if (options.url.startsWith('https://pan.baidu.com/s/')) {
        return { data: '<html>保存到网盘 提取文件</html>', statusCode: 200 }
      }
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('kw')
    // 等自动检测 + 嗅探链路走完
    await vi.waitFor(() => {
      expect(ctx.checkedStates.value['baidu|https://pan.baidu.com/s/1alive']).toBe('uncertain')
    })
  })

  it('连续两次 search，旧响应不落地', async () => {
    let resolveFirst!: (v: HttpResponse<any>) => void
    const first = new Promise<HttpResponse<any>>((resolve) => {
      resolveFirst = resolve
    })
    const calls: HttpRequestOptions[] = []
    fake.requestImpl = async (options) => {
      calls.push(options)
      if (calls.length === 1) return first
      return { data: { code: 0, message: 'success', data: { total: 0 } }, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    const p1 = ctx.search('第一个关键词')
    // 第二次搜索使第一次的在途响应变 stale
    const p2 = ctx.search('第二个关键词')
    resolveFirst({ data: pansouSearchBody, statusCode: 200 })
    await Promise.all([p1, p2])

    // stale 响应被丢弃，results 保持为第二次搜索（空）的结果
    expect(ctx.lastKw.value).toBe('第二个关键词')
    expect(ctx.results.value).toEqual([])
    expect(ctx.loading.value).toBe(false)
    // 历史只记录了落地那次（第二次空结果不记历史）
    expect(store.searchHistory).toEqual([])
  })

  it('健康检查发现鉴权开启且未配 token → 不发搜索请求直接报 auth 错', async () => {
    const urls: string[] = []
    fake.requestImpl = async (options) => {
      urls.push(options.url)
      if (options.url.endsWith('/api/health')) {
        return { data: { status: 'ok', auth_enabled: true }, statusCode: 200 }
      }
      return { data: pansouSearchBody, statusCode: 200 }
    }

    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('关键词')

    expect(ctx.error.value?.kind).toBe('auth')
    // 只有 health 请求，没有 /api/search
    expect(urls.every(u => u.endsWith('/api/health'))).toBe(true)
  })

  it('搜索有结果时记录历史，去重且置顶', async () => {
    fake.requestImpl = async () => ({ data: pansouSearchBody, statusCode: 200 })
    const store = usePanStore()
    store.setConfig({ baseURL: 'http://x:8888' })

    const ctx = usePanSearch()
    await ctx.search('第一')
    await ctx.search('第二')
    await ctx.search('第一')

    expect(store.searchHistory[0]).toBe('第一')
    expect(store.searchHistory).toEqual(['第一', '第二'])
  })
})
