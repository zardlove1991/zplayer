<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import {
  Play, Pause, PlaySkipBackOutline, PlaySkipForwardOutline,
  Heart, HeartOutline, ListOutline, ArrowBack, PlayOutline,
  CloseOutline, SwapHorizontalOutline,
} from '@vicons/ionicons5'
import {
  BUILTIN_MUSIC_SOURCES,
  QUALITY_LABEL,
  findActiveLyricIndex,
  getMusicAdapter,
  parseLyrics,
  useMusicPlaylistStore,
} from '@zplayer/shared/music'
import type { MusicQuality, MusicSong, PlayMode } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { suspendTvNavigation, resumeTvNavigation, clearTvFocus, focusFirst } from '@/composables/useTvFocus'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { proxyResourceUrl } from '@/api/http'

// TV 全屏大播放页（替代 desktop 的 Teleport 弹层 MusicPlayer）。
// - 进页接管方向键：Enter 播放/暂停、←→ seek ±10s、↑↓ 音量、菜单键呼出播放队列
// - 队列面板打开时恢复焦点导航（方向键在队列歌曲间移动），关闭再接管
// - 歌词自动滚动居中（不参与焦点）；砍：音质切换/倍速/睡眠/桌面歌词/字号偏移
defineOptions({ name: 'MusicNowPlaying' })

const router = useRouter()
const player = useMusicPlayer()
const musicStore = player.musicStore
const favoriteStore = player.favoriteStore
const myPlaylistStore = useMusicPlaylistStore()

const PLAY_MODE_LABEL: Record<PlayMode, string> = {
  'sequence': '顺序',
  'repeat-one': '单曲',
  'shuffle': '随机',
}

const song = computed(() => musicStore.currentSong)
const isFavorite = computed(() =>
  song.value ? favoriteStore.isFavorite(song.value.id, song.value.source) : false,
)

const progressPercent = computed(() =>
  musicStore.duration > 0 ? Math.min(100, (musicStore.currentTime / musicStore.duration) * 100) : 0,
)

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

// === 歌词 ===
const lyricLines = computed(() => parseLyrics(musicStore.lyricText))
const activeLyricIndex = computed(() =>
  lyricLines.value.length ? findActiveLyricIndex(lyricLines.value, musicStore.currentTime) : -1,
)
const lyricBoxRef = ref<HTMLElement | null>(null)

watch(activeLyricIndex, (idx) => {
  if (idx < 0 || !lyricBoxRef.value) return
  const box = lyricBoxRef.value
  const item = box.querySelector<HTMLElement>(`[data-lyric-index="${idx}"]`)
  if (!item) return
  const nextScrollTop = box.scrollTop + item.offsetTop - box.clientHeight / 2 + item.clientHeight / 2
  box.scrollTo({ top: Math.max(0, nextScrollTop), behavior: 'smooth' })
})

// === 侧边操作面板：队列 / 音质 / 换源 ===
type SidePanel = 'queue' | 'quality' | 'source'
const activePanel = ref<SidePanel | null>(null)
const panelTitle = computed(() => ({
  queue: `播放队列（${musicStore.playlist.length}）`,
  quality: '播放音质',
  source: '切换音源',
}[activePanel.value || 'queue']))

function openPanel(panel: SidePanel) {
  activePanel.value = panel
  resumeTvNavigation()
  nextTick(() => focusFirst(0))
}

function closePanel() {
  activePanel.value = null
  clearTvFocus()
  suspendTvNavigation()
}

function togglePanel(panel: SidePanel) {
  if (activePanel.value === panel) closePanel()
  else openPanel(panel)
}

function queueSongKey(s: MusicSong): string {
  return `${s.source}:${s.id}`
}
const currentQueueKey = computed(() => song.value ? queueSongKey(song.value) : '')

// 加入第一个自建歌单（无歌单则提示去创建）
function addToMyPlaylist() {
  if (!song.value) return
  const pl = myPlaylistStore.playlists[0]
  if (!pl) {
    showToast({ title: '请先在「我的音乐 → 歌单」创建歌单' })
    return
  }
  const result = myPlaylistStore.addSong(pl.id, song.value)
  showToast({ title: result === 'ok' ? `已加入「${pl.name}」` : result === 'exists' ? '已在歌单中' : '歌单已满' })
}

