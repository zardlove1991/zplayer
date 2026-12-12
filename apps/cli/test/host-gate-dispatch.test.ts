import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { Agent, setGlobalDispatcher } from 'undici'
import { HttpError } from '@zplayer/shared/cli-kit'
import { NodeFetchHttpClient, httpProbe } from '../src/platform/node-fetch-client'
import { installHostGate, isHostBlocked, type HostGateHandle, type IpVerdict } from '../src/platform/host-gate'

// 真实 socket（回环上的假服务）：验证门禁确实接管了 Node 内置 fetch，且被拒的请求连都没连上。
// 本机可能处于代理 fake-ip 网络下（域名解析不可用），所以「公网」一律用测试替身构造：
// double = 把 127.0.0.1 当公网、其余回环当保留；域名用注入的 lookup 映射到回环。
let server: Server
let port = 0
const hits = new Map<string, number>()
const handles: HostGateHandle[] = []

function double(ip: string): IpVerdict {
  return ip === '127.0.0.1' ? 'public' : 'reserved'
}

function hit(path: string): number {
  return hits.get(path) ?? 0
}

async function attempt(url: string): Promise<{ ok: true, status: number, body: string } | { ok: false, err: any }> {
  try {
    const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(4000) })
    return { ok: true, status: resp.status, body: await resp.text() }
  }
  catch (err: any) {
    return { ok: false, err }
  }
}

function gate(opts: Parameters<typeof installHostGate>[0] = {}) {
  const h = installHostGate(opts)
  handles.push(h)
  return h
}

/** 域名 → 地址的注入解析器（不依赖真实 DNS） */
function nameLookup(table: Record<string, string | Array<[string, number]>>) {
  return ((hostname: string, _options: any, cb: any) => {
    setImmediate(() => {
      const answer = table[hostname]
      const list = !answer
        ? []
        : typeof answer === 'string' ? [[answer, 4]] as Array<[string, number]> : answer
      if (!list.length) return cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
      cb(null, list.map(([address, family]) => ({ address, family })))
    })
  }) as any
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const p = req.url ?? '/'
    hits.set(p, hit(p) + 1)
    if (p === '/r-lit') {
      res.writeHead(302, { location: `http://127.0.0.2:${port}/secret` })
      res.end()
      return
    }
    if (p === '/r-name') {
      res.writeHead(302, { location: `http://private.test:${port}/secret` })
      res.end()
      return
    }
    if (p === '/r-ok') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/landed` })
      res.end()
      return
    }
    if (p.startsWith('/big')) {
      // 传输层响应体兜底用例：/big 带 content-length，/big-chunked 分块；n = 总字节数
      const n = Number(new URL(p, 'http://x').searchParams.get('n')) || 0
      if (p.startsWith('/big-chunked')) {
        res.writeHead(200, { 'content-type': 'text/plain' })
        for (let sent = 0; sent < n; sent += 16 * 1024) res.write(Buffer.alloc(16 * 1024, 0x61))
        res.end()
      }
      else {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(n) })
        res.end(Buffer.alloc(n, 0x61))
      }
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as any).port
})

afterEach(async () => {
  for (const h of handles.splice(0)) await h.destroy()
})

afterAll(async () => {
  // 还原全局 dispatcher，不把门禁留给同进程后续的其他测试文件
  setGlobalDispatcher(new Agent())
  server.closeAllConnections?.()
  await new Promise<void>(r => server.close(() => r()))
})

describe('host gate × 真实 fetch', () => {
  it('真实分类器：回环字面量被拒，服务端零命中', async () => {
    gate()
    const r = await attempt(`http://127.0.0.1:${port}/ok?case=lit`)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(isHostBlocked(r.err.cause)).toBe(true)
    expect(r.err.cause.kind).toBe('address')
    expect(hit('/ok?case=lit')).toBe(0)
  })

  it('真实分类器：localhost 主机名在请求层就被拒', async () => {
    gate()
    const r = await attempt(`http://localhost:${port}/ok?case=name`)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(isHostBlocked(r.err.cause)).toBe(true)
    expect(r.err.cause.kind).toBe('name')
    expect(hit('/ok?case=name')).toBe(0)
  })

  it('测试替身：放行的字面量能连上假服务（证明 dispatcher 接管了内置 fetch）', async () => {
    gate({ classify: double })
    const r = await attempt(`http://127.0.0.1:${port}/ok?case=pass`)
    expect(r).toEqual({ ok: true, status: 200, body: 'ok' })
    expect(hit('/ok?case=pass')).toBe(1)
  })

  it('重定向到保留字面量：第二跳被拦，落点零命中', async () => {
    gate({ classify: double })
    const r = await attempt(`http://127.0.0.1:${port}/r-lit`)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(isHostBlocked(r.err.cause)).toBe(true)
    expect(r.err.cause.message).toContain('127.0.0.2')
    expect(hit('/secret')).toBe(0)
  })

  it('放行地址之间的正常重定向不受影响', async () => {
    gate({ classify: double })
    const r = await attempt(`http://127.0.0.1:${port}/r-ok`)
    expect(r).toEqual({ ok: true, status: 200, body: 'ok' })
    expect(hit('/landed')).toBe(1)
  })

  it('连接级：域名解析到保留地址即拒（含混合答案），解析到公网才连', async () => {
    const lookup = nameLookup({
      'public.test': '127.0.0.1',
      'private.test': '10.0.0.5',
      'mixed.test': [['127.0.0.1', 4], ['192.168.1.1', 4]],
    })
    gate({ classify: double, lookup })

    const pub = await attempt(`http://public.test:${port}/ok?case=dns-public`)
    expect(pub).toEqual({ ok: true, status: 200, body: 'ok' })
    expect(hit('/ok?case=dns-public')).toBe(1)

    for (const name of ['private.test', 'mixed.test']) {
      const r = await attempt(`http://${name}:${port}/ok?case=dns-blocked`)
      expect(r.ok, name).toBe(false)
      if (!r.ok) expect(isHostBlocked(r.err.cause), name).toBe(true)
    }
    expect(hit('/ok?case=dns-blocked')).toBe(0)
  })

  it('重定向到解析为保留地址的域名：那一跳被拦', async () => {
    const lookup = nameLookup({ 'private.test': '10.0.0.5' })
    gate({ classify: double, lookup })
    const r = await attempt(`http://127.0.0.1:${port}/r-name`)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(isHostBlocked(r.err.cause)).toBe(true)
    expect(hit('/secret')).toBe(0)
  })

  it('非 http(s) 协议在门禁处被拒', async () => {
    gate({ classify: double })
    const r = await attempt(`file:///etc/passwd`)
    expect(r.ok).toBe(false)
  })
})

