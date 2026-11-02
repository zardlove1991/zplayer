import { describe, expect, it, vi } from 'vitest'
import { FALLBACK_PRIORITY, tryCrossSource } from '../cross-source'
import type { IMusicAdapter, MusicSong } from '../adapters/types'

const mkSong = (o: Partial<MusicSong> = {}): MusicSong => ({
  id: '1',
  title: '晴天',
  artist: '周杰伦',
  album: '',
  cover: '',
  duration: 269,
  source: 'qq',
  ...o,
})

function mkAdapter(
  source: string,
  o: { songs?: MusicSong[], url?: string, search?: IMusicAdapter['search'] } = {},
): IMusicAdapter {
  return {
    source,
    getDisplayName: () => source,
    search: o.search ?? vi.fn(async () => o.songs ?? []),
    getStreamUrl: vi.fn(async () => o.url ?? ''),
    getLyrics: vi.fn(async () => ({ rawLrc: '' })),
    getSongById: vi.fn(async () => mkSong({ source })),
  }
}

/** 按 FALLBACK_PRIORITY 名字取适配器（未注册的源返回 undefined） */
function registry(map: Record<string, IMusicAdapter>) {
  return (src: string) => map[src]
}

describe('tryCrossSource（跨源兜底，shared 收编版）', () => {
  it('FALLBACK_PRIORITY 顺序表锁定（防漂移）', () => {
    expect(FALLBACK_PRIORITY).toEqual(['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili'])
  })

  it('合集与无标题直接返回 null，不发起任何搜索', async () => {
    const ad = mkAdapter('kuwo')
    const getAdapter = vi.fn(() => ad)
    expect(await tryCrossSource(mkSong({ isCollection: true }), 'standard', { getAdapter })).toBeNull()
    expect(await tryCrossSource(mkSong({ title: '' }), 'standard', { getAdapter })).toBeNull()
    expect(ad.search).not.toHaveBeenCalled()
  })

  it('原源在优先级表内时被排除，不白打一次搜索', async () => {
    const song = mkSong({ source: 'kuwo' })
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: 'https://kuwo/url' })
    const getAdapter = vi.fn(registry({ kuwo }))
    const fallback = await tryCrossSource(song, 'standard', { getAdapter })
    expect(fallback).toBeNull()
    expect(kuwo.search).not.toHaveBeenCalled()
  })

  it('按优先级顺序选中：kuwo 命中即返回，不再问后面的源', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: 'https://kuwo/url' })
    const kugou = mkAdapter('kugou', { songs: [mkSong({ id: 'g1', source: 'kugou' })], url: 'https://kugou/url' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou }) })
    expect(fallback?.url).toBe('https://kuwo/url')
    expect(fallback?.song.id).toBe('k1')
    expect(kugou.getStreamUrl).not.toHaveBeenCalled()
  })

  it('低优先级源先返回也不会被抢先选中（desktop 竞速漂移回归）', async () => {
    // kugou（低优先）search 立即 resolve；kuwo（高优先）延迟 20ms——竞速版会选 kugou
    const kugou = mkAdapter('kugou', {
      songs: [mkSong({ id: 'g1', source: 'kugou' })],
      url: 'https://kugou/url',
      search: vi.fn(async () => [mkSong({ id: 'g1', source: 'kugou' })]),
    })
    const kuwo = mkAdapter('kuwo', {
      url: 'https://kuwo/url',
      search: vi.fn(() => new Promise<MusicSong[]>(r => setTimeout(() => r([mkSong({ id: 'k1', source: 'kuwo' })]), 20))),
    })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou }) })
    expect(fallback?.song.id).toBe('k1')
    expect(fallback?.url).toBe('https://kuwo/url')
  })

  it('高优先级源 search 失败 → 落到下一个有结果的源', async () => {
    const kuwo = mkAdapter('kuwo', { search: vi.fn(async () => { throw new Error('boom') }) })
    const kugou = mkAdapter('kugou', { songs: [mkSong({ id: 'g1', source: 'kugou' })], url: 'https://kugou/url' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou }) })
    expect(fallback?.song.id).toBe('g1')
  })

  it('高优先级源严格匹配不过（同名异曲/时长差过大）→ 落到下一个', async () => {
    // kugou 候选时长与原曲差 100s，严格匹配（±15s）不过；migu 命中
    const kugou = mkAdapter('kugou', { songs: [mkSong({ id: 'g1', source: 'kugou', duration: 369 })] })
    const migu = mkAdapter('migu', { songs: [mkSong({ id: 'm1', source: 'migu' })], url: 'https://migu/url' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kugou, migu }) })
    expect(fallback?.song.id).toBe('m1')
  })

  it('高优先级源 getStreamUrl 空/reject → 落到下一个', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: '' })
    const kugou = mkAdapter('kugou', { songs: [mkSong({ id: 'g1', source: 'kugou' })] })
    ;(kugou.getStreamUrl as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'))
    const migu = mkAdapter('migu', { songs: [mkSong({ id: 'm1', source: 'migu' })], url: 'https://migu/url' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou, migu }) })
    expect(fallback?.song.id).toBe('m1')
  })

  it('bilibili 走宽松匹配（标题包含歌名即可），传统源严格匹配不过时 B 站兜底命中', async () => {
    // 同一候选标题：kuwo 严格匹配不过（标题非精确相等），bilibili 宽松命中
    const coverTitle = '【独奏】晴天 Cover 周杰伦'
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo', title: coverTitle })] })
    const bilibili = mkAdapter('bilibili', { songs: [mkSong({ id: 'b1', source: 'bilibili', title: coverTitle })], url: 'https://bilibili/url' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, bilibili }) })
    expect(fallback?.song.id).toBe('b1')
    expect(bilibili.getStreamUrl).toHaveBeenCalledWith('b1', 'standard')
  })

  it('音质参数透传给 getStreamUrl', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: 'https://kuwo/url' })
    await tryCrossSource(mkSong(), 'super', { getAdapter: registry({ kuwo }) })
    expect(kuwo.getStreamUrl).toHaveBeenCalledWith('k1', 'super')
  })

  it('所有源都拿不到地址 → null', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: '' })
    const kugou = mkAdapter('kugou', { songs: [] })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou }) })
    expect(fallback).toBeNull()
  })

  it('所有源都未注册（getAdapter 全 undefined）→ null', async () => {
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: () => undefined })
    expect(fallback).toBeNull()
  })

  it('兜底源实现 getStreamInfo → 返回值带 gainInfo（音量均衡透传）', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: '' })
    ;(kuwo as any).getStreamInfo = vi.fn(async () => ({ url: 'https://kuwo/x.mp3', gain: -5.5, peak: 0.7 }))
    const kugou = mkAdapter('kugou', { songs: [mkSong({ id: 'g1', source: 'kugou' })], url: '' })
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo, kugou }) })
    expect(fallback).not.toBeNull()
    expect(fallback!.url).toBe('https://kuwo/x.mp3')
    expect(fallback!.gainInfo).toEqual({ gain: -5.5, peak: 0.7 })
  })

  it('兜底源无 getStreamInfo（或返回无 gain）→ gainInfo 缺省', async () => {
    const kuwo = mkAdapter('kuwo', { songs: [mkSong({ id: 'k1', source: 'kuwo' })], url: '' })
    ;(kuwo as any).getStreamInfo = vi.fn(async () => ({ url: 'https://kuwo/x.mp3' }))
    const fallback = await tryCrossSource(mkSong(), 'standard', { getAdapter: registry({ kuwo }) })
    expect(fallback).not.toBeNull()
    expect(fallback!.gainInfo).toBeUndefined()
  })
})

describe('barrel 导出面（@zplayer/shared/music）', () => {
  it('C9 收编符号经 barrel 可达，music 全模块图 import 期可加载（炸机类冒烟）', async () => {
    // 动态 import 触发完整模块图（stores/pluginEngine/adapters）加载——
    // 模块级副作用（import 期求值）若存在在此暴露，参照 C11 cacheRoot 炸机教训
    const barrel = await import('../index')
    expect(typeof barrel.tryCrossSource).toBe('function')
    expect(typeof barrel.isSameSong).toBe('function')
    expect(Array.isArray(barrel.FALLBACK_PRIORITY)).toBe(true)
    expect(barrel.FALLBACK_PRIORITY).toEqual(['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili'])
  })
})
