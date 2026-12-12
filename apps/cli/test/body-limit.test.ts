import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { gzipSync } from 'node:zlib'
import { Agent, setGlobalDispatcher } from 'undici'
import { describeHttpError, HttpError, resolveMediaFromPlayPage } from '@zplayer/shared/cli-kit'
import type { Site } from '@zplayer/shared/cli-kit'
import { DEFAULT_MAX_RESPONSE_BYTES, installHostGate, type HostGateHandle, type IpVerdict } from '../src/platform/host-gate'
import { boundedFetch, installNodePlatformHttp, MCP_MAX_BODY_BYTES, NodeFetchHttpClient, setMaxBodyBytes } from '../src/platform/node-fetch-client'
import { ProbeScheduler } from '../src/probe/scheduler'
import { probeVideoSource } from '../src/probe/video'

// adapter 走 shared 注入的 HttpClient（播放页用例要过 t1 adapter）
installNodePlatformHttp()

// 响应体上限（只有 MCP 入口设，见 mcp-main.ts）：清单 / 订阅 / 播放页都是整包读进内存的，
// URL 又由模型给出，没有上限时一个超大文件就能把进程内存吃光。
// 回环假服务充当上游；播放页解析自带公网地址守卫（回环直接拒绝），所以那两个用例用
// 门禁替身 + 注入的 lookup 把 cms.test / page.test 映射到回环。
const LIMIT = 64 * 1024
const OVER = 256 * 1024
const PIECE = 16 * 1024
const T1_VIDEO = { vod_id: 9, vod_name: '测试剧', vod_remarks: '全12集' }
const hits = new Map<string, number>()
const hit = (p: string) => hits.get(p) ?? 0

const double = (ip: string): IpVerdict => (ip === '127.0.0.1' ? 'public' : 'reserved')

/** 域名 → 地址的注入解析器（不依赖真实 DNS） */
function nameLookup(table: Record<string, string>) {
  return ((hostname: string, _options: any, cb: any) => {
    setImmediate(() => {
      const address = table[hostname]
      if (!address) return cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
      cb(null, [{ address, family: 4 }])
    })
  }) as any
}

let server: Server
let port = 0
let base = ''
let gateHandle: HostGateHandle | undefined

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    hits.set(u.pathname, hit(u.pathname) + 1)
    const n = Number(u.searchParams.get('n')) || 0
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (u.pathname === '/cl') {
      // 带 content-length
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(n) })
      res.end(Buffer.alloc(n, 0x61))
    }
    else if (u.pathname === '/chunked') {
      // 分块传输、没有 content-length
      res.writeHead(200, { 'content-type': 'text/plain' })
      for (let sent = 0; sent < n; sent += PIECE) res.write(Buffer.alloc(PIECE, 0x61))
      res.end()
    }
    else if (u.pathname === '/gzip') {
      // 压缩后很小（content-length 远小于上限），解压后超限
      const z = gzipSync(Buffer.alloc(n, 0x61))
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': String(z.length) })
      res.end(z)
    }
    else if (u.pathname === '/bytes') {
      // 非 UTF-8 二进制（0..255 循环）
      const buf = Buffer.allocUnsafe(n)
      for (let i = 0; i < n; i++) buf[i] = i & 255
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(n) })
      res.end(buf)
    }
    else if (u.pathname === '/bom') {
      // 带 UTF-8 BOM 的清单：原生 resp.text() 会剥离 BOM，加了限的路径必须一致
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('\uFEFF#EXTM3U\n#EXTINF:-1 group-title="G",CCTV-1\nhttp://x/y.m3u8\n')
    }
    else if (u.pathname === '/json') {
      json({ ok: 1, list: [1, 2, 3] })
    }
    else if (u.pathname.endsWith('/vod') && u.searchParams.get('ac') === 'class') {
      json({ code: 1, class: [{ type_id: 1, type_name: '剧情' }] })
    }
    else if (u.pathname.endsWith('/vod') && u.searchParams.get('ac') === 'detail') {
      // 播放地址是播放页（不是直链）：探测要先抓页、从页面里提取流地址
      json({ code: 1, list: [{ ...T1_VIDEO, vod_play_from: '线路1', vod_play_url: `第1集$http://page.test:${port}/play-page` }] })
    }
    else if (u.pathname.endsWith('/vod') && (u.searchParams.get('wd') !== null || u.searchParams.get('ac') === 'videolist')) {
      json({ code: 1, page: 1, pagecount: 1, total: 1, list: [T1_VIDEO] })
    }
    else if (u.pathname === '/play-page') {
      // 流地址藏在页面末尾：整包读完才提得到，超限读不到
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<html><body>${'a'.repeat(OVER)}<script>var src = "http://page.test:${port}/1.m3u8"</script></body></html>`)
    }
    else if (u.pathname === '/1.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXTINF:4,\ns.ts\n')
    }
    else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as any).port
  base = `http://127.0.0.1:${port}`
  const lookup = nameLookup({ 'cms.test': '127.0.0.1', 'page.test': '127.0.0.1' })
  gateHandle = installHostGate({ classify: double, lookup })
})