const qualityOptions: MusicQuality[] = ['low', 'standard', 'high', 'super']
const sourceOptions = BUILTIN_MUSIC_SOURCES.map(source => ({
  source,
  label: getMusicAdapter(source)?.getDisplayName() || source,
}))
const switchingSource = ref(false)

async function switchSource(targetSource: string) {
  if (!song.value || switchingSource.value) return
  if (song.value.source === targetSource) {
    showToast({ title: '当前已是该音源', icon: 'info' })
    return
  }
  switchingSource.value = true
  try {
    const result = await player.switchToSource(targetSource)
    if (result === 'ok') {
      closePanel()
      showToast({ title: '换源成功', icon: 'success' })
    }
    else {
      const text = result === 'nomatch' ? '该源没有匹配歌曲' : result === 'same' ? '当前已是该音源' : '换源失败'
      showToast({ title: text, icon: 'warning' })
    }
  }
  finally {
    switchingSource.value = false
  }
}

function playNextInQueue(item: MusicSong) {
  void player.playNextInQueue(item)
}

function removeFromQueue(index: number) {
  player.removeFromQueue(index)
  nextTick(() => focusFirst(0))
}

// === TV 按键接管 ===
function onTvKey(e: KeyboardEvent) {
  if (activePanel.value) return // 面板打开时焦点导航接管
  switch (e.key) {
    case 'Enter':
      e.preventDefault()
      player.togglePlay()
      break
    case 'ArrowLeft':
      e.preventDefault()
      player.seekTo(Math.max(0, musicStore.currentTime - 10))
      break
    case 'ArrowRight':
      e.preventDefault()
      if (musicStore.duration > 0)
        player.seekTo(Math.min(musicStore.duration, musicStore.currentTime + 10))
      break
    case 'ArrowUp':
      e.preventDefault()
      musicStore.volume = Math.min(1, musicStore.volume + 0.1)
      break
    case 'ArrowDown':
      e.preventDefault()
      musicStore.volume = Math.max(0, musicStore.volume - 0.1)
      break
    case 'ContextMenu':
    case 'm':
    case 'M':
      e.preventDefault()
      togglePanel('queue')
      break
  }
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/music')
}

onMounted(() => {
  suspendTvNavigation()
  clearTvFocus()
  window.addEventListener('keydown', onTvKey)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onTvKey)
  resumeTvNavigation()
})
</script>

