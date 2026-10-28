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
