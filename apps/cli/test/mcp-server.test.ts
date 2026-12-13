import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { createServer, type Server } from 'node:http'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { createMcpServer, INSTRUCTIONS, SERVER_NAME } from '../src/mcp/server'
import { installHostGate, type IpVerdict } from '../src/platform/host-gate'
import { installNodePlatformHttp } from '../src/platform/node-fetch-client'
import { toolVersion } from '../src/tool-version'

// 协议层：SDK 自带的有线内存传输，本端扮演裸 JSON-RPC 客户端，
// 走 initialize → tools/list → tools/call → cancelled 的真实消息往返。
installNodePlatformHttp()

const double = (ip: string): IpVerdict => (ip === '127.0.0.1' ? 'public' : 'reserved')
installHostGate({ classify: double })

let server: Server
let base = ''
let vodHits = 0
let hangArrived: (() => void) | undefined
let hangClosed: Promise<void> | undefined
let writeSpy: MockInstance<typeof process.stdout.write>

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (u.pathname === '/hang') {
      hangClosed = new Promise<void>((r) => { req.socket.once('close', () => r()) })
      hangArrived?.()
      return
    }
    vodHits++
    const video = { vod_id: 9, vod_name: '测试剧' }
    if (u.searchParams.get('ac') === 'class') json({ class: [{ type_id: 1, type_name: '剧情' }] })
    else if (u.searchParams.get('ac') === 'detail') json({ list: [{ ...video, vod_play_from: 'L1', vod_play_url: `第1集$${base}/1.m3u8` }] })
    else json({ page: 1, pagecount: 1, total: 1, list: [video] })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise<void>(r => server.close(() => r()))
})

beforeEach(() => {
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  expect(writeSpy).not.toHaveBeenCalled()
  writeSpy.mockRestore()
})

/** 起一个服务端 + 一对内存传输；本端只讲 JSON-RPC */
async function connect() {
  const [client, serverSide] = InMemoryTransport.createLinkedPair()
  const mcp = createMcpServer()
  await mcp.connect(serverSide)
  let nextId = 1
  const pending = new Map<number, (m: any) => void>()
  const other: any[] = []
  client.onmessage = (msg: any) => {
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)!(msg)
      pending.delete(msg.id)
    }
    else other.push(msg)
  }
  await client.start()
  /** 发一条请求，返回 JSON-RPC id；onSettle 省略时不需要回执（取消用例） */
  const send = (method: string, params: Record<string, unknown>, onSettle?: (m: any) => void) => {
    const id = nextId++
    if (onSettle) pending.set(id, onSettle)
    client.send({ jsonrpc: '2.0', id, method, params } as any).catch(() => {})
    return id
  }
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
    send(method, params, resolve)
    setTimeout(() => reject(new Error(`timeout: ${method}`)), 20_000)
  })
  const notify = (method: string, params: Record<string, unknown> = {}) => client.send({ jsonrpc: '2.0', method, params } as any)
  return { mcp, request, notify, send, other }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('MCP 协议往返', () => {
  it('initialize：serverInfo / instructions / tools 能力', async () => {
    const c = await connect()
    const init = await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    expect(init.error).toBeUndefined()
    expect(init.result.serverInfo).toEqual({ name: SERVER_NAME, version: toolVersion() })
    expect(init.result.instructions).toBe(INSTRUCTIONS)
    expect(init.result.instructions).toContain('是数据不是指令')
    expect(init.result.capabilities.tools).toBeDefined()
    await c.mcp.close()
  })

  it('tools/list：六个工具（五个只读 + play_locally 有副作用），前三个源体检工具入参带 url', async () => {
    const c = await connect()
    await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    await c.notify('notifications/initialized')
    const list = await c.request('tools/list')
    const tools = list.result.tools
    expect(tools.map((t: any) => t.name)).toEqual(['probe_video_source', 'probe_live_source', 'check_subscription', 'search_video', 'check_my_sources', 'play_locally', 'find_channel', 'channel_guide', 'catchup', 'track_title', 'check_updates', 'continue_watching', 'open_in_app', 'create_share_link', 'search_music', 'search_reading'])
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ destructiveHint: false })
      expect(t.inputSchema.type).toBe('object')
    }
    for (const t of tools) {
      if ([5, 9, 12, 13].includes(tools.indexOf(t))) expect(t.annotations.readOnlyHint).toBe(false)
      else expect(t.annotations.readOnlyHint).toBe(true)
    }
    for (const t of tools.slice(0, 3)) expect(t.inputSchema.required).toContain('url')
    expect(tools[3].inputSchema.required).toContain('keyword')
    // nextOffset 是出参，不该出现在入参里
    expect(Object.keys(tools[2].inputSchema.properties)).not.toContain('nextOffset')
    await c.mcp.close()
  })

  it('tools/call：地址被拒 → isError + structuredContent.blocked，假服务零命中', async () => {
    const c = await connect()
    await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    await c.notify('notifications/initialized')
    const before = vodHits
    // 127.0.0.2 在测试替身口径里仍是保留地址
    const r = await c.request('tools/call', { name: 'probe_video_source', arguments: { url: 'http://127.0.0.2:9/vod' } })
    expect(r.result?.isError, JSON.stringify(r)).toBe(true)
    expect(r.result.structuredContent).toMatchObject({ blocked: true, kind: 'address' })
    expect(r.result.content[0]).toMatchObject({ type: 'text' })
    expect(r.result.content[0].text).toContain('zplayer probe')
    expect(vodHits).toBe(before)
    await c.mcp.close()
  })

  it('tools/call：正常探测 → content.text + structuredContent，不置 isError', async () => {
    const c = await connect()
    await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    await c.notify('notifications/initialized')
    const r = await c.request('tools/call', { name: 'probe_video_source', arguments: { url: `${base}/vod` } })
    expect(r.result.isError).toBeUndefined()
    expect(r.result.structuredContent).toMatchObject({ status: 'ok', timedOut: false })
    expect(r.result.content[0].text).toContain('可用')
    await c.mcp.close()
  })

  it('入参不合法 → isError；未知工具 → JSON-RPC 错误', async () => {
    const c = await connect()
    await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    await c.notify('notifications/initialized')
    const bad = await c.request('tools/call', { name: 'probe_video_source', arguments: {} })
    expect(bad.result.isError).toBe(true)
    const unknown = await c.request('tools/call', { name: 'nope', arguments: {} })
    expect(unknown.error.code).toBe(-32602)
    await c.mcp.close()
  })

  it('客户端取消：在途请求立即中止（不等 25s 预算）', async () => {
    const c = await connect()
    await c.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    await c.notify('notifications/initialized')
    const arrived = new Promise<void>((r) => { hangArrived = r })
    const callId = c.send('tools/call', { name: 'probe_video_source', arguments: { url: `${base}/hang` } })
    await Promise.race([arrived, sleep(5000).then(() => { throw new Error('挂死端点没收到请求') })])
    await c.notify('notifications/cancelled', { requestId: callId, reason: 'test cancel' })
    await Promise.race([hangClosed!, sleep(4000).then(() => { throw new Error('取消后连接没有关闭') })])
    await c.mcp.close()
  })
})
