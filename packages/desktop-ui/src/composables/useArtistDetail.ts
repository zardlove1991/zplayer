import { computed, ref, shallowRef, watch } from 'vue'
import { getMusicAdapter, type MusicSong, type MusicMvItem } from '@zplayer/shared/music'

/** 单次从 adapter 拉取的批量上限（覆盖绝大多数歌手） */
const FETCH_BATCH = 500
/** 前端展示每页条数 */
const PAGE_SIZE = 10

export interface ArtistDetailParams {
  source: string
  id: string
  name?: string
  avatar?: string
}

export function useArtistDetail() {
  const source = shallowRef('')
  const artistId = shallowRef('')
  const artistName = shallowRef('')
  const artistAvatar = shallowRef('')
  /** adapter 返回的全量歌曲（上限 FETCH_BATCH） */
  const allSongs = ref<MusicSong[]>([])
  /** adapter 声明的总数（用于「还有更多」提示） */
  const adapterTotal = shallowRef<number | undefined>(undefined)
  /** adapter 表示还有更多歌曲未加载 */
  const hasMore = shallowRef(false)
  const page = shallowRef(1)
  const loading = shallowRef(false)
  const keyword = shallowRef('')
  const viewMode = shallowRef<'list' | 'albums' | 'mvs'>('list')
  /** 歌手 MV（懒加载 + 分页：首次切到 MV 视图拉首屏，滚动到哨兵续拉） */
  const mvs = ref<MusicMvItem[]>([])
  const mvsLoaded = shallowRef(false)
  const mvsLoading = shallowRef(false)
  const mvsHasMore = shallowRef(false)
  const mvsLoadingMore = shallowRef(false)
  const MV_PAGE_SIZE = 30

  const sourceName = computed(() => getMusicAdapter(source.value)?.getDisplayName() || source.value)

  // ── 滚动自动加载（v2 redesign）：前端渐进展示，滚动到哨兵 +30 续展 ──
  const DISPLAY_BATCH = 30
  const displayCount = shallowRef(DISPLAY_BATCH)
  /** 渐进展示切片（过滤后前 displayCount 首） */
  const displaySongs = computed(() => filteredSongs.value.slice(0, displayCount.value))
  /** 还有更多可展示（未过滤队列尾部还有） */
  const displayHasMore = computed(() => displayCount.value < filteredSongs.value.length)
  function loadMoreDisplay() {
    if (!displayHasMore.value) return
    displayCount.value = Math.min(displayCount.value + DISPLAY_BATCH, filteredSongs.value.length)
  }

  /** hero 动态网格墙素材：过滤后前 30 张真封面（GridMotion 多行循环，太少会明显重复） */
  const mosaicCovers = computed(() =>
    filteredSongs.value.slice(0, 30).map(s => s.cover).filter(Boolean),
  )

  /** 关键词过滤后的全量歌曲 */
  const filteredSongs = computed(() => {
    const kw = keyword.value.trim().toLowerCase()
    if (!kw) return allSongs.value
    return allSongs.value.filter(song =>
      (song.title || '').toLowerCase().includes(kw)
      || (song.artist || '').toLowerCase().includes(kw)
      || (song.album || '').toLowerCase().includes(kw),
    )
  })

  /** 实际歌曲总数（allSongs 已全量加载时最准确） */
  const total = computed(() => {
    if (!hasMore.value) return filteredSongs.value.length
    const at = adapterTotal.value
    return at && at > allSongs.value.length ? at : allSongs.value.length
  })

  /** 分页页数——基于实际已加载的歌曲，保证不会出现空页 */
  const pageCount = computed(() => Math.max(1, Math.ceil(filteredSongs.value.length / PAGE_SIZE)))

  /** 当前页的歌曲切片 */
  const pageSongs = computed(() => {
    const start = (page.value - 1) * PAGE_SIZE
    return filteredSongs.value.slice(start, start + PAGE_SIZE)
  })

  const hasPrev = computed(() => page.value > 1)
  const hasNext = computed(() => page.value < pageCount.value)

  /** 专辑分组（基于全量过滤歌曲，不限于当前页） */
  const albumGroups = computed(() => {
    const map = new Map<string, MusicSong[]>()
    for (const song of filteredSongs.value) {
      const album = (song.album || '').trim() || '未知专辑'
      const list = map.get(album)
      if (list) list.push(song)
      else map.set(album, [song])
    }
    return Array.from(map.entries()).map(([name, groupSongs]) => ({
      name,
      songs: groupSongs,
      count: groupSongs.length,
    }))
  })

  const albumCards = computed(() => albumGroups.value.map(group => ({
    name: group.name,
    artist: group.songs[0]?.artist || artistName.value,
    cover: group.songs[0]?.cover || '',
    count: group.count,
    source: source.value,
  })))

  const tabs = computed(() => [
    { key: 'list', label: '歌曲', count: total.value },
    { key: 'albums', label: '按专辑', count: albumGroups.value.length },
    { key: 'mvs', label: 'MV', count: mvs.value.length || undefined },
  ])

  /** MV 首屏：首次切入才拉；源未实现 getArtistMvs 时置空并标记完成 */
  async function loadMvs() {
    if (mvsLoaded.value || mvsLoading.value) return
    const adapter = getMusicAdapter(source.value)
    if (!adapter?.getArtistMvs || !artistId.value) {
      mvsLoaded.value = true
      return
    }
    mvsLoading.value = true
    try {
      const res = await adapter.getArtistMvs(artistId.value, 0, MV_PAGE_SIZE)
      mvs.value = res.mvs
      mvsHasMore.value = res.hasMore
    }
    catch { mvs.value = [] }
    finally {
      mvsLoaded.value = true
      mvsLoading.value = false
    }
  }

  /** MV 续页：滚动哨兵触发；空页锁 hasMore 防空转 */
  async function loadMoreMvs() {
    if (!mvsLoaded.value || !mvsHasMore.value || mvsLoadingMore.value || mvsLoading.value) return
    const adapter = getMusicAdapter(source.value)
    if (!adapter?.getArtistMvs || !artistId.value) return
    mvsLoadingMore.value = true
    try {
      const res = await adapter.getArtistMvs(artistId.value, mvs.value.length, MV_PAGE_SIZE)
      if (!res.mvs.length) mvsHasMore.value = false
      else {
        mvs.value.push(...res.mvs)
        mvsHasMore.value = res.hasMore
      }
    }
    catch { /* 滚动加载失败静默，继续滚动可重试 */ }
    finally { mvsLoadingMore.value = false }
  }

  // 关键词变化时回到第 1 页 + 渐进展示重置
  watch(keyword, () => { page.value = 1; displayCount.value = DISPLAY_BATCH })

  async function load(params: ArtistDetailParams) {
    const { source: src, id } = params
    if (!src || !id) return
    source.value = src
    artistId.value = id
    artistName.value = params.name || ''
    artistAvatar.value = params.avatar || ''
    page.value = 1
    allSongs.value = []
    adapterTotal.value = undefined
    hasMore.value = false
    displayCount.value = DISPLAY_BATCH
    keyword.value = ''
    mvs.value = []
    mvsHasMore.value = false
    mvsLoaded.value = false
    viewMode.value = 'list'
    // MV tab 的数量来自 mvs.length：只在切到 MV 视图时才拉会让 tab 上一直为空、点进去才出现，
    // 这里与歌曲列表并发预取；切视图时 mvsLoaded 已置位，不会重复请求。
    void loadMvs()
    loading.value = true
    try {
      const adapter = getMusicAdapter(src)
      if (adapter?.getArtistSongs) {
        // Walk pages until the batch cap is reached or the adapter reports no more.
        const songs: MusicSong[] = []
        let offset = 0
        let more = false
        let total: number | undefined
        while (songs.length < FETCH_BATCH) {
          const data = await adapter.getArtistSongs(id, params.name || undefined, offset, FETCH_BATCH)
          const batch = data?.songs || []
          if (!batch.length) break
          songs.push(...batch)
          total = data?.total
          if (data?.nextOffset === undefined) { more = false; break }
          more = true
          if (data.nextOffset <= offset) break // cursor did not advance, avoid infinite loop
          offset = data.nextOffset
        }
        allSongs.value = songs
        hasMore.value = more
        adapterTotal.value = total
      }
      else if (adapter?.getArtistHotSongs) {
        allSongs.value = await adapter.getArtistHotSongs(id, FETCH_BATCH, params.name || undefined)
      }
    }
    catch {
      allSongs.value = []
    }
    finally {
      loading.value = false
    }
  }

  /** 前端分页——瞬间切换，无网络请求 */
  function goPage(p: number) {
    if (p < 1 || p > pageCount.value || loading.value) return
    page.value = p
  }

  return {
    source,
    artistId,
    artistName,
    artistAvatar,
    sourceName,
    allSongs,
    filteredSongs,
    displaySongs,
    displayHasMore,
    loadMoreDisplay,
    mosaicCovers,
    pageSongs,
    loading,
    page,
    pageCount,
    total,
    hasMore,
    hasPrev,
    hasNext,
    keyword,
    viewMode,
    albumGroups,
    albumCards,
    mvs,
    mvsLoaded,
    mvsLoading,
    mvsHasMore,
    mvsLoadingMore,
    loadMvs,
    loadMoreMvs,
    tabs,
    load,
    goPage,
  }
}