describe('请求层错误映射', () => {
  it('NodeFetchHttpClient / httpProbe 把门禁原因带进错误文本', async () => {
    gate()
    await expect(new NodeFetchHttpClient().request({ url: `http://127.0.0.1:${port}/ok?case=client` }))
      .rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(HttpError)
        const e = err as HttpError
        expect(e.kind).toBe('network')
        expect(e.message.startsWith('[host-blocked]')).toBe(true)
        expect(e.raw).toContain('127.0.0.1')
        return true
      })
    await expect(httpProbe(`http://127.0.0.1:${port}/ok?case=probe`))
      .rejects.toSatisfy((err: unknown) => (err as HttpError).message.startsWith('[host-blocked]'))
    expect(hit('/ok?case=client')).toBe(0)
    expect(hit('/ok?case=probe')).toBe(0)
  })
})

describe('传输层响应体兜底（maxResponseBytes）', () => {
  const OVER = 256 * 1024

  it('超限：连接被切断。fetch 抛的是通用错误，认不出是超限——精确上限因此放在读体层（body-limit.test.ts）', async () => {
    gate({ classify: double, maxResponseBytes: 64 * 1024 })
    for (const path of [`/big?n=${OVER}`, `/big-chunked?n=${OVER}`]) {
      const r = await attempt(`http://127.0.0.1:${port}${path}`)
      expect(r.ok, path).toBe(false)
      if (r.ok) return
      expect(r.err.message).toBe('terminated')
      expect(r.err.code).toBeUndefined()
      expect(isHostBlocked(r.err.cause)).toBe(false)
    }
    // 没超限的照常读完
    const small = await attempt(`http://127.0.0.1:${port}/big?n=32768`)
    expect(small.ok).toBe(true)
    if (small.ok) expect(small.body.length).toBe(32768)
  })

  it('缺省 64 MiB：常规大小的响应不受影响', async () => {
    gate({ classify: double })
    const r = await attempt(`http://127.0.0.1:${port}/big?n=131072`)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.body.length).toBe(131072)
  })
})
