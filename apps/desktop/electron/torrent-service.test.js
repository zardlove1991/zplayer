// apps/desktop/electron/torrent-service.test.js
// 纯函数层测试（parseMagnetUri / buildStreamUrl）+ 云同步隔离守卫。
// vitest node 环境可直接 import（webtorrent 是 ensureTorrentService 内的动态 import，不触加载）。

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMagnetUri, buildStreamUrl, pickLruVictims, describeMetadataTimeout, collectDiscoveryState, diffSelection, DEFAULT_ANNOUNCE, removeTorrent, addTorrent, stopTorrentService, listTorrents } from './torrent-service'

const FILE = fileURLToPath(import.meta.url)

// webtorrent mock：addTorrent 引擎层最小桩。torrent-service.js 里 ensureTorrentService 是
// `await import('webtorrent')` 动态导入，vi.mock 对动态导入同样生效（vitest 模块 mock）。
// 调用记录经 vi.hoisted 暴露给用例断言（mock 工厂会被提升，不能引用普通顶层变量）。
const fake = vi.hoisted(() => ({
  adds: [],     // 每次 client.add(magnet, opts, cb) 一条 { magnet, opts, torrent }
  removes: [],  // 每次 client.remove(t, opts, cb) 一条 { torrent }
  destroys: 0,  // client.destroy 次数
}))

vi.mock('webtorrent', async () => {
  const { EventEmitter } = await import('node:events')
  class FakeTorrent extends EventEmitter {
    constructor() {
      super()
      // addTorrent 后续用到的最小面：snapshot/refreshFiles/applyFileSelection/事件监听
      this.name = 'FakeTorrent'
      this.files = []
      this.progress = 0
      this.downloaded = 0
      this.length = 0
      this.downloadSpeed = 0
      this.numPeers = 2 // 非 0：90s 无 peer 僵尸清理不能被误触发
      this.magnetURI = ''
    }
    destroy() {}
  }
  class FakeWebTorrent {
    constructor(opts) { this.opts = opts }
    add(magnet, addOpts, cb) {
      const t = new FakeTorrent()
      fake.adds.push({ magnet, opts: addOpts, torrent: t })
      if (cb) cb(t)
      return t
    }
    // listen 同步回调（真实 createServer 是异步 listen，桩里同步化省定时器）
    createServer() {
      return { listen: (_port, _host, cb) => cb(), address: () => ({ port: 40001 }) }
    }
    remove(t, _opts, cb) {
      fake.removes.push({ torrent: t })
      if (cb) cb()
      return Promise.resolve() // 生产代码对 remove 返回值 .catch，必须是 thenable
    }
    destroy() { fake.destroys += 1 }
  }
  return { default: FakeWebTorrent }
})

// 预热 mock 的动态导入链：ensureTorrentService 内部的 await import('webtorrent') 与 mock 工厂的
// await import('node:events') 在此处先行解析进模块缓存，避免首个用例把 vite 冷启动耗时压进
// flushUntil 的等待窗口（2026-11-14 首跑冷缓存偶发过一次整链停滞，属基础设施抖动，不属被测逻辑）
await import('webtorrent')

