// packages/shared/src/emby/__tests__/emby-client.test.ts
// 单测：地址规范化 / 登录双发 body（Emby/Jellyfin 兼容）/ 401 语义化 / Items 宽容解析 /
// store CRUD + markAuthed/clearAuth / upsertEmbySite（emby Site 自动生成）/
// adapter 模型映射（Views→分类、Items→列表、Series→季集、PlaybackInfo→直链）/
// useSync 隐私红线（服务器凭据不得进云同步）。
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { authenticateByName, embyImageUrl, embyStreamUrl, fetchItems, fetchViews, normalizeEmbyBase } from '../client'
import { useEmbyStore } from '../stores/emby'
import { useEmbyServers } from '../composables/useEmbyServers'
import { EmbyAdapter } from '../../video/adapters/emby'
import { useSiteStore } from '../../video/stores/site'

// ─────────────────────────── HTTP 桩 ───────────────────────────

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  lastOptions: HttpRequestOptions | null = null

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.lastOptions = options
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(url: string, data?: any, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'POST', data, ...opts })).data
  }
}

let fake: FakeHttpClient

beforeEach(() => {
  setActivePinia(createPinia())
  fake = new FakeHttpClient()
  setPlatformHttp({ client: fake, proxyUrl: (u: string) => u, proxyResourceUrl: (u: string) => u })
})

// ─────────────────────────── 地址规范化 ───────────────────────────

describe('normalizeEmbyBase', () => {
  it('去尾 /、保留 /emby 部署路径', () => {
    expect(normalizeEmbyBase('https://emby.example.com:8096/')).toBe('https://emby.example.com:8096')
    expect(normalizeEmbyBase('https://x.example.com/emby/')).toBe('https://x.example.com/emby')
  })
  it('空地址 / 非 http 协议报 config 错', () => {
    expect(() => normalizeEmbyBase('  ')).toThrow(/服务器地址/)
    expect(() => normalizeEmbyBase('ftp://x')).toThrow(/http/)
  })
})

// ─────────────────────────── 登录 ───────────────────────────

describe('authenticateByName', () => {
  it('双发 Pw/Password + X-Emby-Authorization 头；成功回填 token/userId', async () => {
    fake.requestImpl = async (opts) => {
      expect(opts.url).toBe('https://e.example.com/Users/AuthenticateByName')
      expect(opts.method).toBe('POST')
      const body = opts.data as any
      expect(body.Username).toBe('alice')
      expect(body.Pw).toBe('secret')
      expect(body.Password).toBe('secret')
      expect(String(opts.headers?.['X-Emby-Authorization'])).toContain('MediaBrowser Client="zplayer"')
      expect(String(opts.headers?.['X-Emby-Authorization'])).toContain('DeviceId="dev-1"')
      return { data: { AccessToken: 'tok1', User: { Id: 'u1', Name: 'alice' } }, statusCode: 200 }
    }
    const r = await authenticateByName({ baseUrl: 'https://e.example.com', deviceId: 'dev-1' }, 'alice', 'secret')
    expect(r).toMatchObject({ accessToken: 'tok1', userId: 'u1', username: 'alice' })
  })

  it('401 → auth 语义化错误（用户名或密码错误）', async () => {
    fake.requestImpl = async () => ({ data: {}, statusCode: 401 })
    await expect(authenticateByName({ baseUrl: 'https://e.example.com', deviceId: 'd' }, 'a', 'b'))
      .rejects.toThrow(/用户名或密码错误/)
  })

  it('成功响应缺 AccessToken → parse 错误', async () => {
    fake.requestImpl = async () => ({ data: { User: {} }, statusCode: 200 })
    await expect(authenticateByName({ baseUrl: 'https://e.example.com', deviceId: 'd' }, 'a', 'b'))
      .rejects.toThrow(/AccessToken/)
  })
})

// ─────────────────────────── 查询 ───────────────────────────

