import { computed, ref, shallowRef } from 'vue'
import { getMusicAdapter, type MusicSong } from '@zplayer/shared/music'

const PAGE_SIZE = 50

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
  const songs = ref<MusicSong[]>([])
  const nextOffset = ref<number | undefined>(undefined)
  const total = ref<number | undefined>(undefined)
  const page = shallowRef(1)
  const loading = shallowRef(false)
  const keyword = shallowRef('')
  const viewMode = shallowRef<'list' | 'albums'>('list')

  const sourceName = computed(() => getMusicAdapter(source.value)?.getDisplayName() || source.value)

  const filteredSongs = computed(() => {
    const kw = keyword.value.trim().toLowerCase()
    if (!kw) return songs.value
    return songs.value.filter(song =>
      (song.title || '').toLowerCase().includes(kw)
      || (song.artist || '').toLowerCase().includes(kw)
      || (song.album || '').toLowerCase().includes(kw),
    )
  })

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
    {
      key: 'list',
      label: '歌曲',
      count: total.value && total.value > 0 ? total.value : filteredSongs.value.length,
    },
    { key: 'albums', label: '按专辑', count: albumGroups.value.length },
  ])

  const pageCount = computed(() => {
    const t = total.value
    if (t && t > 0) return Math.max(1, Math.ceil(t / PAGE_SIZE))
    if (nextOffset.value !== undefined) return page.value + 1
    return page.value
  })

  const hasPrev = computed(() => page.value > 1)
  const hasNext = computed(() => page.value < pageCount.value)

  async function loadPage(p: number) {
    if (loading.value) return
    const adapter = getMusicAdapter(source.value)
    if (!adapter) return
    loading.value = true
    try {
      if (adapter.getArtistSongs) {
        const offset = (p - 1) * PAGE_SIZE
        const data = await adapter.getArtistSongs(
          artistId.value,
          artistName.value || undefined,
          offset,
          PAGE_SIZE,
        )
        // 页码越界：保留上一页数据，并把总数收敛到真实页数
        if (p > 1 && !data?.songs.length && !data?.nextOffset) {
          total.value = Math.min(total.value ?? Number.POSITIVE_INFINITY, (p - 1) * PAGE_SIZE)
          return
        }
        songs.value = data?.songs || []
        nextOffset.value = data?.nextOffset
        total.value = data?.total ?? total.value
        page.value = p
      }
      else if (adapter.getArtistHotSongs && p === 1) {
        songs.value = await adapter.getArtistHotSongs(
          artistId.value,
          PAGE_SIZE,
          artistName.value || undefined,
        )
        nextOffset.value = undefined
        total.value = undefined
        page.value = 1
      }
    }
    catch {
      songs.value = []
      nextOffset.value = undefined
      total.value = undefined
    }
    finally {
      loading.value = false
    }
  }

  async function load(params: ArtistDetailParams) {
    const { source: src, id } = params
    if (!src || !id) return
    source.value = src
    artistId.value = id
    artistName.value = params.name || ''
    artistAvatar.value = params.avatar || ''
    page.value = 1
    total.value = undefined
    nextOffset.value = undefined
    songs.value = []
    keyword.value = ''
    await loadPage(1)
  }

  async function goPage(p: number) {
    if (p < 1 || p === page.value || loading.value) return
    await loadPage(p)
  }

  async function prevPage() {
    if (hasPrev.value) await loadPage(page.value - 1)
  }

  async function nextPage() {
    if (hasNext.value) await loadPage(page.value + 1)
  }

  return {
    source,
    artistId,
    artistName,
    artistAvatar,
    sourceName,
    songs,
    loading,
    page,
    pageCount,
    total,
    hasPrev,
    hasNext,
    keyword,
    viewMode,
    filteredSongs,
    albumGroups,
    albumCards,
    tabs,
    load,
    goPage,
    prevPage,
    nextPage,
  }
}
