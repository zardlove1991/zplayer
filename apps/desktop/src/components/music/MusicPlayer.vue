<script setup lang="ts">
import { computed, watch, ref, onMounted, onUnmounted } from 'vue'
import { NIcon, NButton, NModal, NInput, NDropdown } from 'naive-ui'
import {
  PlaySkipForwardOutline, PlaySkipBackOutline,
  ShuffleOutline, RepeatOutline, ListOutline,
  Heart, HeartOutline, ChevronDownOutline, DownloadOutline, CheckmarkCircle, CloudDownloadOutline,
  AddCircleOutline, VideocamOutline, SwapHorizontalOutline,
} from '@vicons/ionicons5'
import { MorphIcon } from 'morphicons/vue'
import { useMusicStore, useMusicFavoriteStore, useMusicPlaylistStore, MAX_PLAYLISTS, PLAY_MODE_LABEL, findActiveLyricIndex, buildWordLines, QUALITY_LABEL, getMusicAdapter, BUILTIN_MUSIC_SOURCES, LYRIC_FALLBACK_PRIORITY, type PlayMode, type WordLyricLine, type MusicQuality, type MusicSong } from '@zplayer/shared/music'
import { NSelect } from 'naive-ui'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useFetchImage } from '@/composables/useFetchImage'
import { useMusicRate } from '@/composables/useMusicRate'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong, removeDownloadedSong } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import VinylCover from './VinylCover.vue'
import AlbumFlowBackground from './AlbumFlowBackground.vue'
import MvPlayerModal from './MvPlayerModal.vue'

const show = defineModel<boolean>('show', { default: false })
const musicStore = useMusicStore()
const favoriteStore = useMusicFavoriteStore()
const playlistStore = useMusicPlaylistStore()
const player = useMusicPlayer()
const downloadStore = useMusicDownloadStore()

const lyricsRef = ref<HTMLElement | null>(null)
const progressRef = ref<HTMLElement | null>(null)
const isDragging = ref(false)
const albumColor = ref('#c8a87c')
const coverVisible = ref(false)
const lyricLoading = ref(false)
const showMv = ref(false)
const hasMv = computed(() => !!musicStore.currentSong?.mvId && !musicStore.currentSong?.isCollection)

// ── 手动换源 ──
const swapping = ref(false)
const swapSourceOptions = computed(() => {
  const cur = musicStore.currentSong
  if (!cur) return []
  return BUILTIN_MUSIC_SOURCES
    .filter(src => src !== cur.source)
    .map(src => ({
      label: getMusicAdapter(src)?.getDisplayName() || src,
      key: src,
      disabled: !getMusicAdapter(src),
    }))
})

async function handleSwapSource(key: string | number) {
  if (swapping.value) return
  swapping.value = true
  try {
    const res = await player.switchToSource(String(key))
    const name = getMusicAdapter(String(key))?.getDisplayName() || String(key)
    if (res === 'ok') showToast({ title: `已切换到${name}`, icon: 'success' })
    else if (res === 'nomatch') showToast({ title: `${name} 未找到同名歌曲`, icon: 'warning' })
    else if (res === 'same') showToast({ title: '当前就是该源', icon: 'info' })
    else showToast({ title: '换源失败', icon: 'error' })
  }
  finally {
    swapping.value = false
  }
}

// ── 计算属性 ──
const isFav = computed(() => {
  const s = musicStore.currentSong
  return s ? favoriteStore.isFavorite(s.id, s.source) : false
})
/** 逐字行：YRC 优先，行级推算降级；翻译已并入 wordLines（line.translation） */
const wordLines = computed<WordLyricLine[]>(() =>
  buildWordLines(musicStore.lyricText, musicStore.lyricTranslation, musicStore.wordLyricYrc))

/** 该行第 wi 个词在 t 时刻是否已唱（行级推算词同样适用） */
function isWordSung(line: WordLyricLine, wi: number, t: number): boolean {
  if (wi < line.words.length - 1)
    return t >= line.words[wi].start
  return t >= line.words[wi].start || t >= line.end // 末词以行推进兜底
}
const activeIdx = computed(() => findActiveLyricIndex(wordLines.value, musicStore.currentTime + musicStore.lyricOffset))
const { src: coverSrc } = useFetchImage(() => musicStore.currentSong?.cover || '')
const hasSong = computed(() => !!musicStore.currentSong)

// 下载状态
const currentDownload = computed(() => {
  const song = musicStore.currentSong
  if (!song) return null
  return downloadStore.getActive(song) || null
})
const isCurrentDownloaded = computed(() => {
  const song = musicStore.currentSong
  if (!song) return false
  return downloadStore.isDownloaded(song)
})
const downloadProgress = computed(() => {
  const a = currentDownload.value
  if (!a) return 0
  return Math.round(a.progress * 100)
})

type PlaylistOption = { label: string, key: string } | { type: 'divider', key: string }
const playlistOptions = computed<PlaylistOption[]>(() => {
  const options: PlaylistOption[] = playlistStore.playlists.map(pl => ({
    label: `${pl.name} · ${pl.songs.length} 首`,
    key: `pl:${pl.id}`,
  }))
  if (options.length) options.push({ type: 'divider', key: 'pl-divider' })
  options.push({ label: '＋ 新建歌单并加入', key: '__new__' })
  return options
})
const showPlaylistCreate = ref(false)
const newPlaylistName = ref('')