afterEach(() => {
  setMaxBodyBytes(Number.POSITIVE_INFINITY)
})

afterAll(async () => {
  await gateHandle?.destroy()
  // 还原全局 dispatcher，不把门禁留给同进程后续的其他测试文件
  setGlobalDispatcher(new Agent())
  server.closeAllConnections?.()
  await new Promise<void>(r => server.close(() => r()))
})

async function failure(p: Promise<unknown>): Promise<HttpError> {
  try {
    await p
  }
  catch (err) {
    expect(err).toBeInstanceOf(HttpError)
    return err as HttpError
  }
  throw new Error('应当以 body-too-large 失败，却成功了')
}

describe('响应体上限（只有 MCP 进程设）', () => {
  const client = new NodeFetchHttpClient()

  it('CLI 缺省不设上限：boundedFetch 就是传入的函数（CLI 路径零改动）', () => {
    expect(boundedFetch()).toBe(fetch)
    const custom = (async () => new Response())
    expect(boundedFetch(custom)).toBe(custom)
  })

  it('content-length 声明超限：不读体，直接失败并指明改用 CLI', async () => {
    setMaxBodyBytes(LIMIT)
    const err = await failure(client.request({ url: `${base}/cl?n=${OVER}` }))
    expect(err.kind).toBe('body-too-large')
    expect(err.message).toBe(
      `[body-too-large] ${base}/cl?n=${OVER} —— 响应头声明 ${OVER} 字节，超过上限 ${LIMIT} 字节。MCP 不处理这么大的清单 / 订阅，请改用 CLI（zplayer probe）`,
    )
    // 提示是「超过读取上限」，不能落成别的 kind 的说法（如「上游返回非 2xx」）
    const text = describeHttpError(err)
    expect(text).toContain('响应体超过客户端的读取上限')
    expect(text).not.toContain('非 2xx')
  })

  it('分块传输（没有 content-length）：读的过程中超限即失败', async () => {
    setMaxBodyBytes(LIMIT)
    const err = await failure(client.request({ url: `${base}/chunked?n=${OVER}` }))
    expect(err.kind).toBe('body-too-large')
    expect(err.raw).toContain('已读到')
    expect(err.raw).not.toContain('响应头声明')
  })

  it('gzip 响应按解压后的大小计：content-length 很小的压缩体照样被拒', async () => {
    setMaxBodyBytes(LIMIT)
    const err = await failure(client.request({ url: `${base}/gzip?n=${OVER}` }))
    expect(err.kind).toBe('body-too-large')
    expect(err.raw).toContain('已读到')
  })

  it('恰好等于上限：放行', async () => {
    setMaxBodyBytes(LIMIT)
    const res = await client.request<string>({ url: `${base}/cl?n=${LIMIT}` })
    expect(res.statusCode).toBe(200)
    expect(res.data.length).toBe(LIMIT)
  })

  it('没超限：字节 / 文本 / JSON 与原生读取一致（含 BOM 剥离）', async () => {
    setMaxBodyBytes(1024 * 1024)
    const nativeBytes = new Uint8Array(await (await fetch(`${base}/bytes?n=${OVER}`)).arrayBuffer())
    const viaClient = await client.request({ url: `${base}/bytes?n=${OVER}`, responseType: 'arraybuffer' })
    expect(viaClient.data).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(viaClient.data as Uint8Array).equals(Buffer.from(nativeBytes))).toBe(true)

    const nativeText = await (await fetch(`${base}/bom`)).text()
    const viaText = await client.get<string>(`${base}/bom`)
    expect(viaText).toBe(nativeText)
    expect(viaText.startsWith('#EXTM3U')).toBe(true)

    expect(await client.get(`${base}/json`)).toEqual(await (await fetch(`${base}/json`)).json())
  })

  it('body-too-large 不重试：同一个地址再拉一次还是这么大', async () => {
    setMaxBodyBytes(LIMIT)
    const before = hit('/cl')
    const scheduler = new ProbeScheduler({ concurrency: 2, retries: 2 })
    await expect(scheduler.withRetry('127.0.0.1', () => client.get(`${base}/cl?n=${OVER}`)))
      .rejects.toSatisfy((err: unknown) => (err as HttpError).kind === 'body-too-large')
    expect(hit('/cl')).toBe(before + 1)
  })

  it('绕过 HttpClient 的调用方：包一层 boundedFetch 同样有上限，响应头照常拿得到', async () => {
    setMaxBodyBytes(LIMIT)
    let calls = 0
    const inner = (url: string, init?: RequestInit) => {
      calls++
      return fetch(url, init)
    }
    const resp = await boundedFetch(inner)(`${base}/chunked?n=${OVER}`)
    expect(calls).toBe(1)
    expect(resp.status).toBe(200)
    expect(resp.headers.get('content-type')).toBe('text/plain')
    const err = await failure(resp.text())
    expect(err.kind).toBe('body-too-large')
    expect(err.raw).toContain('已读到')
  })

  it('精确上限小于门禁的传输层兜底：分块传输先撞兜底的话，模型看到的是「连接中断」', () => {
    expect(MCP_MAX_BODY_BYTES).toBe(16 * 1024 * 1024)
    expect(MCP_MAX_BODY_BYTES).toBeLessThan(DEFAULT_MAX_RESPONSE_BYTES)
  })
})

