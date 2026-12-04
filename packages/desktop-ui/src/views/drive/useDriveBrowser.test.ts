// useDriveBrowser 单测：目录栈推进/回退、面包屑、provider 错误降级。
// 不挂组件——浏览逻辑与视图解耦后只需假 provider。
import { describe, expect, it, vi } from 'vitest'
import { useDriveBrowser } from './useDriveBrowser'
import type { DriveAccount, DriveEntry, DriveProvider } from '@zplayer/shared/drive'

const account: DriveAccount = { id: 'quark-1', provider: 'quark', name: 'a', credential: 'c' }
const folder: DriveEntry = {
  provider: 'quark', accountId: 'quark-1', driveId: 'quark', fileId: 'f1', parentFileId: '0',
  name: '电影', type: 'folder', size: 0,
}

function fakeProvider(pages: Record<string, DriveEntry[]>): DriveProvider {
  return {
    id: 'quark',
    label: '夸克',
    list: vi.fn(async (_acc: DriveAccount, parent?: string) => ({ entries: pages[parent ?? '0'] ?? [], hasMore: false })),
    get: vi.fn(),
    search: vi.fn(async () => []),
    resolveStream: vi.fn(),
  } as unknown as DriveProvider
}

describe('useDriveBrowser', () => {
  it('load 列根目录；enter 进入子目录并更新面包屑；up 返回上一级', async () => {
    const provider = fakeProvider({
      '0': [folder],
      'f1': [{ ...folder, fileId: 'v1', name: '片子.mp4', type: 'file' }],
    })
    const browser = useDriveBrowser({ provider, account: () => account })

    await browser.load()
    expect(browser.entries.value.map(e => e.name)).toEqual(['电影'])
    expect(browser.pathLabel.value).toBe('根目录')

    await browser.enter(folder)
    expect(browser.pathLabel.value).toBe('根目录 / 电影')
    expect(provider.list).toHaveBeenLastCalledWith(account, 'f1', { page: 1, pageSize: 100 })

    await browser.up()
    expect(browser.pathLabel.value).toBe('根目录')
    expect(browser.entries.value.map(e => e.name)).toEqual(['电影'])
  })

  it('provider 抛错时写入 error，loading 复位', async () => {
    const provider = fakeProvider({})
    ;(provider.list as any).mockRejectedValueOnce(new Error('Cookie 已失效'))
    const browser = useDriveBrowser({ provider, account: () => account })
    await browser.load()
    expect(browser.error.value).toBe('Cookie 已失效')
    expect(browser.loading.value).toBe(false)
  })

  it('hasMore 为 true 时暴露 truncated', async () => {
    const provider = fakeProvider({ '0': [folder] })
    ;(provider.list as any).mockResolvedValueOnce({ entries: [folder], hasMore: true })
    const browser = useDriveBrowser({ provider, account: () => account })
    await browser.load()
    expect(browser.truncated.value).toBe(true)
  })

  it('未选账号时给出可读错误，不发请求', async () => {
    const provider = fakeProvider({})
    const browser = useDriveBrowser({ provider, account: () => null })
    await browser.load()
    expect(browser.error.value).toBe('请先添加网盘账号')
    expect(provider.list).not.toHaveBeenCalled()
  })

  it('并发切换目录时丢弃先返回的旧结果（只认最后一次）', async () => {
    const slowRoot = [{ ...folder, fileId: 'old', name: '旧目录内容' }]
    const fastChild = [{ ...folder, fileId: 'new', name: '新目录内容', type: 'file' }]
    let releaseRoot: (v: { entries: DriveEntry[], hasMore: boolean }) => void = () => {}
    const provider = {
      ...fakeProvider({}),
      list: vi.fn(((_acc: DriveAccount, parent?: string) => {
        if (parent === '0') {
          return new Promise(resolve => { releaseRoot = resolve })
        }
        return Promise.resolve({ entries: fastChild, hasMore: false })
      }) as unknown as DriveProvider['list']),
    } as DriveProvider
    const browser = useDriveBrowser({ provider, account: () => account })

    const first = browser.load() // 根目录请求挂起
    await browser.enter(folder) // 子目录请求先返回
    expect(browser.entries.value.map(e => e.name)).toEqual(['新目录内容'])

    releaseRoot({ entries: slowRoot, hasMore: false }) // 旧请求最后才回来
    await first
    expect(browser.entries.value.map(e => e.name)).toEqual(['新目录内容'])
    expect(browser.loading.value).toBe(false)
  })
})