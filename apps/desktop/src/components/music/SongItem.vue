<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { NButton, NIcon, NTag } from 'naive-ui'
import { PlayOutline, Heart, HeartOutline } from '@vicons/ionicons5'

const props = defineProps<{
  song: MusicSong
  index?: number
  showCover?: boolean
  isFavorite?: boolean
}>()

const emit = defineEmits<{
  play: [song: MusicSong]
  toggleFavorite: [song: MusicSong]
}>()

function fmtDuration(s: number): string {
  if (!s || s <= 0) return '--:--'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}
</script>

<template>
  <div class="song-item" @dblclick="emit('play', song)">
    <span class="si-index">{{ index != null ? index : '' }}</span>
    <div v-if="showCover" class="si-cover">
      <img v-if="song.cover" :src="song.cover" loading="lazy" />
      <div v-else class="si-cover-empty" />
    </div>
    <div class="si-meta">
      <div class="si-title">{{ song.title || '未知歌曲' }}</div>
      <div class="si-sub">{{ song.artist }}<span v-if="song.album"> · {{ song.album }}</span></div>
    </div>
    <div class="si-actions">
      <n-tag v-if="song.vip" type="warning" size="small" :bordered="false">VIP</n-tag>
      <span class="si-duration">{{ fmtDuration(song.duration) }}</span>
      <n-button quaternary circle size="small" @click="emit('play', song)" title="播放">
        <template #icon><n-icon><PlayOutline /></n-icon></template>
      </n-button>
      <n-button quaternary circle size="small" @click="emit('toggleFavorite', song)" :title="isFavorite ? '取消收藏' : '收藏'">
        <template #icon>
          <n-icon :color="isFavorite ? 'var(--accent)' : undefined">
            <Heart v-if="isFavorite" /><HeartOutline v-else />
          </n-icon>
        </template>
      </n-button>
    </div>
  </div>
</template>

<style scoped>
.song-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background 0.12s;
}
.song-item:hover { background: var(--bg-hover); }
.si-index { width: 28px; text-align: center; font-size: 13px; color: var(--text-muted); flex-shrink: 0; }
.si-cover { width: 40px; height: 40px; border-radius: 4px; overflow: hidden; flex-shrink: 0; }
.si-cover img { width: 100%; height: 100%; object-fit: cover; }
.si-cover-empty { width: 100%; height: 100%; background: var(--bg-elevated); }
.si-meta { flex: 1; min-width: 0; }
.si-title { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-sub { font-size: 12px; color: var(--text-muted); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.si-duration { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 40px; text-align: right; }
</style>