async function handleDownloadCurrent() {
  const song = musicStore.currentSong
  if (!song) return
  await downloadSong(song, musicStore.preferredQuality)
}

async function handleRemoveDownloadCurrent() {
  const song = musicStore.currentSong
  if (!song) return
  await removeDownloadedSong(song)
  showToast({ title: '已删除本地文件', icon: 'info' })
}

function handlePlaylistSelect(key: string | number) {
  if (!musicStore.currentSong) return
  if (key === '__new__') {
    newPlaylistName.value = ''
    showPlaylistCreate.value = true
    return
  }
  addToPlaylist(String(key).slice(3))
}

function addToPlaylist(id: string) {
  const song = musicStore.currentSong
  if (!song) return
  const pl = playlistStore.getPlaylist(id)
  if (!pl) return
  const result = playlistStore.addSong(id, song)
  if (result === 'exists') showToast({ title: `已在歌单「${pl.name}」中`, icon: 'warning' })
  else if (result === 'full') showToast({ title: `歌单「${pl.name}」已满`, icon: 'warning' })
  else {
    showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
    scheduleDataSync()
  }
}

function createPlaylistAndAdd() {
  const song = musicStore.currentSong
  const name = newPlaylistName.value.trim()
  if (!song || !name) {
    showToast({ title: '请输入歌单名称', icon: 'warning' })
    return
  }
  const id = playlistStore.create(name)
  if (!id) {
    showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
    showPlaylistCreate.value = false
    return
  }
  playlistStore.addSong(id, song)
  showPlaylistCreate.value = false
  scheduleDataSync()
  showToast({ title: `已创建歌单并加入「${song.title || '未知歌曲'}」`, icon: 'success' })
}

// 播放倍速
const { rateLabel, cycleMusicRate } = useMusicRate()

// ▶ ↔ ⏸ 切换的 MorphIcon d 字符串（lucide stroke 风格，与 FooterPlayer 保持一致）。
// 原版用 fill=currentColor 实心填充——morphicons 强制 fill="none"，所以这里改用
// 同款 lucide 单 path 三角形 + 双竖线，视觉上仍能清楚区分播放/暂停。
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

const modeIcon = computed(() => {
  const m: Record<PlayMode, any> = { sequence: ListOutline, 'repeat-one': RepeatOutline, shuffle: ShuffleOutline }
  return m[musicStore.playMode] || ListOutline
})
const progressPct = computed(() =>
  musicStore.duration ? (musicStore.currentTime / musicStore.duration) * 100 : 0,
)

// ── 歌词手动搜索 ──
const showLyricSearch = ref(false)
const lyricSearchKeyword = ref('')
const lyricSearchResults = ref<Array<{ source: string, song: MusicSong, loading: boolean }>>([])
const lyricSearching = ref(false)

function openLyricSearch() {
  if (!musicStore.currentSong) return
  // 预填当前歌名 + 歌手
  const song = musicStore.currentSong
  const artist = (song.artist || '').split(/[,/，、&]/)[0].trim()
  lyricSearchKeyword.value = artist ? `${song.title} ${artist}` : song.title
  lyricSearchResults.value = []
  showLyricSearch.value = true
  doLyricSearch()
}

async function doLyricSearch() {
  const kw = lyricSearchKeyword.value.trim()
  if (!kw) { lyricSearchResults.value = []; return }
  lyricSearching.value = true
  try {
    const adapters = LYRIC_FALLBACK_PRIORITY
      .map(src => getMusicAdapter(src))
      .filter((ad): ad is NonNullable<typeof ad> => !!ad)
    const results: Array<{ source: string, song: MusicSong, loading: boolean }> = []
    for (const ad of adapters) {
      try {
        const songs = await ad.search(kw)
        for (const s of songs.slice(0, 3))
          results.push({ source: ad.source, song: s, loading: false })
      } catch {}
    }
    lyricSearchResults.value = results
  } catch {
    lyricSearchResults.value = []
  } finally {
    lyricSearching.value = false
  }
}

async function applyLyricFromSource(item: { source: string, song: MusicSong, loading: boolean }) {
  const ad = getMusicAdapter(item.source)
  if (!ad) return
  item.loading = true
  try {
    const lyric = await ad.getLyrics(item.song.id)
    if (lyric.rawLrc) {
      musicStore.setLyric(lyric.rawLrc, lyric.translation, lyric.yrc)
      showLyricSearch.value = false
    }
  } catch {}
  finally { item.loading = false }
}

let _lyricDebounce: ReturnType<typeof setTimeout> | null = null
function onLyricSearchInput() {
  if (_lyricDebounce) clearTimeout(_lyricDebounce)
  _lyricDebounce = setTimeout(doLyricSearch, 500)
}

// ── 音质选择 ──
const qualityOptions = Object.entries(QUALITY_LABEL).map(([value, label]) => ({ value, label }))
const qualityValue = computed({
  get: () => musicStore.preferredQuality,
  set: (v: MusicQuality) => musicStore.setPreferredQuality(v),
})

