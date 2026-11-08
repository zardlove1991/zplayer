<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NSkeleton, NEmpty, NButton, NIcon } from 'naive-ui'
import { DownloadOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicStore, useMusicFavoriteStore, isSameSong } from '@zplayer/shared/music'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong } from '@/utils/music-download'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import SongItem from './SongItem.vue'

const props = withDefaults(defineProps<{
  songs: MusicSong[]
  loading?: boolean
  emptyText?: string
  showHeader?: boolean
  showPlaylistActions?: boolean
  removeable?: boolean
  removeLabel?: string
  sortable?: boolean
  /** 显示「来源」列（音乐搜索设计稿；与 SongItem.showSource 配对使用） */
  showSource?: boolean
  /** 表头「操作」列（含批量下载入口）；外层面板自带操作区时置 false 只留空列轨 */
  headerActions?: boolean
  /** 裸模式：去掉卡片底/描边（音乐搜索把本组件嵌进自己的结果面板） */
  bare?: boolean
}>(), {
  loading: false,
  emptyText: '暂无歌曲',
  showHeader: true,
  showPlaylistActions: true,
  removeable: false,
  removeLabel: '移出歌单',
  sortable: false,
  showSource: false,
  headerActions: true,
  bare: false,
})

const emit = defineEmits<{
  play: [song: MusicSong]
  toggleFavorite: [song: MusicSong]
  removeFromPlaylist: [song: MusicSong]
  reorder: [from: number, to: number]
}>()

const router = useRouter()

const musicStore = useMusicStore()
const favoriteStore = useMusicFavoriteStore()
const downloadStore = useMusicDownloadStore()

function isActive(song: MusicSong): boolean {
  const current = musicStore.currentSong
  return !!current && isSameSong(current, song)
}

function isFavorite(song: MusicSong): boolean {
  return favoriteStore.isFavorite(song.id, song.source)
}

function openCollection(song: MusicSong) {
  router.push({
    path: '/music/collection',
    query: {
      bvid: song.id,
      title: song.title || '',
      artist: song.artist || '',
      cover: song.cover || '',
    },
  })
}

// P1-3: 批量下载
const batchDownloading = ref(false)

let draggingIndex = -1

function onDragStart(index: number, event: DragEvent) {
  draggingIndex = index
  event.dataTransfer?.setData('text/plain', String(index))
}

function onDrop(index: number) {
  if (draggingIndex >= 0 && draggingIndex !== index) emit('reorder', draggingIndex, index)
  draggingIndex = -1
}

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

defineExpose({ batchDownload })
</script>

<template>
  <div :class="['song-panel', { 'song-panel--source': showSource, 'song-panel--bare': bare }]">
    <div v-if="showHeader" class="song-panel-head">
      <span class="sp-col sp-col--index">#</span>
      <span class="sp-col sp-col--cover" aria-hidden="true"></span>
      <span class="sp-col sp-col--title">歌曲</span>
      <span class="sp-col sp-col--album">专辑</span>
      <span v-if="showSource" class="sp-col sp-col--source">来源</span>
      <span class="sp-col sp-col--duration">时长</span>
      <span class="sp-col sp-col--actions">
        <template v-if="headerActions">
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
        </template>
      </span>
    </div>

    <div v-if="loading && !songs.length" class="song-skeleton" aria-hidden="true">
      <n-skeleton v-for="i in 6" :key="i" animated height="44" :sharp="false" class="sk-row" />
    </div>
    <div v-else-if="songs.length" class="song-list">
      <div
        v-for="(s, i) in songs"
        :key="`${s.source}:${s.id}`"
        :class="['song-row', { 'song-row--draggable': sortable }]"
        :draggable="sortable"
        @dragstart="onDragStart(i, $event)"
        @dragover.prevent
        @drop="onDrop(i)"
      >
        <SongItem
          :song="s"
          :index="i + 1"
          show-cover
          :active="isActive(s)"
          :is-favorite="isFavorite(s)"
          :show-playlist-actions="showPlaylistActions"
          :removeable="removeable"
          :remove-label="removeLabel"
          :show-source="showSource"
          @open-collection="openCollection"
          @play="emit('play', $event)"
          @toggle-favorite="emit('toggleFavorite', $event)"
          @remove-from-playlist="emit('removeFromPlaylist', $event)"
        />
      </div>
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
  /* 列轨唯一事实源：表头与歌行经 subgrid 共享同一组列轨，操作列按全表最宽内容统一解析。
     各行独立成 grid 时 auto 操作列按行内内容各算各的（VIP/MV/下载态按钮数不同），
     会把歌曲/专辑弹性列挤得各行错位。列轨变化（如窄屏收起专辑/带来源列）只改这里。 */
  display: grid;
  grid-template-columns: 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) 52px minmax(130px, auto);
  column-gap: 14px;
}
/* 带来源列的 7 列轨（音乐搜索；SongItem fallback 同步 7 列） */
.song-panel--source {
  grid-template-columns: 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) minmax(72px, 0.6fr) 52px minmax(130px, auto);
}
.song-panel--bare {
  background: transparent;
  border: 0;
  border-radius: 0;
}
.song-panel > * { grid-column: 1 / -1; }
.song-panel-head {
  display: grid;
  grid-template-columns: subgrid;
  align-items: center;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elevated);
}
.song-panel--bare .song-panel-head { background: transparent; }
.sp-col {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
}
.sp-col--actions { text-align: right; }
.sp-col--source { color: var(--text-muted); font-weight: 400; }
/* 时长数值右对齐（.si-duration 同款），表头标签对齐同一右边缘 */
.sp-col--duration { text-align: right; }
.song-list {
  --song-grid: subgrid;
  display: grid;
  grid-template-columns: subgrid;
}
.song-row {
  display: grid;
  grid-template-columns: subgrid;
  grid-column: 1 / -1;
}
.song-empty { padding: 48px 0; }
.song-row--draggable { cursor: grab; }
.song-row--draggable:active { cursor: grabbing; }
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
  .song-panel {
    grid-template-columns: 32px 46px minmax(0, 1fr) 52px minmax(130px, auto);
  }
  .song-panel--source {
    grid-template-columns: 32px 46px minmax(0, 1fr) minmax(72px, 0.6fr) 52px minmax(130px, auto);
  }
  .sp-col--album, .sp-col--source { display: none; }
}
</style>
