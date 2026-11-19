// packages/shared/src/tvbox/__tests__/tvbox-parse.test.ts
// 单测：多仓识别 / 相对路径解析与 ;md5; 后缀 / 源映射（t0-t1-t4-drpys / 跳过原因）/
// lives 映射（epg 模板不导入）/ store CRUD / composable 同步编排（幂等 upsert）/
// useSync 隐私红线（订阅列表不得进云同步）。
// 夹具按 2026-09-27 实测的 qist/tvbox 真实配置形态构造（spec §1.1），真实整包样本验收期补档。
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../core'
import { setPlatformHttp } from '../../core'
import { useSiteStore } from '../../video/stores/site'
import { useIptvStore } from '../../live/stores/iptv'
import { decodeBase58, mapLivesToSources, mapSiteToSite, parseTvboxConfig, resolveRelativeUrl, stripMd5Suffix } from '../parse'
import { fetchTvboxConfig } from '../client'
import { useTvboxStore } from '../stores/tvbox'
import { useTvboxConfig } from '../composables/useTvboxConfig'
import type { TvboxSubscription } from '../types'

// ─────────────────────────── HTTP 桩 ───────────────────────────

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })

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

function stubHttpResponse(data: unknown, statusCode = 200) {
  const fake = new FakeHttpClient()
  fake.requestImpl = async () => ({ data, statusCode })
  setPlatformHttp({ client: fake, proxyUrl: (u: string) => u, proxyResourceUrl: (u: string) => u })
}

const BASE = 'https://example.com/tvbox/'

// ─────────────────────────── 多仓识别 ───────────────────────────

describe('parseTvboxConfig', () => {
  it('顶层 urls 数组识别为多仓（fast.json 形态）', () => {
    const parsed = parseTvboxConfig(JSON.stringify({
      urls: [
        { url: 'https://a.example.com/1.json', name: '仓一' },
        { url: 'https://b.example.com/2.json' },
      ],
    }))
    expect(parsed.kind).toBe('multi')
    if (parsed.kind === 'multi') {
      expect(parsed.entries).toHaveLength(2)
      expect(parsed.entries[0]).toEqual({ name: '仓一', url: 'https://a.example.com/1.json' })
      expect(parsed.entries[1].name).toBeUndefined()
    }
  })

  it('多仓子配置相对 url 相对配置地址展开为绝对地址（spec §6）', () => {
    const parsed = parseTvboxConfig(JSON.stringify({
      urls: [{ url: './dc.json', name: '相对' }, { url: 'https://abs.example.com/a.json' }],
    }), BASE)
    expect(parsed.kind).toBe('multi')
    if (parsed.kind === 'multi') {
      expect(parsed.entries[0].url).toBe('https://example.com/tvbox/dc.json')
      expect(parsed.entries[1].url).toBe('https://abs.example.com/a.json')
    }
  })

  it('urls 全部非法时回退为单配置（sites/lives 视为空）', () => {
    const parsed = parseTvboxConfig(JSON.stringify({ urls: [{ name: 'no url' }] }))
    expect(parsed.kind).toBe('single')
  })

  it('单配置：sites/lives 缺省视为空数组', () => {
    const parsed = parseTvboxConfig(JSON.stringify({ spider: './jar/x.jar;md5;e58c3a2975d24db4978065ab895cf297' }))
    expect(parsed.kind).toBe('single')
    if (parsed.kind === 'single') {
      expect(parsed.sites).toEqual([])
      expect(parsed.lives).toEqual([])
    }
  })

  it('非法 JSON / 非对象结构给出语义化错误', () => {
    expect(() => parseTvboxConfig('<html>502</html>')).toThrow(/不是合法 JSON/)
    expect(() => parseTvboxConfig('[1,2]')).toThrow(/不是 JSON 对象/)
  })
})

// ─────────────────────────── 工具函数 ───────────────────────────

