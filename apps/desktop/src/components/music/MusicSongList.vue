<script setup lang="ts">
import { ref, computed } from 'vue'
import { NSkeleton, NEmpty, NButton, NIcon } from 'naive-ui'
import { DownloadOutline, SwapVerticalOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicStore, useMusicFavoriteStore } from '@zplayer/shared/music'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong } from '@/utils/music-download'
import { showToast } from '@/uni-shim/ui'
import SongItem from './SongItem.vue'

const props = withDefaults(defineProps<{
  songs: MusicSong[]
  loading?: boolean
  emptyText?: string
  showHeader?: boolean
  showPlaylistActions?: boolean
  removeable?: boolean
  sortable?: boolean
}>(), {
  loading: false,
  emptyText: '暂无歌曲',
  showHeader: true,
  showPlaylistActions: true,
  removeable: false,
  sortable: false,
})

const emit = defineEmits<{
  play: [song: MusicSong]
  toggleFavorite: [song: MusicSong]
  removeFromPlaylist: [song: MusicSong]
}>()

const musicStore = useMusicStore()
const favoriteStore = useMusicFavoriteStore()
const downloadStore = useMusicDownloadStore()

function isActive(song: MusicSong): boolean {
  const current = musicStore.currentSong
  return !!current && current.id === song.id && current.source === song.source
}

function isFavorite(song: MusicSong): boolean {
  return favoriteStore.isFavorite(song.id, song.source)
}

// P1-3: 批量下载
const batchDownloading = ref(false)

// 歌曲排序
const SORT_MODES = ['default', 'title', 'artist'] as const
type SortMode = typeof SORT_MODES[number]
const sortMode = ref<SortMode>('default')
const sortLabel = computed(() => {
  const labels: Record<SortMode, string> = { default: '默认', title: '歌名', artist: '歌手' }
  return labels[sortMode.value]
})
function cycleSortMode() {
  const idx = SORT_MODES.indexOf(sortMode.value)
  sortMode.value = SORT_MODES[(idx + 1) % SORT_MODES.length]
}
const displaySongs = computed(() => {
  if (sortMode.value === 'default') return props.songs
  const sorted = [...props.songs]
  if (sortMode.value === 'title')
    sorted.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh'))
  else if (sortMode.value === 'artist')
    sorted.sort((a, b) => (a.artist || '').localeCompare(b.artist || '', 'zh'))
  return sorted
})

async function batchDownload() {
  const songs = props.songs.filter(s => !s.isCollection && !downloadStore.isDownloaded(s))
  if (!songs.length) {
    showToast({ title: '没有可下载的歌曲', icon: 'info' })
    return
  }
  batchDownloading.value = true
  showToast({ title: `开始下载 ${songs.length} 首歌曲`, icon: 'info' })
  for (const song of songs) {
    await downloadSong(song, musicStore.preferredQuality)
  }
  batchDownloading.value = false
  showToast({ title: '批量下载完成', icon: 'success' })
}
</script>

<template>
  <div class="song-panel">
    <div v-if="showHeader" class="song-panel-head">
      <span class="sp-col sp-col--index">#</span>
      <span class="sp-col sp-col--cover" aria-hidden="true"></span>
      <span class="sp-col sp-col--title">歌曲</span>
        <n-button
          v-if="sortable && songs.length"
          quaternary size="tiny"
          class="sort-btn"
          @click="cycleSortMode"
          :title="`排序：${sortLabel}`"
        >
          <template #icon><n-icon size="14"><SwapVerticalOutline /></n-icon></template>
          {{ sortLabel }}
        </n-button>
      <span class="sp-col sp-col--album">专辑</span>
      <span class="sp-col sp-col--duration">时长</span>
      <span class="sp-col sp-col--actions">
        操作
        <n-button
          v-if="songs.length && !batchDownloading"
          quaternary size="tiny"
          class="batch-dl-btn"
          @click="batchDownload"
          title="批量下载全部"
        >
          <template #icon><n-icon size="14"><DownloadOutline /></n-icon></template>
          全部下载
        </n-button>
        <span v-if="batchDownloading" class="batch-dl-loading">下载中...</span>
      </span>
    </div>

    <div v-if="loading && !songs.length" class="song-skeleton" aria-hidden="true">
      <n-skeleton v-for="i in 6" :key="i" animated height="44" :sharp="false" class="sk-row" />
    </div>
    <div v-else-if="songs.length" class="song-list">
      <SongItem
        v-for="(s, i) in displaySongs"
        :key="`${s.source}:${s.id}`"
        :song="s"
        :index="i + 1"
        show-cover
        :active="isActive(s)"
        :is-favorite="isFavorite(s)"
        :show-playlist-actions="showPlaylistActions"
        :removeable="removeable"
        @play="emit('play', $event)"
        @toggle-favorite="emit('toggleFavorite', $event)"
        @remove-from-playlist="emit('removeFromPlaylist', $event)"
      />
    </div>
    <n-empty v-else :description="emptyText" class="song-empty" />
  </div>
</template>

<style scoped>
.song-panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.song-panel-head {
  display: grid;
  grid-template-columns: 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) 52px minmax(130px, auto);
  column-gap: 14px;
  align-items: center;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
}
.sp-col {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.sp-col--actions { text-align: right; }
.song-list {
  --song-grid: 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) 52px minmax(130px, auto);
}
.song-empty { padding: 48px 0; }
.song-skeleton { display: flex; flex-direction: column; gap: 6px; padding: 10px 16px; }
.sk-row {
  height: 44px;
  border-radius: 8px;
  background: var(--bg-elevated);
}
.song-skeleton :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.05); }

.sp-col--actions { display: flex; align-items: center; gap: 8px; }
.batch-dl-btn { margin-left: auto; }
.batch-dl-loading { margin-left: auto; font-size: 11px; color: var(--accent); white-space: nowrap; }
.sort-btn { margin-left: 4px; }

@media (max-width: 1024px) {
  .song-panel-head {
    grid-template-columns: 32px 46px minmax(0, 1fr) 52px minmax(130px, auto);
  }
  .song-list {
    --song-grid: 32px 46px minmax(0, 1fr) 52px minmax(130px, auto);
  }
  .sp-col--album { display: none; }
}
</style>
