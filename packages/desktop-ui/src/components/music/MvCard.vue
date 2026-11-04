<script setup lang="ts">
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { PlayOutline } from '@vicons/ionicons5'
import type { MusicMvItem } from '@zplayer/shared/music'
import { useFetchImage } from '@/composables/useFetchImage'

const props = defineProps<{ mv: MusicMvItem }>()
const emit = defineEmits<{ play: [mv: MusicMvItem] }>()

const { src: coverSrc } = useFetchImage(() => props.mv.cover)

const playCountLabel = computed(() => {
  const n = props.mv.playCount || 0
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿'
  if (n >= 10000) return (n / 10000).toFixed(1) + '万'
  return n ? String(n) : ''
})

function fmtDuration(s: number): string {
  if (!s || s <= 0) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}
</script>

<template>
  <div class="mv-card" tabindex="0" role="button" @click="emit('play', mv)" @keyup.enter="emit('play', mv)">
    <div class="mv-cover">
      <img v-if="coverSrc" :src="coverSrc" loading="lazy" :alt="mv.name" />
      <div v-else class="mv-cover-empty">MV</div>
      <span v-if="playCountLabel" class="mv-playcount">{{ playCountLabel }}</span>
      <span v-if="fmtDuration(mv.duration)" class="mv-duration">{{ fmtDuration(mv.duration) }}</span>
      <span class="mv-play-hint" title="播放 MV"><n-icon size="18"><PlayOutline /></n-icon></span>
    </div>
    <div class="mv-title" :title="mv.name">{{ mv.name }}</div>
    <div class="mv-artist" :title="mv.artist">{{ mv.artist }}</div>
  </div>
</template>

<style scoped>
.mv-card {
  cursor: pointer;
  min-width: 0;
  content-visibility: auto;
}
.mv-cover {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
}
.mv-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.25s;
}
.mv-card:hover .mv-cover img { transform: scale(1.04); }
.mv-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 600;
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.mv-playcount {
  position: absolute;
  top: 6px;
  right: 8px;
  font-size: 11px;
  color: #fff;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.7);
  font-variant-numeric: tabular-nums;
}
.mv-duration {
  position: absolute;
  bottom: 6px;
  right: 8px;
  font-size: 11px;
  color: #fff;
  background: rgba(0, 0, 0, 0.55);
  border-radius: 4px;
  padding: 1px 5px;
  font-variant-numeric: tabular-nums;
}
.mv-play-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: rgba(0, 0, 0, 0.28);
  opacity: 0;
  transition: opacity 0.15s;
}
.mv-card:hover .mv-play-hint { opacity: 1; }
.mv-title {
  margin-top: 8px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mv-artist {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
