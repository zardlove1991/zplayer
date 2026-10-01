<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon, NButton, NSlider, NPopover, NSelect, NPopconfirm, NSwitch, NInput } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  ChevronUpOutline,
  StopOutline, HeadsetOutline, CloseOutline,
  List as QueueIcon, MoonOutline,
  DesktopOutline,
} from '@vicons/ionicons5'
import { useMusicStore, PLAY_MODE_LABEL, QUALITY_LABEL, type PlayMode, type MusicQuality } from '@zplayer/shared/music'
import { useNovelTtsGlobal, useNovelSettingStore, type NovelTtsEngineName, type SpeakerKind } from '@zplayer/shared/novel'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicShortcuts } from '@/composables/useMusicShortcuts'
import { useFetchImage } from '@/composables/useFetchImage'
import { useMusicRate } from '@/composables/useMusicRate'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { MorphIcon } from 'morphicons/vue'

// Play / Pause 用 SVG path（d 字符串）喂给 MorphIcon——morphicons 自带 spring
// physics，在 ▶ ↔ ⏸ 切换时按 2D Procrustes 自动对齐两端并旋转/形变过渡。
// 这正是 morphicons 的「A↔B 切换」杀手场景；持续动画它不擅长，那种需求用 CSS。
//
// 用 lucide 同款 stroke 风格（fill=none + stroke=currentColor）取代原实心填充，
// 与整个 FooterPlayer 的线条风格一致；按 ctrl-play 的字体色继承即可。
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

// 音量按钮 lucide 同款：高音 3 subpath（喇叭主体 + 2 道声波弧），静音 3 subpath
// （喇叭主体 + 2 道 ✕ 斜线）。1:1 subpath 对齐，morphicons 形变时喇叭主体保持
// 不动，声波 ↔ 斜线互相形变。
const VOLUME_HIGH_D = 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298zM16 9a5 5 0 0 1 0 6M19.364 18.364a9 9 0 0 0 0-12.728'
const VOLUME_MUTE_D = 'M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298zM16.5 9.5l5 5M21.5 9.5l-5 5'

const musicStore = useMusicStore()
const { src: footerCover } = useFetchImage(() => musicStore.currentSong?.cover || '')
const player = useMusicPlayer()
const router = useRouter()

// P0-4: 键盘快捷键（全局，一次注册）
useMusicShortcuts(() => player)

const emit = defineEmits<{ expand: [] }>()

// P0-1: 播放倍速
const { rateLabel, cycleMusicRate } = useMusicRate()

// P0-2: 播放队列
const showQueue = ref(false)
// 打开队列弹层时自动滚动到正在播放的歌曲（居中展示；无在播歌曲保持顶部）
const queueListRef = ref<HTMLElement | null>(null)
watch(showQueue, async (v) => {
  if (!v) return
  await nextTick()
  requestAnimationFrame(() => {
    const list = queueListRef.value
    const active = list?.querySelector<HTMLElement>('.queue-item.active')
    if (!list || !active) return
    // offsetTop/clientHeight 走布局，不受弹层入场动画 transform 影响
    list.scrollTop = Math.max(0, active.offsetTop - (list.clientHeight - active.offsetHeight) / 2)
  })
})
function playFromQueue(idx: number) {
  const song = musicStore.playlist[idx]
  if (song) player.playSong(song, musicStore.playlist)
}

function removeFromQueueByIdx(idx: number) {
  player.removeFromQueue(idx)
}

function clearQueue() {
  musicStore.clearQueue()
  showToast({ title: '队列已清空', icon: 'info' })
}

// P1-1: 桌面歌词窗口
const desktopLyricOn = ref(false)
async function toggleDesktopLyric() {
  const api = (window as any).electronAPI
  if (!api?.invoke) return
  desktopLyricOn.value = await api.invoke('lyric-window:toggle')
  player.desktopLyric?.syncVisibility?.()
}