// ── 歌词空态手动重试（多源兜底后仍无歌词时点击再试）──
function retryLyrics() {
  if (lyricLoading.value) return
  const s = musicStore.currentSong
  if (s) player.loadLyrics(s)
}

// ── 全屏打开时歌词为空 → 自动多源获取（走 10 分钟缓存；手动点击才 force）──
watch(show, (v) => {
  if (v && !wordLines.value.length && musicStore.currentSong) {
    lyricLoading.value = true
    player.loadLyrics(musicStore.currentSong, false).finally(() => { lyricLoading.value = false })
  }
}, { immediate: true })

// ── 封面取色 ──
function extractColor(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onerror = () => { coverVisible.value = true }
  img.src = url
  img.onload = () => {
    coverVisible.value = true
    try {
      const c = document.createElement('canvas')
      const ctx = c.getContext('2d')
      if (!ctx) return
      c.width = c.height = 80
      ctx.drawImage(img, 0, 0, 80, 80)
      const d = ctx.getImageData(0, 0, 80, 80).data
      const bins: Record<string, number> = {}
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 100) continue
        const r = Math.round(d[i] / 40) * 40
        const g = Math.round(d[i + 1] / 40) * 40
        const b = Math.round(d[i + 2] / 40) * 40
        const k = `${r},${g},${b}`
        bins[k] = (bins[k] || 0) + 1
      }
      let max = 0, best = '200,168,124'
      for (const [k, v] of Object.entries(bins)) {
        if (v > max) { max = v; best = k }
      }
      albumColor.value = `rgb(${best})`
    }
    catch { /* CORS tainted */ }
  }
}
watch(coverSrc, (s) => {
  coverVisible.value = false
  if (s) extractColor(s)
  else coverVisible.value = true // 无封面：直接显示，VinylCover 有取色标签兜底
}, { immediate: true })

// ── 歌词滚动 ──
watch(activeIdx, (i) => {
  // 只滚动歌词容器自身，绝不触发祖先滚动（否则 room-body 连同封面一起滚走）
  const box = lyricsRef.value
  if (!box || i < 0) return
  const el = box.children[i] as HTMLElement | undefined
  if (!el) return
  const boxRect = box.getBoundingClientRect()
  const elRect = el.getBoundingClientRect()
  const target = (elRect.top - boxRect.top) + box.scrollTop - (box.clientHeight - elRect.height) / 2
  box.scrollTo({ top: Math.max(0, target), behavior: 'smooth' })
})

// ── 工具函数 ──
function fmt(t: number): string {
  if (!t || t <= 0 || !isFinite(t)) return '00:00'
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}
function toggleFav() { const s = musicStore.currentSong; if (s) favoriteStore.toggle(s) }

// ── 进度条拖拽 ──
function seekFromEvent(e: MouseEvent | TouchEvent) {
  if (!progressRef.value || !musicStore.duration) return
  const r = progressRef.value.getBoundingClientRect()
  const x = 'touches' in e ? e.touches[0].clientX : e.clientX
  player.seekTo(Math.max(0, Math.min(1, (x - r.left) / r.width)) * musicStore.duration)
}
function onProgressDown(e: MouseEvent | TouchEvent) {
  isDragging.value = true; seekFromEvent(e)
  document.addEventListener('mousemove', onProgressMove)
  document.addEventListener('mouseup', onProgressUp)
  document.addEventListener('touchmove', onProgressMove, { passive: false })
  document.addEventListener('touchend', onProgressUp)
}
function onProgressMove(e: MouseEvent | TouchEvent) { if (isDragging.value) seekFromEvent(e) }
function onProgressUp() {
  isDragging.value = false
  document.removeEventListener('mousemove', onProgressMove)
  document.removeEventListener('mouseup', onProgressUp)
  document.removeEventListener('touchmove', onProgressMove)
  document.removeEventListener('touchend', onProgressUp)
}

