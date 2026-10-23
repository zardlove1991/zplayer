import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { EpgProgram } from '../../types'

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  getStorageSync: vi.fn(),
  setStorageSync: vi.fn(),
  removeStorageSync: vi.fn(),
  parseEpg: vi.fn(),
  parseEpgChannelNames: vi.fn(),
}))

vi.mock('../../../core', () => ({
  http: mocks.http,
  getStorageSync: mocks.getStorageSync,
  setStorageSync: mocks.setStorageSync,
  removeStorageSync: mocks.removeStorageSync,
}))

// epg store 已改用修复版解析器(2026-09 审计 2.1);normalizeChannelName 用真实实现
// (mock 它等于在测试里重写一遍归一化规则,测不出漂移)
vi.mock('../../xmltvParser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../xmltvParser')>()
  return {
    ...actual,
    parseEpg: mocks.parseEpg,
    parseEpgChannelNames: mocks.parseEpgChannelNames,
  }
})

import { useEpgStore } from '../epg'

function program(title: string): EpgProgram {
  return { channelId: 'c1', start: 1, end: 2, title }
}

// 51zmt 形态:EPG 频道 id 是数字,与 m3u tvg-id("CCTV-1")对不上,靠别名索引解析
function numericIdProgram(title: string, overrides: Partial<EpgProgram> = {}): EpgProgram {
  const now = Date.now()
  return { channelId: '1', start: now - 1000, end: now + 60_000, title, ...overrides }
}

