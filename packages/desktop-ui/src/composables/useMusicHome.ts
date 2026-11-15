import { computed, ref } from 'vue'
import {
  getMusicAdapter, getHotPlaylists, getHotSongs, getHotArtists, getTopLists, getMvList,
  resolveMusicSource, isSameSong,
  useMusicFavoriteStore, useMusicHistoryStore,
  type MusicSong, type MusicPlaylist, type MusicArtist, type MusicMvItem,
} from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

/** 音乐库首页个性化编排唯一实现（v2 redesign）。
 * 问候 / 继续收听 hero / 最近在听 rail / 为你推荐 / 排行榜 / 歌手 / MV 七段的数据与动作；
 * Music.vue 只留渲染与事件接线，六个区块组件经 props 消费、事件上抛。 */

export interface MusicHomeChart {
  playlist: MusicPlaylist
  tracks: MusicSong[]
}

export interface MusicRecentItem {
  song: MusicSong
  timeLabel: string
}

export interface MusicHeroState {
  variant: 'continue' | 'featured' | 'none'
  song?: MusicSong
  /** continue 变体的播放队列（= 最近收听列表） */
  list?: MusicSong[]
  playlist?: MusicPlaylist
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 相对时间标签：今天 HH:MM / 昨天 / 周X（7 天内）/ M月D日 / 跨年 Y年M月D日 */
export function formatListenedAt(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(now) - startOfDay(d)) / 86400000)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (dayDiff <= 0) return `今天 ${hhmm}`
  if (dayDiff === 1) return '昨天'
  if (dayDiff < 7) return WEEKDAYS[d.getDay()]
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/** 播放量角标：≥1亿 → x.x亿，≥1万 → x.x万；0/缺省返回 ''（卡片隐藏该角标） */
export function formatPlayCount(n?: number): string {
  if (!n || n <= 0) return ''
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿'
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万'
  return String(n)
}

