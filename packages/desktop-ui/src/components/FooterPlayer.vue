<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NIcon, NButton, NSlider, NPopover, NSelect, NPopconfirm } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  ChevronUpOutline,
  CloseOutline,
  List as QueueIcon, MoonOutline,
  DesktopOutline,
} from '@vicons/ionicons5'
import { useMusicStore, PLAY_MODE_LABEL, QUALITY_LABEL, isSameSong, type PlayMode, type MusicQuality, type MusicSong } from '@zplayer/shared/music'
import { useNovelTtsGlobal } from '@zplayer/shared/novel'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useFetchImage } from '@/composables/useFetchImage'
import { useMusicRate } from '@/composables/useMusicRate'
import { getDesktopPlatform } from '@/platform/current'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { MorphIcon } from 'morphicons/vue'
import TtsFooterPanel from './tts/TtsFooterPanel.vue'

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
const VOLUME_MUTE_D = 'M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 1 11 19.298zM16.5 9.5l5 5M21.5 9.5l-5 5'

const musicStore = useMusicStore()
const { src: footerCover } = useFetchImage(() => musicStore.currentSong?.cover || '')
const player = useMusicPlayer()

/** 队列条目当前曲高亮（身份键统一走 isSameSong） */
function isActiveSong(song: MusicSong): boolean {
  const cur = musicStore.currentSong
  return !!cur && isSameSong(cur, song)
}

const emit = defineEmits<{ expand: [] }>()

// ── 听书接管：底栏切换为 TTS 控制室（整段交互在 components/tts/TtsFooterPanel.vue）──
const tts = useNovelTtsGlobal()
const ttsActive = computed(() => tts.isActive.value || tts.hasSession.value)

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
  // P5.1 审核 P1：两 capability 任一为真即可（上一版 !a||!b 写反=两者皆真才放行，Tauri 下死）
  if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)) return
  desktopLyricOn.value = await getDesktopPlatform().legacy.invoke<boolean>('lyric-window:toggle')
  player.desktopLyric?.syncVisibility?.()
}

// P0-5: 睡眠定时器 —— 状态与到点动作收编进 useMusicPlayer 门面（setSleepTimer，
// 到点走 stopForSleep 真停引擎 + MediaSession 同步），组件只读 sleepRemaining 做展示。
const SLEEP_OPTIONS = [0, 15, 30, 45, 60, -1]
const sleepLabel = computed(() => {
  if (player.sleepRemaining.value === -1) return '本曲后'
  if (player.sleepRemaining.value > 0) return player.sleepRemaining.value + 'min'
  return ''
})
function setSleepTimer(minutes: number) {
  player.setSleepTimer(minutes === 0 ? null : minutes)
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


// 音量状态一律读 user 因子（store）：engine 输出 = store²，且暂停淡出后引擎音量为 0——
// 按引擎读会把「暂停」误判成「静音」，恢复路径还会把输出值写回 store 造成平方塌缩（终审 1/3/4）
const isMuted = computed(() => player.musicStore.volume === 0)
let lastVolume = 1
function toggleMute() {
  const vol = player.musicStore.volume
  if (vol > 0) { lastVolume = vol; player.setVolume(0) }
  else player.setVolume(lastVolume)
}
</script>

<template>
  <!-- 听书接管：TTS 控制室整体在 components/tts/TtsFooterPanel.vue（根节点同款 .footer-player） -->
  <TtsFooterPanel v-if="ttsActive" />

  <!-- 音乐模式 -->
  <div v-else class="footer-player -no-drag">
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
          <n-button quaternary circle size="small" :class="{ 'fp-active': player.sleepRemaining.value !== 0 }" :title="'睡眠定时器'">
            <template #icon><n-icon size="16"><MoonOutline /></n-icon></template>
          </n-button>
        </template>
        <div class="sleep-menu">
          <div class="sleep-menu-title">睡眠定时器{{ sleepLabel ? ' · ' + sleepLabel : '' }}</div>
          <button v-for="opt in SLEEP_OPTIONS" :key="opt" class="sleep-opt" :class="{ active: player.sleepRemaining.value === opt }" @click="setSleepTimer(opt)">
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
              :class="{ active: isActiveSong(song) }"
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
        <n-slider :value="player.musicStore.volume * 100" @update:value="(v: number) => player.setVolume(v / 100)" :style="{ width: '120px', height: '20px' }" />
      </n-popover>
      <n-button quaternary circle size="small" @click="emit('expand')" title="展开播放器">
        <template #icon><n-icon size="16"><ChevronUpOutline /></n-icon></template>
      </n-button>
    </div>
  </div>
</template>

<style scoped>
/* ── 与 TtsFooterPanel 共用的底栏布局样式（拆分副本，改动需两处同步）── */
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
</style>
