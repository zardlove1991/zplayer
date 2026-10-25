// local-service-kit 单测（N5）：账本完整性 / 试绑扫描 / 并发去重 / 串行门 / close 三态。
// 纯 node 直测（kit 零 electron 依赖），端口探测用真实回环监听。
import { describe, it, expect, afterEach } from 'vitest'
import net from 'node:net'
import http from 'node:http'
import { LOCAL_SERVICE_PORTS, isPortFree, bindFirstFree, createPendingEnsure, createSerialGate, closeServer } from './local-service-kit.js'

const openServers = []
afterEach(async () => {
  await Promise.all(openServers.splice(0).map(s => new Promise(r => s.close(r))))
})

function listen(port = 0, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.listen(port, host, () => resolve(srv))
  })
}

describe('端口窗口账本', () => {
  it('各段不重叠、都在 28888-29089 内、每段宽度 ≤ 40', () => {
    const ranges = Object.entries(LOCAL_SERVICE_PORTS)
    expect(ranges.length).toBeGreaterThanOrEqual(6)
    const sorted = ranges.map(([name, w]) => ({ name, ...w })).sort((a, b) => a.start - b.start)
    for (const w of sorted) {
      expect(w.start).toBeGreaterThanOrEqual(28888)
      expect(w.end).toBeLessThanOrEqual(29089)
      expect(w.end - w.start + 1).toBeLessThanOrEqual(40)
      expect(w.end).toBeGreaterThanOrEqual(w.start)
    }
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].start, `${sorted[i - 1].name} 与 ${sorted[i].name} 窗口重叠`).toBeGreaterThan(sorted[i - 1].end)
    }
  })
})

describe('isPortFree', () => {
  it('空闲端口 true；被监听端口 false', async () => {
    const srv = await listen()
    openServers.push(srv)
    const port = srv.address().port
    expect(await isPortFree(port)).toBe(false)
    // 找一个没被占的（当前监听端口 +1 大概率空闲，双探防撞）
    const free = await isPortFree(port + 1) || await isPortFree(port + 2)
    expect(free).toBe(true)
  })
})

describe('bindFirstFree（试绑即保留）', () => {
  const WIN = { start: 39401, end: 39405 }

  it('窗口内第一个空闲口胜出，返回的 server 已监听该口', async () => {
    const blocker = await listen(WIN.start)
    openServers.push(blocker)
    const r = await bindFirstFree({ createServer: () => http.createServer(), window: WIN })
    expect(r).not.toBeNull()
    expect(r.port).toBe(WIN.start + 1)
    expect(r.server.listening).toBe(true)
    r.server.close()
  })

  it('preferred 在窗口内时排最前；preferred 被占则顺延窗口', async () => {
    const r1 = await bindFirstFree({ createServer: () => http.createServer(), window: WIN, preferred: WIN.start + 2 })
    expect(r1.port).toBe(WIN.start + 2)
    r1.server.close()

    const blocker = await listen(WIN.start + 2)
    openServers.push(blocker)
    const r2 = await bindFirstFree({ createServer: () => http.createServer(), window: WIN, preferred: WIN.start + 2 })
    expect(r2.port).toBe(WIN.start)
    r2.server.close()
  })

  it('preferred 在窗口外忽略；全占返回 null 且不抛', async () => {
    for (let p = WIN.start; p <= WIN.end; p++) openServers.push(await listen(p))
    const r = await bindFirstFree({
      createServer: () => http.createServer(),
      window: WIN,
      preferred: 12345, // 窗口外 → 忽略
    })
    expect(r).toBeNull()
  })
})

describe('createPendingEnsure（并发去重）', () => {
  it('并发调用只执行一次，共乘同一结果', async () => {
    let calls = 0
    const guard = createPendingEnsure()
    const task = () => new Promise(r => { calls++; setTimeout(() => r('ok'), 20) })
    const results = await Promise.all(Array.from({ length: 5 }, () => guard.guardedRun(task)))
    expect(calls).toBe(1)
    expect(results).toEqual(['ok', 'ok', 'ok', 'ok', 'ok'])
  })

  it('完成后新调用重新执行；进行中 isBusy', async () => {
    let calls = 0
    const guard = createPendingEnsure()
    const task = async () => ++calls
    await guard.guardedRun(task)
    expect(guard.isBusy()).toBe(false)
    const p = guard.guardedRun(task)
    expect(guard.isBusy()).toBe(true)
    await p
    expect(calls).toBe(2)
  })

  it('失败清空 pending，错误传给所有共乘者；下一次调用可重试', async () => {
    const guard = createPendingEnsure()
    const boom = async () => { throw new Error('boom') }
    const results = await Promise.allSettled([guard.guardedRun(boom), guard.guardedRun(boom)])
    expect(results.every(r => r.status === 'rejected' && r.reason.message === 'boom')).toBe(true)
    expect(guard.isBusy()).toBe(false)
    await expect(guard.guardedRun(async () => 'recovered')).resolves.toBe('recovered')
  })
})

describe('createSerialGate（串行门）', () => {
  it('任务严格按提交顺序执行（并发提交也不乱序）', async () => {
    const order = []
    const gate = createSerialGate()
    const slow = gate.run(async () => { await new Promise(r => setTimeout(r, 50)); order.push('a') })
    const fast = gate.run(async () => { order.push('b') })
    await Promise.all([slow, fast])
    expect(order).toEqual(['a', 'b'])
  })

  it('前一个失败不断链，错误只归各自调用方', async () => {
    const gate = createSerialGate()
    const p1 = gate.run(async () => { throw new Error('boom') })
    const p2 = gate.run(async () => 'next')
    await expect(p1).rejects.toThrow('boom')
    await expect(p2).resolves.toBe('next')
  })
})

describe('closeServer（close 三态）', () => {
  it('无连接时 close 回调正常返回', async () => {
    const srv = http.createServer()
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    await closeServer(srv)
    expect(srv.listening).toBe(false)
  })

  it('长连接阻塞 close 时超时兜底返回（closeAllConnections 缺席的老形态）', async () => {
    const srv = http.createServer((req, res) => { /* 不应答，保持连接挂着 */ })
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    const port = srv.address().port
    // 必须等握手完成再 close：连接未建立时 close 会直接拒绝挂起连接（Windows 实测竞态）
    const sock = await new Promise((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1')
      s.once('connect', () => resolve(s))
      s.once('error', reject)
    })
    sock.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n') // 挂起请求占住连接
    await new Promise(r => setTimeout(r, 30)) // 让请求进到 server 侧
    // 模拟无 closeAllConnections 的运行时
    srv.closeAllConnections = undefined
    const t0 = Date.now()
    await closeServer(srv, 150)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    sock.destroy()
  })
})