describe('fetchViews / fetchItems', () => {
  it('Views：宽容解析 Items/TotalRecordCount', async () => {
    fake.requestImpl = async (opts) => {
      expect(opts.url).toContain('/Users/u1/Views')
      return { data: { Items: [{ Id: 'v1', Name: '电影', CollectionType: 'movies' }], TotalRecordCount: 1 }, statusCode: 200 }
    }
    const r = await fetchViews({ baseUrl: 'https://e.example.com', accessToken: 'tok' }, 'u1')
    expect(r.Items).toHaveLength(1)
    // 登录后请求带 X-Emby-Token
    expect((fake.lastOptions!.headers as any)['X-Emby-Token']).toBe('tok')
  })

  it('Items：分页/搜索参数透传；缺字段视为空', async () => {
    fake.requestImpl = async (opts) => {
      expect(opts.url).toContain('/Users/u1/Items?')
      expect(opts.url).toContain('ParentId=v1')
      expect(opts.url).toContain('StartIndex=50')
      return { data: {}, statusCode: 200 }
    }
    const r = await fetchItems({ baseUrl: 'https://e.example.com', accessToken: 'tok' }, 'u1', { parentId: 'v1', startIndex: 50, limit: 50 })
    expect(r.Items).toEqual([])
    expect(r.TotalRecordCount).toBe(0)
  })
})

// ─────────────────────────── store + composable ───────────────────────────

describe('emby store + useEmbyServers', () => {
  it('addAndLogin：登录成功 → store 回填 + emby Site 自动生成', async () => {
    fake.requestImpl = async () => ({ data: { AccessToken: 'tok9', User: { Id: 'u9', Name: 'bob' } }, statusCode: 200 })
    const { addAndLogin } = useEmbyServers()
    const siteStore = useSiteStore()
    const server = await addAndLogin({ baseUrl: 'https://e.example.com', username: 'bob', password: 'pw' })
    expect(server.accessToken).toBe('tok9')
    const site = siteStore.sites.find(s => s.id === `emby_${server.id}`)
    expect(site).toMatchObject({ url: 'https://e.example.com', type: 'emby', ext: { serverId: server.id } })
  })

  it('addAndLogin 失败：store 不留残迹、Site 不生成', async () => {
    fake.requestImpl = async () => ({ data: {}, statusCode: 401 })
    const { addAndLogin } = useEmbyServers()
    const siteStore = useSiteStore()
    await expect(addAndLogin({ baseUrl: 'https://e.example.com', username: 'x', password: 'y' })).rejects.toThrow()
    expect(useEmbyStore().servers).toHaveLength(0)
    expect(siteStore.sites.filter(s => s.type === 'emby')).toHaveLength(0)
  })

  it('removeServerWithSite：连带移除 emby Site', async () => {
    fake.requestImpl = async () => ({ data: { AccessToken: 't', User: { Id: 'u', Name: 'n' } }, statusCode: 200 })
    const { addAndLogin, removeServerWithSite } = useEmbyServers()
    const siteStore = useSiteStore()
    const server = await addAndLogin({ baseUrl: 'https://e.example.com', username: 'n', password: 'p' })
    removeServerWithSite(server.id)
    expect(useEmbyStore().servers).toHaveLength(0)
    expect(siteStore.sites.find(s => s.id === `emby_${server.id}`)).toBeUndefined()
  })
})

// ─────────────────────────── adapter 模型映射 ───────────────────────────

