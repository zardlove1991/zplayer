import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDavFolderCover } from './useDavFolderCover'

const dir = (name: string, href = `/${name}/`) => ({ href, name, isDir: true }) as any
const artist = (name: string, avatar = `https://img/${name}.jpg`, alias: string[] = []) => ({
  id: name, name, alias, avatar, songCount: 0, source: 'netease',
}) as any
const song = (album: string, cover: string) => ({ id: album, title: 'x', artist: 'a', album, cover, duration: 0, source: 'netease' }) as any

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
    const search = vi.fn(async () => [artist('周杰伦')])
    const cover = useDavFolderCover({ search })
    const d = dir('普通话')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('none'))
    expect(cover.covers.get(d.href)?.url).toBeUndefined()
  })

  it('整名搜不到时按拆分候选重搜（周华健_齐豫 → 周华健）', async () => {
    const search = vi.fn(async (kw: string) =>
      kw === '周华健_齐豫' ? [] : kw === '周华健' ? [artist('周华健')] : [artist('齐豫')])
    const cover = useDavFolderCover({ search })
    const d = dir('周华健_齐豫')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(search).toHaveBeenCalledWith('周华健_齐豫')
    expect(search).toHaveBeenCalledWith('周华健')
    expect(cover.covers.get(d.href)?.url).toBe('https://img/周华健.jpg')
  })

  it('英文简写按平台顺序取锚定命中：tank → Tank吕建忠，而不是同名外国歌手', async () => {
    const search = vi.fn(async () => [
      artist('Tank吕建忠', 'https://img/tank-cn.jpg', ['吕建忠']),
      artist('Tank', 'https://img/tank-foreign.jpg'),
    ])
    const cover = useDavFolderCover({ search })
    const d = dir('tank')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(cover.covers.get(d.href)?.url).toBe('https://img/tank-cn.jpg')
  })

  it('英文简写认别名：Jay → 周杰伦（alias Jay Chou），不取山寨号', async () => {
    const search = vi.fn(async () => [
      artist('周杰伦', 'https://img/jay.jpg', ['Jay Chou', '周董']),
      artist('Jay', 'https://img/fake.jpg', ['周杰伦', '林俊杰']),
    ])
    const cover = useDavFolderCover({ search })
    const d = dir('Jay')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(cover.covers.get(d.href)?.url).toBe('https://img/jay.jpg')
  })

  it('唯一近名兜底：徐小薇 → 徐薇；多个候选时不认', async () => {
    const near = useDavFolderCover({ search: vi.fn(async () => [artist('徐薇')]) })
    const d = dir('徐小薇')
    near.requestAll([d])
    await vi.waitFor(() => expect(near.covers.get(d.href)?.state).toBe('ready'))
    expect(near.covers.get(d.href)?.url).toBe('https://img/徐薇.jpg')

    const ambiguous = useDavFolderCover({ search: vi.fn(async () => [artist('徐薇'), artist('徐小凤')]) })
    const d2 = dir('徐小薇', '/徐小薇2/')
    ambiguous.requestAll([d2])
    await vi.waitFor(() => expect(ambiguous.covers.get(d2.href)?.state).toBe('none'))
  })

  it('专辑目录取专辑封面，不再搜歌手（02.范特西.2001-09-14）', async () => {
    const search = vi.fn(async () => [artist('周杰伦')])
    const searchSongs = vi.fn(async () => [
      song('八度空间', 'https://img/other.jpg'),
      song('范特西', 'https://img/fantasy.jpg'),
    ])
    const cover = useDavFolderCover({ search, searchSongs })
    const d = dir('02.范特西.2001-09-14')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(searchSongs).toHaveBeenCalledWith('范特西')
    expect(search).not.toHaveBeenCalled()
    expect(cover.covers.get(d.href)?.url).toBe('https://img/fantasy.jpg')
  })

  it('专辑目录搜不到封面时退回歌手头像（01.Jay.2000-11-07 → 周杰伦）', async () => {
    const search = vi.fn(async () => [artist('周杰伦', 'https://img/jay.jpg', ['Jay Chou'])])
    const searchSongs = vi.fn(async () => [song('范特西', 'https://img/fantasy.jpg')])
    const cover = useDavFolderCover({ search, searchSongs })
    const d = dir('01.Jay.2000-11-07')
    cover.requestAll([d])
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(search).toHaveBeenCalledWith('Jay')
    expect(cover.covers.get(d.href)?.url).toBe('https://img/jay.jpg')
  })

  it('目录内置 cover.jpg 最优先：不联网搜歌手/专辑', async () => {
    const search = vi.fn(async () => [artist('周杰伦')])
    const searchSongs = vi.fn(async () => [song('范特西', 'https://img/fantasy.jpg')])
    const cover = useDavFolderCover({
      search,
      searchSongs,
      coverUrl: href => `proxy:${href}`,
    })
    const d = dir('02.范特西.2001-09-14')
    cover.request(d.href, d.name, '/02.范特西.2001-09-14/cover.jpg')
    expect(cover.covers.get(d.href)).toEqual({ state: 'ready', url: 'proxy:/02.范特西.2001-09-14/cover.jpg', kind: 'local' })
    expect(search).not.toHaveBeenCalled()
    expect(searchSongs).not.toHaveBeenCalled()
  })

  it('内置封面经 requestAll 传入；reset 后重进仍按当前地址重建（不写缓存）', () => {
    let prefix = 'v1'
    const cover = useDavFolderCover({ coverUrl: href => `${prefix}:${href}` })
    const d = dir('周杰伦')
    cover.requestAll([d], e => `${e.href}cover.jpg`)
    expect(cover.covers.get(d.href)).toMatchObject({ state: 'ready', kind: 'local', url: 'v1:/周杰伦/cover.jpg' })

    cover.reset()
    prefix = 'v2'
    cover.requestAll([d], e => `${e.href}cover.jpg`)
    expect(cover.covers.get(d.href)?.url).toBe('v2:/周杰伦/cover.jpg')
  })

  it('内置封面晚于联网搜索：锁定后迟到的搜索结果不覆盖', async () => {
    let resolveSearch!: (v: any) => void
    const search = vi.fn(() => new Promise<any>((r) => { resolveSearch = r }))
    const cover = useDavFolderCover({ search })
    const d = dir('周杰伦')
    cover.request(d.href, d.name) // 卡片懒加载先发联网搜索
    await vi.waitFor(() => expect(search).toHaveBeenCalled())
    expect(cover.covers.get(d.href)?.state).toBe('pending')

    // 探测晚到：内置封面接管
    cover.request(d.href, d.name, '/周杰伦/cover.jpg')
    expect(cover.covers.get(d.href)).toMatchObject({ state: 'ready', kind: 'local' })

    resolveSearch([artist('周杰伦')])
    await new Promise(r => setTimeout(r, 0))
    expect(cover.covers.get(d.href)).toMatchObject({ kind: 'local', url: '/周杰伦/cover.jpg' })
  })

  it('内置封面坏图后解锁：可以回退联网搜索结果', async () => {
    const search = vi.fn(async () => [artist('周杰伦', 'https://img/jay.jpg')])
    const cover = useDavFolderCover({ search })
    const d = dir('周杰伦')
    cover.request(d.href, d.name, '/周杰伦/cover.jpg')
    expect(cover.covers.get(d.href)?.kind).toBe('local')

    cover.markFailed(d.href)
    expect(cover.covers.get(d.href)?.state).toBe('none')

    // 解锁后重进目录：不再用坏掉的 cover.jpg，回到联网搜索
    cover.reset()
    cover.request(d.href, d.name)
    await vi.waitFor(() => expect(cover.covers.get(d.href)?.state).toBe('ready'))
    expect(cover.covers.get(d.href)?.url).toBe('https://img/jay.jpg')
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