describe('播放页解析（唯一绕过 HttpClient 的整包读取）', () => {
  // 端口在 beforeAll 才定下来，所以 site 在用例里构造
  const makeSite = () => ({ id: 't1-page', name: 'T1', url: `http://cms.test:${port}/api.php/provide/vod`, type: 't1', enabled: true }) as Site
  const opts = { depth: 3 as const, samples: 1, strictMobile: false, includeDisabled: false, timeoutMs: 5000 }

  it('不限时整包读完，页面末尾的流地址提得到', async () => {
    const obs = await probeVideoSource(makeSite(), opts, new ProbeScheduler({ concurrency: 4, retries: 0 }))
    expect(obs.checks.play?.ok).toBe(true)
  })

  it('设了上限：播放页超限即停，退回探测播放页本身（不是把整页读进内存）', async () => {
    const before = hit('/play-page')
    setMaxBodyBytes(LIMIT)
    const obs = await probeVideoSource(makeSite(), opts, new ProbeScheduler({ concurrency: 4, retries: 0 }))
    expect(obs.checks.play?.ok).toBe(false)
    // 整页读过两次（t1 adapter 自己抓一次 + video.ts 抓一次），都停在超限处、没有重试；
    // 最后探测的是播放页本身（text/html → 不可播），不是页面末尾那个流地址
    expect(hit('/play-page') - before).toBe(3)
    expect(hit('/1.m3u8')).toBe(1)
  })
})
