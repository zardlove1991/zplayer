// t3-alist 构造期初始化回归(2026-09 审计 P0):此前 init() 无任何调用方,
// initialized 恒 false —— 该源类型完全不可用。修复后 factory new 出来即可用。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakeHttp = vi.fn()

vi.mock('@zplayer/shared/core', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@zplayer/shared/core')>()
  return { ...mod, http: fakeHttp }
})

const { T3AlistAdapter } = await import('../t3-alist')

function mockAlistHttp() {
  fakeHttp.mockImplementation(async (opts: any) => {
    const url = String(opts?.url || '')
    if (url.endsWith('/api/public/settings')) {
      return { data: { data: { default_page_size: 30 } } }
    }
    if (url.endsWith('/api/fs/list')) {
      return {
        data: {
          data: {
            content: [{ name: '电影', type: 1, thumb: 'https://x/t.jpg', size: 0 }],
            total: 1,
          },
        },
      }
    }
    if (url.endsWith('/api/fs/get')) {
      return {
        data: {
          data: { id: 1, name: '电影', raw_url: 'https://x/file.mkv', type: 2, size: 0 },
        },
      }
    }
    return { data: {} }
  })
}

describe('t3-alist 构造期初始化', () => {
  beforeEach(() => {
    fakeHttp.mockReset()
  })

  it('构造后直接 getVideoList/getVideoDetail 可用(无需外部调 init)', async () => {
    mockAlistHttp()
    const ext = JSON.stringify({ server: 'https://alist.example.com', startPage: '/' })
    const ad = new T3AlistAdapter('https://alist.example.com', { ext })

    const list = await ad.getVideoList('default', 1)
    expect(list.list).toHaveLength(1)
    expect(list.list[0].name).toBe('电影')

    const detail = await ad.getVideoDetail('/电影/')
    expect(detail.playUrls[0][0]).toBe('https://x/file.mkv')
  })

  it('settings 响应到达前发起的列表请求会等待初始化完成(ensureReady 语义)', async () => {
    let releaseSettings!: () => void
    const gate = new Promise<void>((r) => { releaseSettings = r })
    fakeHttp.mockImplementation(async (opts: any) => {
      if (String(opts?.url).endsWith('/api/public/settings')) {
        await gate
        return { data: { data: { default_page_size: 30 } } }
      }
      if (String(opts?.url).endsWith('/api/fs/list')) {
        return { data: { data: { content: [{ name: '剧集', type: 1, size: 0 }], total: 1 } } }
      }
      return { data: {} }
    })

    const ad = new T3AlistAdapter('x', { ext: JSON.stringify({ server: 'https://alist.example.com' }) })
    const pending = ad.getVideoList('default', 1)
    releaseSettings()
    const list = await pending
    expect(list.list).toHaveLength(1)
  })

  it('同 ext 的多个实例共享初始化(settings/login 只打一次,翻页新建实例不重复登录)', async () => {
    mockAlistHttp()
    const ext = JSON.stringify({ server: 'https://alist.example.com', username: 'u', password: 'p' })
    const ad1 = new T3AlistAdapter('x', { ext })
    await ad1.getVideoList('default', 1)

    fakeHttp.mockClear()
    const ad2 = new T3AlistAdapter('x', { ext })
    const list = await ad2.getVideoList('default', 2)
    expect(list.list).toHaveLength(1)
    // 第二个实例不再打 settings/login,只有业务请求
    const urls = fakeHttp.mock.calls.map(c => String(c[0]?.url))
    expect(urls.some(u => u.includes('/api/public/settings'))).toBe(false)
    expect(urls.some(u => u.includes('/api/auth/login'))).toBe(false)
    expect(urls.some(u => u.includes('/api/fs/list'))).toBe(true)
  })

  it('无 ext → 降级空列表(不抛)', async () => {
    const ad = new T3AlistAdapter('x')
    const list = await ad.getVideoList('default', 1)
    expect(list.list).toEqual([])
  })

  it('初始化失败(settings 拉取网络异常) → 降级空列表;详情抛可读错误', async () => {
    // 注意:模块级 initStateCache 跨用例共享,这里用独立 server 值避免命中前面用例的缓存
    fakeHttp.mockRejectedValue(new Error('network down'))
    const ad = new T3AlistAdapter('x', { ext: JSON.stringify({ server: 'https://alist-fail.example.com' }) })
    const list = await ad.getVideoList('default', 1)
    expect(list.list).toEqual([])
    await expect(ad.getVideoDetail('/x/')).rejects.toThrow(/未初始化/)
  })
})
