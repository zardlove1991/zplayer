import { describe, expect, it } from 'vitest'
import {
  checkUrl, classifyAddress, classifyIpv4, createGatedLookup, normalizeHost, parseIp,
} from '../src/platform/host-gate'

const REJECTED_V4 = [
  '0.0.0.0', '0.1.2.3', // 本网络
  '10.0.0.1', // 私有
  '100.64.0.1', '100.127.255.254', // CGNAT
  '127.0.0.1', '127.255.255.254', // 环回
  '169.254.1.1', '169.254.169.254', // 链路本地（含云元数据地址）
  '172.16.0.1', '172.31.255.255', // 私有
  '192.0.0.1', // IETF 协议分配
  '192.0.2.1', '198.51.100.1', '203.0.113.1', // 文档示例
  '192.88.99.1', // 6to4 中继
  '192.168.1.1', // 私有
  '224.0.0.1', '239.1.1.1', // 组播
  '240.0.0.1', '255.255.255.255', // 保留 / 广播
]
const PUBLIC_V4 = [
  '1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1',
  '100.63.255.255', '100.128.0.1', // CGNAT 段两侧
  '126.255.255.255', '128.0.0.1',
  '172.15.255.255', '172.32.0.1',
  '192.0.1.1', '192.167.0.1', '192.169.0.1',
  '198.17.255.255', '198.20.0.1', // fake-ip 段两侧
  '198.51.99.1', '198.51.101.1', '203.0.112.1', '203.0.114.1',
  '223.255.255.255',
]
const FAKE_IP = ['198.18.0.0', '198.18.0.5', '198.19.255.255']

const REJECTED_V6 = [
  '::', '::1',
  '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', // IPv4 映射：点分 / 十六进制两种写法
  '::127.0.0.1', // 已废弃的 IPv4 兼容地址
  'fc00::1', 'fd12:3456::1', // ULA
  'fe80::1', 'febf::1', // 链路本地
  'fec0::1', // 站点本地
  'ff02::1', 'ff0e::101', // 组播
  '2001::1', '2001:db8::1', // Teredo / 文档段（2001::/23）
  '2002:7f00:1::', // 6to4
  '64:ff9b::127.0.0.1', '64:ff9b::7f00:1', // NAT64 指向环回
  '100::1', // 丢弃段
  '3fff::1', // 文档段
]
const PUBLIC_V6 = ['2001:4860:4860::8888', '2606:4700::1111', '2400:3200::1', '2620:fe::fe', '64:ff9b::8.8.8.8', '::ffff:8.8.8.8']

describe('classifyAddress', () => {
  it('IPv4 保留段拒绝', () => {
    for (const ip of REJECTED_V4) expect(classifyAddress(ip), ip).toBe('reserved')
  })

  it('IPv4 公网放行', () => {
    for (const ip of PUBLIC_V4) expect(classifyAddress(ip), ip).toBe('public')
  })

  it('198.18.0.0/15 单列为 fake-ip（提示文案不同）；映射写法同样识别', () => {
    for (const ip of FAKE_IP) expect(classifyAddress(ip), ip).toBe('fake-ip')
    expect(classifyAddress('::ffff:198.18.0.5')).toBe('fake-ip')
    expect(classifyIpv4(0xC611FFFF)).toBe('public')
    expect(classifyIpv4(0xC6140000)).toBe('public')
  })

  it('IPv6 非公网拒绝（含映射 / 兼容 / NAT64 / 6to4 / 组播）', () => {
    for (const ip of REJECTED_V6) expect(classifyAddress(ip), ip).toBe('reserved')
  })

  it('IPv6 公网放行；括号形态也接受', () => {
    for (const ip of PUBLIC_V6) expect(classifyAddress(ip), ip).toBe('public')
    expect(classifyAddress('[2001:4860:4860::8888]')).toBe('public')
  })

  it('解析不了的文本按非公网处理（fail closed）', () => {
    for (const bad of ['', 'abc', '1.2.3', '1.2.3.4.5', '256.1.1.1', '0177.0.0.1', ':::', '1::2::3', '12345::', 'gg::1', '1.2.3.4%', '%']) {
      expect(classifyAddress(bad), JSON.stringify(bad)).toBe('reserved')
    }
  })
})

