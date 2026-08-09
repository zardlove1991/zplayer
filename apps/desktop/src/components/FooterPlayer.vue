<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NButton, NSlider, NPopover, NSelect } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  VolumeHighOutline, VolumeMuteOutline, ChevronUpOutline,
  StopOutline, HeadsetOutline, CloseOutline,
} from '@vicons/ionicons5'
import { useMusicStore, PLAY_MODE_LABEL, type PlayMode } from '@zplayer/shared/music'
import { useNovelTtsGlobal, type NovelTtsEngineName } from '@zplayer/shared/novel'
import { useMusicPlayer } from '@/composables/useMusicPlayer'

const musicStore = useMusicStore()
const player = useMusicPlayer()
const router = useRouter()

const emit = defineEmits<{ expand: [] }>()

// ── 音乐模式 ──
const hasCurrent = computed(() => !!musicStore.currentSong)
const isPlaying = computed(() => musicStore.playing)
const currentName = computed(() => musicStore.currentSong?.title || '')
const currentArtist = computed(() => musicStore.currentSong?.artist || '')

const progressPercent = computed(() => {
  if (!musicStore.duration) return 0
  return (musicStore.currentTime / musicStore.duration) * 100
})

// 拖动状态：拖动中用本地值驱动 slider，避免 setInterval 100ms 刷新导致滑块回弹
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

// ── 听书模式（全局媒体条）──
const tts = useNovelTtsGlobal()
const ttsActive = computed(() => tts.isActive.value || tts.hasSession.value)
const ttsPlaying = computed(() => tts.isPlaying.value && !tts.isPaused.value)
const ttsMeta = computed(() => tts.context.value?.getMeta?.() ?? null)
const ttsParagraph = computed(() => tts.currentParagraph.value)
const ttsTotal = computed(() => tts.totalParagraphs.value)

const ttsProgressPercent = computed(() => {
  const total = ttsTotal.value
  if (!total) return 0
  return Math.round(Math.min(100, Math.max(0, ((ttsParagraph.value + 1) / total) * 100)))
})

const RATES = [0.75, 1, 1.25, 1.5, 2]
const rateText = computed(() => String(tts.rate.value).replace(/\.?0+$/, '') + 'x')
function cycleRate() {
  let idx = RATES.indexOf(tts.rate.value)
  if (idx < 0) {
    // 持久化的非标准倍速：先归一化到最近档位，避免直接跳 0.75x
    const nearest = RATES.reduce((best, r) =>
      Math.abs(r - tts.rate.value) < Math.abs(best - tts.rate.value) ? r : best, RATES[0])
    idx = RATES.indexOf(nearest)
  }
  tts.setRate(RATES[(idx + 1) % RATES.length])
}

const TTS_ENGINES: Array<{ label: string, value: NovelTtsEngineName }> = [
  { label: '在线', value: 'edge' },
  { label: '本地', value: 'web-speech' },
]
const ttsEngineModel = computed({
  get: () => tts.engineName.value,
  set: (val: NovelTtsEngineName) => tts.switchEngine(val),
})
const voiceOptions = computed(() => tts.voices.value.map(v => ({
  label: v.lang.toLowerCase().startsWith('zh') ? v.name : `${v.name} (${v.lang})`,
  value: v.id,
})))
const ttsVoiceModel = computed({
  get: () => tts.voiceId.value,
  set: (val: string) => tts.setVoice(val),
})

function toggleTtsPlay() {
  if (tts.isPlaying.value || tts.isPaused.value) {
    tts.toggle()
    return
  }
  // 开始听书前暂停音乐，保证互斥
  if (musicStore.playing) {
    player.engine.pause()
    musicStore.setPlaying(false)
  }
  tts.play()
}

function jumpToReader() {
  const r = tts.context.value?.getReaderRoute?.()
  if (!r) return
  router.push({ path: '/novel/reader', query: { site: r.site, bookId: r.bookId, chapterId: r.chapterId } })
}
</script>

<template>
  <div class="footer-player -no-drag">
    <!-- 听书模式 -->
    <template v-if="ttsActive">
      <div class="fp-left" @click="jumpToReader" title="回到阅读页">
        <div class="fp-cover">
          <n-icon size="20" :component="HeadsetOutline" style="color: var(--text-muted)" />
        </div>
        <div class="fp-meta">
          <div class="fp-title">{{ ttsMeta?.bookTitle || '听书' }}</div>
          <div class="fp-sub">{{ ttsMeta?.chapterTitle || '正在朗读' }}</div>
        </div>
      </div>

      <div class="fp-center">
        <n-button quaternary circle size="small" @click="tts.stop()" title="停止听书">
          <template #icon><n-icon size="16"><StopOutline /></n-icon></template>
        </n-button>
        <button class="ctrl-play" @click="toggleTtsPlay" :disabled="ttsTotal === 0" :title="ttsPlaying ? '暂停' : '播放'">
          <svg v-if="ttsPlaying" width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M6 4h4v16H6zm8 0h4v16h-4z"/></svg>
          <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z"/></svg>
        </button>
      </div>

      <div class="fp-progress fp-progress--tts">
        <span class="fp-time tts-count">{{ ttsParagraph >= 0 ? ttsParagraph + 1 : 0 }}</span>
        <div class="tts-track" title="朗读进度">
          <div class="tts-track-fill" :style="{ width: ttsProgressPercent + '%' }" />
        </div>
        <span class="fp-time tts-count">{{ ttsTotal }}</span>
      </div>

      <div class="fp-right fp-right--tts">
        <n-button quaternary circle size="small" @click="tts.close()" title="关闭听书">
          <template #icon><n-icon size="16"><CloseOutline /></n-icon></template>
        </n-button>
        <button class="tts-rate" title="切换语速" @click="cycleRate">
          <span class="tts-rate-label">语速</span>
          <b>{{ rateText }}</b>
        </button>
        <n-select
          v-model:value="ttsEngineModel"
          :options="TTS_ENGINES"
          size="small"
          class="tts-engine"
          :title="ttsEngineModel === 'edge' ? '在线语音（Edge TTS）' : '本地语音（Web Speech）'"
        />
        <n-select
          v-if="voiceOptions.length > 1"
          v-model:value="ttsVoiceModel"
          :options="voiceOptions"
          size="small"
          class="tts-voice"
        />
      </div>
    </template>

    <!-- 音乐模式 -->
    <template v-else>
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
    </template>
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

/* ── 听书模式 ── */
.fp-progress--tts { flex: 1; min-width: 120px; max-width: 340px; justify-content: center; }
.tts-track { flex: 1; min-width: 60px; height: 4px; border-radius: 999px; background: var(--bg-hover); overflow: hidden; }
.tts-track-fill {
  height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  transition: width 0.25s ease;
}
.tts-count { min-width: 26px; text-align: center; }
.fp-right--tts { gap: 8px; }
.tts-rate {
  display: flex; align-items: center; gap: 5px;
  height: 28px; padding: 0 10px;
  border-radius: 999px; border: 1px solid var(--border);
  background: var(--bg-hover); color: var(--text-secondary);
  font-size: 12px; cursor: pointer; transition: all 0.15s ease;
}
.tts-rate:hover { color: var(--text-primary); border-color: var(--border-hover); background: var(--bg-elevated); }
.tts-rate-label { font-size: 11px; color: var(--text-muted); }
.tts-rate b { font-weight: 600; font-variant-numeric: tabular-nums; }
.tts-engine { width: 84px; }
.tts-voice { width: 150px; }
</style>