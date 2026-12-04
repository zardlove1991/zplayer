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