describe('parseIp', () => {
  it('IPv6 各写法解析成同一组值', () => {
    expect(parseIp('::ffff:127.0.0.1')).toEqual({ v6: [0, 0, 0, 0, 0, 0xFFFF, 0x7F00, 1] })
    expect(parseIp('0:0:0:0:0:ffff:7f00:1')).toEqual(parseIp('::ffff:127.0.0.1'))
    expect(parseIp('::1')).toEqual({ v6: [0, 0, 0, 0, 0, 0, 0, 1] })
    expect(parseIp('64:ff9b::7f00:1')).toEqual({ v6: [0x64, 0xFF9B, 0, 0, 0, 0, 0x7F00, 1] })
    expect(parseIp('2001:4860:4860::8888')).toEqual({ v6: [0x2001, 0x4860, 0x4860, 0, 0, 0, 0, 0x8888] })
    expect(parseIp('fe80::1%eth0')).toEqual({ v6: [0xFE80, 0, 0, 0, 0, 0, 0, 1] })
  })

  it('域名不是 IP 字面量', () => {
    expect(parseIp('example.com')).toBeNull()
    expect(parseIp('198.18.0.5')).toEqual({ v4: 0xC6120005 })
  })
})

describe('normalizeHost', () => {
  it('小写 + 去括号 + 去尾点', () => {
    expect(normalizeHost('[::1]')).toBe('::1')
    expect(normalizeHost('LocalHost.')).toBe('localhost')
    expect(normalizeHost(' example.com. ')).toBe('example.com')
  })
})

describe('checkUrl', () => {
  it('new URL 归一化后的奇形回环地址一律拒绝', () => {
    const odd = [
      'http://2130706433/', 'http://0x7f.1/', 'http://127.1/', 'http://0177.0.0.1/', 'http://0/',
      'http://[::ffff:127.0.0.1]/', 'http://[0:0:0:0:0:ffff:7f00:1]/', 'http://[::1]/',
      'http://user:pass@127.0.0.1/', 'http://localhost.:80/', 'http://A.LocalHost./x',
      'http://api.localhost/', 'http://192.168.1.1:8080/x', 'http://169.254.169.254/latest/meta-data/',
      'http://198.18.0.5/', 'http://[64:ff9b::7f00:1]/',
    ]
    for (const url of odd) {
      const r = checkUrl(url)
      expect(r.ok, url).toBe(false)
      if (!r.ok) expect(r.kind, url).not.toBe('scheme')
    }
  })

  it('仅允许 http / https', () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'data:text/plain,hi', 'gopher://example.com/', 'ws://example.com/', 'not a url', '']) {
      const r = checkUrl(url)
      expect(r.ok, url).toBe(false)
      if (!r.ok) expect(r.kind, url).toBe('scheme')
    }
  })

  it('公网字面量与域名放行；拒绝信息带 CLI 指引', () => {
    expect(checkUrl('https://8.8.8.8/')).toEqual({ ok: true, host: '8.8.8.8' })
    expect(checkUrl('https://[2001:4860:4860::8888]/')).toEqual({ ok: true, host: '2001:4860:4860::8888' })
    expect(checkUrl('http://example.com:8080/api.php/provide/vod/?ac=class')).toEqual({ ok: true, host: 'example.com' })
    // 不是本机主机名：放行到连接层，由解析结果决定
    expect(checkUrl('http://localhost.evil.com/').ok).toBe(true)
    const r = checkUrl('http://127.0.0.1:8080/x')
    if (r.ok) throw new Error('应被拒绝')
    expect(r.kind).toBe('address')
    expect(r.message).toContain('zplayer probe')
  })

  it('判定器可注入（测试替身把回环当公网）', () => {
    const double = (ip: string) => (ip === '127.0.0.1' ? 'public' as const : 'reserved' as const)
    expect(checkUrl('http://127.0.0.1/', double).ok).toBe(true)
    expect(checkUrl('http://127.0.0.2/', double).ok).toBe(false)
    expect(checkUrl('http://localhost/', double).ok).toBe(false) // 主机名判定不受替身影响
  })
})

// ---------------------------------------------------------------------------
// 连接级 lookup（注入内层解析器，不依赖真实 DNS）
// ---------------------------------------------------------------------------

type Answer = { err?: Error, list?: Array<[string, number]> }

function fakeLookup(answer: (host: string) => Answer) {
  const seen: Array<{ hostname: string, options: Record<string, unknown> }> = []
  const inner: any = (hostname: string, options: any, cb: any) => {
    seen.push({ hostname, options: { ...options } })
    setImmediate(() => {
      const r = answer(hostname)
      if (r.err) return cb(r.err)
      cb(null, (r.list ?? []).map(([address, family]) => ({ address, family })))
    })
  }
  return { inner, seen }
}

