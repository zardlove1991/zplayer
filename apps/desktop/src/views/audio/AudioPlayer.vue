<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NPopover, NSlider } from 'naive-ui'
import { MorphIcon } from 'morphicons/vue'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ChevronBackOutline, SpeedometerOutline,
  MoonOutline, HeadsetOutline,
} from '@vicons/ionicons5'
import { useAudioPlayer } from '@/audio/useAudioPlayer'
import { resolveImageSrc } from '@/composables/useFetchImage'

// 与全项目其他播放/暂停按钮同款（lucide stroke 风格），保证全平台视觉一致
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'
// 音量：lucide volume-2 ↔ volume-x，3 subpath 同结构，喇叭主体不动
const VOLUME_HIGH_D = 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728'
const VOLUME_MUTE_D = 'M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298zm5.5 9.798L21 20M16.5 9.5l5 5'

defineOptions({ name: 'AudioPlayer' })

const router = useRouter()
const player = useAudioPlayer()

const hasEpisode = computed(() => !!player.currentEpisode.value && !!player.currentShow.value)
const cover = computed(() => player.currentShow.value?.cover || '')
const title = computed(() => player.currentEpisode.value?.title || '')
const showTitle = computed(() => player.currentShow.value?.title || '')
const author = computed(() => player.currentShow.value?.author || '')

const isPlaying = computed(() => player.isPlaying.value)
const duration = computed(() => player.engine.duration.value || 0)
const currentTime = computed(() => player.engine.currentTime.value || 0)
const playbackRate = computed(() => player.engine.playbackRate.value)
const volumePct = computed(() => Math.round(volume.value * 100))
const volume = computed(() => player.engine.volume.value)
const progressPercent = computed(() =>
  duration.value > 0 ? (currentTime.value / duration.value) * 100 : 0,
)

const hasNext = computed(() =>
  player.playlistIndex.value >= 0
  && player.playlistIndex.value < player.playlist.value.length - 1,
)
const hasPrev = computed(() => player.playlistIndex.value > 0)
const sleepMinutes = computed(() => player.sleepMinutes.value)
const sleepRemaining = computed(() => player.sleepRemaining.value)

// 进度拖动：与 FooterPlayer 同款「update:value 实时 seek」模式。
// NSlider 受控绑定下，若 update:value 不回写值，手柄会被弹回且 change 不触发 → 拖拽失效；
// 拖动中实时 seek 让 currentTime 跟手（显示自然跟手，无需 isDragging 分支）。
function onSliderUpdate(v: number | [number, number]) {
  const pct = Array.isArray(v) ? v[0] : v
  const time = (pct / 100) * duration.value
  if (Number.isFinite(time)) player.seekTo(time)
}
function onSliderChange(v: number | [number, number]) {
  const pct = Array.isArray(v) ? v[0] : v
  const time = (pct / 100) * duration.value
  if (Number.isFinite(time)) player.seekTo(time)
}

// 倍速
function cycleRate() { player.cycleRate() }
function rateLabel(r: number): string {
  const s = String(r).replace(/\.?0+$/, '')
  return s ? `${s}x` : '1x'
}

// 音量
let lastVolume = 1
function onVolumeUpdate(v: number | [number, number]) {
  const pct = Array.isArray(v) ? v[0] : v
  player.setVolume(pct / 100)
}
function toggleMute() {
  if (volume.value > 0) {
    lastVolume = volume.value
    player.setVolume(0)
  } else {
    player.setVolume(lastVolume || 1)
  }
}

// 睡眠定时
const SLEEP_OPTIONS = [0, 15, 30, 60]
function setSleepTimer(min: number) {
  player.setSleepTimer(min)
}