export function useMusicHome() {
  const player = useMusicPlayer()
  const historyStore = useMusicHistoryStore()
  const favoriteStore = useMusicFavoriteStore()

  // ── 问候行 ──
  const greeting = computed(() => {
    const h = new Date().getHours()
    if (h < 5) return '夜深了'
    if (h < 12) return '早上好'
    if (h < 18) return '下午好'
    return '晚上好'
  })
  const todayLabel = computed(() => {
    const d = new Date()
    return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`
  })

  // ── 个性化数据（store 直出，云同步合并后 KeepAlive 恢复自动最新） ──
  const historySongs = computed<MusicSong[]>(() => historyStore.history.map(h => ({ ...h })))
  const recent = computed<MusicRecentItem[]>(() => historyStore.history.slice(0, 8).map(h => ({
    song: { ...h } as MusicSong,
    timeLabel: formatListenedAt(h.playedAt),
  })))
  const favoritesCount = computed(() => favoriteStore.favorites.length)

  // ── 浏览数据（各段独立 loading；失败/空 → 整块不渲染） ──
  const playlists = ref<MusicPlaylist[]>([])
  const playlistsLoading = ref(false)
  const charts = ref<MusicHomeChart[]>([])
  const chartsLoading = ref(false)
  const mvs = ref<MusicMvItem[]>([])
  const mvsLoading = ref(false)

  // 防竞态 generation：按段独立（loadAll 并发启动全部 loader，共用一个 gen 会互相击落写入）
  const plGen = { n: 0 }
  const chGen = { n: 0 }
  const mvGen = { n: 0 }
  const arGen = { n: 0 }

  async function loadPlaylists() {
    if (playlists.value.length) return
    const g = ++plGen.n
    playlistsLoading.value = true
    try {
      const list = await getHotPlaylists(resolveMusicSource('getHotPlaylists'), 12)
      if (g !== plGen.n) return
      playlists.value = list
    }
    catch { if (g === plGen.n) playlists.value = [] }
    finally { if (g === plGen.n) playlistsLoading.value = false }
  }

  async function loadCharts() {
    if (charts.value.length) return
    const g = ++chGen.n
    chartsLoading.value = true
    try {
      const source = resolveMusicSource('getTopLists')
      // 前 3 榜 × 每榜 5 歌并发（单榜失败过滤，不阻塞整组）
      const lists = (await getTopLists(source)).slice(0, 3)
      const withTracks = await Promise.all(lists.map(async pl => {
        try {
          const tracks = await getHotSongs(source, 5, pl.id ? Number(pl.id) : undefined)
          return { playlist: pl, tracks }
        }
        catch { return null }
      }))
      if (g !== chGen.n) return
      charts.value = withTracks.filter((c): c is MusicHomeChart => !!c && c.tracks.length > 0)
    }
    catch { if (g === chGen.n) charts.value = [] }
    finally { if (g === chGen.n) chartsLoading.value = false }
  }

  // ── 歌手：chips 分类别取 12（全部 = 源交织混拉 30 取 12，无翻页——固定 rail） ──
  const artistCategory = ref<'all' | 1001 | 1002 | 1003 | 1004>('all')
  const artistCategoryState = ref<Record<string, { artists: MusicArtist[], loaded: boolean, loading: boolean }>>({
    all: { artists: [], loaded: false, loading: false },
    1001: { artists: [], loaded: false, loading: false },
    1002: { artists: [], loaded: false, loading: false },
    1003: { artists: [], loaded: false, loading: false },
    1004: { artists: [], loaded: false, loading: false },
  })
  const currentArtistState = computed(() => artistCategoryState.value[artistCategory.value])

  async function loadArtists(cat: 'all' | 1001 | 1002 | 1003 | 1004 = artistCategory.value) {
    const state = artistCategoryState.value[cat]
    if (state.loaded || state.loading) return
    state.loading = true
    const g = ++arGen.n
    try {
      const result = await getHotArtists(resolveMusicSource('getHotArtists'), 30, cat === 'all' ? undefined : Number(cat), 0)
      if (g !== arGen.n) return
      state.artists = result.slice(0, 12)
      state.loaded = true
    }
    catch { if (g === arGen.n) state.artists = [] }
    finally { if (g === arGen.n) state.loading = false }
  }

  function selectArtistCategory(cat: 'all' | 1001 | 1002 | 1003 | 1004) {
    if (artistCategory.value === cat) return
    artistCategory.value = cat
    void loadArtists(cat)
  }

  async function loadMvs() {
    if (mvs.value.length) return
    const g = ++mvGen.n
    mvsLoading.value = true
    try {
      const page = await getMvList(resolveMusicSource('getMvList'), 0, 10)
      if (g !== mvGen.n) return
      mvs.value = page.mvs
    }
    catch { if (g === mvGen.n) mvs.value = [] }
    finally { if (g === mvGen.n) mvsLoading.value = false }
  }

  /** 首屏并发拉全部区块（Music.vue onMounted 一次调用；KeepAlive 激活不重拉） */
  function loadAll() {
    void loadPlaylists()
    void loadCharts()
    void loadArtists('all')
    void loadMvs()
  }

  // ── 继续收听 hero ──
  const hero = computed<MusicHeroState>(() => {
    const first = historySongs.value[0]
    if (first) return { variant: 'continue', song: first, list: historySongs.value }
    const pl = playlists.value[0]
    if (pl) return { variant: 'featured', playlist: pl }
    return { variant: 'none' }
  })

  /** hero CTA 语义（拍板红线）：当前曲 === hero 曲 → togglePlay（续播不清进度）；否则 playSong。
   *  featured 回退变体 → 拉整单后播首曲（CTA loading 防重入）。 */
  const heroCtaLoading = ref(false)
  async function activateHero() {
    const h = hero.value
    if (h.variant === 'continue' && h.song) {
      const cur = player.musicStore.currentSong
      if (cur && isSameSong(cur, h.song)) {
        player.togglePlay()
        return
      }
      player.playSong(h.song, h.list)
      return
    }
    if (h.variant === 'featured' && h.playlist) {
      if (heroCtaLoading.value) return
      heroCtaLoading.value = true
      try {
        const source = h.playlist.source || 'netease'
        const songs = await getMusicAdapter(source)?.getPlaylistSongs?.(h.playlist.id, 100) || []
        if (songs.length) player.playSong(songs[0], songs)
        else showToast({ title: '该歌单暂无可播放的歌曲', icon: 'warning' })
      }
      catch (e: any) {
        showToast({ title: `获取歌单失败：${e?.message || e}`, icon: 'error' })
      }
      finally { heroCtaLoading.value = false }
    }
  }

  // ── 卡片悬浮分享（推荐歌单卡）：与详情页同链取歌 + resolveMusicForShare 同权点播 ──
  const canShare = getDesktopPlatform().capabilities.legacyServices
  const { openShare } = useSharePoster()
  const sharingCardKey = ref('')

  async function shareMusicCard(item: MusicPlaylist) {
    if (!canShare || sharingCardKey.value) return
    const source = item.source || 'netease'
    sharingCardKey.value = item.id
    try {
      const songs: MusicSong[] = await getMusicAdapter(source)?.getPlaylistSongs?.(item.id, 100) || []
      if (!songs.length) {
        showToast({ title: '该歌单暂无可分享的歌曲', icon: 'warning' })
        return
      }
      const list = songs
      await openShare({
        kind: 'music',
        title: item.name || '歌单',
        sourceName: getMusicAdapter(source)?.getDisplayName() || source,
        coverUrl: item.cover || list[0]?.cover || '',
        episodeLabel: item.trackCount ? `共 ${item.trackCount} 首` : `共 ${list.length} 首`,
        items: list.map(s => ({ name: s.title + (s.artist ? ` · ${s.artist}` : '') })),
        resolver: async (epIndex) => {
          const song = list[epIndex]
          if (!song || song.isCollection) throw new Error('该歌曲不支持手机点播')
          return await resolveMusicForShare(song)
        },
      })
    }
    catch (e: any) {
      showToast({ title: `获取歌曲失败：${e?.message || e}`, icon: 'error' })
    }
    finally { sharingCardKey.value = '' }
  }

  // chips 诚实边界：categoryCode 地区语义只有 netease 实现，非 netease 源不渲染 chips
  const artistChipsVisible = resolveMusicSource('getHotArtists') === 'netease'

  return {
    greeting, todayLabel,
    historySongs, recent, favoritesCount,
    playlists, playlistsLoading, loadPlaylists,
    charts, chartsLoading,
    artists: currentArtistState, artistCategory, selectArtistCategory, loadArtists, artistChipsVisible,
    mvs, mvsLoading,
    loadAll, hero, activateHero, heroCtaLoading,
    canShare, sharingCardKey, shareMusicCard,
  }
}
