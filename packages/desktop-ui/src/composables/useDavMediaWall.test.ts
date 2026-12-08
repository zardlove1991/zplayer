// @vitest-environment happy-dom
// 卡片取图状态机：sidecar → TMDB → 抽帧 → 图标，异步结果需按代际丢弃。
import { describe, expect, it, vi } from 'vitest'
import { useDavMediaWall } from './useDavMediaWall'

const video = { href: '/A.mp4', name: 'A.2014.1080p.mp4', isDir: false } as any
const sidecar = { href: '/A.jpg', name: 'A.jpg', isDir: false } as any
const flush = () => new Promise(r => setTimeout(r, 0))

describe('useDavMediaWall', () => {
  it('sidecar 立即生效，不查 TMDB', async () => {
    const tmdb = vi.fn()
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => 'k', tmdb })
    wall.request(video, [sidecar])
    expect(wall.infos.get('/A.mp4')).toMatchObject({ state: 'ready', imageUrl: 'proxy:/A.jpg', imageKind: 'sidecar' })
    expect(tmdb).not.toHaveBeenCalled()
  })

  it('无 sidecar 时补 TMDB 海报（w342）', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg', year: '2014', voteAverage: 8.7 }),
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageUrl: 'https://image.tmdb.org/t/p/w342/x.jpg', year: '2014', vote: 8.7 })
  })

  it('目录封面：TMDB 无结果直接图标，不抽帧', async () => {
    const folder = { href: '/剑来/', name: '剑来', isDir: true } as any
    const extractFrame = vi.fn(async () => 'data:image/jpeg;base64,xx')
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => null,
      extractFrame,
    })
    wall.requestFolder(folder, [])
    await flush()
    expect(wall.infos.get(folder.href)?.state).toBe('icon')
    expect(extractFrame).not.toHaveBeenCalled()
  })

  it('目录内置 cover.jpg 最优先：不查 TMDB、不抽帧，且按 sidecar 展示', async () => {
    const folder = { href: '/剑来/', name: '剑来', isDir: true } as any
    const inside = { href: '/剑来/cover.jpg', name: 'cover.jpg', isDir: false } as any
    const tmdb = vi.fn()
    const extractFrame = vi.fn()
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => 'k', tmdb, extractFrame })
    wall.requestFolder(folder, [], inside)
    expect(wall.infos.get(folder.href)).toMatchObject({
      state: 'ready',
      imageKind: 'sidecar',
      imageUrl: 'proxy:/剑来/cover.jpg',
      sourceHref: '/剑来/cover.jpg',
    })
    expect(tmdb).not.toHaveBeenCalled()
    expect(extractFrame).not.toHaveBeenCalled()
  })

  it('目录内置封面优先于同级 sidecar', () => {
    const folder = { href: '/剑来/', name: '剑来', isDir: true } as any
    const sibling = { href: '/剑来.jpg', name: '剑来.jpg', isDir: false } as any
    const inside = { href: '/剑来/cover.jpg', name: 'cover.jpg', isDir: false } as any
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => '', extractFrame: async () => null })
    wall.requestFolders([folder], [folder, sibling], () => inside)
    expect(wall.infos.get(folder.href)?.imageUrl).toBe('proxy:/剑来/cover.jpg')
  })

  it('内置封面晚于 TMDB：锁定后迟到的线上结果不覆盖，改走内置', async () => {
    const folder = { href: '/剑来/', name: '剑来', isDir: true } as any
    const inside = { href: '/剑来/cover.jpg', name: 'cover.jpg', isDir: false } as any
    let resolveTmdb!: (v: any) => void
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: () => new Promise(r => { resolveTmdb = r }),
    })
    wall.requestFolder(folder, [])
    expect(wall.infos.get(folder.href)?.state).toBe('pending')

    // 探测晚到：内置封面接管
    wall.requestFolder(folder, [], inside)
    expect(wall.infos.get(folder.href)?.imageUrl).toBe('proxy:/剑来/cover.jpg')

    // TMDB 结果迟到：不能把内置封面顶掉
    resolveTmdb({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' })
    await flush()
    expect(wall.infos.get(folder.href)).toMatchObject({ imageKind: 'sidecar', imageUrl: 'proxy:/剑来/cover.jpg' })
  })

  it('目录封面命中 TMDB：海报可用', async () => {
    const folder = { href: '/剑来/', name: '剑来', isDir: true } as any
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/anime.jpg' }),
    })
    wall.requestFolders([folder], [])
    await flush()
    expect(wall.infos.get(folder.href)).toMatchObject({
      state: 'ready',
      imageKind: 'poster',
      imageUrl: 'https://image.tmdb.org/t/p/w342/anime.jpg',
    })
  })

  it('TMDB 无结果 → 抽帧', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => null,
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ state: 'ready', imageKind: 'frame' })
  })

  it('全部失败 → 图标态', async () => {
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => '', extractFrame: async () => null })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')?.state).toBe('icon')
  })

  it('海报加载失败 → 降级到抽帧', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' }),
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    wall.markImageFailed('/A.mp4')
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageKind: 'frame' })
  })

  it('海报地址经 resolvePoster 代取（image.tmdb.org 直连被墙）', async () => {
    const resolvePoster = vi.fn(async (url: string) => `data:image/jpeg;base64,${url}`)
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg', year: '2014', voteAverage: 8.7 }),
      resolvePoster,
    })
    wall.request(video, [])
    await flush()
    expect(resolvePoster).toHaveBeenCalledWith('https://image.tmdb.org/t/p/w342/x.jpg')
    expect(wall.infos.get('/A.mp4')).toMatchObject({
      state: 'ready',
      imageKind: 'poster',
      imageUrl: 'data:image/jpeg;base64,https://image.tmdb.org/t/p/w342/x.jpg',
      year: '2014',
      vote: 8.7,
    })
    expect(wall.degraded.value).toBeNull()
  })

  it('代取失败 → 降级抽帧并记 poster-failed（不再静默）', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' }),
      resolvePoster: async () => '',
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageKind: 'frame' })
    expect(wall.degraded.value).toMatchObject({ reason: 'poster-failed', count: 1 })
  })

  it('未配 Key → 记 no-key；TMDB 请求抛错 → 记 request-failed', async () => {
    const noKey = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => '',
      extractFrame: async () => null,
    })
    noKey.request(video, [])
    await flush()
    expect(noKey.degraded.value).toMatchObject({ reason: 'no-key', count: 1 })

    const failed = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => { throw new Error('network down') },
      extractFrame: async () => null,
    })
    failed.request(video, [])
    await flush()
    expect(failed.degraded.value).toMatchObject({ reason: 'request-failed', count: 1 })
  })

  it('TMDB 命中但本身没海报 → 不算降级（内容缺图不该弹提示）', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ year: '2014' }),
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageKind: 'frame' })
    expect(wall.degraded.value).toBeNull()
  })

  it('reset 清空降级提示（不把上个目录的失败带过来）', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => '',
      extractFrame: async () => null,
    })
    wall.request(video, [])
    await flush()
    expect(wall.degraded.value).not.toBeNull()
    wall.reset()
    expect(wall.degraded.value).toBeNull()
  })

  it('reset 后迟到的 TMDB 结果不回填', async () => {
    let resolveTmdb!: (v: any) => void
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: () => new Promise(r => { resolveTmdb = r }),
    })
    wall.request(video, [])
    wall.reset()
    resolveTmdb({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' })
    await flush()
    expect(wall.infos.size).toBe(0)
  })
})

