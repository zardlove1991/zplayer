import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useFavoriteStore } from '../stores/favorite'
import { useHistoryStore } from '../stores/history'

describe('海报 pic 回写 patch 方法', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('updateFavoritePic：存在且变化才写，不动 addedAt 与排序', () => {
    const store = useFavoriteStore()
    store.addFavorite({ id: 'v1', name: '片A', pic: 'old', siteId: 's1', addedAt: 100 })
    store.addFavorite({ id: 'v2', name: '片B', pic: 'old2', siteId: 's1', addedAt: 50 })
    store.updateFavoritePic('v1', 's1', 'new')
    // addFavorite 是 unshift：后加的 v2 占 [0]，v1 落 [1]——patch 不重排
    expect(store.favorites[1].pic).toBe('new')
    expect(store.favorites[1].addedAt).toBe(100)
    expect(store.favorites[0].pic).toBe('old2')
  })

  it('updateFavoritePic：空 pic 不写、不存在条目静默跳过', () => {
    const store = useFavoriteStore()
    store.updateFavoritePic('v9', 's1', 'x')
    expect(store.favorites.length).toBe(0)
    store.addFavorite({ id: 'v1', name: '片A', pic: 'old', siteId: 's1', addedAt: 1 })
    store.updateFavoritePic('v1', 's1', '')
    expect(store.favorites[0].pic).toBe('old')
  })

  it('updateHistoryPic：同片多线路行全 patch，pic 未变不写', () => {
    const store = useHistoryStore()
    store.upsert({ id: 'v1', name: '片A', pic: 'old', siteId: 's1', playFlag: '线路1', episodeIndex: 0, episodeName: '第1集', playUrls: [], progress: 60, duration: 100, updatedAt: 10 })
    store.upsert({ id: 'v1', name: '片A', pic: 'old', siteId: 's1', playFlag: '线路2', episodeIndex: 1, episodeName: '第2集', playUrls: [], progress: 10, duration: 100, updatedAt: 20 })
    store.updateHistoryPic('v1', 's1', 'new')
    expect(store.history.filter(h => h.id === 'v1' && h.siteId === 's1').every(h => h.pic === 'new')).toBe(true)
  })

  it('updateHistoryPic：不存在的条目静默跳过', () => {
    const store = useHistoryStore()
    store.updateHistoryPic('v9', 's1', 'x')
    expect(store.history.length).toBe(0)
  })
})