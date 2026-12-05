import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDavFolderCover } from './useDavFolderCover'

const dir = (name: string, href = `/${name}/`) => ({ href, name, isDir: true }) as any
const artist = (name: string, avatar = `https://img/${name}.jpg`) => ({
  id: name, name, avatar, songCount: 0, source: 'netease',
}) as any

describe('useDavFolderCover', () => {
  beforeEach(() => { vi.useRealTimers() })

  it('按目录名搜同名歌手，头像经 imageUrl 处理防盗链', async () => {
    const search = vi.fn(async () => [artist('周杰伦.'), artist('周杰伦')])
    const cover = useDavFolderCover({ search, imageUrl: u => `proxied:${u}` })
    const d = dir('周杰伦')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))

    expect(search).toHaveBeenCalledWith('周杰伦')
    expect(cover.covers.get(d.href)?.url).toBe('proxied:https://img/周杰伦.jpg')
  })

  it('只有非同名结果时不挂封面（分类目录不误配歌手照片）', async () => {
    // 哪怕只搜到一个结果也不认：目录名「普通话」不该挂上「周杰伦」的照片
    const search = vi.fn(async () => [artist('周杰伦')])
    const cover = useDavFolderCover({ search })
    const d = dir('普通话')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('none'))
    expect(cover.covers.get(d.href)?.url).toBeUndefined()
  })

  it('搜索失败降级文件夹图标，且失败结果缓存不重复搜', async () => {
    const search = vi.fn(async () => { throw new Error('offline') })
    const cover = useDavFolderCover({ search })
    const d = dir('周杰伦')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('none'))

    cover.reset()
    cover.requestAll([d])
    expect(cover.covers.get(d.href)?.state).toBe('none')
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('reset 丢弃迟到结果；切回来命中缓存不重复搜', async () => {
    let resolve!: (value: any) => void
    const search = vi.fn(() => new Promise<any>((r) => { resolve = r }))
    const cover = useDavFolderCover({ search })
    const d = dir('周杰伦')
    cover.requestAll([d])
    await vi.waitFor(() => expect(search).toHaveBeenCalled())

    cover.reset()
    resolve([artist('周杰伦')])
    await new Promise(r => setTimeout(r, 0))
    expect(cover.covers.has(d.href)).toBe(false)

    search.mockImplementation(async () => [artist('周杰伦')])
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(search).toHaveBeenCalledTimes(2)
  })
})
