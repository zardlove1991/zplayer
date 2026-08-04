<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { NButton, NIcon, NTag } from 'naive-ui'
import { PlayOutline, Heart, HeartOutline, MusicalNotesOutline } from '@vicons/ionicons5'

withDefaults(defineProps<{
  song: MusicSong
  index?: number
  showCover?: boolean
  isFavorite?: boolean
  active?: boolean
}>(), {
  showCover: true,
  isFavorite: false,
  active: false,
})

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
  <div class="song-item" :class="{ active }" @dblclick="emit('play', song)">
    <span class="si-index">
      <span v-if="active" class="si-eq" aria-hidden="true"><i></i><i></i><i></i></span>
      <template v-else>{{ index ?? '' }}</template>
    </span>
    <div v-if="showCover" class="si-cover">
      <img v-if="song.cover" :src="song.cover" loading="lazy" :alt="song.title" />
      <div v-else class="si-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
    </div>
    <div class="si-meta">
      <div class="si-title">{{ song.title || '未知歌曲' }}</div>
      <div class="si-sub">{{ song.artist || '未知歌手' }}</div>
    </div>
    <div class="si-album">{{ song.album || '—' }}</div>
    <div class="si-duration">{{ fmtDuration(song.duration) }}</div>
    <div class="si-actions">
      <n-tag v-if="song.vip" type="warning" size="small" :bordered="false">VIP</n-tag>
      <n-button quaternary circle size="small" @click="emit('play', song)" title="播放" aria-label="播放">
        <template #icon><n-icon><PlayOutline /></n-icon></template>
      </n-button>
      <n-button
        quaternary circle size="small"
        @click="emit('toggleFavorite', song)"
        :title="isFavorite ? '取消收藏' : '收藏'"
        :aria-label="isFavorite ? '取消收藏' : '收藏'"
      >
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
  display: grid;
  grid-template-columns: var(--song-grid, 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) 52px 100px);
  column-gap: 14px;
  align-items: center;
  padding: 7px 16px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.14s;
}
.song-item:hover { background: var(--bg-hover); }
.song-item.active { background: var(--accent-bg); }

.si-index {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.song-item.active .si-index { color: var(--accent); font-weight: 600; }
.si-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 14px; }
.si-eq i {
  width: 3px;
  height: 5px;
  border-radius: 2px;
  background: var(--accent);
  animation: si-eq-bounce 0.9s ease-in-out infinite;
}
.si-eq i:nth-child(2) { animation-delay: 0.18s; }
.si-eq i:nth-child(3) { animation-delay: 0.36s; }
@keyframes si-eq-bounce {
  0%, 100% { height: 5px; }
  50% { height: 14px; }
}

.si-cover { width: 46px; height: 46px; border-radius: 8px; overflow: hidden; background: var(--bg-elevated); }
.si-cover img { width: 100%; height: 100%; object-fit: cover; }
.si-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.si-meta { min-width: 0; }
.si-title { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.song-item.active .si-title { color: var(--accent); }
.si-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-album { min-width: 0; font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-duration { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 40px; text-align: right; }
.si-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }

@media (max-width: 1024px) {
  .si-album { display: none; }
}
</style>