describe('resolveRelativeUrl / stripMd5Suffix', () => {
  it('相对路径相对配置 URL 所在目录解析', () => {
    expect(resolveRelativeUrl('./lib/drpy2.min.js', BASE)).toBe('https://example.com/tvbox/lib/drpy2.min.js')
    expect(resolveRelativeUrl('./list.txt', BASE)).toBe('https://example.com/tvbox/list.txt')
  })

  it('绝对 URL 原样返回；空值/无法解析返回空串', () => {
    expect(resolveRelativeUrl('https://cdn.example.com/drpy2.min.js', BASE)).toBe('https://cdn.example.com/drpy2.min.js')
    expect(resolveRelativeUrl('', BASE)).toBe('')
    expect(resolveRelativeUrl('./x', '')).toBe('')
  })

  it('剥 ;md5;<32位hex> 后缀；不带后缀原样返回', () => {
    expect(stripMd5Suffix('./jar/pg.jar;md5;e58c3a2975d24db4978065ab895cf297')).toBe('./jar/pg.jar')
    expect(stripMd5Suffix('./lib/drpy2.min.js')).toBe('./lib/drpy2.min.js')
  })
})

// ─────────────────────────── 源映射 ───────────────────────────

describe('mapSiteToSite', () => {
  it('type 0 → t0', () => {
    const r = mapSiteToSite({ key: 'k0', name: 'XML源', type: 0, api: 'https://h.example.com/api?ac=videolist' }, 'sub1', BASE)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.site).toMatchObject({ id: 'tvbox_sub1_k0', name: 'XML源', type: 't0', enabled: true })
    }
  })

  it('type 1 → t1，顶层 playUrl 折叠进 ext object（factory 消费 extConfig.playUrl）', () => {
    const r = mapSiteToSite({ key: 'k1', name: 'JSON源', type: 1, api: 'api.php/provide/vod', playUrl: 'https://jx.example.com/?url=' }, 'sub1', BASE)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.site.type).toBe('t1')
      expect(r.site.url).toBe('https://example.com/tvbox/api.php/provide/vod')
      expect(r.site.ext).toEqual({ playUrl: 'https://jx.example.com/?url=' })
    }
  })

  it('type 1 ext object 与 playUrl 合并存留（不覆盖 ext 自带 playUrl）', () => {
    const r = mapSiteToSite({ key: 'k1b', name: 'J', type: 1, api: './api.php/provide/vod', ext: { playUrl: 'keep', categories: ['电影'] }, playUrl: 'drop' }, 'sub1', BASE)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.site.ext).toEqual({ playUrl: 'keep', categories: ['电影'] })
  })

  it('type 3 drpy：网关未就绪（不传 drpyGatewayUrl）→ 跳过并标注', () => {
    const r = mapSiteToSite({
      key: 'drpy_js_豆瓣', name: '豆瓣', type: 3,
      api: './lib/drpy2.min.js', ext: './js/drpy.js', searchable: 1, quickSearch: 0, changeable: 0,
    }, 'sub1', BASE)
    expect(r).toMatchObject({ ok: false, key: 'drpy_js_豆瓣', reason: expect.stringContaining('drpy') })
  })

  it('type 3 drpy：网关就绪 → t4-drpys（url=网关基址含 token，ext=脚本绝对地址）', () => {
    const GW = 'http://127.0.0.1:28910/drpy?drpy_token=abc123'
    const r = mapSiteToSite({
      key: 'drpy_js_豆瓣', name: '豆瓣', type: 3,
      api: './lib/drpy2.min.js', ext: './js/drpy.js', searchable: 1, quickSearch: 0, changeable: 0,
    }, 'sub1', BASE, GW)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.site).toMatchObject({
        id: 'tvbox_sub1_drpy_js_豆瓣',
        url: GW, // adapter 请求时以 params.extend=ext 追加脚本地址（网关分派所需）
        type: 't4-drpys',
        ext: 'https://example.com/tvbox/js/drpy.js',
      })
    }
  })

  it('type 3 drpy 网关形态：缺 ext 脚本跳过；网关形态 ext 带 ;md5; 后缀剥除', () => {
    const GW = 'http://127.0.0.1:28910/drpy?drpy_token=abc123'
    const noExt = mapSiteToSite({ key: 'd0', name: 'd0', type: 3, api: './lib/drpy2.min.js' }, 's', BASE, GW)
    expect(noExt).toMatchObject({ ok: false, reason: expect.stringContaining('ext') })
    const md5 = mapSiteToSite({ key: 'd1', name: 'd1', type: 3, api: './lib/drpy2.min.js', ext: './js/a.js;md5;e58c3a2975d24db4978065ab895cf297' }, 's', BASE, GW)
    expect(md5.ok).toBe(true)
    if (md5.ok) expect(md5.site.ext).toBe('https://example.com/tvbox/js/a.js')
  })

  it('type 3 drpy 变体文件名（drpy.js / 绝对引擎 URL）同样跳过（无网关时）', () => {
    for (const api of ['./lib/drpy.js', 'https://cdn.example.com/drpy2.min.js']) {
      const r = mapSiteToSite({ key: 'd', name: 'd', type: 3, api, ext: './js/a.js' }, 'sub1', BASE)
      expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('drpy') })
    }
  })

  it('type 3 csp_（jar 爬虫）跳过并给原因', () => {
    const r = mapSiteToSite({ key: 'csp_XPath', name: 'XPath源', type: 3, api: 'csp_XPath', ext: './json/x.json' }, 'sub1', BASE)
    expect(r).toMatchObject({ ok: false, key: 'csp_XPath', reason: expect.stringContaining('jar') })
  })

  it('type 3 其它（嗅探类）跳过；type 4 跳过；未知 type 跳过', () => {
    expect(mapSiteToSite({ key: 'a', name: 'A', type: 3, api: 'https://h.example.com/page' }, 's', BASE).ok).toBe(false)
    expect(mapSiteToSite({ key: 'b', name: 'B', type: 4, api: './x.js' }, 's', BASE).ok).toBe(false)
    expect(mapSiteToSite({ key: 'c', name: 'C', type: 2, api: './x' }, 's', BASE).ok).toBe(false)
  })

  it('缺 key / 缺 api / api 带 ;md5; 后缀的边界', () => {
    expect(mapSiteToSite({ name: 'nokey', type: 1, api: './a' }, 's', BASE).ok).toBe(false)
    expect(mapSiteToSite({ key: 'k', name: 'K', type: 1 }, 's', BASE).ok).toBe(false)
    const r = mapSiteToSite({ key: 'md5', name: 'M', type: 1, api: 'https://h.example.com/vod;md5;e58c3a2975d24db4978065ab895cf297' }, 's', BASE)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.site.url).toBe('https://h.example.com/vod')
  })
})

