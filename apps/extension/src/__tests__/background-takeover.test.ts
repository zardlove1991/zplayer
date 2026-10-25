// takeover Port 自动选优编排测试：降级链（首候选 detail 失败→次候选成功）、
// 0 分候选过滤、空结果如实报错、进度事件流。从真实 chrome.runtime.onConnect 入口打。
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Site } from '@zplayer/shared/video'

vi.mock('@zplayer/shared/video', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@zplayer/shared/video')>()
  return {
    ...actual,
    createAdapter: vi.fn(),
  }
})

import { createAdapter } from '@zplayer/shared/video'

const mockedCreateAdapter = vi.mocked(createAdapter)

const state = { sites: [] as Site[], desktopSites: [] as Site[] }
let onMessageListener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined
let onConnectHandler: ((port: any) => void) | undefined

function makePort() {
  const listeners: ((msg: unknown) => void)[] = []
  const sent: unknown[] = []
  return {
    name: 'takeover',
    onMessage: { addListener: (fn: (msg: unknown) => void) => listeners.push(fn) },
    postMessage: (m: unknown) => sent.push(m),
    disconnect: () => {},
    fire: (m: unknown) => listeners.forEach(l => l(m)),
    sent,
  }
}

const site = (id: string): Site => ({
  id,
  name: id,
  url: `https://${id}.example.com/api`,
  type: 't1',
  enabled: true,
})

describe('takeover Port 自动选优', () => {
  beforeAll(() => {
    ;(globalThis as any).chrome = {
      runtime: {
        onMessage: { addListener: (fn: typeof onMessageListener) => { onMessageListener = fn } },
        onConnect: { addListener: (fn: typeof onConnectHandler) => { onConnectHandler = fn } },
      },
      contextMenus: { removeAll: (cb?: () => void) => cb?.(), create: () => {}, onClicked: { addListener: () => {} } },
      action: { openPopup: async () => {} },
      tabs: { sendMessage: async () => {} },
      storage: {
        local: {
          // loadSites 现按数组 key 一次读两层（本地/桌面），桩要按数组语义逐 key 应答
          get: async (keys: string | string[]) => {
            const arr = Array.isArray(keys) ? keys : [keys]
            const out: Record<string, unknown> = {}
            for (const k of arr) {
              if (k === 'zplayer:sites') out[k] = state.sites
              else if (k === 'zplayer:desktop-sites') out[k] = state.desktopSites
            }
            return out
          },
        },
      },
    }
  })

  beforeEach(() => {
    vi.resetAllMocks()
    state.sites = []
    // 注意：onMessageListener/onConnectHandler 是 background 模块顶层一次性注册的
    // （动态 import 有模块缓存），不能在 beforeEach 里清——清了就再也拿不回来
    vi.useRealTimers()
  })

  async function loadBackground() {
    // takeover 测试独立于 background-search.test 的模块实例：动态 import 有缓存，
    // 但两个文件在 vitest 隔离环境下各自独立注册表（isolate 默认开），互不污染
    await import('../background/index')
    if (!onConnectHandler) throw new Error('onConnect 未注册')
  }

  function driveTakeover(req: { keyword: string, episode?: number }) {
    const port = makePort()
    onConnectHandler!(port)
    port.fire(req)
    return port
  }

  it('降级链：首候选 detail 失败 → 次候选成功开播，进度如实流式', async () => {
    state.sites = [site('bad'), site('good')]
    await loadBackground()

    mockedCreateAdapter.mockImplementation(((s: Site) => {
      if (s.id === 'bad') {
        return {
          capabilities: { search: true, detail: true },
          search: async () => ({ list: [{ id: 'b1', name: '测试剧场版' }] }),
          getVideoDetail: async () => {
            throw new Error('上游 500')
          },
        }
      }
      return {
        capabilities: { search: true, detail: true, playUrl: false },
        search: async () => ({ list: [{ id: 'g1', name: '测试剧场版' }] }),
        getVideoDetail: async () => ({
          playFlags: ['ffzy'],
          playUrls: [['第1集$https://cdn.example.com/s1/index.m3u8', '第2集$https://cdn.example.com/s2/index.m3u8?sign=x']],
        }),
      }
    }) as any)

    const port = driveTakeover({ keyword: '测试剧场版' })
    await vi.waitFor(() => {
      const done = port.sent.find(m => (m as any).type === 'done')
      expect(done).toBeDefined()
    })

    const progress = port.sent.filter(m => (m as any).type === 'progress') as any[]
    expect(progress.map(p => p.tried)).toEqual([1, 2]) // 两个候选都试了
    expect(progress[0].siteName).toBe('bad')

    const done = port.sent.find(m => (m as any).type === 'done') as any
    expect(done.ok).toBe(true)
    expect(done.url).toBe('https://cdn.example.com/s1/index.m3u8')
    expect(done.chosen.siteId).toBe('good')
    expect(done.episodes).toHaveLength(2)
    expect(done.candidates.length).toBe(2) // 换源面板拿到全量候选
  })

  it('episode 集号对齐：第 2 集命中 index 1（带 sign 直链）', async () => {
    state.sites = [site('good')]
    await loadBackground()
    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { search: true, detail: true },
      search: async () => ({ list: [{ id: 'g1', name: '测试连续剧' }] }),
      getVideoDetail: async () => ({
        playFlags: ['ffzy'],
        playUrls: [['第1集$https://cdn.example.com/s1/index.m3u8', '第2集$https://cdn.example.com/s2/index.m3u8?sign=x']],
      }),
    })) as any)

    const port = driveTakeover({ keyword: '测试连续剧', episode: 2 })
    await vi.waitFor(() => expect(port.sent.some(m => (m as any).type === 'done')).toBe(true))
    const done = port.sent.find(m => (m as any).type === 'done') as any
    expect(done.ok).toBe(true)
    expect(done.currentIndex).toBe(1)
    expect(done.url).toBe('https://cdn.example.com/s2/index.m3u8?sign=x')
  })

  it('0 分候选（标题不匹配）全部过滤 → done 失败且如实说明', async () => {
    state.sites = [site('a')]
    await loadBackground()
    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { search: true, detail: true },
      search: async () => ({ list: [{ id: 'x1', name: '完全不相干的另一部剧' }] }),
      getVideoDetail: async () => ({ playFlags: [], playUrls: [] }),
    })) as any)

    const port = driveTakeover({ keyword: '测试剧场版' })
    await vi.waitFor(() => expect(port.sent.some(m => (m as any).type === 'done')).toBe(true))
    const done = port.sent.find(m => (m as any).type === 'done') as any
    expect(done.ok).toBe(false)
    expect(done.error).toContain('没有标题匹配')
    expect(done.candidates).toHaveLength(0)
  })

  it('空关键词直接失败，不打任何源', async () => {
    await loadBackground()
    const port = driveTakeover({ keyword: '   ' })
    await vi.waitFor(() => expect(port.sent.some(m => (m as any).type === 'done')).toBe(true))
    const done = port.sent.find(m => (m as any).type === 'done') as any
    expect(done.ok).toBe(false)
    expect(mockedCreateAdapter).not.toHaveBeenCalled()
  })
})