function fmtTime(s: number): string {
  if (!s || !Number.isFinite(s) || s < 0) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

function onBack() {
  router.back()
}
</script>

<template>
  <div class="audio-player">
    <button class="back-btn" type="button" @click="onBack" aria-label="返回">
      <n-icon size="18"><ChevronBackOutline /></n-icon>
      <span>返回</span>
    </button>

    <div v-if="!hasEpisode" class="empty-state">
      <n-icon size="56"><HeadsetOutline /></n-icon>
      <h2>没有正在播放的内容</h2>
      <p>从节目详情页选一集开始播放</p>
      <button class="go-btn" type="button" @click="router.push({ name: 'Audio' })">前往节目库</button>
    </div>

    <div v-else class="card">
      <div class="cover-wrap">
        <div class="cover">
          <img v-if="cover" :src="resolveImageSrc(cover)" :alt="title" />
          <div v-else class="cover-empty"><n-icon size="80"><HeadsetOutline /></n-icon></div>
        </div>
      </div>

      <div class="meta">
        <div class="show-title" :title="showTitle">{{ showTitle }}</div>
        <h1 class="ep-title" :title="title">{{ title }}</h1>
        <div v-if="author" class="author">{{ author }}</div>
      </div>

      <div class="progress">
        <n-slider
          :value="progressPercent"
          :max="100"
          :step="0.1"
          :tooltip="false"
          @update:value="onSliderUpdate"
          @change="onSliderChange"
        />
        <div class="time-row">
          <span>{{ fmtTime(currentTime) }}</span>
          <span>{{ fmtTime(duration) }}</span>
        </div>
      </div>

      <div class="controls">
        <button class="ctrl ctrl--aux" type="button" :disabled="!hasPrev" aria-label="上一集" @click="player.prev()">
          <n-icon size="26"><PlaySkipBackOutline /></n-icon>
        </button>
        <button class="ctrl ctrl--play" type="button" :aria-label="isPlaying ? '暂停' : '播放'" @click="player.togglePlay()">
          <MorphIcon
            :icon="isPlaying ? PAUSE_ICON_D : PLAY_ICON_D"
            :size="32"
            :stroke-width="1.8"
            spring="snappy"
            reduced-motion="user"
          />
        </button>
        <button class="ctrl ctrl--aux" type="button" :disabled="!hasNext" aria-label="下一集" @click="player.next()">
          <n-icon size="26"><PlaySkipForwardOutline /></n-icon>
        </button>
      </div>

      <div class="aux-row">
        <n-popover trigger="click" placement="top" :width="160">
          <template #trigger>
            <button class="aux-btn" type="button" :aria-label="`倍速 ${rateLabel(playbackRate)}`">
              <n-icon size="14"><SpeedometerOutline /></n-icon>
              <span>{{ rateLabel(playbackRate) }}</span>
            </button>
          </template>
          <div class="rate-menu">
            <div class="menu-title">倍速</div>
            <button
              v-for="r in [0.75, 1.0, 1.25, 1.5, 2.0]"
              :key="r"
              class="menu-item"
              :class="{ active: Math.abs(playbackRate - r) < 0.01 }"
              type="button"
              @click="player.setRate(r)"
            >{{ rateLabel(r) }}</button>
          </div>
        </n-popover>

        <n-popover trigger="click" placement="top" :width="180">
          <template #trigger>
            <button class="aux-btn" type="button" :aria-label="`睡眠定时 ${sleepMinutes ? sleepRemaining + 'min' : '关闭'}`">
              <n-icon size="14"><MoonOutline /></n-icon>
              <span>{{ sleepMinutes ? sleepRemaining + 'min' : '睡眠' }}</span>
            </button>
          </template>
          <div class="sleep-menu">
            <div class="menu-title">睡眠定时</div>
            <button
              v-for="m in SLEEP_OPTIONS"
              :key="m"
              class="menu-item"
              :class="{ active: sleepMinutes === m }"
              type="button"
              @click="setSleepTimer(m)"
            >{{ m === 0 ? '关闭' : `${m} min` }}</button>
          </div>
        </n-popover>

        <div class="vol">
          <button class="aux-btn aux-btn--icon" type="button" :aria-label="volume > 0 ? '静音' : '取消静音'" @click="toggleMute">
            <MorphIcon
              :icon="volume === 0 ? VOLUME_MUTE_D : VOLUME_HIGH_D"
              :size="16"
              :stroke-width="2"
              spring="snappy"
              reduced-motion="user"
            />
          </button>
          <n-slider
            class="vol-slider"
            :value="volumePct"
            :max="100"
            :step="1"
            :tooltip="false"
            @update:value="onVolumeUpdate"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.audio-player {
  position: relative;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background:
    radial-gradient(circle at 20% 20%, var(--accent-bg), transparent 60%),
    radial-gradient(circle at 80% 80%, var(--bg-elevated), transparent 70%),
    var(--bg-base);
}

.back-btn {
  position: absolute;
  top: 18px;
  left: 18px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  border: none;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  border-radius: 999px;
  transition: color 0.12s, background 0.12s;
  z-index: 2;
}
.back-btn:hover { color: var(--text-primary); background: var(--bg-hover); }

.card {
  width: 100%;
  max-width: 460px;
  display: flex;
  flex-direction: column;
  gap: 22px;
  padding: 32px 28px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 18px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
}

.cover-wrap {
  display: flex;
  justify-content: center;
}
.cover {
  width: 240px;
  height: 240px;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--bg-elevated);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.18);
}
.cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-empty { color: var(--text-muted); }

.meta { text-align: center; min-width: 0; }
.show-title {
  font-size: 12px;
  color: var(--accent);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ep-title {
  margin: 8px 0 4px;
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.author {
  font-size: 12px;
  color: var(--text-muted);
}

.progress { display: flex; flex-direction: column; gap: 4px; }
.progress :deep(.n-slider) { --n-rail-color: var(--bg-hover); }
.time-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 24px;
}
.ctrl {
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  transition: transform 0.12s, opacity 0.12s;
}
.ctrl:disabled { opacity: 0.4; cursor: not-allowed; }
.ctrl--aux { width: 48px; height: 48px; border-radius: 50%; }
.ctrl--aux:hover:not(:disabled) { background: var(--bg-hover); }
.ctrl--play {
  width: 64px; height: 64px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 6px 20px var(--accent-glow);
}
.ctrl--play:hover { transform: scale(1.06); background: var(--accent); color: #fff; }

.aux-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aux-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: color 0.12s, background 0.12s, border-color 0.12s;
}
.aux-btn:hover { color: var(--text-primary); border-color: var(--border-hover); }
.aux-btn--icon { padding: 6px; }

.rate-menu, .sleep-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.menu-title {
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 8px 4px;
  margin-bottom: 2px;
  border-bottom: 1px solid var(--border);
}
.menu-item {
  background: none;
  border: none;
  text-align: left;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--text-primary);
  cursor: pointer;
  transition: background 0.12s;
}
.menu-item:hover { background: var(--bg-hover); }
.menu-item.active { color: var(--accent); font-weight: 600; }

.vol {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  width: 130px;
}
.vol-slider { flex: 1; min-width: 0; }
.vol :deep(.n-slider) { --n-rail-color: var(--bg-hover); }

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px;
  color: var(--text-muted);
}
.empty-state h2 { margin: 0; font-size: 16px; font-weight: 600; color: var(--text-primary); }
.empty-state p { margin: 0; font-size: 13px; }
.go-btn {
  margin-top: 12px;
  padding: 8px 16px;
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  border-radius: 999px;
  cursor: pointer;
}
.go-btn:hover { background: var(--accent); filter: brightness(1.08); }
</style>