// ─────────────────────────── lives 映射 ───────────────────────────

describe('mapLivesToSources', () => {
  it('type 0 → IptvSource；epg 无模板时透传；{name} 模板不导入', () => {
    const { sources, skipped } = mapLivesToSources([
      { name: '综合', type: 0, url: './list.txt', epg: 'http://epg.example.com/?ch={name}&date={date}' },
      { name: 'EPG直链', type: 0, url: 'https://live.example.com/x.m3u', epg: 'https://epg.example.com/diyp.xml', playerType: 2 },
    ], 'sub1', BASE)
    expect(skipped).toEqual([])
    expect(sources[0]).toMatchObject({ id: 'tvbox_sub1_live_综合', name: '综合', url: 'https://example.com/tvbox/list.txt', type: 'remote' })
    expect(sources[0].epgUrl).toBeUndefined()
    expect(sources[1]).toMatchObject({ url: 'https://live.example.com/x.m3u', epgUrl: 'https://epg.example.com/diyp.xml' })
  })

  it('非 type 0 直播跳过；重名追加序号防撞', () => {
    const { sources, skipped } = mapLivesToSources([
      { name: 'spider直播', type: 3, url: './x' },
      { name: '重名', type: 0, url: './a.m3u' },
      { name: '重名', type: 0, url: './b.m3u' },
    ], 'sub1', BASE)
    expect(skipped).toHaveLength(1)
    expect(sources).toHaveLength(2)
    expect(sources[0].id).not.toBe(sources[1].id)
    expect(sources[1].name).toBe('重名@2')
  })

  it('清洗后同 id 的重名（A B / A.B）也防撞——importSources 静默覆盖不可接受', () => {
    const { sources } = mapLivesToSources([
      { name: 'A B', type: 0, url: './a.m3u' },
      { name: 'A.B', type: 0, url: './b.m3u' },
    ], 'sub1', BASE)
    expect(sources[0].id).not.toBe(sources[1].id)
  })
})

// ─────────────────────────── client ───────────────────────────

