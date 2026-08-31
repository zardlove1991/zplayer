<script setup lang="ts">
import { NEmpty, NSkeleton, NIcon } from 'naive-ui'
import { ChevronDownOutline, ChevronUpOutline, Heart, HeartOutline, PlayOutline, TrashOutline } from '@vicons/ionicons5'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicStore, useMusicFavoriteStore } from '@zplayer/shared/music'
import { proxyResourceUrl } from '@/api/http'

// TV 版歌曲列表（对应 desktop MusicSongList + SongItem 合并裁剪）：
// 行焦点化（Enter 播放/打开合集），收藏为行内嵌套可聚焦按钮；砍拖拽排序/批量下载。
const props = withDefaults(defineProps<{
  songs: MusicSong[]
  loading?: boolean
  emptyText?: string
  showCover?: boolean
  showIndex?: boolean
  showFavorite?: boolean
  queueActions?: boolean
  removable?: boolean
  removeLabel?: string
  movable?: boolean
}>(), {
  loading: false,
  emptyText: '暂无歌曲',
  showCover: true,
  showIndex: true,
  showFavorite: true,
  queueActions: false,
  removable: false,
  removeLabel: '移除',
  movable: false,
})

const emit = defineEmits<{
  play: [song: MusicSong]
  openCollection: [song: MusicSong]
  playNext: [song: MusicSong]
  remove: [song: MusicSong, index: number]
  moveUp: [song: MusicSong, index: number]
  moveDown: [song: MusicSong, index: number]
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

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
}

function activateSong(song: MusicSong) {
  if (song.isCollection) emit('openCollection', song)
  else emit('play', song)
}

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '--:--'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
</script>

<template>
  <div class="song-panel">
    <div v-if="loading && !songs.length" class="song-skeleton" aria-hidden="true">
      <n-skeleton v-for="i in 6" :key="i" animated height="52" :sharp="false" class="sk-row" />
    </div>
    <div v-else-if="songs.length" class="song-list">
      <div
        v-for="(s, i) in songs"
        :key="`${s.source}:${s.id}`"
        class="song-row"
        v-tv-focus
        :class="{ active: isActive(s) }"
        @click="activateSong(s)"
      >
        <span v-if="showIndex" class="col-index">{{ isActive(s) ? '▶' : i + 1 }}</span>
        <span v-if="showCover" class="col-cover">
          <img v-if="s.cover" :src="proxyResourceUrl(s.cover)" alt="" loading="lazy" />
          <n-icon v-else :size="16" class="cover-empty"><PlayOutline /></n-icon>
        </span>
        <span class="col-title">
          <span class="song-title">
            {{ s.title }}
            <span v-if="s.vip" class="vip-badge">VIP</span>
          </span>
          <span class="song-artist">{{ s.artist }}</span>
        </span>
        <span class="col-album">{{ s.album || '—' }}</span>
        <span class="col-duration">{{ formatDuration(s.duration) }}</span>
        <div class="row-actions">
          <button
            v-if="queueActions"
            class="icon-btn"
            v-tv-focus
            title="下一首播放"
            @click.stop="emit('playNext', s)"
          >
            <n-icon :size="16"><PlayOutline /></n-icon>
          </button>
          <button
            v-if="movable"
            class="icon-btn"
            v-tv-focus
            title="上移"
            :disabled="i === 0"
            @click.stop="emit('moveUp', s, i)"
          >
            <n-icon :size="16"><ChevronUpOutline /></n-icon>
          </button>
          <button
            v-if="movable"
            class="icon-btn"
            v-tv-focus
            title="下移"
            :disabled="i === songs.length - 1"
            @click.stop="emit('moveDown', s, i)"
          >
            <n-icon :size="16"><ChevronDownOutline /></n-icon>
          </button>
          <button
            v-if="showFavorite"
            class="icon-btn fav-btn"
            v-tv-focus
            :class="{ fav: isFavorite(s) }"
            title="收藏"
            @click.stop="toggleFavorite(s)"
          >
          <n-icon :size="16"><Heart v-if="isFavorite(s)" /><HeartOutline v-else /></n-icon>
          </button>
          <button
            v-if="removable"
            class="icon-btn remove-btn"
            v-tv-focus
            :title="removeLabel"
            @click.stop="emit('remove', s, i)"
          >
            <n-icon :size="16"><TrashOutline /></n-icon>
          </button>
        </div>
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
}
.song-empty { padding: 48px 0; }
.song-skeleton { display: flex; flex-direction: column; gap: 6px; padding: 10px 16px; }
.sk-row {
  height: 52px;
  border-radius: 8px;
  background: var(--bg-elevated);
}
.song-skeleton :deep(.n-skeleton) { background: rgba(255, 255, 255, 0.05); }

.song-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.12s;
}
.song-row:last-child { border-bottom: none; }
.song-row:hover, .song-row.tv-focused { background: var(--bg-hover); }
.song-row.active { background: var(--accent-bg); }

.col-index {
  width: 28px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.song-row.active .col-index { color: var(--accent); }
.col-cover {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
}
.col-cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-empty { opacity: 0.25; color: var(--text-secondary); }

.col-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: hidden;
}
.song-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.song-row.active .song-title { color: var(--accent); }
.vip-badge {
  font-size: 9px;
  font-weight: 700;
  color: #f59e0b;
  border: 1px solid rgba(245, 158, 11, 0.5);
  border-radius: 3px;
  padding: 0 3px;
  margin-left: 5px;
  vertical-align: 1px;
}
.song-artist {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.col-album {
  width: 160px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
}
.col-duration {
  width: 48px;
  text-align: right;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  flex-shrink: 0;
}
.icon-btn {
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.12s;
}
.icon-btn:hover, .icon-btn.tv-focused { color: var(--accent); background: var(--bg-hover); }
.icon-btn:disabled { opacity: 0.35; cursor: default; }
.icon-btn:disabled:hover, .icon-btn:disabled.tv-focused { color: var(--text-muted); background: transparent; }
.fav-btn.fav { color: var(--danger); }
.fav-btn:hover, .fav-btn.tv-focused,
.fav-btn.fav:hover, .fav-btn.fav.tv-focused { color: var(--danger); }
.remove-btn:hover, .remove-btn.tv-focused { color: var(--danger); }

@media (max-width: 1100px) {
  .col-album { display: none; }
  .row-actions { gap: 0; }
}
</style>