describe('parseMagnetUri', () => {
  it('合法 v1 hex + dn 中文解码', () => {
    const r = parseMagnetUri('magnet:?xt=urn:btih:2CEBCB00165734F5BF32E4988201F7FBDD4BA0CB&dn=%E6%B5%8B%E8%AF%95')
    expect(r.infoHash).toBe('2cebcb00165734f5bf32e4988201f7fbdd4ba0cb')
    expect(r.displayName).toBe('测试')
  })

  it('base32 btih → 40 位 hex', () => {
    // hex 2cebcb00165734f5bf32e4988201f7fbdd4ba0cb 的 base32 编码
    const r = parseMagnetUri('magnet:?xt=urn:btih:ftv4waawk42plpzs4smieapx7pouxigl')
    expect(r.infoHash).toBe('2cebcb00165734f5bf32e4988201f7fbdd4ba0cb')
  })

  it('缺 xt / 非 btih / 非法 base32 / 超长 全部拒绝', () => {
    expect(() => parseMagnetUri('magnet:?dn=x')).toThrow('btih')
    expect(() => parseMagnetUri('magnet:?xt=urn:btmh:1220abcd')).toThrow('btih')
    expect(() => parseMagnetUri('magnet:?xt=urn:btih:zzzz')).toThrow()
    expect(() => parseMagnetUri(`magnet:?xt=urn:btih:${'a'.repeat(41)}&x=${'y'.repeat(5000)}`)).toThrow()
  })

  it('非 magnet 协议拒绝', () => {
    expect(() => parseMagnetUri('https://a.com/x')).toThrow('magnet')
  })

  it('tr= 原样带回 trackers（诊断区分用户指定 vs 仅内置兜底）', () => {
    const r = parseMagnetUri(`magnet:?xt=urn:btih:${'a'.repeat(40)}&tr=${encodeURIComponent('udp://t.example.com:1337/announce')}&tr=${encodeURIComponent('udp://t2.example.com:80/announce')}`)
    expect(r.trackers).toEqual(['udp://t.example.com:1337/announce', 'udp://t2.example.com:80/announce'])
  })

  it('无 tr= 时 trackers 为空数组', () => {
    expect(parseMagnetUri(`magnet:?xt=urn:btih:${'a'.repeat(40)}`).trackers).toEqual([])
  })

  it('dn 含裸 % 不炸（单次解码，不叠 decodeURIComponent）', () => {
    const encoded = parseMagnetUri(`magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=100%25.mp4`)
    expect(encoded.displayName).toBe('100%.mp4')
    const raw = parseMagnetUri(`magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=100%.mp4`)
    expect(raw.displayName).toBe('100%.mp4')
  })
})

describe('describeMetadataTimeout（超时文案按发现状态分诊）', () => {
  it('已连上 peer：元数据交换失败，提示续传重试', () => {
    const msg = describeMetadataTimeout({ dhtEnabled: true, dhtNodes: 200, numPeers: 3, hadTrackers: true })
    expect(msg).toContain('3 个 peer')
    expect(msg).toContain('元数据交换失败')
  })

  it('DHT 被设置关闭：提示开启 DHT', () => {
    const msg = describeMetadataTimeout({ dhtEnabled: false, dhtNodes: 0, numPeers: 0, hadTrackers: false })
    expect(msg).toContain('DHT 已')
  })

  it('DHT 0 节点：UDP 疑似被拦或死种', () => {
    const msg = describeMetadataTimeout({ dhtEnabled: true, dhtNodes: 0, numPeers: 0, hadTrackers: true })
    expect(msg).toContain('UDP')
  })

  it('DHT 正常但 0 peer + magnet 带 tracker：无人做种', () => {
    const msg = describeMetadataTimeout({ dhtEnabled: true, dhtNodes: 150, numPeers: 0, hadTrackers: true })
    expect(msg).toContain('无人做种')
    expect(msg).not.toContain('内置公共 tracker')
  })

  it('DHT 正常但 0 peer + magnet 无 tracker：文案注明已用内置兜底', () => {
    const msg = describeMetadataTimeout({ dhtEnabled: true, dhtNodes: 150, numPeers: 0, hadTrackers: false })
    expect(msg).toContain('无人做种')
    expect(msg).toContain('内置公共 tracker')
  })
})

