// apps/desktop/electron/doh-service.test.js
// 纯函数层测试：配置解析校验 / Chromium 开关组 / DoH JSON 解析 / lookup 兜底。
// electron 胶水（initDohService / getDohConnectOptions）依赖 app/ipcMain，不在测试范围
// （与 ipc-fetch-service.test.js 同款取舍）。

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_DOH_CONFIG,
  DEFAULT_DOH_ENDPOINT,
  createDohLookup,
  parseDohConfig,
  resolveHostIps,
  serializeDohConfig,
} from './doh-service.js'

afterEach(() => vi.unstubAllGlobals())

describe('parseDohConfig（坏配置回落默认，不挂网络层）', () => {
  it('缺文件 / 非法 JSON → 默认启用 doh.pub', () => {
    expect(parseDohConfig(null)).toEqual(DEFAULT_DOH_CONFIG)
    expect(parseDohConfig(undefined)).toEqual(DEFAULT_DOH_CONFIG)
    expect(parseDohConfig('{not json')).toEqual(DEFAULT_DOH_CONFIG)
    expect(parseDohConfig('[]')).toEqual(DEFAULT_DOH_CONFIG)
  })

  it('enabled 非 boolean → 默认值；endpoint 非 https → 回落默认端点', () => {
    expect(parseDohConfig(JSON.stringify({ enabled: 'yes' }))).toEqual(DEFAULT_DOH_CONFIG)
    expect(parseDohConfig(JSON.stringify({ enabled: true, endpoint: 'http://dns.example/dns-query' })))
      .toEqual({ enabled: true, endpoint: DEFAULT_DOH_ENDPOINT })
  })

  it('合法 https endpoint 原样规范化（去 query/搜索串），enabled=false 保留', () => {
    expect(parseDohConfig(JSON.stringify({ enabled: false, endpoint: 'https://dns.google/resolve?x=1' })))
      .toEqual({ enabled: false, endpoint: 'https://dns.google/resolve' })
    expect(parseDohConfig(JSON.stringify({ enabled: true, endpoint: 'https://doh.pub/dns-query' })))
      .toEqual({ enabled: true, endpoint: 'https://doh.pub/dns-query' })
  })

  it('serialize → parse 往返一致', () => {
    const cfg = { enabled: false, endpoint: 'https://dns.google/resolve' }
    expect(parseDohConfig(serializeDohConfig(cfg))).toEqual(cfg)
  })
})

describe('resolveHostIps（DoH JSON 解析）', () => {
  function stubFetch(body, ok = true) {
    const fetchMock = vi.fn(async () => ({ ok, status: ok ? 200 : 502, json: async () => body }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('只取 A 记录，跳过 CNAME/AAAA，去重保序', async () => {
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
    await expect(resolveHostIps('www.ffzy.tv')).resolves.toEqual(['172.247.13.250', '91.110.207.5'])
  })

  it('非 200 / DNS 错误码 / 空答案 / 网络异常 → 空数组不抛', async () => {
    stubFetch({ Status: 0, Answer: [] })
    await expect(resolveHostIps('empty.example')).resolves.toEqual([])
    stubFetch({ Status: 2 }, false)
    await expect(resolveHostIps('bad.example')).resolves.toEqual([])
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network') }))
    await expect(resolveHostIps('err.example')).resolves.toEqual([])
  })

  it('畸形 IP（超 255 段）不进结果', async () => {
    stubFetch({ Status: 0, Answer: [{ type: 1, TTL: 60, data: '999.1.1.1' }, { type: 1, TTL: 60, data: '1.2.3.4' }] })
    await expect(resolveHostIps('weird.example')).resolves.toEqual(['1.2.3.4'])
  })
})

describe('createDohLookup（net.lookup 兼容）', () => {
  function stubFetch(ips) {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ Status: 0, Answer: ips.map(data => ({ type: 1, TTL: 60, data })) }),
    })))
  }

  it('options.all → 全部 IPv4 数组（Happy Eyeballs 逐个尝试）', async () => {
    stubFetch(['172.247.13.250', '91.110.207.5'])
    const lookup = createDohLookup()
    const result = await new Promise((resolve, reject) => {
      lookup('www.ffzy.tv', { all: true, family: 0 }, (err, address) => (err ? reject(err) : resolve(address)))
    })
    expect(result).toEqual([
      { address: '172.247.13.250', family: 4 },
      { address: '91.110.207.5', family: 4 },
    ])
  })

  it('非 all → 首个 IPv4 + family 4', async () => {
    stubFetch(['9.9.9.9', '8.8.8.8'])
    const lookup = createDohLookup()
    const [address, family] = await new Promise((resolve, reject) => {
      lookup('x.example', { all: false, family: 4 }, (err, address, family) => (err ? reject(err) : resolve([address, family])))
    })
    expect(address).toBe('9.9.9.9')
    expect(family).toBe(4)
  })

  it('DoH 无结果 → 回退系统解析（dns.lookup）', async () => {
    stubFetch([])
    const lookup = createDohLookup()
    // localhost 走系统解析必成（hosts 一定有），以此验证回退路径真的调了 dns.lookup
    const address = await new Promise((resolve, reject) => {
      lookup('localhost', { all: false, family: 4 }, (err, address) => (err ? reject(err) : resolve(address)))
    })
    expect(address).toBe('127.0.0.1')
  })
})