describe('fetchTvboxConfig', () => {
  it('非 2xx / 空响应报语义化错误；2xx 返回原文', async () => {
    stubHttpResponse('', 200)
    await expect(fetchTvboxConfig('https://x.example.com/c.json')).rejects.toThrow(/内容为空/)
    stubHttpResponse('x', 404)
    await expect(fetchTvboxConfig('https://x.example.com/c.json')).rejects.toThrow(/HTTP 404/)
    stubHttpResponse('ok-text', 200)
    await expect(fetchTvboxConfig('https://x.example.com/c.json')).resolves.toBe('ok-text')
  })

  it('desktop FetchHttpClient 会把 JSON 响应预 parse 成对象——必须回转文本而不是 "[object Object]"', async () => {
    stubHttpResponse({ sites: [{ key: 'k', type: 1, api: './v' }] }, 200)
    await expect(fetchTvboxConfig('https://x.example.com/c.json')).resolves.toBe('{"sites":[{"key":"k","type":1,"api":"./v"}]}')
  })
})

// ─────────────────────────── store + composable ───────────────────────────

describe('tvbox store + useTvboxConfig', () => {
  let siteStore: ReturnType<typeof useSiteStore>
  let iptvStore: ReturnType<typeof useIptvStore>
  let tvboxStore: ReturnType<typeof useTvboxStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    siteStore = useSiteStore()
    iptvStore = useIptvStore()
    tvboxStore = useTvboxStore()
  })

  function makeSub(overrides: Partial<TvboxSubscription> = {}): TvboxSubscription {
    return {
      id: 'sub-fix',
      name: '测试订阅',
      url: 'https://example.com/tvbox/config.json',
      enabled: true,
      importSites: true,
      importLives: true,
      ...overrides,
    }
  }

  function stubConfigHttp(config: unknown) {
    stubHttpResponse(JSON.stringify(config))
  }

  it('同步：站点/lives 落对应 store，skipped 带原因，结果回写 lastResult', async () => {
    stubConfigHttp({
      sites: [
        { key: 'k1', name: 'J1', type: 1, api: './api.php/provide/vod' },
        { key: 'd1', name: 'D1', type: 3, api: './lib/drpy2.min.js', ext: './js/a.js' },
        { key: 'csp1', name: 'C1', type: 3, api: 'csp_XXX' },
      ],
      lives: [{ name: 'L1', type: 0, url: './list.txt' }],
    })
    const sub = tvboxStore.addSubscription({ name: '测试订阅', url: 'https://example.com/tvbox/config.json' })
    const { syncSubscription } = useTvboxConfig()
    const result = await syncSubscription(sub)
    expect(result.sitesAdded).toBe(1)
    expect(result.livesAdded).toBe(1)
    expect(result.skipped).toHaveLength(2)
    expect(result.skipped.map(s => s.key).sort()).toEqual(['csp1', 'd1'])
    expect(result.skipped.find(s => s.key === 'd1')?.reason).toContain('drpy')
    expect(siteStore.sites.map(s => s.type)).toEqual(['t1'])
    expect(iptvStore.sources[0]).toMatchObject({ name: 'L1', url: 'https://example.com/tvbox/list.txt' })
    expect(tvboxStore.subscriptions[0].lastResult?.sitesAdded).toBe(1)
    expect(tvboxStore.subscriptions[0].lastSyncAt).toBeTruthy()
  })

  it('cleanupSubscription：按订阅 id 前缀清理已导入的点播/直播源，不动其他源', async () => {
    stubConfigHttp({
      sites: [{ key: 'k1', name: 'J1', type: 1, api: './v' }],
      lives: [{ name: 'L1', type: 0, url: './l.txt' }],
    })
    const sub = tvboxStore.addSubscription({ name: 't', url: 'https://example.com/tvbox/config.json' })
    const { syncSubscription, cleanupSubscription } = useTvboxConfig()
    await syncSubscription(sub)
    // 另一个订阅 + 手动源，证明清理不误伤
    siteStore.addSite({ id: 'manual_1', name: '手动源', url: 'https://h.example.com/vod', type: 't1', enabled: true })
    iptvStore.addSource({ id: 'manual_live', name: '手动直播', url: 'https://l.example.com/x.m3u', type: 'remote', enabled: true })
    const removed = cleanupSubscription(sub)
    expect(removed).toEqual({ sites: 1, lives: 1 })
    expect(siteStore.sites.map(s => s.id)).toEqual(['manual_1'])
    expect(iptvStore.sources.map(s => s.id)).toEqual(['manual_live'])
  })

  it('重复同步幂等：added=0 且无重复 id', async () => {
    stubConfigHttp({ sites: [{ key: 'k1', name: 'J1', type: 1, api: 'https://h.example.com/vod' }], lives: [] })
    const { syncSubscription } = useTvboxConfig()
    const first = await syncSubscription(makeSub())
    const second = await syncSubscription(makeSub())
    expect(first.sitesAdded).toBe(1)
    expect(second).toMatchObject({ sitesAdded: 0, sitesUpdated: 0, livesAdded: 0 })
    expect(siteStore.sites).toHaveLength(1)
  })

  it('importSites=false / importLives=false 门控各自不导入', async () => {
    stubConfigHttp({ sites: [{ key: 'k1', name: 'J1', type: 1, api: './v' }], lives: [{ name: 'L', type: 0, url: './l.txt' }] })
    const { syncSubscription } = useTvboxConfig()
    const result = await syncSubscription(makeSub({ importSites: false }))
    expect(result.sitesAdded).toBe(0)
    expect(result.livesAdded).toBe(1)
    expect(siteStore.sites).toHaveLength(0)
  })

  it('多仓地址同步直接报错引导展开子配置', async () => {
    stubConfigHttp({ urls: [{ url: 'https://a.example.com/1.json', name: '仓一' }] })
    const { syncSubscription } = useTvboxConfig()
    await expect(syncSubscription(makeSub())).rejects.toThrow(/多仓/)
  })

  it('重同步不复活用户手动停用的源/直播（importSites 是 incoming-wins）', async () => {
    stubConfigHttp({
      sites: [{ key: 'k1', name: 'J1', type: 1, api: 'https://h.example.com/vod' }],
      lives: [{ name: 'L1', type: 0, url: 'https://l.example.com/x.m3u' }],
    })
    const sub = tvboxStore.addSubscription({ name: 't', url: 'https://example.com/tvbox/config.json' })
    const { syncSubscription } = useTvboxConfig()
    await syncSubscription(sub)
    siteStore.updateSite(siteStore.sites[0].id, { enabled: false })
    iptvStore.updateSource(iptvStore.sources[0].id, { enabled: false })
    const r2 = await syncSubscription(sub)
    expect(r2.sitesAdded).toBe(0)
    expect(siteStore.sites[0].enabled).toBe(false)
    expect(iptvStore.sources[0].enabled).toBe(false)
  })

  it('drpyGatewayUrl 传递：网关就绪时 drpy 源映射导入（url=网关，ext=脚本地址）', async () => {
    stubConfigHttp({
      sites: [{ key: 'd1', name: 'D1', type: 3, api: './lib/drpy2.min.js', ext: './js/a.js' }],
      lives: [],
    })
    const sub = tvboxStore.addSubscription({ name: 't', url: 'https://example.com/tvbox/config.json' })
    const { syncSubscription } = useTvboxConfig()
    const GW = 'http://127.0.0.1:28910/drpy?drpy_token=abc123'
    const r = await syncSubscription(sub, { drpyGatewayUrl: GW })
    expect(r.sitesAdded).toBe(1)
    expect(r.skipped).toHaveLength(0)
    expect(siteStore.sites[0]).toMatchObject({ url: GW, type: 't4-drpys', ext: 'https://example.com/tvbox/js/a.js' })
  })

  it('store CRUD：add 默认值 / remove / update', () => {
    const sub = tvboxStore.addSubscription({ name: '', url: ' https://repo.example.com/c.json ' })
    expect(sub).toMatchObject({ name: 'repo.example.com', url: 'https://repo.example.com/c.json', enabled: true, importSites: true, importLives: true })
    tvboxStore.updateSubscription(sub.id, { importLives: false, enabled: false })
    expect(tvboxStore.subscriptions[0]).toMatchObject({ importLives: false, enabled: false })
    tvboxStore.removeSubscription(sub.id)
    expect(tvboxStore.subscriptions).toHaveLength(0)
  })

  it('store CRUD：add 新订阅默认开自动同步（12h）；同 URL 重导入不重置 autoSync', () => {
    const sub = tvboxStore.addSubscription({ name: 'luna', url: 'https://a.example/luna.txt' })
    expect(sub.autoSync).toBe(true)
    expect(sub.autoSyncIntervalMinutes).toBe(720)
    tvboxStore.updateSubscription(sub.id, { autoSync: false, autoSyncIntervalMinutes: 360 })
    const again = tvboxStore.addSubscription({ name: 'luna', url: 'https://a.example/luna.txt' })
    expect(again.id).toBe(sub.id)
    expect(again.autoSync).toBe(false)
    expect(again.autoSyncIntervalMinutes).toBe(360)
  })
})