// P0-5: 睡眠定时器
const sleepRemaining = ref(0)
let sleepTimer: ReturnType<typeof setInterval> | null = null
const SLEEP_OPTIONS = [0, 15, 30, 45, 60, -1]
const sleepLabel = computed(() => {
  if (sleepRemaining.value === -1) return '本曲后'
  if (sleepRemaining.value > 0) return sleepRemaining.value + 'min'
  return ''
})
function setSleepTimer(minutes: number) {
  if (sleepTimer) { clearInterval(sleepTimer); sleepTimer = null }
  sleepRemaining.value = minutes
  // P0-5: "播完本曲"模式 → 通过 player composable 的 flag 让 handleEnded 拦截
  player.setSleepAfterCurrent(minutes === -1)
  if (minutes > 0) {
    sleepTimer = setInterval(() => {
      sleepRemaining.value--
      if (sleepRemaining.value <= 0) {
        player.engine.stop()
        musicStore.setPlaying(false)
        if (sleepTimer) { clearInterval(sleepTimer); sleepTimer = null }
      }
    }, 60000)
  }
}

// ── 音乐模式 ──
const qualityOptions = Object.entries(QUALITY_LABEL).map(([value, label]) => ({ value, label }))
const qualityValue = computed({
  get: () => musicStore.preferredQuality,
  set: (v: MusicQuality) => musicStore.setPreferredQuality(v),
})
const hasCurrent = computed(() => !!musicStore.currentSong)
const isPlaying = computed(() => musicStore.playing)
const currentName = computed(() => musicStore.currentSong?.title || '')
const currentArtist = computed(() => musicStore.currentSong?.artist || '')

const progressPercent = computed(() => {
  if (!musicStore.duration) return 0
  return (musicStore.currentTime / musicStore.duration) * 100
})