<template>
  <div class="now-playing">
    <!-- 主区：封面 + 信息/歌词 -->
    <div class="np-main">
      <div class="np-cover">
        <img v-if="song?.cover" :src="proxyResourceUrl(song.cover)" alt="" />
        <div v-else class="np-cover-empty">♪</div>
      </div>

      <div class="np-right">
        <div class="np-info">
          <button class="np-back" v-tv-focus title="返回" @click="goBack">
            <n-icon :size="20"><ArrowBack /></n-icon>
          </button>
          <div class="np-title">{{ song?.title || '未在播放' }}</div>
          <div class="np-artist">{{ song?.artist || '' }}</div>
        </div>

        <!-- 进度条（视觉展示；seek 用 ←→） -->
        <div class="np-progress-row">
          <span class="np-time">{{ formatTime(musicStore.currentTime) }}</span>
          <div class="np-progress">
            <div class="np-progress-fill" :style="{ width: progressPercent + '%' }"></div>
          </div>
          <span class="np-time">{{ formatTime(musicStore.duration) }}</span>
        </div>

        <!-- 歌词 -->
        <div v-if="lyricLines.length" ref="lyricBoxRef" class="np-lyrics">
          <div
            v-for="(line, i) in lyricLines"
            :key="i"
            :data-lyric-index="i"
            class="np-lyric-line"
            :class="{ active: i === activeLyricIndex }"
          >{{ line.text || '…' }}</div>
        </div>
        <div v-else class="np-lyrics-empty">暂无歌词</div>

        <div class="np-key-hint">OK 播放/暂停 · ←→ 快退/快进 · ↑↓ 音量 · 菜单键 队列 · 返回键 退出</div>
      </div>
    </div>

    <!-- 底部控制组（焦点可及：菜单键打开队列后可导航） -->
    <div class="np-controls">
      <button class="np-btn" v-tv-focus :class="{ fav: isFavorite }" title="收藏" @click="song && favoriteStore.toggle(song)">
        <n-icon :size="20"><Heart v-if="isFavorite" /><HeartOutline v-else /></n-icon>
      </button>
      <button class="np-btn" v-tv-focus title="加入歌单" @click="addToMyPlaylist">
        <n-icon :size="20"><ListOutline /></n-icon>
      </button>
      <button class="np-btn np-mode" v-tv-focus title="播放模式" @click="player.cyclePlayMode()">
        {{ PLAY_MODE_LABEL[musicStore.playMode] }}
      </button>
      <button class="np-btn np-mode" v-tv-focus title="播放音质" @click="togglePanel('quality')">
        {{ QUALITY_LABEL[musicStore.preferredQuality] }}
      </button>
      <button class="np-btn" v-tv-focus title="切换音源" @click="togglePanel('source')">
        <n-icon :size="20"><SwapHorizontalOutline /></n-icon>
      </button>
      <button class="np-btn" v-tv-focus title="上一首" @click="player.prev()">
        <n-icon :size="24"><PlaySkipBackOutline /></n-icon>
      </button>
      <button class="np-btn np-btn--play" v-tv-focus :title="musicStore.playing ? '暂停' : '播放'" @click="player.togglePlay()">
        <n-icon :size="28"><Pause v-if="musicStore.playing" /><Play v-else /></n-icon>
      </button>
      <button class="np-btn" v-tv-focus title="下一首" @click="player.next()">
        <n-icon :size="24"><PlaySkipForwardOutline /></n-icon>
      </button>
      <button class="np-btn" v-tv-focus title="播放队列" @click="togglePanel('queue')">
        <span class="queue-count">{{ musicStore.playlist.length }}</span>
        <n-icon :size="20"><ListOutline /></n-icon>
      </button>
    </div>

    <!-- 队列 / 音质 / 换源面板 -->
    <div v-if="activePanel" class="np-queue">
      <div class="queue-head">
        <span class="queue-title">{{ panelTitle }}</span>
        <button class="queue-close" v-tv-focus @click="closePanel()">收起</button>
      </div>
      <div v-if="activePanel === 'queue'" class="queue-list">
        <div
          v-for="(s, i) in musicStore.playlist"
          :key="`${queueSongKey(s)}:${i}`"
          class="queue-item"
          v-tv-focus
          :class="{ active: queueSongKey(s) === currentQueueKey }"
          @click="player.playSong(s, musicStore.playlist)"
        >
          <span class="qi-index">{{ queueSongKey(s) === currentQueueKey ? '▶' : i + 1 }}</span>
          <span class="qi-title">{{ s.title }}</span>
          <span class="qi-artist">{{ s.artist }}</span>
          <div class="qi-actions">
            <button class="qi-btn" v-tv-focus title="下一首播放" @click.stop="playNextInQueue(s)">
              <n-icon :size="15"><PlayOutline /></n-icon>
            </button>
            <button class="qi-btn qi-btn--remove" v-tv-focus title="从队列移除" @click.stop="removeFromQueue(i)">
              <n-icon :size="15"><CloseOutline /></n-icon>
            </button>
          </div>
        </div>
      </div>

      <div v-else-if="activePanel === 'quality'" class="option-list">
        <button
          v-for="q in qualityOptions"
          :key="q"
          class="option-item"
          v-tv-focus
          :class="{ active: musicStore.preferredQuality === q }"
          @click="musicStore.setPreferredQuality(q)"
        >
          <span>{{ QUALITY_LABEL[q] }}</span>
          <span v-if="musicStore.preferredQuality === q" class="option-state">当前</span>
        </button>
      </div>

      <div v-else class="option-list">
        <button
          v-for="opt in sourceOptions"
          :key="opt.source"
          class="option-item"
          v-tv-focus
          :class="{ active: song?.source === opt.source }"
          :disabled="switchingSource && song?.source !== opt.source"
          @click="switchSource(opt.source)"
        >
          <span>{{ opt.label }}</span>
          <span v-if="song?.source === opt.source" class="option-state">当前</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.now-playing {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 20px 36px 24px;
  box-sizing: border-box;
  position: relative;
}

