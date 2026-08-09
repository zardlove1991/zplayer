<script setup lang="ts">
import { NSkeleton, NEmpty } from 'naive-ui'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicStore, useMusicFavoriteStore } from '@zplayer/shared/music'
import SongItem from './SongItem.vue'

withDefaults(defineProps<{
  songs: MusicSong[]
  loading?: boolean
  emptyText?: string
  showHeader?: boolean
  showPlaylistActions?: boolean
  removeable?: boolean
}>(), {
  loading: false,
  emptyText: '暂无歌曲',
  showHeader: true,
  showPlaylistActions: true,
  removeable: false,
})

const emit = defineEmits<{
  play: [song: MusicSong]
  toggleFavorite: [song: MusicSong]
  removeFromPlaylist: [song: MusicSong]
}>()

const musicStore = useMusicStore()
const favoriteStore = useMusicFavoriteStore()

function isActive(song: MusicSong): boolean {
  const current = musicStore.currentSong
  return !!current && current.id === song.id && current.source === song.source
}

function isFavorite(song: MusicSong): boolean {
  return favoriteStore.isFavorite(song.id, song.source)
}
</script>

<template>
  <div class="song-panel">
    <div v-if="showHeader" class="song-panel-head">
      <span class="sp-col sp-col--index">#</span>
      <span class="sp-col sp-col--cover" aria-hidden="true"></span>
      <span class="sp-col sp-col--title">歌曲</span>
      <span class="sp-col sp-col--album">专辑</span>
      <span class="sp-col sp-col--duration">时长</span>
      <span class="sp-col sp-col--actions">操作</span>
    </div>

    <div v-if="loading && !songs.length" class="song-skeleton" aria-hidden="true">
      <n-skeleton v-for="i in 6" :key="i" animated height="44" :sharp="false" class="sk-row" />
    </div>
    <div v-else-if="songs.length" class="song-list">
      <SongItem
        v-for="(s, i) in songs"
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