// update:value 实时 seek：拖动中 currentTime 跟手，显示自然跟手（NSlider 无 drag 事件，
// 不要引入 isDragging 本地接管——受控值不回写会导致手柄弹回）
function handleProgressChange(v: number) {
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

// ── 分声听书（多角色音色）：旁白用主语音，对话按男/女/童分声（仅 Edge 引擎生效）──
const novelSettingStore = useNovelSettingStore()
const ttsMultiVoiceModel = computed({
  get: () => novelSettingStore.ttsMultiVoice,
  set: (val: boolean) => tts.setMultiVoice(val),
})
const speakerVoiceModel = (kind: SpeakerKind) => computed({
  get: () => kind === 'male'
    ? novelSettingStore.ttsVoiceMale
    : kind === 'female' ? novelSettingStore.ttsVoiceFemale : novelSettingStore.ttsVoiceChild,
  set: (val: string) => tts.setSpeakerVoice(kind, val),
})
const ttsMaleVoiceModel = speakerVoiceModel('male')
const ttsFemaleVoiceModel = speakerVoiceModel('female')
const ttsChildVoiceModel = speakerVoiceModel('child')
// 角色音色手动指定（优先于章节自动性别学习；点 ✕ 移除）
const SPEAKER_KIND_OPTIONS: Array<{ label: string, value: SpeakerKind }> = [
  { label: '男', value: 'male' },
  { label: '女', value: 'female' },
  { label: '童', value: 'child' },
]
const newOverrideName = ref('')
function addSpeakerOverride() {
  const name = newOverrideName.value.trim()
  if (!name) return
  tts.setSpeakerOverride(name, 'male')
  newOverrideName.value = ''
}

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
          <MorphIcon
            :icon="ttsPlaying ? PAUSE_ICON_D : PLAY_ICON_D"
            :size="18"
            color="#fff"
            :stroke-width="2"
            spring="snappy"
            reduced-motion="user"
          />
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
        <n-popover v-if="ttsEngineModel === 'edge'" trigger="click" placement="top" :show-arrow="false">
          <template #trigger>
            <button class="tts-rate" :class="{ 'tts-rate--active': novelSettingStore.ttsMultiVoice }" title="分声听书：对话按男/女/童音色朗读">
              <span class="tts-rate-label">分声</span>
              <b>{{ novelSettingStore.ttsMultiVoice ? '开' : '关' }}</b>
            </button>
          </template>
          <div class="tts-multi-pop">
            <div class="tts-multi-row">
              <span>分声听书（多角色音色）</span>
              <n-switch v-model:value="ttsMultiVoiceModel" size="small" />
            </div>
            <template v-if="novelSettingStore.ttsMultiVoice">
              <div class="tts-multi-row">
                <span>男角色</span>
                <n-select v-model:value="ttsMaleVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
              </div>
              <div class="tts-multi-row">
                <span>女角色</span>
                <n-select v-model:value="ttsFemaleVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
              </div>
              <div class="tts-multi-row">
                <span>孩童</span>
                <n-select v-model:value="ttsChildVoiceModel" :options="voiceOptions" size="tiny" class="tts-multi-select" />
              </div>
              <div class="tts-multi-section">角色指定（识别错时点名纠正，优先于自动学习）</div>
              <div v-for="(kind, name) in (novelSettingStore.ttsSpeakerOverrides ?? {})" :key="name" class="tts-multi-row">
                <span class="tts-multi-name" :title="String(name)">{{ name }}</span>
                <n-select
                  size="tiny"
                  class="tts-multi-kind"
                  :options="SPEAKER_KIND_OPTIONS"
                  :value="kind"
                  @update:value="(v: SpeakerKind) => tts.setSpeakerOverride(String(name), v)"
                />
                <n-button quaternary size="tiny" :title="'移除指定'" @click="tts.setSpeakerOverride(String(name), null)">
                  ✕
                </n-button>
              </div>
              <div class="tts-multi-row">
                <n-input v-model:value="newOverrideName" size="tiny" placeholder="角色名，如：纳兰嫣然" @keyup.enter="addSpeakerOverride" />
                <n-button size="tiny" @click="addSpeakerOverride">
                  指定
                </n-button>
              </div>
            </template>
            <p class="tts-multi-hint">旁白使用主语音；引号内对话按说话人自动分声，仅在线语音可用</p>
          </div>
        </n-popover>
      </div>
    </template>

    <!-- 音乐模式 -->
    <template v-else>
      <div class="fp-left" @click="emit('expand')">
        <div class="fp-cover">
          <img v-if="hasCurrent && footerCover" :src="footerCover" />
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
        <button class="ctrl-play" @click="player.togglePlay()" :disabled="!hasCurrent" :aria-label="isPlaying ? '暂停' : '播放'">
          <MorphIcon
            :icon="isPlaying ? PAUSE_ICON_D : PLAY_ICON_D"
            :size="18"
            :stroke-width="2"
            spring="snappy"
            reduced-motion="user"
          />
        </button>
        <n-button quaternary circle size="small" @click="player.next()" :disabled="!hasCurrent">
          <template #icon><n-icon size="18"><PlaySkipForwardOutline /></n-icon></template>
        </n-button>
      </div>

      <div class="fp-progress">
        <span class="fp-time">{{ fmtTime(musicStore.currentTime) }}</span>
        <n-slider
          class="fp-slider"
          :value="progressPercent"
          :tooltip="false"
          :disabled="!hasCurrent"
          @update:value="handleProgressChange"
          :style="{ width: '120px' }"
        />
        <span class="fp-time">{{ fmtTime(musicStore.duration) }}</span>
      </div>

      <div class="fp-right">
        <n-select
          v-model:value="qualityValue"
          :options="qualityOptions"
          size="tiny"
          class="fp-quality"
          :title="'音质'"
        />
        <button class="fp-rate-btn" :class="{ active: player.engine.playbackRate.value !== 1 }" @click="cycleMusicRate" title="播放倍速">
          {{ rateLabel }}
        </button>
        <n-popover trigger="click" placement="top">
          <template #trigger>
            <n-button quaternary circle size="small" :class="{ 'fp-active': sleepRemaining !== 0 }" :title="'睡眠定时器'">
              <template #icon><n-icon size="16"><MoonOutline /></n-icon></template>
            </n-button>
          </template>
          <div class="sleep-menu">
            <div class="sleep-menu-title">睡眠定时器{{ sleepLabel ? ' · ' + sleepLabel : '' }}</div>
            <button v-for="opt in SLEEP_OPTIONS" :key="opt" class="sleep-opt" :class="{ active: sleepRemaining === opt }" @click="setSleepTimer(opt)">
              {{ opt === 0 ? '关闭' : opt === -1 ? '播完本曲' : opt + ' 分钟' }}
            </button>
          </div>
        </n-popover>
        <n-button quaternary circle size="small" :class="{ 'fp-active': desktopLyricOn }" @click="toggleDesktopLyric" title="桌面歌词">
          <template #icon><n-icon size="16"><DesktopOutline /></n-icon></template>
        </n-button>
        <n-popover trigger="click" placement="top" :width="320" v-model:show="showQueue">
          <template #trigger>
            <n-button quaternary circle size="small" :title="'播放队列 · ' + musicStore.playlist.length + ' 首'">
              <template #icon><n-icon size="16"><QueueIcon /></n-icon></template>
            </n-button>
          </template>
          <div class="queue-panel">
            <div class="queue-header">
              <span>播放队列 · {{ musicStore.playlist.length }} 首</span>
              <n-popconfirm v-if="musicStore.playlist.length" @positive-click="clearQueue">
                <template #trigger>
                  <n-button quaternary size="tiny" type="error">清空</n-button>
                </template>
                确定清空整个播放队列？
              </n-popconfirm>
            </div>
            <div class="queue-list" ref="queueListRef">
              <div
                v-for="(song, idx) in musicStore.playlist"
                :key="`${song.source}:${song.id}`"
                class="queue-item"
                :class="{ active: song.id === musicStore.currentSong?.id && song.source === musicStore.currentSong?.source }"
                @click="playFromQueue(idx)"
              >
                <span class="queue-idx">{{ idx + 1 }}</span>
                <span class="queue-title">{{ song.title }}</span>
                <span class="queue-artist">{{ song.artist }}</span>
                <n-button
                  quaternary circle size="tiny"
                  class="queue-remove"
                  title="从队列移除"
                  aria-label="从队列移除"
                  @click.stop="removeFromQueueByIdx(idx)"
                >
                  <template #icon><n-icon size="12"><CloseOutline /></n-icon></template>
                </n-button>
              </div>
              <div v-if="!musicStore.playlist.length" class="queue-empty">队列为空</div>
            </div>
          </div>
        </n-popover>
        <n-popover trigger="click" placement="top">
          <template #trigger>
            <n-button quaternary circle size="small" :title="isMuted ? '取消静音' : '静音'">
              <template #icon>
                <MorphIcon
                  :icon="isMuted ? VOLUME_MUTE_D : VOLUME_HIGH_D"
                  :size="16"
                  :stroke-width="2"
                  spring="snappy"
                  reduced-motion="user"
                />
              </template>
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
.fp-cover { width: 42px; height: 42px; border-radius: var(--radius-sm); background: var(--bg-elevated); overflow: hidden; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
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
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent),
    0 2px 8px color-mix(in oklab, var(--accent) 22%, transparent);
  transition: transform 0.15s;
}
.ctrl-play:hover { transform: scale(1.08); }
.ctrl-play:disabled { opacity: 0.4; cursor: not-allowed; }

