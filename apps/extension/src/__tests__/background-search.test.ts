// SW 消息路径编排测试：从真实 chrome.runtime.onMessage listener 入口打（不为测试改生产代码）。
// 锁五条语义：capabilities.search 门控 / 每源 20 条截断 / 单源失败静默空结果不拖垮全局 /
// 禁用源不参与 / 逐源 5s 死线只丢该源（timedOut 如实上报）。
//
// background 模块顶层只求值一次（动态 import 有模块缓存），listener 注册进首个 chrome stub——
// 所以 stub 全文件单例，用可变 state.sites 换每个用例的数据，不重建 chrome 对象。
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Site } from '@zplayer/shared/video'

// 只覆写 createAdapter，其余导出（normalizeTitle 等）透传真模块——
// 整包 mock 会把其他测试文件从同一 specifier 的导入也打掉（跨文件模块注册表共享）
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
let listener: ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined

function invokeSearch(keyword: string, onResponse?: (r: unknown) => void): unknown {
  if (!listener) throw new Error('listener 未注册')
  return listener({ type: 'search', keyword }, {}, (r) => onResponse?.(r))
}

const site = (id: string, over: Partial<Site> = {}): Site => ({
  id,
  name: id,
  url: `https://${id}.example.com/api`,
  type: 't1',
  enabled: true,
  ...over,
})

describe('background 聚合搜索编排', () => {
  beforeAll(async () => {
    ;(globalThis as any).chrome = {
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn
          },
        },
        // background 模块顶层还会注册 takeover Port 监听（本文件不测它，占位即可）
        onConnect: { addListener: () => {} },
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
    await import('../background/index')
    if (!listener) throw new Error('background 模块未注册 onMessage listener')
  })

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useRealTimers()
    state.sites = []
  })

  it('capability 门控 + 每源截断 20 条 + 单源失败静默空结果 + 禁用源不参与', async () => {
    state.sites = [
      site('has-search'), // 正常：返回 25 条 → 截 20
      site('no-search'), // capabilities.search=false → 0
      site('throws'), // search 抛错 → 空但全局存活
      site('disabled', { enabled: false }), // 禁用 → 不该被 createAdapter
    ]

    mockedCreateAdapter.mockImplementation(((s: Site) => {
      if (s.id === 'has-search') {
        return {
          capabilities: { search: true },
          search: async () => ({ list: Array.from({ length: 25 }, (_, i) => ({ id: `v${i}`, name: `片${i}` })) }),
        }
      }
      if (s.id === 'no-search') {
        return { capabilities: { search: false } }
      }
      if (s.id === 'throws') {
        return {
          capabilities: { search: true },
          search: async () => {
            throw new Error('上游 500')
          },
        }
      }
      throw new Error(`不该为 ${s.id} 建 adapter`)
    }) as any)

    let reply: any
    const keepOpen = invokeSearch('测试', (r) => {
      reply = r
    })
    expect(keepOpen).toBe(true) // 异步 sendResponse 保活通道

    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(true)
    expect(reply.timedOut).toBe(false)
    expect(reply.sourceCount).toBe(3) // 禁用源不计
    expect(reply.hits).toHaveLength(20) // 25 截 20；no-search/throws 贡献 0
    expect(reply.hits.every((h: any) => h.siteId === 'has-search')).toBe(true)
    expect(mockedCreateAdapter).toHaveBeenCalledTimes(3) // disabled 从未建 adapter
  })

  it('空关键词直接回空，不打任何源', async () => {
    state.sites = [site('a')]
    let reply: any
    invokeSearch('   ', (r) => {
      reply = r
    })
    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(true)
    expect(reply.hits).toHaveLength(0)
    expect(mockedCreateAdapter).not.toHaveBeenCalled()
  })

  it('逐源死线：慢源被击落只丢自己，快源结果保留；timedOut 如实上报', async () => {
    vi.useFakeTimers()
    state.sites = [site('fast'), site('slow'), site('also-slow')]

    mockedCreateAdapter.mockImplementation(((s: Site) => {
      if (s.id === 'fast') {
        return {
          capabilities: { search: true },
          search: async () => ({ list: [{ id: 'v1', name: '测试连续剧' }] }),
        }
      }
      // 慢源永不 resolve：被逐源死线击落
      return {
        capabilities: { search: true },
        search: () => new Promise(() => {}),
      }
    }) as any)

    let reply: any
    invokeSearch('测试', (r) => {
      reply = r
    })
    await vi.advanceTimersByTimeAsync(5000)
    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(true)
    expect(reply.timedOut).toBe(true)
    expect(reply.sourceCount).toBe(3)
    expect(reply.hits).toHaveLength(1) // 快源结果存活（旧「整体超时全弃」语义下这里是 0）
    expect(reply.hits[0].siteId).toBe('fast')
    vi.useRealTimers()
  })

  it('全部源都慢 → 击落后空结果 + timedOut（确定性语义）', async () => {
    vi.useFakeTimers()
    state.sites = [site('slow'), site('also-slow')]

    mockedCreateAdapter.mockImplementation((() => ({
      capabilities: { search: true },
      search: () => new Promise(() => {}),
    })) as any)

    let reply: any
    invokeSearch('x', (r) => {
      reply = r
    })
    await vi.advanceTimersByTimeAsync(5000)
    await vi.waitFor(() => expect(reply).toBeDefined())
    expect(reply.ok).toBe(true)
    expect(reply.timedOut).toBe(true)
    expect(reply.hits).toHaveLength(0)
    expect(reply.sourceCount).toBe(2)
    vi.useRealTimers()
  })

  it('未知消息类型不保活通道（return undefined）', () => {
    const keepOpen = listener!({ type: '别的' }, {}, vi.fn())
    expect(keepOpen).toBeUndefined()
  })
})