// 跨目录 LRU 缓存（设计稿 §3.6）：抽帧要下载并解码视频片段，是整条管线最贵的一步；
// 切目录再回来必须复用结论，不能整目录重抽。
describe('useDavMediaWall 跨目录缓存', () => {
  const movie = { href: '/movie.mp4', name: 'movie.mp4', isDir: false } as any
  const cover = { href: '/movie.jpg', name: 'movie.jpg', isDir: false } as any

  it('命中缓存后不再抽帧：切目录回来直接复用结论', async () => {
    const extractFrame = vi.fn(async () => 'data:image/jpeg;base64,frame')
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => '',
      extractFrame,
    })
    wall.request(movie, [movie])
    await flush()
    expect(wall.infos.get('/movie.mp4')?.state).toBe('ready')
    expect(extractFrame).toHaveBeenCalledTimes(1)

    // 换目录：当前视图清空，缓存保留
    wall.reset()
    expect(wall.infos.size).toBe(0)

    // 回到该目录：命中缓存，不再抽帧
    wall.request(movie, [movie])
    expect(wall.infos.get('/movie.mp4')?.state).toBe('ready')
    expect(extractFrame).toHaveBeenCalledTimes(1)
  })

  it('sidecar 命中缓存时按当前账号重建代理 URL（代理地址含会话 token，不能复用旧地址）', () => {
    let base = 'http://127.0.0.1:1111'
    const wall = useDavMediaWall({
      proxyUrl: p => `${base}/dav?path=${p}`,
      getApiKey: () => '',
    })
    wall.request(movie, [movie, cover])
    expect(wall.infos.get('/movie.mp4')?.imageKind).toBe('sidecar')
    expect(wall.infos.get('/movie.mp4')?.imageUrl).toContain('1111')

    wall.reset()
    base = 'http://127.0.0.1:2222'
    wall.request(movie, [movie, cover])
    expect(wall.infos.get('/movie.mp4')?.imageUrl).toContain('2222')
  })

  it('缓存键带账号前缀：换账号不串图，各自的结论各自命中', async () => {
    let acc = 'acc1'
    const extractFrame = vi.fn(async () => 'data:image/jpeg;base64,frame')
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => '',
      extractFrame,
      cacheKeyOf: href => `${acc}:${href}`,
    })
    wall.request(movie, [movie])
    await flush()
    expect(extractFrame).toHaveBeenCalledTimes(1)

    wall.reset()
    acc = 'acc2'
    wall.request(movie, [movie])
    await flush()
    expect(extractFrame).toHaveBeenCalledTimes(2)

    wall.reset()
    acc = 'acc1'
    wall.request(movie, [movie])
    await flush()
    expect(extractFrame).toHaveBeenCalledTimes(2)
  })

  it('sidecar 失败后的 pending 态不入缓存：重置后重进目录必须重新取图', async () => {
    const tmdb = vi.fn(async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' }))
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => 'k', tmdb })
    // sidecar 先命中，再模拟图片加载失败 → 降级 TMDB（此刻 info 是 pending）
    wall.request(movie, [movie, cover])
    expect(wall.infos.get('/movie.mp4')?.imageKind).toBe('sidecar')
    wall.markImageFailed('/movie.mp4')
    wall.reset() // TMDB 结果迟到，被代际丢弃
    await flush()

    // 重进目录：不能命中缓存里的 pending 骨架；sidecar 应重新生效
    wall.request(movie, [movie, cover])
    expect(wall.infos.get('/movie.mp4')).toMatchObject({ state: 'ready', imageKind: 'sidecar' })
  })

  it('「取不到图」的结论 5 分钟后失效，允许重试', async () => {
    vi.useFakeTimers()
    try {
      const extractFrame = vi.fn(async () => null)
      const wall = useDavMediaWall({
        proxyUrl: p => `proxy:${p}`,
        getApiKey: () => '',
        extractFrame,
      })
      wall.request(movie, [movie])
      await vi.advanceTimersByTimeAsync(0)
      expect(wall.infos.get('/movie.mp4')?.state).toBe('icon')

      wall.reset()
      vi.setSystemTime(Date.now() + 6 * 60_000)
      wall.request(movie, [movie])
      await vi.advanceTimersByTimeAsync(0)
      expect(extractFrame).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })
})