describe('EmbyAdapter', () => {
  function setupServer() {
    const store = useEmbyStore()
    const server = store.addServer({ name: 'E', baseUrl: 'https://e.example.com', username: 'u' })
    store.markAuthed(server.id, 'tokA', 'uidA')
    return server
  }

  function makeSite(serverId: string) {
    return { id: `emby_${serverId}`, name: 'E', url: 'https://e.example.com', type: 'emby' as const, enabled: true, ext: { serverId } }
  }

  it('缺 serverId 构造直接抛错', () => {
    expect(() => new EmbyAdapter('https://e.example.com', { ext: {} })).toThrow(/serverId/)
  })

  it('getCategories：Views → 分类', async () => {
    const server = setupServer()
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    fake.requestImpl = async () => ({
      data: { Items: [{ Id: 'v1', Name: '电影' }, { Id: '', Name: '坏数据' }], TotalRecordCount: 2 },
      statusCode: 200,
    })
    const cats = await adapter.getCategories()
    expect(cats).toEqual([{ id: 'v1', name: '电影' }])
    void makeSite
  })

  it('getVideoList：Items 分页 → CMS 形态（pic=海报 URL、year/remarks）', async () => {
    const server = setupServer()
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    fake.requestImpl = async (opts) => {
      expect(opts.url).toContain('StartIndex=50')
      return {
        data: {
          Items: [{ Id: 'i1', Name: '流浪地球2', ProductionYear: 2023, CommunityRating: 8.3, Overview: '简介' }],
          TotalRecordCount: 51,
        },
        statusCode: 200,
      }
    }
    const list = await adapter.getVideoList('v1', 2)
    expect(list.list).toHaveLength(1)
    expect(list.list[0]).toMatchObject({ id: 'i1', name: '流浪地球2', year: '2023' })
    expect(list.list[0].pic).toBe('https://e.example.com/Items/i1/Images/Primary?maxWidth=400')
    expect(list.pageCount).toBe(2)
  })

  it('getVideoDetail：Series → 季=playFlags、集=playUrls；Movie → 单线路', async () => {
    const server = setupServer()
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    fake.requestImpl = async (opts) => {
      const url = opts.url!
      if (url.includes('/Shows/s1/Seasons')) {
        return { data: { Items: [{ Id: 'se1', Name: '第 1 季', IndexNumber: 1 }] }, statusCode: 200 }
      }
      if (url.includes('/Shows/s1/Episodes')) {
        return { data: { Items: [{ Id: 'ep1', Name: '第 1 集' }, { Id: 'ep2', Name: '第 2 集' }] }, statusCode: 200 }
      }
      if (url.includes('/Users/uidA/Items/s1')) {
        return { data: { Id: 's1', Name: '某剧', Type: 'Series', ProductionYear: 2024, Overview: 'x' }, statusCode: 200 }
      }
      return { data: {}, statusCode: 404 }
    }
    const d = await adapter.getVideoDetail('s1')
    expect(d.playFlags).toEqual(['第 1 季'])
    expect(d.playUrls).toEqual([['第 1 集$ep1', '第 2 集$ep2']])

    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/Users/uidA/Items/m1')) {
        return { data: { Id: 'm1', Name: '某电影', Type: 'Movie', Overview: 'y' }, statusCode: 200 }
      }
      return { data: {}, statusCode: 404 }
    }
    const dm = await adapter.getVideoDetail('m1')
    expect(dm.playFlags).toEqual(['正片'])
    expect(dm.playUrls).toEqual([['某电影$m1']])
  })

  it('getPlayUrl：DirectStream 直链；需转码报语义化错误', async () => {
    const server = setupServer()
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    fake.requestImpl = async () => ({
      data: { PlaySessionId: 'ps', MediaSources: [{ Id: 'ms1', SupportsDirectStream: true }] },
      statusCode: 200,
    })
    const [play] = await adapter.getPlayUrl('正片', '某集$ep1')
    expect(play.url).toBe('https://e.example.com/Videos/ep1/stream?Static=true&MediaSourceId=ms1&api_key=tokA')

    fake.requestImpl = async () => ({
      data: { MediaSources: [{ Id: 'ms2', TranscodingUrl: '/videos/x/master.m3u8' }] },
      statusCode: 200,
    })
    await expect(adapter.getPlayUrl('正片', 'ep2')).rejects.toThrow(/转码/)
  })

  it('embyStreamUrl/embyImageUrl：token 经 api_key/海报免 token', () => {
    expect(embyStreamUrl({ baseUrl: 'https://e.example.com', accessToken: 'tk' }, 'v1', 'ms1'))
      .toBe('https://e.example.com/Videos/v1/stream?Static=true&MediaSourceId=ms1&api_key=tk')
    expect(embyImageUrl('https://e.example.com/', 'v1')).toBe('https://e.example.com/Items/v1/Images/Primary?maxWidth=400')
  })
})

// ─────────────────────────── 隐私红线 ───────────────────────────

