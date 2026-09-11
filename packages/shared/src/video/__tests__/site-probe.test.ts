import { describe, it, expect, beforeEach } from 'vitest'
import {
  findExistingSite,
  normalizeProbeTarget,
  probeSite,
  suggestSiteName,
  summarizeProbeFailure,
} from '../site-probe'
import { setPlatformHttp } from '../../core/http'
import type { HttpRequestOptions, HttpResponse } from '../../core/types'

// ---- mock http client：按 URL 片段路由响应，记录 in-flight 峰值 ----

interface Route {
  match: (url: string) => boolean
  respond: (url: string) => Promise<HttpResponse> | HttpResponse
}

const state = {
  calls: [] as string[],
  inflight: 0,
  maxInflight: 0,
  routes: [] as Route[],
  fallback: { statusCode: 404, data: '<html>error</html>' } as HttpResponse,
}

async function mockRequest(options: HttpRequestOptions): Promise<HttpResponse> {
  // 与 UniHttpClient/FetchHttpClient 同款：params 由 client 拼进 url（mock 必须复刻这一步，
  // 否则 t0/t1 的 ?ac=class 路由永远匹配不上）
  let url = options.url
  if (options.params) {
    const qs = Object.entries(options.params)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    if (qs) url += (url.includes('?') ? '&' : '?') + qs
  }
  state.calls.push(url)
  state.inflight++
  state.maxInflight = Math.max(state.maxInflight, state.inflight)
  try {
    const route = state.routes.find(r => r.match(url))
    if (!route) return state.fallback
    return await route.respond(url)
  } finally {
    state.inflight--
  }
}

function jsonCategories(n: number) {
  return { code: 1, class: Array.from({ length: n }, (_, i) => ({ type_id: i + 1, type_name: `分类${i + 1}` })) }
}

beforeEach(() => {
  state.calls = []
  state.inflight = 0
  state.maxInflight = 0
  state.routes = []
  state.fallback = { statusCode: 404, data: '<html>error</html>' }
  setPlatformHttp({ client: { request: mockRequest, get: async () => ({}), post: async () => ({}) } } as any)
})

// ---- normalizeProbeTarget ----

describe('normalizeProbeTarget', () => {
  it('合法 https / 无 scheme 补 https / 剥引号与空白', () => {
    expect(normalizeProbeTarget('https://a.com/api')).toEqual({ ok: true, url: 'https://a.com/api' })
    expect(normalizeProbeTarget(' a.com/api ').ok).toBe(true)
    expect(normalizeProbeTarget('"https://a.com"').ok).toBe(true)
  })

  it('拒绝非 http(s) scheme', () => {
    const r = normalizeProbeTarget('ftp://a.com')
    expect(r.ok).toBe(false)
  })

  it('拒绝 localhost / .local / .internal', () => {
    for (const host of ['localhost/api', 'foo.local/api', 'a.internal/api']) {
      expect(normalizeProbeTarget(host).ok).toBe(false)
    }
  })

  it('拒绝私网/保留 IPv4 段', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.9.9', '169.254.1.1', '100.64.0.1', '0.1.2.3']) {
      expect(normalizeProbeTarget(`http://${ip}/a`).ok, ip).toBe(false)
    }
    // 公网 IP 放行
    expect(normalizeProbeTarget('http://172.32.0.1/a').ok).toBe(true)
  })

  it('拒绝环回/链路本地/ULA IPv6', () => {
    expect(normalizeProbeTarget('http://[::1]/a').ok).toBe(false)
    expect(normalizeProbeTarget('http://[fe80::1]/a').ok).toBe(false)
    expect(normalizeProbeTarget('http://[fd00::1]/a').ok).toBe(false)
  })

  it('拒绝 IPv4-mapped IPv6 变体（WHATWG 序列化为 ::ffff:点分四段）', () => {
    // 不剥 ::ffff: 前缀复检的话，环回/私网/云 metadata 可经此形态绕过全部防护
    for (const ip of ['[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]', '[::ffff:192.168.1.1]', '[::ffff:169.254.169.254]']) {
      expect(normalizeProbeTarget(`http://${ip}/a`).ok, ip).toBe(false)
    }
    // 公网 mapped 形态放行
    expect(normalizeProbeTarget('http://[::ffff:8.8.8.8]/a').ok).toBe(true)
  })

  it('非法 URL 拒绝', () => {
    expect(normalizeProbeTarget('ht tp://x').ok).toBe(false)
  })
})

// ---- findExistingSite / suggestSiteName ----

describe('findExistingSite / suggestSiteName', () => {
  const sites = [
    { id: 's1', name: 'A', url: 'https://a.com/api.php/provide/vod', type: 't1', enabled: true },
  ] as any[]

  it('url 归一化尾斜杠后比对，type 必须一致', () => {
    expect(findExistingSite(sites, 'https://a.com/api.php/provide/vod/', 't1')?.id).toBe('s1')
    expect(findExistingSite(sites, 'https://a.com/api.php/provide/vod', 't0')).toBeUndefined()
  })

  it('站名建议：剥常见前缀与尾缀 TLD', () => {
    expect(suggestSiteName('https://caiji.example.com/api')).toBe('example')
    expect(suggestSiteName('https://www.foo.tv/x')).toBe('foo')
  })
})

// ---- probeSite ----