.np-main {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 32px;
}
.np-cover {
  width: 340px;
  height: 340px;
  flex-shrink: 0;
  border-radius: var(--radius-xl);
  overflow: hidden;
  background: var(--bg-elevated);
  box-shadow: var(--shadow-lg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.np-cover img { width: 100%; height: 100%; object-fit: cover; }
.np-cover-empty { font-size: 80px; color: var(--text-muted); opacity: 0.3; }

.np-right {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.np-info { display: flex; align-items: center; gap: 14px; }
.np-back {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.np-back:hover, .np-back.tv-focused { color: var(--text-primary); border-color: var(--border-hover); }
.np-title {
  font-size: 22px;
  font-weight: 800;
  color: var(--text-primary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.np-artist { margin-left: auto; font-size: 14px; color: var(--text-secondary); flex-shrink: 0; }

.np-progress-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 14px 0 10px;
}
.np-time { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.np-progress {
  flex: 1;
  height: 4px;
  background: var(--bg-elevated);
  border-radius: 2px;
  overflow: hidden;
}
.np-progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--accent-hover));
  border-radius: 2px;
  transition: width 0.3s linear;
}

.np-lyrics {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 0;
  mask-image: linear-gradient(to bottom, transparent, #000 15%, #000 85%, transparent);
  -webkit-mask-image: linear-gradient(to bottom, transparent, #000 15%, #000 85%, transparent);
}
.np-lyric-line {
  font-size: 16px;
  line-height: 2.2;
  color: var(--text-muted);
  transition: color 0.25s, transform 0.25s;
  transform-origin: left center;
}
.np-lyric-line.active {
  color: var(--accent);
  font-weight: 700;
  transform: scale(1.06);
}
.np-lyrics-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--text-muted);
}
.np-key-hint {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-disabled);
  padding-top: 6px;
}

.np-controls {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding-top: 18px;
}
.np-btn {
  min-width: 48px;
  height: 48px;
  padding: 0 12px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  transition: all 0.15s;
}
.np-btn:hover, .np-btn.tv-focused { border-color: var(--accent); color: var(--accent); }
.np-btn.fav { color: var(--danger); }
.np-mode { font-size: 12px; font-weight: 600; border-radius: 999px; }
.np-btn--play {
  width: 64px;
  height: 64px;
  background: var(--accent);
  border-color: transparent;
  color: #fff;
}
.np-btn--play:hover, .np-btn--play.tv-focused {
  background: var(--accent-hover);
  color: #fff;
  box-shadow: 0 6px 20px var(--accent-glow);
}
.queue-count {
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}

.np-queue {
  position: absolute;
  top: 20px;
  right: 36px;
  bottom: 110px;
  width: 420px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 20;
}
.queue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.queue-title { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.queue-close {
  border: none;
  background: none;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 6px;
}
.queue-close:hover, .queue-close.tv-focused { background: var(--bg-hover); }
.queue-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
}
.queue-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.queue-item:hover, .queue-item.tv-focused { background: var(--bg-hover); }
.queue-item.active { background: var(--accent-bg); }
.qi-index { width: 24px; text-align: center; font-size: 12px; color: var(--text-muted); flex-shrink: 0; }
.queue-item.active .qi-index { color: var(--accent); }
.qi-title {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.queue-item.active .qi-title { color: var(--accent); font-weight: 600; }
.qi-artist { font-size: 11px; color: var(--text-muted); flex-shrink: 0; max-width: 120px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.qi-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}
.qi-btn {
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.qi-btn:hover, .qi-btn.tv-focused { color: var(--accent); background: var(--bg-elevated); }
.qi-btn--remove:hover, .qi-btn--remove.tv-focused { color: var(--danger); }
.option-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
}
.option-item {
  width: 100%;
  min-height: 46px;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.option-item:hover, .option-item.tv-focused { background: var(--bg-hover); color: var(--text-primary); }
.option-item.active { color: var(--accent); font-weight: 700; }
.option-item:disabled { opacity: 0.45; cursor: default; }
.option-item:disabled:hover, .option-item:disabled.tv-focused { background: transparent; }
.option-state {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--accent);
}
</style>
