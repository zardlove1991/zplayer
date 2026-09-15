<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { MorphIcon } from 'morphicons/vue'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  HeadsetOutline,
} from '@vicons/ionicons5'
import { useAudioPlayer } from '@/audio/useAudioPlayer'
import { resolveImageSrc } from '@/composables/useFetchImage'

// 与 FooterPlayer / MusicPlayer 同款 ▶ ↔ ⏸（lucide 单 path 风格，
// 1 subpath → 2 subpath 都能稳定形变）
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

const router = useRouter()
const player = useAudioPlayer()

const hasEpisode = computed(() => !!player.currentEpisode.value && !!player.currentShow.value)
const cover = computed(() => player.currentShow.value?.cover || '')
const title = computed(() => player.currentEpisode.value?.title || '')
const showTitle = computed(() => player.currentShow.value?.title || '')

const isPlaying = computed(() => player.isPlaying.value)
const progressPercent = computed(() => {
  if (!player.engine.duration.value) return 0
  return (player.engine.currentTime.value / player.engine.duration.value) * 100
})

const hasNext = computed(() =>
  player.playlistIndex.value >= 0
  && player.playlistIndex.value < player.playlist.value.length - 1,
)
const hasPrev = computed(() => player.playlistIndex.value > 0)

function fmtTime(s: number): string {
  if (!s || !Number.isFinite(s) || s < 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

function onExpand() {
  if (router.currentRoute.value.name !== 'AudioPlayer') {
    router.push({ name: 'AudioPlayer' })
  }
}
</script>

<template>
  <div v-if="hasEpisode" class="mini-bar">
    <div class="left" role="button" tabindex="0" :aria-label="`展开 ${title}`" @click="onExpand" @keydown.enter="onExpand" @keydown.space.prevent="onExpand">
      <div class="cover">
        <img v-if="cover" :src="resolveImageSrc(cover)" :alt="title" />
        <div v-else class="cover-empty"><n-icon size="18"><HeadsetOutline /></n-icon></div>
      </div>
      <div class="meta">
        <div class="ep-title" :title="title">{{ title || '未知单集' }}</div>
        <div class="show-title" :title="showTitle">{{ showTitle || '未知节目' }}</div>
      </div>
    </div>

    <div class="center">
      <button class="ctrl" type="button" :disabled="!hasPrev" aria-label="上一集" @click="player.prev()">
        <n-icon size="18"><PlaySkipBackOutline /></n-icon>
      </button>
      <button class="ctrl ctrl-play" type="button" :aria-label="isPlaying ? '暂停' : '播放'" @click="player.togglePlay()">
        <MorphIcon
          :icon="isPlaying ? PAUSE_ICON_D : PLAY_ICON_D"
          :size="20"
          :stroke-width="2"
          spring="snappy"
          reduced-motion="user"
        />
      </button>
      <button class="ctrl" type="button" :disabled="!hasNext" aria-label="下一集" @click="player.next()">
        <n-icon size="18"><PlaySkipForwardOutline /></n-icon>
      </button>
    </div>

    <div class="right">
      <span class="time">{{ fmtTime(player.engine.currentTime.value) }} / {{ fmtTime(player.engine.duration.value) }}</span>
      <button class="ctrl" type="button" aria-label="展开播放器" @click="onExpand">
        <span class="expand">⤢</span>
      </button>
    </div>

    <div class="progress-track" role="progressbar" :aria-valuenow="Math.round(progressPercent)">
      <div class="progress-fill" :style="{ width: `${progressPercent}%` }"></div>
    </div>
  </div>
</template>

<style scoped>
.mini-bar {
  display: flex;
  align-items: center;
  height: 64px;
  padding: 0 16px;
  gap: 16px;
  position: relative;
}
.left {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 240px;
  cursor: pointer;
  flex-shrink: 0;
  min-width: 0;
  outline: none;
}
.left:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--radius-xs); }

.cover {
  width: 42px; height: 42px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
}
.cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-empty { color: var(--text-muted); }
.meta { min-width: 0; }
.ep-title {
  font-size: 12px; font-weight: 500;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: var(--text-primary);
}
.show-title {
  margin-top: 1px;
  font-size: 10px; color: var(--text-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

.center {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
.ctrl {
  width: 32px; height: 32px;
  display: flex; align-items: center; justify-content: center;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  border-radius: 50%;
  transition: color 0.12s, background 0.12s, transform 0.12s;
}
.ctrl:hover:not(:disabled) { color: var(--text-primary); background: var(--bg-hover); }
.ctrl:disabled { opacity: 0.4; cursor: not-allowed; }
.ctrl-play {
  width: 38px; height: 38px;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 2px 10px var(--accent-glow);
}
.ctrl-play:hover { color: #fff; background: var(--accent); transform: scale(1.06); }

.right {
  display: flex; align-items: center; gap: 8px;
  flex-shrink: 0;
}
.time {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  min-width: 100px;
  text-align: right;
}
.expand { font-size: 16px; }

.progress-track {
  position: absolute;
  left: 0; right: 0; top: 0;
  height: 2px;
  background: var(--bg-hover);
  cursor: pointer;
}
.progress-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.1s linear;
}
</style>