describe('probeSite', () => {
  it('非法 URL 直接 throw', async () => {
    await expect(probeSite('http://127.0.0.1/a')).rejects.toThrow('内网')
  })

  it('单类型命中：t1 胜出，非 2xx（404 html）解析不出分类判失败', async () => {
    // t1 与 t0 都打 ?ac=class：JSON 类响应 t1 解析成功、t0 按 XML 解析得 0 分类
    state.routes.push({
      match: url => url.includes('ac=class'),
      respond: () => ({ statusCode: 200, data: jsonCategories(5) }),
    })
    const result = await probeSite('https://winner.invalid/api.php/provide/vod')
    expect(result.winners).toHaveLength(1)
    expect(result.winners[0].type).toBe('t1')
    expect(result.winners[0].categories).toHaveLength(5)
    // 非 2xx 的 fallback 路径全部判失败
    expect(result.attempts.every(a => a.ok === false || a.type === 't1')).toBe(true)
    const failed = result.attempts.filter(a => !a.ok)
    expect(failed.length).toBeGreaterThan(0)
    expect(failed.every(a => (a.error ?? '').length > 0)).toBe(true)
  })

  it('多类型命中：winners 按 categoryCount 降序；样例取各自分类首项', async () => {
    // 第一并发批 = t1(?ac=class) + t0(同 URL) + t4-drpyjs0(裸 url)：
    // ac=class → 5 分类（t1 胜，t0 XML 解析失败）；裸 url → 8 分类
    state.routes.push({
      match: url => url.includes('ac=class'),
      respond: () => ({ statusCode: 200, data: jsonCategories(5) }),
    }, {
      match: url => url === 'https://multi.invalid/api.php/provide/vod',
      respond: () => ({ statusCode: 200, data: jsonCategories(8) }),
    })
    const result = await probeSite('https://multi.invalid/api.php/provide/vod')
    expect(result.winners.length).toBeGreaterThanOrEqual(2)
    expect(result.winners[0].type).toBe('t4-drpyjs0')
    expect(result.winners[0].categories).toHaveLength(8)
    expect(result.winners[1].type).toBe('t1')
    expect(result.winners[1].categories).toHaveLength(5)
  })

  it('有可用结果后停止排队：未开始的 attempt 记 skipped，不再发请求（concurrency=1 确定性验证）', async () => {
    state.routes.push({
      match: url => url.includes('ac=class'),
      respond: () => ({ statusCode: 200, data: jsonCategories(3) }),
    })
    const result = await probeSite('https://earlystop.invalid/a', { concurrency: 1 })
    // 串行探测：t1 首个命中后，其余 7 个 spec 全部不再发请求；
    // 只有 t1 自己的 ac=class + winner 样例补拉（ac=videolist）两次请求
    expect(state.calls.filter(u => u.includes('ac=class')).length).toBe(1)
    expect(state.calls.every(u => u.includes('ac='))).toBe(true)
    const skipped = result.attempts.filter(a => (a.error ?? '').includes('已有可用结果'))
    expect(skipped).toHaveLength(7)
  })

  it('并发峰值 ≤3', async () => {
    state.routes.push({
      match: url => url.includes('slow'),
      respond: async (url) => {
        await new Promise(r => setTimeout(r, 30))
        return { statusCode: 200, data: jsonCategories(2) }
      },
    })
    await probeSite('https://slow.invalid/a')
    expect(state.maxInflight).toBeLessThanOrEqual(3)
  })

  it('总预算耗尽：未开始记 skipped，在途超时记 timeout', async () => {
    state.routes.push({
      match: url => url.includes('hang'),
      respond: async () => {
        await new Promise(r => setTimeout(r, 500))
        return { statusCode: 200, data: jsonCategories(2) }
      },
    })
    const result = await probeSite('https://hang.invalid/a', { timeoutMs: 120, budgetMs: 150 })
    expect(result.attempts.some(a => (a.error ?? '').includes('timeout'))).toBe(true)
    expect(result.attempts.some(a => (a.error ?? '').includes('预算耗尽'))).toBe(true)
  }, 10000)

  it('死 alist 服务器不得误判为 winner（getCategories 是硬编码虚拟分类）', async () => {
    // 全部路由 404：alist json-server 形态会拿到 server 但列不出内容 → 必须判失败
    const result = await probeSite('https://deadalist.invalid/a')
    const alistAttempts = result.attempts.filter(a => a.type === 't3-alist')
    expect(alistAttempts.length).toBeGreaterThanOrEqual(1)
    expect(alistAttempts.every(a => !a.ok)).toBe(true)
    expect(result.winners.some(w => w.type === 't3-alist')).toBe(false)
  })

  it('winner 携带探测验证时的 ext（alist 两形态/appys-v2 保存链路的生命线）', async () => {
    // t3-appys-v2 的 api 就是 ext（url 本身），命中后 winner.ext 必须等于 url
    state.routes.push({
      match: url => url.includes('/nav'),
      respond: () => ({ statusCode: 200, data: { list: [{ type_id: 1, type_name: '电影' }] } }),
    })
    const result = await probeSite('https://appys.invalid/api.php/provide/vod')
    const appys = result.winners.find(w => w.type === 't3-appys-v2')
    expect(appys).toBeDefined()
    expect(appys!.ext).toBe('https://appys.invalid/api.php/provide/vod')
  })

  it('summarizeProbeFailure 逐行格式', async () => {
    state.routes.push({
      match: url => url.includes('ac=class'),
      respond: () => ({ statusCode: 200, data: jsonCategories(3) }),
    })
    const result = await probeSite('https://summarize.invalid/a')
    const lines = summarizeProbeFailure(result)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.every(l => l.includes(': '))).toBe(true)
  })
})

// 说明：探测层对慢 attempt 采用软超时（被弃请求由各平台 client 自身的默认超时收尾），
// 预算耗尽用例结束后会有在途 mock 请求，属预期，不做全局 in-flight 断言。