// ── 键盘 ──
// 只处理 Escape。Space / ←→ 与全局快捷键 useMusicShortcuts（2026-10 起挂载在
// App.vue 常驻，不随底栏组件生死；此前挂 FooterPlayer 时有「FooterPlayer 卸载 =
// 快捷键全灭」的坑）重复：全屏页开着的两个 handler 各 toggle 一次 = 按空格播/暂停
// 连切抵消，表现为"空格暂停失效"。且这里没有输入框聚焦守卫，歌词搜索框打空格
// 也会误触发。统一让全局快捷键处理（自带 input/textarea/媒体焦点守卫）。
// 防线保持：本组件永远不要重新注册 Space / 方向键处理。
function onKey(e: KeyboardEvent) {
  if (!show.value) return
  if (e.key === 'Escape') show.value = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="room">
      <div v-if="show" class="room" :style="{ '--lyric-fs': musicStore.lyricFontSize + 'px' }">
        <!-- 深空背景 + Apple Music 式封面流体 -->
        <div class="room-sky" />
        <AlbumFlowBackground class="room-flow" :src="coverSrc || ''" :fallback="albumColor" />
        <div class="room-scrim" />

        <!-- ── 顶栏 ── -->
        <header class="room-top">
          <button class="room-back" @click="show = false" aria-label="关闭">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
          <div class="room-top-mid" v-if="hasSong">
            <n-select
              v-model:value="qualityValue"
              :options="qualityOptions"
              size="tiny"
              class="room-quality-select"
              :title="'音质'"
            />
            <span class="room-source">{{ musicStore.currentSong?.source?.toUpperCase() }}</span>
            <button
              class="room-rate-btn"
              :class="{ active: player.engine.playbackRate.value !== 1 }"
              @click="cycleMusicRate"
              title="播放倍速"
            >{{ rateLabel }}</button>
            <button
              v-if="currentDownload && currentDownload.status === 'downloading'"
              class="room-download-btn downloading"
              :title="`下载中 ${downloadProgress}%`"
            >{{ downloadProgress }}%</button>
            <button
              v-else-if="currentDownload && currentDownload.status === 'failed'"
              class="room-download-btn failed"
              @click="handleDownloadCurrent"
              title="下载失败，点击重试"
            ><n-icon size="16"><CloudDownloadOutline /></n-icon></button>
            <button
              v-else-if="!isCurrentDownloaded"
              class="room-download-btn"
              @click="handleDownloadCurrent"
              title="下载"
            ><n-icon size="16"><DownloadOutline /></n-icon></button>
            <button
              v-else
              class="room-download-btn done"
              @click="handleRemoveDownloadCurrent"
              title="已下载，点击删除本地文件"
            ><n-icon size="16"><CheckmarkCircle /></n-icon></button>
            <n-dropdown
              v-if="hasSong && !musicStore.currentSong?.isCollection"
              trigger="click"
              :options="playlistOptions"
              @select="handlePlaylistSelect"
            >
              <button class="room-download-btn" title="加入歌单">
                <n-icon size="16"><AddCircleOutline /></n-icon>
              </button>
            </n-dropdown>
            <button
              v-if="hasMv"
              class="room-download-btn"
              @click="showMv = true"
              title="看 MV"
            ><n-icon size="16"><VideocamOutline /></n-icon></button>
            <n-dropdown
              v-if="hasSong && !musicStore.currentSong?.isCollection"
              trigger="click"
              :options="swapSourceOptions"
              @select="handleSwapSource"
            >
              <button class="room-download-btn" :class="{ swapping }" title="手动换源">
                <n-icon size="16"><SwapHorizontalOutline /></n-icon>
              </button>
            </n-dropdown>
            <!-- 歌词字号 -->
            <span class="room-font-controls">
              <button class="room-font-btn" @click="musicStore.setLyricFontSize(musicStore.lyricFontSize - 1)" title="歌词字号-">A-</button>
              <button class="room-font-btn" @click="musicStore.setLyricFontSize(musicStore.lyricFontSize + 1)" title="歌词字号+">A+</button>
            </span>
            <!-- 歌词 3D 倾斜展示开关（剪映「3D倾斜歌词」风格） -->
            <span class="room-font-controls">
              <button
                class="room-font-btn room-3d-btn"
                :class="{ active: musicStore.lyric3dTilt }"
                @click="musicStore.setLyric3dTilt(!musicStore.lyric3dTilt)"
                :title="musicStore.lyric3dTilt ? '3D 倾斜歌词 · 已开启，点击关闭' : '3D 倾斜歌词 · 点击开启'"
              >3D</button>
            </span>
            <!-- 音量均衡（netease gain/peak 响度归一）开关：watch 管线同步进控制器 -->
            <span class="room-font-controls">
              <button
                class="room-font-btn"
                :class="{ active: musicStore.normalizeVolume }"
                @click="musicStore.setNormalizeVolume(!musicStore.normalizeVolume)"
                :title="musicStore.normalizeVolume ? '音量均衡 · 已开启（响度归一）' : '音量均衡 · 点击开启'"
              >均衡</button>
            </span>
            <span class="room-font-controls">
              <button class="room-font-btn" @click="musicStore.setLyricOffset(musicStore.lyricOffset - 0.5)" title="歌词提前 0.5s">−</button>
              <span class="room-offset-val" :class="{ show: musicStore.lyricOffset !== 0 }">{{ musicStore.lyricOffset > 0 ? '+' : '' }}{{ musicStore.lyricOffset }}s</span>
              <button class="room-font-btn" @click="musicStore.setLyricOffset(musicStore.lyricOffset + 0.5)" title="歌词延后 0.5s">+</button>
            </span>
          </div>
          <div style="width:36px" />
        </header>

        <!-- ── 主体：封面 + 歌词 ── -->
        <main class="room-body">
          <!-- 封面：像被暖灯照亮的文物 -->
          <section class="room-cover-stage">
            <div class="room-cover-glow" :style="{ '--glow': albumColor }" />
            <div class="room-cover-frame" :class="{ visible: coverVisible }">
              <VinylCover
                :src="coverSrc"
                :alt="musicStore.currentSong?.title || ''"
                :is-playing="!!musicStore.playing"
                :tint="albumColor"
              />
            </div>
            <!-- 封面上方微光 -->
            <div class="room-spotlight" :style="{ '--glow': albumColor }" />
          </section>

          <!-- 右侧：歌曲信息 + 歌词 -->
          <section class="room-lyric-col">
            <!-- 歌曲标题 -->
            <div class="room-song-meta">
              <h1 class="room-title" :class="{ empty: !hasSong }">
                {{ hasSong ? musicStore.currentSong?.title : '准备聆听' }}
              </h1>
              <p class="room-artist" v-if="hasSong && musicStore.currentSong?.artist">
                {{ musicStore.currentSong.artist }}
              </p>
            </div>

            <!-- 歌词 -->
            <div class="room-lyric-box" :class="{ tilt3d: musicStore.lyric3dTilt }" ref="lyricsRef">
              <div v-if="!wordLines.length" class="room-lyric-empty">
                <span v-if="hasSong && lyricLoading">正在获取歌词…</span>
                <template v-else-if="hasSong">
                  <span class="room-lyric-empty-main clickable" @click="retryLyrics">暂无歌词 · 点击重新获取</span>
                  <span class="room-lyric-empty-sub clickable" @click="openLyricSearch">手动搜索歌词</span>
                </template>
              </div>
              <div
                v-for="(line, i) in wordLines"
                :key="i"
                class="room-lyric-item"
                :class="{ on: i === activeIdx }"
                :style="{ '--d': Math.min(Math.abs(i - activeIdx), 12) }"
                @click="player.seekTo(line.time)"
              >
                <!-- active±1 词级渲染，其余整行单节点；翻译随行（wordLines 已并入） -->
                <p v-if="Math.abs(i - activeIdx) <= 1" class="room-lyric-line" :class="{ on: i === activeIdx }">
                  <span
                    v-for="(w, wi) in line.words"
                    :key="wi"
                    class="lyric-word"
                    :class="{ sung: i < activeIdx || (i === activeIdx && isWordSung(line, wi, musicStore.currentTime + musicStore.lyricOffset)) }"
                  >{{ w.text }}</span>
                </p>
                <p v-else class="room-lyric-line" :class="{ on: i === activeIdx }">{{ line.text }}</p>
                <p
                  v-if="line.translation"
                  class="room-lyric-trans"
                  :class="{ on: i === activeIdx }"
                >{{ line.translation }}</p>
              </div>
            </div>
          </section>
        </main>

        <!-- ── 底部控制 ── -->
        <footer class="room-ctrl">
          <!-- 进度条（细金线） -->
          <div class="room-progress-row">
            <time class="room-time">{{ fmt(musicStore.currentTime) }}</time>
            <div
              ref="progressRef"
              class="room-progress-track"
              @mousedown="onProgressDown"
              @touchstart.prevent="onProgressDown"
            >
              <div class="room-progress-thread" :style="{ width: progressPct + '%' }" />
              <div class="room-progress-knob" :style="{ left: progressPct + '%' }" />
            </div>
            <time class="room-time">{{ fmt(musicStore.duration) }}</time>
          </div>

          <!-- 按钮组 -->
          <div class="room-actions">
            <button class="room-aux" @click="toggleFav" :title="isFav ? '取消收藏' : '收藏'">
              <svg v-if="isFav" width="16" height="16" viewBox="0 0 24 24" :fill="albumColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
              <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
            </button>
            <button class="room-aux" @click="player.cyclePlayMode()" :title="PLAY_MODE_LABEL[musicStore.playMode]">
              <n-icon size="18"><component :is="modeIcon" /></n-icon>
            </button>
            <button class="room-aux" @click="player.prev()">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M19 20L9 12l10-8v16zM5 19V5"/></svg>
            </button>
            <button
              class="room-play"
              @click="player.togglePlay()"
              :aria-label="musicStore.playing ? '暂停' : '播放'"
            >
              <MorphIcon
                :icon="musicStore.playing ? PAUSE_ICON_D : PLAY_ICON_D"
                :size="20"
                :stroke-width="1.8"
                spring="snappy"
                reduced-motion="user"
              />
            </button>
            <button class="room-aux" @click="player.next()">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 4l10 8-10 8V4zM19 5v14"/></svg>
            </button>
          </div>
        </footer>
      </div>
    </Transition>
  </Teleport>

  <!-- 歌词手动搜索弹窗 -->
  <n-modal v-model:show="showLyricSearch" preset="card" title="搜索歌词" :style="{ maxWidth: '560px' }" class="lyric-search-modal">
    <n-input
      v-model:value="lyricSearchKeyword"
      placeholder="输入歌曲名 + 歌手"
      clearable
      class="lyric-search-input"
      @input="onLyricSearchInput"
      @keyup.enter="doLyricSearch"
    />
    <div class="lyric-search-results">
      <div v-if="lyricSearching" class="lyric-search-hint">搜索中…</div>
      <div v-else-if="!lyricSearchResults.length" class="lyric-search-hint">暂无结果</div>
      <div
        v-for="(item, i) in lyricSearchResults"
        :key="i"
        class="lyric-search-item"
        :class="{ loading: item.loading }"
        @click="applyLyricFromSource(item)"
      >
        <div class="lyric-search-item-meta">
          <span class="lyric-search-item-title">{{ item.song.title }}</span>
          <span class="lyric-search-item-sub">{{ item.song.artist }} · {{ item.source }}</span>
        </div>
        <span v-if="item.loading" class="lyric-search-item-loading">获取中…</span>
        <span v-else class="lyric-search-item-action">使用</span>
      </div>
    </div>
  </n-modal>

  <n-modal v-model:show="showPlaylistCreate" preset="dialog" title="新建歌单并加入" positive-text="创建并加入" negative-text="取消" @positive-click="createPlaylistAndAdd" @negative-click="showPlaylistCreate = false">
    <n-input v-model:value="newPlaylistName" placeholder="输入歌单名称" maxlength="30" clearable autofocus @keyup.enter="createPlaylistAndAdd" />
  </n-modal>

  <!-- MV 播放弹窗（当前歌有 MV 时顶栏入口） -->
  <MvPlayerModal
    v-if="musicStore.currentSong?.mvId"
    v-model:show="showMv"
    :song="musicStore.currentSong"
  />
</template>

<style scoped>
/* ═══════════════════════════════════════════
   MIDNIGHT LISTENING ROOM
   配色：深空黑背景 + Apple Music 式封面流体背景（spotlight/cover-glow 用 --glow）；
   交互控件（进度条/播放键/倍速等）统一跟随主题色 --accent
   ═══════════════════════════════════════════ */

/* ── 容器 ── */

.room {
  position: fixed; inset: 0; z-index: 9999;
  display: flex; flex-direction: column;
  overflow: hidden;
  background: #08080d;
  color: rgba(255,255,255,0.85);
  font-family: -apple-system, 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif;
  user-select: none; -webkit-user-select: none;
  /* 显式退出窗口拖拽区：App.vue 外壳 top-bar 的 -webkit-app-region: drag 是窗口级
     掩码（平铺 union/minus、无视 DOM 层叠），teleport 到 body 的全屏层顶栏恰好
     落进那 48px 条带时，按钮点击会被拖拽区整条吞掉（表现为“都点不动”）。 */
  -webkit-app-region: no-drag;
}

/* ── 深空背景 ── */
.room-sky {
  position: absolute; inset: 0;
  background:
    radial-gradient(ellipse 80% 60% at 50% 30%, rgba(25,20,35,1) 0%, transparent 70%),
    radial-gradient(ellipse 40% 50% at 20% 80%, rgba(15,15,30,1) 0%, transparent 60%),
    radial-gradient(ellipse 30% 40% at 80% 20%, rgba(20,15,25,1) 0%, transparent 50%),
    #08080d;
}

/* Apple Music 式封面流体背景（WebGL 画布，失败时透明由 .room-sky 兜底） */
.room-flow {
  position: absolute; inset: 0;
  z-index: 1;
  pointer-events: none;
}
/* 流体之上的暗色遮罩：顶部/底部压暗，保证顶栏、控件和歌词可读 */
.room-scrim {
  position: absolute; inset: 0;
  z-index: 1;
  background:
    linear-gradient(180deg, rgba(5,5,10,0.5) 0%, transparent 22%, transparent 60%, rgba(5,5,10,0.55) 100%),
    radial-gradient(ellipse 90% 70% at 50% 42%, transparent 35%, rgba(5,5,10,0.45) 100%);
  pointer-events: none;
}

/* ── 顶栏 ── */
.room-top {
  position: relative; z-index: 3;
  display: flex; align-items: center; justify-content: space-between;
  padding: clamp(10px, 2vh, 20px) clamp(20px, 3vw, 40px); flex-shrink: 0;
}
.room-back {
  width: 36px; height: 36px; border-radius: 50%;
  border: none; background: rgba(255,255,255,0.04);
  color: rgba(255,255,255,0.5); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.25s;
}
.room-back:hover { background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.85); }
.room-top-mid { display: flex; align-items: center; gap: 10px; }
.room-quality-select { width: 72px; }
.room-quality-select :deep(.n-base-selection) { --n-border: 1px solid rgba(255,255,255,0.1) !important; }
.room-source {
  font-size: 10px; letter-spacing: 0.2em; opacity: 0.35; font-weight: 500;
  font-family: -apple-system, system-ui, sans-serif;
}
.room-download-btn {
  display: flex; align-items: center; justify-content: center;
  background: none; border: none; cursor: pointer;
  color: rgba(255, 255, 255, 0.5);
  transition: color 0.15s, opacity 0.15s;
  padding: 4px;
  min-width: 28px;
}
.room-download-btn.swapping { opacity: 0.5; pointer-events: none; }
.room-download-btn.swapping svg { animation: swap-spin 0.9s linear infinite; }
@keyframes swap-spin { to { transform: rotate(360deg); } }
.room-download-btn:hover { color: rgba(255, 255, 255, 0.9); }
.room-download-btn.downloading {
  font-size: 11px; font-variant-numeric: tabular-nums; cursor: default;
  color: var(--accent, #c8a87c);
}
.room-download-btn.failed { color: rgba(255, 100, 100, 0.7); }
.room-download-btn.done { color: var(--accent, #c8a87c); }
.room-rate-btn {
  background: none; border: none; cursor: pointer;
  font-size: 11px; font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.5); padding: 2px 6px;
  transition: color 0.15s; white-space: nowrap;
}
.room-rate-btn:hover { color: rgba(255, 255, 255, 0.9); }
.room-rate-btn.active { color: var(--accent, #c8a87c); font-weight: 600; }
.room-font-controls { display: flex; gap: 2px; }
.room-font-btn {
  background: none; border: none; cursor: pointer;
  font-size: 11px; color: rgba(255, 255, 255, 0.4);
  padding: 2px 4px; transition: color 0.15s;
}
.room-font-btn:hover { color: rgba(255, 255, 255, 0.9); }
.room-font-btn.active { color: var(--accent, #c8a87c); font-weight: 600; }
.room-offset-val {
  font-size: 10px; color: rgba(255, 255, 255, 0.3);
  min-width: 30px; text-align: center; font-variant-numeric: tabular-nums;
}
.room-offset-val.show { color: var(--accent, #c8a87c); }

/* ── 主体：封面 + 歌词 ── */
.room-body {
  position: relative; z-index: 2;
  flex: 1; display: flex; align-items: center; justify-content: center;
  width: 100%; max-width: 1100px; margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 64px);
  min-height: 0; overflow: hidden;
  gap: clamp(32px, 5vw, 80px);
}

/* ── 封面舞台 ── */
.room-cover-stage { position: relative; flex-shrink: 0; }
.room-spotlight {
  position: absolute; top: -60px; left: 50%; transform: translateX(-50%);
  width: 200px; height: 100px;
  background: radial-gradient(ellipse at center, var(--glow, #c8a87c) 0%, transparent 70%);
  opacity: 0.08; pointer-events: none;
}
/* 取色氛围光：圆形晕染垫在唱片后面，不再用方形展台（会和圆盘叠出方块轮廓） */
.room-cover-glow {
  position: absolute; inset: -18%;
  background: radial-gradient(circle, var(--glow, #c8a87c) 0%, transparent 62%);
  opacity: 0.14; pointer-events: none;
  animation: cover-glow-breathe 10s ease-in-out infinite;
}
@keyframes cover-glow-breathe {
  0%, 100% { opacity: 0.1; }
  50% { opacity: 0.2; }
}
.room-cover-frame {
  position: relative;
  width: clamp(220px, 44vh, 400px); aspect-ratio: 1;
  opacity: 0; transition: opacity 0.6s ease;
}
.room-cover-frame.visible { opacity: 1; }
/* ── 歌曲元信息 ── */
.room-song-meta { margin-bottom: clamp(20px, 4vh, 44px); }
.room-title {
  font-size: clamp(20px, 2.6vh, 30px); font-weight: 400; line-height: 1.3; margin: 0;
  letter-spacing: 0.01em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
  transition: color 0.4s;
}
.room-title.empty { color: rgba(255,255,255,0.2); }
.room-artist {
  margin: 8px 0 0; font-size: clamp(12px, 1.4vh, 15px); opacity: 0.4; font-weight: 300;
  font-family: -apple-system, system-ui, sans-serif;
  letter-spacing: 0.04em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ── 歌词 ── */
.room-lyric-col { flex: 1; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; align-self: stretch; }
.room-lyric-box {
  flex: 1; min-height: 0;
  overflow-y: auto; scroll-behavior: smooth;
  overscroll-behavior: contain;
  mask-image: linear-gradient(180deg, transparent 0%, black 8%, black 92%, transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, black 8%, black 92%, transparent 100%);
  padding: 20px 0;
}
.room-lyric-box::-webkit-scrollbar { display: none; }
.room-lyric-empty { text-align: center; font-size: 14px; opacity: 0.2; letter-spacing: 0.2em; padding: 40px 0; }
.room-lyric-empty.clickable { cursor: pointer; opacity: 0.45; }
.room-lyric-empty-main { display: block; cursor: pointer; opacity: 0.45; }
.room-lyric-empty-main:hover { opacity: 0.8; }
.room-lyric-empty-sub { display: block; margin-top: 8px; font-size: 11px; opacity: 0.3; cursor: pointer; }
.room-lyric-empty-sub:hover { opacity: 0.6; }
.lyric-search-input { margin-bottom: 16px; }
.lyric-search-results { max-height: 320px; overflow-y: auto; }
.lyric-search-hint { text-align: center; color: var(--text-muted); padding: 24px 0; font-size: 13px; }
.lyric-search-item {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 12px; border-radius: 8px; cursor: pointer; transition: background 0.15s;
}
.lyric-search-item:hover { background: var(--bg-hover); }
.lyric-search-item.loading { opacity: 0.5; pointer-events: none; }
.lyric-search-item-meta { min-width: 0; }
.lyric-search-item-title { display: block; font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lyric-search-item-sub { display: block; font-size: 12px; color: var(--text-muted); margin-top: 2px; }
.lyric-search-item-action { font-size: 13px; color: var(--accent); flex-shrink: 0; }
.lyric-search-item-loading { font-size: 12px; color: var(--text-muted); flex-shrink: 0; }
.room-lyric-empty.clickable:hover { opacity: 0.8; color: var(--accent); }
.room-lyric-line {
  font-size: var(--lyric-fs, 16px); line-height: 2.5; padding: 0 12px; margin: 0;
  color: rgba(255,255,255,0.2);
  cursor: pointer; border-radius: var(--radius-xs);
  transition: all 0.45s ease;
  font-family: -apple-system, 'Noto Sans SC', system-ui, sans-serif;
  font-weight: 300;
}
.room-lyric-item { cursor: pointer; padding: 2px 12px; border-radius: var(--radius-xs); transition: all 0.45s ease; }
.room-lyric-line:hover { color: rgba(255,255,255,0.4); }
.room-lyric-trans {
  font-size: calc(var(--lyric-fs, 16px) * 0.75); line-height: 1.8; margin: 0;
  color: rgba(255,255,255,0.12);
  font-family: -apple-system, 'Noto Sans SC', system-ui, sans-serif;
  font-weight: 300;
  transition: all 0.45s ease;
}
.room-lyric-trans.on { color: rgba(255,255,255,0.5); }
.room-lyric-line.on {
  color: #fff;
  font-weight: 500;
  text-shadow: 0 0 24px rgba(255,255,255,0.15);
}

/* 逐字歌词：active±1 行词级渲染，已唱词渐亮 */
.lyric-word {
  color: inherit;
  transition: color 0.18s ease;
}

.room-lyric-line.on .lyric-word.sung {
  color: #fff;
  font-weight: 500;
}

/* ── 3D 倾斜歌词（可选项，剪映「3D倾斜歌词」风格）──
   歌词面绕左缘立起，右侧向纵深退去（rotateY）+ 顶边微后仰（rotateX）；
   行级伪纵深：离当前行越远（--d，模板按行距写入、12 封顶）越靠右、越小、越暗。
   overflow 滚动容器会把子级 3D 压平，行级只做 scale/translateX 伪纵深，不碰 translateZ。
   rotateY 不改纵向坐标，歌词自动滚动按 getBoundingClientRect 求中心的算法不受影响。 */
.room-lyric-box { transition: transform 0.7s cubic-bezier(0.22, 1, 0.36, 1); }
.room-lyric-box.tilt3d {
  transform: perspective(1100px) rotateY(-15deg) rotateX(2deg);
  transform-origin: left center;
  will-change: transform;
}
.room-lyric-box.tilt3d .room-lyric-item {
  transform: translateX(calc(var(--d, 0) * 2px)) scale(calc(1 - var(--d, 0) * 0.012));
  transform-origin: left center;
  opacity: calc(1 - var(--d, 0) * 0.05);
}

/* ── 底部控制 ── */
.room-ctrl {
  position: relative; z-index: 3;
  flex-shrink: 0;
  padding: 0 clamp(20px, 4vw, 48px) clamp(20px, 4vh, 40px);
  background: linear-gradient(180deg, transparent, rgba(0,0,0,0.3));
}

/* 进度条 */
.room-progress-row {
  display: flex; align-items: center; gap: 14px;
  max-width: 560px; margin: 0 auto clamp(16px, 2.5vh, 28px);
}
.room-time {
  font-size: 11px; opacity: 0.3; font-variant-numeric: tabular-nums; letter-spacing: 0.06em;
  min-width: 40px; text-align: center;
  font-family: -apple-system, 'SF Mono', 'Cascadia Code', monospace;
}
.room-progress-track {
  flex: 1; height: 2px; border-radius: 1px;
  background: rgba(255,255,255,0.06);
  position: relative; cursor: pointer;
  transition: height 0.2s;
}
.room-progress-track:hover { height: 3px; }
.room-progress-thread {
  height: 100%; border-radius: inherit;
  background: var(--accent);
  transition: width 0.08s linear;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent),
    0 1px 4px color-mix(in oklab, var(--accent) 20%, transparent);
}
.room-progress-knob {
  position: absolute; top: 50%; transform: translate(-50%, -50%);
  width: 10px; height: 10px; border-radius: 50%;
  background: var(--accent);
  opacity: 0; transition: opacity 0.2s;
  pointer-events: none;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 30%, transparent),
    0 2px 6px color-mix(in oklab, var(--accent) 28%, transparent);
}
.room-progress-track:hover .room-progress-knob { opacity: 1; }

/* 按钮组 */
.room-actions {
  display: flex; align-items: center; justify-content: center; gap: 20px;
}
.room-aux {
  width: 38px; height: 38px; border-radius: 50%;
  border: none; background: transparent;
  color: rgba(255,255,255,0.4); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.25s;
}
.room-aux:hover { color: rgba(255,255,255,0.8); background: rgba(255,255,255,0.04); }

.room-play {
  width: 56px; height: 56px; border-radius: 50%;
  border: 1px solid rgba(255,255,255,0.1);
  background: rgba(255,255,255,0.06);
  color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: all 0.3s ease;
  box-shadow: 0 0 0 0 var(--accent);
}
.room-play:hover {
  background: var(--accent);
  border-color: transparent;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 25%, transparent),
    0 4px 14px color-mix(in oklab, var(--accent) 28%, transparent);
  transform: scale(1.05);
}
.room-play:active { transform: scale(0.96); }

/* ── 过渡动画 ── */
.room-enter-active { transition: opacity 0.5s ease; }
.room-leave-active { transition: opacity 0.3s ease; }
.room-enter-from, .room-leave-to { opacity: 0; }
</style>