describe('collectDiscoveryState（webtorrent 内部形状漂移时安全降级）', () => {
  it('torrent/discovery/dht 全 undefined：dhtNodes 归 0，不抛错', () => {
    expect(collectDiscoveryState(undefined, true, [])).toEqual({ dhtEnabled: true, dhtNodes: 0, numPeers: 0, hadTrackers: false })
    expect(collectDiscoveryState({}, false, [])).toEqual({ dhtEnabled: false, dhtNodes: 0, numPeers: 0, hadTrackers: false })
  })

  it('正常状态透传', () => {
    const t = { discovery: { dht: { nodes: [{}, {}, {}] } }, numPeers: 2 }
    expect(collectDiscoveryState(t, true, ['udp://x/announce'])).toEqual({ dhtEnabled: true, dhtNodes: 3, numPeers: 2, hadTrackers: true })
  })

  it('内置兜底 tracker 列表非空且全为合法 announce URL', () => {
    expect(DEFAULT_ANNOUNCE.length).toBeGreaterThanOrEqual(5)
    expect(DEFAULT_ANNOUNCE.every(u => /^udp:\/\/|^https?:\/\//.test(u))).toBe(true)
  })
})

describe('buildStreamUrl', () => {
  it('拼装 + filePath 逐段编码', () => {
    expect(buildStreamUrl(12345, 'a'.repeat(40), 'dir sub/文 件.mp4'))
      .toBe(`http://127.0.0.1:12345/webtorrent/${'a'.repeat(40)}/dir%20sub/%E6%96%87%20%E4%BB%B6.mp4`)
  })

  it('infoHash 非法拒绝', () => {
    expect(() => buildStreamUrl(1, '../evil', 'x')).toThrow('infoHash')
  })
})

describe('pickLruVictims（磁盘上限 LRU）', () => {
  const entries = [
    { infoHash: 'a', lastAccessedAt: 100, active: false },
    { infoHash: 'b', lastAccessedAt: 200, active: true }, // 播放中豁免
    { infoHash: 'c', lastAccessedAt: 300, active: false },
    { infoHash: 'd', lastAccessedAt: 400, active: false },
  ]
  const sizes = new Map([['a', 5], ['b', 3], ['c', 4], ['d', 2]].map(([k, v]) => [k, v * 1024 ** 3]))

  it('未超限：不删任何任务', () => {
    expect(pickLruVictims(entries, sizes, 15 * 1024 ** 3)).toEqual([])
  })

  it('超限：按 lastAccessedAt 升序删 inactive，豁免 active', () => {
    // 总 14GB，上限 10GB → 需释放 4GB；最旧 inactive 是 a(5GB)
    const victims = pickLruVictims(entries, sizes, 10 * 1024 ** 3)
    expect(victims).toEqual(['a'])
  })

  it('严重超限：连续删到达标，active 永不入选', () => {
    const victims = pickLruVictims(entries, sizes, 2 * 1024 ** 3)
    // 需释放 12GB：a(5) → c(4) → d(2) 共 11GB 仍差 1GB，但 b active 豁免且已无候选
    expect(victims).toEqual(['a', 'c', 'd'])
  })
})

describe('diffSelection（选择性下载勾选 diff）', () => {
  it('新增→toSelect，取消→toDeselect，交集不动', () => {
    const { toSelect, toDeselect } = diffSelection(['/a', '/b'], ['/b', '/c'])
    expect(toSelect).toEqual(['/c'])
    expect(toDeselect).toEqual(['/a'])
  })

  it('全空 diff', () => {
    expect(diffSelection([], [])).toEqual({ toSelect: [], toDeselect: [] })
  })
})

// 云同步隔离守卫：种子任务历史绝不进 WebDAV/Gist 快照（隐私红线，设计 §2.6）
describe('云同步隔离', () => {
  it('useSync.ts 的同步收集清单不含 torrent', () => {
    const useSyncPath = path.resolve(path.dirname(FILE), '../../../packages/shared/src/sync/useSync.ts')
    const source = fs.readFileSync(useSyncPath, 'utf-8')
    expect(source.includes('torrent')).toBe(false)
  })
})

// removeTorrent 引擎无关性（2026-11-14 用户实测 bug：重启后 state=null，删暂停任务
// 抛 TypeError: Cannot read properties of null (reading 'tasks')）
describe('removeTorrent（state=null 引擎未启动）', () => {
  const HASH = '2cebcc00165734f5bf32e4988201f7fbdd4ba0cb'

  it('state=null 照常广播 removed（渲染层清行不依赖引擎）', async () => {
    const events = []
    await removeTorrent(HASH, false, (type, payload) => events.push([type, payload]), undefined)
    expect(events).toEqual([['removed', { type: 'removed', infoHash: HASH }]])
  })

  it('deleteData=true：入口校验先于 fs（非法 hash 抛「infoHash 非法」防穿越）', async () => {
    const traversal = '..' + path.sep + 'evil'
    await expect(removeTorrent(traversal, true, () => {}, undefined)).rejects.toThrow('infoHash 非法')
  })
})

// addTorrent 同 infohash 并发单飞（2026-11-14 用户实测：搜索结果页对同一种子并发/连续两次
// 「添加下载」，第二次 client.add 令 webtorrent destroy 败者抛「Cannot add duplicate
// torrent」→ IPC 报「添加失败」；且第二次 add 会覆写共享 task.pendingTorrent 踩坏
// stillMine 归属守卫。修复 = addTorrent 按 infoHash 单飞复用同一 Promise。）
describe('addTorrent 同 hash 并发单飞', () => {
  const M1 = `magnet:?xt=urn:btih:${'1'.repeat(40)}&dn=FakeName`
  let root = ''

  // 推进一轮真实宏任务+微任务：等 ensureTorrentService 动态 import → state 建立 → client.add
  // 这条异步链走完（vi.useFakeTimers 刻意不 fake setImmediate，宏任务轮次是真实推进的）
  async function turn() {
    await new Promise(resolve => setImmediate(resolve))
    await Promise.resolve()
  }
  // 墙钟死线替代轮次计数：单轮亚毫秒级，5s 窗口可容纳数万轮，足以吸收冷启动/磁盘抖动；
  // 只有真死锁（Promise 永不落定）才会超时，错误信息带上现场快照便于诊断
  async function flushUntil(cond, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs
    while (!cond()) {
      if (Date.now() >= deadline) {
        throw new Error(`flushUntil 超时：异步链未在 ${timeoutMs}ms 内到达目标状态（adds=${fake.adds.length}，tasks=${JSON.stringify(listTorrents().map(t => ({ hash: t.infoHash.slice(0, 6), status: t.status, error: t.error })))}）`)
      }
      await turn()
    }
  }

  beforeEach(() => {
    // 定时器全部虚拟化：ensureTorrentService 的 15s 监听超时 / addTorrent 的 120s 元数据
    // 超时与 90s 无 peer 清理都不会在测试期真实触发，也不会在收尾时挂住进程。
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    fake.adds.length = 0
    fake.removes.length = 0
    fake.destroys = 0
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'zp-torrent-test-'))
  })

  afterEach(() => {
    stopTorrentService()
    vi.useRealTimers()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('并发两次 add：client.add 只调一次，两次拿到同一 resolve 值', async () => {
    const noop = () => {}
    const p1 = addTorrent({ magnetURI: M1 }, { root }, noop)
    await flushUntil(() => fake.adds.length >= 1) // 首调用已入引擎并注册单飞
    const p2 = addTorrent({ magnetURI: M1 }, { root }, noop) // 在途期的第二次调用
    await turn()
    await turn() // 第二次调用走到单飞命中（命中后无副作用，多转两轮宏任务保证到位）
    expect(fake.adds).toHaveLength(1)
    fake.adds[0].torrent.emit('metadata') // 桩不发网络，手动喂元数据让单飞 Promise 落定
    const [a, b] = await Promise.all([p1, p2])
    expect(fake.adds).toHaveLength(1) // 单飞收敛的硬证据：没有第二次 client.add
    expect(b).toBe(a) // 同一单飞 Promise 的同一结果对象
    expect(a.status).toBe('downloading')
    expect(a.infoHash).toBe('1'.repeat(40))
  })

  it('第一次失败（emit error）后单飞清理：同 hash 重试会再次 client.add', async () => {
    const noop = () => {}
    const p1 = addTorrent({ magnetURI: M1 }, { root }, noop)
    await flushUntil(() => fake.adds.length >= 1)
    fake.adds[0].torrent.emit('error', new Error('元数据炸了'))
    await expect(p1).rejects.toThrow('元数据炸了')
    const p2 = addTorrent({ magnetURI: M1 }, { root }, noop) // 单飞已清，允许重试
    await flushUntil(() => fake.adds.length >= 2)
    expect(fake.adds).toHaveLength(2)
    fake.adds[1].torrent.emit('metadata')
    const snap = await p2
    expect(snap.infoHash).toBe('1'.repeat(40))
    expect(snap.status).toBe('downloading')
  })
})
