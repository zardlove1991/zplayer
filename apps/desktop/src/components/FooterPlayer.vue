<script setup lang="ts">
import { computed, ref } from 'vue'
import { NIcon, NButton, NSlider, NPopover } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  VolumeHighOutline, VolumeMuteOutline, ChevronUpOutline,
} from '@vicons/ionicons5'
import { useMusicStore, PLAY_MODE_LABEL, type PlayMode } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'

const musicStore = useMusicStore()
const player = useMusicPlayer()

const emit = defineEmits<{ expand: [] }>()

const hasCurrent = computed(() => !!musicStore.currentSong)
const isPlaying = computed(() => musicStore.playing)
const currentName = computed(() => musicStore.currentSong?.title || '')
const currentArtist = computed(() => musicStore.currentSong?.artist || '')

const progressPercent = computed(() => {
  if (!musicStore.duration) return 0
  return (musicStore.currentTime / musicStore.duration) * 100
})

// 拖拽状态：拖拽中用本地值驱动 slider，避免 setInterval 100ms 刷新导致滑块回弹
const isDragging = ref(false)
const dragValue = ref(0)
const sliderValue = computed(() => isDragging.value ? dragValue.value : progressPercent.value)

function handleProgressChange(v: number) {
  if (isDragging.value) dragValue.value = v
  const time = (v / 100) * musicStore.duration
  player.seekTo(time)
}

function fmtTime(s: number): string {
  if (!s || s <= 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

const modeIcon = computed(() => {
  const m: Record<PlayMode, any> = { sequence: ListOutline, 'repeat-one': RepeatOutline, shuffle: ShuffleOutline }
  return m[musicStore.playMode] || ListOutline
})


const isMuted = computed(() => player.engine.volume.value === 0)
let lastVolume = 1
function toggleMute() {
  const vol = player.engine.volume.value
  if (vol > 0) { lastVolume = vol; player.engine.setVolume(0) }
  else player.engine.setVolume(lastVolume)
}
</script>

<template>
  <div class="footer-player -no-drag">
    <!-- 当前播放 -->
    <div class="fp-left" @click="emit('expand')">
      <div class="fp-cover">
        <img v-if="hasCurrent && musicStore.currentSong?.cover" :src="musicStore.currentSong.cover" />
        <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="var(--text-muted)" style="margin:12px"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>
      </div>
      <div class="fp-meta" v-if="hasCurrent">
        <div class="fp-title">{{ currentName }}</div>
        <div class="fp-sub">{{ currentArtist }}</div>
      </div>
      <div class="fp-meta" v-else>
        <div class="fp-title fp-title--off">未在播放</div>
        <div class="fp-sub">选择歌曲开始播放</div>
      </div>
    </div>

    <!-- 控制 -->
    <div class="fp-center">
      <n-button quaternary circle size="small" @click="player.cyclePlayMode()" :title="PLAY_MODE_LABEL[musicStore.playMode]">
        <template #icon><n-icon size="16"><component :is="modeIcon" /></n-icon></template>
      </n-button>
      <n-button quaternary circle size="small" @click="player.prev()" :disabled="!hasCurrent">
        <template #icon><n-icon size="18"><PlaySkipBackOutline /></n-icon></template>
      </n-button>
      <button class="ctrl-play" @click="player.togglePlay()" :disabled="!hasCurrent">
        <svg v-if="!isPlaying" width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
        <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M6 4h4v16H6zm8 0h4v16h-4z"/></svg>
      </button>
      <n-button quaternary circle size="small" @click="player.next()" :disabled="!hasCurrent">
        <template #icon><n-icon size="18"><PlaySkipForwardOutline /></n-icon></template>
      </n-button>
    </div>

    <!-- 进度 + 时间 -->
    <div class="fp-progress">
     <span class="fp-time">{{ fmtTime(musicStore.currentTime) }}</span>
    <n-slider
      class="fp-slider"
      :value="sliderValue"
      :tooltip="false"
      :disabled="!hasCurrent"
      @update:value="handleProgressChange"
      @dragstart="isDragging = true"
      @dragend="isDragging = false"
      :style="{ width: '120px' }"
    />
      <span class="fp-time">{{ fmtTime(musicStore.duration) }}</span>
    </div>

    <!-- 音量 + 展开 -->
    <div class="fp-right">
      <n-popover trigger="click" placement="top">
        <template #trigger>
          <n-button quaternary circle size="small">
            <template #icon><n-icon size="16"><VolumeMuteOutline v-if="isMuted" /><VolumeHighOutline v-else /></n-icon></template>
          </n-button>
        </template>
        <n-slider :value="player.engine.volume.value * 100" @update:value="(v: number) => player.engine.setVolume(v / 100)" :style="{ width: '120px', height: '20px' }" />
      </n-popover>
      <n-button quaternary circle size="small" @click="emit('expand')" title="展开播放器">
        <template #icon><n-icon size="16"><ChevronUpOutline /></n-icon></template>
      </n-button>
    </div>
  </div>
</template>

<style scoped>
.footer-player {
  display: flex;
  align-items: center;
  height: 64px;
  padding: 0 16px;
  gap: 12px;
}
.fp-left { display: flex; align-items: center; gap: 12px; width: 200px; cursor: pointer; flex-shrink: 0; }
.fp-cover { width: 42px; height: 42px; border-radius: 6px; background: var(--bg-elevated); overflow: hidden; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.fp-cover img { width: 100%; height: 100%; object-fit: cover; }
.fp-meta { min-width: 0; }
.fp-title { font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fp-title--off { color: var(--text-muted); }
.fp-sub { font-size: 10px; color: var(--text-muted); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.fp-center { flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; }
.ctrl-play {
  width: 38px; height: 38px; border-radius: 50%; border: none;
  background: var(--accent); color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 10px var(--accent-glow); transition: transform 0.15s;
}
.ctrl-play:hover { transform: scale(1.08); }
.ctrl-play:disabled { opacity: 0.4; cursor: not-allowed; }

.fp-progress { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.fp-time { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 38px; }
.fp-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
</style>