function runLookup(lookup: any, hostname: string, options: Record<string, unknown>) {
  return new Promise<{ err: any, address: any, family?: number }>((resolve) => {
    lookup(hostname, options, (err: any, address: any, family?: number) => resolve({ err, address, family }))
  })
}

describe('createGatedLookup', () => {
  const double = (ip: string) => (ip === '127.0.0.1' ? 'public' as const : 'reserved' as const)

  it('公网答案放行；调用方要全部地址时原样返回', async () => {
    const { inner, seen } = fakeLookup(() => ({ list: [['127.0.0.1', 4]] }))
    const r = await runLookup(createGatedLookup({ lookup: inner, classify: double }), 'a.test', { all: true })
    expect(r.err).toBeNull()
    expect(r.address).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect(seen[0].options.all).toBe(true)
  })

  it('调用方只要单个地址：内层仍要全部地址（逐个判定），对外回单地址形态', async () => {
    const { inner, seen } = fakeLookup(() => ({ list: [['127.0.0.1', 4], ['127.0.0.2', 4]] }))
    const allPublic = () => 'public' as const
    const r = await runLookup(createGatedLookup({ lookup: inner, classify: allPublic }), 'a.test', { family: 0 })
    expect(r.err).toBeNull()
    expect(r.address).toBe('127.0.0.1')
    expect(r.family).toBe(4)
    expect(seen[0].options).toMatchObject({ all: true, family: 0 })
    // 同一答案在真实口径下（127.0.0.2 是环回）即使只要单个地址也被拒
    const r2 = await runLookup(createGatedLookup({ lookup: inner }), 'a.test', {})
    expect(r2.err?.code).toBe('ZP_HOST_BLOCKED')
  })

  it('答案里含非公网地址即整体拒绝', async () => {
    const { inner } = fakeLookup(() => ({ list: [['127.0.0.1', 4], ['192.168.1.1', 4]] }))
    const r = await runLookup(createGatedLookup({ lookup: inner, classify: double }), 'a.test', { all: true })
    expect(r.err?.code).toBe('ZP_HOST_BLOCKED')
    expect(r.err.kind).toBe('address')
    expect(r.err.message).toContain('192.168.1.1')
  })

  it('IPv4 映射的环回地址（family 6）也拒绝', async () => {
    const { inner } = fakeLookup(() => ({ list: [['::ffff:127.0.0.1', 6]] }))
    const r = await runLookup(createGatedLookup({ lookup: inner }), 'a.test', { all: true })
    expect(r.err?.code).toBe('ZP_HOST_BLOCKED')
  })

  it('fake-ip 答案：提示加 --dns；已启用 --dns 时不再建议加', async () => {
    const { inner } = fakeLookup(() => ({ list: [['198.18.0.55', 4]] }))
    const plain = await runLookup(createGatedLookup({ lookup: inner }), 'a.test', { all: true })
    expect(plain.err.kind).toBe('fake-ip')
    expect(plain.err.message).toContain('--dns')
    const withDns = await runLookup(createGatedLookup({ lookup: inner, dnsEnabled: true }), 'a.test', { all: true })
    expect(withDns.err.kind).toBe('fake-ip')
    expect(withDns.err.message).not.toContain('加启动参数 --dns')
  })

  it('解析失败原样透传；空答案按解析失败处理', async () => {
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' })
    const { inner } = fakeLookup(() => ({ err: notFound }))
    const r = await runLookup(createGatedLookup({ lookup: inner }), 'x.test', { all: true })
    expect(r.err).toBe(notFound)

    const empty = fakeLookup(() => ({ list: [] }))
    const r2 = await runLookup(createGatedLookup({ lookup: empty.inner }), 'x.test', { all: true })
    expect(r2.err?.code).toBe('ENOTFOUND')
  })

  it('豁免主机名不做地址校验（DoH 端点自身），其他主机照常', async () => {
    const { inner } = fakeLookup(host => ({ list: [[host === 'doh.pub' ? '198.18.0.5' : '10.0.0.5', 4]] }))
    const lookup = createGatedLookup({ lookup: inner, exemptHosts: ['DOH.PUB.'] })
    const r = await runLookup(lookup, 'doh.pub', { all: true })
    expect(r.err).toBeNull()
    const r2 = await runLookup(lookup, 'other.test', { all: true })
    expect(r2.err?.code).toBe('ZP_HOST_BLOCKED')
  })
})
