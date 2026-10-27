// 频道收藏 + 最近观看 store 单测（批次 F）：URL 主键 / URL 轮换软匹配 / 最近去重截断。
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useLiveFavoriteStore, buildFavoriteIndex, matchesFavoriteIndex } from '../live-favorite'
import type { Channel } from '../../types'

function ch(overrides: Partial<Channel> = {}): Channel {
  return {
    id: 'src1_央视_CCTV-1_0',
    name: 'CCTV-1',
    group: '央视',
    routes: [{ url: 'https://cdn/live/cctv1.m3u8' }],
    iptvSourceId: 'src1',
    ...overrides,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('频道收藏', () => {
  it('toggle 收藏/取消；isFavorite 按 URL 命中', () => {
    const store = useLiveFavoriteStore()
    const c = ch()
    expect(store.toggleFavorite({ url: c.routes[0]!.url, name: c.name, group: c.group, iptvSourceId: c.iptvSourceId })).toBe(true)
    expect(store.isFavorite(c)).toBe(true)
    expect(store.favoriteCount).toBe(1)
    // 同源同名同组的另一条线路 URL：软匹配视为同一台（收藏跟台不跟线路）
    expect(store.isFavorite(ch({ routes: [{ url: 'https://cdn/live/cctv1-2.m3u8' }] }))).toBe(true)
    expect(store.toggleFavorite({ url: c.routes[0]!.url, name: c.name, group: c.group, iptvSourceId: c.iptvSourceId })).toBe(false)
    expect(store.isFavorite(c)).toBe(false)
  })

  it('URL 轮换（重 sync 换签名）后按 name+group+iptvSourceId 软匹配保住收藏', () => {
    const store = useLiveFavoriteStore()
    const old = ch({ routes: [{ url: 'https://cdn/live/cctv1.m3u8?sign=old' }] })
    store.toggleFavorite({ url: old.routes[0]!.url, name: old.name, group: old.group, iptvSourceId: old.iptvSourceId })
    // 重 sync：同名同组同源、URL 已换新签名
    const refreshed = ch({ routes: [{ url: 'https://cdn/live/cctv1.m3u8?sign=new123' }] })
    expect(store.isFavorite(refreshed)).toBe(true)
  })

  it('不同源的同名台不串收藏（软匹配含 iptvSourceId）', () => {
    const store = useLiveFavoriteStore()
    store.toggleFavorite({ url: 'https://a/cctv1.m3u8', name: 'CCTV-1', group: '央视', iptvSourceId: 'src1' })
    expect(store.isFavorite(ch({ iptvSourceId: 'src2' }))).toBe(false)
  })

  it('收藏上限 500（新收藏挤掉最旧的）', () => {
    const store = useLiveFavoriteStore()
    for (let i = 0; i < 505; i++) {
      store.toggleFavorite({ url: `https://cdn/ch${i}.m3u8`, name: `CH${i}`, group: 'g', iptvSourceId: 'src1' })
    }
    expect(store.favoriteCount).toBe(500)
    // 最旧的 ch0 被挤出
    expect(store.isFavorite(ch({ routes: [{ url: 'https://cdn/ch0.m3u8' }] }))).toBe(false)
    expect(store.isFavorite(ch({ routes: [{ url: 'https://cdn/ch504.m3u8' }] }))).toBe(true)
  })
})

describe('最近观看', () => {
  it('URL 去重置顶、上限 20', () => {
    const store = useLiveFavoriteStore()
    const ref = (i: number) => ({ url: `https://cdn/ch${i}.m3u8`, name: `CH${i}`, group: 'g', iptvSourceId: 'src1' })
    for (let i = 0; i < 25; i++) store.pushRecent(ref(i))
    expect(store.recents).toHaveLength(20)
    expect(store.recents[0]!.url).toBe('https://cdn/ch24.m3u8') // 最新在前
    // 重复看 ch24：去重置顶不增加长度
    store.pushRecent(ref(24))
    expect(store.recents).toHaveLength(20)
    expect(store.recents[0]!.url).toBe('https://cdn/ch24.m3u8')
    expect(store.recents[1]!.url).toBe('https://cdn/ch23.m3u8')
  })

  it('clearRecents 清空', () => {
    const store = useLiveFavoriteStore()
    store.pushRecent({ url: 'https://a/1', name: 'A', group: 'g', iptvSourceId: 's' })
    store.clearRecents()
    expect(store.recents).toEqual([])
  })
})

describe('收藏索引（审查 #7 快路径）', () => {
  it('matchesFavoriteIndex 与 store.isFavorite 同口径：URL 主键 + 软回退', () => {
    const store = useLiveFavoriteStore()
    const url = 'https://cdn/live/cctv1.m3u8?sign=old'
    store.toggleFavorite({ url, name: 'CCTV-1', group: '央视', iptvSourceId: 'src1' })

    const index = buildFavoriteIndex(store.favorites)
    // URL 命中
    expect(matchesFavoriteIndex(index, ch())).toBe(true)
    expect(store.isFavorite(ch())).toBe(true)
    // URL 轮换 → 软回退命中
    const rotated = ch({ routes: [{ url: 'https://cdn/live/cctv1.m3u8?sign=new' }] })
    expect(matchesFavoriteIndex(index, rotated)).toBe(true)
    expect(store.isFavorite(rotated)).toBe(true)
    // 不同源同名 → 不命中
    expect(matchesFavoriteIndex(index, ch({ iptvSourceId: 'src2' }))).toBe(false)
    expect(store.isFavorite(ch({ iptvSourceId: 'src2' }))).toBe(false)
  })
})