.fp-progress { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.fp-time { font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 38px; }

/* ── n-slider 填充轨道：跟 Player.vue 进度条保持同一种 inset 高光 + tinted shadow 路线 ── */
.fp-slider :deep(.n-slider-fill) {
  background: var(--accent);
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 25%, transparent);
}
.fp-slider :deep(.n-slider-handle-wrapper) { box-shadow: none; }
.fp-slider :deep(.n-slider-handle-wrapper:hover .n-slider-handle),
.fp-slider :deep(.n-slider-handle-wrapper:active .n-slider-handle) {
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--accent) 25%, transparent);
}
.fp-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.fp-quality { width: 68px; }
.fp-rate-btn {
  background: none; border: none; cursor: pointer;
  font-size: 11px; font-variant-numeric: tabular-nums;
  color: var(--text-muted); padding: 2px 6px; border-radius: var(--radius-xs);
  transition: color 0.14s, background 0.14s; white-space: nowrap;
  min-width: 30px;
}
.fp-rate-btn:hover { color: var(--text-primary); background: var(--bg-hover); }
.fp-rate-btn.active { color: var(--accent); font-weight: 600; }
.fp-active :deep(.n-icon) { color: var(--accent); }

/* 队列面板 */
.queue-panel { max-height: 360px; display: flex; flex-direction: column; }
.queue-header { font-size: 13px; font-weight: 600; padding-bottom: 8px; margin-bottom: 4px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; }
/* position: relative 让 .queue-item 的 offsetTop 相对列表本身（teleport 后 offsetParent 链不可控） */
.queue-list { overflow-y: auto; position: relative; }
.queue-item {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 8px; border-radius: var(--radius-sm); cursor: pointer;
  transition: background 0.12s;
}
.queue-item:hover { background: var(--bg-hover); }
.queue-item.active { background: var(--accent-bg); }
.queue-item.active .queue-title { color: var(--accent); }
.queue-idx { width: 22px; text-align: center; font-size: 11px; color: var(--text-muted); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.queue-title { flex: 1; min-width: 0; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.queue-artist { font-size: 11px; color: var(--text-muted); white-space: nowrap; flex-shrink: 0; }
.queue-remove { opacity: 0; transition: opacity 0.12s; flex-shrink: 0; }
.queue-item:hover .queue-remove { opacity: 1; }
.queue-empty { padding: 24px; text-align: center; color: var(--text-muted); font-size: 13px; }

/* 睡眠定时器菜单 */
.sleep-menu { display: flex; flex-direction: column; gap: 2px; min-width: 140px; }
.sleep-menu-title { font-size: 12px; font-weight: 600; color: var(--text-muted); padding-bottom: 6px; margin-bottom: 2px; border-bottom: 1px solid var(--border); }
.sleep-opt {
  background: none; border: none; cursor: pointer;
  text-align: left; padding: 6px 10px; border-radius: var(--radius-sm);
  font-size: 13px; color: var(--text-primary);
  transition: background 0.12s;
}
.sleep-opt:hover { background: var(--bg-hover); }
.sleep-opt.active { color: var(--accent); font-weight: 600; }

/* ── 听书模式 ── */
.fp-progress--tts { flex: 1; min-width: 120px; max-width: 340px; justify-content: center; }
.tts-track { flex: 1; min-width: 60px; height: 4px; border-radius: 999px; background: var(--bg-hover); overflow: hidden; }
.tts-track-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 25%, transparent);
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
.tts-rate--active { color: var(--accent); border-color: var(--accent); }
.tts-rate--active .tts-rate-label { color: var(--accent); }
.tts-rate-label { font-size: 11px; color: var(--text-muted); }
.tts-rate b { font-weight: 600; font-variant-numeric: tabular-nums; }
.tts-engine { width: 84px; }
.tts-voice { width: 150px; }

/* 分声听书弹层 */
.tts-multi-pop { display: flex; flex-direction: column; gap: 8px; min-width: 240px; }
.tts-multi-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
.tts-multi-select { width: 150px; }
.tts-multi-kind { width: 64px; flex-shrink: 0; }
.tts-multi-name { min-width: 0; max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tts-multi-section { font-size: 11px; color: var(--text-muted); border-top: 1px solid var(--border); padding-top: 8px; }
.tts-multi-hint { margin: 0; font-size: 11px; color: var(--text-muted); max-width: 240px; }
</style>