// ─────────────────────────── LunaTV 站长配置（Base58/明文 api_site） ───────────────────────────

describe('LunaTV 配置（2026-11-20 批次）', () => {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

  /** 测试侧 Base58 编码（与 parse.ts decodeBase58 互为镜像；大整数逐位算法） */
  function encodeBase58(text: string): string {
    const bytes = new TextEncoder().encode(text)
    const digits: number[] = [0]
    for (const byte of bytes) {
      let carry = byte
      for (let i = 0; i < digits.length; i++) {
        carry += digits[i] * 256
        digits[i] = carry % 58
        carry = Math.floor(carry / 58)
        if (!Number.isSafeInteger(carry)) throw new Error('carry overflow')
      }
      while (carry > 0) {
        digits.push(carry % 58)
        carry = Math.floor(carry / 58)
      }
    }
    let zeros = 0
    for (const b of bytes) { if (b === 0) zeros++; else break }
    return '1'.repeat(zeros) + digits.reverse().map(d => ALPHABET[d]).join('')
  }

  const LUNA_SAMPLE = JSON.stringify({
    cache_time: 7200,
    api_site: {
      'dbzy.tv': { name: '🎬豆瓣资源', api: 'https://caiji.dbzy5.com/api.php/provide/vod', detail: 'https://dbzy.tv' },
      broken: { name: '缺 api 条目' },
    },
  })

  it('decodeBase58 已知向量与非法输入', () => {
    // "hello world" 的标准 Base58 编码
    expect(new TextDecoder().decode(decodeBase58('StV1DL6CwTryKyV')!)).toBe('hello world')
    expect(decodeBase58('')).toBeNull()
    expect(decodeBase58('0OIl-abc')).toBeNull()
  })

  it('Base58 编码的 LunaTV 配置：解码嗅探 → api_site 规范化为 type 1 sites', () => {
    const parsed = parseTvboxConfig(encodeBase58(LUNA_SAMPLE))
    expect(parsed.kind).toBe('single')
    if (parsed.kind === 'single') {
      expect(parsed.sites).toHaveLength(2)
      expect(parsed.sites[0]).toEqual({ key: 'dbzy.tv', name: '🎬豆瓣资源', api: 'https://caiji.dbzy5.com/api.php/provide/vod', type: 1 })
      expect(parsed.sites[1]).toEqual({ key: 'broken', name: '缺 api 条目', api: '', type: 1 })
    }
  })

  it('明文 LunaTV JSON（未编码）同样识别', () => {
    const parsed = parseTvboxConfig(LUNA_SAMPLE)
    expect(parsed.kind).toBe('single')
    if (parsed.kind === 'single') expect(parsed.sites).toHaveLength(2)
  })

  it('Base58 解出非配置垃圾 → 语义化错误（解出合法 JSON 原语走「不是 JSON 对象」）', () => {
    // 合法 Base58 字符但解出的是垃圾字节——无论 JSON.parse 失败还是解出原语，都给语义化错误
    expect(() => parseTvboxConfig('2'.repeat(64))).toThrow(/不是 JSON 对象|不是合法 JSON/)
  })

  it('同步编排：Base58 LunaTV 订阅同步落库 t1 源（id 按 tvbox_<订阅>_<host> 命名空间）', async () => {
    stubHttpResponse(encodeBase58(LUNA_SAMPLE), 200)
    const siteStore = useSiteStore()
    const tvboxStore = useTvboxStore()
    const { syncSubscription } = useTvboxConfig()
    const sub = tvboxStore.addSubscription({ name: 'LunaTV 配置', url: 'https://raw.example.com/LunaTV-config.txt' })
    const r = await syncSubscription(sub)
    expect(r.sitesAdded).toBe(1) // broken 条目缺 api → 跳过
    expect(r.skipped).toHaveLength(1)
    const added = siteStore.sites.find(s => s.id === 'tvbox_' + sub.id + '_dbzy.tv')
    expect(added).toMatchObject({ name: '🎬豆瓣资源', url: 'https://caiji.dbzy5.com/api.php/provide/vod', type: 't1', enabled: true })
  })
})

// ─────────────────────────── 隐私红线 ───────────────────────────

describe('隐私红线', () => {
  it('useSync 不得引入 tvbox（订阅列表只存本机）', () => {
    const source = readFileSync(new URL('../../sync/useSync.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/tvbox/)
  })
})
