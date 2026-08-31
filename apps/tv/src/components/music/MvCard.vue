<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { PlayOutline } from '@vicons/ionicons5'
import type { MusicMvItem } from '@zplayer/shared/music'
import { proxyResourceUrl } from '@/api/http'

const props = defineProps<{ mv: MusicMvItem }>()
const emit = defineEmits<{ play: [mv: MusicMvItem] }>()

const playCountLabel = computed(() => {
  const count = props.mv.playCount || 0
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`
  return count ? String(count) : ''
})

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return ''
  const min = Math.floor(sec / 60)
  const second = Math.floor(sec % 60)
  return `${min}:${String(second).padStart(2, '0')}`
}
</script>

<template>
  <button class="mv-card" type="button" v-tv-focus @click="emit('play', mv)">
    <span class="mv-cover">
      <img v-if="mv.cover" :src="proxyResourceUrl(mv.cover)" alt="" loading="lazy" decoding="async">
      <span v-else class="mv-cover-empty">MV</span>
      <span v-if="playCountLabel" class="mv-play-count">{{ playCountLabel }}</span>
      <span v-if="formatDuration(mv.duration)" class="mv-duration">{{ formatDuration(mv.duration) }}</span>
      <span class="mv-play"><n-icon :size="22"><PlayOutline /></n-icon></span>
    </span>
    <span class="mv-title">{{ mv.name }}</span>
    <span class="mv-artist">{{ mv.artist }}</span>
  </button>
</template>

<style scoped>
.mv-card {
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.mv-cover {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  overflow: hidden;
  background: var(--bg-elevated);
}
.mv-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.2s;
}
.mv-card:hover .mv-cover img,
.mv-card.tv-focused .mv-cover img {
  transform: scale(1.04);
}
.mv-card:hover,
.mv-card.tv-focused {
  outline: none;
}
.mv-card.tv-focused .mv-cover,
.mv-card:hover .mv-cover {
  border-color: var(--accent);
  box-shadow: var(--shadow-lg);
}
.mv-cover-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 700;
}
.mv-play-count,
.mv-duration {
  position: absolute;
  right: 8px;
  color: #fff;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.mv-play-count {
  top: 7px;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
}
.mv-duration {
  bottom: 7px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.6);
}
.mv-play {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: rgba(0, 0, 0, 0.3);
  opacity: 0;
  transition: opacity 0.15s;
}
.mv-card:hover .mv-play,
.mv-card.tv-focused .mv-play {
  opacity: 1;
}
.mv-title {
  display: block;
  margin-top: 8px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mv-artist {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
