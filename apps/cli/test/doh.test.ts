import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDohCache, createDohLookup, resolveHostIps } from '../src/platform/doh'

const ENDPOINT = 'https://doh.pub/dns-query'

function stubFetch(body: unknown, init: { ok?: boolean, status?: number } = {}) {
  const fetchMock = vi.fn(async () => ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => clearDohCache())
afterEach(() => vi.unstubAllGlobals())

describe('DoH 解析', () => {
  it('只取 A 记录（跳过 CNAME/AAAA），去重保序', async () => {
    stubFetch({
      Status: 0,
      Answer: [
        { name: 'www.ffzy.tv.', type: 5, data: 'cdn.ffzy.tv.' },
        { name: 'www.ffzy.tv.', type: 1, TTL: 60, data: '172.247.13.250' },
        { name: 'www.ffzy.tv.', type: 1, TTL: 60, data: '91.110.207.5' },
        { name: 'www.ffzy.tv.', type: 1, TTL: 60, data: '172.247.13.250' },
        { name: 'www.ffzy.tv.', type: 28, TTL: 60, data: '::1' },
      ],
    })
    await expect(resolveHostIps('www.ffzy.tv', ENDPOINT)).resolves.toEqual(['172.247.13.250', '91.110.207.5'])
  })

  it('TTL 内命中缓存，不发第二次请求', async () => {
    const fetchMock = stubFetch({ Status: 0, Answer: [{ type: 1, TTL: 60, data: '1.2.3.4' }] })
    await resolveHostIps('a.example', ENDPOINT)
    await resolveHostIps('a.example', ENDPOINT)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('非 200 / 空答案 / 网络错误 → 返回空数组不抛', async () => {
    stubFetch({ Status: 0, Answer: [] })
    await expect(resolveHostIps('empty.example', ENDPOINT)).resolves.toEqual([])

    stubFetch({}, { ok: false, status: 502 })
    await expect(resolveHostIps('bad.example', ENDPOINT)).resolves.toEqual([])

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network') }))
    await expect(resolveHostIps('err.example', ENDPOINT)).resolves.toEqual([])
  })

  it('负缓存：空答案 TTL 内同 hostname 不重发（NXDOMAIN 源不逐连接重查）', async () => {
    const fetchMock = stubFetch({ Status: 0, Answer: [] })
    await resolveHostIps('nx.example', ENDPOINT)
    await resolveHostIps('nx.example', ENDPOINT)
    await resolveHostIps('nx.example', ENDPOINT)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('端点熔断：连续网络错误达阈值后，冷却期内不同 hostname 也直接回退不发请求', async () => {
    // DoH 端点被防火墙挡（每次 5s 超时）时，200 个源不该各自付一遍 5s
    const fetchMock = vi.fn(async () => { throw new Error('network') })
    vi.stubGlobal('fetch', fetchMock)
    for (const h of ['d1.example', 'd2.example', 'd3.example']) {
      await resolveHostIps(h, ENDPOINT)
    }
    const callsAtBreak = fetchMock.mock.calls.length
    expect(callsAtBreak).toBeGreaterThanOrEqual(3)
    await expect(resolveHostIps('d4.example', ENDPOINT)).resolves.toEqual([])
    expect(fetchMock.mock.calls.length).toBe(callsAtBreak) // 熔断期内零新请求
  })

  it('成功后熔断计数清零：再失败需重新累计才触发', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network') }))
    await resolveHostIps('f1.example', ENDPOINT)
    await resolveHostIps('f2.example', ENDPOINT) // 2 次 < 阈值 3
    stubFetch({ Status: 0, Answer: [{ type: 1, TTL: 60, data: '1.2.3.4' }] })
    await expect(resolveHostIps('f3.example', ENDPOINT)).resolves.toEqual(['1.2.3.4']) // 成功清零
    const failAgain = vi.fn(async () => { throw new Error('network') })
    vi.stubGlobal('fetch', failAgain)
    await resolveHostIps('f4.example', ENDPOINT)
    await resolveHostIps('f5.example', ENDPOINT) // 重新累计 2 次，仍 < 3
    const third = vi.fn(async () => { throw new Error('network') })
    vi.stubGlobal('fetch', third)
    await expect(resolveHostIps('f6.example', ENDPOINT)).resolves.toEqual([])
    expect(third).toHaveBeenCalledTimes(1) // 未熔断，正常发了请求
  })

  it('lookup 把全部 IPv4 交给调用方（options.all → 数组，Happy Eyeballs 逐个尝试）', async () => {
    stubFetch({
      Status: 0,
      Answer: [
        { type: 1, TTL: 60, data: '172.247.13.250' },
        { type: 1, TTL: 60, data: '91.110.207.5' },
      ],
    })
    const lookup = createDohLookup(ENDPOINT)
    const result = await new Promise<any>((resolve, reject) => {
      lookup('www.ffzy.tv', { all: true, family: 0 } as any, (err, address) => {
        if (err) reject(err)
        else resolve(address)
      })
    })
    expect(result).toEqual([
      { address: '172.247.13.250', family: 4 },
      { address: '91.110.207.5', family: 4 },
    ])
  })

  it('lookup 非 all 模式返回首个 IP', async () => {
    stubFetch({ Status: 0, Answer: [{ type: 1, TTL: 60, data: '9.9.9.9' }] })
    const lookup = createDohLookup(ENDPOINT)
    const [address, family] = await new Promise<any>((resolve, reject) => {
      lookup('x.example', { all: false, family: 4 } as any, (err, address, family) => {
        if (err) reject(err)
        else resolve([address, family])
      })
    })
    expect(address).toBe('9.9.9.9')
    expect(family).toBe(4)
  })
})