describe('useEpgStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mocks.http.mockReset()
    mocks.getStorageSync.mockReset().mockReturnValue(null)
    mocks.setStorageSync.mockReset().mockImplementation(() => {})
    mocks.removeStorageSync.mockReset().mockImplementation(() => {})
    mocks.parseEpg.mockReset()
    mocks.parseEpgChannelNames.mockReset().mockReturnValue({})
  })

  it('ignores a stale response after switching to another EPG URL', async () => {
    const store = useEpgStore()
    // http 回原始载荷（字符串），parseEpg 才是产出节目的那一步——批次 A1 后 store 会先
    // 把响应体解码成文本（.gz 解压），mock 必须返回真实契约形态（文本/字节），不能直接返回节目数组。
    const pending: Record<string, () => void> = {}
    mocks.http.mockImplementation(({ url }: { url: string }) => new Promise((resolve) => {
      pending[url] = () => resolve({ data: url, statusCode: 200 })
    }))
    mocks.parseEpg.mockImplementation((data: string) => [program(data.includes('a.xml') ? 'A' : 'B')])

    const first = store.ensureLoaded('https://epg.test/a.xml')
    const second = store.ensureLoaded('https://epg.test/b.xml')

    pending['https://epg.test/b.xml']!()
    await second
    pending['https://epg.test/a.xml']!()
    await first

    expect(store.currentEpgUrl).toBe('https://epg.test/b.xml')
    expect(store.programs.map(item => item.title)).toEqual(['B'])
  })

  it('clear cancels a pending EPG request and stops loading', async () => {
    const store = useEpgStore()
    let resolveRequest: (value: { data: string, statusCode: number }) => void = () => {}
    mocks.http.mockReturnValue(new Promise(resolve => (resolveRequest = resolve)))
    mocks.parseEpg.mockImplementation(() => [])

    const pending = store.ensureLoaded('https://epg.test/a.xml')
    expect(store.loading).toBe(true)

    store.clear()
    expect(store.loading).toBe(false)

    resolveRequest({ data: '<tv/>', statusCode: 200 })
    await pending

    expect(store.currentEpgUrl).toBe('')
    expect(store.programs).toHaveLength(0)
    expect(store.loading).toBe(false)
  })

  it('resolves a mismatched tvg-id through the display-name alias index (51zmt numeric-id EPG)', async () => {
    const store = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([
      numericIdProgram('早安中国'),
      numericIdProgram('明日节目', { start: Date.now() + 120_000, end: Date.now() + 180_000 }),
    ])
    mocks.parseEpgChannelNames.mockReturnValue({ cctv1: '1', ghost: '9' })

    await store.ensureLoaded('https://epg.test/51zmt.xml')

    // tvg-id "CCTV-1" 归一化后命中别名索引 → 真实 channelId "1"
    expect(store.resolveChannelKey('CCTV-1')).toBe('1')
    expect(store.programsOf('CCTV-1')).toHaveLength(2)
    expect(store.currentProgram('CCTV-1')?.title).toBe('早安中国')
    expect(store.nextProgram('CCTV-1')?.title).toBe('明日节目')
    // 直查命中不受影响(两边 id 一致的源零开销)
    expect(store.resolveChannelKey('1')).toBe('1')
    expect(store.programsOf('1')).toHaveLength(2)
    // 别名指向不存在的频道 → 原样返回,保持旧行为
    expect(store.resolveChannelKey('CCTV-99')).toBe('CCTV-99')
    expect(store.resolveChannelKey('GHOST')).toBe('GHOST')
  })

  it('fetches .xml.gz as binary and decodes gzip before parsing（批次 A1）', async () => {
    const gz = new Uint8Array(readFileSync(new URL('../../__tests__/fixtures/epg-sample.xml.gz', import.meta.url)))
    mocks.http.mockResolvedValue({ data: gz, statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('gz 节目')])
    const store = useEpgStore()

    await store.ensureLoaded('https://epg.test/e.xml.gz')

    // .gz 源必须要求二进制响应，否则压缩字节按文本解析 → 整单为空
    expect(mocks.http).toHaveBeenCalledWith(expect.objectContaining({ responseType: 'arraybuffer' }))
    // decodeEpgText（真实实现）已把 gz 解成 XML 文本再交给解析器
    const parsedInput = mocks.parseEpg.mock.calls[0]![0] as string
    expect(parsedInput).toContain('<programme')
    expect(store.programs.map(p => p.title)).toEqual(['gz 节目'])
  })

  it('无扩展名 gz 端点同样按二进制拉取并解压（魔数嗅探不依赖 URL 扩展名）', async () => {
    const gz = new Uint8Array(readFileSync(new URL('../../__tests__/fixtures/epg-sample.xml.gz', import.meta.url)))
    mocks.http.mockResolvedValue({ data: gz, statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('无扩展名 gz 节目')])
    const store = useEpgStore()

    await store.ensureLoaded('https://epg.test/api?full=1')

    // 旧实现按 .gz 扩展名门控二进制拉取——无扩展名 gz 走文本路径 → 压缩字节按文本解码 → 整单为空
    expect(mocks.http).toHaveBeenCalledWith(expect.objectContaining({ responseType: 'arraybuffer', timeout: 60_000 }))
    const parsedInput = mocks.parseEpg.mock.calls[0]![0] as string
    expect(parsedInput).toContain('<programme')
    expect(store.programs.map(p => p.title)).toEqual(['无扩展名 gz 节目'])
  })

  it('plain .xml 也统一走字节路径：UTF-8 字节照常解出文本（统一语义零回归）', async () => {
    mocks.http.mockResolvedValue({ data: new TextEncoder().encode('<tv/>'), statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('xml 节目')])
    const store = useEpgStore()

    await store.ensureLoaded('https://epg.test/e.xml')

    expect(mocks.http).toHaveBeenCalledWith(expect.objectContaining({ responseType: 'arraybuffer' }))
    const parsedInput = mocks.parseEpg.mock.calls[0]![0] as string
    expect(parsedInput).toBe('<tv/>')
    expect(store.programs.map(p => p.title)).toEqual(['xml 节目'])
  })

  /** 内存版 storage，模拟真实 localStorage：setStorageSync/getStorageSync 同一张表 */
  function useStorageMap() {
    const map = new Map<string, unknown>()
    mocks.setStorageSync.mockImplementation((k: string, v: unknown) => { map.set(k, v) })
    mocks.getStorageSync.mockImplementation((k: string) => map.get(k) ?? null)
    return map
  }

  const META_KEY = `iptv_epg_cache_${'https://epg.test/51zmt.xml'.replace(/[^a-zA-Z0-9]/g, '').slice(-32)}`

  it('restores the alias index from the sharded storage cache so lists keep working after reload', async () => {
    useStorageMap()
    const first = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('早安中国')])
    mocks.parseEpgChannelNames.mockReturnValue({ cctv1: '1' })
    await first.ensureLoaded('https://epg.test/51zmt.xml')

    // 分片写入：meta 带 channelIds，节目本体在每频道一 key 的分片里
    const meta = mocks.getStorageSync(META_KEY) as { channelIds?: string[], nameIndex?: Record<string, string> }
    expect(meta.nameIndex).toEqual({ cctv1: '1' })
    expect(meta.channelIds).toEqual(['1'])

    // 模拟重启：新 pinia + 缓存命中（6h TTL 内），索引与节目一并恢复
    setActivePinia(createPinia())
    const second = useEpgStore()
    await second.ensureLoaded('https://epg.test/51zmt.xml')
    expect(mocks.http).toHaveBeenCalledTimes(1) // 命中缓存，没有二次拉取
    expect(second.programsOf('CCTV-1')).toHaveLength(1)
    expect(second.currentProgram('CCTV-1')?.title).toBe('早安中国')
  })

  it('refetches when a cached shard is missing (broken cache degrades to fresh fetch)', async () => {
    const map = useStorageMap()
    map.set(META_KEY, {
      url: 'https://epg.test/51zmt.xml',
      fetchedAt: Date.now(),
      nameIndex: { cctv1: '1' },
      channelIds: ['1'],
    })
    // 分片丢失（被清理/写失败）→ 缓存整体失效
    const store = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('新拉取节目')])
    mocks.parseEpgChannelNames.mockReturnValue({ cctv1: '1' })

    await store.ensureLoaded('https://epg.test/51zmt.xml')

    expect(mocks.http).toHaveBeenCalled()
    expect(store.programs.map(p => p.title)).toEqual(['新拉取节目'])
  })

  it('removes stale shards after a re-sync shrinks the channel lineup', async () => {
    const map = useStorageMap()
    // 旧 lineup 有 1、2 两个频道的分片；meta 过期强制走重拉 → 写路径触发清理
    map.set(META_KEY, {
      url: 'https://epg.test/51zmt.xml',
      fetchedAt: Date.now() - 6 * 60 * 60 * 1000 - 1000,
      nameIndex: {},
      channelIds: ['1', '2'],
    })
    map.set(`${META_KEY}_1`, [numericIdProgram('旧1')])
    map.set(`${META_KEY}_2`, [numericIdProgram('旧2')])

    const store = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('新节目')])
    mocks.parseEpgChannelNames.mockReturnValue({})

    await store.ensureLoaded('https://epg.test/51zmt.xml')

    // 新 lineup 只剩频道 1 → 旧 2 号分片清理，1 号保留
    expect(mocks.removeStorageSync).toHaveBeenCalledWith(`${META_KEY}_2`)
    expect(mocks.removeStorageSync).not.toHaveBeenCalledWith(`${META_KEY}_1`)
  })

  it('treats a meta past the 6h TTL as a cache miss and refetches', async () => {
    const map = useStorageMap()
    map.set(META_KEY, {
      url: 'https://epg.test/51zmt.xml',
      fetchedAt: Date.now() - 6 * 60 * 60 * 1000 - 1000,
      nameIndex: { cctv1: '1' },
      channelIds: ['1'],
    })
    map.set(`${META_KEY}_1`, [numericIdProgram('过期缓存')])

    const store = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('新鲜节目')])
    mocks.parseEpgChannelNames.mockReturnValue({ cctv1: '1' })

    await store.ensureLoaded('https://epg.test/51zmt.xml')

    expect(mocks.http).toHaveBeenCalled()
    expect(store.programs.map(p => p.title)).toEqual(['新鲜节目'])
    expect(store.programsOf('CCTV-1')).toHaveLength(1)
  })

  it('ignores legacy single-key caches (no channelIds) so past truncation cannot resurface', async () => {
    // 旧格式：单 key 全量（无 channelIds），且可能带每频道截断 —— 直接视为失效重拉
    mocks.getStorageSync.mockImplementation((k: string) => {
      if (k === META_KEY) {
        return {
          url: 'https://epg.test/51zmt.xml',
          fetchedAt: Date.now(),
          nameIndex: { cctv1: '1' },
          programs: [numericIdProgram('旧缓存节目')],
        }
      }
      return null
    })
    const store = useEpgStore()
    mocks.http.mockResolvedValue({ data: '<tv/>', statusCode: 200 })
    mocks.parseEpg.mockReturnValue([numericIdProgram('新拉取节目')])
    mocks.parseEpgChannelNames.mockReturnValue({ cctv1: '1' })

    await store.ensureLoaded('https://epg.test/51zmt.xml')

    expect(mocks.http).toHaveBeenCalled()
    expect(store.programs.map(p => p.title)).toEqual(['新拉取节目'])
    expect(store.programsOf('CCTV-1')).toHaveLength(1)
  })
})