describe('隐私红线', () => {
  it('useSync 不得引入 emby（服务器凭据永不出本机）', () => {
    const source = readFileSync(new URL('../../sync/useSync.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/emby/i)
  })
})

// ─────────────────────────── 进度回报会话（M2） ───────────────────────────

describe('emby 进度回报', () => {
  it('begin → Progress（10s 节流）→ end Stopped；换集先补旧会话 Stopped', async () => {
    const store = useEmbyStore()
    const server = store.addServer({ name: 'E', baseUrl: 'https://e.example.com', username: 'u' })
    store.markAuthed(server.id, 'tokP', 'uidP')

    const posts: { url: string, body: any }[] = []
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/Sessions/Playing')) {
        posts.push({ url: String(opts.url), body: opts.data })
        return { data: {}, statusCode: 204 }
      }
      if (String(opts.url).includes('/Items/ep1/PlaybackInfo')) {
        return { data: { PlaySessionId: 'ps1', MediaSources: [{ Id: 'ms1' }] }, statusCode: 200 }
      }
      return { data: {}, statusCode: 404 }
    }
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    await adapter.getPlayUrl('第 1 季', '第 1 集$ep1')
    // 起播 Playing 已发
    expect(posts.filter(p => p.url.endsWith('/Sessions/Playing'))).toHaveLength(1)

    // Progress：首次立即发（节流窗口外），10s 内第二次被节流
    const { embyReportProgress, endEmbyPlayback } = await import('../progress')
    embyReportProgress(30)
    embyReportProgress(31) // 节流窗口内
    const progressCount = () => posts.filter(p => p.url.includes('/Progress')).length
    expect(progressCount()).toBe(1)
    expect(posts.find(p => p.url.includes('/Progress'))!.body).toMatchObject({ ItemId: 'ep1', PositionTicks: 3e8 })

    // 换集：getPlayUrl 再次调用 → 旧会话先补 Stopped，再开新 Playing
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/Sessions/Playing')) {
        posts.push({ url: String(opts.url), body: opts.data })
        return { data: {}, statusCode: 204 }
      }
      if (String(opts.url).includes('/Items/ep2/PlaybackInfo')) {
        return { data: { PlaySessionId: 'ps2', MediaSources: [{ Id: 'ms2' }] }, statusCode: 200 }
      }
      return { data: {}, statusCode: 404 }
    }
    await adapter.getPlayUrl('第 1 季', '第 2 集$ep2')
    const stopped = posts.filter(p => p.url.includes('/Stopped'))
    expect(stopped).toHaveLength(1)
    expect(stopped[0].body.ItemId).toBe('ep1')
    expect(endEmbyPlayback).toBeDefined()
  })

  it('end 上报 Stopped 后清会话：后续 Progress 不发', async () => {
    const store = useEmbyStore()
    const server = store.addServer({ name: 'E', baseUrl: 'https://e.example.com', username: 'u' })
    store.markAuthed(server.id, 'tokQ', 'uidQ')
    const posts: { url: string, body: any }[] = []
    fake.requestImpl = async (opts) => {
      if (String(opts.url).includes('/Sessions/Playing')) {
        posts.push({ url: String(opts.url), body: opts.data })
        return { data: {}, statusCode: 204 }
      }
      if (String(opts.url).includes('/PlaybackInfo')) {
        return { data: { PlaySessionId: 'ps', MediaSources: [{ Id: 'ms' }] }, statusCode: 200 }
      }
      return { data: {}, statusCode: 404 }
    }
    const adapter = new EmbyAdapter('https://e.example.com', { ext: { serverId: server.id } })
    await adapter.getPlayUrl('正片', '正片$m1')
    const { embyReportProgress, endEmbyPlayback, isEmbyPlaybackActive } = await import('../progress')
    await endEmbyPlayback(100)
    const stopped = posts.filter(p => p.url.includes('/Stopped'))
    expect(stopped).toHaveLength(1)
    expect(stopped[0].body.PositionTicks).toBe(1e9)
    expect(isEmbyPlaybackActive()).toBe(false)
    embyReportProgress(200) // 会话已清，不发
    expect(posts.filter(p => p.url.includes('/Progress'))).toHaveLength(0)
  })

  it('无凭据（未登录服务器）时 begin 不发请求也不报错', async () => {
    const store = useEmbyStore()
    const server = store.addServer({ name: 'E', baseUrl: 'https://e.example.com', username: 'u' })
    // 未 markAuthed → 无 token
    let called = 0
    fake.requestImpl = async () => { called++; return { data: {}, statusCode: 204 } }
    const { beginEmbyPlayback, isEmbyPlaybackActive } = await import('../progress')
    beginEmbyPlayback(server.id, 'i1')
    expect(called).toBe(0)
    expect(isEmbyPlaybackActive()).toBe(false)
  })
})
