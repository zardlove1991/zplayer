// apps/desktop/electron/torrent-service.test.js
// 纯函数层测试（parseMagnetUri / buildStreamUrl）+ 云同步隔离守卫。
// vitest node 环境可直接 import（webtorrent 是 ensureTorrentService 内的动态 import，不触加载）。

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMagnetUri, buildStreamUrl, pickLruVictims, describeMetadataTimeout, collectDiscoveryState, diffSelection, DEFAULT_ANNOUNCE } from './torrent-service'

const FILE = fileURLToPath(import.meta.url)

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
