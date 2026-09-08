// WBI key 缓存行为回归(2026-09 审计 5.3):
//  - 冷启动并发调用只发一次 /nav(in-flight 去重)
//  - 签名被风控拒绝(-403/-412)时清缓存重取 key 并重签一次
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakeHttp = vi.fn()

vi.mock('../http', () => ({ http: fakeHttp }))

const { getWbiKeys, signedGet, invalidateWbiKeys } = await import('../wbi-sign')

function navResponse() {
  return {
    data: {
      data: {
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/abc123.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/def456.png',
        },
      },
    },
    statusCode: 200,
  }
}

beforeEach(() => {
  fakeHttp.mockReset()
  invalidateWbiKeys()
})

describe('getWbiKeys in-flight 去重', () => {
  it('冷启动并发 5 次调用只发一次 /nav', async () => {
    fakeHttp.mockImplementation(async (opts: any) => {
      if (String(opts?.url).includes('/nav')) return navResponse()
      return { data: {}, statusCode: 200 }
    })
    const [a, b, c, d, e] = await Promise.all([
      getWbiKeys(), getWbiKeys(), getWbiKeys(), getWbiKeys(), getWbiKeys(),
    ])
    const navCalls = fakeHttp.mock.calls.filter(c => String(c[0]?.url).includes('/nav'))
    expect(navCalls).toHaveLength(1)
    expect(a.imgKey).toBe('abc123')
    expect(e.subKey).toBe('def456')
  })
})

describe('signedGet 风控重签', () => {
  it('响应 code -412 → 清缓存重取 key 重签一次', async () => {
    let navCount = 0
    let searchCalls = 0
    fakeHttp.mockImplementation(async (opts: any) => {
      const url = String(opts?.url)
      if (url.includes('/nav')) {
        navCount++
        return navResponse()
      }
      searchCalls++
      // 第一次签名用旧 key 被风控拒,第二次(key 未变但模拟风控放行)成功
      if (searchCalls === 1) return { data: { code: -412, message: '请求被拦截' }, statusCode: 200 }
      return { data: { code: 0, result: 'ok' }, statusCode: 200 }
    })

    const res = await signedGet('https://api.bilibili.com/x/web-interface/wbi/search/type', { keyword: 'test' })
    expect(res.data.code).toBe(0)
    expect(searchCalls).toBe(2)
    expect(navCount).toBe(2) // 初次 + 失效重取
  })

  it('正常响应不触发重签', async () => {
    fakeHttp.mockImplementation(async (opts: any) => {
      if (String(opts?.url).includes('/nav')) return navResponse()
      return { data: { code: 0, result: 'ok' }, statusCode: 200 }
    })
    await signedGet('https://api.bilibili.com/x/web-interface/wbi/search/type', { keyword: 't' })
    expect(fakeHttp).toHaveBeenCalledTimes(2) // 1 nav + 1 search
  })
})
